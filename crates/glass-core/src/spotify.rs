use crate::types::{
    HomeFeedResponse, PersonalSpotify, PlaylistDetail, PlaylistSummary, SpotifyProfile, Track,
    TrackArtPair,
};
use futures_util::future::join_all;
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock, Semaphore};

pub const CURATED_PLAYLISTS: &[(&str, &str)] = &[
    ("37i9dQZF1DXcBWIGoYBM5M", "Today's Top Hits"),
    ("37i9dQZEVXbMDoHDwVN2tF", "Top 50 - Global"),
    ("37i9dQZF1DX4WYpdgoIcn6", "Chill Hits"),
    ("37i9dQZF1DX0XUsuxWHRQd", "RapCaviar"),
    ("37i9dQZF1DWWQRwui0ExPn", "lofi beats"),
    ("37i9dQZF1DX4dyzvuaRJ0n", "mint"),
    ("37i9dQZF1DX4JAvHpjipBk", "New Music Friday"),
    ("37i9dQZF1DX4o1oenSJRJd", "All Out 2000s"),
];

const SEED_PLAYLIST_IDS: &[&str] = &[
    "37i9dQZF1DXcBWIGoYBM5M",
    "37i9dQZEVXbMDoHDwVN2tF",
    "37i9dQZF1DX4WYpdgoIcn6",
    "37i9dQZF1DX4JAvHpjipBk",
];

const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PLAYLIST_CACHE_TTL: Duration = Duration::from_secs(900);

static PLAYLIST_URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:open\.spotify\.com/(?:embed/)?playlist/|spotify:playlist:)([A-Za-z0-9]{22})")
        .unwrap()
});
static RAW_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9]{22}$").unwrap());
static NEXT_DATA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>"#).unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());

pub fn extract_spotify_playlist_id(raw: &str) -> Option<String> {
    let cleaned = raw.trim();
    if cleaned.is_empty() {
        return None;
    }
    if let Some(caps) = PLAYLIST_URL_RE.captures(cleaned) {
        return caps.get(1).map(|m| m.as_str().to_string());
    }
    if RAW_ID_RE.is_match(cleaned) {
        return Some(cleaned.to_string());
    }
    None
}

fn clean_text(s: Option<&str>) -> String {
    let Some(raw) = s else {
        return String::new();
    };
    let replaced = raw.replace('\u{00a0}', " ");
    MULTI_WS_RE.replace_all(&replaced, " ").trim().to_string()
}

fn upgrade_spotify_art(url: &str) -> (String, String) {
    if url.is_empty() {
        return (String::new(), String::new());
    }
    let hd = url.replace("ab67616d00001e02", "ab67616d0000b273");
    (hd, url.to_string())
}

pub struct SpotifyService {
    playlist_cache: RwLock<HashMap<String, (Instant, PlaylistDetail)>>,
    art_cache: Arc<Mutex<LruCache<String, (String, String)>>>,
}

impl Default for SpotifyService {
    fn default() -> Self {
        Self::new()
    }
}

impl SpotifyService {
    pub fn new() -> Self {
        Self {
            playlist_cache: RwLock::new(HashMap::new()),
            art_cache: Arc::new(Mutex::new(LruCache::new(NonZeroUsize::new(2000).unwrap()))),
        }
    }

    pub async fn fetch_track_oembed_art(
        &self,
        client: &Client,
        spotify_id: &str,
        sem: Option<Arc<Semaphore>>,
    ) -> (String, String) {
        if spotify_id.is_empty() {
            return (String::new(), String::new());
        }
        {
            let mut guard = self.art_cache.lock().await;
            if let Some(hit) = guard.get(spotify_id) {
                return hit.clone();
            }
        }

        let _permit = match sem {
            Some(ref s) => s.acquire().await.ok(),
            None => None,
        };

        let resp = client
            .get("https://open.spotify.com/oembed")
            .query(&[("url", format!("https://open.spotify.com/track/{spotify_id}"))])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(6))
            .send()
            .await;

        if let Ok(r) = resp {
            if r.status().is_success() {
                if let Ok(v) = r.json::<Value>().await {
                    if let Some(thumb) = v.get("thumbnail_url").and_then(Value::as_str) {
                        if !thumb.is_empty() {
                            let pair = upgrade_spotify_art(thumb);
                            self.art_cache
                                .lock()
                                .await
                                .put(spotify_id.to_string(), pair.clone());
                            return pair;
                        }
                    }
                }
            }
        }

        (String::new(), String::new())
    }

    pub async fn hydrate_track_thumbs(
        &self,
        client: &Client,
        tracks: &mut [Track],
        max_count: usize,
        fallback_cover: &str,
    ) {
        let limit = max_count.min(tracks.len());
        let indices: Vec<(usize, String)> = tracks[..limit]
            .iter()
            .enumerate()
            .filter_map(|(i, t)| {
                if !t.art_hydrated {
                    t.spotify_id.as_ref().filter(|s| !s.is_empty()).map(|s| (i, s.clone()))
                } else {
                    None
                }
            })
            .collect();

        if indices.is_empty() {
            return;
        }

        let sem = Arc::new(Semaphore::new(10));
        let futs = indices.into_iter().map(|(idx, sid)| {
            let sem_cl = sem.clone();
            async move {
                let pair = self.fetch_track_oembed_art(client, &sid, Some(sem_cl)).await;
                (idx, pair)
            }
        });

        let results = join_all(futs).await;
        for (idx, (hd, fb)) in results {
            if !hd.is_empty() {
                tracks[idx].thumbnail = hd;
                tracks[idx].thumbnail_fallback = if fb.is_empty() {
                    fallback_cover.to_string()
                } else {
                    fb
                };
                tracks[idx].art_hydrated = true;
            } else if !fallback_cover.is_empty() && tracks[idx].thumbnail.is_empty() {
                tracks[idx].thumbnail = fallback_cover.to_string();
                tracks[idx].thumbnail_fallback = fallback_cover.to_string();
            }
        }
    }

    pub async fn fetch_track_art_batch(
        &self,
        client: &Client,
        ids: &[String],
    ) -> HashMap<String, TrackArtPair> {
        let clean: Vec<String> = ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| RAW_ID_RE.is_match(s))
            .take(30)
            .collect();
        if clean.is_empty() {
            return HashMap::new();
        }
        let sem = Arc::new(Semaphore::new(10));
        let futs = clean.into_iter().map(|sid| {
            let sem_cl = sem.clone();
            async move {
                let (hd, fb) = self.fetch_track_oembed_art(client, &sid, Some(sem_cl)).await;
                (sid, hd, fb)
            }
        });

        let mut out = HashMap::new();
        for (sid, hd, fb) in join_all(futs).await {
            if !hd.is_empty() {
                out.insert(
                    sid,
                    TrackArtPair {
                        thumbnail: hd,
                        thumbnail_fallback: fb,
                    },
                );
            }
        }
        out
    }

    pub async fn fetch_public_playlist(
        &self,
        client: &Client,
        playlist_id: &str,
        hydrate_count: usize,
    ) -> Result<PlaylistDetail, String> {
        let cached = {
            let guard = self.playlist_cache.read().await;
            guard.get(playlist_id).and_then(|(ts, pl)| {
                if ts.elapsed() < PLAYLIST_CACHE_TTL {
                    Some(pl.clone())
                } else {
                    None
                }
            })
        };

        if let Some(mut pl) = cached {
            if hydrate_count > 0 {
                let cover = pl.cover.clone();
                self.hydrate_track_thumbs(client, &mut pl.tracks, hydrate_count, &cover)
                    .await;
                let mut guard = self.playlist_cache.write().await;
                if let Some((_, stored)) = guard.get_mut(playlist_id) {
                    stored.tracks = pl.tracks.clone();
                }
            }
            return Ok(pl);
        }

        let resp = client
            .get(format!("https://open.spotify.com/embed/playlist/{playlist_id}"))
            .header("User-Agent", BROWSER_UA)
            .header("Accept-Language", "en-US,en;q=0.9")
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|e| format!("Spotify request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Spotify playlist returned HTTP {}", resp.status().as_u16()));
        }

        let html = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read Spotify response: {e}"))?;

        let json_str = NEXT_DATA_RE
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str())
            .ok_or_else(|| "Could not parse Spotify playlist embed data".to_string())?;

        let payload: Value = serde_json::from_str(json_str)
            .map_err(|e| format!("Invalid Spotify embed JSON: {e}"))?;

        let entity = payload
            .pointer("/props/pageProps/state/data/entity")
            .ok_or_else(|| "Spotify playlist not found or is private".to_string())?;

        let name = clean_text(entity.get("name").and_then(Value::as_str));
        if name.is_empty() {
            return Err("Spotify playlist not found or is private".to_string());
        }
        let subtitle = {
            let s = clean_text(entity.get("subtitle").and_then(Value::as_str));
            if s.is_empty() { "Spotify".to_string() } else { s }
        };
        let cover = entity
            .pointer("/coverArt/sources/0/url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let raw_tracks = entity
            .get("trackList")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut tracks = Vec::with_capacity(raw_tracks.len());
        let cached_art_guard = self.art_cache.lock().await;
        for item in raw_tracks {
            let uri = item.get("uri").and_then(Value::as_str).unwrap_or("");
            let sid = uri.rsplit(':').next().unwrap_or("").to_string();
            let title = clean_text(item.get("title").and_then(Value::as_str));
            if title.is_empty() {
                continue;
            }
            let artist = {
                let a = clean_text(item.get("subtitle").and_then(Value::as_str));
                if a.is_empty() { "Unknown Artist".to_string() } else { a }
            };
            let dur_ms = item.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
            let duration = (dur_ms / 1000.0).round().max(0.0) as u64;

            let (thumbnail, thumbnail_fallback, art_hydrated) =
                if !sid.is_empty() {
                    if let Some((hd, fb)) = cached_art_guard.peek(&sid) {
                        (hd.clone(), fb.clone(), true)
                    } else {
                        (cover.clone(), cover.clone(), false)
                    }
                } else {
                    (cover.clone(), cover.clone(), false)
                };

            tracks.push(Track {
                id: None,
                spotify_id: if sid.is_empty() { None } else { Some(sid) },
                title,
                artist,
                raw_title: None,
                duration,
                thumbnail,
                thumbnail_fallback,
                art_hydrated,
                source: "spotify".to_string(),
                reason: None,
                album: None,
            });
        }
        drop(cached_art_guard);

        if hydrate_count > 0 {
            self.hydrate_track_thumbs(client, &mut tracks, hydrate_count, &cover)
                .await;
        }

        let detail = PlaylistDetail {
            id: playlist_id.to_string(),
            name,
            subtitle,
            cover,
            track_count: tracks.len(),
            url: format!("https://open.spotify.com/playlist/{playlist_id}"),
            source: "spotify".to_string(),
            artist: None,
            artist_id: None,
            year: None,
            tracks,
        };

        self.playlist_cache
            .write()
            .await
            .insert(playlist_id.to_string(), (Instant::now(), detail.clone()));

        Ok(detail)
    }

    pub async fn fetch_spotify_playlist(
        &self,
        client: &Client,
        playlist_id: &str,
        access_token: Option<&str>,
        hydrate_count: usize,
    ) -> Result<PlaylistDetail, String> {
        if let Some(token) = access_token.filter(|t| !t.trim().is_empty()) {
            let fields = "id,name,description,images,owner(display_name),tracks(total,items(track(id,name,duration_ms,artists(name),album(images))))";
            if let Ok(resp) = client
                .get(format!("https://api.spotify.com/v1/playlists/{playlist_id}"))
                .query(&[("fields", fields)])
                .bearer_auth(token)
                .timeout(Duration::from_secs(10))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(data) = resp.json::<Value>().await {
                        let cover = data
                            .pointer("/images/0/url")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let mut tracks = Vec::new();
                        if let Some(items) = data.pointer("/tracks/items").and_then(Value::as_array) {
                            for entry in items {
                                if let Some(mut tr) = extract_webapi_track(entry.get("track")) {
                                    if tr.thumbnail.is_empty() {
                                        tr.thumbnail = cover.clone();
                                        tr.thumbnail_fallback = cover.clone();
                                    }
                                    tracks.push(tr);
                                }
                            }
                        }
                        let total = data
                            .pointer("/tracks/total")
                            .and_then(Value::as_u64)
                            .map(|n| n as usize)
                            .unwrap_or(tracks.len());
                        return Ok(PlaylistDetail {
                            id: data
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or(playlist_id)
                                .to_string(),
                            name: {
                                let n = clean_text(data.get("name").and_then(Value::as_str));
                                if n.is_empty() { "Spotify Playlist".into() } else { n }
                            },
                            subtitle: {
                                let s = clean_text(
                                    data.pointer("/owner/display_name").and_then(Value::as_str),
                                );
                                if s.is_empty() { "Spotify".into() } else { s }
                            },
                            cover,
                            track_count: total,
                            url: format!("https://open.spotify.com/playlist/{playlist_id}"),
                            source: "spotify-personal".to_string(),
                            artist: None,
                            artist_id: None,
                            year: None,
                            tracks,
                        });
                    }
                }
            }
        }

        self.fetch_public_playlist(client, playlist_id, hydrate_count)
            .await
    }

    pub async fn fetch_personal_spotify(
        &self,
        client: &Client,
        access_token: &str,
    ) -> (Option<PersonalSpotify>, bool) {
        let me_resp = match client
            .get("https://api.spotify.com/v1/me")
            .bearer_auth(access_token)
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => return (None, false),
        };

        if me_resp.status().as_u16() == 401 {
            return (None, true);
        }
        if !me_resp.status().is_success() {
            return (None, false);
        }
        let Ok(me) = me_resp.json::<Value>().await else {
            return (None, false);
        };

        let (pl_res, top_res, saved_res) = tokio::join!(
            client
                .get("https://api.spotify.com/v1/me/playlists")
                .query(&[("limit", "50")])
                .bearer_auth(access_token)
                .timeout(Duration::from_secs(10))
                .send(),
            client
                .get("https://api.spotify.com/v1/me/top/tracks")
                .query(&[("limit", "24"), ("time_range", "short_term")])
                .bearer_auth(access_token)
                .timeout(Duration::from_secs(10))
                .send(),
            client
                .get("https://api.spotify.com/v1/me/tracks")
                .query(&[("limit", "50")])
                .bearer_auth(access_token)
                .timeout(Duration::from_secs(10))
                .send(),
        );

        let mut user_playlists = Vec::new();
        if let Ok(r) = pl_res {
            if r.status().is_success() {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(items) = val.get("items").and_then(Value::as_array) {
                        for item in items {
                            let Some(id) = item.get("id").and_then(Value::as_str) else {
                                continue;
                            };
                            let cover = item
                                .pointer("/images/0/url")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let name = {
                                let n = clean_text(item.get("name").and_then(Value::as_str));
                                if n.is_empty() { "Untitled Playlist".into() } else { n }
                            };
                            let sub = {
                                let s = clean_text(
                                    item.pointer("/owner/display_name").and_then(Value::as_str),
                                );
                                if s.is_empty() { "Your Playlist".into() } else { s }
                            };
                            let count = item
                                .pointer("/tracks/total")
                                .and_then(Value::as_u64)
                                .unwrap_or(0) as usize;
                            user_playlists.push(PlaylistSummary {
                                id: id.to_string(),
                                name,
                                subtitle: sub,
                                cover,
                                track_count: count,
                                url: format!("https://open.spotify.com/playlist/{id}"),
                                source: "spotify-personal".to_string(),
                            });
                        }
                    }
                }
            }
        }

        let mut top_tracks = Vec::new();
        let mut seen_sids = HashSet::new();
        if let Ok(r) = top_res {
            if r.status().is_success() {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(items) = val.get("items").and_then(Value::as_array) {
                        for raw in items {
                            if let Some(tr) = extract_webapi_track(Some(raw)) {
                                if let Some(ref sid) = tr.spotify_id {
                                    if seen_sids.insert(sid.clone()) {
                                        top_tracks.push(tr);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut liked_tracks = Vec::new();
        let mut seen_liked_sids = HashSet::new();
        if let Ok(r) = saved_res {
            if r.status().is_success() {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(items) = val.get("items").and_then(Value::as_array) {
                        for entry in items {
                            if let Some(tr) = extract_webapi_track(entry.get("track")) {
                                if let Some(ref sid) = tr.spotify_id {
                                    if seen_liked_sids.insert(sid.clone()) {
                                        liked_tracks.push(tr.clone());
                                    }
                                    if top_tracks.len() < 20 && seen_sids.insert(sid.clone()) {
                                        top_tracks.push(tr);
                                    }
                                } else {
                                    liked_tracks.push(tr);
                                }
                            }
                        }
                    }
                }
            }
        }
        top_tracks.truncate(24);
        liked_tracks.truncate(50);

        let profile_name = {
            let n = clean_text(me.get("display_name").and_then(Value::as_str));
            if !n.is_empty() {
                n
            } else {
                me.get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("Spotify User")
                    .to_string()
            }
        };
        let avatar = me
            .pointer("/images/0/url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        (
            Some(PersonalSpotify {
                profile: SpotifyProfile {
                    name: profile_name,
                    avatar,
                },
                playlists: user_playlists,
                top_tracks,
                liked_tracks,
            }),
            false,
        )
    }

    pub async fn fetch_home_feed(
        &self,
        client: &Client,
        saved_playlist_ids: &[String],
        access_token: Option<&str>,
    ) -> HomeFeedResponse {
        let curated_futs = CURATED_PLAYLISTS.iter().map(|(pid, _)| {
            let hydrate = if SEED_PLAYLIST_IDS.contains(pid) { 10 } else { 0 };
            async move { self.fetch_public_playlist(client, pid, hydrate).await.ok() }
        });

        let clean_saved: Vec<String> = saved_playlist_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| RAW_ID_RE.is_match(s))
            .take(12)
            .collect();

        let saved_futs = clean_saved.iter().map(|pid| async move {
            self.fetch_spotify_playlist(client, pid, access_token, 0)
                .await
                .ok()
        });

        let personal_fut = async {
            if let Some(token) = access_token.filter(|t| !t.trim().is_empty()) {
                self.fetch_personal_spotify(client, token).await
            } else {
                (None, false)
            }
        };

        let (curated_raw, saved_raw, (personal, auth_error)) =
            tokio::join!(join_all(curated_futs), join_all(saved_futs), personal_fut);

        let curated_full: Vec<PlaylistDetail> = curated_raw.into_iter().flatten().collect();
        let saved_summaries: Vec<PlaylistSummary> =
            saved_raw.into_iter().flatten().map(summarize_playlist).collect();
        let curated_summaries: Vec<PlaylistSummary> = curated_full
            .iter()
            .cloned()
            .map(summarize_playlist)
            .collect();

        // Interleave up to 28 deduplicated recommended tracks from the 4 seed playlists
        let seed_lists: Vec<&[Track]> = curated_full
            .iter()
            .filter(|p| SEED_PLAYLIST_IDS.contains(&p.id.as_str()) && !p.tracks.is_empty())
            .map(|p| p.tracks.as_slice())
            .collect();

        let mut recommended = Vec::with_capacity(28);
        let mut seen_keys = HashSet::new();
        let max_len = seed_lists.iter().map(|l| l.len()).max().unwrap_or(0).min(12);

        'outer: for idx in 0..max_len {
            for lst in &seed_lists {
                if idx >= lst.len() {
                    continue;
                }
                let tr = &lst[idx];
                let key = format!("{}|{}", tr.title.to_lowercase(), tr.artist.to_lowercase());
                if !seen_keys.insert(key) {
                    continue;
                }
                recommended.push(tr.clone());
                if recommended.len() >= 28 {
                    break 'outer;
                }
            }
        }

        let rec_len = recommended.len();
        self.hydrate_track_thumbs(client, &mut recommended, rec_len, "")
            .await;

        HomeFeedResponse {
            playlists: curated_summaries,
            saved_playlists: saved_summaries,
            recommended_tracks: recommended,
            personal,
            auth_error,
        }
    }
}

fn summarize_playlist(pl: PlaylistDetail) -> PlaylistSummary {
    PlaylistSummary {
        id: pl.id,
        name: pl.name,
        subtitle: pl.subtitle,
        cover: pl.cover,
        track_count: pl.track_count,
        url: pl.url,
        source: pl.source,
    }
}

fn extract_webapi_track(val: Option<&Value>) -> Option<Track> {
    let item = val?;
    let title = clean_text(item.get("name").and_then(Value::as_str));
    if title.is_empty() {
        return None;
    }
    let images = item.pointer("/album/images").and_then(Value::as_array);
    let thumb = images
        .and_then(|arr| arr.first())
        .and_then(|i| i.get("url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let fallback = images
        .and_then(|arr| arr.last())
        .and_then(|i| i.get("url"))
        .and_then(Value::as_str)
        .unwrap_or(&thumb)
        .to_string();

    let artists = item
        .get("artists")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let artist = {
        let a = clean_text(Some(&artists));
        if a.is_empty() { "Unknown Artist".into() } else { a }
    };
    let dur_ms = item.get("duration_ms").and_then(Value::as_f64).unwrap_or(0.0);
    let duration = (dur_ms / 1000.0).round().max(0.0) as u64;
    let sid = item
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    Some(Track {
        id: None,
        spotify_id: sid,
        title,
        artist,
        raw_title: None,
        duration,
        art_hydrated: !thumb.is_empty(),
        thumbnail: thumb,
        thumbnail_fallback: fallback,
        source: "spotify".to_string(),
        reason: None,
        album: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spotify_playlist_urls_and_ids() {
        assert_eq!(
            extract_spotify_playlist_id("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=xyz"),
            Some("37i9dQZF1DXcBWIGoYBM5M".to_string())
        );
        assert_eq!(
            extract_spotify_playlist_id("spotify:playlist:37i9dQZF1DX4WYpdgoIcn6"),
            Some("37i9dQZF1DX4WYpdgoIcn6".to_string())
        );
        assert_eq!(
            extract_spotify_playlist_id("37i9dQZEVXbMDoHDwVN2tF"),
            Some("37i9dQZEVXbMDoHDwVN2tF".to_string())
        );
        assert_eq!(extract_spotify_playlist_id("invalid-url"), None);
    }

    #[test]
    fn normalizes_nbsp_text() {
        assert_eq!(clean_text(Some("The\u{00a0}Weeknd,   Daft\u{00a0}Punk")), "The Weeknd, Daft Punk");
    }
}

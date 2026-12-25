use crate::spotify::SpotifyService;
use crate::types::{Track, TrackArtPair};
use futures_util::future::join_all;
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};

const ART_CACHE_TTL: Duration = Duration::from_secs(60 * 60 * 24);
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60 * 15);
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static NON_ALNUM_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9\s]+").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static BRACKET_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\(\[\{][^\)\]\}]*[\)\]\}]").unwrap());
static FEAT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(?:feat\.?|ft\.?|featuring)\s+.*$").unwrap());
static ITUNES_SIZE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d+x\d+bb(\.\w+)$").unwrap());
static LH3_SIZE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"=[whs]\d+[^\s]*$").unwrap());

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkHydrateItem {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub spotify_id: Option<String>,
    #[serde(default)]
    pub thumbnail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkHydrateResult {
    pub art: HashMap<String, TrackArtPair>,
}

fn norm_text(s: &str) -> String {
    let no_br = BRACKET_RE.replace_all(s, " ");
    let no_ft = FEAT_RE.replace(&no_br, "");
    let low = no_ft.to_lowercase();
    let cleaned = NON_ALNUM_RE.replace_all(&low, " ");
    MULTI_WS_RE.replace_all(&cleaned, " ").trim().to_string()
}

fn primary_artist(artist: &str) -> String {
    let s = artist
        .split([',', '&', '/'])
        .next()
        .unwrap_or(artist)
        .trim();
    norm_text(s)
}

pub fn is_square_studio_art(url: &str) -> bool {
    let l = url.to_lowercase();
    if l.is_empty() {
        return false;
    }
    if l.contains("i.ytimg.com") || l.contains("img.youtube.com") || l.contains("ytimg.com/vi") {
        return false;
    }
    l.contains("mzstatic.com")
        || l.contains("cdn-images.dzcdn.net")
        || l.contains("e-cdns-images.dzcdn.net")
        || l.contains("i.scdn.co")
        || l.contains("saavncdn.com")
        || l.contains("lh3.googleusercontent.com")
        || l.contains("googleusercontent.com")
}

pub fn upgrade_square_art_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("googleusercontent.com") {
        return LH3_SIZE_RE
            .replace(trimmed, "=w800-h800-l90-rj")
            .to_string();
    }
    if trimmed.contains("mzstatic.com") {
        return ITUNES_SIZE_RE
            .replace(trimmed, "1000x1000bb$1")
            .to_string();
    }
    trimmed.to_string()
}

fn token_overlap_score(needle: &str, haystack: &str) -> f64 {
    if needle.is_empty() || haystack.is_empty() {
        return 0.0;
    }
    if needle == haystack {
        return 1.0;
    }
    if haystack.contains(needle) || needle.contains(haystack) {
        return 0.85;
    }
    let n_tokens: Vec<&str> = needle.split_whitespace().filter(|w| w.len() > 1).collect();
    if n_tokens.is_empty() {
        return 0.0;
    }
    let hits = n_tokens
        .iter()
        .filter(|w| haystack.split_whitespace().any(|hw| hw == **w))
        .count();
    hits as f64 / n_tokens.len() as f64
}

fn match_score(want_title: &str, want_artist: &str, got_title: &str, got_artist: &str) -> f64 {
    let wt = norm_text(want_title);
    let gt = norm_text(got_title);
    let title_score = token_overlap_score(&wt, &gt);
    if title_score < 0.5 {
        return 0.0;
    }

    let wa = primary_artist(want_artist);
    let ga = norm_text(got_artist);
    if wa.is_empty() || wa == "unknown artist" {
        return title_score * 0.7;
    }
    let artist_score = token_overlap_score(&wa, &ga);
    if artist_score < 0.4 {
        return 0.0;
    }
    title_score * 0.6 + artist_score * 0.4
}

pub struct ArtworkService {
    cache: Mutex<LruCache<String, (Instant, Option<TrackArtPair>)>>,
}

impl Default for ArtworkService {
    fn default() -> Self {
        Self::new()
    }
}

impl ArtworkService {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(LruCache::new(NonZeroUsize::new(1200).unwrap())),
        }
    }

    fn cache_key(title: &str, artist: &str) -> String {
        format!("{}::{}", norm_text(title), primary_artist(artist))
    }

    async fn fetch_itunes_art(&self, client: &Client, title: &str, artist: &str) -> Option<TrackArtPair> {
        let pa = artist.split([',', '&']).next().unwrap_or(artist).trim();
        let term = if pa.is_empty() || pa.eq_ignore_ascii_case("unknown artist") {
            title.trim().to_string()
        } else {
            format!("{} {}", title.trim(), pa)
        };
        if term.is_empty() {
            return None;
        }

        let resp = client
            .get("https://itunes.apple.com/search")
            .query(&[
                ("term", term.as_str()),
                ("entity", "song"),
                ("media", "music"),
                ("limit", "6"),
            ])
            .header("User-Agent", USER_AGENT)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        let val: Value = resp.json().await.ok()?;
        let results = val.get("results")?.as_array()?;

        let mut best_score = 0.55f64;
        let mut best_pair: Option<TrackArtPair> = None;
        for item in results {
            let got_title = item.get("trackName").and_then(Value::as_str).unwrap_or("");
            let got_artist = item.get("artistName").and_then(Value::as_str).unwrap_or("");
            let score = match_score(title, artist, got_title, got_artist);
            if score < best_score {
                continue;
            }
            let raw_art = item
                .get("artworkUrl100")
                .or_else(|| item.get("artworkUrl60"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if raw_art.is_empty() {
                continue;
            }
            let hd = ITUNES_SIZE_RE
                .replace(raw_art, "1000x1000bb$1")
                .to_string();
            let fb = ITUNES_SIZE_RE
                .replace(raw_art, "600x600bb$1")
                .to_string();
            best_score = score;
            best_pair = Some(TrackArtPair {
                thumbnail: hd,
                thumbnail_fallback: fb,
            });
        }
        best_pair
    }

    async fn fetch_deezer_art(&self, client: &Client, title: &str, artist: &str) -> Option<TrackArtPair> {
        let pa = artist.split([',', '&']).next().unwrap_or(artist).trim();
        let query = if pa.is_empty() || pa.eq_ignore_ascii_case("unknown artist") {
            title.trim().to_string()
        } else {
            format!("{} {}", pa, title.trim())
        };
        if query.is_empty() {
            return None;
        }

        let resp = client
            .get("https://api.deezer.com/search/track")
            .query(&[("q", query.as_str()), ("limit", "6")])
            .header("User-Agent", USER_AGENT)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        let val: Value = resp.json().await.ok()?;
        let data = val.get("data")?.as_array()?;

        let mut best_score = 0.55f64;
        let mut best_pair: Option<TrackArtPair> = None;
        for item in data {
            let got_title = item.get("title").and_then(Value::as_str).unwrap_or("");
            let got_artist = item
                .pointer("/artist/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            let score = match_score(title, artist, got_title, got_artist);
            if score < best_score {
                continue;
            }
            let cover_xl = item
                .pointer("/album/cover_xl")
                .and_then(Value::as_str)
                .unwrap_or("");
            let cover_big = item
                .pointer("/album/cover_big")
                .and_then(Value::as_str)
                .unwrap_or("");
            let cover_med = item
                .pointer("/album/cover_medium")
                .and_then(Value::as_str)
                .unwrap_or("");
            let hd = if !cover_xl.is_empty() {
                cover_xl
            } else if !cover_big.is_empty() {
                cover_big
            } else {
                cover_med
            };
            if hd.is_empty() {
                continue;
            }
            let fb = if !cover_big.is_empty() {
                cover_big
            } else {
                hd
            };
            best_score = score;
            best_pair = Some(TrackArtPair {
                thumbnail: hd.to_string(),
                thumbnail_fallback: fb.to_string(),
            });
        }
        best_pair
    }

    pub async fn lookup_studio_art(
        &self,
        client: &Client,
        spotify: &SpotifyService,
        title: &str,
        artist: &str,
        spotify_id: Option<&str>,
    ) -> Option<TrackArtPair> {
        let key = Self::cache_key(title, artist);
        if key == "::" {
            return None;
        }
        {
            let mut guard = self.cache.lock().await;
            if let Some((ts, cached)) = guard.get(&key) {
                let ttl = if cached.is_some() {
                    ART_CACHE_TTL
                } else {
                    NEGATIVE_CACHE_TTL
                };
                if ts.elapsed() < ttl {
                    return cached.clone();
                }
            }
        }

        // 1. Spotify oEmbed if we already know the Spotify track ID
        if let Some(sid) = spotify_id.map(str::trim).filter(|s| !s.is_empty()) {
            let (hd, fb) = spotify.fetch_track_oembed_art(client, sid, None).await;
            if !hd.is_empty() {
                let pair = TrackArtPair {
                    thumbnail: hd,
                    thumbnail_fallback: fb,
                };
                self.cache
                    .lock()
                    .await
                    .put(key, (Instant::now(), Some(pair.clone())));
                return Some(pair);
            }
        }

        // 2. Apple iTunes Search API (1000x1000 official studio album covers, no key required)
        if let Some(pair) = self.fetch_itunes_art(client, title, artist).await {
            self.cache
                .lock()
                .await
                .put(key, (Instant::now(), Some(pair.clone())));
            return Some(pair);
        }

        // 3. Deezer Track Search API (1000x1000 official studio album covers, no key required)
        if let Some(pair) = self.fetch_deezer_art(client, title, artist).await {
            self.cache
                .lock()
                .await
                .put(key, (Instant::now(), Some(pair.clone())));
            return Some(pair);
        }

        self.cache.lock().await.put(key, (Instant::now(), None));
        None
    }

    pub async fn hydrate_tracks(
        &self,
        client: &Client,
        spotify: &SpotifyService,
        tracks: &mut [Track],
        max_lookups: usize,
    ) {
        let mut to_lookup = Vec::new();
        for (idx, tr) in tracks.iter_mut().enumerate() {
            if is_square_studio_art(&tr.thumbnail) {
                let upgraded = upgrade_square_art_url(&tr.thumbnail);
                if upgraded != tr.thumbnail {
                    tr.thumbnail = upgraded;
                }
                tr.art_hydrated = true;
                continue;
            }
            if to_lookup.len() < max_lookups && !tr.title.trim().is_empty() {
                to_lookup.push((
                    idx,
                    tr.title.clone(),
                    tr.artist.clone(),
                    tr.spotify_id.clone(),
                ));
            }
        }

        if to_lookup.is_empty() {
            return;
        }

        let sem = Arc::new(Semaphore::new(6));
        let futs = to_lookup.into_iter().map(|(idx, title, artist, sid)| {
            let sem_cl = sem.clone();
            async move {
                let _permit = sem_cl.acquire().await.ok();
                let res = self
                    .lookup_studio_art(client, spotify, &title, &artist, sid.as_deref())
                    .await;
                (idx, res)
            }
        });

        for (idx, pair_opt) in join_all(futs).await {
            if let Some(pair) = pair_opt {
                if tracks[idx].thumbnail_fallback.is_empty() {
                    tracks[idx].thumbnail_fallback = tracks[idx].thumbnail.clone();
                }
                tracks[idx].thumbnail = pair.thumbnail;
                if tracks[idx].thumbnail_fallback.is_empty() {
                    tracks[idx].thumbnail_fallback = pair.thumbnail_fallback;
                }
                tracks[idx].art_hydrated = true;
            }
        }
    }

    pub async fn hydrate_batch(
        &self,
        client: &Client,
        spotify: &SpotifyService,
        items: Vec<ArtworkHydrateItem>,
    ) -> HashMap<String, TrackArtPair> {
        let capped: Vec<ArtworkHydrateItem> = items.into_iter().take(24).collect();
        let sem = Arc::new(Semaphore::new(6));
        let futs = capped.into_iter().map(|item| {
            let sem_cl = sem.clone();
            async move {
                if is_square_studio_art(&item.thumbnail) {
                    let hd = upgrade_square_art_url(&item.thumbnail);
                    return (
                        item.key,
                        Some(TrackArtPair {
                            thumbnail: hd.clone(),
                            thumbnail_fallback: hd,
                        }),
                    );
                }
                let _permit = sem_cl.acquire().await.ok();
                let pair = self
                    .lookup_studio_art(
                        client,
                        spotify,
                        &item.title,
                        &item.artist,
                        item.spotify_id.as_deref(),
                    )
                    .await;
                (item.key, pair)
            }
        });

        let mut out = HashMap::new();
        for (key, pair_opt) in join_all(futs).await {
            if !key.is_empty() {
                if let Some(pair) = pair_opt {
                    out.insert(key, pair);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_and_upgrades_square_art_urls() {
        assert!(!is_square_studio_art("https://i.ytimg.com/vi/abc12345678/hqdefault.jpg"));
        assert!(!is_square_studio_art("https://img.youtube.com/vi/abc12345678/0.jpg"));
        assert!(!is_square_studio_art(""));
        assert!(is_square_studio_art("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj"));
        assert!(is_square_studio_art("https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg"));
        assert!(is_square_studio_art("https://cdn-images.dzcdn.net/images/cover/500x500.jpg"));

        assert_eq!(
            upgrade_square_art_url("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj"),
            "https://lh3.googleusercontent.com/abc=w800-h800-l90-rj"
        );
        assert_eq!(
            upgrade_square_art_url("https://yt3.googleusercontent.com/abc=w120-h120-l90-rj"),
            "https://yt3.googleusercontent.com/abc=w800-h800-l90-rj"
        );
        assert_eq!(
            upgrade_square_art_url("https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg"),
            "https://is1-ssl.mzstatic.com/image/thumb/1000x1000bb.jpg"
        );
    }

    #[test]
    fn matches_studio_track_metadata() {
        assert!(match_score("Blinding Lights (Official Audio)", "The Weeknd", "Blinding Lights", "The Weeknd") > 0.8);
        assert_eq!(match_score("Blinding Lights", "The Weeknd", "Starboy", "The Weeknd"), 0.0);
        assert_eq!(match_score("Blinding Lights", "The Weeknd", "Blinding Lights", "Someone Else"), 0.0);
    }
}

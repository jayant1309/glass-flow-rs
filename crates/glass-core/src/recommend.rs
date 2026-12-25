use crate::artwork::ArtworkService;
use crate::metadata::clean_track_metadata;
use crate::spotify::SpotifyService;
use crate::types::{
    ArtistDetail, ArtistSummary, BecauseYouListenedShelf, ExploreAlbum, ExploreResponse,
    PersonalizedHomeResponse, PlaylistDetail, RecommendHomeRequest, SmartRadioRequest,
    TasteArtistSeed, TasteTrackSeed, Track, UnifiedSearchResponse,
};
use crate::jiosaavn::JioSaavnService;
use crate::youtube::{parse_duration_text, validate_video_id, YouTubeService};
use futures_util::future::join_all;
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};

const YTM_CLIENT_VERSION: &str = "1.20250101.01.00";
const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEEZER_GRAPH_TTL: Duration = Duration::from_secs(1800);
const YTM_RADIO_TTL: Duration = Duration::from_secs(1200);

static BRACKET_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\(\[\{][^\)\]\}]*[\)\]\}]").unwrap());
static BARE_FEAT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(?:feat\.?|ft\.?|featuring)\s+.*$").unwrap());
static NON_ALNUM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[^a-z0-9\s]+").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static ARTIST_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*").unwrap());
static LH3_SIZE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"=w\d+-h\d+").unwrap());
static VIDEO_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").unwrap());

const JUNK_KEYWORDS: &[&str] = &[
    "1 hour",
    "2 hour",
    "3 hour",
    "10 hour",
    "10 min",
    "full album",
    "compilation",
    "megamix",
    "nonstop",
    "mashup",
    "jukebox",
    "reaction",
    "podcast",
    "interview",
    "type beat",
    "karaoke",
    "instrumental version",
    "nightcore",
    "8d audio",
    "slowed",
    "reverb",
    "sped up",
    "cover by",
    "piano cover",
    "guitar cover",
    "lyric video",
    "official video",
    "music video",
    "full video",
    "video song",
    "extended mix",
    "extended version",
    "behind the scenes",
];

#[derive(Debug, Clone)]
pub struct DeezerArtist {
    pub id: u64,
    pub name: String,
    pub picture: String,
}

#[derive(Debug, Clone)]
pub struct DeezerArtistGraph {
    pub artist: DeezerArtist,
    pub related: Vec<DeezerArtist>,
    pub radio_tracks: Vec<Track>,
    pub top_tracks: Vec<Track>,
}

#[derive(Debug, Clone)]
pub struct ScoredCandidate {
    pub track: Track,
    pub key: String,
    pub primary_artist: String,
    pub base_score: f64,
    pub consensus_hits: usize,
    pub is_discovery: bool,
}

#[derive(Debug, Clone, Default)]
pub struct RankConfig {
    pub recent_keys: HashSet<String>,
    pub cooldown_keys: HashSet<String>,
    pub disliked_keys: HashSet<String>,
    pub disliked_artists: HashSet<String>,
    pub exclude_ids: HashSet<String>,
    pub exclude_keys: HashSet<String>,
    pub known_artists: HashSet<String>,
    pub boost_artists: HashMap<String, f64>,
    pub seed_artist: Option<String>,
    pub max_per_artist: usize,
    pub max_seed_artist: usize,
    pub min_artist_gap: usize,
    pub discovery_ratio: f64,
    pub strict_unplayed: bool,
    pub allow_modifiers: bool,
    pub refresh_seed: u64,
    pub limit: usize,
}

pub fn normalize_artist(artist: &str) -> String {
    let first = ARTIST_SPLIT_RE
        .split(artist)
        .next()
        .unwrap_or(artist)
        .to_lowercase();
    let cleaned = NON_ALNUM_RE.replace_all(&first, " ");
    MULTI_WS_RE.replace_all(&cleaned, " ").trim().to_string()
}

pub fn normalize_track_key(title: &str, artist: &str) -> String {
    let stripped = BRACKET_RE.replace_all(title, " ");
    let no_feat = BARE_FEAT_RE.replace(&stripped, "");
    let lower = no_feat.to_lowercase();
    let cleaned_title = NON_ALNUM_RE.replace_all(&lower, " ");
    let norm_title = MULTI_WS_RE
        .replace_all(&cleaned_title, " ")
        .trim()
        .to_string();
    let norm_artist = normalize_artist(artist);
    format!("{norm_title}|{norm_artist}")
}

pub fn is_junk_track(track: &Track, seed_allows_modifiers: bool) -> bool {
    if track.title.trim().is_empty() {
        return true;
    }
    let max_dur = if track.source == "youtube" { 420 } else { 600 };
    if track.duration > 0 && (track.duration < 60 || track.duration > max_dur) {
        return true;
    }
    let hay = format!(
        "{} {}",
        track.title.to_lowercase(),
        track.raw_title.as_deref().unwrap_or("").to_lowercase()
    );
    for kw in JUNK_KEYWORDS {
        if hay.contains(kw) {
            if seed_allows_modifiers && matches!(*kw, "slowed" | "reverb" | "sped up" | "nightcore" | "mashup") {
                continue;
            }
            return true;
        }
    }
    false
}

fn seed_allows_modifiers(title: &str) -> bool {
    let l = title.to_lowercase();
    ["slowed", "reverb", "sped up", "nightcore", "lofi", "lo-fi", "mashup"]
        .iter()
        .any(|kw| l.contains(kw))
}

fn clean_deezer_image(url: &str) -> String {
    let u = url.trim();
    if u.is_empty() || u.contains("/artist//") || u.contains("/cover//") {
        String::new()
    } else {
        u.to_string()
    }
}

fn is_hd_square_art(url: &str) -> bool {
    url.contains("cdn-images.dzcdn.net")
        || url.contains("e-cdns-images.dzcdn.net")
        || url.contains("i.scdn.co")
        || url.contains("lh3.googleusercontent.com")
}

fn upgrade_ytm_thumb(url: &str) -> String {
    if url.contains("lh3.googleusercontent.com") {
        LH3_SIZE_RE.replace(url, "=w544-h544").to_string()
    } else {
        url.to_string()
    }
}

fn extract_runs_text(val: Option<&Value>) -> String {
    let Some(v) = val else {
        return String::new();
    };
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        return s.to_string();
    }
    if let Some(runs) = v.get("runs").and_then(Value::as_array) {
        return runs
            .iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("");
    }
    String::new()
}

fn extract_ytm_artist(pvr: &Value) -> String {
    if let Some(runs) = pvr.pointer("/longBylineText/runs").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for run in runs {
            let txt = run.get("text").and_then(Value::as_str).unwrap_or("");
            if txt.contains('•') {
                break;
            }
            parts.push(txt);
        }
        let joined = MULTI_WS_RE.replace_all(&parts.join(""), " ").trim().to_string();
        if !joined.is_empty() {
            return joined;
        }
    }
    let short = extract_runs_text(pvr.get("shortBylineText"));
    if !short.is_empty() {
        return short
            .split('•')
            .next()
            .unwrap_or(&short)
            .trim()
            .to_string();
    }
    extract_runs_text(pvr.get("ownerText"))
}

fn pick_ytm_thumb(video_id: &str, thumbs: Option<&Value>) -> (String, String) {
    let fallback = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
    let mut best = String::new();
    let mut best_area = 0u64;
    if let Some(arr) = thumbs.and_then(Value::as_array) {
        for t in arr {
            let Some(url) = t.get("url").and_then(Value::as_str) else {
                continue;
            };
            let area = t.get("width").and_then(Value::as_u64).unwrap_or(0)
                * t.get("height").and_then(Value::as_u64).unwrap_or(0);
            if area >= best_area {
                best_area = area;
                best = url.to_string();
            }
        }
    }
    if best.is_empty() {
        (fallback.clone(), fallback)
    } else {
        let hd = upgrade_ytm_thumb(&best);
        (hd, if best.is_empty() { fallback } else { best })
    }
}

pub fn parse_ytm_next_response(data: &Value) -> Vec<Track> {
    let items = data
        .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents")
        .and_then(Value::as_array)
        .or_else(|| {
            data.pointer("/contents/twoColumnWatchNextResults/playlist/playlist/contents")
                .and_then(Value::as_array)
        });

    let Some(entries) = items else {
        return Vec::new();
    };

    let mut out = Vec::with_capacity(entries.len());
    let mut seen_ids = HashSet::new();

    for entry in entries {
        let pvr = entry.get("playlistPanelVideoRenderer").or_else(|| {
            entry.pointer("/playlistPanelVideoWrapperRenderer/primaryRenderer/playlistPanelVideoRenderer")
        });
        let Some(pvr) = pvr else {
            continue;
        };
        let Some(vid) = pvr.get("videoId").and_then(Value::as_str) else {
            continue;
        };
        if !VIDEO_ID_RE.is_match(vid) || !seen_ids.insert(vid.to_string()) {
            continue;
        }
        let raw_title = extract_runs_text(pvr.get("title"));
        if raw_title.is_empty() {
            continue;
        }
        let len_str = extract_runs_text(pvr.get("lengthText"));
        let duration = parse_duration_text(&len_str).unwrap_or(0);
        let raw_artist = extract_ytm_artist(pvr);
        let (title, artist) = clean_track_metadata(&raw_title, &raw_artist);
        let (thumbnail, thumbnail_fallback) =
            pick_ytm_thumb(vid, pvr.pointer("/thumbnail/thumbnails"));

        out.push(Track {
            id: Some(vid.to_string()),
            spotify_id: None,
            title,
            artist,
            raw_title: Some(raw_title),
            duration,
            thumbnail,
            thumbnail_fallback,
            art_hydrated: true,
            source: "ytmusic".to_string(),
            reason: None,
            album: None,
        });
    }

    out
}

pub fn parse_deezer_tracks(val: &Value, reason: Option<&str>) -> Vec<Track> {
    if val.get("error").is_some() {
        return Vec::new();
    }
    let Some(arr) = val.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let artist = item
            .pointer("/artist/name")
            .and_then(Value::as_str)
            .unwrap_or("Unknown Artist")
            .trim()
            .to_string();
        let duration = item.get("duration").and_then(Value::as_u64).unwrap_or(0);
        let album_title = item
            .pointer("/album/title")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cover_xl = item
            .pointer("/album/cover_xl")
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .filter(|s| !s.is_empty());
        let cover_big = item
            .pointer("/album/cover_big")
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .filter(|s| !s.is_empty());
        let cover_med = item
            .pointer("/album/cover_medium")
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .filter(|s| !s.is_empty());

        let thumb = cover_xl.or(cover_big.clone()).or(cover_med.clone()).unwrap_or_default();
        let fallback = cover_big.or(cover_med).unwrap_or_else(|| thumb.clone());

        out.push(Track {
            id: None,
            spotify_id: None,
            title,
            artist,
            raw_title: None,
            duration,
            thumbnail: thumb,
            thumbnail_fallback: fallback,
            art_hydrated: true,
            source: "deezer".to_string(),
            reason: reason.map(ToString::to_string),
            album: album_title,
        });
    }
    out
}

fn parse_deezer_artists(val: &Value) -> Vec<DeezerArtist> {
    if val.get("error").is_some() {
        return Vec::new();
    }
    let Some(arr) = val.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_u64)?;
            let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
            if name.is_empty() {
                return None;
            }
            let picture = item
                .get("picture_xl")
                .or_else(|| item.get("picture_big"))
                .or_else(|| item.get("picture_medium"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            Some(DeezerArtist { id, name, picture })
        })
        .collect()
}

fn normalize_title_only(title: &str) -> String {
    let stripped = BRACKET_RE.replace_all(title, " ");
    let no_feat = BARE_FEAT_RE.replace(&stripped, "");
    let lower = no_feat.to_lowercase();
    let cleaned = NON_ALNUM_RE.replace_all(&lower, " ");
    MULTI_WS_RE.replace_all(&cleaned, " ").trim().to_string()
}

/// Cross-validates a Deezer artist graph against the user's known artists, seed song titles,
/// and YouTube Music radio neighbors so namesake collisions (e.g. Kenyan "Karun" vs Indian
/// indie "Karun") cannot poison Home Quick Picks or Daily Mixes.
fn is_deezer_graph_consistent(
    graph: &DeezerArtistGraph,
    known_artists: &HashSet<String>,
    ytm_neighbor_artists: &HashSet<String>,
    seed_titles_by_artist: &HashMap<String, HashSet<String>>,
    has_rich_ytm: bool,
) -> bool {
    if !has_rich_ytm {
        return true;
    }
    let self_norm = normalize_artist(&graph.artist.name);

    // 1. Direct seed song title match in Deezer top tracks confirms exact artist identity.
    if let Some(titles) = seed_titles_by_artist.get(&self_norm) {
        if graph
            .top_tracks
            .iter()
            .any(|t| titles.contains(&normalize_title_only(&t.title)))
        {
            return true;
        }
    }

    // 2. Otherwise require at least 1 overlapping neighbor/related artist (excluding self).
    let has_neighbor_overlap = graph
        .related
        .iter()
        .map(|a| normalize_artist(&a.name))
        .chain(graph.radio_tracks.iter().map(|t| normalize_artist(&t.artist)))
        .any(|norm| {
            !norm.is_empty()
                && norm != self_norm
                && (known_artists.contains(&norm) || ytm_neighbor_artists.contains(&norm))
        });

    has_neighbor_overlap
}

fn artist_matches_target(album_artist: &str, target_norm: &str) -> bool {
    if target_norm.is_empty() {
        return false;
    }
    if normalize_artist(album_artist) == target_norm {
        return true;
    }
    ARTIST_SPLIT_RE
        .split(album_artist)
        .any(|part| normalize_artist(part) == target_norm)
}

fn pick_best_personal_albums(
    new_releases: Vec<ExploreAlbum>,
    liked_albums: Vec<ExploreAlbum>,
    limit: usize,
) -> Vec<ExploreAlbum> {
    let mut out: Vec<ExploreAlbum> = Vec::with_capacity(limit);
    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut artist_counts: HashMap<String, usize> = HashMap::new();

    let push_if_new = |mut alb: ExploreAlbum,
                       tag: &str,
                       max_per_artist: usize,
                       out: &mut Vec<ExploreAlbum>,
                       seen: &mut HashSet<String>,
                       counts: &mut HashMap<String, usize>| {
        if out.len() >= limit || alb.title.trim().is_empty() || alb.cover.trim().is_empty() {
            return false;
        }
        let key = format!(
            "{}|{}",
            normalize_title_only(&alb.title),
            normalize_artist(&alb.artist)
        );
        if seen.contains(&key) {
            return false;
        }
        let a_norm = normalize_artist(&alb.artist);
        let cnt = *counts.get(&a_norm).unwrap_or(&0);
        if cnt >= max_per_artist {
            return false;
        }
        seen.insert(key);
        *counts.entry(a_norm).or_insert(0) += 1;
        alb.record_type = Some(tag.to_string());
        out.push(alb);
        true
    };

    // Interleave newest releases from favorite artists with albums from liked/played songs
    let mut ni = 0usize;
    let mut li = 0usize;
    let pattern = [true, true, false, true, false, true];
    for want_new in pattern {
        if out.len() >= limit {
            break;
        }
        let mut placed = false;
        if want_new {
            while ni < new_releases.len() {
                let cand = new_releases[ni].clone();
                ni += 1;
                if push_if_new(cand, "new_release", 1, &mut out, &mut seen_keys, &mut artist_counts) {
                    placed = true;
                    break;
                }
            }
        } else {
            while li < liked_albums.len() {
                let cand = liked_albums[li].clone();
                li += 1;
                if push_if_new(cand, "favorite_album", 1, &mut out, &mut seen_keys, &mut artist_counts) {
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            while ni < new_releases.len() {
                let cand = new_releases[ni].clone();
                ni += 1;
                if push_if_new(cand, "new_release", 1, &mut out, &mut seen_keys, &mut artist_counts) {
                    placed = true;
                    break;
                }
            }
            if !placed {
                while li < liked_albums.len() {
                    let cand = liked_albums[li].clone();
                    li += 1;
                    if push_if_new(cand, "favorite_album", 1, &mut out, &mut seen_keys, &mut artist_counts) {
                        break;
                    }
                }
            }
        }
    }

    // Backfill up to 2 per artist if user only has a couple favorite artists
    if out.len() < limit {
        for cand in new_releases {
            if out.len() >= limit {
                break;
            }
            push_if_new(cand, "new_release", 2, &mut out, &mut seen_keys, &mut artist_counts);
        }
        for cand in liked_albums {
            if out.len() >= limit {
                break;
            }
            push_if_new(cand, "favorite_album", 2, &mut out, &mut seen_keys, &mut artist_counts);
        }
    }

    out
}

fn hash_jitter(key: &str, seed: u64) -> f64 {
    let mut h: u64 = 14695981039346656037 ^ seed.wrapping_mul(1099511628211);
    for b in key.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    ((h % 1000) as f64 / 1000.0) * 3.2
}

pub fn fuse_candidates(entries: Vec<(Track, f64, bool)>) -> Vec<ScoredCandidate> {
    let mut map: HashMap<String, ScoredCandidate> = HashMap::new();
    for (track, weight, is_discovery) in entries {
        let key = normalize_track_key(&track.title, &track.artist);
        if key.starts_with('|') {
            continue;
        }
        let primary_artist = normalize_artist(&track.artist);
        if let Some(existing) = map.get_mut(&key) {
            existing.consensus_hits += 1;
            existing.base_score = existing.base_score.max(weight) + 14.0;
            // Smart merge: keep YouTube video ID for instant playback AND prefer crisp square art
            if existing.track.id.is_none() && track.id.is_some() {
                existing.track.id = track.id.clone();
            }
            if !is_hd_square_art(&existing.track.thumbnail) && is_hd_square_art(&track.thumbnail) {
                existing.track.thumbnail = track.thumbnail.clone();
                existing.track.thumbnail_fallback = track.thumbnail_fallback.clone();
                existing.track.art_hydrated = true;
            }
            if existing.track.duration == 0 && track.duration > 0 {
                existing.track.duration = track.duration;
            }
            if existing.track.reason.is_none() && track.reason.is_some() {
                existing.track.reason = track.reason.clone();
            }
            existing.is_discovery = existing.is_discovery && is_discovery;
        } else {
            let source_bonus = match track.source.as_str() {
                "deezer" => 3.5,
                "ytmusic" => 3.0,
                "spotify" => 2.5,
                _ => 0.0,
            };
            map.insert(
                key.clone(),
                ScoredCandidate {
                    track,
                    key,
                    primary_artist,
                    base_score: weight + source_bonus,
                    consensus_hits: 1,
                    is_discovery,
                },
            );
        }
    }
    map.into_values().collect()
}

pub fn rank_and_diversify(candidates: Vec<ScoredCandidate>, cfg: &RankConfig) -> Vec<Track> {
    let seed_norm = cfg.seed_artist.as_deref().map(normalize_artist);
    let mut pool: Vec<(f64, ScoredCandidate)> = Vec::with_capacity(candidates.len());

    for cand in candidates {
        if is_junk_track(&cand.track, cfg.allow_modifiers) {
            continue;
        }
        if cfg.disliked_keys.contains(&cand.key) || cfg.exclude_keys.contains(&cand.key) {
            continue;
        }
        if let Some(ref vid) = cand.track.id {
            if cfg.exclude_ids.contains(vid) {
                continue;
            }
        }
        let is_recent = cfg.recent_keys.contains(&cand.key);
        if cfg.strict_unplayed && is_recent {
            continue;
        }

        let mut score = cand.base_score;
        if is_recent {
            score -= 18.0;
        } else {
            score += 6.0;
        }
        if cfg.disliked_artists.contains(&cand.primary_artist) {
            score -= 30.0;
        }
        if cfg.known_artists.contains(&cand.primary_artist) && !cand.is_discovery {
            score += 2.0;
        }
        if let Some(&boost) = cfg.boost_artists.get(&cand.primary_artist) {
            score += boost.clamp(0.0, 4.0);
        }
        if cfg.cooldown_keys.contains(&cand.key) && !is_recent {
            score -= if cfg.refresh_seed > 0 { 11.0 } else { 7.5 };
        }
        if cfg.refresh_seed > 0 {
            score += hash_jitter(&cand.key, cfg.refresh_seed);
        }

        if score < -10.0 {
            continue;
        }
        pool.push((score, cand));
    }

    pool.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    let max_per_artist = cfg.max_per_artist.max(1);
    let max_seed_artist = if cfg.max_seed_artist > 0 {
        cfg.max_seed_artist
    } else {
        max_per_artist
    };
    let min_gap = cfg.min_artist_gap;
    let target_limit = cfg.limit.max(1);

    let mut chosen: Vec<Track> = Vec::with_capacity(target_limit);
    let mut chosen_artists: Vec<String> = Vec::with_capacity(target_limit);
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let mut used: Vec<bool> = vec![false; pool.len()];
    let mut discovery_count = 0usize;

    for slot in 0..target_limit {
        let want_discovery = cfg.discovery_ratio > 0.0
            && (discovery_count as f64) < ((slot + 1) as f64 * cfg.discovery_ratio);

        let mut best_idx: Option<usize> = None;
        let mut best_adj = f64::NEG_INFINITY;

        for (i, (score, cand)) in pool.iter().enumerate() {
            if used[i] {
                continue;
            }
            let art = &cand.primary_artist;
            let cap = if seed_norm.as_deref() == Some(art.as_str()) {
                max_seed_artist
            } else {
                max_per_artist
            };
            let cnt = *artist_counts.get(art).unwrap_or(&0);
            if cnt >= cap {
                continue;
            }

            let recently_used = min_gap > 0
                && chosen_artists
                    .iter()
                    .rev()
                    .take(min_gap)
                    .any(|prev| prev == art);
            if recently_used {
                continue;
            }

            let mut adj = *score;
            if want_discovery && cand.is_discovery {
                adj += 8.0;
            }
            if adj > best_adj {
                best_adj = adj;
                best_idx = Some(i);
            }
        }

        // Relax gap constraint only if strict gap left no candidates (never exceed artist cap)
        if best_idx.is_none() && min_gap > 0 {
            for (i, (score, cand)) in pool.iter().enumerate() {
                if used[i] {
                    continue;
                }
                let art = &cand.primary_artist;
                let cap = if seed_norm.as_deref() == Some(art.as_str()) {
                    max_seed_artist
                } else {
                    max_per_artist
                };
                if *artist_counts.get(art).unwrap_or(&0) >= cap {
                    continue;
                }
                if chosen_artists.last().map(|s| s.as_str()) == Some(art.as_str()) {
                    continue;
                }
                if *score > best_adj {
                    best_adj = *score;
                    best_idx = Some(i);
                }
            }
        }

        let Some(idx) = best_idx else {
            break;
        };
        used[idx] = true;
        let (_, cand) = &pool[idx];
        *artist_counts.entry(cand.primary_artist.clone()).or_insert(0) += 1;
        chosen_artists.push(cand.primary_artist.clone());
        if cand.is_discovery {
            discovery_count += 1;
        }
        chosen.push(cand.track.clone());
    }

    chosen
}

pub fn cluster_seed_artists(graphs: &[DeezerArtistGraph], max_clusters: usize) -> Vec<Vec<usize>> {
    if graphs.is_empty() {
        return Vec::new();
    }
    let related_sets: Vec<HashSet<String>> = graphs
        .iter()
        .map(|g| {
            let mut s: HashSet<String> = g
                .related
                .iter()
                .map(|r| normalize_artist(&r.name))
                .collect();
            s.insert(normalize_artist(&g.artist.name));
            s
        })
        .collect();

    let mut clusters: Vec<Vec<usize>> = Vec::new();
    for i in 0..graphs.len() {
        let norm_i = normalize_artist(&graphs[i].artist.name);
        let mut assigned = false;
        for cl in &mut clusters {
            let matches_cluster = cl.iter().any(|&j| {
                let norm_j = normalize_artist(&graphs[j].artist.name);
                let direct = related_sets[i].contains(&norm_j) || related_sets[j].contains(&norm_i);
                let shared = related_sets[i].intersection(&related_sets[j]).count();
                direct || shared >= 2
            });
            if matches_cluster {
                cl.push(i);
                assigned = true;
                break;
            }
        }
        if !assigned {
            if clusters.len() < max_clusters {
                clusters.push(vec![i]);
            } else if let Some(smallest) = clusters.iter_mut().min_by_key(|c| c.len()) {
                smallest.push(i);
            }
        }
    }
    clusters
}

pub struct RecommendService {
    deezer_artist_id_cache: Mutex<LruCache<String, Option<DeezerArtist>>>,
    deezer_graph_cache: Mutex<LruCache<u64, (Instant, DeezerArtistGraph)>>,
    deezer_top_cache: Mutex<LruCache<u64, (Instant, Vec<Track>)>>,
    ytm_radio_cache: Mutex<LruCache<String, (Instant, Vec<Track>)>>,
    explore_cache: Mutex<LruCache<String, (Instant, ExploreResponse)>>,
    deezer_album_cache: Mutex<LruCache<String, (Instant, PlaylistDetail)>>,
    artist_detail_cache: Mutex<LruCache<String, (Instant, ArtistDetail)>>,
    deezer_sem: Arc<Semaphore>,
}

impl Default for RecommendService {
    fn default() -> Self {
        Self::new()
    }
}

impl RecommendService {
    pub fn new() -> Self {
        Self {
            deezer_artist_id_cache: Mutex::new(LruCache::new(NonZeroUsize::new(500).unwrap())),
            deezer_graph_cache: Mutex::new(LruCache::new(NonZeroUsize::new(200).unwrap())),
            deezer_top_cache: Mutex::new(LruCache::new(NonZeroUsize::new(300).unwrap())),
            ytm_radio_cache: Mutex::new(LruCache::new(NonZeroUsize::new(200).unwrap())),
            explore_cache: Mutex::new(LruCache::new(NonZeroUsize::new(16).unwrap())),
            deezer_album_cache: Mutex::new(LruCache::new(NonZeroUsize::new(80).unwrap())),
            artist_detail_cache: Mutex::new(LruCache::new(NonZeroUsize::new(80).unwrap())),
            deezer_sem: Arc::new(Semaphore::new(4)),
        }
    }

    pub async fn fetch_explore(
        &self,
        client: &Client,
        force_refresh: bool,
        region_opt: Option<&str>,
    ) -> ExploreResponse {
        let region = sanitize_region_code(region_opt);
        if !force_refresh {
            let mut guard = self.explore_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&region) {
                if ts.elapsed() < DEEZER_GRAPH_TTL {
                    return cached.clone();
                }
            }
        }

        let current_year = current_utc_year();
        let min_new_year = current_year.saturating_sub(1);

        // Primary: Apple Music Marketing Tools v2 regional charts (real recent releases, zero geo-blocks)
        let am_albums_url = format!(
            "https://rss.applemarketingtools.com/api/v2/{region}/music/most-played/40/albums.json"
        );
        let am_tracks_url = format!(
            "https://rss.applemarketingtools.com/api/v2/{region}/music/most-played/30/songs.json"
        );
        let am_albums_fut = async {
            let resp = client
                .get(&am_albums_url)
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await;
            match resp {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_apple_v2_albums(&v, min_new_year))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };
        let am_tracks_fut = async {
            let resp = client
                .get(&am_tracks_url)
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await;
            match resp {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_apple_v2_tracks(&v, min_new_year))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let (mut hot_albums, mut hot_tracks) = tokio::join!(am_albums_fut, am_tracks_fut);
        let mut hot_artists: Vec<ArtistSummary> = Vec::new();

        // Fallback to Deezer charts / regional iTunes RSS if Apple v2 feed is unreachable
        if hot_albums.is_empty() || hot_tracks.is_empty() {
            let dz_albums_fut = async {
                if !hot_albums.is_empty() {
                    return Vec::new();
                }
                let resp = client
                    .get("https://api.deezer.com/chart/0/albums?limit=30")
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await;
                match resp {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| filter_recent_albums(parse_deezer_chart_albums(&v), min_new_year))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            let dz_tracks_fut = async {
                if !hot_tracks.is_empty() {
                    return Vec::new();
                }
                let resp = client
                    .get("https://api.deezer.com/chart/0/tracks?limit=24")
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await;
                match resp {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_deezer_tracks(&v, Some("Hot & New")))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            let (dz_a, dz_t) = tokio::join!(dz_albums_fut, dz_tracks_fut);
            if hot_albums.is_empty() {
                hot_albums = dz_a;
            }
            if hot_tracks.is_empty() {
                hot_tracks = dz_t;
            }
        }

        if hot_albums.is_empty() || hot_tracks.is_empty() {
            let it_albums_url = format!("https://itunes.apple.com/{region}/rss/topalbums/limit=40/json");
            let it_tracks_url = format!("https://itunes.apple.com/{region}/rss/topsongs/limit=30/json");
            let it_albums_fut = async {
                if !hot_albums.is_empty() {
                    return Vec::new();
                }
                let resp = client
                    .get(&it_albums_url)
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await;
                match resp {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| filter_recent_albums(parse_itunes_chart_albums(&v), min_new_year))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            let it_tracks_fut = async {
                if !hot_tracks.is_empty() {
                    return Vec::new();
                }
                let resp = client
                    .get(&it_tracks_url)
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await;
                match resp {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_itunes_chart_tracks(&v))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            let (it_albums, it_tracks) = tokio::join!(it_albums_fut, it_tracks_fut);
            if hot_albums.is_empty() {
                hot_albums = it_albums;
            }
            if hot_tracks.is_empty() {
                hot_tracks = it_tracks;
            }
        }

        if hot_artists.is_empty() && !hot_albums.is_empty() {
            let mut seen = HashSet::new();
            for alb in &hot_albums {
                let norm = normalize_artist(&alb.artist);
                if norm.is_empty() || norm == "various artists" || !seen.insert(norm) {
                    continue;
                }
                let id = alb
                    .artist_id
                    .clone()
                    .unwrap_or_else(|| format!("name:{}", alb.artist));
                hot_artists.push(ArtistSummary {
                    id,
                    name: alb.artist.clone(),
                    picture: alb.cover.clone(),
                    fans: 0,
                    source: if alb.id.starts_with("it-") {
                        "itunes".to_string()
                    } else {
                        "deezer".to_string()
                    },
                });
                if hot_artists.len() >= 12 {
                    break;
                }
            }
        }

        let result = ExploreResponse {
            hot_albums,
            hot_tracks,
            hot_artists,
        };

        if !result.hot_albums.is_empty() || !result.hot_tracks.is_empty() {
            self.explore_cache
                .lock()
                .await
                .put(region, (Instant::now(), result.clone()));
        }
        result
    }

    pub async fn fetch_artist_detail(
        &self,
        client: &Client,
        id_or_name: &str,
        name_hint: Option<&str>,
    ) -> Result<ArtistDetail, String> {
        let raw_key = id_or_name.trim();
        let cache_key = if raw_key.is_empty() {
            name_hint.unwrap_or("").trim().to_lowercase()
        } else {
            raw_key.to_lowercase()
        };
        if cache_key.is_empty() {
            return Err("Artist id or name is required".to_string());
        }

        {
            let mut guard = self.artist_detail_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < DEEZER_GRAPH_TTL {
                    return Ok(cached.clone());
                }
            }
        }

        let mut detail = if !raw_key.is_empty() && raw_key.chars().all(|c| c.is_ascii_digit()) {
            self.fetch_deezer_artist_detail_by_id(client, raw_key).await
        } else if let Some(digits) = raw_key.strip_prefix("it-") {
            if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
                Err("Invalid iTunes artist id".to_string())
            } else {
                self.fetch_itunes_artist_detail_by_id(client, digits).await
            }
        } else {
            let query_name = raw_key
                .strip_prefix("name:")
                .or(name_hint)
                .unwrap_or(raw_key)
                .trim();
            if query_name.is_empty() {
                return Err("Artist name is required".to_string());
            }
            if let Some(dz) = self.lookup_deezer_artist(client, query_name).await {
                match self
                    .fetch_deezer_artist_detail_by_id(client, &dz.id.to_string())
                    .await
                {
                    Ok(d) => Ok(d),
                    Err(_) => self.fetch_itunes_artist_by_name(client, query_name).await,
                }
            } else {
                self.fetch_itunes_artist_by_name(client, query_name).await
            }
        }?;

        // In regions where Deezer geo-restricts /albums & /top, /artist/{id} still succeeds
        // with empty arrays. Always hydrate missing discography & top tracks from iTunes!
        if detail.source == "deezer"
            && (detail.albums.is_empty() || detail.top_tracks.is_empty())
        {
            if let Ok(it) = self.fetch_itunes_artist_by_name(client, &detail.name).await {
                merge_artist_fallback(&mut detail, it);
            }
        } else if detail.source == "itunes"
            && (detail.related_artists.is_empty() || detail.picture.is_empty())
        {
            if let Some(dz) = self.lookup_deezer_artist(client, &detail.name).await {
                let dz_pic = clean_deezer_image(&dz.picture);
                if !dz_pic.is_empty() {
                    detail.picture = dz_pic.clone();
                    detail.banner = dz_pic;
                }
                if let Ok(dz_full) = self
                    .fetch_deezer_artist_detail_by_id(client, &dz.id.to_string())
                    .await
                {
                    if detail.related_artists.is_empty() && !dz_full.related_artists.is_empty() {
                        detail.related_artists = dz_full.related_artists;
                    }
                    if detail.albums.is_empty() && !dz_full.albums.is_empty() {
                        detail.albums = dz_full.albums;
                        detail.album_count = detail.albums.len();
                    }
                    if detail.top_tracks.is_empty() && !dz_full.top_tracks.is_empty() {
                        detail.top_tracks = dz_full.top_tracks;
                    }
                }
            }
        }

        // Only cache non-empty discographies so transient misses can retry cleanly
        if !detail.albums.is_empty() || !detail.top_tracks.is_empty() {
            self.artist_detail_cache
                .lock()
                .await
                .put(cache_key, (Instant::now(), detail.clone()));
        }
        Ok(detail)
    }

    async fn fetch_deezer_artist_detail_by_id(
        &self,
        client: &Client,
        artist_id: &str,
    ) -> Result<ArtistDetail, String> {
        let info_fut = async {
            let _permit = self.deezer_sem.acquire().await.ok()?;
            let resp = client
                .get(format!("https://api.deezer.com/artist/{artist_id}"))
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            resp.json::<Value>().await.ok()
        };

        let top_fut = async {
            let Ok(_permit) = self.deezer_sem.acquire().await else {
                return Vec::new();
            };
            let Ok(resp) = client
                .get(format!("https://api.deezer.com/artist/{artist_id}/top"))
                .query(&[("limit", "15")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            else {
                return Vec::new();
            };
            if !resp.status().is_success() {
                return Vec::new();
            }
            resp.json::<Value>()
                .await
                .map(|v| parse_deezer_tracks(&v, None))
                .unwrap_or_default()
        };

        let albums_fut = async {
            let Ok(_permit) = self.deezer_sem.acquire().await else {
                return Value::Null;
            };
            let Ok(resp) = client
                .get(format!("https://api.deezer.com/artist/{artist_id}/albums"))
                .query(&[("limit", "30")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            else {
                return Value::Null;
            };
            if !resp.status().is_success() {
                return Value::Null;
            }
            resp.json::<Value>().await.unwrap_or(Value::Null)
        };

        let related_fut = async {
            let Ok(_permit) = self.deezer_sem.acquire().await else {
                return Vec::new();
            };
            let Ok(resp) = client
                .get(format!("https://api.deezer.com/artist/{artist_id}/related"))
                .query(&[("limit", "12")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            else {
                return Vec::new();
            };
            if !resp.status().is_success() {
                return Vec::new();
            }
            resp.json::<Value>()
                .await
                .map(|v| parse_deezer_chart_artists(&v))
                .unwrap_or_default()
        };

        let (info_opt, top_tracks, albums_val, related_artists) =
            tokio::join!(info_fut, top_fut, albums_fut, related_fut);

        let info = info_opt.ok_or_else(|| "Artist not found on Deezer".to_string())?;
        if info.get("error").is_some() {
            return Err("Artist not found on Deezer".to_string());
        }
        let name = info
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            return Err("Artist missing name".to_string());
        }
        let picture = info
            .get("picture_xl")
            .or_else(|| info.get("picture_big"))
            .or_else(|| info.get("picture_medium"))
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .unwrap_or_default();
        let fans = info.get("nb_fan").and_then(Value::as_u64).unwrap_or(0);
        let album_count = info.get("nb_album").and_then(Value::as_u64).unwrap_or(0) as usize;
        let albums = dedupe_and_sort_albums(parse_deezer_artist_albums(&albums_val, &name, artist_id));
        let banner = if !picture.is_empty() {
            picture.clone()
        } else {
            albums.first().map(|a| a.cover.clone()).unwrap_or_default()
        };

        Ok(ArtistDetail {
            id: artist_id.to_string(),
            name,
            picture,
            banner,
            fans,
            album_count: album_count.max(albums.len()),
            source: "deezer".to_string(),
            top_tracks,
            albums,
            related_artists,
        })
    }

    async fn fetch_itunes_artist_by_name(
        &self,
        client: &Client,
        name: &str,
    ) -> Result<ArtistDetail, String> {
        let resp = client
            .get("https://itunes.apple.com/search")
            .query(&[
                ("term", name),
                ("entity", "musicArtist"),
                ("limit", "5"),
            ])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| format!("Could not reach iTunes artist search: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("iTunes returned HTTP {}", resp.status().as_u16()));
        }
        let val: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid iTunes artist JSON: {e}"))?;
        let norm_target = normalize_artist(name);
        let results = val
            .get("results")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("Artist \"{name}\" not found"))?;
        let chosen = results
            .iter()
            .find(|r| {
                r.get("artistName")
                    .and_then(Value::as_str)
                    .is_some_and(|n| normalize_artist(n) == norm_target)
            })
            .or_else(|| results.first())
            .ok_or_else(|| format!("Artist \"{name}\" not found"))?;
        let artist_id = chosen
            .get("artistId")
            .and_then(Value::as_u64)
            .ok_or_else(|| format!("Artist \"{name}\" missing id"))?;
        self.fetch_itunes_artist_detail_by_id(client, &artist_id.to_string())
            .await
    }

    async fn fetch_itunes_artist_detail_by_id(
        &self,
        client: &Client,
        digits: &str,
    ) -> Result<ArtistDetail, String> {
        let albums_fut = async {
            let resp = client
                .get("https://itunes.apple.com/lookup")
                .query(&[("id", digits), ("entity", "album"), ("limit", "50")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            resp.json::<Value>().await.ok()
        };
        let songs_fut = async {
            let resp = client
                .get("https://itunes.apple.com/lookup")
                .query(&[("id", digits), ("entity", "song"), ("limit", "20")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            resp.json::<Value>().await.ok()
        };

        let (albums_opt, songs_opt) = tokio::join!(albums_fut, songs_fut);
        let albums_val = albums_opt.unwrap_or(Value::Null);
        let songs_val = songs_opt.unwrap_or(Value::Null);
        let mut detail = parse_itunes_artist_detail(&albums_val, &songs_val)
            .ok_or_else(|| "Artist not found on iTunes".to_string())?;

        // Some regional/indie artists return 0 rows on /lookup; top up via /search?attribute=artistTerm
        if detail.albums.is_empty() && !detail.name.is_empty() {
            if let Ok(resp) = client
                .get("https://itunes.apple.com/search")
                .query(&[
                    ("term", detail.name.as_str()),
                    ("entity", "album"),
                    ("attribute", "artistTerm"),
                    ("limit", "30"),
                ])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<Value>().await {
                        let target_norm = normalize_artist(&detail.name);
                        let filtered: Vec<ExploreAlbum> = parse_itunes_search_albums(&val)
                            .into_iter()
                            .filter(|a| {
                                let an = normalize_artist(&a.artist);
                                an == target_norm || an.contains(&target_norm)
                            })
                            .collect();
                        let deduped = dedupe_and_sort_albums(filtered);
                        if !deduped.is_empty() {
                            if detail.picture.is_empty() {
                                detail.picture = deduped[0].cover.clone();
                                detail.banner = deduped[0].cover.clone();
                            }
                            detail.album_count = deduped.len();
                            detail.albums = deduped;
                        }
                    }
                }
            }
        }

        Ok(detail)
    }

    pub async fn search_catalog(
        &self,
        client: &Client,
        jiosaavn: &JioSaavnService,
        youtube: &YouTubeService,
        artwork: &ArtworkService,
        spotify: &SpotifyService,
        query: &str,
        limit: usize,
    ) -> UnifiedSearchResponse {
        let q = query.trim();
        let track_limit = limit.clamp(1, 24);

        let tracks_fut = async {
            let mut tracks = jiosaavn
                .search_songs(client, q, track_limit)
                .await
                .unwrap_or_default();
            if tracks.len() < 8 {
                if let Ok(mut yt_tracks) = youtube.search_tracks(client, q, track_limit).await {
                    let mut seen: HashSet<String> = tracks
                        .iter()
                        .map(|t| normalize_track_key(&t.title, &t.artist))
                        .collect();
                    let need = track_limit.saturating_sub(tracks.len());
                    let mut added = Vec::new();
                    for tr in yt_tracks.drain(..) {
                        if seen.insert(normalize_track_key(&tr.title, &tr.artist)) {
                            added.push(tr);
                            if added.len() >= need {
                                break;
                            }
                        }
                    }
                    if !added.is_empty() {
                        artwork.hydrate_tracks(client, spotify, &mut added, 12).await;
                        tracks.extend(added);
                    }
                }
            }
            if !tracks.is_empty() {
                return tracks;
            }
            // Fallback to Deezer tracks when both JioSaavn and YouTube return empty
            let _permit = self.deezer_sem.acquire().await.ok();
            let resp = client
                .get("https://api.deezer.com/search/track")
                .query(&[("q", q), ("limit", "16")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await;
            match resp {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_deezer_tracks(&v, None))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let albums_fut = async {
            let dz_albums = {
                let _permit = self.deezer_sem.acquire().await.ok();
                match client
                    .get("https://api.deezer.com/search/album")
                    .query(&[("q", q), ("limit", "14")])
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_deezer_chart_albums(&v))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            if !dz_albums.is_empty() {
                return dz_albums;
            }
            match client
                .get("https://itunes.apple.com/search")
                .query(&[("term", q), ("entity", "album"), ("limit", "14")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_itunes_search_albums(&v))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let artists_fut = async {
            let dz_artists = {
                let _permit = self.deezer_sem.acquire().await.ok();
                match client
                    .get("https://api.deezer.com/search/artist")
                    .query(&[("q", q), ("limit", "12")])
                    .header("User-Agent", BROWSER_UA)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_deezer_chart_artists(&v))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            };
            if !dz_artists.is_empty() {
                return dz_artists;
            }
            match client
                .get("https://itunes.apple.com/search")
                .query(&[("term", q), ("entity", "musicArtist"), ("limit", "10")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_itunes_search_artists(&v))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let (tracks, mut albums, mut artists) = tokio::join!(tracks_fut, albums_fut, artists_fut);

        let q_norm = normalize_artist(q);
        albums.sort_by_key(|a| {
            let t = normalize_artist(&a.title);
            let ar = normalize_artist(&a.artist);
            if t == q_norm {
                0
            } else if t.starts_with(&q_norm) {
                1
            } else if ar == q_norm {
                2
            } else if t.contains(&q_norm) || ar.contains(&q_norm) {
                3
            } else {
                4
            }
        });
        artists.sort_by(|a, b| {
            let score = |x: &ArtistSummary| {
                let n = normalize_artist(&x.name);
                let tier = if n == q_norm {
                    0
                } else if n.starts_with(&q_norm) {
                    1
                } else if n.contains(&q_norm) {
                    2
                } else {
                    3
                };
                (tier, std::cmp::Reverse(x.fans))
            };
            score(a).cmp(&score(b))
        });

        // Enrich missing or placeholder artist pictures from matching albums/tracks
        for artist in &mut artists {
            artist.picture = clean_deezer_image(&artist.picture);
            if !artist.picture.is_empty() {
                continue;
            }
            let norm = normalize_artist(&artist.name);
            if let Some(alb) = albums
                .iter()
                .find(|a| !a.cover.is_empty() && normalize_artist(&a.artist) == norm)
            {
                artist.picture = alb.cover.clone();
            } else if let Some(tr) = tracks
                .iter()
                .find(|t| !t.thumbnail.is_empty() && normalize_artist(&t.artist) == norm)
            {
                artist.picture = tr.thumbnail.clone();
            }
        }

        UnifiedSearchResponse {
            query: q.to_string(),
            tracks,
            albums,
            artists,
        }
    }

    pub async fn fetch_deezer_album(
        &self,
        client: &Client,
        album_id: &str,
    ) -> Result<PlaylistDetail, String> {
        let clean_id = album_id.trim();
        let is_itunes = clean_id.starts_with("it-");
        let digits = clean_id.strip_prefix("it-").unwrap_or(clean_id);
        if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return Err("Invalid album id".to_string());
        }

        {
            let mut guard = self.deezer_album_cache.lock().await;
            if let Some((ts, cached)) = guard.get(clean_id) {
                if ts.elapsed() < DEEZER_GRAPH_TTL {
                    return Ok(cached.clone());
                }
            }
        }

        let detail = if is_itunes {
            let url = format!("https://itunes.apple.com/lookup?id={digits}&entity=song");
            let resp = client
                .get(&url)
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(9))
                .send()
                .await
                .map_err(|e| format!("Could not reach iTunes album API: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("iTunes returned HTTP {}", resp.status().as_u16()));
            }
            let val: Value = resp
                .json()
                .await
                .map_err(|e| format!("Invalid iTunes album JSON: {e}"))?;
            parse_itunes_album_detail(&val)
                .ok_or_else(|| "Album not found or empty".to_string())?
        } else {
            let url = format!("https://api.deezer.com/album/{digits}");
            let resp = client
                .get(&url)
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(9))
                .send()
                .await
                .map_err(|e| format!("Could not reach Deezer album API: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Deezer returned HTTP {}", resp.status().as_u16()));
            }
            let val: Value = resp
                .json()
                .await
                .map_err(|e| format!("Invalid Deezer album JSON: {e}"))?;
            parse_deezer_album_detail(&val)
                .ok_or_else(|| "Album not found or empty".to_string())?
        };

        self.deezer_album_cache
            .lock()
            .await
            .put(clean_id.to_string(), (Instant::now(), detail.clone()));

        Ok(detail)
    }

    pub async fn fetch_ytm_radio(&self, client: &Client, video_id: &str) -> Vec<Track> {
        let Ok(vid) = validate_video_id(video_id) else {
            return Vec::new();
        };

        {
            let mut guard = self.ytm_radio_cache.lock().await;
            if let Some((ts, cached)) = guard.get(vid) {
                if ts.elapsed() < YTM_RADIO_TTL {
                    return cached.clone();
                }
            }
        }

        let resp = client
            .post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false")
            .header("User-Agent", BROWSER_UA)
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(&json!({
                "context": {
                    "client": {
                        "clientName": "WEB_REMIX",
                        "clientVersion": YTM_CLIENT_VERSION,
                        "hl": "en",
                        "gl": "US"
                    }
                },
                "videoId": vid,
                "playlistId": format!("RDAMVM{vid}"),
                "isAudioOnly": true,
                "enablePersistentPlaylistPanel": true,
                "params": "wAEB"
            }))
            .timeout(Duration::from_secs(8))
            .send()
            .await;

        let tracks = match resp {
            Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                Ok(data) => parse_ytm_next_response(&data),
                Err(_) => Vec::new(),
            },
            _ => Vec::new(),
        };

        if !tracks.is_empty() {
            self.ytm_radio_cache
                .lock()
                .await
                .put(vid.to_string(), (Instant::now(), tracks.clone()));
        }
        tracks
    }

    async fn lookup_deezer_artist(&self, client: &Client, artist_name: &str) -> Option<DeezerArtist> {
        let norm = normalize_artist(artist_name);
        if norm.is_empty() {
            return None;
        }
        {
            let mut guard = self.deezer_artist_id_cache.lock().await;
            if let Some(hit) = guard.get(&norm) {
                return hit.clone();
            }
        }

        let _permit = self.deezer_sem.acquire().await.ok()?;
        let resp = client
            .get("https://api.deezer.com/search/artist")
            .query(&[("q", artist_name.trim()), ("limit", "5")])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        let val: Value = resp.json().await.ok()?;
        if val.get("error").is_some() {
            return None;
        }

        let candidates = val.get("data").and_then(Value::as_array)?;
        let mut best: Option<(u64, DeezerArtist)> = None;

        for item in candidates {
            let Some(id) = item.get("id").and_then(Value::as_u64) else {
                continue;
            };
            let Some(name) = item.get("name").and_then(Value::as_str) else {
                continue;
            };
            let cand_norm = normalize_artist(name);
            let fans = item.get("nb_fan").and_then(Value::as_u64).unwrap_or(0);
            let exact_bonus = if cand_norm == norm {
                1_000_000_000
            } else if cand_norm.contains(&norm) || norm.contains(&cand_norm) {
                100_000_000
            } else {
                0
            };
            let score = exact_bonus + fans;
            if best.as_ref().is_none_or(|(s, _)| score > *s) {
                let picture = item
                    .get("picture_xl")
                    .or_else(|| item.get("picture_big"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                best = Some((
                    score,
                    DeezerArtist {
                        id,
                        name: name.trim().to_string(),
                        picture,
                    },
                ));
            }
        }

        let chosen = best.map(|(_, a)| a);
        self.deezer_artist_id_cache
            .lock()
            .await
            .put(norm, chosen.clone());
        chosen
    }

    async fn fetch_deezer_artist_top(
        &self,
        client: &Client,
        artist_id: u64,
        limit: usize,
        reason: Option<&str>,
    ) -> Vec<Track> {
        {
            let mut guard = self.deezer_top_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&artist_id) {
                if ts.elapsed() < DEEZER_GRAPH_TTL {
                    return cached
                        .iter()
                        .take(limit)
                        .cloned()
                        .map(|mut t| {
                            t.reason = reason.map(ToString::to_string);
                            t
                        })
                        .collect();
                }
            }
        }

        let Ok(_permit) = self.deezer_sem.acquire().await else {
            return Vec::new();
        };
        let resp = client
            .get(format!("https://api.deezer.com/artist/{artist_id}/top"))
            .query(&[("limit", &limit.max(8).to_string())])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(6))
            .send()
            .await;

        let tracks = match resp {
            Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                Ok(v) => parse_deezer_tracks(&v, None),
                Err(_) => Vec::new(),
            },
            _ => Vec::new(),
        };

        if !tracks.is_empty() {
            self.deezer_top_cache
                .lock()
                .await
                .put(artist_id, (Instant::now(), tracks.clone()));
        }

        tracks
            .into_iter()
            .take(limit)
            .map(|mut t| {
                t.reason = reason.map(ToString::to_string);
                t
            })
            .collect()
    }

    pub async fn fetch_deezer_artist_graph(
        &self,
        client: &Client,
        artist_name: &str,
    ) -> Option<DeezerArtistGraph> {
        let artist = self.lookup_deezer_artist(client, artist_name).await?;
        {
            let mut guard = self.deezer_graph_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&artist.id) {
                if ts.elapsed() < DEEZER_GRAPH_TTL {
                    return Some(cached.clone());
                }
            }
        }

        let aid = artist.id;
        let rel_fut = async {
            let Ok(_p) = self.deezer_sem.acquire().await else {
                return Vec::new();
            };
            match client
                .get(format!("https://api.deezer.com/artist/{aid}/related"))
                .query(&[("limit", "16")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_deezer_artists(&v))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let radio_fut = async {
            let Ok(_p) = self.deezer_sem.acquire().await else {
                return Vec::new();
            };
            match client
                .get(format!("https://api.deezer.com/artist/{aid}/radio"))
                .query(&[("limit", "25")])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .map(|v| parse_deezer_tracks(&v, None))
                    .unwrap_or_default(),
                _ => Vec::new(),
            }
        };

        let top_fut = self.fetch_deezer_artist_top(client, aid, 10, None);

        let (related, radio_tracks, top_tracks) = tokio::join!(rel_fut, radio_fut, top_fut);

        if related.is_empty() && radio_tracks.is_empty() && top_tracks.is_empty() {
            return None;
        }

        let graph = DeezerArtistGraph {
            artist,
            related,
            radio_tracks,
            top_tracks,
        };
        self.deezer_graph_cache
            .lock()
            .await
            .put(aid, (Instant::now(), graph.clone()));
        Some(graph)
    }

    async fn fetch_artist_latest_album(
        &self,
        client: &Client,
        artist_name: &str,
    ) -> Option<ExploreAlbum> {
        let trimmed = artist_name.trim();
        let target_norm = normalize_artist(trimmed);
        if target_norm.is_empty() {
            return None;
        }
        let val = client
            .get("https://itunes.apple.com/search")
            .query(&[
                ("term", trimmed),
                ("entity", "album"),
                ("limit", "10"),
            ])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?
            .json::<Value>()
            .await
            .ok()?;

        let mut matches: Vec<ExploreAlbum> = parse_itunes_search_albums(&val)
            .into_iter()
            .filter(|a| artist_matches_target(&a.artist, &target_norm) && !a.cover.is_empty())
            .collect();
        if matches.is_empty() {
            return None;
        }
        matches.sort_by(|a, b| {
            let ya = a.year.parse::<u32>().unwrap_or(0);
            let yb = b.year.parse::<u32>().unwrap_or(0);
            yb.cmp(&ya)
                .then_with(|| (b.track_count >= 2).cmp(&(a.track_count >= 2)))
                .then_with(|| b.track_count.cmp(&a.track_count))
        });
        matches.into_iter().next()
    }

    async fn fetch_album_for_seed_track(
        &self,
        client: &Client,
        seed: &TasteTrackSeed,
    ) -> Option<ExploreAlbum> {
        let target_artist = normalize_artist(&seed.artist);
        let target_title = normalize_title_only(&seed.title);
        if target_artist.is_empty() || target_title.is_empty() {
            return None;
        }
        let primary_artist = ARTIST_SPLIT_RE
            .split(&seed.artist)
            .next()
            .unwrap_or(&seed.artist)
            .trim();
        let term = format!("{} {}", seed.title, primary_artist);
        let val = client
            .get("https://itunes.apple.com/search")
            .query(&[("term", term.as_str()), ("entity", "song"), ("limit", "5")])
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?
            .json::<Value>()
            .await
            .ok()?;

        let results = val.get("results").and_then(Value::as_array)?;
        let mut best: Option<(i32, ExploreAlbum)> = None;
        for item in results {
            let Some(col_id) = item.get("collectionId").and_then(Value::as_u64) else {
                continue;
            };
            let Some(col_name) = item.get("collectionName").and_then(Value::as_str) else {
                continue;
            };
            let artist_name = item.get("artistName").and_then(Value::as_str).unwrap_or("");
            let track_name = item.get("trackName").and_then(Value::as_str).unwrap_or("");
            if !artist_matches_target(artist_name, &target_artist) {
                continue;
            }
            if normalize_title_only(track_name) != target_title {
                continue;
            }
            let art = item
                .get("artworkUrl100")
                .and_then(Value::as_str)
                .unwrap_or("")
                .replace("100x100bb", "600x600bb");
            if art.is_empty() {
                continue;
            }
            let year = item
                .get("releaseDate")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(4)
                .collect::<String>();
            let track_count = item.get("trackCount").and_then(Value::as_u64).unwrap_or(0) as usize;
            let is_full_album = !col_name.to_lowercase().ends_with("- single");
            let score = (if is_full_album { 100 } else { 0 }) + track_count.min(20) as i32;
            let cand = ExploreAlbum {
                id: format!("it-{col_id}"),
                title: col_name.trim().to_string(),
                artist: artist_name.trim().to_string(),
                artist_id: item
                    .get("artistId")
                    .and_then(Value::as_u64)
                    .map(|id| format!("it-{id}")),
                cover: art,
                year,
                track_count,
                record_type: Some("favorite_album".to_string()),
            };
            if best.as_ref().is_none_or(|(s, _)| score > *s) {
                best = Some((score, cand));
            }
        }
        best.map(|(_, alb)| alb)
    }

    async fn fetch_personalized_pick_albums(
        &self,
        client: &Client,
        top_artists: &[TasteArtistSeed],
        track_seeds: &[TasteTrackSeed],
    ) -> Vec<ExploreAlbum> {
        let mut seen_a = HashSet::new();
        let artist_targets: Vec<String> = top_artists
            .iter()
            .filter_map(|a| {
                let norm = normalize_artist(&a.name);
                if !norm.is_empty() && seen_a.insert(norm) {
                    Some(a.name.clone())
                } else {
                    None
                }
            })
            .take(5)
            .collect();

        let mut seen_sa = HashSet::new();
        let song_targets: Vec<TasteTrackSeed> = track_seeds
            .iter()
            .filter(|t| {
                let norm = normalize_artist(&t.artist);
                !norm.is_empty() && seen_sa.insert(norm)
            })
            .take(3)
            .cloned()
            .collect();

        let new_futs = artist_targets
            .iter()
            .map(|name| self.fetch_artist_latest_album(client, name));
        let song_futs = song_targets
            .iter()
            .map(|seed| self.fetch_album_for_seed_track(client, seed));

        let (new_res, song_res) = tokio::join!(join_all(new_futs), join_all(song_futs));
        let new_releases: Vec<ExploreAlbum> = new_res.into_iter().flatten().collect();
        let liked_albums: Vec<ExploreAlbum> = song_res.into_iter().flatten().collect();

        pick_best_personal_albums(new_releases, liked_albums, 6)
    }

    pub async fn generate_personalized_home(
        &self,
        client: &Client,
        spotify: &SpotifyService,
        youtube: &YouTubeService,
        req: &RecommendHomeRequest,
        access_token: Option<&str>,
    ) -> PersonalizedHomeResponse {
        // Fetch Spotify curated/personal feed concurrently with our recommendation graph
        let spotify_fut = spotify.fetch_home_feed(client, &req.saved_playlists, access_token);

        let mut initial_artists: Vec<TasteArtistSeed> = req
            .artist_seeds
            .iter()
            .filter(|a| !a.name.trim().is_empty() && a.weight > 0.0)
            .cloned()
            .collect();
        initial_artists.sort_by(|a, b| {
            b.weight
                .partial_cmp(&a.weight)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        // If user already has local seeds, kick off graph fetches in parallel with Spotify Home!
        let has_local_seeds = !initial_artists.is_empty() || !req.track_seeds.is_empty();

        // Pick up to 6 track seeds anchored by top artistSeeds order so multi-mood libraries stay balanced
        let mut distinct_track_seeds = Vec::with_capacity(6);
        let mut seen_track_artists = HashSet::new();
        for a in initial_artists.iter().take(10) {
            let a_norm = normalize_artist(&a.name);
            if a_norm.is_empty() || seen_track_artists.contains(&a_norm) {
                continue;
            }
            if let Some(ts) = req
                .track_seeds
                .iter()
                .find(|t| normalize_artist(&t.artist) == a_norm)
            {
                seen_track_artists.insert(a_norm);
                distinct_track_seeds.push(ts);
                if distinct_track_seeds.len() >= 6 {
                    break;
                }
            }
        }
        if distinct_track_seeds.len() < 6 {
            for ts in &req.track_seeds {
                let norm = normalize_artist(&ts.artist);
                if norm.is_empty() || seen_track_artists.insert(norm) {
                    distinct_track_seeds.push(ts);
                    if distinct_track_seeds.len() >= 6 {
                        break;
                    }
                }
            }
        }
        if distinct_track_seeds.len() < 6 {
            for ts in &req.track_seeds {
                if !distinct_track_seeds
                    .iter()
                    .any(|picked| picked.title == ts.title && picked.artist == ts.artist)
                {
                    distinct_track_seeds.push(ts);
                    if distinct_track_seeds.len() >= 6 {
                        break;
                    }
                }
            }
        }

        let (spotify_feed, local_graphs, local_ytm_tracks) = if has_local_seeds {
            let graph_futs = initial_artists
                .iter()
                .take(6)
                .map(|a| self.fetch_deezer_artist_graph(client, &a.name));

            let track_futs = distinct_track_seeds.into_iter().map(|ts| async move {
                let vid = match ts.id.as_deref().filter(|s| VIDEO_ID_RE.is_match(s)) {
                    Some(id) => Some(id.to_string()),
                    None if !ts.title.trim().is_empty() => youtube
                        .resolve_youtube_match(client, &ts.title, &ts.artist, Some(ts.duration))
                        .await
                        .ok()
                        .map(|r| r.video_id),
                    None => None,
                };
                match vid {
                    Some(id) => {
                        let tracks = self.fetch_ytm_radio(client, &id).await;
                        (ts.clone(), tracks)
                    }
                    None => (ts.clone(), Vec::new()),
                }
            });

            let (sf, graphs_opt, ytm_pairs) =
                tokio::join!(spotify_fut, join_all(graph_futs), join_all(track_futs));
            (
                sf,
                graphs_opt.into_iter().flatten().collect::<Vec<_>>(),
                ytm_pairs,
            )
        } else {
            let sf = spotify_fut.await;
            (sf, Vec::new(), Vec::new())
        };

        // Fold connected Spotify personal top tracks as soft seeds if user has few local seeds
        let mut effective_artists = initial_artists;
        let mut seen_artist_norms: HashSet<String> = effective_artists
            .iter()
            .map(|a| normalize_artist(&a.name))
            .collect();
        let mut extra_graphs = Vec::new();

        if effective_artists.len() < 4 {
            if let Some(ref personal) = spotify_feed.personal {
                let mut sp_seeds = Vec::new();
                for tr in &personal.top_tracks {
                    let norm = normalize_artist(&tr.artist);
                    if !norm.is_empty() && seen_artist_norms.insert(norm) {
                        let primary = ARTIST_SPLIT_RE
                            .split(&tr.artist)
                            .next()
                            .unwrap_or(&tr.artist)
                            .trim()
                            .to_string();
                        sp_seeds.push(TasteArtistSeed {
                            name: primary,
                            weight: 2.2,
                        });
                        if effective_artists.len() + sp_seeds.len() >= 6 {
                            break;
                        }
                    }
                }
                if !sp_seeds.is_empty() {
                    let futs = sp_seeds
                        .iter()
                        .map(|s| self.fetch_deezer_artist_graph(client, &s.name));
                    extra_graphs = join_all(futs).await.into_iter().flatten().collect();
                    effective_artists.extend(sp_seeds);
                }
            }
        }

        let mut graphs = local_graphs;
        graphs.extend(extra_graphs);

        if graphs.is_empty() && local_ytm_tracks.iter().all(|(_, v)| v.is_empty()) {
            let mut rec_tracks = spotify_feed.recommended_tracks;
            if req.refresh_seed > 0 {
                rec_tracks.sort_by(|a, b| {
                    let ja = hash_jitter(&normalize_track_key(&a.title, &a.artist), req.refresh_seed);
                    let jb = hash_jitter(&normalize_track_key(&b.title, &b.artist), req.refresh_seed);
                    jb.partial_cmp(&ja).unwrap_or(std::cmp::Ordering::Equal)
                });
            }
            return PersonalizedHomeResponse {
                mode: "discovery".to_string(),
                daily_mixes: Vec::new(),
                because_you_listened: None,
                recommended_tracks: rec_tracks,
                pick_albums: Vec::new(),
                playlists: spotify_feed.playlists,
                saved_playlists: spotify_feed.saved_playlists,
                personal: spotify_feed.personal,
                auth_error: spotify_feed.auth_error,
            };
        }

        let recent_keys: HashSet<String> = req.recent_keys.iter().cloned().collect();
        let liked_keys: HashSet<String> = req.liked_keys.iter().cloned().collect();
        let disliked_keys: HashSet<String> = req.disliked_keys.iter().cloned().collect();
        let disliked_artists: HashSet<String> = req
            .disliked_artists
            .iter()
            .map(|a| normalize_artist(a))
            .collect();
        let known_artists: HashSet<String> = effective_artists
            .iter()
            .map(|a| normalize_artist(&a.name))
            .collect();

        // Build YTM neighbor set & seed titles to verify Deezer artist identities
        let mut ytm_neighbor_artists: HashSet<String> = HashSet::new();
        let mut total_ytm_tracks = 0usize;
        for (_, ytm_tracks) in &local_ytm_tracks {
            total_ytm_tracks += ytm_tracks.len();
            for tr in ytm_tracks {
                let norm = normalize_artist(&tr.artist);
                if !norm.is_empty() {
                    ytm_neighbor_artists.insert(norm);
                }
            }
        }
        let has_rich_ytm = total_ytm_tracks >= 10 && ytm_neighbor_artists.len() >= 2;
        let mut seed_titles_by_artist: HashMap<String, HashSet<String>> = HashMap::new();
        for ts in &req.track_seeds {
            let a_norm = normalize_artist(&ts.artist);
            let t_norm = normalize_title_only(&ts.title);
            if !a_norm.is_empty() && !t_norm.is_empty() {
                seed_titles_by_artist
                    .entry(a_norm)
                    .or_default()
                    .insert(t_norm);
            }
        }

        // Filter out colliding Deezer artist graphs (keeping weights strictly paired with graphs)
        let mut verified_graphs: Vec<DeezerArtistGraph> = Vec::with_capacity(graphs.len());
        let mut verified_weights: Vec<f64> = Vec::with_capacity(graphs.len());
        let mut colliding_artists: HashSet<String> = HashSet::new();
        for (idx, g) in graphs.into_iter().enumerate() {
            if is_deezer_graph_consistent(
                &g,
                &known_artists,
                &ytm_neighbor_artists,
                &seed_titles_by_artist,
                has_rich_ytm,
            ) {
                let w = effective_artists
                    .get(idx)
                    .map(|a| a.weight.clamp(0.5, 25.0))
                    .unwrap_or(2.0);
                verified_graphs.push(g);
                verified_weights.push(w);
            } else {
                colliding_artists.insert(normalize_artist(&g.artist.name));
            }
        }
        let graphs = verified_graphs;

        // Find highest-consensus related artists (recommended by multiple verified seed artists!)
        let mut related_votes: HashMap<u64, (DeezerArtist, f64, usize, String)> = HashMap::new();
        for (idx, g) in graphs.iter().enumerate() {
            let seed_w = verified_weights.get(idx).copied().unwrap_or(2.0);
            for (rank_i, rel) in g.related.iter().enumerate() {
                let norm = normalize_artist(&rel.name);
                if disliked_artists.contains(&norm) || known_artists.contains(&norm) {
                    continue;
                }
                let rank_factor = 1.0 - (rank_i as f64 * 0.04).min(0.6);
                let entry = related_votes.entry(rel.id).or_insert_with(|| {
                    (rel.clone(), 0.0, 0, g.artist.name.clone())
                });
                entry.1 += seed_w * rank_factor;
                entry.2 += 1;
            }
        }

        let mut top_related: Vec<(DeezerArtist, f64, usize, String)> =
            related_votes.into_values().collect();
        top_related.sort_by(|a, b| {
            let sa = a.1 + (a.2 as f64 * 8.0);
            let sb = b.1 + (b.2 as f64 * 8.0);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });

        // Fetch top studio tracks for the top 6 consensus discovery artists in parallel
        let discovery_futs = top_related.iter().take(6).map(|(art, score, votes, via)| {
            let reason = if *votes >= 2 {
                "Matches your taste".to_string()
            } else {
                format!("Similar to {via}")
            };
            let s = *score + (*votes as f64 * 5.0);
            async move {
                let tracks = self
                    .fetch_deezer_artist_top(client, art.id, 6, Some(&reason))
                    .await;
                (tracks, s)
            }
        });
        let discovery_batches = join_all(discovery_futs).await;

        // 1. Build Main "Recommended For You" Feed (28 tracks)
        let mut all_entries: Vec<(Track, f64, bool)> = Vec::new();
        for (idx, g) in graphs.iter().enumerate() {
            let seed_w = verified_weights.get(idx).copied().unwrap_or(3.0).clamp(1.0, 20.0);
            let base = 11.5 + seed_w.ln_1p() * 4.5;

            for (pos, mut tr) in g.radio_tracks.iter().cloned().enumerate() {
                let is_disc = !known_artists.contains(&normalize_artist(&tr.artist));
                if tr.reason.is_none() {
                    tr.reason = Some(format!("Inspired by {}", g.artist.name));
                }
                let decay = (pos as f64) * 0.25;
                all_entries.push((tr, (base - decay).max(2.0), is_disc));
            }
            for (pos, mut tr) in g.top_tracks.iter().take(5).cloned().enumerate() {
                tr.reason = Some(format!("From {}", g.artist.name));
                all_entries.push((tr, (base - 2.5 - pos as f64 * 0.4).max(1.5), false));
            }
        }

        for (tracks, rel_score) in &discovery_batches {
            let base = 11.5 + rel_score.ln_1p() * 4.0;
            for (pos, tr) in tracks.iter().cloned().enumerate() {
                all_entries.push((tr, (base - pos as f64 * 0.5).max(3.0), true));
            }
        }

        // YouTube Music radio captures indie/regional scenes far more accurately than Deezer alone
        for (seed_tr, ytm_tracks) in &local_ytm_tracks {
            let base = 17.5 + seed_tr.weight.clamp(0.5, 15.0).ln_1p() * 4.0;
            for (pos, mut tr) in ytm_tracks.iter().cloned().enumerate() {
                let is_disc = !known_artists.contains(&normalize_artist(&tr.artist));
                tr.reason = Some(format!("Because you played {}", seed_tr.title));
                all_entries.push((tr, (base - pos as f64 * 0.3).max(3.0), is_disc));
            }
        }

        let fused_main = fuse_candidates(all_entries);
        let cooldown_keys: HashSet<String> = req.cooldown_keys.iter().cloned().collect();
        let boost_artists: HashMap<String, f64> = req
            .boost_artists
            .iter()
            .filter_map(|a| {
                let norm = normalize_artist(&a.name);
                if norm.is_empty() {
                    None
                } else {
                    Some((norm, a.weight.clamp(0.0, 4.0)))
                }
            })
            .collect();
        let discovery_ratio = req
            .discovery_ratio
            .unwrap_or(0.35)
            .clamp(0.20, 0.45);
        let main_cfg = RankConfig {
            recent_keys: recent_keys.clone(),
            cooldown_keys,
            disliked_keys: disliked_keys.clone(),
            disliked_artists: disliked_artists.clone(),
            known_artists: known_artists.clone(),
            boost_artists,
            max_per_artist: 2,
            max_seed_artist: 2,
            min_artist_gap: 2,
            discovery_ratio,
            refresh_seed: req.refresh_seed,
            limit: 28,
            ..Default::default()
        };
        let mut recommended_tracks = rank_and_diversify(fused_main.clone(), &main_cfg);

        // If taste pool was tiny, backfill gracefully with Spotify curated picks
        if recommended_tracks.len() < 16 {
            let mut have: HashSet<String> = recommended_tracks
                .iter()
                .map(|t| normalize_track_key(&t.title, &t.artist))
                .collect();
            for tr in &spotify_feed.recommended_tracks {
                let k = normalize_track_key(&tr.title, &tr.artist);
                if !disliked_keys.contains(&k) && have.insert(k) {
                    recommended_tracks.push(tr.clone());
                    if recommended_tracks.len() >= 28 {
                        break;
                    }
                }
            }
        }

        // 2. Build Taste-Clustered Daily Mixes (up to 4) + Discover Weekly
        let mut daily_mixes = Vec::new();
        let clusters = cluster_seed_artists(&graphs, 4);
        for (c_idx, member_indices) in clusters.iter().enumerate() {
            let mut mix_entries: Vec<(Track, f64, bool)> = Vec::new();
            let mut seed_names: Vec<String> = Vec::new();
            for &gi in member_indices {
                let g = &graphs[gi];
                seed_names.push(g.artist.name.clone());
                for (pos, tr) in g.radio_tracks.iter().cloned().enumerate() {
                    let is_disc = !known_artists.contains(&normalize_artist(&tr.artist));
                    mix_entries.push((tr, 15.0 - pos as f64 * 0.25, is_disc));
                }
                for (pos, tr) in g.top_tracks.iter().take(4).cloned().enumerate() {
                    mix_entries.push((tr, 13.0 - pos as f64 * 0.4, false));
                }
            }

            let mix_tracks = rank_and_diversify(
                fuse_candidates(mix_entries),
                &RankConfig {
                    recent_keys: recent_keys.clone(),
                    disliked_keys: disliked_keys.clone(),
                    disliked_artists: disliked_artists.clone(),
                    known_artists: known_artists.clone(),
                    max_per_artist: 2,
                    max_seed_artist: 3,
                    min_artist_gap: 2,
                    discovery_ratio: 0.25,
                    refresh_seed: req.refresh_seed.wrapping_add(c_idx as u64 + 1),
                    limit: 24,
                    ..Default::default()
                },
            );

            if mix_tracks.len() >= 6 {
                // Collect top 3 distinct artists in the mix for Spotify-style subtitle
                let mut sub_artists: Vec<String> = seed_names.clone();
                for tr in &mix_tracks {
                    if sub_artists.len() >= 3 {
                        break;
                    }
                    let primary = ARTIST_SPLIT_RE
                        .split(&tr.artist)
                        .next()
                        .unwrap_or(&tr.artist)
                        .trim()
                        .to_string();
                    if !sub_artists
                        .iter()
                        .any(|s| normalize_artist(s) == normalize_artist(&primary))
                    {
                        sub_artists.push(primary);
                    }
                }
                let subtitle = format!("{} and more", sub_artists.join(", "));
                let cover = mix_tracks
                    .first()
                    .map(|t| t.thumbnail.clone())
                    .unwrap_or_default();

                daily_mixes.push(PlaylistDetail {
                    id: format!("daily-mix-{}", c_idx + 1),
                    name: format!("Daily Mix {}", c_idx + 1),
                    subtitle,
                    cover,
                    track_count: mix_tracks.len(),
                    url: String::new(),
                    source: "daily-mix".to_string(),
                    artist: None,
                    artist_id: None,
                    year: None,
                    tracks: mix_tracks,
                });
            }
        }

        // Fill remaining Daily Mix slots (up to 4 total) from YTM seed radios so multi-mood
        // and indie/regional listeners each get distinct mixes across their top tastes.
        let non_empty_ytm: Vec<&(TasteTrackSeed, Vec<Track>)> = local_ytm_tracks
            .iter()
            .filter(|(_, tracks)| !tracks.is_empty())
            .collect();
        let max_daily_mixes = 4usize;
        if daily_mixes.len() < max_daily_mixes && !non_empty_ytm.is_empty() {
            let needed = max_daily_mixes - daily_mixes.len();
            let chunk_size = (non_empty_ytm.len() + needed - 1) / needed;
            for (chunk_idx, chunk) in non_empty_ytm.chunks(chunk_size.max(1)).enumerate() {
                if daily_mixes.len() >= max_daily_mixes {
                    break;
                }
                let mut mix_entries: Vec<(Track, f64, bool)> = Vec::new();
                let mut seed_names: Vec<String> = Vec::new();
                for (seed_tr, tracks) in chunk {
                    let primary = ARTIST_SPLIT_RE
                        .split(&seed_tr.artist)
                        .next()
                        .unwrap_or(&seed_tr.artist)
                        .trim()
                        .to_string();
                    if !primary.is_empty()
                        && !seed_names
                            .iter()
                            .any(|s| normalize_artist(s) == normalize_artist(&primary))
                    {
                        seed_names.push(primary);
                    }
                    for (pos, tr) in tracks.iter().cloned().enumerate() {
                        let is_disc = !known_artists.contains(&normalize_artist(&tr.artist));
                        mix_entries.push((tr, 17.0 - pos as f64 * 0.25, is_disc));
                    }
                }
                let mix_tracks = rank_and_diversify(
                    fuse_candidates(mix_entries),
                    &RankConfig {
                        recent_keys: recent_keys.clone(),
                        disliked_keys: disliked_keys.clone(),
                        disliked_artists: disliked_artists.clone(),
                        known_artists: known_artists.clone(),
                        max_per_artist: 2,
                        max_seed_artist: 3,
                        min_artist_gap: 2,
                        discovery_ratio: 0.30,
                        refresh_seed: req.refresh_seed.wrapping_add(11 + chunk_idx as u64),
                        limit: 24,
                        ..Default::default()
                    },
                );
                if mix_tracks.len() >= 6 {
                    let mut sub_artists = seed_names;
                    for tr in &mix_tracks {
                        if sub_artists.len() >= 3 {
                            break;
                        }
                        let primary = ARTIST_SPLIT_RE
                            .split(&tr.artist)
                            .next()
                            .unwrap_or(&tr.artist)
                            .trim()
                            .to_string();
                        if !sub_artists
                            .iter()
                            .any(|s| normalize_artist(s) == normalize_artist(&primary))
                        {
                            sub_artists.push(primary);
                        }
                    }
                    let mix_num = daily_mixes.len() + 1;
                    let cover = mix_tracks
                        .first()
                        .map(|t| t.thumbnail.clone())
                        .unwrap_or_default();
                    daily_mixes.push(PlaylistDetail {
                        id: format!("daily-mix-{mix_num}"),
                        name: format!("Daily Mix {mix_num}"),
                        subtitle: format!("{} and more", sub_artists.join(", ")),
                        cover,
                        track_count: mix_tracks.len(),
                        url: String::new(),
                        source: "daily-mix".to_string(),
                        artist: None,
                        artist_id: None,
                        year: None,
                        tracks: mix_tracks,
                    });
                }
            }
        }

        // Discover Weekly: strictly unplayed AND unliked fresh discovery tracks (max 1 per artist)
        let discover_pool: Vec<ScoredCandidate> = fused_main
            .into_iter()
            .filter(|c| c.is_discovery)
            .collect();
        let discover_tracks = rank_and_diversify(
            discover_pool,
            &RankConfig {
                recent_keys: recent_keys.clone(),
                exclude_keys: liked_keys,
                disliked_keys: disliked_keys.clone(),
                disliked_artists: disliked_artists.clone(),
                known_artists: known_artists.clone(),
                max_per_artist: 1,
                max_seed_artist: 1,
                min_artist_gap: 2,
                discovery_ratio: 1.0,
                strict_unplayed: true,
                refresh_seed: req.refresh_seed.wrapping_add(99),
                limit: 24,
                ..Default::default()
            },
        );
        if discover_tracks.len() >= 6 {
            let cover = discover_tracks
                .first()
                .map(|t| t.thumbnail.clone())
                .unwrap_or_default();
            daily_mixes.push(PlaylistDetail {
                id: "discover-weekly".to_string(),
                name: "Discover Weekly".to_string(),
                subtitle: "Fresh picks tailored to your listening".to_string(),
                cover,
                track_count: discover_tracks.len(),
                url: String::new(),
                source: "discover-weekly".to_string(),
                artist: None,
                artist_id: None,
                year: None,
                tracks: discover_tracks,
            });
        }

        // 3. Build "Because you listened to [Artist]" shelf (rotates across top 3 artists on refresh)
        let because_you_listened = if !graphs.is_empty() {
            let pick_idx = (req.refresh_seed as usize) % graphs.len().min(3);
            let g = &graphs[pick_idx];
            let mut shelf_entries: Vec<(Track, f64, bool)> = Vec::new();
            for (pos, mut tr) in g.radio_tracks.iter().cloned().enumerate() {
                tr.reason = Some(format!("Similar to {}", g.artist.name));
                let is_disc = normalize_artist(&tr.artist) != normalize_artist(&g.artist.name);
                shelf_entries.push((tr, 15.0 - pos as f64 * 0.3, is_disc));
            }
            let shelf_tracks = rank_and_diversify(
                fuse_candidates(shelf_entries),
                &RankConfig {
                    recent_keys: recent_keys.clone(),
                    disliked_keys: disliked_keys.clone(),
                    disliked_artists: disliked_artists.clone(),
                    seed_artist: Some(g.artist.name.clone()),
                    max_per_artist: 2,
                    max_seed_artist: 2,
                    min_artist_gap: 2,
                    discovery_ratio: 0.5,
                    refresh_seed: req.refresh_seed,
                    limit: 12,
                    ..Default::default()
                },
            );
            if shelf_tracks.len() >= 4 {
                Some(BecauseYouListenedShelf {
                    seed_artist: g.artist.name.clone(),
                    subtitle: format!("Artists & tracks connected to {}", g.artist.name),
                    tracks: shelf_tracks,
                })
            } else {
                None
            }
        } else if !non_empty_ytm.is_empty() {
            let pick_idx = (req.refresh_seed as usize) % non_empty_ytm.len();
            let (seed_tr, tracks) = non_empty_ytm[pick_idx];
            let seed_primary = ARTIST_SPLIT_RE
                .split(&seed_tr.artist)
                .next()
                .unwrap_or(&seed_tr.artist)
                .trim()
                .to_string();
            let shelf_entries: Vec<(Track, f64, bool)> = tracks
                .iter()
                .enumerate()
                .map(|(pos, tr)| {
                    let mut c = tr.clone();
                    c.reason = Some(format!("Similar to {seed_primary}"));
                    let is_disc = normalize_artist(&c.artist) != normalize_artist(&seed_primary);
                    (c, 16.0 - pos as f64 * 0.3, is_disc)
                })
                .collect();
            let shelf_tracks = rank_and_diversify(
                fuse_candidates(shelf_entries),
                &RankConfig {
                    recent_keys: recent_keys.clone(),
                    disliked_keys: disliked_keys.clone(),
                    disliked_artists: disliked_artists.clone(),
                    seed_artist: Some(seed_primary.clone()),
                    max_per_artist: 2,
                    max_seed_artist: 2,
                    min_artist_gap: 2,
                    discovery_ratio: 0.5,
                    refresh_seed: req.refresh_seed,
                    limit: 12,
                    ..Default::default()
                },
            );
            if shelf_tracks.len() >= 4 {
                Some(BecauseYouListenedShelf {
                    seed_artist: seed_primary.clone(),
                    subtitle: format!("Artists & tracks connected to {seed_primary}"),
                    tracks: shelf_tracks,
                })
            } else {
                None
            }
        } else {
            None
        };

        // Fetch personalized Top Picks albums (skip namesakes flagged by Deezer/YTM cross-check!)
        let safe_pick_artists: Vec<TasteArtistSeed> = effective_artists
            .iter()
            .filter(|a| !colliding_artists.contains(&normalize_artist(&a.name)))
            .cloned()
            .collect();
        let pick_albums = self
            .fetch_personalized_pick_albums(client, &safe_pick_artists, &req.track_seeds)
            .await;

        PersonalizedHomeResponse {
            mode: "personalized".to_string(),
            daily_mixes,
            because_you_listened,
            recommended_tracks,
            pick_albums,
            playlists: spotify_feed.playlists,
            saved_playlists: spotify_feed.saved_playlists,
            personal: spotify_feed.personal,
            auth_error: spotify_feed.auth_error,
        }
    }

    pub async fn generate_smart_radio(
        &self,
        client: &Client,
        youtube: &YouTubeService,
        req: &SmartRadioRequest,
    ) -> Result<Vec<Track>, String> {
        let limit = req.limit.unwrap_or(25).clamp(5, 40);
        let current = &req.current_track;

        let current_vid = match current.id.as_deref().filter(|s| VIDEO_ID_RE.is_match(s)) {
            Some(id) => Some(id.to_string()),
            None if !current.title.trim().is_empty() => youtube
                .resolve_youtube_match(
                    client,
                    &current.title,
                    &current.artist,
                    if current.duration > 0 {
                        Some(current.duration)
                    } else {
                        None
                    },
                )
                .await
                .ok()
                .map(|r| r.video_id),
            None => None,
        };

        // Pick 1 distinct recent session track (different artist) for smooth Spotify-style session drift
        let current_artist_norm = normalize_artist(&current.artist);
        let secondary_vid = req
            .recent_tracks
            .iter()
            .find(|t| {
                t.id.as_deref().is_some_and(|s| VIDEO_ID_RE.is_match(s))
                    && t.id.as_deref() != current_vid.as_deref()
                    && normalize_artist(&t.artist) != current_artist_norm
            })
            .and_then(|t| t.id.clone());

        let ytm_primary_fut = async {
            match current_vid.as_deref() {
                Some(id) => self.fetch_ytm_radio(client, id).await,
                None => Vec::new(),
            }
        };
        let ytm_secondary_fut = async {
            match secondary_vid.as_deref() {
                Some(id) => self.fetch_ytm_radio(client, id).await,
                None => Vec::new(),
            }
        };
        let deezer_fut = async {
            if !current.artist.trim().is_empty() {
                self.fetch_deezer_artist_graph(client, &current.artist).await
            } else {
                None
            }
        };

        let (ytm_primary, ytm_secondary, deezer_graph) =
            tokio::join!(ytm_primary_fut, ytm_secondary_fut, deezer_fut);

        let liked_artists: HashSet<String> = req
            .liked_artists
            .iter()
            .map(|a| normalize_artist(&a.name))
            .collect();
        let disliked_artists: HashSet<String> = req
            .disliked_artists
            .iter()
            .map(|a| normalize_artist(a))
            .collect();
        let disliked_keys: HashSet<String> = req.disliked_keys.iter().cloned().collect();

        let mut exclude_ids: HashSet<String> = req.exclude_ids.iter().cloned().collect();
        if let Some(ref vid) = current_vid {
            exclude_ids.insert(vid.clone());
        }
        let mut exclude_keys: HashSet<String> = req.exclude_keys.iter().cloned().collect();
        exclude_keys.insert(normalize_track_key(&current.title, &current.artist));

        let mut entries: Vec<(Track, f64, bool)> = Vec::new();
        for (pos, tr) in ytm_primary.into_iter().enumerate() {
            let is_disc = normalize_artist(&tr.artist) != current_artist_norm;
            let boost = if liked_artists.contains(&normalize_artist(&tr.artist)) {
                3.5
            } else {
                0.0
            };
            entries.push((tr, 20.0 - (pos as f64 * 0.35) + boost, is_disc));
        }

        for (pos, tr) in ytm_secondary.into_iter().enumerate() {
            let is_disc = normalize_artist(&tr.artist) != current_artist_norm;
            entries.push((tr, 13.5 - (pos as f64 * 0.35), is_disc));
        }

        if let Some(g) = deezer_graph {
            for (pos, tr) in g.radio_tracks.into_iter().enumerate() {
                let is_disc = normalize_artist(&tr.artist) != current_artist_norm;
                entries.push((tr, 17.5 - (pos as f64 * 0.3), is_disc));
            }
            // Pull top tracks from top 2 related artists if YTM pool was light
            if entries.len() < limit * 2 {
                let rel_futs = g
                    .related
                    .iter()
                    .take(2)
                    .map(|r| self.fetch_deezer_artist_top(client, r.id, 5, None));
                for batch in join_all(rel_futs).await {
                    for (pos, tr) in batch.into_iter().enumerate() {
                        entries.push((tr, 12.0 - (pos as f64 * 0.4), true));
                    }
                }
            }
        }

        let cfg = RankConfig {
            disliked_keys: disliked_keys.clone(),
            disliked_artists: disliked_artists.clone(),
            exclude_ids: exclude_ids.clone(),
            exclude_keys: exclude_keys.clone(),
            known_artists: liked_artists,
            seed_artist: if current.artist.trim().is_empty() {
                None
            } else {
                Some(current.artist.clone())
            },
            max_per_artist: 2,
            max_seed_artist: 2,
            min_artist_gap: 2,
            discovery_ratio: 0.3,
            allow_modifiers: seed_allows_modifiers(&current.title),
            limit,
            ..Default::default()
        };

        let mut ranked = rank_and_diversify(fuse_candidates(entries), &cfg);

        // Graceful fallback to legacy YouTube RD{id} ONLY if primary studio sources yielded < 6 tracks
        if ranked.len() < 6 {
            if let Ok(fallback) = youtube
                .get_radio_tracks(
                    client,
                    current_vid.as_deref(),
                    &current.title,
                    &current.artist,
                    &exclude_ids,
                    limit,
                )
                .await
            {
                let mut have_keys: HashSet<String> = ranked
                    .iter()
                    .map(|t| normalize_track_key(&t.title, &t.artist))
                    .collect();
                for tr in fallback {
                    if is_junk_track(&tr, cfg.allow_modifiers) {
                        continue;
                    }
                    let k = normalize_track_key(&tr.title, &tr.artist);
                    if !disliked_keys.contains(&k)
                        && !exclude_keys.contains(&k)
                        && have_keys.insert(k)
                    {
                        ranked.push(tr);
                        if ranked.len() >= limit {
                            break;
                        }
                    }
                }
            }
        }

        Ok(ranked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_track(id: Option<&str>, title: &str, artist: &str, dur: u64, thumb: &str, src: &str) -> Track {
        Track {
            id: id.map(ToString::to_string),
            spotify_id: None,
            title: title.to_string(),
            artist: artist.to_string(),
            raw_title: Some(title.to_string()),
            duration: dur,
            thumbnail: thumb.to_string(),
            thumbnail_fallback: thumb.to_string(),
            art_hydrated: true,
            source: src.to_string(),
            reason: None,
            album: None,
        }
    }

    #[test]
    fn normalizes_keys_and_filters_junk() {
        assert_eq!(
            normalize_track_key("Blinding Lights (Official Audio)", "The Weeknd"),
            normalize_track_key("Blinding Lights [Remastered]", "The Weeknd, Metro Boomin")
        );
        assert_eq!(
            normalize_track_key("Starboy ft. Daft Punk", "The Weeknd"),
            normalize_track_key("Starboy", "The Weeknd")
        );

        let good = mk_track(Some("4NRXx6U8ABQ"), "Blinding Lights", "The Weeknd", 200, "", "deezer");
        let hour_mix = mk_track(Some("aaaaaaaaaaa"), "Chill Lofi 1 Hour Mix", "Mixes", 3600, "", "youtube");
        let slowed = mk_track(Some("bbbbbbbbbbb"), "Blinding Lights (Slowed + Reverb)", "Night", 240, "", "youtube");
        let short_clip = mk_track(Some("ccccccccccc"), "Intro Snippet", "Artist", 32, "", "youtube");

        assert!(!is_junk_track(&good, false));
        assert!(is_junk_track(&hour_mix, false));
        assert!(is_junk_track(&slowed, false));
        assert!(!is_junk_track(&slowed, true));
        assert!(is_junk_track(&short_clip, false));
    }

    #[test]
    fn parses_ytm_next_response_direct_and_wrapped() {
        let payload = json!({
            "contents": {
                "singleColumnMusicWatchNextResultsRenderer": {
                    "tabbedRenderer": {
                        "watchNextTabbedResultsRenderer": {
                            "tabs": [{
                                "tabRenderer": {
                                    "content": {
                                        "musicQueueRenderer": {
                                            "content": {
                                                "playlistPanelRenderer": {
                                                    "contents": [
                                                        {
                                                            "playlistPanelVideoRenderer": {
                                                                "videoId": "4NRXx6U8ABQ",
                                                                "title": { "runs": [{ "text": "Blinding Lights" }] },
                                                                "longBylineText": {
                                                                    "runs": [
                                                                        { "text": "The Weeknd" },
                                                                        { "text": " • " },
                                                                        { "text": "After Hours" },
                                                                        { "text": " • " },
                                                                        { "text": "2020" }
                                                                    ]
                                                                },
                                                                "lengthText": { "runs": [{ "text": "3:20" }] },
                                                                "thumbnail": {
                                                                    "thumbnails": [{
                                                                        "url": "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj",
                                                                        "width": 120,
                                                                        "height": 120
                                                                    }]
                                                                }
                                                            }
                                                        },
                                                        {
                                                            "playlistPanelVideoWrapperRenderer": {
                                                                "primaryRenderer": {
                                                                    "playlistPanelVideoRenderer": {
                                                                        "videoId": "XXYlFuWEuKI",
                                                                        "title": { "runs": [{ "text": "Save Your Tears" }] },
                                                                        "longBylineText": {
                                                                            "runs": [
                                                                                { "text": "The Weeknd" },
                                                                                { "text": ", " },
                                                                                { "text": "Ariana Grande" },
                                                                                { "text": " • " },
                                                                                { "text": "After Hours" }
                                                                            ]
                                                                        },
                                                                        "lengthText": { "simpleText": "3:36" },
                                                                        "thumbnail": { "thumbnails": [] }
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    ]
                                                }
                                            }
                                        }
                                    }
                                }
                            }]
                        }
                    }
                }
            }
        });

        let tracks = parse_ytm_next_response(&payload);
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].title, "Blinding Lights");
        assert_eq!(tracks[0].artist, "The Weeknd");
        assert_eq!(tracks[0].duration, 200);
        assert!(tracks[0].thumbnail.contains("=w544-h544"));
        assert_eq!(tracks[1].id.as_deref(), Some("XXYlFuWEuKI"));
        assert_eq!(tracks[1].artist, "The Weeknd, Ariana Grande");
    }

    #[test]
    fn parses_deezer_tracks_and_rejects_errors() {
        let ok = json!({
            "data": [{
                "title": "Snooze",
                "duration": 201,
                "artist": { "id": 1, "name": "SZA" },
                "album": {
                    "title": "SOS",
                    "cover_xl": "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
                    "cover_big": "https://cdn-images.dzcdn.net/images/cover/abc/500x500.jpg"
                }
            }]
        });
        let tracks = parse_deezer_tracks(&ok, Some("Similar to Frank Ocean"));
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Snooze");
        assert_eq!(tracks[0].artist, "SZA");
        assert_eq!(tracks[0].album.as_deref(), Some("SOS"));
        assert_eq!(tracks[0].reason.as_deref(), Some("Similar to Frank Ocean"));
        assert_eq!(clean_deezer_image("https://e-cdns-images.dzcdn.net/images/artist//500x500.jpg"), "");

        let err = json!({ "error": { "type": "Exception", "message": "Quota limit exceeded", "code": 4 } });
        assert!(parse_deezer_tracks(&err, None).is_empty());
    }

    #[test]
    fn ranks_merges_consensus_and_enforces_diversity_and_dislikes() {
        let entries = vec![
            // Same song from YTM (has video id, low-res thumb) + Deezer (no video id, HD square thumb)
            (
                mk_track(Some("vid11111111"), "Snooze (Official Audio)", "SZA", 201, "https://i.ytimg.com/vi/vid11111111/hqdefault.jpg", "ytmusic"),
                12.0,
                true,
            ),
            (
                mk_track(None, "Snooze", "SZA", 201, "https://cdn-images.dzcdn.net/images/cover/snooze/1000x1000.jpg", "deezer"),
                12.0,
                true,
            ),
            // 3 tracks by Artist A (cap is 2, gap >= 2)
            (mk_track(None, "Song A1", "Artist A", 190, "", "deezer"), 18.0, false),
            (mk_track(None, "Song A2", "Artist A", 195, "", "deezer"), 17.5, false),
            (mk_track(None, "Song A3", "Artist A", 205, "", "deezer"), 17.0, false),
            // Disliked track
            (mk_track(None, "Skip Me", "Bad Singer", 180, "", "deezer"), 30.0, false),
            // Other artists for spacing
            (mk_track(None, "Song B1", "Artist B", 210, "", "deezer"), 15.0, true),
            (mk_track(None, "Song C1", "Artist C", 215, "", "deezer"), 14.0, true),
        ];

        let mut disliked_keys = HashSet::new();
        disliked_keys.insert(normalize_track_key("Skip Me", "Bad Singer"));

        let ranked = rank_and_diversify(
            fuse_candidates(entries),
            &RankConfig {
                disliked_keys,
                max_per_artist: 2,
                min_artist_gap: 2,
                discovery_ratio: 0.3,
                limit: 10,
                ..Default::default()
            },
        );

        // Consensus hit "Snooze" should be #1 with merged video ID + Deezer HD art
        assert_eq!(ranked[0].title, "Snooze (Official Audio)");
        assert_eq!(ranked[0].id.as_deref(), Some("vid11111111"));
        assert!(ranked[0].thumbnail.contains("dzcdn.net"));

        // Disliked track must not appear
        assert!(ranked.iter().all(|t| t.title != "Skip Me"));

        // Artist A capped at 2 and never back-to-back
        let a_positions: Vec<usize> = ranked
            .iter()
            .enumerate()
            .filter(|(_, t)| t.artist == "Artist A")
            .map(|(i, _)| i)
            .collect();
        assert_eq!(a_positions.len(), 2);
        assert!(a_positions[1] - a_positions[0] >= 2);
    }

    #[test]
    fn applies_cooldown_rotation_and_clamped_soft_artist_boost() {
        let entries = vec![
            (mk_track(None, "Stale Hit", "Artist X", 200, "", "deezer"), 18.0, false),
            (mk_track(None, "Fresh Gem", "Artist Y", 200, "", "deezer"), 15.0, false),
            (mk_track(None, "Night Vibe", "Artist Z", 200, "", "deezer"), 14.0, false),
        ];
        let mut cooldown_keys = HashSet::new();
        cooldown_keys.insert(normalize_track_key("Stale Hit", "Artist X"));
        let mut boost_artists = HashMap::new();
        boost_artists.insert(normalize_artist("Artist Z"), 3.2);

        let ranked = rank_and_diversify(
            fuse_candidates(entries),
            &RankConfig {
                cooldown_keys,
                boost_artists,
                max_per_artist: 2,
                min_artist_gap: 1,
                discovery_ratio: 0.0,
                refresh_seed: 1,
                limit: 3,
                ..Default::default()
            },
        );
        // Boosted "Night Vibe" and fresh "Fresh Gem" must outrank cooled-down "Stale Hit"
        assert_eq!(ranked.len(), 3);
        assert_eq!(ranked[2].title, "Stale Hit");
        assert_eq!(ranked[0].title, "Night Vibe");
    }

    #[test]
    fn excludes_liked_keys_from_discover_weekly_beyond_recent_window() {
        let entries = vec![
            (mk_track(None, "Aarzu", "Noor", 188, "", "ytmusic"), 20.0, true),
            (mk_track(None, "Fresh Song 1", "New Artist 1", 200, "", "ytmusic"), 15.0, true),
            (mk_track(None, "Fresh Song 2", "New Artist 2", 200, "", "ytmusic"), 14.0, true),
        ];
        let mut liked_keys = HashSet::new();
        liked_keys.insert(normalize_track_key("Aarzu", "Noor"));

        let ranked = rank_and_diversify(
            fuse_candidates(entries),
            &RankConfig {
                exclude_keys: liked_keys,
                max_per_artist: 1,
                min_artist_gap: 1,
                discovery_ratio: 1.0,
                strict_unplayed: true,
                limit: 10,
                ..Default::default()
            },
        );
        assert!(ranked.iter().all(|t| t.title != "Aarzu"));
        assert_eq!(ranked.len(), 2);
    }

    #[test]
    fn filters_regional_apple_v2_new_releases_and_drops_old_albums() {
        assert_eq!(sanitize_region_code(Some("IN")), "in");
        assert_eq!(sanitize_region_code(Some("bad!")), sanitize_region_code(None));

        let sample = json!({
            "feed": {
                "results": [
                    { "id": "1", "name": "Christmas", "artistName": "Michael Bublé", "releaseDate": "2011-10-21", "artworkUrl100": "https://x/100x100bb.jpg" },
                    { "id": "2", "name": "Area 51", "artistName": "Cheema Y", "releaseDate": "2026-11-27", "artworkUrl100": "https://x/100x100bb.jpg" },
                    { "id": "3", "name": "Dhurandhar", "artistName": "Various Artists", "releaseDate": "2025-12-05", "artworkUrl100": "https://x/100x100bb.jpg" },
                    { "id": "4", "name": "Jailer 2", "artistName": "Anirudh", "releaseDate": "2026-09-30", "artworkUrl100": "https://x/100x100bb.jpg" },
                    { "id": "5", "name": "Old Classic", "artistName": "Nat King Cole", "releaseDate": "1960-01-01", "artworkUrl100": "https://x/100x100bb.jpg" },
                    { "id": "6", "name": "AUJLA SZN 1 - EP", "artistName": "Karan Aujla", "releaseDate": "2026-09-25", "artworkUrl100": "https://x/100x100bb.jpg" }
                ]
            }
        });
        let albs = parse_apple_v2_albums(&sample, 2025);
        assert_eq!(albs.len(), 4);
        assert_eq!(albs[0].title, "Area 51");
        assert_eq!(albs[0].id, "it-2");
        assert!(albs[0].cover.contains("600x600bb"));
        assert!(albs.iter().all(|a| a.title != "Christmas" && a.title != "Old Classic"));
    }

    #[test]
    fn blends_new_releases_and_favorite_albums_with_exact_artist_match() {
        assert!(artist_matches_target("sufr, Arpit Bala & toorjo dey", "arpit bala"));
        assert!(!artist_matches_target("Mika Singh", "gunda"));
        assert!(!artist_matches_target("Varinder Brar & Rav Dhaliwal", "gunda"));

        let mk_alb = |id: &str, title: &str, artist: &str, year: &str| ExploreAlbum {
            id: id.into(),
            title: title.into(),
            artist: artist.into(),
            artist_id: None,
            cover: "https://example.com/c.jpg".into(),
            year: year.into(),
            track_count: 8,
            record_type: None,
        };
        let blended = pick_best_personal_albums(
            vec![
                mk_alb("1", "Keychain Laalu", "Arpit Bala", "2025"),
                mk_alb("2", "Classmate", "Nanku", "2024"),
            ],
            vec![
                mk_alb("3", "Superpower 2020", "Lifafa", "2021"),
                mk_alb("4", "Keychain Laalu", "Arpit Bala", "2025"), // duplicate must drop
            ],
            4,
        );
        assert_eq!(blended.len(), 3);
        assert_eq!(blended[0].title, "Keychain Laalu");
        assert_eq!(blended[0].record_type.as_deref(), Some("new_release"));
        assert_eq!(blended[1].title, "Classmate");
        assert_eq!(blended[2].title, "Superpower 2020");
        assert_eq!(blended[2].record_type.as_deref(), Some("favorite_album"));
    }

    #[test]
    fn rejects_colliding_deezer_artist_graph_without_ytm_or_title_overlap() {
        let wrong_karun = DeezerArtistGraph {
            artist: DeezerArtist { id: 4750006, name: "Karun".into(), picture: String::new() },
            related: vec![
                DeezerArtist { id: 1, name: "Ayra Starr".into(), picture: String::new() },
                DeezerArtist { id: 2, name: "Tiwa Savage".into(), picture: String::new() },
            ],
            radio_tracks: vec![mk_track(None, "Magic", "Mannywellz", 200, "", "deezer")],
            top_tracks: vec![mk_track(None, "Hit Me Up", "Karun", 190, "", "deezer")],
        };
        let real_lifafa = DeezerArtistGraph {
            artist: DeezerArtist { id: 7062449, name: "Lifafa".into(), picture: String::new() },
            related: vec![DeezerArtist { id: 3, name: "Peter Cat Recording Co.".into(), picture: String::new() }],
            radio_tracks: vec![mk_track(None, "Wahin Ka Wahin", "Lifafa", 210, "", "deezer")],
            top_tracks: vec![mk_track(None, "Laash", "Lifafa", 220, "", "deezer")],
        };
        let known: HashSet<String> = ["karun", "nanku", "lifafa"].iter().map(|s| s.to_string()).collect();
        let ytm_neighbors: HashSet<String> = ["arpit bala", "sufr", "aditya rikhari", "peter cat recording co"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let mut seed_titles: HashMap<String, HashSet<String>> = HashMap::new();
        seed_titles.insert("karun".into(), ["mrignaini"].iter().map(|s| s.to_string()).collect());

        assert!(!is_deezer_graph_consistent(&wrong_karun, &known, &ytm_neighbors, &seed_titles, true));
        assert!(is_deezer_graph_consistent(&real_lifafa, &known, &ytm_neighbors, &seed_titles, true));
        // Must still accept when YTM has no rich signal (cold start / offline fallback)
        assert!(is_deezer_graph_consistent(&wrong_karun, &known, &ytm_neighbors, &seed_titles, false));
    }

    #[test]
    fn clusters_related_artists_separately_from_unrelated() {
        let mk_g = |id: u64, name: &str, rels: &[&str]| DeezerArtistGraph {
            artist: DeezerArtist { id, name: name.into(), picture: String::new() },
            related: rels
                .iter()
                .enumerate()
                .map(|(i, r)| DeezerArtist { id: id * 100 + i as u64, name: (*r).into(), picture: String::new() })
                .collect(),
            radio_tracks: Vec::new(),
            top_tracks: Vec::new(),
        };

        let graphs = vec![
            mk_g(1, "The Weeknd", &["SZA", "Frank Ocean", "Brent Faiyaz"]),
            mk_g(2, "SZA", &["The Weeknd", "Frank Ocean", "Summer Walker"]),
            mk_g(3, "Tame Impala", &["MGMT", "Pond", "Mac DeMarco"]),
        ];

        let clusters = cluster_seed_artists(&graphs, 3);
        assert_eq!(clusters.len(), 2);
        assert_eq!(clusters[0], vec![0, 1]);
        assert_eq!(clusters[1], vec![2]);
    }

    #[test]
    fn parses_deezer_chart_albums_and_album_detail() {
        let chart = json!({
            "data": [
                {
                    "id": 998877,
                    "title": "After Hours",
                    "cover_xl": "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
                    "release_date": "2020-03-20",
                    "nb_tracks": 14,
                    "artist": { "name": "The Weeknd" }
                }
            ]
        });
        let albums = parse_deezer_chart_albums(&chart);
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].id, "998877");
        assert_eq!(albums[0].title, "After Hours");
        assert_eq!(albums[0].artist, "The Weeknd");
        assert_eq!(albums[0].year, "2020");

        let detail_json = json!({
            "id": 998877,
            "title": "After Hours",
            "cover_xl": "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
            "cover_big": "https://cdn-images.dzcdn.net/images/cover/abc/500x500.jpg",
            "release_date": "2020-03-20",
            "artist": { "name": "The Weeknd" },
            "tracks": {
                "data": [
                    {
                        "id": 111,
                        "title": "Blinding Lights",
                        "duration": 200,
                        "artist": { "name": "The Weeknd" }
                    }
                ]
            }
        });
        let detail = parse_deezer_album_detail(&detail_json).unwrap();
        assert_eq!(detail.name, "After Hours");
        assert_eq!(detail.source, "deezer");
        assert_eq!(detail.artist.as_deref(), Some("The Weeknd"));
        assert_eq!(detail.year.as_deref(), Some("2020"));
        assert_eq!(detail.tracks.len(), 1);
        assert_eq!(detail.tracks[0].title, "Blinding Lights");
        assert_eq!(detail.tracks[0].album.as_deref(), Some("After Hours"));
        assert_eq!(detail.tracks[0].duration, 200);
    }

    #[test]
    fn parses_artists_and_dedupes_discography() {
        let artists_val = json!({
            "data": [{
                "id": 4050205,
                "name": "The Weeknd",
                "picture_xl": "https://cdn-images.dzcdn.net/images/artist/abc/1000x1000.jpg",
                "nb_fan": 12345678
            }]
        });
        let artists = parse_deezer_chart_artists(&artists_val);
        assert_eq!(artists.len(), 1);
        assert_eq!(artists[0].id, "4050205");
        assert_eq!(artists[0].fans, 12345678);
        assert_eq!(artists[0].source, "deezer");

        let albums_val = json!({
            "data": [
                {
                    "id": 1,
                    "title": "After Hours",
                    "cover_xl": "https://cdn-images.dzcdn.net/a.jpg",
                    "release_date": "2020-03-20",
                    "nb_tracks": 14,
                    "record_type": "album"
                },
                {
                    "id": 2,
                    "title": "After Hours",
                    "cover_xl": "https://cdn-images.dzcdn.net/b.jpg",
                    "release_date": "2020-03-20",
                    "nb_tracks": 17,
                    "record_type": "album"
                },
                {
                    "id": 3,
                    "title": "Dawn FM",
                    "cover_xl": "https://cdn-images.dzcdn.net/c.jpg",
                    "release_date": "2022-01-07",
                    "nb_tracks": 16,
                    "record_type": "album"
                }
            ]
        });
        let discog = dedupe_and_sort_albums(parse_deezer_artist_albums(&albums_val, "The Weeknd", "4050205"));
        assert_eq!(discog.len(), 2);
        assert_eq!(discog[0].title, "Dawn FM");
        assert_eq!(discog[1].title, "After Hours");
        assert_eq!(discog[1].track_count, 17);
        assert_eq!(discog[1].artist_id.as_deref(), Some("4050205"));
    }

    #[test]
    fn parses_itunes_search_and_artist_detail() {
        let search_albums = json!({
            "results": [{
                "collectionId": 1440857781,
                "collectionName": "Starboy",
                "artistName": "The Weeknd",
                "artistId": 479756766,
                "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg",
                "releaseDate": "2016-11-25T08:00:00Z",
                "trackCount": 18
            }]
        });
        let parsed_albs = parse_itunes_search_albums(&search_albums);
        assert_eq!(parsed_albs.len(), 1);
        assert_eq!(parsed_albs[0].id, "it-1440857781");
        assert_eq!(parsed_albs[0].artist_id.as_deref(), Some("it-479756766"));
        assert!(parsed_albs[0].cover.contains("600x600bb.jpg"));

        let search_artists = json!({
            "results": [{
                "artistId": 479756766,
                "artistName": "The Weeknd"
            }]
        });
        let parsed_arts = parse_itunes_search_artists(&search_artists);
        assert_eq!(parsed_arts.len(), 1);
        assert_eq!(parsed_arts[0].id, "it-479756766");
        assert_eq!(parsed_arts[0].source, "itunes");

        let lookup_albums = json!({
            "results": [
                { "wrapperType": "artist", "artistId": 479756766, "artistName": "The Weeknd" },
                {
                    "wrapperType": "collection",
                    "collectionId": 1440857781,
                    "collectionName": "Starboy",
                    "artistName": "The Weeknd",
                    "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg",
                    "releaseDate": "2016-11-25T08:00:00Z",
                    "trackCount": 18
                }
            ]
        });
        let lookup_songs = json!({
            "results": [
                { "wrapperType": "artist", "artistId": 479756766, "artistName": "The Weeknd" },
                {
                    "wrapperType": "track",
                    "trackName": "Starboy",
                    "artistName": "The Weeknd",
                    "trackTimeMillis": 230453,
                    "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg"
                }
            ]
        });
        let detail = parse_itunes_artist_detail(&lookup_albums, &lookup_songs).unwrap();
        assert_eq!(detail.name, "The Weeknd");
        assert_eq!(detail.id, "it-479756766");
        assert_eq!(detail.albums.len(), 1);
        assert_eq!(detail.top_tracks.len(), 1);
        assert_eq!(detail.top_tracks[0].duration, 230);
    }

    #[test]
    fn merge_artist_fallback_hydrates_empty_deezer_discography() {
        let mut dz = ArtistDetail {
            id: "4050205".to_string(),
            name: "The Weeknd".to_string(),
            picture: "https://cdn-images.dzcdn.net/images/artist/abc/500x500.jpg".to_string(),
            banner: "https://cdn-images.dzcdn.net/images/artist/abc/500x500.jpg".to_string(),
            fans: 0,
            album_count: 0,
            source: "deezer".to_string(),
            top_tracks: Vec::new(),
            albums: Vec::new(),
            related_artists: vec![ArtistSummary {
                id: "99".to_string(),
                name: "Travis Scott".to_string(),
                picture: String::new(),
                fans: 0,
                source: "deezer".to_string(),
            }],
        };
        let it = ArtistDetail {
            id: "it-479756766".to_string(),
            name: "The Weeknd".to_string(),
            picture: "https://is1-ssl.mzstatic.com/cover/600x600bb.jpg".to_string(),
            banner: "https://is1-ssl.mzstatic.com/cover/600x600bb.jpg".to_string(),
            fans: 0,
            album_count: 1,
            source: "itunes".to_string(),
            top_tracks: vec![Track {
                id: None,
                spotify_id: None,
                title: "Blinding Lights".to_string(),
                artist: "The Weeknd".to_string(),
                raw_title: None,
                duration: 200,
                thumbnail: String::new(),
                thumbnail_fallback: String::new(),
                art_hydrated: true,
                source: "itunes".to_string(),
                reason: None,
                album: Some("After Hours".to_string()),
            }],
            albums: vec![ExploreAlbum {
                id: "it-1499378108".to_string(),
                title: "After Hours".to_string(),
                artist: "The Weeknd".to_string(),
                artist_id: Some("it-479756766".to_string()),
                cover: "https://is1-ssl.mzstatic.com/cover/600x600bb.jpg".to_string(),
                year: "2020".to_string(),
                track_count: 14,
                record_type: Some("album".to_string()),
            }],
            related_artists: Vec::new(),
        };
        merge_artist_fallback(&mut dz, it);
        assert_eq!(dz.albums.len(), 1);
        assert_eq!(dz.album_count, 1);
        assert_eq!(dz.top_tracks.len(), 1);
        assert_eq!(dz.related_artists.len(), 1);
        assert!(dz.picture.contains("dzcdn.net"));
    }
}

pub fn merge_artist_fallback(primary: &mut ArtistDetail, fallback: ArtistDetail) {
    if primary.albums.is_empty() && !fallback.albums.is_empty() {
        primary.albums = fallback.albums;
        primary.album_count = primary.albums.len();
    }
    if primary.top_tracks.is_empty() && !fallback.top_tracks.is_empty() {
        primary.top_tracks = fallback.top_tracks;
    }
    if primary.picture.is_empty() && !fallback.picture.is_empty() {
        primary.picture = fallback.picture;
    }
    if primary.banner.is_empty() && !fallback.banner.is_empty() {
        primary.banner = fallback.banner;
    }
}

pub fn parse_deezer_chart_artists(val: &Value) -> Vec<ArtistSummary> {
    if val.get("error").is_some() {
        return Vec::new();
    }
    let Some(arr) = val.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item
            .get("id")
            .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(ToString::to_string)))
            .unwrap_or_default();
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let picture = item
            .get("picture_xl")
            .or_else(|| item.get("picture_big"))
            .or_else(|| item.get("picture_medium"))
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .unwrap_or_default();
        let fans = item.get("nb_fan").and_then(Value::as_u64).unwrap_or(0);
        out.push(ArtistSummary {
            id,
            name,
            picture,
            fans,
            source: "deezer".to_string(),
        });
    }
    out
}

pub fn parse_deezer_chart_albums(val: &Value) -> Vec<ExploreAlbum> {
    if val.get("error").is_some() {
        return Vec::new();
    }
    let Some(arr) = val.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item
            .get("id")
            .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(ToString::to_string)))
            .unwrap_or_default();
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let artist = item
            .pointer("/artist/name")
            .and_then(Value::as_str)
            .unwrap_or("Various Artists")
            .trim()
            .to_string();
        let artist_id = item.pointer("/artist/id").and_then(|v| {
            v.as_u64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(ToString::to_string))
        });
        let cover = item
            .get("cover_xl")
            .or_else(|| item.get("cover_big"))
            .or_else(|| item.get("cover_medium"))
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .unwrap_or_default();
        let year = item
            .get("release_date")
            .and_then(Value::as_str)
            .and_then(|d| d.split('-').next())
            .filter(|y| y.len() == 4)
            .unwrap_or("")
            .to_string();
        let track_count = item.get("nb_tracks").and_then(Value::as_u64).unwrap_or(0) as usize;
        let record_type = item
            .get("record_type")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| Some("album".to_string()));
        out.push(ExploreAlbum {
            id,
            title,
            artist,
            artist_id,
            cover,
            year,
            track_count,
            record_type,
        });
    }
    out
}

pub fn parse_deezer_artist_albums(
    val: &Value,
    fallback_artist: &str,
    artist_id: &str,
) -> Vec<ExploreAlbum> {
    if val.get("error").is_some() {
        return Vec::new();
    }
    let Some(arr) = val.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item
            .get("id")
            .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(ToString::to_string)))
            .unwrap_or_default();
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let cover = item
            .get("cover_xl")
            .or_else(|| item.get("cover_big"))
            .or_else(|| item.get("cover_medium"))
            .and_then(Value::as_str)
            .map(clean_deezer_image)
            .unwrap_or_default();
        let year = item
            .get("release_date")
            .and_then(Value::as_str)
            .and_then(|d| d.split('-').next())
            .filter(|y| y.len() == 4)
            .unwrap_or("")
            .to_string();
        let track_count = item.get("nb_tracks").and_then(Value::as_u64).unwrap_or(0) as usize;
        let record_type = item
            .get("record_type")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| Some("album".to_string()));
        out.push(ExploreAlbum {
            id,
            title,
            artist: fallback_artist.to_string(),
            artist_id: Some(artist_id.to_string()),
            cover,
            year,
            track_count,
            record_type,
        });
    }
    out
}

pub fn dedupe_and_sort_albums(albums: Vec<ExploreAlbum>) -> Vec<ExploreAlbum> {
    let mut map: HashMap<String, ExploreAlbum> = HashMap::new();
    for alb in albums {
        let key = NON_ALNUM_RE
            .replace_all(&alb.title.to_lowercase(), " ")
            .trim()
            .to_string();
        let key = if key.is_empty() {
            alb.id.clone()
        } else {
            key
        };
        if let Some(existing) = map.get_mut(&key) {
            if alb.track_count > existing.track_count {
                *existing = alb;
            }
        } else {
            map.insert(key, alb);
        }
    }
    let mut out: Vec<ExploreAlbum> = map.into_values().collect();
    out.sort_by(|a, b| {
        let ya = a.year.parse::<u32>().unwrap_or(0);
        let yb = b.year.parse::<u32>().unwrap_or(0);
        yb.cmp(&ya).then_with(|| b.track_count.cmp(&a.track_count))
    });
    out
}

pub fn parse_deezer_album_detail(val: &Value) -> Option<PlaylistDetail> {
    if val.get("error").is_some() {
        return None;
    }
    let id = val
        .get("id")
        .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(ToString::to_string)))?;
    let name = val.get("title").and_then(Value::as_str)?.trim().to_string();
    let album_artist = val
        .pointer("/artist/name")
        .and_then(Value::as_str)
        .unwrap_or("Various Artists")
        .trim()
        .to_string();
    let album_artist_id = val.pointer("/artist/id").and_then(|v| {
        v.as_u64()
            .map(|n| n.to_string())
            .or_else(|| v.as_str().map(ToString::to_string))
    });
    let cover = val
        .get("cover_xl")
        .or_else(|| val.get("cover_big"))
        .or_else(|| val.get("cover_medium"))
        .and_then(Value::as_str)
        .map(clean_deezer_image)
        .unwrap_or_default();
    let cover_fallback = val
        .get("cover_big")
        .or_else(|| val.get("cover_medium"))
        .and_then(Value::as_str)
        .map(clean_deezer_image)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cover.clone());
    let year = val
        .get("release_date")
        .and_then(Value::as_str)
        .and_then(|d| d.split('-').next())
        .filter(|y| y.len() == 4)
        .unwrap_or("");

    let track_arr = val.pointer("/tracks/data").and_then(Value::as_array)?;
    let mut tracks = Vec::with_capacity(track_arr.len());
    for item in track_arr {
        let Some(title) = item.get("title").and_then(Value::as_str) else {
            continue;
        };
        let t_clean = title.trim();
        if t_clean.is_empty() {
            continue;
        }
        let artist = item
            .pointer("/artist/name")
            .and_then(Value::as_str)
            .unwrap_or(&album_artist)
            .trim()
            .to_string();
        let duration = item.get("duration").and_then(Value::as_u64).unwrap_or(0);
        tracks.push(Track {
            id: None,
            spotify_id: None,
            title: t_clean.to_string(),
            artist,
            raw_title: None,
            duration,
            thumbnail: cover.clone(),
            thumbnail_fallback: cover_fallback.clone(),
            art_hydrated: true,
            source: "deezer".to_string(),
            reason: None,
            album: Some(name.clone()),
        });
    }
    if tracks.is_empty() {
        return None;
    }

    let subtitle = if year.is_empty() {
        album_artist.clone()
    } else {
        format!("{album_artist} · {year}")
    };

    Some(PlaylistDetail {
        id: format!("dz-album-{id}"),
        name,
        subtitle,
        cover,
        track_count: tracks.len(),
        url: format!("https://www.deezer.com/album/{id}"),
        source: "deezer".to_string(),
        artist: Some(album_artist),
        artist_id: album_artist_id,
        year: if year.is_empty() {
            None
        } else {
            Some(year.to_string())
        },
        tracks,
    })
}

fn upgrade_itunes_art(url: &str) -> String {
    if let Some(idx) = url.rfind('/') {
        let base = &url[..idx];
        format!("{base}/600x600bb.jpg")
    } else {
        url.to_string()
    }
}

pub fn sanitize_region_code(raw: Option<&str>) -> String {
    if let Some(s) = raw {
        let lower = s.trim().to_ascii_lowercase();
        if lower.len() == 2 && lower.bytes().all(|b| b.is_ascii_lowercase()) {
            return lower;
        }
    }
    if let Ok(loc) = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LANG"))
        .or_else(|_| std::env::var("APPLE_LOCALE"))
    {
        if let Some(rest) = loc.split(['_', '-']).nth(1) {
            let code = rest
                .split('.')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if code.len() == 2 && code.bytes().all(|b| b.is_ascii_lowercase()) {
                return code;
            }
        }
    }
    "us".to_string()
}

fn current_utc_year() -> u32 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Civil year from Unix epoch seconds (accurate across leap years)
    let days = (secs / 86_400) as i64 + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let doe = (days - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }) as u32
}

pub fn filter_recent_albums(mut albums: Vec<ExploreAlbum>, min_year: u32) -> Vec<ExploreAlbum> {
    let recent: Vec<ExploreAlbum> = albums
        .iter()
        .filter(|a| a.year.parse::<u32>().unwrap_or(0) >= min_year)
        .cloned()
        .collect();
    if recent.len() >= 4 {
        albums = recent;
    }
    albums.sort_by(|a, b| {
        let ya = a.year.parse::<u32>().unwrap_or(0);
        let yb = b.year.parse::<u32>().unwrap_or(0);
        yb.cmp(&ya)
    });
    albums
}

pub fn parse_apple_v2_albums(val: &Value, min_year: u32) -> Vec<ExploreAlbum> {
    let Some(items) = val.pointer("/feed/results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut rows: Vec<(String, ExploreAlbum)> = Vec::with_capacity(items.len());
    for item in items {
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(name) = item.get("name").and_then(Value::as_str) else {
            continue;
        };
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("Unknown Artist")
            .trim()
            .to_string();
        let release_date = item
            .get("releaseDate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let year = release_date.chars().take(4).collect::<String>();
        let art_raw = item
            .get("artworkUrl100")
            .and_then(Value::as_str)
            .unwrap_or("");
        let cover = art_raw
            .replace("100x100bb", "600x600bb")
            .replace("200x200bb", "600x600bb");
        if cover.is_empty() {
            continue;
        }
        let artist_id = item
            .get("artistId")
            .and_then(Value::as_str)
            .map(|aid| format!("it-{aid}"));
        let alb = ExploreAlbum {
            id: format!("it-{id}"),
            title: name.trim().to_string(),
            artist,
            artist_id,
            cover,
            year,
            track_count: 0,
            record_type: None,
        };
        rows.push((release_date, alb));
    }

    // Keep strictly recent releases (e.g. current year and previous year) sorted newest-first
    let recent_rows: Vec<(String, ExploreAlbum)> = rows
        .iter()
        .filter(|(_, a)| a.year.parse::<u32>().unwrap_or(0) >= min_year)
        .cloned()
        .collect();
    let mut picked = if recent_rows.len() >= 4 { recent_rows } else { rows };
    picked.sort_by(|a, b| b.0.cmp(&a.0));
    picked.into_iter().map(|(_, a)| a).collect()
}

pub fn parse_apple_v2_tracks(val: &Value, min_year: u32) -> Vec<Track> {
    let Some(items) = val.pointer("/feed/results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut rows: Vec<(String, Track)> = Vec::with_capacity(items.len());
    for item in items {
        let Some(name) = item.get("name").and_then(Value::as_str) else {
            continue;
        };
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("Unknown Artist")
            .trim()
            .to_string();
        let release_date = item
            .get("releaseDate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let art_raw = item
            .get("artworkUrl100")
            .and_then(Value::as_str)
            .unwrap_or("");
        let thumb = art_raw
            .replace("100x100bb", "600x600bb")
            .replace("200x200bb", "600x600bb");
        rows.push((
            release_date,
            Track {
                id: None,
                spotify_id: None,
                title: name.trim().to_string(),
                artist,
                raw_title: None,
                duration: 0,
                thumbnail: thumb,
                thumbnail_fallback: art_raw.to_string(),
                art_hydrated: true,
                source: "itunes".to_string(),
                reason: Some("New Release".to_string()),
                album: None,
            },
        ));
    }
    let recent: Vec<(String, Track)> = rows
        .iter()
        .filter(|(d, _)| d.chars().take(4).collect::<String>().parse::<u32>().unwrap_or(0) >= min_year)
        .cloned()
        .collect();
    let mut picked = if recent.len() >= 6 { recent } else { rows };
    picked.sort_by(|a, b| b.0.cmp(&a.0));
    picked.into_iter().map(|(_, t)| t).collect()
}

pub fn parse_itunes_chart_albums(val: &Value) -> Vec<ExploreAlbum> {
    let Some(entries) = val.pointer("/feed/entry").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(entries.len());
    for e in entries {
        let raw_id = e
            .pointer("/id/attributes/im:id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let title = e
            .pointer("/im:name/label")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if raw_id.is_empty() || title.is_empty() {
            continue;
        }
        let artist = e
            .pointer("/im:artist/label")
            .and_then(Value::as_str)
            .unwrap_or("Various Artists")
            .trim()
            .to_string();
        let raw_img = e
            .get("im:image")
            .and_then(Value::as_array)
            .and_then(|a| a.last())
            .and_then(|v| v.get("label"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let cover = if raw_img.is_empty() {
            String::new()
        } else {
            upgrade_itunes_art(raw_img)
        };
        let year = e
            .pointer("/im:releaseDate/label")
            .and_then(Value::as_str)
            .and_then(|d| d.split('-').next())
            .filter(|y| y.len() == 4)
            .unwrap_or("New")
            .to_string();
        let track_count = e
            .pointer("/im:itemCount/label")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        out.push(ExploreAlbum {
            id: format!("it-{raw_id}"),
            title,
            artist,
            artist_id: None,
            cover,
            year,
            track_count,
            record_type: Some("album".to_string()),
        });
    }
    out
}

pub fn parse_itunes_search_albums(val: &Value) -> Vec<ExploreAlbum> {
    let Some(results) = val.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(results.len());
    for item in results {
        let Some(col_id) = item.get("collectionId").and_then(Value::as_u64) else {
            continue;
        };
        let title = item
            .get("collectionName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("Various Artists")
            .trim()
            .to_string();
        let artist_id = item
            .get("artistId")
            .and_then(Value::as_u64)
            .map(|id| format!("it-{id}"));
        let raw_art = item
            .get("artworkUrl100")
            .and_then(Value::as_str)
            .unwrap_or("");
        let cover = if raw_art.is_empty() {
            String::new()
        } else {
            upgrade_itunes_art(raw_art)
        };
        let year = item
            .get("releaseDate")
            .and_then(Value::as_str)
            .and_then(|d| d.split('-').next())
            .filter(|y| y.len() == 4)
            .unwrap_or("")
            .to_string();
        let track_count = item.get("trackCount").and_then(Value::as_u64).unwrap_or(0) as usize;
        let record_type = if track_count > 0 && track_count <= 3 {
            "single"
        } else if track_count > 3 && track_count <= 6 {
            "ep"
        } else {
            "album"
        };
        out.push(ExploreAlbum {
            id: format!("it-{col_id}"),
            title,
            artist,
            artist_id,
            cover,
            year,
            track_count,
            record_type: Some(record_type.to_string()),
        });
    }
    out
}

pub fn parse_itunes_search_artists(val: &Value) -> Vec<ArtistSummary> {
    let Some(results) = val.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(results.len());
    for item in results {
        let Some(aid) = item.get("artistId").and_then(Value::as_u64) else {
            continue;
        };
        let name = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        out.push(ArtistSummary {
            id: format!("it-{aid}"),
            name,
            picture: String::new(),
            fans: 0,
            source: "itunes".to_string(),
        });
    }
    out
}

pub fn parse_itunes_artist_detail(albums_val: &Value, songs_val: &Value) -> Option<ArtistDetail> {
    let album_results = albums_val.get("results").and_then(Value::as_array);
    let song_results = songs_val.get("results").and_then(Value::as_array);
    let artist_obj = album_results
        .and_then(|a| a.first())
        .or_else(|| song_results.and_then(|a| a.first()))?;
    let aid = artist_obj.get("artistId").and_then(Value::as_u64)?;
    let name = artist_obj
        .get("artistName")
        .and_then(Value::as_str)?
        .trim()
        .to_string();

    let mut albums = Vec::new();
    let norm_owner = normalize_artist(&name);
    if let Some(arr) = album_results {
        for item in arr.iter().skip(1) {
            if item.get("wrapperType").and_then(Value::as_str) != Some("collection") {
                continue;
            }
            let col_artist = item
                .get("artistName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let norm_col_artist = normalize_artist(col_artist);
            if norm_col_artist == "various artists"
                || (!col_artist.is_empty()
                    && !norm_owner.is_empty()
                    && norm_col_artist != norm_owner
                    && !norm_col_artist.contains(&norm_owner)
                    && !norm_owner.contains(&norm_col_artist))
            {
                continue;
            }
            let Some(col_id) = item.get("collectionId").and_then(Value::as_u64) else {
                continue;
            };
            let title = item
                .get("collectionName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                continue;
            }
            let raw_art = item
                .get("artworkUrl100")
                .and_then(Value::as_str)
                .unwrap_or("");
            let cover = if raw_art.is_empty() {
                String::new()
            } else {
                upgrade_itunes_art(raw_art)
            };
            let year = item
                .get("releaseDate")
                .and_then(Value::as_str)
                .and_then(|d| d.split('-').next())
                .filter(|y| y.len() == 4)
                .unwrap_or("")
                .to_string();
            let track_count = item.get("trackCount").and_then(Value::as_u64).unwrap_or(0) as usize;
            let record_type = if track_count > 0 && track_count <= 3 {
                "single"
            } else if track_count > 3 && track_count <= 6 {
                "ep"
            } else {
                "album"
            };
            albums.push(ExploreAlbum {
                id: format!("it-{col_id}"),
                title,
                artist: name.clone(),
                artist_id: Some(format!("it-{aid}")),
                cover,
                year,
                track_count,
                record_type: Some(record_type.to_string()),
            });
        }
    }
    let albums = dedupe_and_sort_albums(albums);

    let mut top_tracks = Vec::new();
    let mut seen_tracks = HashSet::new();
    if let Some(arr) = song_results {
        for item in arr.iter().skip(1) {
            if item.get("wrapperType").and_then(Value::as_str) != Some("track") {
                continue;
            }
            let title = item
                .get("trackName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                continue;
            }
            let artist = item
                .get("artistName")
                .and_then(Value::as_str)
                .unwrap_or(&name)
                .trim()
                .to_string();
            let key = normalize_track_key(&title, &artist);
            if !seen_tracks.insert(key) {
                continue;
            }
            let raw_art = item
                .get("artworkUrl100")
                .and_then(Value::as_str)
                .unwrap_or("");
            let cover = if raw_art.is_empty() {
                String::new()
            } else {
                upgrade_itunes_art(raw_art)
            };
            let dur_ms = item.get("trackTimeMillis").and_then(Value::as_u64).unwrap_or(0);
            let album_title = item
                .get("collectionName")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            top_tracks.push(Track {
                id: None,
                spotify_id: None,
                title,
                artist,
                raw_title: None,
                duration: dur_ms / 1000,
                thumbnail: cover,
                thumbnail_fallback: raw_art.to_string(),
                art_hydrated: true,
                source: "itunes".to_string(),
                reason: None,
                album: album_title,
            });
        }
    }

    let picture = albums
        .first()
        .map(|a| a.cover.clone())
        .or_else(|| top_tracks.first().map(|t| t.thumbnail.clone()))
        .unwrap_or_default();

    Some(ArtistDetail {
        id: format!("it-{aid}"),
        name,
        banner: picture.clone(),
        picture,
        fans: 0,
        album_count: albums.len(),
        source: "itunes".to_string(),
        top_tracks,
        albums,
        related_artists: Vec::new(),
    })
}

pub fn parse_itunes_chart_tracks(val: &Value) -> Vec<Track> {
    let Some(entries) = val.pointer("/feed/entry").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(entries.len());
    for e in entries {
        let title = e
            .pointer("/im:name/label")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let artist = e
            .pointer("/im:artist/label")
            .and_then(Value::as_str)
            .unwrap_or("Unknown Artist")
            .trim()
            .to_string();
        let raw_img = e
            .get("im:image")
            .and_then(Value::as_array)
            .and_then(|a| a.last())
            .and_then(|v| v.get("label"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let cover = if raw_img.is_empty() {
            String::new()
        } else {
            upgrade_itunes_art(raw_img)
        };
        out.push(Track {
            id: None,
            spotify_id: None,
            title,
            artist,
            raw_title: None,
            duration: 0,
            thumbnail: cover,
            thumbnail_fallback: raw_img.to_string(),
            art_hydrated: true,
            source: "itunes".to_string(),
            reason: Some("Hot & New".to_string()),
            album: None,
        });
    }
    out
}

pub fn parse_itunes_album_detail(val: &Value) -> Option<PlaylistDetail> {
    let results = val.get("results").and_then(Value::as_array)?;
    let album = results.first()?;
    let col_id = album
        .get("collectionId")
        .and_then(Value::as_u64)
        .map(|n| n.to_string())?;
    let name = album
        .get("collectionName")
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    let album_artist = album
        .get("artistName")
        .and_then(Value::as_str)
        .unwrap_or("Various Artists")
        .trim()
        .to_string();
    let album_artist_id = album
        .get("artistId")
        .and_then(Value::as_u64)
        .map(|id| format!("it-{id}"));
    let raw_art = album
        .get("artworkUrl100")
        .and_then(Value::as_str)
        .unwrap_or("");
    let cover = if raw_art.is_empty() {
        String::new()
    } else {
        upgrade_itunes_art(raw_art)
    };
    let year = album
        .get("releaseDate")
        .and_then(Value::as_str)
        .and_then(|d| d.split('-').next())
        .filter(|y| y.len() == 4)
        .unwrap_or("");

    let mut tracks = Vec::new();
    for item in results.iter().skip(1) {
        if item.get("wrapperType").and_then(Value::as_str) != Some("track") {
            continue;
        }
        let Some(title) = item.get("trackName").and_then(Value::as_str) else {
            continue;
        };
        let t_clean = title.trim();
        if t_clean.is_empty() {
            continue;
        }
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or(&album_artist)
            .trim()
            .to_string();
        let dur_ms = item.get("trackTimeMillis").and_then(Value::as_u64).unwrap_or(0);
        tracks.push(Track {
            id: None,
            spotify_id: None,
            title: t_clean.to_string(),
            artist,
            raw_title: None,
            duration: dur_ms / 1000,
            thumbnail: cover.clone(),
            thumbnail_fallback: raw_art.to_string(),
            art_hydrated: true,
            source: "itunes".to_string(),
            reason: None,
            album: Some(name.clone()),
        });
    }
    if tracks.is_empty() {
        return None;
    }

    let subtitle = if year.is_empty() {
        album_artist.clone()
    } else {
        format!("{album_artist} · {year}")
    };

    Some(PlaylistDetail {
        id: format!("it-album-{col_id}"),
        name,
        subtitle,
        cover,
        track_count: tracks.len(),
        url: format!("https://music.apple.com/us/album/{col_id}"),
        source: "itunes".to_string(),
        artist: Some(album_artist),
        artist_id: album_artist_id,
        year: if year.is_empty() {
            None
        } else {
            Some(year.to_string())
        },
        tracks,
    })
}

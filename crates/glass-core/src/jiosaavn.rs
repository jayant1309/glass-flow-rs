use crate::types::{PrepareResponse, ResolveResponse, StreamInfo, Track};
use crate::youtube::{
    normalize_quality, parse_content_range_total, AudioHeadEntry, AUDIO_HEAD_BYTES,
};
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock};

pub const SAAVN_ID_PREFIX: &str = "js:";
const SAAVN_API_URL: &str = "https://www.jiosaavn.com/api.php";
const SAAVN_DES_KEY: &[u8; 8] = b"38346591";
const STREAM_CACHE_TTL: Duration = Duration::from_secs(1800);
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(600);
const MIN_RESOLVE_SCORE: f64 = 42.0;
const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static SAAVN_RAW_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{4,24}$").unwrap());
static NON_ALNUM_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9\s]+").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static BRACKET_NOISE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\(\[\{][^\)\]\}]*[\)\]\}]").unwrap());
static FEAT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(?:feat\.?|ft\.?|featuring)\s+.*$").unwrap());
static ART_SIZE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"-(?:50x50|150x150)(\.[a-zA-Z0-9]+)$").unwrap());
static BITRATE_SUFFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"_(?:96|160|320)(\.[a-zA-Z0-9]+)$").unwrap());

/// Returns the raw JioSaavn song ID if `id` carries the `js:` prefix and passes validation.
pub fn parse_saavn_id(id: &str) -> Option<&str> {
    let raw = id.trim().strip_prefix(SAAVN_ID_PREFIX)?;
    if SAAVN_RAW_ID_RE.is_match(raw) {
        Some(raw)
    } else {
        None
    }
}

pub fn format_saavn_id(raw_id: &str) -> String {
    format!("{SAAVN_ID_PREFIX}{raw_id}")
}

pub fn unescape_html(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    input
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

pub fn upgrade_saavn_art_url(url: &str) -> String {
    let trimmed = url.trim().replace("http://", "https://");
    if trimmed.is_empty() {
        return String::new();
    }
    ART_SIZE_RE.replace(&trimmed, "-500x500$1").into_owned()
}

fn norm_text(s: &str) -> String {
    let clean = unescape_html(s);
    let no_br = BRACKET_NOISE_RE.replace_all(&clean, " ");
    let no_ft = FEAT_RE.replace(&no_br, "");
    let lower = no_ft.to_lowercase();
    let alnum = NON_ALNUM_RE.replace_all(&lower, " ");
    MULTI_WS_RE.replace_all(&alnum, " ").trim().to_string()
}

fn primary_artist_norm(artist: &str) -> String {
    let first = artist
        .split([',', '&', '/'])
        .next()
        .unwrap_or(artist)
        .trim();
    norm_text(first)
}

fn token_overlap(needle: &str, haystack: &str) -> f64 {
    if needle.is_empty() || haystack.is_empty() {
        return 0.0;
    }
    if needle == haystack {
        return 1.0;
    }
    if haystack.contains(needle) || needle.contains(haystack) {
        return 0.85;
    }
    let n_tokens: HashSet<&str> = needle.split_whitespace().filter(|w| w.len() > 1).collect();
    if n_tokens.is_empty() {
        return 0.0;
    }
    let h_tokens: HashSet<&str> = haystack.split_whitespace().filter(|w| w.len() > 1).collect();
    let hits = n_tokens.intersection(&h_tokens).count();
    hits as f64 / n_tokens.len() as f64
}

fn parse_u64_field(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_f64().map(|f| f.max(0.0).round() as u64))
            .unwrap_or(0),
        Some(Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .map(|f| f.max(0.0).round() as u64)
            .unwrap_or(0),
        _ => 0,
    }
}

fn extract_artists(item: &Value) -> String {
    if let Some(arr) = item
        .pointer("/more_info/artistMap/primary_artists")
        .and_then(Value::as_array)
    {
        let mut names = Vec::new();
        let mut seen = HashSet::new();
        for a in arr {
            if let Some(name) = a.get("name").and_then(Value::as_str) {
                let clean = unescape_html(name).trim().to_string();
                if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                    names.push(clean);
                }
            }
        }
        if !names.is_empty() {
            return names.join(", ");
        }
    }
    if let Some(arr) = item
        .pointer("/more_info/artistMap/artists")
        .and_then(Value::as_array)
    {
        let mut names = Vec::new();
        let mut seen = HashSet::new();
        for a in arr {
            let role = a.get("role").and_then(Value::as_str).unwrap_or("");
            if role != "singer" && role != "primary_artists" {
                continue;
            }
            if let Some(name) = a.get("name").and_then(Value::as_str) {
                let clean = unescape_html(name).trim().to_string();
                if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                    names.push(clean);
                }
            }
        }
        if !names.is_empty() {
            return names.join(", ");
        }
    }
    if let Some(sub) = item.get("subtitle").and_then(Value::as_str) {
        let first = sub.split(" - ").next().unwrap_or(sub).trim();
        if !first.is_empty() {
            return unescape_html(first);
        }
    }
    "Unknown Artist".to_string()
}

fn parse_saavn_track(item: &Value) -> Option<Track> {
    let raw_id = item.get("id").and_then(Value::as_str)?.trim();
    if !SAAVN_RAW_ID_RE.is_match(raw_id) {
        return None;
    }
    if item
        .pointer("/more_info/encrypted_media_url")
        .and_then(Value::as_str)
        .is_none_or(|s| s.trim().is_empty())
    {
        return None;
    }
    let raw_title = item.get("title").and_then(Value::as_str)?.trim();
    if raw_title.is_empty() {
        return None;
    }
    let title = unescape_html(raw_title);
    let artist = extract_artists(item);
    let duration = parse_u64_field(item.pointer("/more_info/duration"));
    let image = item
        .get("image")
        .and_then(Value::as_str)
        .map(upgrade_saavn_art_url)
        .unwrap_or_default();
    let album = item
        .pointer("/more_info/album")
        .and_then(Value::as_str)
        .map(|s| unescape_html(s.trim()))
        .filter(|s| !s.is_empty());

    Some(Track {
        id: Some(format_saavn_id(raw_id)),
        spotify_id: None,
        title,
        artist,
        raw_title: Some(unescape_html(raw_title)),
        duration,
        thumbnail: image.clone(),
        thumbnail_fallback: image,
        art_hydrated: true,
        source: "jiosaavn".to_string(),
        reason: None,
        album,
    })
}

fn score_candidate(cand: &Track, target_title: &str, target_artist: &str, target_dur: Option<u64>) -> f64 {
    let ct = norm_text(&cand.title);
    let tt = norm_text(target_title);
    let ca = norm_text(&cand.artist);
    let ta = primary_artist_norm(target_artist);

    let title_sim = token_overlap(&tt, &ct);
    if title_sim < 0.4 {
        return -10.0;
    }
    let mut score = title_sim * 50.0;

    if !ta.is_empty() {
        let artist_sim = token_overlap(&ta, &ca);
        score += artist_sim * 35.0;
        if artist_sim == 0.0 {
            score -= 25.0;
        }
    } else {
        score += 10.0;
    }

    if ct == tt {
        score += 12.0;
    }

    let raw_lower = cand.title.to_lowercase();
    let target_lower = target_title.to_lowercase();
    for noisy in ["remix", "slowed", "reverb", "lofi", "lo-fi", "karaoke", "instrumental", "cover", "live", "8d", "unplugged", "mashup"] {
        if raw_lower.contains(noisy) && !target_lower.contains(noisy) {
            score -= 28.0;
        }
    }

    if let Some(td) = target_dur.filter(|&d| d > 0) {
        if cand.duration > 0 {
            let diff = cand.duration.abs_diff(td);
            if diff <= 3 {
                score += 14.0;
            } else if diff <= 8 {
                score += 8.0;
            } else if diff <= 20 {
                score += 2.0;
            } else if diff > 45 {
                score -= 25.0;
            }
        }
    }

    score
}

fn quality_candidates(quality: &str, has_320: bool) -> Vec<(u32, &'static str)> {
    match quality {
        "low" => vec![(96, "_96")],
        "medium" => vec![(160, "_160"), (96, "_96")],
        _ => {
            if has_320 {
                vec![(320, "_320"), (160, "_160"), (96, "_96")]
            } else {
                vec![(160, "_160"), (96, "_96")]
            }
        }
    }
}

fn apply_bitrate_suffix(base_url: &str, suffix: &str) -> String {
    let https = base_url.replace("http://", "https://");
    if BITRATE_SUFFIX_RE.is_match(&https) {
        BITRATE_SUFFIX_RE
            .replace(&https, format!("{suffix}$1"))
            .into_owned()
    } else {
        https
    }
}

pub struct JioSaavnService {
    search_cache: Mutex<LruCache<String, (Instant, Vec<Track>)>>,
    resolve_cache: Mutex<LruCache<(String, String), Option<ResolveResponse>>>,
    stream_cache: RwLock<HashMap<(String, String), (Instant, StreamInfo)>>,
    head_cache: Mutex<LruCache<(String, String), AudioHeadEntry>>,
    locks: Mutex<HashMap<(String, String), Arc<Mutex<()>>>>,
}

impl Default for JioSaavnService {
    fn default() -> Self {
        Self::new()
    }
}

impl JioSaavnService {
    pub fn new() -> Self {
        Self {
            search_cache: Mutex::new(LruCache::new(NonZeroUsize::new(128).unwrap())),
            resolve_cache: Mutex::new(LruCache::new(NonZeroUsize::new(256).unwrap())),
            stream_cache: RwLock::new(HashMap::new()),
            head_cache: Mutex::new(LruCache::new(NonZeroUsize::new(48).unwrap())),
            locks: Mutex::new(HashMap::new()),
        }
    }

    pub async fn search_songs(
        &self,
        client: &Client,
        query: &str,
        limit: usize,
    ) -> Result<Vec<Track>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let clamped = limit.clamp(1, 30);
        let cache_key = format!("{}|{clamped}", q.to_lowercase());
        {
            let mut guard = self.search_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < SEARCH_CACHE_TTL {
                    return Ok(cached.clone());
                }
            }
        }

        let n_str = clamped.to_string();
        let resp = client
            .get(SAAVN_API_URL)
            .query(&[
                ("__call", "search.getResults"),
                ("_format", "json"),
                ("_marker", "0"),
                ("api_version", "4"),
                ("ctx", "web6dot0"),
                ("q", q),
                ("p", "1"),
                ("n", n_str.as_str()),
            ])
            .header("User-Agent", WEB_UA)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| format!("JioSaavn search failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("JioSaavn HTTP {}", resp.status().as_u16()));
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid JioSaavn JSON: {e}"))?;

        let mut results = Vec::new();
        let mut seen = HashSet::new();
        if let Some(items) = data.get("results").and_then(Value::as_array) {
            for item in items {
                if item.get("type").and_then(Value::as_str).is_some_and(|t| t != "song") {
                    continue;
                }
                if let Some(tr) = parse_saavn_track(item) {
                    if let Some(ref id) = tr.id {
                        if seen.insert(id.clone()) {
                            results.push(tr);
                        }
                    }
                }
            }
        }

        self.search_cache
            .lock()
            .await
            .put(cache_key, (Instant::now(), results.clone()));
        Ok(results)
    }

    pub async fn resolve_match(
        &self,
        client: &Client,
        title: &str,
        artist: &str,
        duration: Option<u64>,
    ) -> Result<ResolveResponse, String> {
        let t = title.trim();
        if t.is_empty() {
            return Err("Title is required".to_string());
        }
        let key = (t.to_lowercase(), artist.trim().to_lowercase());
        {
            let mut guard = self.resolve_cache.lock().await;
            if let Some(cached) = guard.get(&key) {
                return cached
                    .clone()
                    .ok_or_else(|| format!("No JioSaavn match cached for {t}"));
            }
        }

        let primary_artist = artist.split([',', '&']).next().unwrap_or("").trim();
        let clean_title = BRACKET_NOISE_RE.replace_all(t, " ");
        let clean_title = MULTI_WS_RE.replace_all(&clean_title, " ").trim().to_string();
        let query = if primary_artist.is_empty() {
            clean_title
        } else {
            format!("{clean_title} {primary_artist}")
        };

        let candidates = self.search_songs(client, &query, 10).await?;
        let best = candidates
            .into_iter()
            .map(|c| {
                let s = score_candidate(&c, t, artist, duration);
                (s, c)
            })
            .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        let Some((best_score, tr)) = best else {
            self.resolve_cache.lock().await.put(key, None);
            return Err(format!("No JioSaavn match found for {t}"));
        };

        if best_score < MIN_RESOLVE_SCORE {
            self.resolve_cache.lock().await.put(key, None);
            return Err(format!(
                "Best JioSaavn match for {t} scored too low ({best_score:.1})"
            ));
        }

        let resolved = ResolveResponse {
            video_id: tr.id.unwrap_or_default(),
            duration: tr.duration,
            thumbnail: tr.thumbnail,
            thumbnail_fallback: tr.thumbnail_fallback,
        };
        self.resolve_cache
            .lock()
            .await
            .put(key, Some(resolved.clone()));
        Ok(resolved)
    }

    pub async fn invalidate_stream_cache(&self, raw_id: &str, quality: &str) {
        let key = (raw_id.to_string(), quality.to_string());
        self.stream_cache.write().await.remove(&key);
        self.head_cache.lock().await.pop(&key);
    }

    pub async fn get_cached_head(&self, raw_id: &str, quality: &str) -> Option<AudioHeadEntry> {
        let key = (raw_id.to_string(), quality.to_string());
        self.head_cache.lock().await.get(&key).cloned()
    }

    async fn lock_for(&self, raw_id: &str, quality: &str) -> Arc<Mutex<()>> {
        let mut guard = self.locks.lock().await;
        if guard.len() > 128 {
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        guard
            .entry((raw_id.to_string(), quality.to_string()))
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn resolve_audio_stream(
        &self,
        client: &Client,
        raw_id: &str,
        quality: &str,
        force_refresh: bool,
    ) -> Result<StreamInfo, String> {
        if !SAAVN_RAW_ID_RE.is_match(raw_id) {
            return Err("Invalid JioSaavn track ID".to_string());
        }
        let q = normalize_quality(Some(quality));
        let key = (raw_id.to_string(), q.to_string());

        if !force_refresh {
            let guard = self.stream_cache.read().await;
            if let Some((ts, info)) = guard.get(&key) {
                if ts.elapsed() < STREAM_CACHE_TTL {
                    return Ok(info.clone());
                }
            }
        }

        let lock = self.lock_for(raw_id, q).await;
        let _guard = lock.lock().await;

        if !force_refresh {
            let guard = self.stream_cache.read().await;
            if let Some((ts, info)) = guard.get(&key) {
                if ts.elapsed() < STREAM_CACHE_TTL {
                    return Ok(info.clone());
                }
            }
        }

        let resp = client
            .get(SAAVN_API_URL)
            .query(&[
                ("__call", "song.getDetails"),
                ("_format", "json"),
                ("_marker", "0"),
                ("api_version", "4"),
                ("ctx", "web6dot0"),
                ("pids", raw_id),
            ])
            .header("User-Agent", WEB_UA)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| format!("JioSaavn song.getDetails failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("JioSaavn HTTP {}", resp.status().as_u16()));
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid JioSaavn details JSON: {e}"))?;

        let song = data
            .get("songs")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| format!("JioSaavn track not found: {raw_id}"))?;

        let enc_url = song
            .pointer("/more_info/encrypted_media_url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "JioSaavn track missing encrypted_media_url".to_string())?;

        let base_url = decrypt_saavn_media_url(enc_url)?;
        let has_320 = song
            .pointer("/more_info/320kbps")
            .and_then(Value::as_str)
            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
        let duration = parse_u64_field(song.pointer("/more_info/duration"));
        let title = song
            .get("title")
            .and_then(Value::as_str)
            .map(unescape_html)
            .unwrap_or_default();

        let candidates = quality_candidates(q, has_320);
        let mut chosen: Option<(String, u32, Option<u64>, String)> = None;
        for (idx, (kbps, suffix)) in candidates.iter().enumerate() {
            let url = apply_bitrate_suffix(&base_url, suffix);
            if idx == candidates.len() - 1 {
                chosen = Some((url, *kbps, None, "audio/mp4".to_string()));
                break;
            }
            if let Ok(head) = client
                .head(&url)
                .header("User-Agent", WEB_UA)
                .timeout(Duration::from_secs(5))
                .send()
                .await
            {
                if head.status().is_success() {
                    let ct = head
                        .headers()
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("audio/mp4")
                        .to_string();
                    let cl = head
                        .headers()
                        .get("content-length")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<u64>().ok());
                    chosen = Some((url, *kbps, cl, ct));
                    break;
                }
            }
        }

        let (url, bitrate_kbps, content_length, mime_type) =
            chosen.ok_or_else(|| "No playable JioSaavn bitrate URL found".to_string())?;

        let mut http_headers = HashMap::new();
        http_headers.insert("User-Agent".to_string(), WEB_UA.to_string());

        let info = StreamInfo {
            video_id: format_saavn_id(raw_id),
            quality: q.to_string(),
            url,
            mime_type,
            codec: "AAC".to_string(),
            bitrate_kbps,
            content_length,
            http_headers,
            title,
            duration,
        };

        let mut cache = self.stream_cache.write().await;
        if cache.len() >= 80 {
            if let Some(oldest_k) = cache
                .iter()
                .min_by_key(|(_, (ts, _))| *ts)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_k);
            }
        }
        cache.insert(key, (Instant::now(), info.clone()));
        Ok(info)
    }

    pub async fn prepare_track(
        &self,
        client: &Client,
        raw_id: &str,
        quality: &str,
        force_refresh: bool,
    ) -> Result<PrepareResponse, String> {
        let q = normalize_quality(Some(quality));
        if force_refresh {
            self.invalidate_stream_cache(raw_id, q).await;
        }
        let info = self
            .resolve_audio_stream(client, raw_id, q, force_refresh)
            .await?;

        if !force_refresh {
            if let Some(existing) = self.get_cached_head(raw_id, q).await {
                return Ok(PrepareResponse {
                    video_id: format_saavn_id(raw_id),
                    quality: q.to_string(),
                    codec: existing.codec,
                    bitrate_kbps: existing.bitrate_kbps,
                    cached_head_bytes: existing.bytes.len(),
                    source: "jiosaavn".to_string(),
                });
            }
        }

        let end_byte = AUDIO_HEAD_BYTES.saturating_sub(1);
        let mut cached_len = 0usize;
        if let Ok(resp) = client
            .get(&info.url)
            .header("User-Agent", WEB_UA)
            .header("Accept-Encoding", "identity")
            .header("Range", format!("bytes=0-{end_byte}"))
            .timeout(Duration::from_secs(10))
            .send()
            .await
        {
            let status = resp.status().as_u16();
            if status == 206 || status == 200 {
                let total_length = resp
                    .headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_total)
                    .or(info.content_length);
                let mime_type = resp
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or(&info.mime_type)
                    .to_string();

                if let Ok(raw) = resp.bytes().await {
                    if !raw.is_empty() {
                        let slice = if raw.len() > AUDIO_HEAD_BYTES {
                            raw.slice(0..AUDIO_HEAD_BYTES)
                        } else {
                            raw
                        };
                        cached_len = slice.len();
                        let entry = AudioHeadEntry {
                            bytes: slice,
                            total_length: total_length.or(if status == 200 {
                                Some(cached_len as u64)
                            } else {
                                None
                            }),
                            mime_type,
                            codec: info.codec.clone(),
                            bitrate_kbps: info.bitrate_kbps,
                        };
                        self.head_cache
                            .lock()
                            .await
                            .put((raw_id.to_string(), q.to_string()), entry);
                    }
                }
            }
        }

        Ok(PrepareResponse {
            video_id: format_saavn_id(raw_id),
            quality: q.to_string(),
            codec: info.codec,
            bitrate_kbps: info.bitrate_kbps,
            cached_head_bytes: cached_len,
            source: "jiosaavn".to_string(),
        })
    }
}

// ---------------------------------------------------------------------------
// Base64 + FIPS 46-3 DES-ECB decryptor (zero external crypto dependencies)
// ---------------------------------------------------------------------------

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub(crate) fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let bytes: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for chunk in bytes.chunks_exact(4) {
        let a = b64_val(chunk[0]).ok_or("Invalid base64 char")?;
        let b = b64_val(chunk[1]).ok_or("Invalid base64 char")?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = b64_val(chunk[2]).ok_or("Invalid base64 char")?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = b64_val(chunk[3]).ok_or("Invalid base64 char")?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

const IP: [u8; 64] = [
    58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
    62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
    57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
    61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const FP: [u8; 64] = [
    40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
    38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
    36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
    34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

const E: [u8; 48] = [
    32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9,
    8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
    16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25,
    24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

const P: [u8; 32] = [
    16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
    2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];

const PC1: [u8; 56] = [
    57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
    10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
    63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
    14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

const PC2: [u8; 48] = [
    14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
    23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
    41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
    44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const SHIFTS: [u32; 16] = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const SBOX: [[u8; 64]; 8] = [
    [
        14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
        0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
        4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
        15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
    ],
    [
        15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
        3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
        0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
        13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
    ],
    [
        10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
        13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
        13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
        1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
    ],
    [
        7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
        13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
        10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
        3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
    ],
    [
        2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
        14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
        4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
        11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
    ],
    [
        12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
        10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
        9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
        4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
    ],
    [
        4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
        13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
        1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
        6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
    ],
    [
        13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
        1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
        7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
        2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
    ],
];

fn permute(input: u64, table: &[u8], in_bits: u32) -> u64 {
    let mut out = 0u64;
    for &pos in table {
        let bit = (input >> (in_bits - pos as u32)) & 1;
        out = (out << 1) | bit;
    }
    out
}

fn des_subkeys(key: &[u8; 8]) -> [u64; 16] {
    let k = u64::from_be_bytes(*key);
    let cd = permute(k, &PC1, 64);
    let mut c = ((cd >> 28) & 0x0fff_ffff) as u32;
    let mut d = (cd & 0x0fff_ffff) as u32;
    let mut subkeys = [0u64; 16];
    for (i, &shift) in SHIFTS.iter().enumerate() {
        c = ((c << shift) | (c >> (28 - shift))) & 0x0fff_ffff;
        d = ((d << shift) | (d >> (28 - shift))) & 0x0fff_ffff;
        let combined = ((c as u64) << 28) | (d as u64);
        subkeys[i] = permute(combined, &PC2, 56);
    }
    subkeys
}

fn des_decrypt_block(block: [u8; 8], subkeys: &[u64; 16]) -> [u8; 8] {
    let permuted = permute(u64::from_be_bytes(block), &IP, 64);
    let mut l = (permuted >> 32) as u32;
    let mut r = permuted as u32;

    for i in (0..16).rev() {
        let er = permute(r as u64, &E, 32) ^ subkeys[i];
        let mut s_out = 0u32;
        for box_idx in 0..8 {
            let chunk = ((er >> (42 - box_idx * 6)) & 0x3f) as usize;
            let row = ((chunk & 0x20) >> 4) | (chunk & 0x01);
            let col = (chunk >> 1) & 0x0f;
            s_out = (s_out << 4) | (SBOX[box_idx][row * 16 + col] as u32);
        }
        let f = permute(s_out as u64, &P, 32) as u32;
        let next_r = l ^ f;
        l = r;
        r = next_r;
    }

    let pre_fp = ((r as u64) << 32) | (l as u64);
    permute(pre_fp, &FP, 64).to_be_bytes()
}

pub fn decrypt_saavn_media_url(encrypted_b64: &str) -> Result<String, String> {
    let ct = base64_decode(encrypted_b64)?;
    if ct.is_empty() || ct.len() % 8 != 0 {
        return Err("Invalid DES ciphertext length".to_string());
    }
    let subkeys = des_subkeys(SAAVN_DES_KEY);
    let mut pt = Vec::with_capacity(ct.len());
    for chunk in ct.chunks_exact(8) {
        let block: [u8; 8] = chunk.try_into().unwrap();
        pt.extend_from_slice(&des_decrypt_block(block, &subkeys));
    }
    // Strip PKCS7 padding (or trailing null bytes).
    if let Some(&pad) = pt.last() {
        let pad_len = pad as usize;
        if pad_len >= 1
            && pad_len <= 8
            && pt.len() >= pad_len
            && pt[pt.len() - pad_len..].iter().all(|&b| b == pad)
        {
            pt.truncate(pt.len() - pad_len);
        }
    }
    while pt.last() == Some(&0) {
        pt.pop();
    }
    let url = String::from_utf8(pt).map_err(|e| format!("Invalid decrypted URL UTF-8: {e}"))?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Decrypted JioSaavn URL is invalid".to_string());
    }
    Ok(url.replace("http://", "https://"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypts_live_jiosaavn_media_url() {
        let enc = "ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyT79OrPehdsFwZi/fqnWtzOD6rU74/VgNwza9UKHCad4vlo/5jcR5GBw7tS9a8Gtq";
        let url = decrypt_saavn_media_url(enc).expect("decrypt succeeds");
        assert_eq!(
            url,
            "https://aac.saavncdn.com/820/5ddb9a79a5218f85ca9bef170f3a461d_96.mp4"
        );
        assert_eq!(
            apply_bitrate_suffix(&url, "_320"),
            "https://aac.saavncdn.com/820/5ddb9a79a5218f85ca9bef170f3a461d_320.mp4"
        );
    }

    #[test]
    fn parses_prefixed_ids_and_upgrades_art() {
        assert_eq!(parse_saavn_id("js:pW-kkdqr"), Some("pW-kkdqr"));
        assert_eq!(parse_saavn_id("dQw4w9WgXcQ"), None);
        assert_eq!(parse_saavn_id("js:../../bad"), None);
        assert_eq!(
            upgrade_saavn_art_url("https://c.saavncdn.com/820/Blinding-Lights-150x150.jpg"),
            "https://c.saavncdn.com/820/Blinding-Lights-500x500.jpg"
        );
        assert_eq!(
            unescape_html("Abel &quot;The Weeknd&quot; &amp; Friends"),
            "Abel \"The Weeknd\" & Friends"
        );
    }
}

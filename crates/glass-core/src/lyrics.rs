use crate::metadata::clean_for_lyrics;
use crate::types::{KaraokeWord, LyricsLine, LyricsResponse};
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use std::num::NonZeroUsize;
use std::sync::LazyLock;
use std::time::Duration;
use tokio::sync::Mutex;

const BETTER_LYRICS_URL: &str = "https://lyrics-api.boidu.dev/getLyrics";
const LYRICS_PLUS_URL: &str = "https://lyricsplus.binimum.org/v2/lyrics/get";
const LRCLIB_BASE: &str = "https://lrclib.net/api";
const NETEASE_SEARCH_URL: &str = "https://music.163.com/api/search/get";
const NETEASE_LYRIC_URL: &str = "https://music.163.com/api/song/lyric";
const KUGOU_SEARCH_URL: &str = "http://mobilecdn.kugou.com/api/v3/search/song";
const KUGOU_CAND_URL: &str = "http://krcs.kugou.com/search";
const KUGOU_DOWNLOAD_URL: &str = "http://lyrics.kugou.com/download";
const LYRICS_OVH_BASE: &str = "https://api.lyrics.ovh/v1";
const GOOGLE_TRANSLATE_URL: &str = "https://translate.googleapis.com/translate_a/single";
const USER_AGENT: &str = "GlassMusicPlayer/1.0 (local-rust-app)";
const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static TIMESTAMP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]").unwrap());
static TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[a-z0-9]+").unwrap());

static TTML_P_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<p\b([^>]*)>(.*?)</p>").unwrap());
static TTML_BG_SPAN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?s)<span\b[^>]*ttm:role="x-bg"[^>]*>.*?</span>"#).unwrap());
static TTML_SPAN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<span\b([^>]*)>([^<]*)</span>").unwrap());
static TTML_BEGIN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bbegin="([^"]+)""#).unwrap());
static TTML_END_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bend="([^"]+)""#).unwrap());
static XML_TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>").unwrap());

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibRecord {
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

pub fn normalize_lyrics_source(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("karaoke-ttml") | Some("betterlyrics") | Some("better-lyrics") | Some("ttml") => {
            "karaoke-ttml"
        }
        Some("lyricsplus") | Some("lyrics-plus") | Some("kpoe") => "lyricsplus",
        Some("lrclib") | Some("synced") | Some("line") => "lrclib",
        Some("netease") | Some("163") => "netease",
        Some("kugou") => "kugou",
        Some("lyricsovh") | Some("lyrics-ovh") | Some("lyrics.ovh") | Some("ovh") => "lyricsovh",
        _ => "auto",
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateLyricsResponse {
    pub target_lang: String,
    pub detected_lang: String,
    pub lines: Vec<String>,
}

pub struct LyricsService {
    cache: Mutex<LruCache<(String, String, u64, String), LyricsResponse>>,
    translate_cache: Mutex<LruCache<String, TranslateLyricsResponse>>,
}

impl Default for LyricsService {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsService {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(LruCache::new(NonZeroUsize::new(350).unwrap())),
            translate_cache: Mutex::new(LruCache::new(NonZeroUsize::new(150).unwrap())),
        }
    }

    pub async fn translate_lines(
        &self,
        client: &Client,
        raw_lines: &[String],
        target_lang: &str,
    ) -> Result<TranslateLyricsResponse, String> {
        use sha2::{Digest, Sha256};

        let target = {
            let t = target_lang.trim().to_ascii_lowercase();
            if t.is_empty() { "en".to_string() } else { t }
        };
        let lines: Vec<String> = raw_lines.iter().take(250).cloned().collect();
        if lines.is_empty() {
            return Ok(TranslateLyricsResponse {
                target_lang: target,
                detected_lang: String::new(),
                lines: Vec::new(),
            });
        }

        let mut hasher = Sha256::new();
        hasher.update(target.as_bytes());
        hasher.update(b"\n");
        for l in &lines {
            hasher.update(l.as_bytes());
            hasher.update(b"\n");
        }
        let digest = format!("{:x}", hasher.finalize());

        if let Some(hit) = self.translate_cache.lock().await.get(&digest).cloned() {
            return Ok(hit);
        }

        let chunks = chunk_translation_lines(&lines, 1200);
        let mut translated_out = Vec::with_capacity(lines.len());
        let mut detected_lang = String::new();

        for chunk in chunks {
            let joined = chunk.join("\n");
            if joined.trim().is_empty() {
                translated_out.extend(chunk);
                continue;
            }
            let resp = client
                .get(GOOGLE_TRANSLATE_URL)
                .query(&[
                    ("client", "gtx"),
                    ("sl", "auto"),
                    ("tl", target.as_str()),
                    ("dt", "t"),
                    ("q", joined.as_str()),
                ])
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .map_err(|e| format!("Translation request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Translation HTTP {}", resp.status().as_u16()));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| format!("Invalid translation payload: {e}"))?;
            let (lang, chunk_lines) = parse_gtx_translation(&body, chunk.len());
            if detected_lang.is_empty() && !lang.is_empty() {
                detected_lang = lang;
            }
            if chunk_lines.len() == chunk.len() {
                translated_out.extend(chunk_lines);
            } else {
                for i in 0..chunk.len() {
                    translated_out.push(
                        chunk_lines
                            .get(i)
                            .cloned()
                            .unwrap_or_else(|| chunk[i].clone()),
                    );
                }
            }
        }

        let res = TranslateLyricsResponse {
            target_lang: target,
            detected_lang,
            lines: translated_out,
        };
        self.translate_cache.lock().await.put(digest, res.clone());
        Ok(res)
    }

    pub async fn fetch_lyrics(
        &self,
        client: &Client,
        title: &str,
        artist: &str,
        duration: Option<u64>,
        prefer_karaoke: bool,
    ) -> LyricsResponse {
        let source = if prefer_karaoke { "auto" } else { "lrclib" };
        self.fetch_lyrics_from_source(client, title, artist, duration, Some(source))
            .await
    }

    pub async fn fetch_lyrics_from_source(
        &self,
        client: &Client,
        title: &str,
        artist: &str,
        duration: Option<u64>,
        source: Option<&str>,
    ) -> LyricsResponse {
        let (clean_title, clean_artist) = clean_for_lyrics(title, artist);
        if clean_title.is_empty() {
            return not_found(title, artist);
        }

        let norm_source = normalize_lyrics_source(source);
        let dur_bucket = duration
            .filter(|&d| d > 0)
            .map(|d| ((d as f64 / 5.0).round() * 5.0) as u64)
            .unwrap_or(0);
        let cache_key = (
            clean_title.to_lowercase(),
            clean_artist.to_lowercase(),
            dur_bucket,
            norm_source.to_string(),
        );

        {
            let mut guard = self.cache.lock().await;
            if let Some(hit) = guard.get(&cache_key) {
                return hit.clone();
            }
        }

        let result = match norm_source {
            "karaoke-ttml" => {
                fetch_better_lyrics_karaoke(client, &clean_title, &clean_artist, duration)
                    .await
                    .unwrap_or_else(|| not_found(&clean_title, &clean_artist))
            }
            "lyricsplus" => fetch_lyricsplus(client, &clean_title, &clean_artist, duration)
                .await
                .unwrap_or_else(|| not_found(&clean_title, &clean_artist)),
            "lrclib" => fetch_lrclib_lyrics(client, &clean_title, &clean_artist, duration).await,
            "netease" => fetch_netease_lyrics(client, &clean_title, &clean_artist, duration)
                .await
                .unwrap_or_else(|| not_found(&clean_title, &clean_artist)),
            "kugou" => fetch_kugou_lyrics(client, &clean_title, &clean_artist, duration)
                .await
                .unwrap_or_else(|| not_found(&clean_title, &clean_artist)),
            "lyricsovh" => fetch_lyrics_ovh(client, &clean_title, &clean_artist)
                .await
                .unwrap_or_else(|| not_found(&clean_title, &clean_artist)),
            _ => fetch_auto_lyrics(client, &clean_title, &clean_artist, duration).await,
        };

        if result.found {
            self.cache.lock().await.put(cache_key, result.clone());
        }
        result
    }
}

fn chunk_translation_lines(lines: &[String], max_chars: usize) -> Vec<Vec<String>> {
    let mut chunks = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut cur_len = 0usize;
    for line in lines {
        let add = line.chars().count() + 1;
        if !current.is_empty() && cur_len + add > max_chars {
            chunks.push(current);
            current = Vec::new();
            cur_len = 0;
        }
        cur_len += add;
        current.push(line.clone());
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn parse_gtx_translation(body: &Value, expected_lines: usize) -> (String, Vec<String>) {
    let detected = body
        .get(2)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut full = String::new();
    if let Some(segments) = body.get(0).and_then(Value::as_array) {
        for seg in segments {
            if let Some(part) = seg.get(0).and_then(Value::as_str) {
                full.push_str(part);
            }
        }
    }
    let mut out: Vec<String> = full.split('\n').map(|s| s.trim().to_string()).collect();
    if out.len() > expected_lines && out.last().is_some_and(String::is_empty) {
        out.pop();
    }
    (detected, out)
}

async fn fetch_auto_lyrics(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> LyricsResponse {
    // 1. BetterLyrics word/syllable-timed TTML karaoke
    if let Some(res) = fetch_better_lyrics_karaoke(client, clean_title, clean_artist, duration).await
    {
        return res;
    }
    // 2. LyricsPlus multi-provider word-timed JSON karaoke (Apple / QQ / Musixmatch)
    if let Some(res) = fetch_lyricsplus(client, clean_title, clean_artist, duration).await {
        return res;
    }
    // 3. LRCLIB line-synced / plain
    let lrclib = fetch_lrclib_lyrics(client, clean_title, clean_artist, duration).await;
    if lrclib.found && lrclib.synced {
        return lrclib;
    }
    // 4. NetEase line-synced LRC (great international & Hindi/Asian catalog)
    if let Some(res) = fetch_netease_lyrics(client, clean_title, clean_artist, duration).await {
        if res.synced {
            return res;
        }
    }
    // 5. Kugou line-synced LRC
    if let Some(res) = fetch_kugou_lyrics(client, clean_title, clean_artist, duration).await {
        if res.synced {
            return res;
        }
    }
    if lrclib.found {
        return lrclib;
    }
    // 6. Lyrics.ovh plain lyrics last resort
    if let Some(res) = fetch_lyrics_ovh(client, clean_title, clean_artist).await {
        return res;
    }
    not_found(clean_title, clean_artist)
}

fn parse_lyricsplus_json(body: &Value, fallback_title: &str, fallback_artist: &str) -> Option<LyricsResponse> {
    let raw_lines = body.get("lyrics").and_then(Value::as_array)?;
    let is_word = body
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|t| t.eq_ignore_ascii_case("word"));
    let mut lines = Vec::new();

    for entry in raw_lines {
        let start_ms = entry.get("time").and_then(Value::as_f64)?;
        let dur_ms = entry.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
        let start = (start_ms / 1000.0 * 1000.0).round() / 1000.0;
        let end = if dur_ms > 0.0 {
            Some(((start_ms + dur_ms) / 1000.0 * 1000.0).round() / 1000.0)
        } else {
            None
        };
        let mut words = Vec::new();
        if is_word {
            if let Some(syllables) = entry.get("syllabus").and_then(Value::as_array) {
                for syl in syllables {
                    let Some(w_start_ms) = syl.get("time").and_then(Value::as_f64) else {
                        continue;
                    };
                    let w_dur_ms = syl.get("duration").and_then(Value::as_f64).unwrap_or(40.0);
                    let raw_text = syl.get("text").and_then(Value::as_str).unwrap_or("");
                    let trimmed = raw_text.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let space_after = raw_text.ends_with(char::is_whitespace);
                    let w_start = (w_start_ms / 1000.0 * 1000.0).round() / 1000.0;
                    let w_end = (((w_start_ms + w_dur_ms.max(40.0)) / 1000.0) * 1000.0).round() / 1000.0;
                    words.push(KaraokeWord {
                        start: w_start,
                        end: w_end.max(w_start + 0.04),
                        text: trimmed.to_string(),
                        space_after,
                    });
                }
            }
        }
        let text = entry
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                let mut built = String::new();
                for (idx, w) in words.iter().enumerate() {
                    built.push_str(&w.text);
                    if w.space_after && idx + 1 < words.len() {
                        built.push(' ');
                    }
                }
                built
            });
        if text.is_empty() && words.is_empty() {
            continue;
        }
        lines.push(LyricsLine {
            time: start,
            end,
            text,
            words,
        });
    }

    if lines.is_empty() {
        return None;
    }
    let has_karaoke = lines.iter().any(|l| !l.words.is_empty());
    let track_name = body
        .pointer("/metadata/title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_title)
        .to_string();
    let artist_name = body
        .pointer("/metadata/artist")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_artist)
        .to_string();

    Some(LyricsResponse {
        found: true,
        synced: true,
        karaoke: has_karaoke,
        instrumental: false,
        source: "lyricsplus".to_string(),
        track_name,
        artist_name,
        lines,
        plain_lyrics: String::new(),
    })
}

async fn fetch_lyricsplus(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> Option<LyricsResponse> {
    let mut params: Vec<(&str, String)> = vec![
        ("title", clean_title.to_string()),
        ("artist", clean_artist.to_string()),
    ];
    if let Some(d) = duration.filter(|&d| d > 0) {
        params.push(("duration", d.to_string()));
    }
    let resp = client
        .get(LYRICS_PLUS_URL)
        .query(&params)
        .header("User-Agent", BROWSER_UA)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    parse_lyricsplus_json(&body, clean_title, clean_artist)
}

fn score_text_match(
    cand_title: &str,
    cand_artist: &str,
    cand_dur: Option<f64>,
    target_title: &str,
    target_artist: &str,
    target_dur: Option<u64>,
) -> f64 {
    let mut score = 0.0;
    let want_artist = tokens(target_artist);
    let cand_artist_t = tokens(cand_artist);
    if !want_artist.is_empty() && !cand_artist_t.is_empty() {
        let overlap =
            want_artist.intersection(&cand_artist_t).count() as f64 / want_artist.len() as f64;
        score += 30.0 * overlap;
    }
    let want_title = tokens(target_title);
    let cand_title_t = tokens(cand_title);
    if !want_title.is_empty() && !cand_title_t.is_empty() {
        let overlap =
            want_title.intersection(&cand_title_t).count() as f64 / want_title.len() as f64;
        score += 30.0 * overlap;
    }
    if let (Some(want_d), Some(cand_d)) = (target_dur.filter(|&d| d > 0), cand_dur) {
        let diff = (cand_d - want_d as f64).abs();
        if diff <= 3.0 {
            score += 25.0;
        } else if diff <= 8.0 {
            score += 12.0;
        } else if diff > 25.0 {
            score -= 25.0;
        }
    }
    score
}

async fn fetch_netease_lyrics(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> Option<LyricsResponse> {
    let query = if clean_artist.is_empty() {
        clean_title.to_string()
    } else {
        format!("{clean_title} {clean_artist}")
    };
    let search_resp = client
        .get(NETEASE_SEARCH_URL)
        .query(&[("s", query.as_str()), ("type", "1"), ("limit", "6")])
        .header("User-Agent", BROWSER_UA)
        .header("Referer", "https://music.163.com/")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !search_resp.status().is_success() {
        return None;
    }
    let search_json: Value = search_resp.json().await.ok()?;
    let songs = search_json.pointer("/result/songs").and_then(Value::as_array)?;
    let best = songs.iter().max_by(|a, b| {
        let a_name = a.get("name").and_then(Value::as_str).unwrap_or("");
        let a_art = a
            .get("artists")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.get("name").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        let a_dur = a.get("duration").and_then(Value::as_f64).map(|ms| ms / 1000.0);

        let b_name = b.get("name").and_then(Value::as_str).unwrap_or("");
        let b_art = b
            .get("artists")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.get("name").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        let b_dur = b.get("duration").and_then(Value::as_f64).map(|ms| ms / 1000.0);

        let sa = score_text_match(a_name, &a_art, a_dur, clean_title, clean_artist, duration);
        let sb = score_text_match(b_name, &b_art, b_dur, clean_title, clean_artist, duration);
        sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
    })?;

    let song_id = best.get("id").and_then(Value::as_u64)?;
    let best_title = best
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(clean_title)
        .to_string();
    let best_artist = best
        .get("artists")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clean_artist.to_string());

    let lyric_resp = client
        .get(NETEASE_LYRIC_URL)
        .query(&[
            ("id", song_id.to_string()),
            ("lv", "1".to_string()),
            ("kv", "1".to_string()),
            ("tv", "-1".to_string()),
        ])
        .header("User-Agent", BROWSER_UA)
        .header("Referer", "https://music.163.com/")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !lyric_resp.status().is_success() {
        return None;
    }
    let lyric_json: Value = lyric_resp.json().await.ok()?;
    let raw_lrc = lyric_json.pointer("/lrc/lyric").and_then(Value::as_str)?;
    let lines = parse_lrc(raw_lrc);
    if !lines.is_empty() {
        return Some(LyricsResponse {
            found: true,
            synced: true,
            karaoke: false,
            instrumental: false,
            source: "netease".to_string(),
            track_name: best_title,
            artist_name: best_artist,
            lines,
            plain_lyrics: String::new(),
        });
    }
    let plain = raw_lrc.trim();
    if plain.is_empty() {
        return None;
    }
    Some(LyricsResponse {
        found: true,
        synced: false,
        karaoke: false,
        instrumental: false,
        source: "netease".to_string(),
        track_name: best_title,
        artist_name: best_artist,
        lines: Vec::new(),
        plain_lyrics: plain.to_string(),
    })
}

fn decode_kugou_base64_lrc(content: &str) -> Option<String> {
    let bytes = crate::jiosaavn::base64_decode(content).ok()?;
    let text = String::from_utf8_lossy(&bytes).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

async fn fetch_kugou_lyrics(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> Option<LyricsResponse> {
    let keyword = if clean_artist.is_empty() {
        clean_title.to_string()
    } else {
        format!("{clean_title} {clean_artist}")
    };
    let search_resp = client
        .get(KUGOU_SEARCH_URL)
        .query(&[
            ("format", "json"),
            ("keyword", keyword.as_str()),
            ("pagesize", "6"),
        ])
        .header("User-Agent", BROWSER_UA)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !search_resp.status().is_success() {
        return None;
    }
    let search_json: Value = search_resp.json().await.ok()?;
    let infos = search_json.pointer("/data/info").and_then(Value::as_array)?;
    let best = infos.iter().max_by(|a, b| {
        let a_title = a.get("songname").and_then(Value::as_str).unwrap_or("");
        let b_title = b.get("songname").and_then(Value::as_str).unwrap_or("");
        let penalty = |t: &str| {
            let l = t.to_lowercase();
            if l.contains("live") || l.contains("remix") || l.contains("acoustic") || l.contains("cover") {
                -8.0
            } else {
                0.0
            }
        };
        let sa = score_text_match(
            a_title,
            a.get("singername").and_then(Value::as_str).unwrap_or(""),
            a.get("duration").and_then(Value::as_f64),
            clean_title,
            clean_artist,
            duration,
        ) + penalty(a_title);
        let sb = score_text_match(
            b_title,
            b.get("singername").and_then(Value::as_str).unwrap_or(""),
            b.get("duration").and_then(Value::as_f64),
            clean_title,
            clean_artist,
            duration,
        ) + penalty(b_title);
        sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
    })?;

    let hash = best.get("hash").and_then(Value::as_str)?;
    let dur_ms = best
        .get("duration")
        .and_then(Value::as_u64)
        .or(duration)
        .unwrap_or(0)
        * 1000;
    let best_title = best
        .get("songname")
        .and_then(Value::as_str)
        .unwrap_or(clean_title)
        .to_string();
    let best_artist = best
        .get("singername")
        .and_then(Value::as_str)
        .unwrap_or(clean_artist)
        .to_string();

    let cand_resp = client
        .get(KUGOU_CAND_URL)
        .query(&[
            ("ver", "1".to_string()),
            ("man", "yes".to_string()),
            ("client", "mobi".to_string()),
            ("keyword", String::new()),
            ("duration", dur_ms.to_string()),
            ("hash", hash.to_string()),
        ])
        .header("User-Agent", BROWSER_UA)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !cand_resp.status().is_success() {
        return None;
    }
    let cand_json: Value = cand_resp.json().await.ok()?;
    let c0 = cand_json.get("candidates").and_then(Value::as_array)?.first()?;
    let id = c0.get("id").and_then(Value::as_str)?;
    let accesskey = c0.get("accesskey").and_then(Value::as_str)?;

    let dl_resp = client
        .get(KUGOU_DOWNLOAD_URL)
        .query(&[
            ("ver", "1"),
            ("client", "pc"),
            ("id", id),
            ("accesskey", accesskey),
            ("fmt", "lrc"),
            ("charset", "utf8"),
        ])
        .header("User-Agent", BROWSER_UA)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !dl_resp.status().is_success() {
        return None;
    }
    let dl_json: Value = dl_resp.json().await.ok()?;
    let content = dl_json.get("content").and_then(Value::as_str)?;
    let lrc_text = decode_kugou_base64_lrc(content)?;
    let lines = parse_lrc(&lrc_text);
    if !lines.is_empty() {
        return Some(LyricsResponse {
            found: true,
            synced: true,
            karaoke: false,
            instrumental: false,
            source: "kugou".to_string(),
            track_name: best_title,
            artist_name: best_artist,
            lines,
            plain_lyrics: String::new(),
        });
    }
    Some(LyricsResponse {
        found: true,
        synced: false,
        karaoke: false,
        instrumental: false,
        source: "kugou".to_string(),
        track_name: best_title,
        artist_name: best_artist,
        lines: Vec::new(),
        plain_lyrics: lrc_text,
    })
}

fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn fetch_lyrics_ovh(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
) -> Option<LyricsResponse> {
    if clean_artist.is_empty() {
        return None;
    }
    let url = format!(
        "{LYRICS_OVH_BASE}/{}/{}",
        encode_path_segment(clean_artist),
        encode_path_segment(clean_title)
    );
    let resp = client
        .get(url)
        .header("User-Agent", BROWSER_UA)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let plain = body
        .get("lyrics")
        .and_then(Value::as_str)?
        .replace('\u{2005}', " ")
        .trim()
        .to_string();
    if plain.is_empty() {
        return None;
    }
    Some(LyricsResponse {
        found: true,
        synced: false,
        karaoke: false,
        instrumental: false,
        source: "lyricsovh".to_string(),
        track_name: clean_title.to_string(),
        artist_name: clean_artist.to_string(),
        lines: Vec::new(),
        plain_lyrics: plain,
    })
}

async fn fetch_better_lyrics_karaoke(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> Option<LyricsResponse> {
    let mut params: Vec<(&str, String)> = vec![
        ("s", clean_title.to_string()),
        ("a", clean_artist.to_string()),
    ];
    if let Some(d) = duration.filter(|&d| d > 0) {
        params.push(("d", d.to_string()));
    }

    let resp = client
        .get(BETTER_LYRICS_URL)
        .query(&params)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let body: Value = resp.json().await.ok()?;
    let ttml = body.get("ttml").and_then(Value::as_str)?;
    let lines = parse_ttml_karaoke(ttml);
    if !lines.iter().any(|l| !l.words.is_empty()) {
        return None;
    }

    Some(LyricsResponse {
        found: true,
        synced: true,
        karaoke: true,
        instrumental: false,
        source: "karaoke-ttml".to_string(),
        track_name: clean_title.to_string(),
        artist_name: clean_artist.to_string(),
        lines,
        plain_lyrics: String::new(),
    })
}

async fn fetch_lrclib_lyrics(
    client: &Client,
    clean_title: &str,
    clean_artist: &str,
    duration: Option<u64>,
) -> LyricsResponse {
    let mut best_entry: Option<LrcLibRecord> = None;

    if !clean_artist.is_empty() {
        let mut params: Vec<(&str, String)> = vec![
            ("track_name", clean_title.to_string()),
            ("artist_name", clean_artist.to_string()),
        ];
        if let Some(d) = duration.filter(|&d| d > 0) {
            params.push(("duration", d.to_string()));
        }
        if let Ok(resp) = client
            .get(format!("{LRCLIB_BASE}/get"))
            .query(&params)
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(rec) = resp.json::<LrcLibRecord>().await {
                    if rec
                        .synced_lyrics
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        return format_lrclib_record(&rec);
                    }
                    best_entry = Some(rec);
                }
            }
        }
    }

    let mut queries = Vec::new();
    if !clean_artist.is_empty() {
        queries.push(format!("{clean_artist} {clean_title}"));
    }
    queries.push(clean_title.to_string());

    let mut candidates: Vec<LrcLibRecord> = Vec::new();
    for q in queries {
        if let Ok(resp) = client
            .get(format!("{LRCLIB_BASE}/search"))
            .query(&[("q", q)])
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(items) = resp.json::<Vec<LrcLibRecord>>().await {
                    let has_synced = items
                        .iter()
                        .any(|i| i.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty()));
                    candidates.extend(items);
                    if has_synced {
                        break;
                    }
                }
            }
        }
    }

    if let Some(entry) = best_entry {
        candidates.push(entry);
    }

    if let Some(best) = candidates.into_iter().max_by(|a, b| {
        let sa = score_candidate(a, clean_title, clean_artist, duration);
        let sb = score_candidate(b, clean_title, clean_artist, duration);
        sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
    }) {
        format_lrclib_record(&best)
    } else {
        not_found(clean_title, clean_artist)
    }
}

pub fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

pub fn parse_ttml_time(raw: &str) -> Option<f64> {
    let s = raw.trim().trim_end_matches('s');
    if s.is_empty() {
        return None;
    }
    if !s.contains(':') {
        let v: f64 = s.parse().ok()?;
        return Some((v * 1000.0).round() / 1000.0);
    }
    let parts: Vec<&str> = s.split(':').collect();
    let total = match parts.len() {
        2 => {
            let m: f64 = parts[0].parse().ok()?;
            let sec: f64 = parts[1].parse().ok()?;
            m * 60.0 + sec
        }
        3 => {
            let h: f64 = parts[0].parse().ok()?;
            let m: f64 = parts[1].parse().ok()?;
            let sec: f64 = parts[2].parse().ok()?;
            h * 3600.0 + m * 60.0 + sec
        }
        _ => return None,
    };
    Some((total * 1000.0).round() / 1000.0)
}

pub fn parse_ttml_karaoke(ttml: &str) -> Vec<LyricsLine> {
    let mut lines = Vec::new();

    for p_cap in TTML_P_RE.captures_iter(ttml) {
        let p_attrs = p_cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let p_inner_raw = p_cap.get(2).map(|m| m.as_str()).unwrap_or("");

        // Strip optional background-vocal wrapper blocks
        let p_inner = TTML_BG_SPAN_RE.replace_all(p_inner_raw, "");

        let p_begin = TTML_BEGIN_RE
            .captures(p_attrs)
            .and_then(|c| c.get(1))
            .and_then(|m| parse_ttml_time(m.as_str()));
        let p_end = TTML_END_RE
            .captures(p_attrs)
            .and_then(|c| c.get(1))
            .and_then(|m| parse_ttml_time(m.as_str()));

        let span_matches: Vec<_> = TTML_SPAN_RE.captures_iter(&p_inner).collect();
        let mut words: Vec<KaraokeWord> = Vec::new();

        for (i, cap) in span_matches.iter().enumerate() {
            let Some(full_m) = cap.get(0) else {
                continue;
            };
            let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            let raw_text = cap.get(2).map(|m| m.as_str()).unwrap_or("");

            let start = TTML_BEGIN_RE
                .captures(attrs)
                .and_then(|c| c.get(1))
                .and_then(|m| parse_ttml_time(m.as_str()));
            let end = TTML_END_RE
                .captures(attrs)
                .and_then(|c| c.get(1))
                .and_then(|m| parse_ttml_time(m.as_str()));

            let (Some(start), Some(end)) = (start, end) else {
                continue;
            };

            let decoded = decode_xml_entities(raw_text);
            let trimmed = decoded.trim();
            if trimmed.is_empty() {
                continue;
            }

            // Preserve whether whitespace exists after this span so multi-syllable
            // words like <span>e</span><span>nough</span> stay seamlessly joined!
            let trailing_space_inside = decoded.ends_with(char::is_whitespace);
            let gap_has_space = if let Some(next_cap) = span_matches.get(i + 1) {
                if let Some(next_m) = next_cap.get(0) {
                    let next_start = next_m.start();
                    if next_start >= full_m.end() {
                        p_inner[full_m.end()..next_start]
                            .chars()
                            .any(char::is_whitespace)
                    } else {
                        false
                    }
                } else {
                    false
                }
            } else {
                false
            };

            words.push(KaraokeWord {
                start,
                end: end.max(start + 0.04),
                text: trimmed.to_string(),
                space_after: trailing_space_inside || gap_has_space,
            });
        }

        if !words.is_empty() {
            let mut full_text = String::new();
            for (idx, w) in words.iter().enumerate() {
                full_text.push_str(&w.text);
                if w.space_after && idx + 1 < words.len() {
                    full_text.push(' ');
                }
            }
            let line_start = p_begin.unwrap_or(words[0].start);
            let line_end = p_end.or_else(|| words.last().map(|w| w.end));
            lines.push(LyricsLine {
                time: line_start,
                end: line_end,
                text: full_text,
                words,
            });
        } else if let Some(start) = p_begin {
            let stripped = XML_TAG_RE.replace_all(&p_inner, "");
            let text = decode_xml_entities(&stripped).trim().to_string();
            if !text.is_empty() {
                lines.push(LyricsLine {
                    time: start,
                    end: p_end,
                    text,
                    words: Vec::new(),
                });
            }
        }
    }

    lines.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    lines
}

pub fn parse_lrc(lrc_text: &str) -> Vec<LyricsLine> {
    if lrc_text.trim().is_empty() {
        return Vec::new();
    }

    let mut lines = Vec::new();
    for raw_line in lrc_text.lines() {
        let captures: Vec<_> = TIMESTAMP_RE.captures_iter(raw_line).collect();
        if captures.is_empty() {
            continue;
        }
        let text = TIMESTAMP_RE.replace_all(raw_line, "").trim().to_string();
        if text.is_empty() {
            continue;
        }
        for cap in captures {
            let mins: f64 = cap.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0.0);
            let secs: f64 = cap.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0.0);
            let ms = match cap.get(3).map(|m| m.as_str()) {
                None => 0.0,
                Some(frac) if frac.len() == 1 => frac.parse::<f64>().unwrap_or(0.0) * 0.1,
                Some(frac) if frac.len() == 2 => frac.parse::<f64>().unwrap_or(0.0) * 0.01,
                Some(frac) => frac[..3.min(frac.len())].parse::<f64>().unwrap_or(0.0) * 0.001,
            };
            let timestamp = ((mins * 60.0 + secs + ms) * 1000.0).round() / 1000.0;
            lines.push(LyricsLine {
                time: timestamp,
                end: None,
                text: text.clone(),
                words: Vec::new(),
            });
        }
    }

    lines.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    lines
}

fn tokens(s: &str) -> HashSet<String> {
    TOKEN_RE
        .find_iter(&s.to_lowercase())
        .map(|m| m.as_str().to_string())
        .collect()
}

fn score_candidate(
    cand: &LrcLibRecord,
    target_title: &str,
    target_artist: &str,
    duration: Option<u64>,
) -> f64 {
    let mut score = 0.0;
    if cand
        .synced_lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        score += 50.0;
    } else if cand
        .plain_lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        score += 15.0;
    } else if cand.instrumental.unwrap_or(false) {
        score += 5.0;
    }

    let want_artist = tokens(target_artist);
    let cand_artist = tokens(cand.artist_name.as_deref().unwrap_or(""));
    if !want_artist.is_empty() && !cand_artist.is_empty() {
        let overlap =
            want_artist.intersection(&cand_artist).count() as f64 / want_artist.len() as f64;
        score += 25.0 * overlap;
    }

    let want_title = tokens(target_title);
    let cand_title = tokens(cand.track_name.as_deref().unwrap_or(""));
    if !want_title.is_empty() && !cand_title.is_empty() {
        let overlap =
            want_title.intersection(&cand_title).count() as f64 / want_title.len() as f64;
        score += 20.0 * overlap;
    }

    if let (Some(want_dur), Some(cand_dur)) = (duration.filter(|&d| d > 0), cand.duration) {
        let diff = (cand_dur - want_dur as f64).abs();
        if diff <= 3.0 {
            score += 20.0;
        } else if diff <= 8.0 {
            score += 10.0;
        } else if diff > 25.0 {
            score -= 25.0;
        }
    }

    score
}

fn format_lrclib_record(rec: &LrcLibRecord) -> LyricsResponse {
    let synced_raw = rec.synced_lyrics.as_deref().unwrap_or("");
    let plain_raw = rec.plain_lyrics.clone().unwrap_or_default();
    let instrumental = rec.instrumental.unwrap_or(false);
    let lines = parse_lrc(synced_raw);
    let has_synced = !lines.is_empty();
    let has_plain = !plain_raw.trim().is_empty();

    LyricsResponse {
        found: has_synced || has_plain || instrumental,
        synced: has_synced,
        karaoke: false,
        instrumental: instrumental && !has_synced && !has_plain,
        source: if has_synced || has_plain || instrumental {
            "lrclib".to_string()
        } else {
            "none".to_string()
        },
        track_name: rec.track_name.clone().unwrap_or_default(),
        artist_name: rec.artist_name.clone().unwrap_or_default(),
        lines,
        plain_lyrics: plain_raw,
    }
}

fn not_found(title: &str, artist: &str) -> LyricsResponse {
    LyricsResponse {
        found: false,
        synced: false,
        karaoke: false,
        instrumental: false,
        source: "none".to_string(),
        track_name: title.to_string(),
        artist_name: artist.to_string(),
        lines: Vec::new(),
        plain_lyrics: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_multi_timestamp_lrc() {
        let sample = "\n[00:12.34]First line\n[00:20.50][01:05.125]Chorus line\n[00:15.00]\n[00:18.5]Second line\n";
        let parsed = parse_lrc(sample);
        let times: Vec<f64> = parsed.iter().map(|l| l.time).collect();
        let texts: Vec<&str> = parsed.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(times, vec![12.34, 18.5, 20.5, 65.125]);
        assert_eq!(
            texts,
            vec!["First line", "Second line", "Chorus line", "Chorus line"]
        );
    }

    #[test]
    fn parses_apple_music_ttml_karaoke_syllables() {
        let ttml = r#"
<tt xmlns="http://www.w3.org/ns/ttml" itunes:timing="Word">
  <body><div>
    <p begin="30.189" end="32.529"><span begin="30.189" end="30.396">I&apos;ve</span> <span begin="30.396" end="30.642">been</span> <span begin="31.839" end="31.996">e</span><span begin="31.996" end="32.529">nough</span></p>
    <p begin="01:02.500" end="01:04.000"><span begin="01:02.500" end="01:03.200">Next</span> <span begin="01:03.200" end="01:04.000">line</span></p>
  </div></body>
</tt>
"#;
        let lines = parse_ttml_karaoke(ttml);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "I've been enough");
        assert_eq!(lines[0].words.len(), 4);
        assert_eq!(lines[0].words[0].text, "I've");
        assert!(lines[0].words[0].space_after);
        assert_eq!(lines[0].words[2].text, "e");
        assert!(!lines[0].words[2].space_after);
        assert_eq!(lines[0].words[3].text, "nough");
        assert_eq!(lines[1].time, 62.5);
        assert_eq!(lines[1].text, "Next line");
    }

    #[test]
    fn parses_lyricsplus_and_kugou_and_normalizes_sources() {
        assert_eq!(normalize_lyrics_source(None), "auto");
        assert_eq!(normalize_lyrics_source(Some("BetterLyrics")), "karaoke-ttml");
        assert_eq!(normalize_lyrics_source(Some("lyrics-plus")), "lyricsplus");
        assert_eq!(normalize_lyrics_source(Some("synced")), "lrclib");
        assert_eq!(normalize_lyrics_source(Some("netease")), "netease");
        assert_eq!(normalize_lyrics_source(Some("kugou")), "kugou");
        assert_eq!(normalize_lyrics_source(Some("lyrics.ovh")), "lyricsovh");

        let lp = serde_json::json!({
            "type": "Word",
            "metadata": { "title": "Blinding Lights", "artist": "The Weeknd" },
            "lyrics": [{
                "time": 30189,
                "duration": 2340,
                "text": "I've been enough",
                "syllabus": [
                    { "time": 30189, "duration": 207, "text": "I've " },
                    { "time": 30396, "duration": 246, "text": "been " },
                    { "time": 31839, "duration": 157, "text": "e" },
                    { "time": 31996, "duration": 533, "text": "nough" }
                ]
            }]
        });
        let res = parse_lyricsplus_json(&lp, "fallback", "fallback").expect("lyricsplus");
        assert!(res.karaoke);
        assert_eq!(res.source, "lyricsplus");
        assert_eq!(res.lines[0].words.len(), 4);
        assert!(res.lines[0].words[0].space_after);
        assert!(!res.lines[0].words[2].space_after);

        // "[00:10.50]Hello world" in standard base64
        let decoded = decode_kugou_base64_lrc("WzAwOjEwLjUwXUhlbGxvIHdvcmxk").expect("kugou lrc");
        let lines = parse_lrc(&decoded);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "Hello world");
    }

    #[test]
    fn parses_gtx_translation_and_chunks_lines() {
        let input: Vec<String> = vec!["line one".into(), "line two".into(), "line three".into()];
        let chunks = chunk_translation_lines(&input, 20);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0], vec!["line one", "line two"]);
        assert_eq!(chunks[1], vec!["line three"]);

        let body = serde_json::json!([
            [
                ["Hello\n", "Hola\n", null, null, 1],
                ["World", "Mundo", null, null, 1]
            ],
            null,
            "es"
        ]);
        let (lang, lines) = parse_gtx_translation(&body, 2);
        assert_eq!(lang, "es");
        assert_eq!(lines, vec!["Hello", "World"]);
    }
}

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
const LRCLIB_BASE: &str = "https://lrclib.net/api";
const USER_AGENT: &str = "GlassMusicPlayer/1.0 (local-rust-app)";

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

pub struct LyricsService {
    cache: Mutex<LruCache<(String, String, u64, bool), LyricsResponse>>,
}

impl Default for LyricsService {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsService {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(LruCache::new(NonZeroUsize::new(250).unwrap())),
        }
    }

    pub async fn fetch_lyrics(
        &self,
        client: &Client,
        title: &str,
        artist: &str,
        duration: Option<u64>,
        prefer_karaoke: bool,
    ) -> LyricsResponse {
        let (clean_title, clean_artist) = clean_for_lyrics(title, artist);
        if clean_title.is_empty() {
            return not_found(title, artist);
        }

        let dur_bucket = duration
            .filter(|&d| d > 0)
            .map(|d| ((d as f64 / 5.0).round() * 5.0) as u64)
            .unwrap_or(0);
        let cache_key = (
            clean_title.to_lowercase(),
            clean_artist.to_lowercase(),
            dur_bucket,
            prefer_karaoke,
        );

        {
            let mut guard = self.cache.lock().await;
            if let Some(hit) = guard.get(&cache_key) {
                return hit.clone();
            }
        }

        // 1. Primary: Apple Music word/syllable-timed TTML Karaoke via BetterLyrics
        if prefer_karaoke {
            if let Some(karaoke_res) =
                fetch_better_lyrics_karaoke(client, &clean_title, &clean_artist, duration).await
            {
                self.cache.lock().await.put(cache_key, karaoke_res.clone());
                return karaoke_res;
            }
        }

        // 2. Fallback: LRCLIB line-synced / plain lyrics (do not cache misses from transient errors)
        let fallback = fetch_lrclib_lyrics(client, &clean_title, &clean_artist, duration).await;
        if fallback.found {
            self.cache.lock().await.put(cache_key, fallback.clone());
        }
        fallback
    }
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
}

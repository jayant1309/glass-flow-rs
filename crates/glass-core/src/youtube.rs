use crate::artwork::{is_square_studio_art, upgrade_square_art_url};
use crate::metadata::clean_track_metadata;
use crate::types::{PrepareResponse, ResolveResponse, StreamInfo, Track};
use bytes::Bytes;
use lru::LruCache;
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{Mutex, RwLock};

pub const AUDIO_HEAD_BYTES: usize = 512 * 1024; // 512 KB (~25-35s of audio in RAM for <5ms instant skips)
const STREAM_CACHE_TTL: Duration = Duration::from_secs(600);
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(600);
const PLAYER_COOLDOWN_TTL: Duration = Duration::from_secs(600);
const WEB_CLIENT_VERSION: &str = "2.20250101.00.00";
const YTM_CLIENT_VERSION: &str = "1.20250101.01.00";
const YTM_SONGS_FILTER: &str = "EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D";
const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static VIDEO_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").unwrap());

// Persistent Python yt-dlp worker: imports yt_dlp once & reuses keep-alive HTTPS sessions.
const WARM_WORKER_SCRIPT: &str = r#"
import json, sys, yt_dlp

real_out = sys.stdout
sys.stdout = sys.stderr
ydls = {}

def get_ydl(fmt):
    ydl = ydls.get(fmt)
    if ydl is None:
        ydl = yt_dlp.YoutubeDL({
            "format": fmt,
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "nocheckcertificate": True,
        })
        ydls[fmt] = ydl
    return ydl

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        vid = req["id"]
        fmt = req["fmt"]
        info = get_ydl(fmt).extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
        if not info:
            raise RuntimeError("No stream info")
        url = info.get("url")
        if not url:
            for rf in (info.get("requested_formats") or []):
                if rf.get("acodec") != "none" and rf.get("url"):
                    url = rf["url"]
                    info = rf
                    break
        if not url:
            raise RuntimeError("No playable audio URL")
        resp = {
            "ok": True,
            "url": url,
            "ext": info.get("ext") or "m4a",
            "acodec": info.get("acodec") or "",
            "abr": info.get("abr") or info.get("tbr") or 0,
            "filesize": info.get("filesize") or info.get("filesize_approx"),
            "http_headers": info.get("http_headers") or {},
            "duration": info.get("duration") or 0,
            "title": info.get("title") or "",
        }
    except Exception as exc:
        resp = {"ok": False, "error": str(exc)}
    real_out.write(json.dumps(resp) + "\n")
    real_out.flush()
"#;

#[derive(Debug, Clone)]
pub struct AudioHeadEntry {
    pub bytes: Bytes,
    pub total_length: Option<u64>,
    pub mime_type: String,
    pub codec: String,
    pub bitrate_kbps: u32,
}

pub fn normalize_quality(q: Option<&str>) -> &'static str {
    match q.unwrap_or("high").trim().to_lowercase().as_str() {
        "low" | "saver" | "data-saver" => "low",
        "medium" | "standard" | "normal" => "medium",
        _ => "high",
    }
}

pub fn format_selector_for_quality(quality: &str) -> &'static str {
    match quality {
        "low" => "bestaudio[abr<=72][ext=m4a]/bestaudio[abr<=72]/worstaudio",
        "medium" => "bestaudio[abr<=135][ext=m4a]/bestaudio[ext=m4a]/bestaudio/best",
        _ => {
            // macOS WKWebView's Web Audio AnalyserNode drops samples/returns zeros on many
            // WebM/Opus streams; prefer highest-bitrate native AAC/M4A on macOS.
            if cfg!(target_os = "macos") {
                "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best"
            } else {
                "bestaudio[abr>135]/bestaudio[ext=m4a]/bestaudio/best"
            }
        }
    }
}

pub fn friendly_codec(acodec: &str, ext: &str) -> String {
    let c = acodec.to_lowercase();
    if c.contains("opus") {
        return "Opus".to_string();
    }
    if c.contains("mp4a") || c.contains("aac") {
        return "AAC".to_string();
    }
    if c.contains("mp3") {
        return "MP3".to_string();
    }
    if c.contains("vorbis") {
        return "Vorbis".to_string();
    }
    match ext.to_lowercase().as_str() {
        "m4a" | "mp4" => "AAC".to_string(),
        "webm" | "opus" => "Opus".to_string(),
        "mp3" => "MP3".to_string(),
        other => other.to_uppercase(),
    }
}

pub fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let slash = header_val.rfind('/')?;
    let total_str = header_val[slash + 1..].trim();
    if total_str == "*" {
        return None;
    }
    total_str.parse::<u64>().ok()
}

pub fn validate_video_id(video_id: &str) -> Result<&str, String> {
    if VIDEO_ID_RE.is_match(video_id) {
        Ok(video_id)
    } else {
        Err("Invalid YouTube video ID".to_string())
    }
}

pub fn parse_duration_text(text: &str) -> Option<u64> {
    let trimmed = text.trim();
    if trimmed.is_empty() || !trimmed.contains(':') {
        return None;
    }
    let mut total: u64 = 0;
    for part in trimmed.split(':') {
        let val: u64 = part.trim().parse().ok()?;
        total = total.checked_mul(60)?.checked_add(val)?;
    }
    if total > 0 {
        Some(total)
    } else {
        None
    }
}

fn web_context() -> Value {
    json!({
        "client": {
            "clientName": "WEB",
            "clientVersion": WEB_CLIENT_VERSION,
            "hl": "en",
            "gl": "US"
        }
    })
}

fn ytm_context() -> Value {
    json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": YTM_CLIENT_VERSION,
            "hl": "en",
            "gl": "US"
        }
    })
}

fn parse_ytm_song_item(item: &Value) -> Option<Track> {
    let vid = item
        .pointer("/playlistItemData/videoId")
        .or_else(|| item.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
        .and_then(Value::as_str)?;
    if !VIDEO_ID_RE.is_match(vid) {
        return None;
    }

    let flex_cols = item.get("flexColumns").and_then(Value::as_array)?;
    let raw_title = flex_cols
        .first()
        .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
        .map(|v| extract_text(Some(v)))
        .unwrap_or_default();
    if raw_title.trim().is_empty() {
        return None;
    }

    let mut artist = String::new();
    let mut duration: u64 = 0;

    if let Some(meta_runs) = flex_cols
        .get(1)
        .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text/runs"))
        .and_then(Value::as_array)
    {
        let mut artist_parts: Vec<String> = Vec::new();
        for run in meta_runs {
            let txt = run.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if txt.is_empty() || txt == "•" {
                continue;
            }
            if let Some(d) = parse_duration_text(txt) {
                duration = d;
                continue;
            }
            let lower = txt.to_lowercase();
            if lower == "song" || lower == "video" || lower == "single" || lower == "ep" {
                continue;
            }
            let page_type = run
                .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(Value::as_str)
                .unwrap_or("");
            if page_type == "MUSIC_PAGE_TYPE_ARTIST" {
                artist_parts.push(txt.to_string());
            } else if page_type == "MUSIC_PAGE_TYPE_ALBUM" || lower.contains("plays") || lower.contains("views") {
                continue;
            } else if artist_parts.is_empty() {
                artist_parts.push(txt.to_string());
            }
        }
        artist = artist_parts.join(", ");
    }

    if artist.is_empty() {
        if let Some(second_text) = flex_cols
            .get(1)
            .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
        {
            let full = extract_text(Some(second_text));
            let first = full
                .split('•')
                .map(str::trim)
                .find(|s| {
                    let l = s.to_lowercase();
                    !s.is_empty() && l != "song" && l != "video" && parse_duration_text(s).is_none()
                })
                .unwrap_or("");
            artist = first.to_string();
        }
    }

    if duration == 0 {
        if let Some(fixed_cols) = item.get("fixedColumns").and_then(Value::as_array) {
            for col in fixed_cols {
                let txt = extract_text(col.pointer("/musicResponsiveListItemFixedColumnRenderer/text"));
                if let Some(d) = parse_duration_text(&txt) {
                    duration = d;
                    break;
                }
            }
        }
    }

    let (title, clean_artist) = clean_track_metadata(&raw_title, &artist);
    let (raw_thumb, yt_fallback) = pick_best_thumb(
        vid,
        item.pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails"),
    );
    let thumbnail = upgrade_square_art_url(&raw_thumb);
    let is_sq = is_square_studio_art(&thumbnail);

    Some(Track {
        id: Some(vid.to_string()),
        spotify_id: None,
        title: if title.is_empty() { raw_title.trim().to_string() } else { title },
        artist: if clean_artist.is_empty() { "Unknown Artist".to_string() } else { clean_artist },
        raw_title: Some(raw_title),
        duration,
        thumbnail,
        thumbnail_fallback: if is_sq && raw_thumb != yt_fallback { raw_thumb } else { yt_fallback },
        art_hydrated: is_sq,
        source: "ytmusic".to_string(),
        reason: None,
        album: None,
    })
}

fn parse_ytm_card_shelf(card: &Value) -> Option<Track> {
    let vid = card
        .pointer("/onTap/watchEndpoint/videoId")
        .or_else(|| card.pointer("/buttons/0/buttonRenderer/command/watchEndpoint/videoId"))
        .and_then(Value::as_str)?;
    if !VIDEO_ID_RE.is_match(vid) {
        return None;
    }
    let raw_title = extract_text(card.get("title"));
    if raw_title.trim().is_empty() {
        return None;
    }
    let subtitle = extract_text(card.get("subtitle"));
    let mut artist = String::new();
    let mut duration: u64 = 0;
    for part in subtitle.split('•').map(str::trim) {
        let lower = part.to_lowercase();
        if part.is_empty() || lower == "song" || lower == "video" || lower.contains("plays") || lower.contains("views") {
            continue;
        }
        if let Some(d) = parse_duration_text(part) {
            duration = d;
            continue;
        }
        if artist.is_empty() {
            artist = part.to_string();
        }
    }
    let (title, clean_artist) = clean_track_metadata(&raw_title, &artist);
    let (raw_thumb, yt_fallback) = pick_best_thumb(
        vid,
        card.pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails"),
    );
    let thumbnail = upgrade_square_art_url(&raw_thumb);
    let is_sq = is_square_studio_art(&thumbnail);

    Some(Track {
        id: Some(vid.to_string()),
        spotify_id: None,
        title: if title.is_empty() { raw_title.trim().to_string() } else { title },
        artist: if clean_artist.is_empty() { "Unknown Artist".to_string() } else { clean_artist },
        raw_title: Some(raw_title),
        duration,
        thumbnail,
        thumbnail_fallback: if is_sq && raw_thumb != yt_fallback { raw_thumb } else { yt_fallback },
        art_hydrated: is_sq,
        source: "ytmusic".to_string(),
        reason: None,
        album: None,
    })
}

fn collect_ytm_search_items(data: &Value, out: &mut Vec<Track>, seen: &mut HashSet<String>) {
    let sections = data
        .pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
        .and_then(Value::as_array);
    let Some(sections) = sections else {
        return;
    };
    for sec in sections {
        if let Some(card) = sec.get("musicCardShelfRenderer") {
            if let Some(tr) = parse_ytm_card_shelf(card) {
                if let Some(ref id) = tr.id {
                    if seen.insert(id.clone()) {
                        out.push(tr);
                    }
                }
            }
            if let Some(sub_items) = card.get("contents").and_then(Value::as_array) {
                for sub in sub_items {
                    if let Some(item) = sub.get("musicResponsiveListItemRenderer") {
                        if let Some(tr) = parse_ytm_song_item(item) {
                            if let Some(ref id) = tr.id {
                                if seen.insert(id.clone()) {
                                    out.push(tr);
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(shelf_items) = sec
            .pointer("/musicShelfRenderer/contents")
            .and_then(Value::as_array)
        {
            for entry in shelf_items {
                if let Some(item) = entry.get("musicResponsiveListItemRenderer") {
                    if let Some(tr) = parse_ytm_song_item(item) {
                        if let Some(ref id) = tr.id {
                            if seen.insert(id.clone()) {
                                out.push(tr);
                            }
                        }
                    }
                }
            }
        }
    }
}

fn extract_text(val: Option<&Value>) -> String {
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

fn pick_best_thumb(video_id: &str, thumbnails: Option<&Value>) -> (String, String) {
    let fallback = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
    let mut best_url = String::new();
    let mut best_area: u64 = 0;

    if let Some(arr) = thumbnails.and_then(Value::as_array) {
        for t in arr {
            let Some(url) = t.get("url").and_then(Value::as_str) else {
                continue;
            };
            let w = t.get("width").and_then(Value::as_u64).unwrap_or(0);
            let h = t.get("height").and_then(Value::as_u64).unwrap_or(0);
            let area = w * h;
            if area >= best_area {
                best_area = area;
                best_url = url.to_string();
            }
        }
    }

    if best_url.is_empty() {
        best_url = fallback.clone();
    }
    (best_url, fallback)
}

fn parse_video_renderer(vr: &Value) -> Option<Track> {
    let vid = vr.get("videoId").and_then(Value::as_str)?;
    if !VIDEO_ID_RE.is_match(vid) {
        return None;
    }
    let len_str = extract_text(vr.get("lengthText"));
    let duration = parse_duration_text(&len_str)?;

    let raw_title = extract_text(vr.get("title"));
    if raw_title.is_empty() {
        return None;
    }
    let channel = {
        let c = extract_text(vr.get("ownerText"));
        if !c.is_empty() {
            c
        } else {
            extract_text(vr.get("shortBylineText"))
        }
    };
    let (title, artist) = clean_track_metadata(&raw_title, &channel);
    let (thumbnail, thumbnail_fallback) = pick_best_thumb(vid, vr.pointer("/thumbnail/thumbnails"));
    let is_sq = is_square_studio_art(&thumbnail);

    Some(Track {
        id: Some(vid.to_string()),
        spotify_id: None,
        title,
        artist,
        raw_title: Some(raw_title),
        duration,
        thumbnail,
        thumbnail_fallback,
        art_hydrated: is_sq,
        source: "youtube".to_string(),
        reason: None,
        album: None,
    })
}

fn collect_search_items(
    items: &[Value],
    out: &mut Vec<Track>,
    seen: &mut HashSet<String>,
) -> Option<String> {
    let mut continuation: Option<String> = None;
    for entry in items {
        if let Some(vr) = entry.get("videoRenderer") {
            if let Some(tr) = parse_video_renderer(vr) {
                if let Some(ref id) = tr.id {
                    if seen.insert(id.clone()) {
                        out.push(tr);
                    }
                }
            }
        } else if let Some(isr) = entry.get("itemSectionRenderer") {
            if let Some(inner) = isr.get("contents").and_then(Value::as_array) {
                let _ = collect_search_items(inner, out, seen);
            }
        } else if let Some(cir) = entry.get("continuationItemRenderer") {
            if let Some(tok) = cir
                .pointer("/continuationEndpoint/continuationCommand/token")
                .and_then(Value::as_str)
            {
                continuation = Some(tok.to_string());
            }
        }
    }
    continuation
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "m4a" | "mp4" => "audio/mp4",
        "webm" | "opus" => "audio/webm",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "audio/mp4",
    }
}

fn find_yt_dlp_python() -> Option<PathBuf> {
    if let Ok(env_py) = std::env::var("YT_DLP_PYTHON") {
        let p = PathBuf::from(env_py);
        if p.exists() && p.is_file() {
            return Some(p);
        }
    }
    None
}

fn find_yt_dlp_binary() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("YT_DLP_PATH") {
        let p = PathBuf::from(env_path);
        if p.exists() && p.is_file() {
            return Some(p);
        }
    }

    let candidate_names: &[&str] = if cfg!(target_os = "windows") {
        &["yt-dlp.exe", "yt-dlp-x86_64-pc-windows-msvc.exe", "yt-dlp"]
    } else {
        &["yt-dlp", "yt-dlp-aarch64-apple-darwin", "yt-dlp-x86_64-apple-darwin"]
    };

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in candidate_names {
                let sibling = dir.join(name);
                if sibling.exists() && sibling.is_file() {
                    return Some(sibling);
                }
                let resource = dir.join("../Resources").join(name);
                if resource.exists() && resource.is_file() {
                    return Some(resource);
                }
            }
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in candidate_names {
                let candidate = dir.join(name);
                if candidate.exists() && candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let winget = PathBuf::from(local_app_data).join("Microsoft/WinGet/Links/yt-dlp.exe");
        if winget.exists() && winget.is_file() {
            return Some(winget);
        }
    }

    for fixed in ["/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp"] {
        let p = PathBuf::from(fixed);
        if p.exists() && p.is_file() {
            return Some(p);
        }
    }

    None
}

fn external_extractor_url() -> Option<String> {
    if let Ok(url) = std::env::var("GLASS_EXTRACTOR_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    #[cfg(target_os = "android")]
    {
        return Some("http://127.0.0.1:17429/extract".to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

pub fn parse_bridge_json(v: &Value, video_id: &str, quality: &str) -> Result<StreamInfo, String> {
    if !v.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let msg = v
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Android NewPipe bridge extraction failed");
        return Err(msg.to_string());
    }
    let url = v
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        return Err("Extractor bridge returned empty stream URL".to_string());
    }
    let mime_type = v
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("audio/mp4")
        .to_string();
    let codec = v
        .get("codec")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            if mime_type.contains("webm") {
                "Opus".to_string()
            } else {
                "AAC".to_string()
            }
        });
    let bitrate_kbps = v
        .get("bitrateKbps")
        .and_then(Value::as_u64)
        .unwrap_or(128) as u32;
    let content_length = v.get("contentLength").and_then(Value::as_u64);
    let duration = v.get("duration").and_then(Value::as_u64).unwrap_or(0);
    let title = v
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let mut http_headers = HashMap::new();
    if let Some(obj) = v.get("httpHeaders").and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(s) = val.as_str() {
                http_headers.insert(k.clone(), s.to_string());
            }
        }
    }

    Ok(StreamInfo {
        video_id: video_id.to_string(),
        quality: quality.to_string(),
        url,
        mime_type,
        codec,
        bitrate_kbps,
        content_length,
        http_headers,
        title,
        duration,
    })
}

async fn extract_stream_via_bridge(
    client: &Client,
    base_url: &str,
    video_id: &str,
    quality: &str,
) -> Result<StreamInfo, String> {
    let resp = client
        .get(base_url)
        .query(&[("id", video_id), ("quality", quality)])
        .timeout(Duration::from_secs(14))
        .send()
        .await
        .map_err(|e| format!("Local extractor bridge error: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Local extractor bridge HTTP {}",
            resp.status().as_u16()
        ));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from extractor bridge: {e}"))?;
    parse_bridge_json(&val, video_id, quality)
}

struct WarmWorkerProc {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl WarmWorkerProc {
    fn spawn(py_bin: &PathBuf) -> Result<Self, String> {
        let mut cmd = Command::new(py_bin);
        cmd.args(["-u", "-c", WARM_WORKER_SCRIPT])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn warm yt-dlp worker: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Missing worker stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Missing worker stdout".to_string())?;

        Ok(Self {
            _child: child,
            stdin,
            stdout: BufReader::new(stdout),
        })
    }

    async fn extract(&mut self, video_id: &str, quality: &str) -> Result<StreamInfo, String> {
        let req_line = json!({
            "id": video_id,
            "fmt": format_selector_for_quality(quality),
        })
        .to_string()
            + "\n";

        self.stdin
            .write_all(req_line.as_bytes())
            .await
            .map_err(|e| format!("Worker write failed: {e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("Worker flush failed: {e}"))?;

        let mut resp_line = String::new();
        let n = tokio::time::timeout(Duration::from_secs(20), self.stdout.read_line(&mut resp_line))
            .await
            .map_err(|_| "Warm worker timed out".to_string())?
            .map_err(|e| format!("Worker read failed: {e}"))?;

        if n == 0 {
            return Err("Warm worker closed stdout".to_string());
        }

        let v: Value =
            serde_json::from_str(&resp_line).map_err(|e| format!("Bad worker JSON: {e}"))?;
        if !v.get("ok").and_then(Value::as_bool).unwrap_or(false) {
            let msg = v
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Unknown extraction error");
            return Err(msg.to_string());
        }

        parse_extracted_json(&v, video_id, quality)
    }
}

struct WarmYtDlpPool {
    py_bin: Option<PathBuf>,
    slots: [Arc<Mutex<Option<WarmWorkerProc>>>; 2],
}

impl WarmYtDlpPool {
    fn new() -> Self {
        Self {
            py_bin: find_yt_dlp_python(),
            slots: [Arc::new(Mutex::new(None)), Arc::new(Mutex::new(None))],
        }
    }

    async fn extract(&self, video_id: &str, quality: &str) -> Option<Result<StreamInfo, String>> {
        let py_bin = self.py_bin.as_ref()?;

        // Prefer whichever slot is immediately free so foreground play and background prefetch never contend
        let mut guard = match self.slots[0].try_lock() {
            Ok(g) => g,
            Err(_) => match self.slots[1].try_lock() {
                Ok(g) => g,
                Err(_) => self.slots[0].lock().await,
            },
        };

        for attempt in 0..2 {
            if guard.is_none() {
                match WarmWorkerProc::spawn(py_bin) {
                    Ok(proc) => *guard = Some(proc),
                    Err(e) => return Some(Err(e)),
                }
            }
            if let Some(worker) = guard.as_mut() {
                match worker.extract(video_id, quality).await {
                    Ok(info) => return Some(Ok(info)),
                    Err(err) => {
                        // Reset broken worker pipe once
                        *guard = None;
                        if attempt == 1 {
                            return Some(Err(err));
                        }
                    }
                }
            }
        }
        None
    }
}

pub struct YouTubeService {
    stream_cache: RwLock<HashMap<(String, String), (Instant, StreamInfo)>>,
    head_cache: Mutex<LruCache<(String, String), AudioHeadEntry>>,
    search_cache: Mutex<LruCache<(String, usize), (Instant, Vec<Track>)>>,
    video_locks: Mutex<HashMap<(String, String), Arc<Mutex<()>>>>,
    resolve_cache: Mutex<LruCache<(String, String), ResolveResponse>>,
    innertube_player_cooldown: RwLock<Option<Instant>>,
    warm_pool: WarmYtDlpPool,
}

impl Default for YouTubeService {
    fn default() -> Self {
        Self::new()
    }
}

impl YouTubeService {
    pub fn new() -> Self {
        Self {
            stream_cache: RwLock::new(HashMap::new()),
            head_cache: Mutex::new(LruCache::new(NonZeroUsize::new(14).unwrap())),
            search_cache: Mutex::new(LruCache::new(NonZeroUsize::new(100).unwrap())),
            video_locks: Mutex::new(HashMap::new()),
            resolve_cache: Mutex::new(LruCache::new(NonZeroUsize::new(500).unwrap())),
            innertube_player_cooldown: RwLock::new(None),
            warm_pool: WarmYtDlpPool::new(),
        }
    }

    /// Fast YouTube Music Songs catalog search (native 1:1 square album art + official audio),
    /// with automatic fallback to standard YouTube WEB search if YTM returns too few results.
    pub async fn search_ytm_songs(
        &self,
        client: &Client,
        query: &str,
        limit: usize,
    ) -> Result<Vec<Track>, String> {
        let resp = client
            .post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false")
            .header("User-Agent", WEB_UA)
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(&json!({
                "context": ytm_context(),
                "query": query,
                "params": YTM_SONGS_FILTER,
            }))
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| format!("YouTube Music search failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("YouTube Music HTTP {}", resp.status().as_u16()));
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid YouTube Music JSON: {e}"))?;

        let mut results = Vec::with_capacity(limit);
        let mut seen = HashSet::new();
        collect_ytm_search_items(&data, &mut results, &mut seen);
        results.truncate(limit);
        Ok(results)
    }

    /// Fast pure-Rust catalog search preferring YouTube Music Songs with LRU cache.
    pub async fn search_tracks(
        &self,
        client: &Client,
        query: &str,
        limit: usize,
    ) -> Result<Vec<Track>, String> {
        let clamped = limit.clamp(1, 30);
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }

        let cache_key = (trimmed.to_lowercase(), clamped);
        {
            let mut guard = self.search_cache.lock().await;
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < SEARCH_CACHE_TTL {
                    return Ok(cached.clone());
                }
            }
        }

        // Primary: YouTube Music Songs catalog (clean official audio + 1:1 album art)
        let mut results = self
            .search_ytm_songs(client, trimmed, clamped)
            .await
            .unwrap_or_default();
        let mut seen: HashSet<String> = results
            .iter()
            .filter_map(|t| t.id.clone())
            .collect();

        // Fallback / top-up: standard YouTube WEB search when YTM returns few songs
        if results.len() < clamped.min(4) {
            if let Ok(resp) = client
                .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
                .header("User-Agent", WEB_UA)
                .json(&json!({
                    "context": web_context(),
                    "query": trimmed,
                }))
                .timeout(Duration::from_secs(10))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(data) = resp.json::<Value>().await {
                        let mut continuation: Option<String> = None;
                        if let Some(sections) = data
                            .pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
                            .and_then(Value::as_array)
                        {
                            continuation = collect_search_items(sections, &mut results, &mut seen);
                        }
                        if results.len() < clamped.min(15) {
                            if let Some(token) = continuation {
                                if let Ok(cont_resp) = client
                                    .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
                                    .header("User-Agent", WEB_UA)
                                    .json(&json!({
                                        "context": web_context(),
                                        "continuation": token,
                                    }))
                                    .timeout(Duration::from_secs(8))
                                    .send()
                                    .await
                                {
                                    if let Ok(cont_data) = cont_resp.json::<Value>().await {
                                        if let Some(cmds) = cont_data
                                            .get("onResponseReceivedCommands")
                                            .and_then(Value::as_array)
                                        {
                                            for cmd in cmds {
                                                if let Some(items) = cmd
                                                    .pointer("/appendContinuationItemsAction/continuationItems")
                                                    .and_then(Value::as_array)
                                                {
                                                    let _ = collect_search_items(items, &mut results, &mut seen);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if results.is_empty() {
            return Err("No matching tracks found".to_string());
        }

        results.truncate(clamped);
        self.search_cache
            .lock()
            .await
            .put(cache_key, (Instant::now(), results.clone()));
        Ok(results)
    }

    pub async fn resolve_youtube_match(
        &self,
        client: &Client,
        title: &str,
        artist: &str,
        duration: Option<u64>,
    ) -> Result<ResolveResponse, String> {
        let key = (title.trim().to_lowercase(), artist.trim().to_lowercase());
        {
            let mut guard = self.resolve_cache.lock().await;
            if let Some(hit) = guard.get(&key) {
                return Ok(hit.clone());
            }
        }

        let primary_artist = artist.split(',').next().unwrap_or("").trim();
        let query = format!("{primary_artist} {} official audio", title.trim())
            .trim()
            .to_string();

        let candidates = self.search_tracks(client, &query, 6).await?;
        if candidates.is_empty() {
            return Err(format!("No YouTube match found for {title}"));
        }

        let best = candidates
            .into_iter()
            .max_by(|a, b| {
                let sa = score_match(a, title, artist, duration);
                let sb = score_match(b, title, artist, duration);
                sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
            })
            .ok_or_else(|| "No match candidates".to_string())?;

        let resolved = ResolveResponse {
            video_id: best.id.unwrap_or_default(),
            duration: best.duration,
            thumbnail: best.thumbnail,
            thumbnail_fallback: best.thumbnail_fallback,
        };

        self.resolve_cache.lock().await.put(key, resolved.clone());
        Ok(resolved)
    }

    pub async fn get_radio_tracks(
        &self,
        client: &Client,
        video_id: Option<&str>,
        title: &str,
        artist: &str,
        exclude_ids: &HashSet<String>,
        limit: usize,
    ) -> Result<Vec<Track>, String> {
        let clamped = limit.clamp(5, 40);

        let seed_id = match video_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => validate_video_id(id)?.to_string(),
            None if !title.trim().is_empty() => {
                self.resolve_youtube_match(client, title, artist, None)
                    .await?
                    .video_id
            }
            None => return Err("A video id or title is required for radio recommendations".into()),
        };

        let mut seen = exclude_ids.clone();
        seen.insert(seed_id.clone());

        let mut tracks = Vec::with_capacity(clamped);

        if let Ok(resp) = client
            .post("https://www.youtube.com/youtubei/v1/next?prettyPrint=false")
            .header("User-Agent", WEB_UA)
            .json(&json!({
                "context": web_context(),
                "videoId": seed_id,
                "playlistId": format!("RD{seed_id}"),
            }))
            .timeout(Duration::from_secs(10))
            .send()
            .await
        {
            if let Ok(data) = resp.json::<Value>().await {
                if let Some(items) = data
                    .pointer("/contents/twoColumnWatchNextResults/playlist/playlist/contents")
                    .and_then(Value::as_array)
                {
                    for entry in items {
                        let Some(pvr) = entry.get("playlistPanelVideoRenderer") else {
                            continue;
                        };
                        if let Some(tr) = parse_video_renderer(pvr) {
                            if let Some(ref id) = tr.id {
                                if seen.insert(id.clone()) {
                                    tracks.push(tr);
                                    if tracks.len() >= clamped {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if tracks.len() < clamped.min(10) {
            let fallback_seed = if !artist.trim().is_empty() {
                artist.trim()
            } else if !title.trim().is_empty() {
                title.trim()
            } else {
                "popular"
            };
            let q = format!("{fallback_seed} music mix");
            if let Ok(extra) = self.search_tracks(client, &q, 25).await {
                for tr in extra {
                    if let Some(ref id) = tr.id {
                        if seen.insert(id.clone()) {
                            tracks.push(tr);
                            if tracks.len() >= clamped {
                                break;
                            }
                        }
                    }
                }
            }
        }

        Ok(tracks)
    }

    pub async fn invalidate_stream_cache(&self, video_id: &str, quality: &str) {
        let key = (video_id.to_string(), quality.to_string());
        self.stream_cache.write().await.remove(&key);
        self.head_cache.lock().await.pop(&key);
    }

    pub async fn get_cached_head(&self, video_id: &str, quality: &str) -> Option<AudioHeadEntry> {
        let key = (video_id.to_string(), quality.to_string());
        self.head_cache.lock().await.get(&key).cloned()
    }

    async fn lock_for_video(&self, video_id: &str, quality: &str) -> Arc<Mutex<()>> {
        let mut guard = self.video_locks.lock().await;
        if guard.len() > 256 {
            guard.clear();
        }
        guard
            .entry((video_id.to_string(), quality.to_string()))
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn resolve_audio_stream(
        &self,
        client: &Client,
        video_id: &str,
        quality: &str,
        force_refresh: bool,
    ) -> Result<StreamInfo, String> {
        validate_video_id(video_id)?;
        let q = normalize_quality(Some(quality));
        let key = (video_id.to_string(), q.to_string());

        if !force_refresh {
            let guard = self.stream_cache.read().await;
            if let Some((ts, info)) = guard.get(&key) {
                if ts.elapsed() < STREAM_CACHE_TTL {
                    return Ok(info.clone());
                }
            }
        }

        let vid_lock = self.lock_for_video(video_id, q).await;
        let _lock_guard = vid_lock.lock().await;

        if !force_refresh {
            let guard = self.stream_cache.read().await;
            if let Some((ts, info)) = guard.get(&key) {
                if ts.elapsed() < STREAM_CACHE_TTL {
                    return Ok(info.clone());
                }
            }
        }

        let info = if let Some(bridge_url) = external_extractor_url() {
            // Android / Fire TV Stick standalone Kotlin NewPipeExtractor bridge
            extract_stream_via_bridge(client, &bridge_url, video_id, q).await?
        } else {
            // Circuit-breaker: skip InnerTube player probe for 10 min after a LOGIN_REQUIRED miss
            let skip_player = {
                let cd = self.innertube_player_cooldown.read().await;
                cd.is_some_and(|t| t.elapsed() < PLAYER_COOLDOWN_TTL)
            };

            let mut resolved = None;
            if !skip_player {
                if let Some(stream) = try_innertube_player(client, video_id, q).await {
                    resolved = Some(stream);
                } else {
                    *self.innertube_player_cooldown.write().await = Some(Instant::now());
                }
            }

            match resolved {
                Some(s) => s,
                None => match self.warm_pool.extract(video_id, q).await {
                    Some(Ok(s)) => s,
                    _ => extract_stream_via_yt_dlp(video_id, q).await?,
                },
            }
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

    /// Pre-resolves video ID, warms StreamInfo, and caches the first 512 KB of audio in RAM.
    pub async fn prepare_track(
        &self,
        client: &Client,
        video_id: Option<&str>,
        title: &str,
        artist: &str,
        duration: Option<u64>,
        quality: &str,
    ) -> Result<PrepareResponse, String> {
        let q = normalize_quality(Some(quality));
        let vid = match video_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => validate_video_id(id)?.to_string(),
            None if !title.trim().is_empty() => {
                self.resolve_youtube_match(client, title, artist, duration)
                    .await?
                    .video_id
            }
            None => return Err("A video id or title is required".to_string()),
        };

        let info = self.resolve_audio_stream(client, &vid, q, false).await?;

        if let Some(existing) = self.get_cached_head(&vid, q).await {
            return Ok(PrepareResponse {
                video_id: vid,
                quality: q.to_string(),
                codec: existing.codec,
                bitrate_kbps: existing.bitrate_kbps,
                cached_head_bytes: existing.bytes.len(),
            });
        }

        // Pre-fetch opening 512 KB into RAM so skipping plays in <5ms
        let end_byte = AUDIO_HEAD_BYTES.saturating_sub(1);
        let mut req = client.get(&info.url);
        for (k, v) in &info.http_headers {
            let kl = k.to_lowercase();
            if kl == "host" || kl == "range" || kl == "accept-encoding" {
                continue;
            }
            req = req.header(k.as_str(), v.as_str());
        }
        req = req
            .header("Accept-Encoding", "identity")
            .header("Range", format!("bytes=0-{end_byte}"))
            .timeout(Duration::from_secs(12));

        let mut cached_len = 0usize;
        if let Ok(resp) = req.send().await {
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
                            total_length: total_length.or_else(|| {
                                if status == 200 {
                                    Some(cached_len as u64)
                                } else {
                                    None
                                }
                            }),
                            mime_type,
                            codec: info.codec.clone(),
                            bitrate_kbps: info.bitrate_kbps,
                        };
                        self.head_cache
                            .lock()
                            .await
                            .put((vid.clone(), q.to_string()), entry);
                    }
                }
            }
        }

        Ok(PrepareResponse {
            video_id: vid,
            quality: q.to_string(),
            codec: info.codec,
            bitrate_kbps: info.bitrate_kbps,
            cached_head_bytes: cached_len,
        })
    }
}

fn score_match(
    track: &Track,
    want_title: &str,
    want_artist: &str,
    want_duration: Option<u64>,
) -> f64 {
    let mut score = 0.0;
    let raw_lower = track
        .raw_title
        .as_deref()
        .unwrap_or(&track.title)
        .to_lowercase();
    let artist_lower = track.artist.to_lowercase();
    let want_lower = want_title.to_lowercase();

    if artist_lower.contains("topic") || artist_lower.contains("vevo") {
        score += 18.0;
    }
    if raw_lower.contains("official audio") || raw_lower.contains("audio") {
        score += 14.0;
    }
    if raw_lower.contains("official") {
        score += 6.0;
    }

    for bad in [
        "cover",
        "karaoke",
        "slowed",
        "reverb",
        "8d audio",
        "nightcore",
        "sped up",
        "remix",
    ] {
        if raw_lower.contains(bad) && !want_lower.contains(bad) {
            score -= 22.0;
        }
    }

    if let Some(want_dur) = want_duration.filter(|&d| d > 0) {
        let diff = (track.duration as f64 - want_dur as f64).abs();
        if diff <= 5.0 {
            score += 24.0;
        } else if diff <= 12.0 {
            score += 14.0;
        } else if diff > 45.0 {
            score -= 20.0;
        }
    }

    let primary_artist = want_artist
        .split(',')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if !primary_artist.is_empty()
        && (raw_lower.contains(&primary_artist) || artist_lower.contains(&primary_artist))
    {
        score += 12.0;
    }

    score
}

async fn try_innertube_player(client: &Client, video_id: &str, quality: &str) -> Option<StreamInfo> {
    let ua = "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
    let ctx = json!({
        "client": {
            "clientName": "ANDROID_VR",
            "clientVersion": "1.60.19",
            "deviceMake": "Oculus",
            "deviceModel": "Quest 3",
            "osName": "Android",
            "osVersion": "12L",
            "androidSdkVersion": 32,
            "hl": "en",
            "gl": "US"
        }
    });

    let resp = client
        .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("User-Agent", ua)
        .header("X-YouTube-Client-Name", "28")
        .header("X-YouTube-Client-Version", "1.60.19")
        .json(&json!({
            "context": ctx,
            "videoId": video_id,
            "contentCheckOk": true,
            "racyCheckOk": true,
        }))
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;

    let data: Value = resp.json().await.ok()?;
    let formats = data
        .pointer("/streamingData/adaptiveFormats")
        .and_then(Value::as_array)?;

    let audio_fmts: Vec<&Value> = formats
        .iter()
        .filter(|f| {
            f.get("url").and_then(Value::as_str).is_some()
                && f.get("mimeType")
                    .and_then(Value::as_str)
                    .is_some_and(|m| m.starts_with("audio/"))
        })
        .collect();

    if audio_fmts.is_empty() {
        return None;
    }

    let chosen = match quality {
        "low" => audio_fmts
            .iter()
            .min_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(u64::MAX)),
        "medium" => audio_fmts
            .iter()
            .filter(|f| {
                f.get("mimeType")
                    .and_then(Value::as_str)
                    .is_some_and(|m| m.starts_with("audio/mp4"))
            })
            .max_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(0))
            .or_else(|| audio_fmts.first()),
        _ => {
            if cfg!(target_os = "macos") {
                audio_fmts
                    .iter()
                    .filter(|f| {
                        f.get("mimeType")
                            .and_then(Value::as_str)
                            .is_some_and(|m| m.starts_with("audio/mp4"))
                    })
                    .max_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(0))
                    .or_else(|| {
                        audio_fmts
                            .iter()
                            .max_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(0))
                    })
            } else {
                audio_fmts
                    .iter()
                    .max_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(0))
            }
        }
    }?;

    let url = chosen.get("url")?.as_str()?.to_string();
    let mime_raw = chosen
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("audio/mp4");
    let mime = mime_raw.split(';').next().unwrap_or("audio/mp4").trim().to_string();
    let bitrate_kbps = (chosen.get("bitrate").and_then(Value::as_u64).unwrap_or(128000) / 1000) as u32;
    let codec = friendly_codec(mime_raw, if mime.contains("webm") { "webm" } else { "m4a" });
    let content_length = chosen
        .get("contentLength")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());
    let title = data
        .pointer("/videoDetails/title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let duration = data
        .pointer("/videoDetails/lengthSeconds")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);

    let mut http_headers = HashMap::new();
    http_headers.insert("User-Agent".to_string(), ua.to_string());

    Some(StreamInfo {
        video_id: video_id.to_string(),
        quality: quality.to_string(),
        url,
        mime_type: mime,
        codec,
        bitrate_kbps,
        content_length,
        http_headers,
        title,
        duration,
    })
}

fn parse_extracted_json(info: &Value, video_id: &str, quality: &str) -> Result<StreamInfo, String> {
    let url = info
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        return Err("No playable audio URL".to_string());
    }
    let ext = info.get("ext").and_then(Value::as_str).unwrap_or("m4a");
    let acodec = info.get("acodec").and_then(Value::as_str).unwrap_or("");
    let abr = info
        .get("abr")
        .and_then(Value::as_f64)
        .or_else(|| info.get("tbr").and_then(Value::as_f64))
        .unwrap_or(128.0);
    let bitrate_kbps = abr.round().max(32.0) as u32;
    let mime_type = mime_for_ext(ext).to_string();
    let codec = friendly_codec(acodec, ext);
    let content_length = info
        .get("filesize")
        .and_then(Value::as_u64)
        .or_else(|| info.get("filesize_approx").and_then(Value::as_u64));
    let duration = info
        .get("duration")
        .and_then(Value::as_f64)
        .map(|d| d.max(0.0) as u64)
        .unwrap_or(0);
    let title = info
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let mut http_headers = HashMap::new();
    if let Some(obj) = info.get("http_headers").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(val) = v.as_str() {
                http_headers.insert(k.clone(), val.to_string());
            }
        }
    }

    Ok(StreamInfo {
        video_id: video_id.to_string(),
        quality: quality.to_string(),
        url,
        mime_type,
        codec,
        bitrate_kbps,
        content_length,
        http_headers,
        title,
        duration,
    })
}

async fn extract_stream_via_yt_dlp(video_id: &str, quality: &str) -> Result<StreamInfo, String> {
    let bin = find_yt_dlp_binary().ok_or_else(|| {
        "yt-dlp fallback binary not found. Install yt-dlp (brew install yt-dlp) or set YT_DLP_PATH."
            .to_string()
    })?;

    let mut cmd = Command::new(&bin);
    cmd.args([
        "-f",
        format_selector_for_quality(quality),
        "--no-playlist",
        "--no-check-certificates",
        "--dump-single-json",
        "--no-warnings",
        &format!("https://www.youtube.com/watch?v={video_id}"),
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x08000000);
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to launch yt-dlp ({}): {e}", bin.display()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp extraction failed: {}", stderr.trim()));
    }

    let mut info: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from yt-dlp: {e}"))?;

    if info.get("url").and_then(Value::as_str).unwrap_or("").is_empty() {
        if let Some(req_fmts) = info.get("requested_formats").and_then(Value::as_array) {
            for fmt in req_fmts {
                let acodec = fmt.get("acodec").and_then(Value::as_str).unwrap_or("none");
                if acodec != "none" && fmt.get("url").and_then(Value::as_str).is_some() {
                    info = fmt.clone();
                    break;
                }
            }
        }
    }

    parse_extracted_json(&info, video_id, quality)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_video_ids_durations_and_quality() {
        assert!(validate_video_id("4NRXx6U8ABQ").is_ok());
        assert!(validate_video_id("invalid").is_err());
        assert_eq!(parse_duration_text("3:20"), Some(200));
        assert_eq!(parse_duration_text("1:02:15"), Some(3735));
        assert_eq!(parse_duration_text("LIVE"), None);

        assert_eq!(normalize_quality(Some("low")), "low");
        assert_eq!(normalize_quality(Some("standard")), "medium");
        assert_eq!(normalize_quality(Some("high")), "high");
        assert_eq!(normalize_quality(None), "high");

        assert_eq!(friendly_codec("mp4a.40.2", "m4a"), "AAC");
        assert_eq!(friendly_codec("opus", "webm"), "Opus");
        assert_eq!(parse_content_range_total("bytes 0-524287/4250167"), Some(4250167));
        assert_eq!(parse_content_range_total("bytes 0-100/*"), None);

        let bridge = json!({
            "ok": true,
            "url": "https://example.googlevideo.com/audio",
            "mimeType": "audio/mp4",
            "codec": "AAC",
            "bitrateKbps": 128,
            "duration": 200,
            "title": "Blinding Lights"
        });
        let info = parse_bridge_json(&bridge, "4NRXx6U8ABQ", "high").unwrap();
        assert_eq!(info.codec, "AAC");
        assert_eq!(info.bitrate_kbps, 128);
        assert_eq!(info.mime_type, "audio/mp4");
    }
}

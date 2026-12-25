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
const PLAYER_COOLDOWN_TTL: Duration = Duration::from_secs(60);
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
        let code = resp.status().as_u16();
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(msg) = val.get("error").and_then(Value::as_str) {
                return Err(format!("Bridge HTTP {code}: {msg}"));
            }
        }
        return Err(format!("Local extractor bridge HTTP {code}"));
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
    last_used: Instant,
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
            last_used: Instant::now(),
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

const WARM_WORKER_IDLE_TTL: Duration = Duration::from_secs(90);

struct WarmYtDlpPool {
    py_bin: Option<PathBuf>,
    slots: [Arc<Mutex<Option<WarmWorkerProc>>>; 2],
}

impl WarmYtDlpPool {
    fn new() -> Self {
        let slots: [Arc<Mutex<Option<WarmWorkerProc>>>; 2] =
            [Arc::new(Mutex::new(None)), Arc::new(Mutex::new(None))];
        let py_bin = find_yt_dlp_python();
        // Reap idle Python/yt-dlp workers after 90s so they don't pin ~50-120 MB RAM forever.
        if py_bin.is_some() {
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                let slots_bg = [slots[0].clone(), slots[1].clone()];
                handle.spawn(async move {
                    let mut interval = tokio::time::interval(Duration::from_secs(45));
                    loop {
                        interval.tick().await;
                        for slot in &slots_bg {
                            if let Ok(mut guard) = slot.try_lock() {
                                if guard
                                    .as_ref()
                                    .is_some_and(|w| w.last_used.elapsed() >= WARM_WORKER_IDLE_TTL)
                                {
                                    *guard = None;
                                }
                            }
                        }
                    }
                });
            }
        }
        Self { py_bin, slots }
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
                worker.last_used = Instant::now();
                match worker.extract(video_id, quality).await {
                    Ok(info) => {
                        worker.last_used = Instant::now();
                        return Some(Ok(info));
                    }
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
    moov_cache: Mutex<LruCache<(String, String), Bytes>>,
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
            moov_cache: Mutex::new(LruCache::new(NonZeroUsize::new(64).unwrap())),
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
        let clean_query = format!("{primary_artist} {}", title.trim())
            .trim()
            .to_string();

        // Primary: YouTube Music Songs catalog WITHOUT "official audio" suffix
        // (appending "official audio" confuses YTM and forces fallback to 8–10 min WEB videos).
        let mut candidates = self
            .search_ytm_songs(client, &clean_query, 8)
            .await
            .unwrap_or_default();

        let best_ytm_score = candidates
            .iter()
            .map(|c| score_match(c, title, artist, duration))
            .fold(f64::NEG_INFINITY, f64::max);

        // Fallback: only query standard YouTube WEB search if YTM missed or scored poorly.
        if candidates.is_empty() || best_ytm_score < 25.0 {
            let web_query = format!("{primary_artist} {} audio", title.trim())
                .trim()
                .to_string();
            if let Ok(extra) = self.search_tracks(client, &web_query, 6).await {
                let mut seen: HashSet<String> = candidates
                    .iter()
                    .filter_map(|c| c.id.clone())
                    .collect();
                for tr in extra {
                    if let Some(ref id) = tr.id {
                        if seen.insert(id.clone()) {
                            candidates.push(tr);
                        }
                    }
                }
            }
        }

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
        self.moov_cache.lock().await.pop(&key);
    }

    pub async fn get_cached_head(&self, video_id: &str, quality: &str) -> Option<AudioHeadEntry> {
        let key = (video_id.to_string(), quality.to_string());
        self.head_cache.lock().await.get(&key).cloned()
    }

    pub async fn get_patched_moov(&self, video_id: &str, quality: &str) -> Option<Bytes> {
        let key = (video_id.to_string(), quality.to_string());
        self.moov_cache.lock().await.get(&key).cloned()
    }

    pub async fn put_patched_moov(&self, video_id: &str, quality: &str, moov_prefix: Bytes) {
        let key = (video_id.to_string(), quality.to_string());
        self.moov_cache.lock().await.put(key, moov_prefix);
    }

    pub async fn fetch_and_cache_patched_moov(
        &self,
        client: &Client,
        info: &StreamInfo,
    ) -> Option<Bytes> {
        if let Some(cached) = self.get_patched_moov(&info.video_id, &info.quality).await {
            return Some(cached);
        }

        let mut req = client.get(&info.url);
        for (k, v) in &info.http_headers {
            let kl = k.to_lowercase();
            if kl == "host" || kl == "range" || kl == "accept-encoding" {
                continue;
            }
            req = req.header(k.as_str(), v.as_str());
        }
        let resp = req
            .header("Accept-Encoding", "identity")
            .header("Range", "bytes=0-4095")
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;
        let status = resp.status().as_u16();
        if status != 206 && status != 200 {
            return None;
        }
        let mut buf = resp.bytes().await.ok()?.to_vec();
        let moov_end = patch_fragmented_mp4_header(&mut buf)?;
        let prefix = Bytes::copy_from_slice(&buf[..moov_end]);
        self.put_patched_moov(&info.video_id, &info.quality, prefix.clone())
            .await;
        Some(prefix)
    }

    async fn lock_for_video(&self, video_id: &str, quality: &str) -> Arc<Mutex<()>> {
        let mut guard = self.video_locks.lock().await;
        if guard.len() > 128 {
            // Only prune idle locks; never evict a lock currently held by an in-flight resolve.
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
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
            // On Android / Fire TV: try fast multi-client InnerTube player first (<0.5s,
            // zero Rhino JS overhead), then fall back to Kotlin NewPipeExtractor bridge.
            match try_innertube_player(client, video_id, q).await {
                Some(stream) => stream,
                None => extract_stream_via_bridge(client, &bridge_url, video_id, q).await?,
            }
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
        force_refresh: bool,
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

        if force_refresh {
            self.invalidate_stream_cache(&vid, q).await;
        }

        let info = self
            .resolve_audio_stream(client, &vid, q, force_refresh)
            .await?;

        if !force_refresh {
            if let Some(existing) = self.get_cached_head(&vid, q).await {
                return Ok(PrepareResponse {
                    video_id: vid,
                    quality: q.to_string(),
                    codec: existing.codec,
                    bitrate_kbps: existing.bitrate_kbps,
                    cached_head_bytes: existing.bytes.len(),
                    source: "youtube".to_string(),
                });
            }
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
                        let is_mp4 = mime_type.to_lowercase().contains("mp4")
                            || info.mime_type.to_lowercase().contains("mp4");
                        let slice = if is_mp4 {
                            let cap = raw.len().min(AUDIO_HEAD_BYTES);
                            let mut data = raw[..cap].to_vec();
                            if let Some(moov_end) = patch_fragmented_mp4_header(&mut data) {
                                self.put_patched_moov(
                                    &vid,
                                    q,
                                    Bytes::copy_from_slice(&data[..moov_end]),
                                )
                                .await;
                            }
                            Bytes::from(data)
                        } else if raw.len() > AUDIO_HEAD_BYTES {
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
            source: "youtube".to_string(),
        })
    }
}

/// Returns the byte offset immediately after the top-level `moov` box when an MP4
/// header begins with `ftyp` and reaches `moov` before media boxes (`mdat`/`moof`).
pub fn mp4_moov_end_offset(buf: &[u8]) -> Option<usize> {
    let mut pos = 0usize;
    let mut saw_ftyp = false;
    while pos + 8 <= buf.len() {
        let size32 = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]);
        let btype = &buf[pos + 4..pos + 8];
        let (size, hdr) = if size32 == 1 {
            if pos + 16 > buf.len() {
                return None;
            }
            let s64 = u64::from_be_bytes([
                buf[pos + 8],
                buf[pos + 9],
                buf[pos + 10],
                buf[pos + 11],
                buf[pos + 12],
                buf[pos + 13],
                buf[pos + 14],
                buf[pos + 15],
            ]);
            (usize::try_from(s64).ok()?, 16usize)
        } else if size32 == 0 {
            return None;
        } else {
            (size32 as usize, 8usize)
        };
        if size < hdr {
            return None;
        }
        if btype == b"ftyp" {
            saw_ftyp = true;
        } else if !saw_ftyp {
            return None;
        } else if btype == b"moov" {
            return pos.checked_add(size);
        } else if btype == b"mdat" || btype == b"moof" {
            return None;
        }
        pos = pos.checked_add(size)?;
    }
    None
}

fn mp4_box_range(buf: &[u8], pos: usize, end: usize) -> Option<(usize, usize, [u8; 4])> {
    if pos + 8 > end {
        return None;
    }
    let size32 = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]);
    let btype = [buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]];
    let (size, hdr) = if size32 == 1 {
        if pos + 16 > end {
            return None;
        }
        let s64 = u64::from_be_bytes([
            buf[pos + 8],
            buf[pos + 9],
            buf[pos + 10],
            buf[pos + 11],
            buf[pos + 12],
            buf[pos + 13],
            buf[pos + 14],
            buf[pos + 15],
        ]);
        (usize::try_from(s64).ok()?, 16usize)
    } else if size32 == 0 {
        (end - pos, 8usize)
    } else {
        (size32 as usize, 8usize)
    };
    let box_end = pos.checked_add(size)?;
    if size < hdr || box_end > end {
        return None;
    }
    Some((pos + hdr, box_end, btype))
}

fn zero_fragmented_moov_durations(buf: &mut [u8], start: usize, end: usize) {
    let mut pos = start;
    while let Some((payload_start, box_end, btype)) = mp4_box_range(buf, pos, end) {
        let payload = &mut buf[payload_start..box_end];
        match &btype {
            b"mvhd" | b"mdhd" => {
                if payload.len() >= 20 && payload[0] == 0 {
                    payload[16..20].fill(0);
                } else if payload.len() >= 32 && payload[0] == 1 {
                    payload[24..32].fill(0);
                }
            }
            b"tkhd" => {
                if payload.len() >= 24 && payload[0] == 0 {
                    payload[20..24].fill(0);
                } else if payload.len() >= 36 && payload[0] == 1 {
                    payload[28..36].fill(0);
                }
            }
            b"trak" | b"mdia" => {
                zero_fragmented_moov_durations(buf, payload_start, box_end);
            }
            _ => {}
        }
        pos = box_end;
    }
}

/// YouTube fragmented MP4 (`ftypdash`, `moov` containing `mvex`) writes the full track
/// duration into `mvhd`, `tkhd`, and `mdhd`, violating ISO/IEC 14496-12. Apple AVFoundation
/// sums `moov` + all `moof` fragments and reports 2x the real duration (playing silence for
/// the second half). Zeroing ONLY those 3 duration fields in-place preserves exact byte
/// length, `elst` priming trim, `sidx`, and `Content-Length`.
pub fn patch_fragmented_mp4_header(buf: &mut [u8]) -> Option<usize> {
    let moov_end = mp4_moov_end_offset(buf)?;
    if moov_end > buf.len() {
        return None;
    }

    let mut pos = 0usize;
    let mut moov_bounds = None;
    while let Some((payload_start, box_end, btype)) = mp4_box_range(buf, pos, moov_end) {
        if &btype == b"moov" {
            moov_bounds = Some((payload_start, box_end));
            break;
        }
        pos = box_end;
    }
    let (moov_start, moov_box_end) = moov_bounds?;

    let mut child_pos = moov_start;
    let mut has_mvex = false;
    while let Some((_, child_end, child_type)) = mp4_box_range(buf, child_pos, moov_box_end) {
        if &child_type == b"mvex" {
            has_mvex = true;
            break;
        }
        child_pos = child_end;
    }
    if !has_mvex {
        return None;
    }

    zero_fragmented_moov_durations(buf, moov_start, moov_box_end);
    Some(moov_end)
}

fn normalize_match_tokens(text: &str) -> Vec<String> {
    let mut out = String::with_capacity(text.len());
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            _ if depth == 0 => {
                if ch.is_alphanumeric() {
                    for lc in ch.to_lowercase() {
                        out.push(lc);
                    }
                } else {
                    out.push(' ');
                }
            }
            _ => {}
        }
    }
    out.split_whitespace().map(ToString::to_string).collect()
}

fn title_token_overlap(want: &str, got: &str) -> (bool, f64) {
    let want_tokens = normalize_match_tokens(want);
    let got_tokens = normalize_match_tokens(got);
    if want_tokens.is_empty() || got_tokens.is_empty() {
        return (false, 0.0);
    }
    let want_joined = want_tokens.join(" ");
    let got_joined = got_tokens.join(" ");
    if want_joined == got_joined {
        return (true, 1.0);
    }
    let want_set: HashSet<&str> = want_tokens.iter().map(String::as_str).collect();
    let got_set: HashSet<&str> = got_tokens.iter().map(String::as_str).collect();
    let overlap = want_set.intersection(&got_set).count();
    let ratio = overlap as f64 / want_set.len().max(1) as f64;
    (false, ratio)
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

    // Title relevance (prevents unrelated "Official Audio" hits from winning)
    let (exact_title, overlap) = title_token_overlap(want_title, &track.title);
    let (_, raw_overlap) = title_token_overlap(want_title, track.raw_title.as_deref().unwrap_or(&track.title));
    let best_overlap = overlap.max(raw_overlap);
    let want_norm = normalize_match_tokens(want_title).join(" ");
    let got_norm = normalize_match_tokens(&track.title).join(" ");
    if exact_title {
        score += 42.0;
    } else if (!want_norm.is_empty() && got_norm.contains(&want_norm)) || best_overlap >= 0.75 {
        score += 28.0;
    } else if best_overlap >= 0.40 {
        score += 8.0;
    } else {
        score -= 65.0;
    }

    // Source & channel quality bonuses (prefer official YTM studio audio over Vevo music videos)
    if track.source == "ytmusic" {
        score += 26.0;
    }
    if artist_lower.contains("topic") {
        score += 16.0;
    } else if artist_lower.contains("vevo") {
        score += 4.0;
    }
    if raw_lower.contains("official audio") {
        score += 10.0;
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
        "official video",
        "music video",
        "full video",
        "video song",
        "extended",
        "1 hour",
        "10 min",
        "loop",
        "mashup",
        "jukebox",
        "full album",
        "live",
        "concert",
        "unplugged",
        "reaction",
        "dialogue",
        "behind the scenes",
        "making of",
        "lyrical",
        "instrumental",
        "acoustic",
        "lofi",
    ] {
        if raw_lower.contains(bad) && !want_lower.contains(bad) {
            score -= 38.0;
        }
    }

    // Strict duration guard (blocks 8–10 min music videos/loops from beating 3–4 min studio tracks)
    if let Some(want_dur) = want_duration.filter(|&d| d > 0) {
        if track.duration > 0 {
            let d = want_dur as f64;
            let got = track.duration as f64;
            let diff = (got - d).abs();
            if diff <= 4.0 {
                score += 32.0;
            } else if diff <= 10.0 {
                score += 20.0;
            } else if diff <= 20.0 {
                score += 8.0;
            } else if diff > 35.0 {
                score -= 55.0;
            }
            if got > (d * 1.45).max(d + 75.0) {
                score -= 140.0;
            } else if got < d * 0.55 {
                score -= 90.0;
            }
        }
    } else if track.duration > 0 {
        if track.duration > 420
            && !want_lower.contains("extended")
            && !want_lower.contains("10 minute")
            && !want_lower.contains("full")
        {
            score -= 75.0;
        } else if track.duration < 60 {
            score -= 60.0;
        }
    }

    let primary_artist = want_artist
        .split(',')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if !primary_artist.is_empty() {
        if raw_lower.contains(&primary_artist) || artist_lower.contains(&primary_artist) {
            score += 16.0;
        } else {
            score -= 20.0;
        }
    }

    score
}

static VISITOR_DATA_CACHE: LazyLock<RwLock<Option<(Instant, String)>>> =
    LazyLock::new(|| RwLock::new(None));
const VISITOR_DATA_TTL: Duration = Duration::from_secs(1800);

async fn get_visitor_data(client: &Client, force_refresh: bool) -> Option<String> {
    if !force_refresh {
        let guard = VISITOR_DATA_CACHE.read().await;
        if let Some((ts, ref vd)) = *guard {
            if ts.elapsed() < VISITOR_DATA_TTL && !vd.is_empty() {
                return Some(vd.clone());
            }
        }
    }

    let resp = client
        .post("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false")
        .header("User-Agent", WEB_UA)
        .json(&json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": WEB_CLIENT_VERSION,
                    "hl": "en",
                    "gl": "US"
                }
            }
        }))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data = resp.json::<Value>().await.ok()?;
    let vd = data
        .pointer("/responseContext/visitorData")
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if vd.is_empty() {
        return None;
    }
    *VISITOR_DATA_CACHE.write().await = Some((Instant::now(), vd.clone()));
    Some(vd)
}

async fn url_allows_beyond_1mib(client: &Client, url: &str, ua: &str, content_length: Option<u64>) -> bool {
    let range_hdr = if content_length.is_some_and(|len| len <= 1_048_576) {
        "bytes=0-"
    } else {
        "bytes=1048576-1048576"
    };
    let Ok(resp) = client
        .get(url)
        .header("User-Agent", ua)
        .header("Accept-Encoding", "identity")
        .header("Range", range_hdr)
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return false;
    };
    let code = resp.status().as_u16();
    code == 206 || code == 200
}

fn pick_innertube_audio_format<'a>(audio_fmts: &[&'a Value], quality: &str) -> Option<&'a Value> {
    let prefer_mp4 = cfg!(target_os = "macos") || cfg!(target_os = "android");
    let is_mp4 = |f: &&Value| {
        f.get("mimeType")
            .and_then(Value::as_str)
            .is_some_and(|m| m.starts_with("audio/mp4"))
    };
    let br = |f: &&Value| f.get("bitrate").and_then(Value::as_u64).unwrap_or(0);

    match quality {
        "low" => {
            if prefer_mp4 {
                audio_fmts
                    .iter()
                    .filter(|f| is_mp4(f))
                    .min_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(u64::MAX))
                    .or_else(|| {
                        audio_fmts
                            .iter()
                            .min_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(u64::MAX))
                    })
                    .copied()
            } else {
                audio_fmts
                    .iter()
                    .min_by_key(|f| f.get("bitrate").and_then(Value::as_u64).unwrap_or(u64::MAX))
                    .copied()
            }
        }
        "medium" => audio_fmts
            .iter()
            .filter(|f| is_mp4(f))
            .max_by_key(|f| br(f))
            .or_else(|| audio_fmts.first())
            .copied(),
        _ => {
            if prefer_mp4 {
                audio_fmts
                    .iter()
                    .filter(|f| is_mp4(f))
                    .max_by_key(|f| br(f))
                    .or_else(|| audio_fmts.iter().max_by_key(|f| br(f)))
                    .copied()
            } else {
                audio_fmts.iter().max_by_key(|f| br(f)).copied()
            }
        }
    }
}

async fn try_innertube_client(
    client: &Client,
    video_id: &str,
    quality: &str,
    client_name_id: &str,
    client_ver: &str,
    ua: &str,
    ctx: Value,
    visitor_data: Option<&str>,
    verify_uncapped: bool,
) -> (Option<StreamInfo>, bool) {
    let mut req = client
        .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("User-Agent", ua)
        .header("X-YouTube-Client-Name", client_name_id)
        .header("X-YouTube-Client-Version", client_ver);
    if let Some(vd) = visitor_data {
        req = req.header("X-Goog-Visitor-Id", vd);
    }
    let Ok(resp) = req
        .json(&json!({
            "context": ctx,
            "videoId": video_id,
            "contentCheckOk": true,
            "racyCheckOk": true,
        }))
        .timeout(Duration::from_secs(5))
        .send()
        .await
    else {
        return (None, false);
    };

    if !resp.status().is_success() {
        return (None, false);
    }
    let Ok(data) = resp.json::<Value>().await else {
        return (None, false);
    };
    let status = data
        .pointer("/playabilityStatus/status")
        .and_then(Value::as_str)
        .unwrap_or("");
    if status == "LOGIN_REQUIRED" {
        return (None, true);
    }

    let Some(formats) = data
        .pointer("/streamingData/adaptiveFormats")
        .and_then(Value::as_array)
    else {
        return (None, false);
    };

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
        return (None, false);
    }

    let Some(chosen) = pick_innertube_audio_format(&audio_fmts, quality) else {
        return (None, false);
    };
    let Some(url) = chosen.get("url").and_then(Value::as_str) else {
        return (None, false);
    };
    let content_length = chosen
        .get("contentLength")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());

    // Guard against YouTube's 1 MiB / open-range HTTP 403 experiment bucket:
    // signal needs_refresh so VISIONOS rotates visitorData, and reject capped URLs
    // on fallback clients so we never shadow NewPipeBridge or yt-dlp.
    if verify_uncapped && !url_allows_beyond_1mib(client, url, ua, content_length).await {
        return (None, true);
    }

    let mime_raw = chosen
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("audio/mp4");
    let mime = mime_raw.split(';').next().unwrap_or("audio/mp4").trim().to_string();
    let bitrate_kbps =
        (chosen.get("bitrate").and_then(Value::as_u64).unwrap_or(128000) / 1000) as u32;
    let codec = friendly_codec(mime_raw, if mime.contains("webm") { "webm" } else { "m4a" });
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

    (
        Some(StreamInfo {
            video_id: video_id.to_string(),
            quality: quality.to_string(),
            url: url.to_string(),
            mime_type: mime,
            codec,
            bitrate_kbps,
            content_length,
            http_headers,
            title,
            duration,
        }),
        false,
    )
}

async fn try_innertube_player(client: &Client, video_id: &str, quality: &str) -> Option<StreamInfo> {
    let visionos_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
    let mut visitor_data = get_visitor_data(client, false).await;

    // 1. Primary: VISIONOS with visitorData returns uncapped full-track audio URLs
    // (no JS deciphering or PO token required). Some freshly issued visitorData tokens
    // land in YouTube's 403/1 MiB experiment bucket, so probe and rotate up to 3 times.
    for attempt in 0..3 {
        if let Some(ref vd) = visitor_data {
            let ctx = json!({
                "client": {
                    "clientName": "VISIONOS",
                    "clientVersion": "1.02",
                    "deviceMake": "Apple",
                    "deviceModel": "RealityDevice17,1",
                    "osName": "visionOS",
                    "osVersion": "26.0",
                    "hl": "en",
                    "gl": "US",
                    "visitorData": vd
                }
            });
            let (stream, needs_refresh) = try_innertube_client(
                client,
                video_id,
                quality,
                "101",
                "1.02",
                visionos_ua,
                ctx,
                Some(vd.as_str()),
                true,
            )
            .await;
            if stream.is_some() {
                return stream;
            }
            if needs_refresh {
                *VISITOR_DATA_CACHE.write().await = None;
                if attempt < 2 {
                    visitor_data = get_visitor_data(client, true).await;
                    continue;
                }
            }
        }
        break;
    }

    // 2. Fallbacks: ANDROID / IOS / ANDROID_VR (probed past 1 MiB so capped URLs
    // never shadow NewPipeBridge or yt-dlp fallbacks).
    let vd_ref = visitor_data.as_deref();
    let clients: [(&str, &str, &str, Value); 3] = [
        (
            "3",
            "20.10.38",
            "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
            json!({
                "client": {
                    "clientName": "ANDROID",
                    "clientVersion": "20.10.38",
                    "osName": "Android",
                    "osVersion": "14",
                    "androidSdkVersion": 34,
                    "hl": "en",
                    "gl": "US"
                }
            }),
        ),
        (
            "5",
            "20.10.4",
            "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            json!({
                "client": {
                    "clientName": "IOS",
                    "clientVersion": "20.10.4",
                    "deviceMake": "Apple",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone",
                    "osVersion": "18.3.2.22D82",
                    "hl": "en",
                    "gl": "US"
                }
            }),
        ),
        (
            "28",
            "1.65.10",
            "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            json!({
                "client": {
                    "clientName": "ANDROID_VR",
                    "clientVersion": "1.65.10",
                    "deviceMake": "Oculus",
                    "deviceModel": "Quest 3",
                    "osName": "Android",
                    "osVersion": "12L",
                    "androidSdkVersion": 32,
                    "hl": "en",
                    "gl": "US"
                }
            }),
        ),
    ];

    for (client_name_id, client_ver, ua, mut ctx) in clients {
        if let Some(vd) = vd_ref {
            if let Some(obj) = ctx.get_mut("client").and_then(Value::as_object_mut) {
                obj.insert("visitorData".to_string(), Value::String(vd.to_string()));
            }
        }
        let (stream, _) = try_innertube_client(
            client,
            video_id,
            quality,
            client_name_id,
            client_ver,
            ua,
            ctx,
            vd_ref,
            true,
        )
        .await;
        if stream.is_some() {
            return stream;
        }
    }

    None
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
        if cfg!(target_os = "windows") {
            "yt-dlp fallback binary not found. Install yt-dlp (winget install yt-dlp.yt-dlp) or set YT_DLP_PATH."
        } else {
            "yt-dlp fallback binary not found. Install yt-dlp (brew install yt-dlp) or set YT_DLP_PATH."
        }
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

    fn mk_track(title: &str, artist: &str, raw_title: &str, duration: u64, source: &str) -> Track {
        Track {
            id: Some("4NRXx6U8ABQ".to_string()),
            spotify_id: None,
            title: title.to_string(),
            artist: artist.to_string(),
            raw_title: Some(raw_title.to_string()),
            duration,
            thumbnail: String::new(),
            thumbnail_fallback: String::new(),
            art_hydrated: false,
            source: source.to_string(),
            reason: None,
            album: None,
        }
    }

    #[test]
    fn score_match_prefers_studio_ytm_over_long_music_video() {
        let studio = mk_track("Blinding Lights", "The Weeknd", "Blinding Lights", 202, "ytmusic");
        let long_mv = mk_track(
            "Blinding Lights",
            "TheWeekndVEVO",
            "The Weeknd - Blinding Lights (Official Music Video)",
            525,
            "youtube",
        );
        let s_studio = score_match(&studio, "Blinding Lights", "The Weeknd", Some(200));
        let s_mv = score_match(&long_mv, "Blinding Lights", "The Weeknd", Some(200));
        assert!(s_studio > s_mv + 100.0, "studio={s_studio}, mv={s_mv}");
    }

    #[test]
    fn score_match_rejects_unrelated_official_audio() {
        let right = mk_track("All Too Well", "Taylor Swift", "All Too Well", 329, "ytmusic");
        let wrong = mk_track(
            "Blank Space",
            "Taylor Swift",
            "Blank Space (Official Audio)",
            232,
            "youtube",
        );
        assert!(
            score_match(&right, "All Too Well", "Taylor Swift", Some(329))
                > score_match(&wrong, "All Too Well", "Taylor Swift", Some(329)) + 80.0
        );
    }

    #[test]
    fn score_match_penalizes_overlong_video_without_known_duration() {
        let studio = mk_track("Kesariya", "Arijit Singh", "Kesariya", 220, "ytmusic");
        let long_vid = mk_track("Kesariya", "SonyMusicIndiaVEVO", "Kesariya Official Video", 555, "youtube");
        assert!(
            score_match(&studio, "Kesariya", "Arijit Singh", None)
                > score_match(&long_vid, "Kesariya", "Arijit Singh", None) + 80.0
        );
    }

    fn make_box(btype: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(size as usize);
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(btype);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn patches_fragmented_mp4_v0_durations_preserving_size() {
        let ftyp = make_box(b"ftyp", b"dash\0\0\0\0");
        let mut mvhd = vec![0u8; 24];
        mvhd[12..16].copy_from_slice(&44100u32.to_be_bytes());
        mvhd[16..20].copy_from_slice(&8889384u32.to_be_bytes());
        let mut tkhd = vec![0u8; 28];
        tkhd[20..24].copy_from_slice(&8889384u32.to_be_bytes());
        let mut mdhd = vec![0u8; 24];
        mdhd[12..16].copy_from_slice(&44100u32.to_be_bytes());
        mdhd[16..20].copy_from_slice(&8889384u32.to_be_bytes());
        let elst_payload = vec![0u8, 0, 0, 0, 0, 0, 0, 1, 0, 0x87, 0xa4, 0x28, 0, 0, 0x06, 0x40, 0, 1, 0, 0];
        let edts = make_box(b"edts", &make_box(b"elst", &elst_payload));
        let mdia = make_box(b"mdia", &make_box(b"mdhd", &mdhd));
        let mut trak_payload = make_box(b"tkhd", &tkhd);
        trak_payload.extend_from_slice(&edts);
        trak_payload.extend_from_slice(&mdia);
        let trak = make_box(b"trak", &trak_payload);
        let mvex = make_box(b"mvex", &make_box(b"trex", &[0u8; 24]));
        let mut moov_payload = make_box(b"mvhd", &mvhd);
        moov_payload.extend_from_slice(&mvex);
        moov_payload.extend_from_slice(&trak);
        let moov = make_box(b"moov", &moov_payload);
        let sidx = make_box(b"sidx", b"SIDXDATA");

        let mut file = ftyp.clone();
        file.extend_from_slice(&moov);
        let expected_moov_end = file.len();
        file.extend_from_slice(&sidx);
        let orig_len = file.len();

        let patched = patch_fragmented_mp4_header(&mut file);
        assert_eq!(patched, Some(expected_moov_end));
        assert_eq!(file.len(), orig_len);
        assert!(file.ends_with(&sidx));

        // Verify elst is preserved untouched (only 1 copy of 8889384 remains — inside elst!)
        assert!(file.windows(elst_payload.len()).any(|w| w == elst_payload.as_slice()));
        assert_eq!(
            file[..expected_moov_end]
                .windows(4)
                .filter(|w| *w == 8889384u32.to_be_bytes())
                .count(),
            1
        );
        assert_eq!(
            file[..expected_moov_end]
                .windows(4)
                .filter(|w| *w == 44100u32.to_be_bytes())
                .count(),
            2
        );
    }

    #[test]
    fn patches_fragmented_mp4_v1_64bit_durations() {
        let ftyp = make_box(b"ftyp", b"dash\0\0\0\0");
        let mut mvhd = vec![0u8; 36];
        mvhd[0] = 1;
        mvhd[24..32].copy_from_slice(&9999999u64.to_be_bytes());
        let mut tkhd = vec![0u8; 40];
        tkhd[0] = 1;
        tkhd[28..36].copy_from_slice(&9999999u64.to_be_bytes());
        let mut mdhd = vec![0u8; 36];
        mdhd[0] = 1;
        mdhd[24..32].copy_from_slice(&9999999u64.to_be_bytes());
        let mut trak_payload = make_box(b"tkhd", &tkhd);
        trak_payload.extend_from_slice(&make_box(b"mdia", &make_box(b"mdhd", &mdhd)));
        let mut moov_payload = make_box(b"mvhd", &mvhd);
        moov_payload.extend_from_slice(&make_box(b"mvex", &[0u8; 16]));
        moov_payload.extend_from_slice(&make_box(b"trak", &trak_payload));
        let mut file = ftyp;
        file.extend_from_slice(&make_box(b"moov", &moov_payload));

        assert!(patch_fragmented_mp4_header(&mut file).is_some());
        assert!(!file.windows(8).any(|w| w == 9999999u64.to_be_bytes()));
    }

    #[test]
    fn leaves_non_fragmented_mp4_untouched() {
        let ftyp = make_box(b"ftyp", b"isom\0\0\0\0");
        let mut mvhd = vec![0u8; 24];
        mvhd[16..20].copy_from_slice(&8889384u32.to_be_bytes());
        let mut file = ftyp;
        file.extend_from_slice(&make_box(b"moov", &make_box(b"mvhd", &mvhd)));
        let orig = file.clone();

        assert_eq!(patch_fragmented_mp4_header(&mut file), None);
        assert_eq!(file, orig);
    }
}

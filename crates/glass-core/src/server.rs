use crate::artwork::{is_square_studio_art, ArtworkHydrateItem, ArtworkHydrateResult, ArtworkService};
use crate::connect::{ConnectEvent, ConnectService};
use crate::lyrics::LyricsService;
use crate::recommend::RecommendService;
use crate::spotify::{extract_spotify_playlist_id, SpotifyService};
use crate::types::{
    DeviceIdentityUpdate, DeviceInfo, ManualPeerRequest, PlaybackSnapshot, RecommendHomeRequest,
    RemoteCommand, SmartRadioRequest, TasteTrackSeed, TransferRequest,
};
use crate::updater::{check_for_update, install_macos_update, UpdateInstallRequest};
use crate::youtube::{
    mp4_moov_end_offset, normalize_quality, patch_fragmented_mp4_header, validate_video_id,
    YouTubeService,
};
use axum::body::Body;
use axum::extract::{ConnectInfo, FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, on, post, MethodFilter};
use axum::{Json, Router};
use bytes::Bytes;
use futures_util::stream::{self, Stream, StreamExt};
use reqwest::Client;
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::json;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;

#[derive(RustEmbed)]
#[folder = "../../frontend/"]
pub struct FrontendAssets;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowAction {
    ToggleFullscreen,
    StartDrag,
    IsFullscreen,
}

pub type WindowActionHandler =
    Arc<dyn Fn(WindowAction) -> Result<bool, String> + Send + Sync>;

pub struct AppState {
    pub http: Client,
    pub spotify: SpotifyService,
    pub lyrics: LyricsService,
    pub youtube: YouTubeService,
    pub artwork: ArtworkService,
    pub recommend: RecommendService,
    pub connect: Arc<ConnectService>,
    pub window_ctl: Option<WindowActionHandler>,
}

impl AppState {
    pub fn new() -> Arc<Self> {
        Self::with_window_ctl(None)
    }

    pub fn with_window_ctl(window_ctl: Option<WindowActionHandler>) -> Arc<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(24)
            .build()
            .expect("Failed to initialize reqwest HTTP client");

        Arc::new(Self {
            http,
            spotify: SpotifyService::new(),
            lyrics: LyricsService::new(),
            youtube: YouTubeService::new(),
            artwork: ArtworkService::new(),
            recommend: RecommendService::new(),
            connect: Arc::new(ConnectService::new()),
            window_ctl,
        })
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(api_health))
        .route("/api/home", get(api_home))
        .route("/api/explore", get(api_explore))
        .route("/api/deezer/album", get(api_deezer_album))
        .route("/api/artist", get(api_artist))
        .route("/api/recommend/home", post(api_recommend_home))
        .route("/api/recommend/radio", post(api_recommend_radio))
        .route("/api/spotify/playlist", get(api_spotify_playlist))
        .route("/api/spotify/track-art", get(api_spotify_track_art))
        .route("/api/artwork/hydrate", post(api_artwork_hydrate))
        .route("/api/search", get(api_search))
        .route("/api/search/all", get(api_search_all))
        .route("/api/resolve", get(api_resolve))
        .route("/api/prepare", get(api_prepare))
        .route("/api/radio", get(api_radio))
        .route(
            "/api/stream",
            on(MethodFilter::GET.or(MethodFilter::HEAD), api_stream),
        )
        .route("/api/lyrics", get(api_lyrics))
        // Glass Connect (LAN multi-device discovery, remote control & handoff)
        .route("/api/connect/info", get(api_connect_info))
        .route("/api/connect/identity", post(api_connect_identity))
        .route("/api/connect/peers", get(api_connect_peers))
        .route("/api/connect/peers/manual", post(api_connect_manual_peer))
        .route("/api/connect/announce", post(api_connect_announce))
        .route("/api/connect/scan", post(api_connect_scan))
        .route(
            "/api/connect/state",
            get(api_connect_get_state).post(api_connect_post_state),
        )
        .route("/api/connect/events", get(api_connect_events))
        .route("/api/connect/command", post(api_connect_command))
        .route("/api/connect/commands", get(api_connect_commands))
        .route("/api/platform/insets", get(api_platform_insets))
        .route("/api/window/action", post(api_window_action))
        .route("/api/update/check", get(api_update_check))
        .route("/api/update/install", post(api_update_install))
        .route(
            "/api/connect/remote/{peer_id}/state",
            get(api_connect_remote_state),
        )
        .route(
            "/api/connect/remote/{peer_id}/command",
            post(api_connect_remote_command),
        )
        .route("/api/connect/transfer", post(api_connect_transfer))
        .fallback(static_handler)
        .with_state(state)
}

pub async fn spawn_server(preferred_port: u16) -> Result<SocketAddr, std::io::Error> {
    spawn_server_with_window_ctl(preferred_port, None).await
}

pub async fn spawn_server_with_window_ctl(
    preferred_port: u16,
    window_ctl: Option<WindowActionHandler>,
) -> Result<SocketAddr, std::io::Error> {
    let listener = match TcpListener::bind(("0.0.0.0", preferred_port)).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(("0.0.0.0", 0)).await?,
    };
    let addr = listener.local_addr()?;
    let state = AppState::with_window_ctl(window_ctl);
    if std::env::var("GLASS_DISABLE_DISCOVERY").as_deref() != Ok("1") {
        state
            .connect
            .clone()
            .start_discovery(state.http.clone(), addr.port());
    }
    let router = build_router(state);

    tokio::spawn(async move {
        if let Err(err) = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        {
            eprintln!("glass-core server error: {err}");
        }
    });

    Ok(addr)
}

async fn api_health() -> impl IntoResponse {
    Json(json!({ "status": "ok", "engine": "rust" }))
}

#[derive(Deserialize)]
struct HomeParams {
    #[serde(default)]
    saved_playlists: String,
}

async fn api_home(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(params): Query<HomeParams>,
) -> impl IntoResponse {
    let saved_ids: Vec<String> = params
        .saved_playlists
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    let token = headers
        .get("x-spotify-token")
        .and_then(|v| v.to_str().ok());

    let feed = state
        .spotify
        .fetch_home_feed(&state.http, &saved_ids, token)
        .await;
    Json(feed)
}

#[derive(Deserialize)]
struct ExploreParams {
    #[serde(default)]
    refresh: Option<String>,
}

async fn api_explore(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ExploreParams>,
) -> impl IntoResponse {
    let force_refresh = params
        .refresh
        .as_deref()
        .is_some_and(|s| matches!(s, "1" | "true" | "yes"));
    let data = state.recommend.fetch_explore(&state.http, force_refresh).await;
    Json(data)
}

#[derive(Deserialize)]
struct ArtistParams {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
}

async fn api_artist(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ArtistParams>,
) -> Response {
    let id = params.id.trim();
    let name = params.name.trim();
    if id.is_empty() && name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "Artist id or name is required" })),
        )
            .into_response();
    }
    let target = if !id.is_empty() { id } else { name };
    let hint = if !name.is_empty() { Some(name) } else { None };
    match state.recommend.fetch_artist_detail(&state.http, target, hint).await {
        Ok(detail) => Json(detail).into_response(),
        Err(msg) => (StatusCode::NOT_FOUND, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct DeezerAlbumParams {
    id: String,
}

async fn api_deezer_album(
    State(state): State<Arc<AppState>>,
    Query(params): Query<DeezerAlbumParams>,
) -> Response {
    match state
        .recommend
        .fetch_deezer_album(&state.http, &params.id)
        .await
    {
        Ok(detail) => Json(detail).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_recommend_home(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<RecommendHomeRequest>,
) -> impl IntoResponse {
    let token = headers
        .get("x-spotify-token")
        .and_then(|v| v.to_str().ok());

    let res = state
        .recommend
        .generate_personalized_home(&state.http, &state.spotify, &state.youtube, &req, token)
        .await;
    Json(res)
}

async fn api_recommend_radio(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SmartRadioRequest>,
) -> Response {
    if req.current_track.id.as_deref().unwrap_or("").trim().is_empty()
        && req.current_track.title.trim().is_empty()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "A current track id or title is required" })),
        )
            .into_response();
    }

    match state
        .recommend
        .generate_smart_radio(&state.http, &state.youtube, &req)
        .await
    {
        Ok(tracks) => Json(json!({ "tracks": tracks })).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct PlaylistParams {
    url_or_id: String,
}

async fn api_spotify_playlist(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(params): Query<PlaylistParams>,
) -> Response {
    let Some(pid) = extract_spotify_playlist_id(&params.url_or_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "Invalid Spotify playlist URL or ID" })),
        )
            .into_response();
    };
    let token = headers
        .get("x-spotify-token")
        .and_then(|v| v.to_str().ok());

    match state
        .spotify
        .fetch_spotify_playlist(&state.http, &pid, token, 25)
        .await
    {
        Ok(pl) => Json(pl).into_response(),
        Err(msg) => (StatusCode::NOT_FOUND, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct TrackArtParams {
    ids: String,
}

async fn api_spotify_track_art(
    State(state): State<Arc<AppState>>,
    Query(params): Query<TrackArtParams>,
) -> impl IntoResponse {
    let ids: Vec<String> = params
        .ids
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    let art = state.spotify.fetch_track_art_batch(&state.http, &ids).await;
    Json(json!({ "art": art }))
}

#[derive(Deserialize)]
struct SearchParams {
    #[serde(default)]
    q: String,
    limit: Option<usize>,
}

async fn api_search(
    State(state): State<Arc<AppState>>,
    Query(params): Query<SearchParams>,
) -> Response {
    let q = params.q.trim();
    if q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "Search query cannot be empty" })),
        )
            .into_response();
    }
    let limit = params.limit.unwrap_or(20).clamp(1, 30);
    match state.youtube.search_tracks(&state.http, q, limit).await {
        Ok(mut results) => {
            // Upgrade any remaining 16:9 YouTube thumbnails to crisp 1:1 studio album art
            state
                .artwork
                .hydrate_tracks(&state.http, &state.spotify, &mut results, 12)
                .await;
            Json(json!({ "results": results })).into_response()
        }
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_search_all(
    State(state): State<Arc<AppState>>,
    Query(params): Query<SearchParams>,
) -> Response {
    let q = params.q.trim();
    if q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "Search query cannot be empty" })),
        )
            .into_response();
    }
    let limit = params.limit.unwrap_or(16).clamp(1, 24);
    let data = state
        .recommend
        .search_catalog(
            &state.http,
            &state.youtube,
            &state.artwork,
            &state.spotify,
            q,
            limit,
        )
        .await;
    Json(data).into_response()
}

#[derive(Deserialize)]
struct ArtworkHydrateRequest {
    items: Vec<ArtworkHydrateItem>,
}

async fn api_artwork_hydrate(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ArtworkHydrateRequest>,
) -> impl IntoResponse {
    let art = state
        .artwork
        .hydrate_batch(&state.http, &state.spotify, req.items)
        .await;
    Json(ArtworkHydrateResult { art })
}

#[derive(Deserialize)]
struct ResolveParams {
    title: String,
    #[serde(default)]
    artist: String,
    duration: Option<u64>,
}

async fn api_resolve(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ResolveParams>,
) -> Response {
    if params.title.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "Title is required" })),
        )
            .into_response();
    }
    match state
        .youtube
        .resolve_youtube_match(&state.http, &params.title, &params.artist, params.duration)
        .await
    {
        Ok(mut res) => {
            if !is_square_studio_art(&res.thumbnail) {
                if let Some(pair) = state
                    .artwork
                    .lookup_studio_art(&state.http, &state.spotify, &params.title, &params.artist, None)
                    .await
                {
                    if res.thumbnail_fallback.is_empty() {
                        res.thumbnail_fallback = res.thumbnail.clone();
                    }
                    res.thumbnail = pair.thumbnail;
                }
            }
            Json(res).into_response()
        }
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct PrepareParams {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    duration: Option<u64>,
    quality: Option<String>,
}

async fn api_prepare(
    State(state): State<Arc<AppState>>,
    Query(params): Query<PrepareParams>,
) -> Response {
    let quality = normalize_quality(params.quality.as_deref());
    match state
        .youtube
        .prepare_track(
            &state.http,
            if params.id.trim().is_empty() {
                None
            } else {
                Some(params.id.as_str())
            },
            &params.title,
            &params.artist,
            params.duration,
            quality,
        )
        .await
    {
        Ok(res) => Json(res).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct RadioParams {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    exclude: String,
    limit: Option<usize>,
}

async fn api_radio(
    State(state): State<Arc<AppState>>,
    Query(params): Query<RadioParams>,
) -> Response {
    if params.id.trim().is_empty() && params.title.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": "A video id or title is required" })),
        )
            .into_response();
    }
    let exclude_ids: Vec<String> = params
        .exclude
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    let limit = params.limit.unwrap_or(25).clamp(5, 40);

    let req = SmartRadioRequest {
        current_track: TasteTrackSeed {
            id: if params.id.trim().is_empty() {
                None
            } else {
                Some(params.id.trim().to_string())
            },
            title: params.title,
            artist: params.artist,
            duration: 0,
            weight: 1.0,
        },
        recent_tracks: Vec::new(),
        liked_artists: Vec::new(),
        disliked_keys: Vec::new(),
        disliked_artists: Vec::new(),
        exclude_ids,
        exclude_keys: Vec::new(),
        limit: Some(limit),
    };

    match state
        .recommend
        .generate_smart_radio(&state.http, &state.youtube, &req)
        .await
    {
        Ok(tracks) => Json(json!({ "tracks": tracks })).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

fn parse_byte_range(range_header: &str) -> Option<(u64, Option<u64>)> {
    let rest = range_header.trim().strip_prefix("bytes=")?;
    let first_spec = rest.split(',').next()?.trim();
    let (start_s, end_s) = first_spec.split_once('-')?;
    if start_s.is_empty() {
        return None;
    }
    let start: u64 = start_s.trim().parse().ok()?;
    let end = if end_s.trim().is_empty() {
        None
    } else {
        Some(end_s.trim().parse().ok()?)
    };
    if let Some(e) = end {
        if e < start {
            return None;
        }
    }
    Some((start, end))
}

#[derive(Deserialize)]
struct StreamParams {
    id: String,
    quality: Option<String>,
}

async fn api_stream(
    State(state): State<Arc<AppState>>,
    method: Method,
    req_headers: HeaderMap,
    Query(params): Query<StreamParams>,
) -> Response {
    let video_id = match validate_video_id(&params.id) {
        Ok(id) => id.to_string(),
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response()
        }
    };
    let quality = normalize_quality(params.quality.as_deref());
    let range_header = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let parsed_range = range_header.as_deref().and_then(parse_byte_range);
    let is_head = method == Method::HEAD;

    // Fast path: Instant serving from In-RAM AudioHeadCache (<5ms skips!)
    if let Some(head) = state.youtube.get_cached_head(&video_id, quality).await {
        let head_len = head.bytes.len() as u64;
        if let Some(total) = head.total_length {
            let (start, req_end_opt) = parsed_range.unwrap_or((0, None));
            let is_ranged = range_header.is_some();

            if start < head_len && start < total {
                let effective_end = req_end_opt
                    .map(|e| e.min(total - 1))
                    .unwrap_or(total - 1);
                let out_len = effective_end - start + 1;

                let mut out_headers = HeaderMap::new();
                out_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                out_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                if let Ok(v) = HeaderValue::from_str(&head.mime_type) {
                    out_headers.insert(header::CONTENT_TYPE, v);
                }
                if let Ok(v) = HeaderValue::from_str(&out_len.to_string()) {
                    out_headers.insert(header::CONTENT_LENGTH, v);
                }
                if is_ranged {
                    if let Ok(v) =
                        HeaderValue::from_str(&format!("bytes {start}-{effective_end}/{total}"))
                    {
                        out_headers.insert(header::CONTENT_RANGE, v);
                    }
                }
                if let Ok(v) = HeaderValue::from_str(&head.codec) {
                    out_headers.insert(HeaderName::from_static("x-audio-codec"), v);
                }
                if let Ok(v) = HeaderValue::from_str(&head.bitrate_kbps.to_string()) {
                    out_headers.insert(HeaderName::from_static("x-audio-bitrate"), v);
                }

                let status = if is_ranged {
                    StatusCode::PARTIAL_CONTENT
                } else {
                    StatusCode::OK
                };

                if is_head {
                    out_headers.insert(
                        HeaderName::from_static("x-cache"),
                        HeaderValue::from_static("HIT-RAM"),
                    );
                    return (status, out_headers, Body::empty()).into_response();
                }

                // Case A: Entire requested range fits inside cached RAM head (e.g. bytes=0-1, 0-1023, small track)
                if effective_end < head_len {
                    out_headers.insert(
                        HeaderName::from_static("x-cache"),
                        HeaderValue::from_static("HIT-RAM"),
                    );
                    let slice = head
                        .bytes
                        .slice((start as usize)..=((effective_end) as usize));
                    return (status, out_headers, Body::from(slice)).into_response();
                }

                // Case B: Starts inside RAM head and continues beyond head_len —
                // emit RAM bytes immediately (<2ms) and seamlessly chain upstream bytes!
                out_headers.insert(
                    HeaderName::from_static("x-cache"),
                    HeaderValue::from_static("HIT-HEAD-CHAINED"),
                );
                let head_slice: Bytes = head.bytes.slice((start as usize)..);
                let state_cl = state.clone();
                let vid_cl = video_id.clone();
                let q_str = quality.to_string();
                let cont_range = format!("bytes={head_len}-{effective_end}");

                let head_stream =
                    stream::once(std::future::ready(Ok::<Bytes, std::io::Error>(head_slice)));

                let tail_stream = stream::once(async move {
                    let info = match state_cl
                        .youtube
                        .resolve_audio_stream(&state_cl.http, &vid_cl, &q_str, false)
                        .await
                    {
                        Ok(i) => i,
                        Err(e) => {
                            return stream::once(std::future::ready(Err(std::io::Error::other(e))))
                                .boxed();
                        }
                    };
                    let mut req = state_cl.http.get(&info.url);
                    for (k, v) in &info.http_headers {
                        let kl = k.to_lowercase();
                        if kl == "host" || kl == "range" || kl == "accept-encoding" {
                            continue;
                        }
                        if let (Ok(name), Ok(val)) = (
                            HeaderName::from_bytes(k.as_bytes()),
                            HeaderValue::from_str(v),
                        ) {
                            req = req.header(name, val);
                        }
                    }
                    req = req
                        .header(header::ACCEPT_ENCODING, "identity")
                        .header(header::RANGE, cont_range);

                    match req.send().await {
                        Ok(resp) if resp.status().is_success() => resp
                            .bytes_stream()
                            .map(|res| res.map_err(std::io::Error::other))
                            .boxed(),
                        Ok(resp) => stream::once(std::future::ready(Err(std::io::Error::other(
                            format!("Upstream continuation HTTP {}", resp.status().as_u16()),
                        ))))
                        .boxed(),
                        Err(e) => stream::once(std::future::ready(Err(std::io::Error::other(e))))
                            .boxed(),
                    }
                })
                .flatten();

                let combined = head_stream.chain(tail_stream);
                return (status, out_headers, Body::from_stream(combined)).into_response();
            }
        }
    }

    // Standard upstream proxy path (seek beyond 512 KB or cold cache miss)
    let mut chosen_info = None;
    let mut chosen_resp = None;

    for attempt in 0..2 {
        let force_refresh = attempt > 0;
        let stream_info = match state
            .youtube
            .resolve_audio_stream(&state.http, &video_id, quality, force_refresh)
            .await
        {
            Ok(info) => info,
            Err(msg) => {
                return (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response();
            }
        };

        let mut req_builder = state.http.get(&stream_info.url);
        for (k, v) in &stream_info.http_headers {
            let kl = k.to_lowercase();
            if kl == "host" || kl == "range" || kl == "accept-encoding" {
                continue;
            }
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                req_builder = req_builder.header(name, val);
            }
        }
        req_builder = req_builder.header(header::ACCEPT_ENCODING, "identity");
        if let Some(ref rng) = range_header {
            req_builder = req_builder.header(header::RANGE, rng);
        }

        let upstream = match req_builder.send().await {
            Ok(r) => r,
            Err(e) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "detail": format!("Upstream stream error: {e}") })),
                )
                    .into_response();
            }
        };

        let status_u16 = upstream.status().as_u16();
        if (status_u16 == 403 || status_u16 == 410) && attempt == 0 {
            state
                .youtube
                .invalidate_stream_cache(&video_id, quality)
                .await;
            continue;
        }

        chosen_info = Some(stream_info);
        chosen_resp = Some(upstream);
        break;
    }

    let (Some(stream_info), Some(upstream)) = (chosen_info, chosen_resp) else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "detail": "Unable to open upstream audio stream" })),
        )
            .into_response();
    };

    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if status.is_client_error() || status.is_server_error() {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "detail": format!("Upstream audio returned HTTP {}", status.as_u16()) })),
        )
            .into_response();
    }

    let mut out_headers = HeaderMap::new();
    out_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    out_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    out_headers.insert(
        HeaderName::from_static("x-cache"),
        HeaderValue::from_static("MISS"),
    );
    if let Ok(v) = HeaderValue::from_str(&stream_info.codec) {
        out_headers.insert(HeaderName::from_static("x-audio-codec"), v);
    }
    if let Ok(v) = HeaderValue::from_str(&stream_info.bitrate_kbps.to_string()) {
        out_headers.insert(HeaderName::from_static("x-audio-bitrate"), v);
    }

    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or(&stream_info.mime_type);
    if let Ok(val) = HeaderValue::from_str(content_type) {
        out_headers.insert(header::CONTENT_TYPE, val);
    }

    if let Some(cl) = upstream.headers().get(header::CONTENT_LENGTH) {
        out_headers.insert(header::CONTENT_LENGTH, cl.clone());
    } else if status == StatusCode::OK {
        if let Some(len) = stream_info.content_length {
            if let Ok(val) = HeaderValue::from_str(&len.to_string()) {
                out_headers.insert(header::CONTENT_LENGTH, val);
            }
        }
    }

    if let Some(cr) = upstream.headers().get(header::CONTENT_RANGE) {
        out_headers.insert(header::CONTENT_RANGE, cr.clone());
    }

    if is_head {
        return (status, out_headers, Body::empty()).into_response();
    }

    let is_mp4 = content_type.to_lowercase().contains("mp4")
        || stream_info.mime_type.to_lowercase().contains("mp4");
    let req_start = parsed_range.map(|(s, _)| s).unwrap_or(0);

    // Fix YouTube fragmented MP4 (ftypdash/mvex) 2x duration bug on macOS AVFoundation:
    // patch mvhd/tkhd/mdhd durations to 0 in-place with zero change to Content-Length.
    if is_mp4 && req_start == 0 {
        if let Some(patched_moov) = state.youtube.get_patched_moov(&video_id, quality).await {
            let s = overlay_prefix_stream(upstream.bytes_stream(), 0, patched_moov);
            return (status, out_headers, Body::from_stream(s)).into_response();
        }

        let mut upstream_stream = upstream.bytes_stream();
        let mut head_buf: Vec<u8> = Vec::new();
        let mut stream_err: Option<reqwest::Error> = None;

        while head_buf.len() < 16384 {
            match upstream_stream.next().await {
                Some(Ok(chunk)) => {
                    head_buf.extend_from_slice(&chunk);
                    if let Some(moov_end) = mp4_moov_end_offset(&head_buf) {
                        if head_buf.len() >= moov_end {
                            break;
                        }
                    } else if head_buf.len() >= 16 {
                        // Not a fragmented MP4 with leading moov; stop buffering early
                        let first = head_buf.as_slice();
                        if &first[4..8] != b"ftyp" {
                            break;
                        }
                    }
                }
                Some(Err(e)) => {
                    stream_err = Some(e);
                    break;
                }
                None => break,
            }
        }

        if let Some(moov_end) = patch_fragmented_mp4_header(&mut head_buf) {
            state
                .youtube
                .put_patched_moov(
                    &video_id,
                    quality,
                    Bytes::copy_from_slice(&head_buf[..moov_end]),
                )
                .await;
        }

        let head_item = if !head_buf.is_empty() {
            Some(Ok::<Bytes, std::io::Error>(Bytes::from(head_buf)))
        } else {
            None
        };
        let err_item = stream_err.map(|e| Err::<Bytes, std::io::Error>(std::io::Error::other(e)));
        let head_stream = stream::iter(head_item.into_iter().chain(err_item));
        let tail_stream = upstream_stream.map(|res| res.map_err(std::io::Error::other));
        return (status, out_headers, Body::from_stream(head_stream.chain(tail_stream)))
            .into_response();
    } else if is_mp4 && req_start > 0 && req_start < 16384 {
        if let Some(patched_moov) = state
            .youtube
            .fetch_and_cache_patched_moov(&state.http, &stream_info)
            .await
        {
            if (req_start as usize) < patched_moov.len() {
                let s = overlay_prefix_stream(
                    upstream.bytes_stream(),
                    req_start as usize,
                    patched_moov,
                );
                return (status, out_headers, Body::from_stream(s)).into_response();
            }
        }
    }

    let body = Body::from_stream(upstream.bytes_stream());
    (status, out_headers, body).into_response()
}

fn overlay_prefix_stream<S, E>(
    inner: S,
    start_offset: usize,
    prefix: Bytes,
) -> impl Stream<Item = Result<Bytes, std::io::Error>>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    stream::unfold(
        (inner, start_offset, prefix),
        |(mut inner, mut offset, prefix)| async move {
            let next = inner.next().await?;
            match next {
                Ok(chunk) => {
                    let out = if offset < prefix.len() && !chunk.is_empty() {
                        let mut patched = chunk.to_vec();
                        let overlap = (prefix.len() - offset).min(patched.len());
                        patched[..overlap].copy_from_slice(&prefix[offset..offset + overlap]);
                        Bytes::from(patched)
                    } else {
                        chunk
                    };
                    offset = offset.saturating_add(out.len());
                    Some((Ok(out), (inner, offset, prefix)))
                }
                Err(e) => Some((
                    Err(std::io::Error::other(e)),
                    (inner, offset, prefix),
                )),
            }
        },
    )
}

#[derive(Deserialize)]
struct LyricsParams {
    title: String,
    #[serde(default)]
    artist: String,
    duration: Option<u64>,
    mode: Option<String>,
}

async fn api_lyrics(
    State(state): State<Arc<AppState>>,
    Query(params): Query<LyricsParams>,
) -> impl IntoResponse {
    let prefer_karaoke = !matches!(
        params.mode.as_deref().map(str::to_lowercase).as_deref(),
        Some("synced") | Some("line") | Some("lrclib")
    );
    let res = state
        .lyrics
        .fetch_lyrics(
            &state.http,
            &params.title,
            &params.artist,
            params.duration,
            prefer_karaoke,
        )
        .await;
    Json(res)
}

async fn api_connect_info(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    Json(state.connect.get_self_info().await)
}

async fn api_connect_identity(
    State(state): State<Arc<AppState>>,
    Json(update): Json<DeviceIdentityUpdate>,
) -> impl IntoResponse {
    Json(state.connect.update_identity(update).await)
}

async fn api_connect_peers(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let (self_info, peers) = state.connect.list_peers().await;
    Json(json!({ "self": self_info, "peers": peers }))
}

async fn api_connect_manual_peer(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ManualPeerRequest>,
) -> Response {
    let port = req.port.unwrap_or(17420);
    match state
        .connect
        .add_manual_peer(&state.http, &req.host, port)
        .await
    {
        Ok(peer) => Json(peer).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

struct OptionalConnectInfo(Option<SocketAddr>);

impl<S: Send + Sync> FromRequestParts<S> for OptionalConnectInfo {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let addr = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0);
        Ok(OptionalConnectInfo(addr))
    }
}

async fn api_connect_announce(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(info): Json<DeviceInfo>,
) -> Response {
    match state
        .connect
        .register_announced_peer(info, peer_addr.map(|a| a.ip()))
        .await
    {
        Ok(peer) => Json(peer).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_scan(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let found = state
        .connect
        .clone()
        .scan_lan_subnet(state.http.clone())
        .await;
    let (self_info, peers) = state.connect.list_peers().await;
    Json(json!({ "self": self_info, "peers": peers, "found": found }))
}

async fn api_connect_get_state(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    Json(state.connect.get_interpolated_state().await)
}

async fn api_connect_post_state(
    State(state): State<Arc<AppState>>,
    Json(snap): Json<PlaybackSnapshot>,
) -> impl IntoResponse {
    state.connect.update_local_state(&state.http, snap).await;
    Json(json!({ "ok": true }))
}

async fn api_connect_command(
    State(state): State<Arc<AppState>>,
    Json(cmd): Json<RemoteCommand>,
) -> impl IntoResponse {
    let seq = state.connect.emit_local_command(cmd).await;
    Json(json!({ "ok": true, "seq": seq }))
}

#[derive(Deserialize)]
struct CommandsSinceParams {
    #[serde(default)]
    since: u64,
}

async fn api_connect_commands(
    State(state): State<Arc<AppState>>,
    Query(params): Query<CommandsSinceParams>,
) -> impl IntoResponse {
    let (latest_seq, commands) = state.connect.commands_since(params.since).await;
    Json(json!({ "latestSeq": latest_seq, "commands": commands }))
}

async fn api_platform_insets(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    #[cfg(target_os = "android")]
    {
        if let Ok(resp) = state
            .connect
            .lan_client()
            .get("http://127.0.0.1:17429/insets")
            .timeout(Duration::from_secs(1))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    let top = val.get("top").and_then(|v| v.as_u64()).unwrap_or(0);
                    let bottom = val.get("bottom").and_then(|v| v.as_u64()).unwrap_or(0);
                    return Json(json!({ "top": top, "bottom": bottom }));
                }
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = state;
    Json(json!({ "top": 0, "bottom": 0 }))
}

async fn api_connect_events(
    State(state): State<Arc<AppState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.connect.subscribe();
    let initial_seq = state.connect.latest_command_seq();
    let ready_event = stream::once(async move {
        Ok::<Event, Infallible>(
            Event::default()
                .event("ready")
                .data(json!({ "latestSeq": initial_seq }).to_string()),
        )
    });
    let ev_stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ConnectEvent::Command(seq_cmd)) => {
                    if let Ok(data) = serde_json::to_string(&seq_cmd) {
                        return Some((Ok(Event::default().event("command").data(data)), rx));
                    }
                }
                Ok(ConnectEvent::State(snap)) => {
                    if let Ok(data) = serde_json::to_string(&snap) {
                        return Some((Ok(Event::default().event("state").data(data)), rx));
                    }
                }
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return None,
            }
        }
    });

    Sse::new(ready_event.chain(ev_stream))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

async fn api_connect_remote_state(
    State(state): State<Arc<AppState>>,
    Path(peer_id): Path<String>,
) -> Response {
    match state.connect.fetch_remote_state(&state.http, &peer_id).await {
        Ok(snap) => Json(snap).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_remote_command(
    State(state): State<Arc<AppState>>,
    Path(peer_id): Path<String>,
    Json(cmd): Json<RemoteCommand>,
) -> Response {
    match state
        .connect
        .send_remote_command(&state.http, &peer_id, &cmd)
        .await
    {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_transfer(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TransferRequest>,
) -> Response {
    match state
        .connect
        .transfer_to_peer(&state.http, &req.target_peer_id)
        .await
    {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct WindowActionRequest {
    action: WindowAction,
}

async fn api_window_action(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<WindowActionRequest>,
) -> Response {
    if !peer_addr.ip().is_loopback() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "detail": "Window control is loopback-only" })),
        )
            .into_response();
    }

    let Some(handler) = state.window_ctl.as_ref() else {
        return Json(json!({ "ok": false, "supported": false })).into_response();
    };

    match handler(req.action) {
        Ok(val) => Json(json!({ "ok": true, "supported": true, "fullscreen": val })).into_response(),
        Err(msg) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "detail": msg })),
        )
            .into_response(),
    }
}

async fn api_update_check(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let info = check_for_update(&state.http).await;
    Json(info)
}

async fn api_update_install(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpdateInstallRequest>,
) -> Response {
    if !peer_addr.ip().is_loopback() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "detail": "Update install is loopback-only" })),
        )
            .into_response();
    }
    match install_macos_update(&state.http, &req).await {
        Ok(msg) => Json(json!({ "ok": true, "restarting": true, "message": msg })).into_response(),
        Err(msg) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "detail": msg })),
        )
            .into_response(),
    }
}

async fn static_handler(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(file) = FrontendAssets::get(path) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, mime.as_ref())],
            file.data,
        )
            .into_response();
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embeds_frontend_assets_and_parses_ranges() {
        assert!(FrontendAssets::get("index.html").is_some());
        assert!(FrontendAssets::get("styles.css").is_some());
        assert!(FrontendAssets::get("js/app.js").is_some());
        assert_eq!(parse_byte_range("bytes=0-1"), Some((0, Some(1))));
        assert_eq!(parse_byte_range("bytes=524288-"), Some((524288, None)));
        assert_eq!(parse_byte_range("bytes=100-50"), None);
    }

    #[tokio::test]
    async fn connect_command_handler_buffers_and_returns_sequenced_commands() {
        let state = AppState::new();
        let cmd: RemoteCommand = serde_json::from_value(json!({
            "action": "playTrack",
            "track": {
                "id": "4NRXx6U8ABQ",
                "title": "Blinding Lights",
                "artist": "The Weeknd",
                "duration": 200.4
            }
        }))
        .unwrap();

        let post_resp = api_connect_command(State(state.clone()), Json(cmd))
            .await
            .into_response();
        assert_eq!(post_resp.status(), StatusCode::OK);

        let poll_resp = api_connect_commands(
            State(state.clone()),
            Query(CommandsSinceParams { since: 0 }),
        )
        .await
        .into_response();
        assert_eq!(poll_resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(poll_resp.into_body(), 65536)
            .await
            .unwrap();
        let polled: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(polled["latestSeq"].as_u64(), Some(1));
        assert_eq!(
            polled["commands"][0]["command"]["action"].as_str(),
            Some("playTrack")
        );
        assert_eq!(
            polled["commands"][0]["command"]["track"]["duration"].as_u64(),
            Some(200)
        );

        // Subsequent poll since=1 returns empty delta
        let delta_resp = api_connect_commands(
            State(state),
            Query(CommandsSinceParams { since: 1 }),
        )
        .await
        .into_response();
        let delta_body = axum::body::to_bytes(delta_resp.into_body(), 65536)
            .await
            .unwrap();
        let delta: serde_json::Value = serde_json::from_slice(&delta_body).unwrap();
        assert_eq!(delta["latestSeq"].as_u64(), Some(1));
        assert_eq!(delta["commands"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn window_action_allows_loopback_and_rejects_remote_ip() {
        let handler: WindowActionHandler = Arc::new(|action| match action {
            WindowAction::ToggleFullscreen => Ok(true),
            WindowAction::StartDrag => Ok(false),
            WindowAction::IsFullscreen => Ok(true),
        });
        let state = AppState::with_window_ctl(Some(handler));

        let loopback: SocketAddr = "127.0.0.1:54321".parse().unwrap();
        let ok_resp = api_window_action(
            ConnectInfo(loopback),
            State(state.clone()),
            Json(WindowActionRequest {
                action: WindowAction::ToggleFullscreen,
            }),
        )
        .await;
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_body = axum::body::to_bytes(ok_resp.into_body(), 4096)
            .await
            .unwrap();
        let ok_json: serde_json::Value = serde_json::from_slice(&ok_body).unwrap();
        assert_eq!(ok_json["ok"].as_bool(), Some(true));
        assert_eq!(ok_json["fullscreen"].as_bool(), Some(true));

        let remote: SocketAddr = "192.168.1.42:54321".parse().unwrap();
        let denied = api_window_action(
            ConnectInfo(remote),
            State(state),
            Json(WindowActionRequest {
                action: WindowAction::ToggleFullscreen,
            }),
        )
        .await;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn overlay_prefix_stream_patches_across_splits_and_offsets() {
        let chunks = vec![
            Ok::<Bytes, std::io::Error>(Bytes::from_static(b"xxxx")),
            Ok(Bytes::from_static(b"yyyy")),
            Ok(Bytes::from_static(b"zzzz")),
        ];
        let s = overlay_prefix_stream(stream::iter(chunks), 2, Bytes::from_static(b"01234567"));
        let collected: Vec<Bytes> = s.map(|r| r.unwrap()).collect().await;
        let combined: Vec<u8> = collected.into_iter().flat_map(|b| b.to_vec()).collect();
        // start_offset=2 means bytes [2..8] of prefix ("234567") overwrite first 6 bytes
        assert_eq!(combined, b"234567yyzzzz");
    }
}

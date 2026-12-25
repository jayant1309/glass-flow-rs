use crate::artwork::{is_square_studio_art, ArtworkHydrateItem, ArtworkHydrateResult, ArtworkService};
use crate::cloud_sync::{
    CloudAuthRequest, CloudConfigRequest, CloudSyncRequest, CloudSyncService,
};
use crate::connect::{is_private_lan_ip, ConnectEvent, ConnectService};
use crate::jiosaavn::{parse_saavn_id, JioSaavnService};
use crate::lyrics::LyricsService;
use crate::recommend::RecommendService;
use crate::spotify::{extract_spotify_playlist_id, SpotifyService};
use crate::types::{
    DeviceIdentityUpdate, DeviceInfo, ManualPeerRequest, PairingConfigUpdate, PeerPinRequest,
    PlaybackSnapshot, RecommendHomeRequest, RemoteCommand, SmartRadioRequest, TasteTrackSeed,
    TransferRequest,
};
use crate::updater::{check_for_update, install_desktop_update, UpdateInstallRequest};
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
    pub artwork_http: Client,
    pub spotify: SpotifyService,
    pub lyrics: LyricsService,
    pub jiosaavn: JioSaavnService,
    pub youtube: YouTubeService,
    pub artwork: ArtworkService,
    pub recommend: RecommendService,
    pub connect: Arc<ConnectService>,
    pub cloud: Arc<CloudSyncService>,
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

        let artwork_http = Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(12))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("Failed to initialize artwork proxy HTTP client");

        Arc::new(Self {
            http,
            artwork_http,
            spotify: SpotifyService::new(),
            lyrics: LyricsService::new(),
            jiosaavn: JioSaavnService::new(),
            youtube: YouTubeService::new(),
            artwork: ArtworkService::new(),
            recommend: RecommendService::new(),
            connect: Arc::new(ConnectService::new()),
            cloud: Arc::new(CloudSyncService::new()),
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
        .route("/api/artwork/proxy", get(api_artwork_proxy))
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
        .route("/api/lyrics/translate", post(api_lyrics_translate))
        // Glass Connect (LAN multi-device discovery, remote control & handoff)
        .route("/api/connect/info", get(api_connect_info))
        .route("/api/connect/identity", post(api_connect_identity))
        .route("/api/connect/peers", get(api_connect_peers))
        .route("/api/connect/peers/manual", post(api_connect_manual_peer))
        .route("/api/connect/peers/pin", post(api_connect_peer_pin))
        .route(
            "/api/connect/pairing",
            get(api_connect_get_pairing).post(api_connect_post_pairing),
        )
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
        .route("/api/platform/haptic", post(api_platform_haptic))
        .route("/api/window/action", post(api_window_action))
        .route("/api/update/check", get(api_update_check))
        .route("/api/update/install", post(api_update_install))
        // Glass Account & Cloud Sync (Supabase, loopback-only)
        .route("/api/cloud/status", get(api_cloud_status))
        .route("/api/cloud/config", post(api_cloud_config))
        .route("/api/cloud/auth/signup", post(api_cloud_signup))
        .route("/api/cloud/auth/login", post(api_cloud_login))
        .route("/api/cloud/auth/logout", post(api_cloud_logout))
        .route("/api/cloud/sync", post(api_cloud_sync))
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
        state
            .connect
            .clone()
            .start_cloud_relay(state.cloud.clone(), state.http.clone());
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
    #[serde(default)]
    region: Option<String>,
}

async fn api_explore(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ExploreParams>,
) -> impl IntoResponse {
    let force_refresh = params
        .refresh
        .as_deref()
        .is_some_and(|s| matches!(s, "1" | "true" | "yes"));
    let data = state
        .recommend
        .fetch_explore(&state.http, force_refresh, params.region.as_deref())
        .await;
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
    let mut results = state
        .jiosaavn
        .search_songs(&state.http, q, limit)
        .await
        .unwrap_or_default();
    if results.len() < 8 {
        match state.youtube.search_tracks(&state.http, q, limit).await {
            Ok(mut yt_results) => {
                // Upgrade any remaining 16:9 YouTube thumbnails to crisp 1:1 studio album art
                state
                    .artwork
                    .hydrate_tracks(&state.http, &state.spotify, &mut yt_results, 12)
                    .await;
                let mut seen: std::collections::HashSet<String> = results
                    .iter()
                    .map(|t| format!("{}|{}", t.title.to_lowercase(), t.artist.to_lowercase()))
                    .collect();
                for tr in yt_results {
                    let key = format!("{}|{}", tr.title.to_lowercase(), tr.artist.to_lowercase());
                    if seen.insert(key) {
                        results.push(tr);
                        if results.len() >= limit {
                            break;
                        }
                    }
                }
            }
            Err(msg) if results.is_empty() => {
                return (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response();
            }
            Err(_) => {}
        }
    }
    Json(json!({ "results": results })).into_response()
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
            &state.jiosaavn,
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

const MAX_ARTWORK_PROXY_BYTES: usize = 5 * 1024 * 1024;
const ARTWORK_ALLOWED_HOSTS: &[&str] = &[
    "mzstatic.com",
    "dzcdn.net",
    "spotifycdn.com",
    "scdn.co",
    "saavncdn.com",
    "ytimg.com",
    "googleusercontent.com",
    "ggpht.com",
];

fn validate_artwork_proxy_url(raw: &str) -> Result<reqwest::Url, &'static str> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| "Invalid artwork URL")?;
    if parsed.scheme() != "https" {
        return Err("Only HTTPS artwork URLs are allowed");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Artwork URL must not contain credentials");
    }
    if parsed.port().is_some_and(|p| p != 443) {
        return Err("Artwork URL must use standard HTTPS port");
    }
    let host = parsed
        .host_str()
        .ok_or("Artwork URL missing host")?
        .to_ascii_lowercase();
    let allowed = ARTWORK_ALLOWED_HOSTS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
    if !allowed {
        return Err("Artwork host is not in the allowlist");
    }
    Ok(parsed)
}

#[derive(Deserialize)]
struct ArtworkProxyParams {
    url: String,
}

async fn api_artwork_proxy(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ArtworkProxyParams>,
) -> Response {
    let mut current_url = match validate_artwork_proxy_url(&params.url) {
        Ok(u) => u,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response();
        }
    };

    let mut final_resp = None;
    for hop in 0..=2 {
        let resp = match state
            .artwork_http
            .get(current_url.clone())
            .header(header::USER_AGENT, "GlassFlow/1.0")
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "detail": format!("Artwork fetch failed: {e}") })),
                )
                    .into_response();
            }
        };

        if resp.status().is_redirection() {
            if hop == 2 {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "detail": "Too many artwork redirects" })),
                )
                    .into_response();
            }
            let Some(loc) = resp.headers().get(header::LOCATION).and_then(|v| v.to_str().ok())
            else {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "detail": "Redirect missing Location header" })),
                )
                    .into_response();
            };
            let next_url = match current_url.join(loc) {
                Ok(u) => u,
                Err(_) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "detail": "Invalid redirect URL" })),
                    )
                        .into_response();
                }
            };
            if let Err(msg) = validate_artwork_proxy_url(next_url.as_str()) {
                return (StatusCode::FORBIDDEN, Json(json!({ "detail": msg }))).into_response();
            }
            current_url = next_url;
            continue;
        }

        final_resp = Some(resp);
        break;
    }

    let Some(resp) = final_resp else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "detail": "No artwork response" })),
        )
            .into_response();
    };
    if !resp.status().is_success() {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "detail": format!("Artwork CDN returned HTTP {}", resp.status().as_u16()) })),
        )
            .into_response();
    }

    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !content_type.to_ascii_lowercase().starts_with("image/") {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "detail": "Upstream response is not an image" })),
        )
            .into_response();
    }
    if let Some(cl) = resp.content_length() {
        if cl as usize > MAX_ARTWORK_PROXY_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "detail": "Artwork exceeds 5 MB limit" })),
            )
                .into_response();
        }
    }

    let mut buf = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let Ok(bytes) = chunk else {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "detail": "Interrupted artwork stream" })),
            )
                .into_response();
        };
        if buf.len().saturating_add(bytes.len()) > MAX_ARTWORK_PROXY_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "detail": "Artwork exceeds 5 MB limit" })),
            )
                .into_response();
        }
        buf.extend_from_slice(&bytes);
    }

    let mut out_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&content_type) {
        out_headers.insert(header::CONTENT_TYPE, v);
    }
    out_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    out_headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    out_headers.insert(
        HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("no-referrer"),
    );
    (StatusCode::OK, out_headers, buf).into_response()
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
    #[serde(default)]
    prefer: Option<String>,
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
    let saavn_only = params
        .prefer
        .as_deref()
        .is_some_and(|p| p.eq_ignore_ascii_case("jiosaavn"));
    match state
        .jiosaavn
        .resolve_match(&state.http, &params.title, &params.artist, params.duration)
        .await
    {
        Ok(res) => return Json(res).into_response(),
        Err(msg) if saavn_only => {
            return (StatusCode::NOT_FOUND, Json(json!({ "detail": msg }))).into_response();
        }
        Err(_) => {}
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
    #[serde(default)]
    refresh: Option<String>,
}

async fn api_prepare(
    State(state): State<Arc<AppState>>,
    Query(params): Query<PrepareParams>,
) -> Response {
    let quality = normalize_quality(params.quality.as_deref());
    let force_refresh = params
        .refresh
        .as_deref()
        .is_some_and(|s| matches!(s, "1" | "true" | "yes"));
    if let Some(raw_id) = parse_saavn_id(&params.id) {
        return match state
            .jiosaavn
            .prepare_track(&state.http, raw_id, quality, force_refresh)
            .await
        {
            Ok(res) => Json(res).into_response(),
            Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
        };
    }
    if params.id.trim().is_empty() && !params.title.trim().is_empty() {
        if let Ok(resolved) = state
            .jiosaavn
            .resolve_match(&state.http, &params.title, &params.artist, params.duration)
            .await
        {
            if let Some(raw_id) = parse_saavn_id(&resolved.video_id) {
                if let Ok(res) = state
                    .jiosaavn
                    .prepare_track(&state.http, raw_id, quality, force_refresh)
                    .await
                {
                    return Json(res).into_response();
                }
            }
        }
    }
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
            force_refresh,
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
    #[serde(default)]
    refresh: Option<String>,
}

async fn api_stream(
    State(state): State<Arc<AppState>>,
    method: Method,
    req_headers: HeaderMap,
    Query(params): Query<StreamParams>,
) -> Response {
    let saavn_raw_id = parse_saavn_id(&params.id).map(ToString::to_string);
    let is_saavn = saavn_raw_id.is_some();
    let video_id = if let Some(ref raw_id) = saavn_raw_id {
        raw_id.clone()
    } else {
        match validate_video_id(&params.id) {
            Ok(id) => id.to_string(),
            Err(msg) => {
                return (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response()
            }
        }
    };
    let quality = normalize_quality(params.quality.as_deref());
    let force_initial_refresh = params
        .refresh
        .as_deref()
        .is_some_and(|s| matches!(s, "1" | "true" | "yes"));
    if force_initial_refresh {
        if is_saavn {
            state.jiosaavn.invalidate_stream_cache(&video_id, quality).await;
        } else {
            state.youtube.invalidate_stream_cache(&video_id, quality).await;
        }
    }
    let range_header = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let parsed_range = range_header.as_deref().and_then(parse_byte_range);
    let is_head = method == Method::HEAD;

    // Fast path: Instant serving from In-RAM AudioHeadCache (<5ms skips!)
    if !force_initial_refresh {
        let cached_head = if is_saavn {
            state.jiosaavn.get_cached_head(&video_id, quality).await
        } else {
            state.youtube.get_cached_head(&video_id, quality).await
        };
        if let Some(head) = cached_head {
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
                    for attempt in 0..2 {
                        let force_refresh = attempt > 0;
                        let resolved = if is_saavn {
                            state_cl
                                .jiosaavn
                                .resolve_audio_stream(&state_cl.http, &vid_cl, &q_str, force_refresh)
                                .await
                        } else {
                            state_cl
                                .youtube
                                .resolve_audio_stream(&state_cl.http, &vid_cl, &q_str, force_refresh)
                                .await
                        };
                        let info = match resolved {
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
                            .header(header::RANGE, cont_range.clone());

                        match req.send().await {
                            Ok(resp) if resp.status().is_success() => {
                                return resp
                                    .bytes_stream()
                                    .map(|res| res.map_err(std::io::Error::other))
                                    .boxed();
                            }
                            Ok(resp) => {
                                let code = resp.status().as_u16();
                                if (code == 403 || code == 410) && attempt == 0 {
                                    if is_saavn {
                                        state_cl.jiosaavn.invalidate_stream_cache(&vid_cl, &q_str).await;
                                    } else {
                                        state_cl.youtube.invalidate_stream_cache(&vid_cl, &q_str).await;
                                    }
                                    continue;
                                }
                                return stream::once(std::future::ready(Err(std::io::Error::other(
                                    format!("Upstream continuation HTTP {code}"),
                                ))))
                                .boxed();
                            }
                            Err(e) => {
                                if attempt == 0 {
                                    if is_saavn {
                                        state_cl.jiosaavn.invalidate_stream_cache(&vid_cl, &q_str).await;
                                    } else {
                                        state_cl.youtube.invalidate_stream_cache(&vid_cl, &q_str).await;
                                    }
                                    continue;
                                }
                                return stream::once(std::future::ready(Err(std::io::Error::other(e))))
                                    .boxed();
                            }
                        }
                    }
                    stream::once(std::future::ready(Err(std::io::Error::other(
                        "Upstream continuation retry exhausted",
                    ))))
                    .boxed()
                })
                .flatten();

                let combined = head_stream.chain(tail_stream);
                return (status, out_headers, Body::from_stream(combined)).into_response();
            }
        }
    }
    }

    // Standard upstream proxy path (seek beyond 512 KB or cold cache miss)
    let mut chosen_info = None;
    let mut chosen_resp = None;

    for attempt in 0..2 {
        let force_refresh = force_initial_refresh || attempt > 0;
        let resolved = if is_saavn {
            state
                .jiosaavn
                .resolve_audio_stream(&state.http, &video_id, quality, force_refresh)
                .await
        } else {
            state
                .youtube
                .resolve_audio_stream(&state.http, &video_id, quality, force_refresh)
                .await
        };
        let stream_info = match resolved {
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
                if attempt == 0 {
                    if is_saavn {
                        state
                            .jiosaavn
                            .invalidate_stream_cache(&video_id, quality)
                            .await;
                    } else {
                        state
                            .youtube
                            .invalidate_stream_cache(&video_id, quality)
                            .await;
                    }
                    continue;
                }
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "detail": format!("Upstream stream error: {e}") })),
                )
                    .into_response();
            }
        };

        let status_u16 = upstream.status().as_u16();
        if (status_u16 == 403 || status_u16 == 410) && attempt == 0 {
            if is_saavn {
                state
                    .jiosaavn
                    .invalidate_stream_cache(&video_id, quality)
                    .await;
            } else {
                state
                    .youtube
                    .invalidate_stream_cache(&video_id, quality)
                    .await;
            }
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
    if !is_saavn && is_mp4 && req_start == 0 {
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
    } else if !is_saavn && is_mp4 && req_start > 0 && req_start < 16384 {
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
    source: Option<String>,
}

async fn api_lyrics(
    State(state): State<Arc<AppState>>,
    Query(params): Query<LyricsParams>,
) -> impl IntoResponse {
    let selected = params.source.as_deref().or(params.mode.as_deref());
    let res = state
        .lyrics
        .fetch_lyrics_from_source(
            &state.http,
            &params.title,
            &params.artist,
            params.duration,
            selected,
        )
        .await;
    Json(res)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LyricsTranslateBody {
    lines: Vec<String>,
    #[serde(default)]
    target_lang: String,
}

async fn api_lyrics_translate(
    State(state): State<Arc<AppState>>,
    Json(body): Json<LyricsTranslateBody>,
) -> Response {
    match state
        .lyrics
        .translate_lines(&state.http, &body.lines, &body.target_lang)
        .await
    {
        Ok(res) => Json(res).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, Json(json!({ "detail": msg }))).into_response(),
    }
}

fn is_loopback_addr(addr: Option<SocketAddr>) -> bool {
    addr.is_some_and(|a| a.ip().is_loopback())
}

fn is_lan_addr(addr: Option<SocketAddr>) -> bool {
    addr.is_some_and(|a| is_private_lan_ip(a.ip()))
}

fn deny_non_loopback(what: &str) -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "detail": format!("{what} is loopback-only") })),
    )
        .into_response()
}

fn deny_non_lan() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "detail": "Only private LAN devices may access Glass Connect" })),
    )
        .into_response()
}

async fn check_lan_and_pairing(
    state: &AppState,
    peer_addr: Option<SocketAddr>,
    headers: &HeaderMap,
) -> Option<Response> {
    if !is_lan_addr(peer_addr) {
        return Some(deny_non_lan());
    }
    if is_loopback_addr(peer_addr) {
        return None;
    }
    let account_hdr = headers
        .get("x-glass-account")
        .and_then(|v| v.to_str().ok());
    let token = headers
        .get("x-glass-token")
        .and_then(|v| v.to_str().ok());
    match state.connect.verify_lan_access(account_hdr, token).await {
        Ok(()) => None,
        Err("ACCOUNT_REQUIRED") => Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "detail": "Sign into the same account or enable Allow anyone on Wi-Fi in Devices"
                })),
            )
                .into_response(),
        ),
        Err(_) => Some(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({
                    "detail": "Pairing PIN required",
                    "pairingRequired": true
                })),
            )
                .into_response(),
        ),
    }
}

async fn api_connect_info(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_lan_addr(peer_addr) {
        return deny_non_lan();
    }
    Json(state.connect.get_self_info().await).into_response()
}

async fn api_connect_identity(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(update): Json<DeviceIdentityUpdate>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Device identity");
    }
    Json(state.connect.update_identity(update).await).into_response()
}

async fn api_connect_peers(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Peers list");
    }
    let (self_info, peers) = state.connect.list_peers().await;
    Json(json!({ "self": self_info, "peers": peers })).into_response()
}

async fn api_connect_manual_peer(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<ManualPeerRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Manual peer add");
    }
    let port = req.port.unwrap_or(17420);
    match state
        .connect
        .add_manual_peer(&state.http, &req.host, port, req.pin.as_deref())
        .await
    {
        Ok(peer) => Json(peer).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_peer_pin(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<PeerPinRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Peer PIN");
    }
    match state.connect.set_peer_pin(&req.peer_id, &req.pin).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_get_pairing(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Pairing config");
    }
    Json(state.connect.get_pairing_status().await).into_response()
}

async fn api_connect_post_pairing(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(update): Json<PairingConfigUpdate>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Pairing config");
    }
    Json(state.connect.update_pairing(update).await).into_response()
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
    headers: HeaderMap,
    Json(info): Json<DeviceInfo>,
) -> Response {
    if let Some(resp) = check_lan_and_pairing(&state, peer_addr, &headers).await {
        return resp;
    }
    match state
        .connect
        .register_announced_peer(info, peer_addr.map(|a| a.ip()))
        .await
    {
        Ok(peer) => Json(peer).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_connect_scan(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("LAN scan");
    }
    let found = state
        .connect
        .clone()
        .scan_lan_subnet(state.http.clone())
        .await;
    let (self_info, peers) = state.connect.list_peers().await;
    Json(json!({ "self": self_info, "peers": peers, "found": found })).into_response()
}

async fn api_connect_get_state(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    headers: HeaderMap,
) -> Response {
    if let Some(resp) = check_lan_and_pairing(&state, peer_addr, &headers).await {
        return resp;
    }
    Json(state.connect.get_interpolated_state().await).into_response()
}

async fn api_connect_post_state(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(snap): Json<PlaybackSnapshot>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Local state push");
    }
    state.connect.update_local_state(&state.http, snap).await;
    Json(json!({ "ok": true })).into_response()
}

async fn api_connect_command(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    headers: HeaderMap,
    Json(cmd): Json<RemoteCommand>,
) -> Response {
    if let Some(resp) = check_lan_and_pairing(&state, peer_addr, &headers).await {
        return resp;
    }
    let seq = state.connect.emit_local_command(cmd).await;
    Json(json!({ "ok": true, "seq": seq })).into_response()
}

#[derive(Deserialize)]
struct CommandsSinceParams {
    #[serde(default)]
    since: u64,
}

async fn api_connect_commands(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Query(params): Query<CommandsSinceParams>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Command log");
    }
    let (latest_seq, commands) = state.connect.commands_since(params.since).await;
    Json(json!({ "latestSeq": latest_seq, "commands": commands })).into_response()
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

async fn api_platform_haptic(
    State(state): State<Arc<AppState>>,
    body: Option<Json<serde_json::Value>>,
) -> impl IntoResponse {
    #[cfg(target_os = "android")]
    {
        let kind = body
            .as_ref()
            .and_then(|Json(v)| v.get("kind"))
            .and_then(|v| v.as_str())
            .unwrap_or("tick");
        let safe_kind = match kind {
            "confirm" | "tap" | "tick" => kind,
            _ => "tick",
        };
        let _ = state
            .connect
            .lan_client()
            .post("http://127.0.0.1:17429/haptic")
            .json(&json!({ "kind": safe_kind }))
            .timeout(Duration::from_millis(400))
            .send()
            .await;
    }
    #[cfg(not(target_os = "android"))]
    let _ = (state, body);
    Json(json!({ "ok": true }))
}

async fn api_connect_events(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Event stream");
    }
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
        .into_response()
}

async fn api_connect_remote_state(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Path(peer_id): Path<String>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Remote state proxy");
    }
    let has_lan = state.connect.has_lan_peer(&peer_id).await;
    let has_cloud = state.connect.has_cloud_peer(&peer_id).await;
    let result = if has_lan {
        match state.connect.fetch_remote_state(&state.http, &peer_id).await {
            Ok(snap) => Ok(snap),
            Err(lan_err) if has_cloud && !lan_err.starts_with("PAIRING_REQUIRED:") => {
                state.cloud.fetch_connect_device_state(&state.http, &peer_id).await
            }
            Err(lan_err) => Err(lan_err),
        }
    } else if has_cloud {
        if let Some(cached) = state
            .connect
            .get_cached_cloud_state(&peer_id, Duration::from_secs(12))
            .await
        {
            Ok(cached)
        } else {
            state.cloud.fetch_connect_device_state(&state.http, &peer_id).await
        }
    } else {
        state.connect.fetch_remote_state(&state.http, &peer_id).await
    };
    match result {
        Ok(snap) => Json(snap).into_response(),
        Err(msg) => {
            let status = if msg.starts_with("PAIRING_REQUIRED:") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                status,
                Json(json!({
                    "detail": msg.trim_start_matches("PAIRING_REQUIRED:"),
                    "pairingRequired": msg.starts_with("PAIRING_REQUIRED:")
                })),
            )
                .into_response()
        }
    }
}

async fn send_command_lan_or_cloud(
    state: &AppState,
    peer_id: &str,
    cmd: &RemoteCommand,
) -> Result<(), String> {
    let has_lan = state.connect.has_lan_peer(peer_id).await;
    let has_cloud = state.connect.has_cloud_peer(peer_id).await;
    if has_lan {
        match state.connect.send_remote_command(&state.http, peer_id, cmd).await {
            Ok(()) => Ok(()),
            Err(lan_err) if has_cloud && !lan_err.starts_with("PAIRING_REQUIRED:") => {
                let self_id = state.connect.get_self_info().await.device_id;
                if state
                    .connect
                    .realtime()
                    .broadcast_command(peer_id, &self_id, cmd)
                    .await
                {
                    return Ok(());
                }
                state
                    .cloud
                    .send_connect_command(&state.http, peer_id, &self_id, cmd)
                    .await
            }
            Err(lan_err) => Err(lan_err),
        }
    } else if has_cloud {
        let self_id = state.connect.get_self_info().await.device_id;
        if state
            .connect
            .realtime()
            .broadcast_command(peer_id, &self_id, cmd)
            .await
        {
            return Ok(());
        }
        state
            .cloud
            .send_connect_command(&state.http, peer_id, &self_id, cmd)
            .await
    } else {
        state.connect.send_remote_command(&state.http, peer_id, cmd).await
    }
}

async fn api_connect_remote_command(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Path(peer_id): Path<String>,
    Json(cmd): Json<RemoteCommand>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Remote command proxy");
    }
    match send_command_lan_or_cloud(&state, &peer_id, &cmd).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => {
            let status = if msg.starts_with("PAIRING_REQUIRED:") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                status,
                Json(json!({
                    "detail": msg.trim_start_matches("PAIRING_REQUIRED:"),
                    "pairingRequired": msg.starts_with("PAIRING_REQUIRED:")
                })),
            )
                .into_response()
        }
    }
}

async fn api_connect_transfer(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<TransferRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Transfer");
    }
    let snap = state.connect.get_interpolated_state().await;
    let cmd = RemoteCommand {
        action: "transferIn".to_string(),
        snapshot: Some(snap),
        ..Default::default()
    };
    match send_command_lan_or_cloud(&state, &req.target_peer_id, &cmd).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => {
            let status = if msg.starts_with("PAIRING_REQUIRED:") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                status,
                Json(json!({
                    "detail": msg.trim_start_matches("PAIRING_REQUIRED:"),
                    "pairingRequired": msg.starts_with("PAIRING_REQUIRED:")
                })),
            )
                .into_response()
        }
    }
}

async fn api_cloud_status(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    Json(state.cloud.status().await).into_response()
}

async fn api_cloud_config(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<CloudConfigRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    match state.cloud.update_config(req).await {
        Ok(status) => Json(status).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_cloud_signup(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<CloudAuthRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    match state.cloud.signup(&state.http, req).await {
        Ok((status, message)) => {
            if status.signed_in {
                state.connect.notify_cloud_push();
            }
            Json(json!({
                "ok": true,
                "message": message,
                "status": status,
            }))
            .into_response()
        }
        Err(msg) => (StatusCode::BAD_REQUEST, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_cloud_login(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<CloudAuthRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    match state.cloud.login(&state.http, req).await {
        Ok(status) => {
            state.connect.notify_cloud_push();
            Json(json!({
                "ok": true,
                "status": status,
            }))
            .into_response()
        }
        Err(msg) => (StatusCode::UNAUTHORIZED, Json(json!({ "detail": msg }))).into_response(),
    }
}

async fn api_cloud_logout(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    let status = state.cloud.logout().await;
    state.connect.set_account_hash(String::new()).await;
    state.connect.clear_cloud_peers().await;
    state.connect.realtime().clear().await;
    Json(json!({ "ok": true, "status": status })).into_response()
}

async fn api_cloud_sync(
    State(state): State<Arc<AppState>>,
    OptionalConnectInfo(peer_addr): OptionalConnectInfo,
    Json(req): Json<CloudSyncRequest>,
) -> Response {
    if !is_loopback_addr(peer_addr) {
        return deny_non_loopback("Cloud sync");
    }
    match state.cloud.sync(&state.http, req.local_state).await {
        Ok(res) => Json(res).into_response(),
        Err(msg) => {
            let code = if msg == "Not signed in" {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            (code, Json(json!({ "detail": msg }))).into_response()
        }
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
    match install_desktop_update(&state.http, &req).await {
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

    #[cfg(target_os = "android")]
    if raw_path.is_empty() {
        let q = uri.query().unwrap_or("");
        if q.contains("code=") || q.contains("error=") {
            let html = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Glass Flow — Spotify</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#09090d; color:#fff; font-family:-apple-system,system-ui,sans-serif; text-align:center; padding:24px; }
  a { display:inline-block; margin-top:16px; padding:12px 22px; border-radius:999px; background:#1db954; color:#09090d; font-weight:700; text-decoration:none; }
</style>
</head>
<body>
  <div>
    <h2>Returning to Glass Flow…</h2>
    <p>Tap below if the app does not open automatically.</p>
    <a id="ret" href="glassflow://spotify-callback">Open Glass Flow</a>
  </div>
  <script>
    const qs = window.location.search || "";
    const deep = "glassflow://spotify-callback" + qs;
    document.getElementById("ret").href = deep;
    window.location.replace(deep);
  </script>
</body>
</html>"#;
            return (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                    (header::CACHE_CONTROL, "no-store"),
                    (HeaderName::from_static("x-content-type-options"), "nosniff"),
                    (HeaderName::from_static("referrer-policy"), "no-referrer"),
                ],
                html,
            )
                .into_response();
        }
    }

    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(file) = FrontendAssets::get(path) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        return (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime.as_ref()),
                (header::CACHE_CONTROL, "no-store"),
                (HeaderName::from_static("x-content-type-options"), "nosniff"),
                (HeaderName::from_static("referrer-policy"), "no-referrer"),
            ],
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

        let loopback: SocketAddr = "127.0.0.1:54321".parse().unwrap();
        let post_resp = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(loopback)),
            HeaderMap::new(),
            Json(cmd),
        )
        .await;
        assert_eq!(post_resp.status(), StatusCode::OK);

        let poll_resp = api_connect_commands(
            State(state.clone()),
            OptionalConnectInfo(Some(loopback)),
            Query(CommandsSinceParams { since: 0 }),
        )
        .await;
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
            OptionalConnectInfo(Some(loopback)),
            Query(CommandsSinceParams { since: 1 }),
        )
        .await;
        let delta_body = axum::body::to_bytes(delta_resp.into_body(), 65536)
            .await
            .unwrap();
        let delta: serde_json::Value = serde_json::from_slice(&delta_body).unwrap();
        assert_eq!(delta["latestSeq"].as_u64(), Some(1));
        assert_eq!(delta["commands"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn validates_artwork_proxy_allowlist_and_blocks_ssrf() {
        assert!(validate_artwork_proxy_url("https://is1-ssl.mzstatic.com/image/thumb/a.jpg").is_ok());
        assert!(validate_artwork_proxy_url("https://e-cdns-images.dzcdn.net/images/cover/a.jpg").is_ok());
        assert!(validate_artwork_proxy_url("https://i.scdn.co/image/abc").is_ok());
        assert!(validate_artwork_proxy_url("https://i.ytimg.com/vi/4NRXx6U8ABQ/hqdefault.jpg").is_ok());
        assert!(validate_artwork_proxy_url("http://is1-ssl.mzstatic.com/image/a.jpg").is_err());
        assert!(validate_artwork_proxy_url("https://evil-mzstatic.com/a.jpg").is_err());
        assert!(validate_artwork_proxy_url("https://127.0.0.1:17420/api/health").is_err());
        assert!(validate_artwork_proxy_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_artwork_proxy_url("https://user:pass@i.scdn.co/image/abc").is_err());
    }

    #[tokio::test]
    async fn enforces_lan_only_and_pairing_pin_on_connect_command() {
        let state = Arc::new(AppState {
            http: Client::new(),
            artwork_http: Client::new(),
            spotify: SpotifyService::new(),
            lyrics: LyricsService::new(),
            jiosaavn: JioSaavnService::new(),
            youtube: YouTubeService::new(),
            artwork: ArtworkService::new(),
            recommend: RecommendService::new(),
            connect: Arc::new(ConnectService::with_state_path(None)),
            cloud: Arc::new(CloudSyncService::new()),
            window_ctl: None,
        });
        let pairing = state
            .connect
            .update_pairing(PairingConfigUpdate {
                enabled: Some(true),
                regenerate: None,
                allow_lan_guests: Some(false),
            })
            .await;

        let cmd = RemoteCommand {
            action: "pause".to_string(),
            ..Default::default()
        };

        // Public IP rejected with 403
        let public_ip: SocketAddr = "8.8.8.8:40000".parse().unwrap();
        let r_pub = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(public_ip)),
            HeaderMap::new(),
            Json(cmd.clone()),
        )
        .await;
        assert_eq!(r_pub.status(), StatusCode::FORBIDDEN);

        // LAN IP rejected with 403 when allow_lan_guests is false and accounts do not match
        let lan_ip: SocketAddr = "192.168.1.55:40000".parse().unwrap();
        let r_guest_blocked = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(lan_ip)),
            HeaderMap::new(),
            Json(cmd.clone()),
        )
        .await;
        assert_eq!(r_guest_blocked.status(), StatusCode::FORBIDDEN);

        // Same account hash bypasses guest lock and pairing PIN
        state.connect.set_account_hash("acct-same".to_string()).await;
        let mut same_acct_headers = HeaderMap::new();
        same_acct_headers.insert("x-glass-account", HeaderValue::from_static("acct-same"));
        let r_same_acct = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(lan_ip)),
            same_acct_headers,
            Json(cmd.clone()),
        )
        .await;
        assert_eq!(r_same_acct.status(), StatusCode::OK);

        // Enable Wi-Fi guests: now LAN IP without PIN rejected with 401
        state
            .connect
            .update_pairing(PairingConfigUpdate {
                enabled: None,
                regenerate: None,
                allow_lan_guests: Some(true),
            })
            .await;
        let r_no_pin = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(lan_ip)),
            HeaderMap::new(),
            Json(cmd.clone()),
        )
        .await;
        assert_eq!(r_no_pin.status(), StatusCode::UNAUTHORIZED);

        // LAN IP with correct PIN accepted
        let mut good_headers = HeaderMap::new();
        good_headers.insert(
            "x-glass-token",
            HeaderValue::from_str(&pairing.pin).unwrap(),
        );
        let r_ok = api_connect_command(
            State(state.clone()),
            OptionalConnectInfo(Some(lan_ip)),
            good_headers,
            Json(cmd.clone()),
        )
        .await;
        assert_eq!(r_ok.status(), StatusCode::OK);

        // Loopback bypasses PIN so local UI always works
        let loopback: SocketAddr = "127.0.0.1:40000".parse().unwrap();
        let r_local = api_connect_command(
            State(state),
            OptionalConnectInfo(Some(loopback)),
            HeaderMap::new(),
            Json(cmd),
        )
        .await;
        assert_eq!(r_local.status(), StatusCode::OK);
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

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;

fn deserialize_u64_lenient<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(deserializer)?;
    Ok(match v {
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                u
            } else if let Some(i) = n.as_i64() {
                i.max(0) as u64
            } else if let Some(f) = n.as_f64() {
                f.max(0.0).round() as u64
            } else {
                0
            }
        }
        Some(Value::String(s)) => s.trim().parse::<f64>().map(|f| f.max(0.0).round() as u64).unwrap_or(0),
        _ => 0,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub spotify_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub raw_title: Option<String>,
    #[serde(default, deserialize_with = "deserialize_u64_lenient")]
    pub duration: u64,
    #[serde(default)]
    pub thumbnail: String,
    #[serde(default)]
    pub thumbnail_fallback: String,
    #[serde(default)]
    pub art_hydrated: bool,
    #[serde(default)]
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub album: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub cover: String,
    pub track_count: usize,
    pub url: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub cover: String,
    pub track_count: usize,
    pub url: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub artist_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub year: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyProfile {
    pub name: String,
    pub avatar: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalSpotify {
    pub profile: SpotifyProfile,
    pub playlists: Vec<PlaylistSummary>,
    pub top_tracks: Vec<Track>,
    #[serde(default)]
    pub liked_tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeedResponse {
    pub playlists: Vec<PlaylistSummary>,
    pub saved_playlists: Vec<PlaylistSummary>,
    pub recommended_tracks: Vec<Track>,
    pub personal: Option<PersonalSpotify>,
    pub auth_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackArtPair {
    pub thumbnail: String,
    pub thumbnail_fallback: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeWord {
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub space_after: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsLine {
    pub time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub words: Vec<KaraokeWord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResponse {
    pub found: bool,
    pub synced: bool,
    pub karaoke: bool,
    pub instrumental: bool,
    pub source: String,
    pub track_name: String,
    pub artist_name: String,
    pub lines: Vec<LyricsLine>,
    pub plain_lyrics: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResponse {
    pub video_id: String,
    pub duration: u64,
    pub thumbnail: String,
    pub thumbnail_fallback: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResponse {
    pub video_id: String,
    pub quality: String,
    pub codec: String,
    pub bitrate_kbps: u32,
    pub cached_head_bytes: usize,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone)]
pub struct StreamInfo {
    pub video_id: String,
    pub quality: String,
    pub url: String,
    pub mime_type: String,
    pub codec: String,
    pub bitrate_kbps: u32,
    pub content_length: Option<u64>,
    pub http_headers: HashMap<String, String>,
    pub title: String,
    pub duration: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteArtistSeed {
    pub name: String,
    #[serde(default = "default_seed_weight")]
    pub weight: f64,
}

fn default_seed_weight() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteTrackSeed {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub duration: u64,
    #[serde(default = "default_seed_weight")]
    pub weight: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecommendHomeRequest {
    #[serde(default)]
    pub artist_seeds: Vec<TasteArtistSeed>,
    #[serde(default)]
    pub track_seeds: Vec<TasteTrackSeed>,
    #[serde(default)]
    pub recent_keys: Vec<String>,
    #[serde(default)]
    pub liked_keys: Vec<String>,
    #[serde(default)]
    pub cooldown_keys: Vec<String>,
    #[serde(default)]
    pub boost_artists: Vec<TasteArtistSeed>,
    #[serde(default)]
    pub discovery_ratio: Option<f64>,
    #[serde(default)]
    pub disliked_keys: Vec<String>,
    #[serde(default)]
    pub disliked_artists: Vec<String>,
    #[serde(default)]
    pub saved_playlists: Vec<String>,
    #[serde(default)]
    pub refresh_seed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BecauseYouListenedShelf {
    pub seed_artist: String,
    pub subtitle: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreAlbum {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub artist_id: Option<String>,
    pub cover: String,
    pub year: String,
    pub track_count: usize,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub record_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSummary {
    pub id: String,
    pub name: String,
    pub picture: String,
    #[serde(default)]
    pub fans: u64,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistDetail {
    pub id: String,
    pub name: String,
    pub picture: String,
    #[serde(default)]
    pub banner: String,
    #[serde(default)]
    pub fans: u64,
    #[serde(default)]
    pub album_count: usize,
    #[serde(default)]
    pub source: String,
    pub top_tracks: Vec<Track>,
    pub albums: Vec<ExploreAlbum>,
    pub related_artists: Vec<ArtistSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreResponse {
    pub hot_albums: Vec<ExploreAlbum>,
    pub hot_tracks: Vec<Track>,
    #[serde(default)]
    pub hot_artists: Vec<ArtistSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSearchResponse {
    pub query: String,
    pub tracks: Vec<Track>,
    pub albums: Vec<ExploreAlbum>,
    pub artists: Vec<ArtistSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalizedHomeResponse {
    pub mode: String,
    pub daily_mixes: Vec<PlaylistDetail>,
    pub because_you_listened: Option<BecauseYouListenedShelf>,
    pub recommended_tracks: Vec<Track>,
    #[serde(default)]
    pub pick_albums: Vec<ExploreAlbum>,
    pub playlists: Vec<PlaylistSummary>,
    pub saved_playlists: Vec<PlaylistSummary>,
    pub personal: Option<PersonalSpotify>,
    pub auth_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartRadioRequest {
    pub current_track: TasteTrackSeed,
    #[serde(default)]
    pub recent_tracks: Vec<TasteTrackSeed>,
    #[serde(default)]
    pub liked_artists: Vec<TasteArtistSeed>,
    #[serde(default)]
    pub disliked_keys: Vec<String>,
    #[serde(default)]
    pub disliked_artists: Vec<String>,
    #[serde(default)]
    pub exclude_ids: Vec<String>,
    #[serde(default)]
    pub exclude_keys: Vec<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device_id: String,
    pub name: String,
    pub device_type: String,
    pub ip: String,
    pub port: u16,
    pub is_playing: bool,
    pub now_playing_title: String,
    pub now_playing_artist: String,
    #[serde(default)]
    pub pairing_required: bool,
    #[serde(default)]
    pub account_hash: String,
    #[serde(default)]
    pub allow_lan_guests: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerDevice {
    pub device_id: String,
    pub name: String,
    pub device_type: String,
    pub ip: String,
    pub port: u16,
    pub is_playing: bool,
    pub now_playing_title: String,
    pub now_playing_artist: String,
    pub manual: bool,
    pub last_seen_ms: u64,
    #[serde(default)]
    pub pairing_required: bool,
    #[serde(default)]
    pub paired: bool,
    #[serde(default)]
    pub via_cloud: bool,
    #[serde(default)]
    pub account_hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentityUpdate {
    pub name: Option<String>,
    pub device_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualPeerRequest {
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub pin: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingConfigUpdate {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub regenerate: Option<bool>,
    #[serde(default)]
    pub allow_lan_guests: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingStatus {
    pub enabled: bool,
    pub pin: String,
    #[serde(default)]
    pub allow_lan_guests: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerPinRequest {
    pub peer_id: String,
    pub pin: String,
}

fn default_queue_mode() -> String {
    "radio".to_string()
}

fn default_repeat() -> String {
    "off".to_string()
}

fn default_quality() -> String {
    "high".to_string()
}

fn default_volume() -> f64 {
    0.85
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSnapshot {
    #[serde(default)]
    pub queue: Vec<Track>,
    #[serde(default = "default_active_index")]
    pub active_index: i32,
    #[serde(default)]
    pub is_playing: bool,
    #[serde(default)]
    pub current_time: f64,
    #[serde(default)]
    pub duration: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub shuffle: bool,
    #[serde(default = "default_repeat")]
    pub repeat: String,
    #[serde(default = "default_quality")]
    pub quality: String,
    #[serde(default = "default_queue_mode")]
    pub queue_mode: String,
    #[serde(default)]
    pub updated_at_ms: u64,
}

fn default_active_index() -> i32 {
    -1
}

impl Default for PlaybackSnapshot {
    fn default() -> Self {
        Self {
            queue: Vec::new(),
            active_index: -1,
            is_playing: false,
            current_time: 0.0,
            duration: 0.0,
            volume: 0.85,
            shuffle: false,
            repeat: "off".to_string(),
            quality: "high".to_string(),
            queue_mode: "radio".to_string(),
            updated_at_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommand {
    pub action: String,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub volume: Option<f64>,
    #[serde(default)]
    pub index: Option<i32>,
    #[serde(default)]
    pub from_index: Option<usize>,
    #[serde(default)]
    pub to_index: Option<usize>,
    #[serde(default)]
    pub track: Option<Track>,
    #[serde(default)]
    pub tracks: Option<Vec<Track>>,
    #[serde(default)]
    pub start_index: Option<usize>,
    #[serde(default)]
    pub shuffle_start: Option<bool>,
    #[serde(default)]
    pub shuffle: Option<bool>,
    #[serde(default)]
    pub repeat: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub snapshot: Option<PlaybackSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SequencedCommand {
    pub seq: u64,
    pub command: RemoteCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    pub target_peer_id: String,
}

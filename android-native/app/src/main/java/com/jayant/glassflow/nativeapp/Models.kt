package com.jayant.glassflow.nativeapp

import kotlinx.serialization.Serializable

@Serializable
data class Track(
    val id: String? = null,
    val spotifyId: String? = null,
    val title: String = "",
    val artist: String = "",
    val rawTitle: String? = null,
    val duration: Long = 0,
    val thumbnail: String = "",
    val thumbnailFallback: String = "",
    val artHydrated: Boolean = false,
    val source: String = "",
    val reason: String? = null,
    val album: String? = null,
) {
    val stableKey: String
        get() = "${title.trim().lowercase()}|${artist.trim().lowercase()}"

    val bestArtwork: String
        get() = thumbnail.ifBlank { thumbnailFallback }
}

@Serializable
data class PlaylistSummary(
    val id: String = "",
    val name: String = "",
    val subtitle: String = "",
    val cover: String = "",
    val trackCount: Int = 0,
    val url: String = "",
    val source: String = "",
)

@Serializable
data class PlaylistDetail(
    val id: String = "",
    val name: String = "",
    val subtitle: String = "",
    val cover: String = "",
    val trackCount: Int = 0,
    val url: String = "",
    val source: String = "",
    val artist: String? = null,
    val artistId: String? = null,
    val year: String? = null,
    val tracks: List<Track> = emptyList(),
)

@Serializable
data class ExploreAlbum(
    val id: String = "",
    val title: String = "",
    val artist: String = "",
    val artistId: String? = null,
    val cover: String = "",
    val year: String = "",
    val trackCount: Int = 0,
    val recordType: String? = null,
)

@Serializable
data class ArtistSummary(
    val id: String = "",
    val name: String = "",
    val picture: String = "",
    val fans: Long = 0,
    val source: String = "",
)

@Serializable
data class ArtistDetail(
    val id: String = "",
    val name: String = "",
    val picture: String = "",
    val banner: String = "",
    val fans: Long = 0,
    val albumCount: Int = 0,
    val source: String = "",
    val topTracks: List<Track> = emptyList(),
    val albums: List<ExploreAlbum> = emptyList(),
    val relatedArtists: List<ArtistSummary> = emptyList(),
)

@Serializable
data class ExploreResponse(
    val hotAlbums: List<ExploreAlbum> = emptyList(),
    val hotTracks: List<Track> = emptyList(),
    val hotArtists: List<ArtistSummary> = emptyList(),
)

@Serializable
data class UnifiedSearchResponse(
    val query: String = "",
    val tracks: List<Track> = emptyList(),
    val albums: List<ExploreAlbum> = emptyList(),
    val artists: List<ArtistSummary> = emptyList(),
)

@Serializable
data class BecauseYouListenedShelf(
    val seedArtist: String = "",
    val subtitle: String = "",
    val tracks: List<Track> = emptyList(),
)

@Serializable
data class SpotifyProfile(
    val name: String = "",
    val avatar: String = "",
)

@Serializable
data class PersonalSpotify(
    val profile: SpotifyProfile = SpotifyProfile(),
    val playlists: List<PlaylistSummary> = emptyList(),
    val topTracks: List<Track> = emptyList(),
    val likedTracks: List<Track> = emptyList(),
)

@Serializable
data class PersonalizedHomeResponse(
    val mode: String = "",
    val dailyMixes: List<PlaylistDetail> = emptyList(),
    val becauseYouListened: BecauseYouListenedShelf? = null,
    val recommendedTracks: List<Track> = emptyList(),
    val pickAlbums: List<ExploreAlbum> = emptyList(),
    val playlists: List<PlaylistSummary> = emptyList(),
    val savedPlaylists: List<PlaylistSummary> = emptyList(),
    val personal: PersonalSpotify? = null,
    val authError: Boolean = false,
)

@Serializable
data class TasteArtistSeed(
    val name: String,
    val weight: Double = 1.0,
)

@Serializable
data class TasteTrackSeed(
    val id: String? = null,
    val title: String,
    val artist: String = "",
    val duration: Long = 0,
    val weight: Double = 1.0,
)

@Serializable
data class RecommendHomeRequest(
    val artistSeeds: List<TasteArtistSeed> = emptyList(),
    val trackSeeds: List<TasteTrackSeed> = emptyList(),
    val recentKeys: List<String> = emptyList(),
    val likedKeys: List<String> = emptyList(),
    val cooldownKeys: List<String> = emptyList(),
    val boostArtists: List<TasteArtistSeed> = emptyList(),
    val dislikedKeys: List<String> = emptyList(),
    val dislikedArtists: List<String> = emptyList(),
    val savedPlaylists: List<String> = emptyList(),
    val refreshSeed: Long = 0,
)

@Serializable
data class SmartRadioRequest(
    val currentTrack: TasteTrackSeed,
    val recentTracks: List<TasteTrackSeed> = emptyList(),
    val likedArtists: List<TasteArtistSeed> = emptyList(),
    val excludeIds: List<String> = emptyList(),
    val excludeKeys: List<String> = emptyList(),
    val limit: Int = 25,
)

@Serializable
data class RadioResponse(
    val tracks: List<Track> = emptyList(),
)

@Serializable
data class ResolveResponse(
    val videoId: String = "",
    val duration: Long = 0,
    val thumbnail: String = "",
    val thumbnailFallback: String = "",
)

@Serializable
data class PrepareResponse(
    val videoId: String = "",
    val quality: String = "high",
    val codec: String = "AAC",
    val bitrateKbps: Int = 128,
    val cachedHeadBytes: Int = 0,
    val source: String = "",
)

@Serializable
data class KaraokeWord(
    val start: Double = 0.0,
    val end: Double = 0.0,
    val text: String = "",
    val spaceAfter: Boolean = true,
)

@Serializable
data class LyricsLine(
    val time: Double = 0.0,
    val end: Double? = null,
    val text: String = "",
    val words: List<KaraokeWord> = emptyList(),
)

@Serializable
data class LyricsResponse(
    val found: Boolean = false,
    val synced: Boolean = false,
    val karaoke: Boolean = false,
    val instrumental: Boolean = false,
    val source: String = "",
    val trackName: String = "",
    val artistName: String = "",
    val lines: List<LyricsLine> = emptyList(),
    val plainLyrics: String = "",
)

@Serializable
data class CustomPlaylist(
    val id: String,
    val name: String,
    val tracks: List<Track> = emptyList(),
    val cover: String = "",
)

@Serializable
data class LyricsTranslateRequest(
    val lines: List<String>,
    val targetLang: String = "en",
)

@Serializable
data class LyricsTranslateResponse(
    val targetLang: String = "en",
    val detectedLang: String = "",
    val lines: List<String> = emptyList(),
)

@Serializable
data class GlassStoreSnapshot(
    val themeId: String = "black",
    val quality: String = "high",
    val libraryUpdatedAtMs: Long = 0L,
    val likedTracks: List<Track> = emptyList(),
    val recentTracks: List<Track> = emptyList(),
    val offlineTracks: List<Track> = emptyList(),
    val customPlaylists: List<CustomPlaylist> = emptyList(),
    val spotifyPlaylists: List<PlaylistSummary> = emptyList(),
    val tasteArtists: List<String> = emptyList(),
    val savedSpotifyPlaylistIds: List<String> = emptyList(),
    val spotifyClientId: String = "",
    val spotifyAccessToken: String = "",
    val spotifyRefreshToken: String = "",
    val spotifyExpiresAtMs: Long = 0L,
    val eqEnabled: Boolean = false,
    val eqPreset: String = "Flat",
    val eqBandsDb: List<Float> = List(10) { 0f },
)

@Serializable
data class CloudStatusResponse(
    val configured: Boolean = false,
    val supabaseUrl: String = "",
    val hasAnonKey: Boolean = false,
    val signedIn: Boolean = false,
    val email: String = "",
    val userId: String = "",
    val lastSyncMs: Long = 0L,
)

@Serializable
data class CloudConfigRequest(
    val supabaseUrl: String,
    val anonKey: String,
)

@Serializable
data class CloudAuthRequest(
    val email: String,
    val password: String,
)

@Serializable
data class CloudAuthResponse(
    val ok: Boolean = false,
    val message: String = "",
    val status: CloudStatusResponse = CloudStatusResponse(),
)

@Serializable
data class CloudSyncLibraryPayload(
    val updatedAtMs: Long = 0L,
    val likedTracks: List<Track> = emptyList(),
    val recentTracks: List<Track> = emptyList(),
    val customPlaylists: List<CustomPlaylist> = emptyList(),
    val spotifyPlaylists: List<PlaylistSummary> = emptyList(),
    val tasteArtists: List<String> = emptyList(),
    val themeId: String? = null,
    val quality: String? = null,
    val eqEnabled: Boolean? = null,
    val eqPreset: String? = null,
    val eqBandsDb: List<Float>? = null,
)

@Serializable
data class CloudSyncRequest(
    val localState: CloudSyncLibraryPayload,
)

@Serializable
data class CloudSyncResponse(
    val ok: Boolean = false,
    val lastSyncMs: Long = 0L,
    val state: CloudSyncLibraryPayload = CloudSyncLibraryPayload(),
)

@Serializable
data class ConnectDeviceIdentityUpdate(
    val name: String,
    val deviceType: String = "android",
)

@Serializable
data class ConnectDeviceInfo(
    val deviceId: String = "",
    val name: String = "",
    val deviceType: String = "mobile",
    val ip: String = "",
    val port: Int = 17420,
    val isPlaying: Boolean = false,
    val nowPlayingTitle: String = "",
    val nowPlayingArtist: String = "",
    val pairingRequired: Boolean = false,
    val accountHash: String = "",
    val allowLanGuests: Boolean = false,
)

@Serializable
data class ConnectPeerDevice(
    val deviceId: String = "",
    val name: String = "",
    val deviceType: String = "",
    val ip: String = "",
    val port: Int = 17420,
    val isPlaying: Boolean = false,
    val nowPlayingTitle: String = "",
    val nowPlayingArtist: String = "",
    val manual: Boolean = false,
    val lastSeenMs: Long = 0L,
    val pairingRequired: Boolean = false,
    val paired: Boolean = false,
    val viaCloud: Boolean = false,
    val accountHash: String = "",
)

@Serializable
data class ConnectPairingUpdate(
    val enabled: Boolean? = null,
    val regenerate: Boolean? = null,
    val allowLanGuests: Boolean? = null,
)

@Serializable
data class ConnectPairingStatus(
    val enabled: Boolean = false,
    val pin: String = "",
    val allowLanGuests: Boolean = false,
)

@Serializable
data class ConnectPeersResponse(
    val self: ConnectDeviceInfo? = null,
    val peers: List<ConnectPeerDevice> = emptyList(),
    val found: Int = 0,
)

@Serializable
data class ConnectManualPeerRequest(
    val host: String,
    val port: Int? = null,
    val pin: String? = null,
)

@Serializable
data class ConnectTransferRequest(
    val targetPeerId: String,
)

@Serializable
data class ConnectPeerPinRequest(
    val peerId: String,
    val pin: String,
)

@Serializable
data class ConnectOkResponse(
    val ok: Boolean = false,
    val detail: String = "",
)

@Serializable
data class ConnectPlaybackSnapshot(
    val queue: List<Track> = emptyList(),
    val activeIndex: Int = -1,
    val isPlaying: Boolean = false,
    val currentTime: Double = 0.0,
    val duration: Double = 0.0,
    val volume: Double = 0.85,
    val shuffle: Boolean = false,
    val repeat: String = "off",
    val quality: String = "high",
    val queueMode: String = "radio",
    val updatedAtMs: Long = 0L,
)

@Serializable
data class ConnectRemoteCommand(
    val action: String = "",
    val position: Double? = null,
    val volume: Double? = null,
    val index: Int? = null,
    val track: Track? = null,
    val tracks: List<Track>? = null,
    val startIndex: Int? = null,
    val shuffle: Boolean? = null,
    val repeat: String? = null,
    val quality: String? = null,
    val snapshot: ConnectPlaybackSnapshot? = null,
)

@Serializable
data class ConnectSequencedCommand(
    val seq: Long = 0L,
    val command: ConnectRemoteCommand = ConnectRemoteCommand(),
)

@Serializable
data class ConnectCommandsResponse(
    val latestSeq: Long = 0L,
    val commands: List<ConnectSequencedCommand> = emptyList(),
)

enum class AppTab(val label: String) {
    HOME("Home"),
    EXPLORE("Explore"),
    LIBRARY("Library"),
    SEARCH("Search"),
}

enum class AudioQuality(val apiValue: String, val label: String) {
    LOW("low", "Low"),
    MEDIUM("medium", "Std"),
    HIGH("high", "High"),
}

enum class LyricsSource(
    val apiValue: String,
    val label: String,
    val subtitle: String,
    val badge: String,
) {
    AUTO("auto", "Auto", "Best match across all sources", "AUTO"),
    BETTER_LYRICS("karaoke-ttml", "BetterLyrics", "Word-synced Apple TTML", "KARAOKE"),
    LYRICS_PLUS("lyricsplus", "LyricsPlus", "Word-synced multi-source", "KARAOKE"),
    LRCLIB("lrclib", "LRCLIB", "Line-synced LRC & plain", "SYNCED"),
    NETEASE("netease", "NetEase", "Global & Asian LRC catalog", "SYNCED"),
    KUGOU("kugou", "Kugou", "Synced LRC · strong Hindi/Asia", "SYNCED"),
    LYRICS_OVH("lyricsovh", "Lyrics.ovh", "Unsynced plain text fallback", "PLAIN"),
    ;

    companion object {
        fun fromId(raw: String?): LyricsSource =
            entries.firstOrNull { it.apiValue.equals(raw, ignoreCase = true) } ?: AUTO
    }
}

enum class RepeatMode { OFF, ALL, ONE }

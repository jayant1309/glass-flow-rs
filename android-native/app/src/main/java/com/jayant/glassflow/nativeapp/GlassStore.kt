package com.jayant.glassflow.nativeapp

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID

class GlassStore(context: Context) {
    companion object {
        val CURATED_SPOTIFY_PLAYLIST_IDS = setOf(
            "37i9dQZF1DXcBWIGoYBM5M",
            "37i9dQZEVXbMDoHDwVN2tF",
            "37i9dQZF1DX4WYpdgoIcn6",
            "37i9dQZF1DX0XUsuxWHRQd",
            "37i9dQZF1DWWQRwui0ExPn",
            "37i9dQZF1DX4dyzvuaRJ0n",
            "37i9dQZF1DX4JAvHpjipBk",
            "37i9dQZF1DX4o1oenSJRJd",
        )
    }

    private val file = File(context.filesDir, "glass_native_state.json")
    private val json = Json { ignoreUnknownKeys = true; prettyPrint = false }

    private val _state = MutableStateFlow(loadSync())
    val state: StateFlow<GlassStoreSnapshot> = _state.asStateFlow()

    private fun loadSync(): GlassStoreSnapshot {
        return try {
            if (!file.exists()) return GlassStoreSnapshot()
            val loaded = json.decodeFromString<GlassStoreSnapshot>(file.readText())
            loaded.copy(
                spotifyPlaylists = loaded.spotifyPlaylists.filterNot { it.id in CURATED_SPOTIFY_PLAYLIST_IDS },
                savedSpotifyPlaylistIds = loaded.savedSpotifyPlaylistIds.filterNot { it in CURATED_SPOTIFY_PLAYLIST_IDS },
            )
        } catch (_: Throwable) {
            GlassStoreSnapshot()
        }
    }

    private suspend fun persist(next: GlassStoreSnapshot, bumpSyncTs: Boolean = true) {
        val stamped = if (bumpSyncTs) next.copy(libraryUpdatedAtMs = System.currentTimeMillis()) else next
        _state.value = stamped
        withContext(Dispatchers.IO) {
            try {
                file.writeText(json.encodeToString(stamped))
            } catch (_: Throwable) {
                // Ignore disk write error
            }
        }
    }

    fun buildCloudPayload(): CloudSyncLibraryPayload {
        val s = _state.value
        return CloudSyncLibraryPayload(
            updatedAtMs = s.libraryUpdatedAtMs,
            likedTracks = s.likedTracks,
            recentTracks = s.recentTracks,
            customPlaylists = s.customPlaylists,
            spotifyPlaylists = s.spotifyPlaylists.filterNot { it.id in CURATED_SPOTIFY_PLAYLIST_IDS },
            tasteArtists = s.tasteArtists,
            themeId = s.themeId,
            quality = s.quality,
            eqEnabled = s.eqEnabled,
            eqPreset = s.eqPreset,
            eqBandsDb = s.eqBandsDb,
        )
    }

    suspend fun applyCloudState(merged: CloudSyncLibraryPayload) {
        val cur = _state.value
        val nextEqBands = merged.eqBandsDb?.takeIf { it.size == 10 } ?: cur.eqBandsDb
        val nextEqEnabled = merged.eqEnabled ?: cur.eqEnabled
        val nextEqPreset = merged.eqPreset ?: cur.eqPreset
        AudioEqBus.update(nextEqEnabled, nextEqBands)
        val mergedSpotify = merged.spotifyPlaylists.filterNot { it.id in CURATED_SPOTIFY_PLAYLIST_IDS }
        val localSpotify = cur.spotifyPlaylists.filterNot { it.id in CURATED_SPOTIFY_PLAYLIST_IDS }
        persist(
            cur.copy(
                libraryUpdatedAtMs = merged.updatedAtMs.coerceAtLeast(cur.libraryUpdatedAtMs),
                likedTracks = merged.likedTracks,
                recentTracks = merged.recentTracks,
                customPlaylists = merged.customPlaylists,
                spotifyPlaylists = mergedSpotify.ifEmpty { localSpotify },
                savedSpotifyPlaylistIds = (
                    cur.savedSpotifyPlaylistIds + mergedSpotify.mapNotNull { it.id.takeIf(String::isNotBlank) }
                    ).filterNot { it in CURATED_SPOTIFY_PLAYLIST_IDS }.distinct(),
                tasteArtists = merged.tasteArtists,
                themeId = merged.themeId?.takeIf { it.isNotBlank() } ?: cur.themeId,
                quality = merged.quality?.takeIf { it.isNotBlank() } ?: cur.quality,
                eqEnabled = nextEqEnabled,
                eqPreset = nextEqPreset,
                eqBandsDb = nextEqBands,
            ),
            bumpSyncTs = false,
        )
    }

    suspend fun setTheme(themeId: String) = persist(_state.value.copy(themeId = themeId))

    suspend fun setQuality(quality: AudioQuality) = persist(_state.value.copy(quality = quality.apiValue))

    suspend fun setLyricsSource(source: String) =
        persist(_state.value.copy(lyricsSource = LyricsSource.fromId(source).apiValue))

    suspend fun saveEq(enabled: Boolean, preset: String, bandsDb: List<Float>) {
        val norm = List(10) { i -> (bandsDb.getOrNull(i) ?: 0f).coerceIn(-12f, 12f) }
        AudioEqBus.update(enabled, norm)
        persist(_state.value.copy(eqEnabled = enabled, eqPreset = preset, eqBandsDb = norm))
    }

    suspend fun addOfflineTrack(track: Track) {
        val cur = _state.value.offlineTracks.filterNot { it.stableKey == track.stableKey || (!track.id.isNullOrBlank() && it.id == track.id) }
        persist(_state.value.copy(offlineTracks = listOf(track) + cur))
    }

    suspend fun removeOfflineTrack(track: Track) {
        val next = _state.value.offlineTracks.filterNot { it.stableKey == track.stableKey || (!track.id.isNullOrBlank() && it.id == track.id) }
        persist(_state.value.copy(offlineTracks = next))
    }

    suspend fun clearOfflineTracks() = persist(_state.value.copy(offlineTracks = emptyList()))

    fun isLiked(track: Track?): Boolean {
        if (track == null) return false
        return _state.value.likedTracks.any { it.stableKey == track.stableKey }
    }

    suspend fun toggleLike(track: Track): Boolean {
        val cur = _state.value.likedTracks
        val exists = cur.any { it.stableKey == track.stableKey }
        val next = if (exists) {
            cur.filterNot { it.stableKey == track.stableKey }
        } else {
            listOf(track) + cur
        }
        persist(_state.value.copy(likedTracks = next))
        return !exists
    }

    suspend fun recordRecent(track: Track) {
        val deduped = _state.value.recentTracks.filterNot { it.stableKey == track.stableKey }
        persist(_state.value.copy(recentTracks = (listOf(track) + deduped).take(40)))
    }

    suspend fun clearRecent() = persist(_state.value.copy(recentTracks = emptyList()))

    suspend fun toggleTasteArtist(name: String) {
        val clean = name.trim()
        if (clean.isEmpty()) return
        val cur = _state.value.tasteArtists
        val exists = cur.any { it.equals(clean, ignoreCase = true) }
        val next = if (exists) cur.filterNot { it.equals(clean, ignoreCase = true) } else cur + clean
        persist(_state.value.copy(tasteArtists = next))
    }

    suspend fun createPlaylist(name: String): CustomPlaylist {
        val pl = CustomPlaylist(id = UUID.randomUUID().toString(), name = name.trim().ifEmpty { "My Playlist" })
        persist(_state.value.copy(customPlaylists = listOf(pl) + _state.value.customPlaylists))
        return pl
    }

    suspend fun addTrackToPlaylist(playlistId: String, track: Track) {
        val next = _state.value.customPlaylists.map { pl ->
            if (pl.id != playlistId) pl
            else {
                val tracks = if (pl.tracks.any { it.stableKey == track.stableKey }) pl.tracks else pl.tracks + track
                pl.copy(tracks = tracks, cover = pl.cover.ifBlank { track.bestArtwork })
            }
        }
        persist(_state.value.copy(customPlaylists = next))
    }

    suspend fun importPlaylist(detail: PlaylistDetail) {
        val existing = _state.value.customPlaylists.any { it.name.equals(detail.name, ignoreCase = true) && it.tracks.size == detail.tracks.size }
        if (existing) return
        val pl = CustomPlaylist(
            id = "sp-${detail.id.ifBlank { UUID.randomUUID().toString() }}",
            name = detail.name.ifBlank { "Imported Playlist" },
            tracks = detail.tracks,
            cover = detail.cover.ifBlank { detail.tracks.firstOrNull()?.bestArtwork.orEmpty() },
        )
        persist(_state.value.copy(customPlaylists = listOf(pl) + _state.value.customPlaylists))
    }

    suspend fun deletePlaylist(playlistId: String) {
        persist(_state.value.copy(customPlaylists = _state.value.customPlaylists.filterNot { it.id == playlistId }))
    }

    suspend fun saveSpotifyAuth(
        clientId: String,
        accessToken: String,
        refreshToken: String,
        expiresAtMs: Long,
    ) = persist(
        _state.value.copy(
            spotifyClientId = clientId,
            spotifyAccessToken = accessToken,
            spotifyRefreshToken = refreshToken,
            spotifyExpiresAtMs = expiresAtMs,
        )
    )

    suspend fun saveSpotifyPlaylists(items: List<PlaylistSummary>) {
        val deduped = items
            .filter { it.id.isNotBlank() && it.id !in CURATED_SPOTIFY_PLAYLIST_IDS }
            .distinctBy { it.id }
        if (deduped.isEmpty()) return
        val cur = _state.value
        val curIds = cur.spotifyPlaylists.map { it.id to it.cover }
        val nextIds = deduped.map { it.id to it.cover }
        if (curIds == nextIds && cur.spotifyPlaylists.size == deduped.size) return
        persist(
            cur.copy(
                spotifyPlaylists = deduped,
                savedSpotifyPlaylistIds = (cur.savedSpotifyPlaylistIds + deduped.map { it.id })
                    .filterNot { it in CURATED_SPOTIFY_PLAYLIST_IDS }
                    .distinct(),
            ),
        )
    }

    suspend fun clearSpotifyAuth() = persist(
        _state.value.copy(
            spotifyAccessToken = "",
            spotifyRefreshToken = "",
            spotifyExpiresAtMs = 0L,
        )
    )
}

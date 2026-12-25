package com.jayant.glassflow.nativeapp.ui

import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.jayant.glassflow.nativeapp.AppTab
import com.jayant.glassflow.nativeapp.AppUpdater
import com.jayant.glassflow.nativeapp.ArtistDetail
import com.jayant.glassflow.nativeapp.CloudStatusResponse
import com.jayant.glassflow.nativeapp.ConnectDeviceInfo
import com.jayant.glassflow.nativeapp.ConnectPeerDevice
import com.jayant.glassflow.nativeapp.ConnectPlaybackSnapshot
import com.jayant.glassflow.nativeapp.ConnectRemoteCommand
import com.jayant.glassflow.nativeapp.PlaybackUiState
import com.jayant.glassflow.nativeapp.RepeatMode
import com.jayant.glassflow.nativeapp.ExploreAlbum
import com.jayant.glassflow.nativeapp.ExploreResponse
import com.jayant.glassflow.nativeapp.GlassApi
import com.jayant.glassflow.nativeapp.GlassStore
import com.jayant.glassflow.nativeapp.OfflineCache
import com.jayant.glassflow.nativeapp.PersonalizedHomeResponse
import com.jayant.glassflow.nativeapp.PlaybackController
import com.jayant.glassflow.nativeapp.PlaylistDetail
import com.jayant.glassflow.nativeapp.RecommendHomeRequest
import com.jayant.glassflow.nativeapp.SpotifyAuth
import com.jayant.glassflow.nativeapp.TasteArtistSeed
import com.jayant.glassflow.nativeapp.TasteTrackSeed
import com.jayant.glassflow.nativeapp.UpdateInfo
import com.jayant.glassflow.nativeapp.theme.contrastOn
import com.jayant.glassflow.nativeapp.theme.rememberArtworkColors
import com.jayant.glassflow.nativeapp.theme.themeById
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun GlassFlowApp(
    serverReady: Boolean,
    store: GlassStore,
    player: PlaybackController,
    spotifyCallbackUri: Uri? = null,
    onSpotifyCallbackHandled: () -> Unit = {},
    onLightBarsChanged: (Boolean) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val haptics = rememberGlassHaptics()
    val storeState by store.state.collectAsState()
    val playback by player.state.collectAsState()

    var remotePeer by remember { mutableStateOf<ConnectPeerDevice?>(null) }
    var remoteSnapshot by remember { mutableStateOf<ConnectPlaybackSnapshot?>(null) }
    var remoteLyrics by remember { mutableStateOf<com.jayant.glassflow.nativeapp.LyricsResponse?>(null) }
    var remoteLyricsLoading by remember { mutableStateOf(false) }
    val palette = themeById(storeState.themeId)
    val displayedPlayback = remember(playback, remotePeer, remoteSnapshot, remoteLyrics, remoteLyricsLoading) {
        val rp = remotePeer
        val rs = remoteSnapshot
        if (rp != null && rs != null) {
            PlaybackUiState(
                queue = rs.queue,
                activeIndex = rs.activeIndex.coerceIn(-1, rs.queue.lastIndex),
                isPlaying = rs.isPlaying,
                isLoading = false,
                positionMs = (rs.currentTime * 1000.0).toLong().coerceAtLeast(0L),
                durationMs = (rs.duration * 1000.0).toLong().coerceAtLeast(0L),
                quality = com.jayant.glassflow.nativeapp.AudioQuality.entries
                    .firstOrNull { it.apiValue == rs.quality.lowercase() } ?: playback.quality,
                codecLabel = "On ${rp.name}",
                shuffle = rs.shuffle,
                repeat = when (rs.repeat.lowercase()) {
                    "all" -> RepeatMode.ALL
                    "one" -> RepeatMode.ONE
                    else -> RepeatMode.OFF
                },
                lyrics = remoteLyrics,
                lyricsLoading = remoteLyricsLoading,
            )
        } else {
            playback
        }
    }
    val artworkColors = rememberArtworkColors(displayedPlayback.activeTrack?.bestArtwork, palette.defaultAccent, palette.isLight)
    val accent = artworkColors.primary

    LaunchedEffect(palette.isLight) {
        onLightBarsChanged(palette.isLight)
    }

    var currentTab by remember { mutableStateOf(AppTab.HOME) }
    var playerExpanded by remember { mutableStateOf(false) }
    var lyricsOpen by remember { mutableStateOf(false) }
    var queueOpen by remember { mutableStateOf(false) }
    var moreOpen by remember { mutableStateOf(false) }
    var eqOpen by remember { mutableStateOf(false) }
    var sleepTimerOpen by remember { mutableStateOf(false) }
    var downloadingOfflineId by remember { mutableStateOf<String?>(null) }
    var offlineBytes by remember { mutableStateOf(OfflineCache.totalBytes(context)) }
    var addPlaylistOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var cdMode by remember { mutableStateOf(false) }
    var visualizerOn by remember { mutableStateOf(true) }
    var detailSheet by remember { mutableStateOf<PlaylistDetail?>(null) }
    var artistSheet by remember { mutableStateOf<ArtistDetail?>(null) }
    var devicesOpen by remember { mutableStateOf(false) }
    var connectSelf by remember { mutableStateOf<ConnectDeviceInfo?>(null) }
    var connectPeers by remember { mutableStateOf<List<ConnectPeerDevice>>(emptyList()) }
    var connectScanning by remember { mutableStateOf(false) }
    var connectStatus by remember { mutableStateOf<String?>(null) }
    var cloudStatus by remember { mutableStateOf<CloudStatusResponse?>(null) }
    var cloudSyncing by remember { mutableStateOf(false) }
    var cloudMessage by remember { mutableStateOf<String?>(null) }
    var pairingPromptPeer by remember { mutableStateOf<ConnectPeerDevice?>(null) }
    var pairingPendingAction by remember { mutableStateOf("control") }

    var homeData by remember { mutableStateOf<PersonalizedHomeResponse?>(null) }
    var homeLoading by remember { mutableStateOf(false) }
    var exploreData by remember { mutableStateOf<ExploreResponse?>(null) }
    var exploreLoading by remember { mutableStateOf(false) }
    var updateInfo by remember { mutableStateOf<UpdateInfo?>(null) }
    var checkingUpdate by remember { mutableStateOf(false) }
    var downloadingUpdate by remember { mutableStateOf(false) }
    var downloadProgress by remember { mutableFloatStateOf(0f) }
    var toast by remember { mutableStateOf<String?>(null) }

    var dismissDragPx by remember { mutableFloatStateOf(0f) }

    fun showToast(msg: String) {
        toast = msg
        scope.launch {
            delay(2600L)
            if (toast == msg) toast = null
        }
    }

    fun loadHome(refreshSeed: Long = 0L) {
        scope.launch {
            homeLoading = true
            try {
                GlassApi.spotifyToken = SpotifyAuth.ensureFreshToken(store)
                // Derive artist + track seeds from Liked & Recently Played so Home
                // always builds Because You Listened, Top Picks, and Made For You even
                // before the user manually opens Tune Taste.
                val artistWeights = linkedMapOf<String, Double>()
                storeState.tasteArtists.forEach { name ->
                    val clean = name.trim()
                    if (clean.isNotEmpty()) artistWeights[clean] = 2.0
                }
                if (artistWeights.size < 4) {
                    storeState.likedTracks.take(16).forEach { tr ->
                        val primary = tr.artist.split(",", "&", "feat.", "ft.").firstOrNull()?.trim().orEmpty()
                        if (primary.isNotEmpty()) {
                            artistWeights[primary] = maxOf(artistWeights[primary] ?: 0.0, 1.4)
                        }
                    }
                    storeState.recentTracks.take(16).forEach { tr ->
                        val primary = tr.artist.split(",", "&", "feat.", "ft.").firstOrNull()?.trim().orEmpty()
                        if (primary.isNotEmpty()) {
                            artistWeights[primary] = maxOf(artistWeights[primary] ?: 0.0, 1.1)
                        }
                    }
                }
                // Cold-start fallback when user has zero taste seeds and zero listening history
                if (artistWeights.isEmpty()) {
                    listOf("Billie Eilish", "The Weeknd", "Arctic Monkeys", "Tame Impala").forEach {
                        artistWeights[it] = 0.8
                    }
                }
                val trackSeeds = (storeState.likedTracks.take(12) + storeState.recentTracks.take(12))
                    .distinctBy { it.stableKey }
                    .take(16)
                    .map { tr ->
                        TasteTrackSeed(
                            id = tr.id,
                            title = tr.title,
                            artist = tr.artist,
                            duration = tr.duration,
                            weight = 1.2,
                        )
                    }
                val loadedHome = GlassApi.recommendHome(
                    RecommendHomeRequest(
                        artistSeeds = artistWeights.entries.take(8).map { TasteArtistSeed(it.key, it.value) },
                        trackSeeds = trackSeeds,
                        recentKeys = storeState.recentTracks.take(20).map { it.stableKey },
                        likedKeys = storeState.likedTracks.take(40).map { it.stableKey },
                        savedPlaylists = storeState.savedSpotifyPlaylistIds,
                        refreshSeed = refreshSeed,
                    )
                )
                homeData = loadedHome
                val fetchedSp = (
                    loadedHome.personal?.playlists.orEmpty() +
                        loadedHome.savedPlaylists
                    )
                    .filter {
                        it.id.isNotBlank() &&
                            it.id !in GlassStore.CURATED_SPOTIFY_PLAYLIST_IDS &&
                            it.source.lowercase().contains("spotify")
                    }
                    .distinctBy { it.id }
                if (fetchedSp.isNotEmpty()) {
                    store.saveSpotifyPlaylists(fetchedSp)
                }
            } catch (_: Throwable) {
                // Retry silently
            }
            homeLoading = false
        }
    }

    fun loadExplore(force: Boolean = false) {
        scope.launch {
            exploreLoading = true
            try {
                exploreData = GlassApi.explore(force)
            } catch (_: Throwable) {
                // Ignore
            }
            exploreLoading = false
        }
    }

    fun openAlbum(album: ExploreAlbum) {
        scope.launch {
            try {
                detailSheet = GlassApi.albumDetail(album.id)
            } catch (_: Throwable) {
                showToast("Could not load album")
            }
        }
    }

    fun openArtist(name: String, id: String? = null) {
        val clean = name.split(",", "&", "feat.", "ft.").firstOrNull()?.trim().orEmpty()
        if (clean.isEmpty()) return
        scope.launch {
            try {
                artistSheet = GlassApi.artistDetail(clean, id)
            } catch (_: Throwable) {
                showToast("Could not load artist")
            }
        }
    }

    fun refreshConnectPeers(runScan: Boolean = false) {
        scope.launch {
            connectScanning = runScan
            connectStatus = if (runScan) "Scanning local Wi-Fi…" else null
            try {
                val res = if (runScan) GlassApi.connectScan() else GlassApi.connectPeers()
                connectSelf = res.self
                connectPeers = res.peers
                connectStatus = if (runScan) {
                    if (res.peers.isEmpty()) "Scan complete — no other devices found" else "Found ${res.peers.size} device(s)"
                } else null
            } catch (t: Throwable) {
                connectStatus = "Could not reach Glass Connect: ${t.message ?: "error"}"
            }
            connectScanning = false
        }
    }

    LaunchedEffect(spotifyCallbackUri, serverReady) {
        val uri = spotifyCallbackUri ?: return@LaunchedEffect
        if (!serverReady) return@LaunchedEffect
        val res = SpotifyAuth.handleCallback(context, uri, store)
        onSpotifyCallbackHandled()
        res.fold(
            onSuccess = { msg ->
                showToast(msg)
                GlassApi.spotifyToken = SpotifyAuth.ensureFreshToken(store)
                loadHome(System.currentTimeMillis())
            },
            onFailure = { showToast(it.message ?: "Spotify login failed") },
        )
    }

    fun checkForUpdates(silent: Boolean = false) {
        if (checkingUpdate || downloadingUpdate) return
        scope.launch {
            checkingUpdate = true
            val info = AppUpdater.checkForUpdate()
            updateInfo = info
            checkingUpdate = false
            if (info.updateAvailable) {
                showToast("Update ${info.latestVersion} available in Settings")
            } else if (!silent) {
                showToast(info.message)
            }
        }
    }

    fun runCloudSync(silent: Boolean = false) {
        if (cloudSyncing) return
        scope.launch {
            cloudSyncing = true
            try {
                val res = GlassApi.cloudSync(store.buildCloudPayload())
                store.applyCloudState(res.state)
                cloudStatus = cloudStatus?.copy(lastSyncMs = res.lastSyncMs) ?: GlassApi.cloudStatus()
                cloudMessage = "Synced just now"
                if (!silent) showToast("Library synced")
            } catch (t: Throwable) {
                cloudMessage = t.message ?: "Sync failed"
                if (!silent) showToast("Sync failed")
            }
            cloudSyncing = false
        }
    }

    LaunchedEffect(serverReady) {
        if (serverReady) {
            val sysName = try {
                val g = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
                    Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.trim()
                } else null
                when {
                    !g.isNullOrBlank() && !g.equals("android", ignoreCase = true) -> g
                    Build.MODEL.isNotBlank() -> {
                        val mfg = Build.MANUFACTURER.orEmpty().trim()
                        val model = Build.MODEL.trim()
                        if (model.startsWith(mfg, ignoreCase = true) || mfg.isEmpty()) model
                        else "${mfg.replaceFirstChar { it.uppercase() }} $model"
                    }
                    else -> "Android Phone"
                }
            } catch (_: Throwable) {
                Build.MODEL.ifBlank { "Android Phone" }
            }
            GlassApi.connectUpdateIdentity(sysName, "android")
            try {
                val cs = GlassApi.cloudStatus()
                cloudStatus = cs
                if (cs.signedIn) runCloudSync(silent = true)
            } catch (_: Throwable) {
                // Cloud sync optional
            }
            loadHome()
            loadExplore()
            checkForUpdates(silent = true)
        }
    }

    // Debounced auto-sync when signed into Supabase and local library/prefs change
    LaunchedEffect(serverReady, cloudStatus?.signedIn, storeState.libraryUpdatedAtMs) {
        if (!serverReady || cloudStatus?.signedIn != true || storeState.libraryUpdatedAtMs == 0L) return@LaunchedEffect
        delay(4500L)
        if (storeState.libraryUpdatedAtMs > (cloudStatus?.lastSyncMs ?: 0L)) {
            runCloudSync(silent = true)
        }
    }

    // Spotify-Connect-style Remote Mode: poll active remote peer state every 1s
    LaunchedEffect(remotePeer) {
        val peer = remotePeer ?: return@LaunchedEffect
        var misses = 0
        while (true) {
            try {
                val snap = GlassApi.connectFetchPeerState(peer.deviceId)
                remoteSnapshot = snap
                misses = 0
            } catch (e: GlassApi.PairingRequiredException) {
                pairingPendingAction = "control"
                pairingPromptPeer = peer
                devicesOpen = true
                connectStatus = "${peer.name} requires a 4-digit pairing PIN"
                remotePeer = null
                remoteSnapshot = null
                break
            } catch (_: Throwable) {
                misses++
                if (misses >= 4) {
                    showToast("Lost connection to ${peer.name}")
                    remotePeer = null
                    remoteSnapshot = null
                    break
                }
            }
            delay(1000L)
        }
    }

    // Smooth local scrubber interpolation while remote peer is playing
    LaunchedEffect(remotePeer, remoteSnapshot?.isPlaying, remoteSnapshot?.updatedAtMs) {
        if (remotePeer == null || remoteSnapshot?.isPlaying != true) return@LaunchedEffect
        while (true) {
            delay(250L)
            val snap = remoteSnapshot ?: break
            if (!snap.isPlaying) break
            val next = (snap.currentTime + 0.25).coerceAtMost(snap.duration.coerceAtLeast(snap.currentTime + 0.25))
            remoteSnapshot = snap.copy(currentTime = next)
        }
    }

    // Keep lyrics synced to the active track playing on the remote peer
    val remoteActiveTrack = remember(remotePeer, remoteSnapshot?.activeIndex, remoteSnapshot?.queue) {
        if (remotePeer == null) null
        else remoteSnapshot?.let { rs -> rs.queue.getOrNull(rs.activeIndex) }
    }
    LaunchedEffect(remotePeer?.deviceId, remoteActiveTrack?.stableKey) {
        val rTrack = remoteActiveTrack
        if (remotePeer == null || rTrack == null) {
            remoteLyrics = null
            remoteLyricsLoading = false
            return@LaunchedEffect
        }
        remoteLyrics = null
        remoteLyricsLoading = true
        try {
            remoteLyrics = GlassApi.lyrics(rTrack)
        } catch (_: Throwable) {
            remoteLyrics = null
        } finally {
            remoteLyricsLoading = false
        }
    }

    fun sendRemoteOrLocal(command: ConnectRemoteCommand, localFallback: () -> Unit) {
        val rp = remotePeer
        if (rp == null) {
            localFallback()
            return
        }
        scope.launch {
            val ok = try {
                GlassApi.connectSendPeerCommand(rp.deviceId, command)
            } catch (_: GlassApi.PairingRequiredException) {
                pairingPendingAction = "control"
                pairingPromptPeer = rp
                devicesOpen = true
                connectStatus = "${rp.name} requires a 4-digit pairing PIN"
                return@launch
            } catch (_: Throwable) {
                false
            }
            if (!ok) {
                showToast("Could not reach ${rp.name}")
            } else {
                // Quick refresh so UI reflects the remote change immediately
                delay(180L)
                try {
                    remoteSnapshot = GlassApi.connectFetchPeerState(rp.deviceId)
                } catch (_: Throwable) {
                    // Next poll picks it up
                }
            }
        }
    }

    fun playTracksOrRemote(list: List<com.jayant.glassflow.nativeapp.Track>, idx: Int) {
        if (list.isEmpty()) return
        val safeIdx = idx.coerceIn(0, list.lastIndex)
        if (remotePeer != null) {
            val window = list.take(60)
            val start = safeIdx.coerceIn(0, window.lastIndex)
            sendRemoteOrLocal(
                ConnectRemoteCommand(action = "playPlaylist", tracks = window, startIndex = start)
            ) {}
        } else {
            player.playQueue(list, safeIdx)
        }
    }

    // Glass Connect: publish local playback state immediately on changes, slow heartbeat when paused
    LaunchedEffect(serverReady) {
        if (!serverReady) return@LaunchedEffect
        var lastKey = ""
        var lastPlaying = false
        var lastPosSec = -1.0
        var lastSentMs = 0L
        while (true) {
            val snap = player.buildConnectSnapshot()
            val key = snap.queue.getOrNull(snap.activeIndex)?.stableKey.orEmpty()
            val now = System.currentTimeMillis()
            val jumped = kotlin.math.abs(snap.currentTime - lastPosSec) > 1.8 && snap.isPlaying == lastPlaying
            val changed = key != lastKey || snap.isPlaying != lastPlaying || jumped
            val intervalMs = if (snap.isPlaying) 1600L else 10_000L
            if (changed || now - lastSentMs >= intervalMs) {
                GlassApi.connectPostState(snap)
                lastKey = key
                lastPlaying = snap.isPlaying
                lastPosSec = snap.currentTime
                lastSentMs = now
            }
            delay(450L)
        }
    }

    // Glass Connect: receive remote control & transferIn commands from Mac/Windows/TV
    LaunchedEffect(serverReady) {
        if (!serverReady) return@LaunchedEffect
        var sinceSeq = 0L
        var initialized = false
        while (true) {
            try {
                val res = GlassApi.connectCommands(sinceSeq)
                if (!initialized) {
                    // Baseline to latestSeq so Activity recreation never replays old pause/skip commands.
                    sinceSeq = res.latestSeq
                    initialized = true
                    delay(1200L)
                    continue
                }
                if (res.latestSeq > sinceSeq) sinceSeq = res.latestSeq
                for (entry in res.commands) {
                    val cmd = entry.command
                    if (cmd.action.isNotBlank() && remotePeer != null) {
                        remotePeer = null
                        remoteSnapshot = null
                    }
                    when (cmd.action) {
                        "transferIn" -> cmd.snapshot?.let { snap ->
                            player.applyRemoteSnapshot(snap)
                            playerExpanded = true
                            showToast("Transferred playback here")
                        }
                        "play" -> player.play()
                        "pause" -> player.pause()
                        "toggle", "togglePlay" -> player.togglePlayPause()
                        "next" -> player.skipNext()
                        "prev" -> player.skipPrevious()
                        "seek" -> cmd.position?.let { player.seekTo((it * 1000.0).toLong()) }
                        "playIndex" -> cmd.index?.let { player.playIndex(it) }
                        "playTrack" -> cmd.track?.let { player.playQueue(listOf(it), 0) }
                        "playPlaylist" -> cmd.tracks?.takeIf { it.isNotEmpty() }?.let { list ->
                            player.playQueue(list, cmd.startIndex ?: 0)
                        }
                        "removeFromQueue" -> cmd.index?.let { player.removeFromQueue(it) }
                        "setShuffle" -> {
                            val explicit = cmd.shuffle
                            if (explicit != null) player.setShuffle(explicit) else player.toggleShuffle()
                        }
                        "setRepeat" -> {
                            when (cmd.repeat?.lowercase()) {
                                "off" -> player.setRepeat(com.jayant.glassflow.nativeapp.RepeatMode.OFF)
                                "all" -> player.setRepeat(com.jayant.glassflow.nativeapp.RepeatMode.ALL)
                                "one" -> player.setRepeat(com.jayant.glassflow.nativeapp.RepeatMode.ONE)
                                else -> player.cycleRepeat()
                            }
                        }
                        "setQuality" -> cmd.quality?.let { qStr ->
                            com.jayant.glassflow.nativeapp.AudioQuality.entries
                                .firstOrNull { it.apiValue == qStr.lowercase() }
                                ?.let { player.setQuality(it) }
                        }
                    }
                }
            } catch (_: Throwable) {
                // Retry on next poll
            }
            delay(1200L)
        }
    }

    LaunchedEffect(playback.error) {
        playback.error?.let {
            showToast(it)
            player.clearError()
        }
    }

    BackHandler(enabled = eqOpen || sleepTimerOpen || settingsOpen || devicesOpen || artistSheet != null || moreOpen || queueOpen || addPlaylistOpen || detailSheet != null || lyricsOpen || playerExpanded || currentTab != AppTab.HOME) {
        when {
            detailSheet != null -> detailSheet = null
            artistSheet != null -> artistSheet = null
            devicesOpen -> devicesOpen = false
            eqOpen -> eqOpen = false
            sleepTimerOpen -> sleepTimerOpen = false
            addPlaylistOpen -> addPlaylistOpen = false
            moreOpen -> moreOpen = false
            queueOpen -> queueOpen = false
            settingsOpen -> settingsOpen = false
            lyricsOpen -> lyricsOpen = false
            playerExpanded -> playerExpanded = false
            currentTab != AppTab.HOME -> currentTab = AppTab.HOME
        }
    }

    val statusTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val expandAnim = remember { Animatable(0f) }

    LaunchedEffect(playerExpanded) {
        val target = if (playerExpanded) 1f else 0f
        expandAnim.animateTo(
            targetValue = target,
            animationSpec = spring(dampingRatio = 0.86f, stiffness = 250f),
        )
    }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val density = androidx.compose.ui.platform.LocalDensity.current
        val fullHeightPx = with(density) { maxHeight.toPx().coerceAtLeast(1f) }
        val p = (expandAnim.value - (dismissDragPx / fullHeightPx)).coerceIn(0f, 1f)
        val homeScale = 1f - 0.065f * p
        val homeAlpha = (1f - 0.72f * p).coerceIn(0f, 1f)
        val chromeAlpha = (1f - p * 2.8f).coerceIn(0f, 1f)

        // Live desktop-style breathing aurora backdrop
        AmbientAuroraBackdrop(
            palette = palette,
            colors = artworkColors,
            isPlaying = displayedPlayback.isPlaying,
            intensity = 0.85f + 0.35f * p,
        )

        if (!serverReady) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = accent)
                    Spacer(Modifier.height(14.dp))
                    Text("Starting Rust audio engine…", color = palette.textSecondary, fontSize = 14.sp)
                }
            }
            return@BoxWithConstraints
        }

        // Main Tabbed Content Layer (scales softly back with rounded corners as sheet opens)
        Column(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = homeScale
                    scaleY = homeScale
                    alpha = homeAlpha
                    if (p > 0.01f) {
                        shape = RoundedCornerShape((28f * p).dp)
                        clip = true
                    }
                }
                .padding(top = statusTop),
        ) {
            // Single-row Apple Music headers now live cleanly inside each tab screen.
            AnimatedContent(
                targetState = currentTab,
                transitionSpec = { fadeIn(spring(stiffness = Spring.StiffnessMediumLow)) togetherWith fadeOut(spring(stiffness = Spring.StiffnessMedium)) },
                label = "tabSwitch",
                modifier = Modifier.fillMaxSize(),
            ) { tab ->
                val padBottom = navBottom + 162.dp
                when (tab) {
                    AppTab.HOME -> {
                        val likedKeys = remember(storeState.likedTracks) {
                            storeState.likedTracks.map { it.stableKey }.toSet()
                        }
                        HomeScreen(
                            home = homeData,
                            likedKeys = likedKeys,
                            tasteArtists = storeState.tasteArtists,
                            loading = homeLoading,
                            palette = palette,
                            accent = accent,
                            activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                            isPlaying = displayedPlayback.isPlaying,
                            contentBottomPad = padBottom,
                            onRefresh = { loadHome(System.currentTimeMillis()) },
                            onOpenDevices = {
                                devicesOpen = true
                                refreshConnectPeers(runScan = true)
                            },
                            onOpenSettings = { settingsOpen = true },
                            onToggleTasteArtist = { name ->
                                haptics.tick()
                                scope.launch {
                                    store.toggleTasteArtist(name)
                                    loadHome(System.currentTimeMillis())
                                }
                            },
                            onPlayTracks = { list, idx ->
                                haptics.tap()
                                playTracksOrRemote(list, idx)
                            },
                            onPlayAndExpand = { list, idx ->
                                haptics.tap()
                                val picked = list.getOrNull(idx)
                                val alreadyActive = picked != null && picked.stableKey == displayedPlayback.activeTrack?.stableKey
                                if (alreadyActive) {
                                    if (!displayedPlayback.isPlaying) {
                                        sendRemoteOrLocal(ConnectRemoteCommand(action = "play")) {
                                            player.togglePlayPause()
                                        }
                                    }
                                } else {
                                    playTracksOrRemote(list, idx)
                                }
                                playerExpanded = true
                            },
                            onTogglePlayPause = {
                                haptics.tap()
                                sendRemoteOrLocal(ConnectRemoteCommand(action = "toggle")) {
                                    player.togglePlayPause()
                                }
                            },
                            onToggleLike = { track ->
                                if (store.isLiked(track)) haptics.tick() else haptics.confirm()
                                scope.launch { store.toggleLike(track) }
                            },
                            onOpenAlbum = ::openAlbum,
                            onOpenMix = { detailSheet = it },
                            onOpenArtist = ::openArtist,
                        )
                    }
                    AppTab.EXPLORE -> ExploreScreen(
                        explore = exploreData,
                        loading = exploreLoading,
                        palette = palette,
                        accent = accent,
                        activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                        isPlaying = displayedPlayback.isPlaying,
                        contentBottomPad = padBottom,
                        onRefresh = { loadExplore(true) },
                        onOpenDevices = {
                            devicesOpen = true
                            refreshConnectPeers(runScan = true)
                        },
                        onOpenSettings = { settingsOpen = true },
                        onOpenAlbum = ::openAlbum,
                        onPlayTracks = { list, idx -> playTracksOrRemote(list, idx) },
                    )
                    AppTab.LIBRARY -> LibraryScreen(
                        likedTracks = storeState.likedTracks,
                        recentTracks = storeState.recentTracks,
                        offlineTracks = storeState.offlineTracks,
                        offlineSizeMb = String.format("%.1f MB saved offline", offlineBytes / (1024f * 1024f)),
                        playlists = storeState.customPlaylists,
                        spotifyPlaylists = (
                            homeData?.personal?.playlists.orEmpty() +
                                homeData?.savedPlaylists.orEmpty() +
                                storeState.spotifyPlaylists
                            )
                            .filter { it.id.isNotBlank() && it.id !in GlassStore.CURATED_SPOTIFY_PLAYLIST_IDS }
                            .distinctBy { it.id },
                        palette = palette,
                        accent = accent,
                        activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                        isPlaying = displayedPlayback.isPlaying,
                        contentBottomPad = padBottom,
                        onOpenSettings = { settingsOpen = true },
                        onPlayTracks = { list, idx -> playTracksOrRemote(list, idx) },
                        onOpenPlaylist = { pl ->
                            detailSheet = PlaylistDetail(id = pl.id, name = pl.name, subtitle = "${pl.tracks.size} songs", cover = pl.cover, tracks = pl.tracks)
                        },
                        onOpenSpotifyPlaylist = { sp ->
                            scope.launch {
                                try {
                                    GlassApi.spotifyToken = SpotifyAuth.ensureFreshToken(store)
                                    detailSheet = GlassApi.spotifyPlaylist(sp.url.ifBlank { sp.id })
                                } catch (_: Throwable) {
                                    showToast("Could not load Spotify playlist")
                                }
                            }
                        },
                        onCreatePlaylist = { name -> scope.launch { store.createPlaylist(name); showToast("Playlist created") } },
                        onRemoveOffline = { tr ->
                            haptics.reject()
                            OfflineCache.remove(context, tr.id)
                            offlineBytes = OfflineCache.totalBytes(context)
                            scope.launch {
                                store.removeOfflineTrack(tr)
                                showToast("Removed offline copy")
                            }
                        },
                        onClearOffline = {
                            haptics.reject()
                            OfflineCache.clearAll(context)
                            offlineBytes = OfflineCache.totalBytes(context)
                            scope.launch {
                                store.clearOfflineTracks()
                                showToast("Offline cache cleared")
                            }
                        },
                        onImportSpotifyUrl = { url ->
                            scope.launch {
                                try {
                                    val detail = GlassApi.spotifyPlaylist(url)
                                    store.importPlaylist(detail)
                                    showToast("Imported ${detail.name}")
                                } catch (_: Throwable) {
                                    showToast("Could not import playlist")
                                }
                            }
                        },
                        onClearRecent = {
                            haptics.reject()
                            scope.launch {
                                store.clearRecent()
                                showToast("History cleared")
                            }
                        },
                    )
                    AppTab.SEARCH -> SearchScreen(
                        palette = palette,
                        accent = accent,
                        activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                        isPlaying = displayedPlayback.isPlaying,
                        contentBottomPad = padBottom,
                        onOpenSettings = { settingsOpen = true },
                        onPlayTracks = { list, idx -> playTracksOrRemote(list, idx) },
                        onOpenAlbum = ::openAlbum,
                        onOpenArtist = ::openArtist,
                    )
                }
            }
        }

        // Dock-origin expanding container: literally grows OUT of the mini-dock rect
        // (12dp inset, 64dp height, navBottom+80dp from bottom, 22dp radius) to fill the screen!
        val fullWidthDp = maxWidth
        val fullHeightDp = maxHeight
        val dockBottomOffsetDp = navBottom + 80.dp
        val dockHeightDp = 64.dp
        val dockTopDp = (fullHeightDp - dockBottomOffsetDp - dockHeightDp).coerceAtLeast(0.dp)
        val curTopDp = dockTopDp * (1f - p)
        val curHorizPadDp = 12.dp * (1f - p)
        val curHeightDp = dockHeightDp + (fullHeightDp - dockHeightDp) * p
        val curRadiusDp = 22.dp * (1f - p)
        val stageAlpha = ((p - 0.08f) / 0.50f).coerceIn(0f, 1f)
        val miniAlpha = (1f - p * 3.8f).coerceIn(0f, 1f)

        Box(
            modifier = Modifier
                .offset(x = curHorizPadDp, y = curTopDp)
                .width(fullWidthDp - curHorizPadDp * 2)
                .height(curHeightDp)
                .zIndex(30f)
                .shadow(
                    elevation = if (p < 0.99f) (18f * (1f - p * 0.4f)).dp else 0.dp,
                    shape = RoundedCornerShape(curRadiusDp),
                )
                .clip(RoundedCornerShape(curRadiusDp))
                .background(if (p < 0.04f) palette.surfaceStrong else palette.bg)
                .border(
                    width = if (p < 0.95f) (1f * (1f - p)).dp else 0.dp,
                    color = palette.border.copy(alpha = (palette.border.alpha * (1f - p)).coerceIn(0f, 1f)),
                    shape = RoundedCornerShape(curRadiusDp),
                ),
        ) {
            if (p > 0.01f || playerExpanded) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            alpha = stageAlpha
                            val s = 0.94f + 0.06f * p
                            scaleX = s
                            scaleY = s
                        },
                ) {
                    NowPlayingStage(
                        playback = displayedPlayback,
                        palette = palette,
                        artworkColors = artworkColors,
                        isLiked = store.isLiked(displayedPlayback.activeTrack),
                        lyricsOpen = lyricsOpen,
                        queueOpen = queueOpen,
                        cdMode = cdMode,
                        remoteDeviceName = remotePeer?.name,
                        statusTop = statusTop,
                        navBottom = navBottom,
                        onCollapse = {
                            dismissDragPx = 0f
                            playerExpanded = false
                            lyricsOpen = false
                        },
                        onToggleCdMode = { haptics.tick(); cdMode = !cdMode },
                        onSelectIndex = { idx ->
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "playIndex", index = idx)) {
                                player.playIndex(idx)
                            }
                        },
                        onTogglePlay = {
                            haptics.tap()
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "toggle")) {
                                player.togglePlayPause()
                            }
                        },
                        onPrev = {
                            haptics.tap()
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "prev")) {
                                player.skipPrevious()
                            }
                        },
                        onNext = {
                            haptics.tap()
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "next")) {
                                player.skipNext()
                            }
                        },
                        onSeek = { ms ->
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "seek", position = ms / 1000.0)) {
                                player.seekTo(ms)
                            }
                        },
                        onToggleLike = {
                            displayedPlayback.activeTrack?.let { tr ->
                                if (store.isLiked(tr)) haptics.tick() else haptics.confirm()
                                scope.launch { store.toggleLike(tr) }
                            }
                        },
                        onOpenAddPlaylist = { haptics.tick(); addPlaylistOpen = true },
                        onOpenMore = { haptics.tick(); moreOpen = true },
                        onToggleLyrics = { haptics.tick(); lyricsOpen = !lyricsOpen; if (lyricsOpen) queueOpen = false },
                        onOpenDevices = {
                            haptics.tick()
                            devicesOpen = true
                            refreshConnectPeers(runScan = true)
                        },
                        onToggleQueue = { haptics.tick(); queueOpen = !queueOpen },
                        onOpenArtist = {
                            displayedPlayback.activeTrack?.artist?.let { openArtist(it) }
                        },
                        onToggleShuffle = {
                            haptics.tick()
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "setShuffle", shuffle = !displayedPlayback.shuffle)) {
                                player.toggleShuffle()
                            }
                        },
                        onCycleRepeat = {
                            haptics.tick()
                            val nextRepeat = when (displayedPlayback.repeat) {
                                RepeatMode.OFF -> "all"
                                RepeatMode.ALL -> "one"
                                RepeatMode.ONE -> "off"
                            }
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "setRepeat", repeat = nextRepeat)) {
                                player.cycleRepeat()
                            }
                        },
                        onSelectQuality = { q ->
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "setQuality", quality = q.apiValue)) {
                                player.setQuality(q)
                            }
                        },
                        remoteVolume = if (remotePeer != null) (remoteSnapshot?.volume?.toFloat() ?: 0.85f) else null,
                        onSetRemoteVolume = { vol ->
                            sendRemoteOrLocal(ConnectRemoteCommand(action = "setVolume", volume = vol.toDouble())) {}
                        },
                        onPullDragDelta = { dy ->
                            dismissDragPx = (dismissDragPx + dy).coerceIn(0f, fullHeightPx)
                        },
                        onPullRelease = { shouldDismiss ->
                            val releaseP = (expandAnim.value - (dismissDragPx / fullHeightPx)).coerceIn(0f, 1f)
                            val dismiss = shouldDismiss || releaseP < 0.72f
                            if (dismiss) haptics.tick()
                            scope.launch {
                                expandAnim.snapTo(releaseP)
                                dismissDragPx = 0f
                                if (dismiss) {
                                    playerExpanded = false
                                    lyricsOpen = false
                                }
                                expandAnim.animateTo(
                                    targetValue = if (dismiss) 0f else 1f,
                                    animationSpec = spring(dampingRatio = 0.86f, stiffness = 260f),
                                )
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }

            if (miniAlpha > 0.01f) {
                GlassDock(
                    playback = displayedPlayback,
                    palette = palette,
                    accent = accent,
                    isExpanded = false,
                    isLiked = store.isLiked(displayedPlayback.activeTrack),
                    lyricsOpen = false,
                    queueOpen = false,
                    onExpand = { haptics.tap(); playerExpanded = true },
                    onCollapse = { haptics.tick(); playerExpanded = false; lyricsOpen = false },
                    onTogglePlay = {
                        haptics.tap()
                        sendRemoteOrLocal(ConnectRemoteCommand(action = "toggle")) {
                            player.togglePlayPause()
                        }
                    },
                    onPrev = {
                        haptics.tap()
                        sendRemoteOrLocal(ConnectRemoteCommand(action = "prev")) {
                            player.skipPrevious()
                        }
                    },
                    onNext = {
                        haptics.tap()
                        sendRemoteOrLocal(ConnectRemoteCommand(action = "next")) {
                            player.skipNext()
                        }
                    },
                    onSeek = { ms ->
                        sendRemoteOrLocal(ConnectRemoteCommand(action = "seek", position = ms / 1000.0)) {
                            player.seekTo(ms)
                        }
                    },
                    onToggleLike = {
                        displayedPlayback.activeTrack?.let { tr -> scope.launch { store.toggleLike(tr) } }
                    },
                    onOpenAddPlaylist = { addPlaylistOpen = true },
                    onToggleLyrics = { lyricsOpen = true; playerExpanded = true },
                    onToggleQueue = { queueOpen = true },
                    onOpenDevices = {
                        devicesOpen = true
                        refreshConnectPeers(runScan = true)
                    },
                    onOpenArtist = {
                        displayedPlayback.activeTrack?.artist?.let { openArtist(it) }
                    },
                    onOpenMore = { moreOpen = true },
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.Center)
                        .graphicsLayer { alpha = miniAlpha },
                )
            }
        }

        // Floating iOS 26-style Liquid Glass 4-Tab Pill Navigation
        if (chromeAlpha > 0.01f) {
            LiquidGlassTabBar(
                currentTab = currentTab,
                palette = palette,
                accent = accent,
                haptics = haptics,
                onSelectTab = { currentTab = it },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(start = 12.dp, end = 12.dp, bottom = navBottom + 10.dp)
                    .graphicsLayer {
                        alpha = chromeAlpha
                        translationY = p * with(density) { 56.dp.toPx() }
                    }
                    .zIndex(25f),
            )
        }

        // Toast Pill
        AnimatedVisibility(
            visible = toast != null,
            enter = fadeIn() + slideInVertically { -it },
            exit = fadeOut() + slideOutVertically { -it },
            modifier = Modifier.align(Alignment.TopCenter).padding(top = statusTop + 64.dp).zIndex(60f),
        ) {
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(palette.surfaceStrong)
                    .border(1.dp, palette.border, CircleShape)
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Text(toast.orEmpty(), color = palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }

        // Native Modal Sheets
        if (queueOpen) {
            QueueBottomSheet(
                playback = displayedPlayback,
                palette = palette,
                accent = accent,
                onDismiss = { queueOpen = false },
                onJump = { idx ->
                    haptics.tap()
                    sendRemoteOrLocal(ConnectRemoteCommand(action = "playIndex", index = idx)) {
                        player.playIndex(idx)
                    }
                    queueOpen = false
                },
                onRemove = { idx ->
                    haptics.reject()
                    sendRemoteOrLocal(ConnectRemoteCommand(action = "removeFromQueue", index = idx)) {
                        player.removeFromQueue(idx)
                    }
                },
                onClearUpcoming = {
                    if (remotePeer == null) {
                        haptics.reject()
                        player.clearUpcoming()
                    } else showToast("Clear queue on ${remotePeer?.name}")
                },
            )
        }
        if (moreOpen) {
            val activeTr = displayedPlayback.activeTrack
            val isSavedOffline = activeTr != null && (OfflineCache.isCached(context, activeTr) || storeState.offlineTracks.any { it.stableKey == activeTr.stableKey })
            val sleepMs = playback.sleepRemainingMs
            val sleepLabel = when {
                playback.sleepEndOfTrack -> "End of track"
                sleepMs != null && sleepMs > 0L -> formatSleepRemaining(sleepMs)
                else -> null
            }
            MoreBottomSheet(
                playback = displayedPlayback,
                palette = palette,
                accent = accent,
                isRemote = remotePeer != null,
                remoteDeviceName = remotePeer?.name,
                isOfflineSaved = isSavedOffline,
                downloadingOffline = activeTr != null && downloadingOfflineId == activeTr.stableKey,
                eqEnabled = storeState.eqEnabled,
                eqPreset = storeState.eqPreset,
                sleepLabel = sleepLabel,
                onDismiss = { moreOpen = false },
                onToggleShuffle = {
                    haptics.tick()
                    sendRemoteOrLocal(ConnectRemoteCommand(action = "setShuffle", shuffle = !displayedPlayback.shuffle)) {
                        player.toggleShuffle()
                    }
                },
                onCycleRepeat = {
                    haptics.tick()
                    val nextRepeat = when (displayedPlayback.repeat) {
                        RepeatMode.OFF -> "all"
                        RepeatMode.ALL -> "one"
                        RepeatMode.ONE -> "off"
                    }
                    sendRemoteOrLocal(ConnectRemoteCommand(action = "setRepeat", repeat = nextRepeat)) {
                        player.cycleRepeat()
                    }
                },
                onSelectQuality = { q ->
                    sendRemoteOrLocal(ConnectRemoteCommand(action = "setQuality", quality = q.apiValue)) {
                        player.setQuality(q)
                    }
                    moreOpen = false
                },
                onAddToPlaylist = { haptics.tick(); addPlaylistOpen = true },
                onOpenArtist = {
                    displayedPlayback.activeTrack?.artist?.let { openArtist(it) }
                },
                onToggleOffline = {
                    val tr = activeTr ?: return@MoreBottomSheet
                    if (isSavedOffline) {
                        haptics.reject()
                        OfflineCache.remove(context, tr.id)
                        offlineBytes = OfflineCache.totalBytes(context)
                        scope.launch {
                            store.removeOfflineTrack(tr)
                            showToast("Removed offline copy")
                        }
                    } else {
                        haptics.confirm()
                        downloadingOfflineId = tr.stableKey
                        showToast("Saving ${tr.title} offline…")
                        scope.launch {
                            val res = OfflineCache.download(context, tr, playback.quality.apiValue)
                            downloadingOfflineId = null
                            res.fold(
                                onSuccess = { saved ->
                                    store.addOfflineTrack(saved)
                                    offlineBytes = OfflineCache.totalBytes(context)
                                    showToast("Saved offline: ${saved.title}")
                                },
                                onFailure = { err ->
                                    showToast("Offline save failed: ${err.message ?: "error"}")
                                },
                            )
                        }
                    }
                },
                onOpenEq = { haptics.tick(); eqOpen = true },
                onOpenSleepTimer = { haptics.tick(); sleepTimerOpen = true },
            )
        }
        if (eqOpen) {
            EqualizerBottomSheet(
                eqEnabled = storeState.eqEnabled,
                eqPreset = storeState.eqPreset,
                eqBandsDb = storeState.eqBandsDb,
                palette = palette,
                accent = accent,
                onDismiss = { eqOpen = false },
                onToggleEnabled = { enabled ->
                    scope.launch { store.saveEq(enabled, storeState.eqPreset, storeState.eqBandsDb) }
                },
                onSelectPreset = { name, vals ->
                    scope.launch { store.saveEq(true, name, vals.toList()) }
                },
                onChangeBand = { idx, gain ->
                    val next = storeState.eqBandsDb.toMutableList()
                    while (next.size < 10) next.add(0f)
                    next[idx] = gain
                    scope.launch { store.saveEq(true, "Custom", next) }
                },
            )
        }
        if (sleepTimerOpen) {
            SleepTimerBottomSheet(
                remainingMs = playback.sleepRemainingMs,
                endOfTrack = playback.sleepEndOfTrack,
                palette = palette,
                accent = accent,
                onDismiss = { sleepTimerOpen = false },
                onPickMinutes = { mins ->
                    player.setSleepTimerMinutes(mins)
                    showToast("Sleep timer: $mins min")
                },
                onPickEndOfTrack = {
                    player.setSleepEndOfTrack()
                    showToast("Stops after this track")
                },
                onCancel = {
                    player.cancelSleepTimer()
                    showToast("Sleep timer off")
                },
            )
        }
        if (addPlaylistOpen) {
            AddToPlaylistSheet(
                playlists = storeState.customPlaylists,
                palette = palette,
                accent = accent,
                onDismiss = { addPlaylistOpen = false },
                onPick = { plId ->
                    haptics.confirm()
                    displayedPlayback.activeTrack?.let { tr -> scope.launch { store.addTrackToPlaylist(plId, tr); showToast("Added to playlist") } }
                },
                onCreateAndAdd = { name ->
                    haptics.confirm()
                    displayedPlayback.activeTrack?.let { tr ->
                        scope.launch {
                            val pl = store.createPlaylist(name)
                            store.addTrackToPlaylist(pl.id, tr)
                            showToast("Added to ${pl.name}")
                        }
                    }
                },
            )
        }
        if (settingsOpen) {
            SettingsBottomSheet(
                currentThemeId = storeState.themeId,
                currentQuality = playback.quality,
                spotifyConnected = storeState.spotifyAccessToken.isNotBlank(),
                spotifyClientId = storeState.spotifyClientId,
                updateInfo = updateInfo,
                checkingUpdate = checkingUpdate,
                downloadingUpdate = downloadingUpdate,
                downloadProgress = downloadProgress,
                cloudStatus = cloudStatus,
                cloudSyncing = cloudSyncing,
                cloudMessage = cloudMessage,
                palette = palette,
                accent = accent,
                onDismiss = { settingsOpen = false },
                onCloudSaveConfig = { url, key ->
                    scope.launch {
                        try {
                            cloudStatus = GlassApi.cloudConfigure(url, key)
                            cloudMessage = "Server config saved"
                        } catch (t: Throwable) {
                            cloudMessage = t.message ?: "Invalid Supabase config"
                        }
                    }
                },
                onCloudLogin = { email, password ->
                    scope.launch {
                        cloudSyncing = true
                        try {
                            val res = GlassApi.cloudLogin(email, password)
                            cloudStatus = res.status
                            cloudMessage = "Signed in — syncing…"
                            cloudSyncing = false
                            runCloudSync(silent = false)
                        } catch (t: Throwable) {
                            cloudMessage = t.message ?: "Sign in failed"
                            cloudSyncing = false
                        }
                    }
                },
                onCloudSignup = { email, password ->
                    scope.launch {
                        cloudSyncing = true
                        try {
                            val res = GlassApi.cloudSignup(email, password)
                            cloudStatus = res.status
                            cloudMessage = res.message.ifBlank { "Account created" }
                            cloudSyncing = false
                            if (res.status.signedIn) runCloudSync(silent = false)
                        } catch (t: Throwable) {
                            cloudMessage = t.message ?: "Sign up failed"
                            cloudSyncing = false
                        }
                    }
                },
                onCloudSyncNow = { runCloudSync(silent = false) },
                onCloudLogout = {
                    scope.launch {
                        try {
                            cloudStatus = GlassApi.cloudLogout().status
                            cloudMessage = "Signed out"
                        } catch (t: Throwable) {
                            cloudMessage = t.message ?: "Could not sign out"
                        }
                    }
                },
                onSelectTheme = { id -> scope.launch { store.setTheme(id) } },
                onSelectQuality = { player.setQuality(it) },
                onConnectSpotify = { cid ->
                    val res = SpotifyAuth.startLogin(context, cid)
                    res.onFailure { showToast(it.message ?: "Invalid Client ID") }
                },
                onSyncSpotify = {
                    loadHome(System.currentTimeMillis())
                    showToast("Syncing Spotify…")
                },
                onDisconnectSpotify = {
                    scope.launch {
                        store.clearSpotifyAuth()
                        GlassApi.spotifyToken = null
                        loadHome(System.currentTimeMillis())
                        showToast("Spotify disconnected")
                    }
                },
                onCopyRedirect = { showToast("Copied ${SpotifyAuth.REDIRECT_URI}") },
                onCheckUpdate = { checkForUpdates(silent = false) },
                onInstallUpdate = { info ->
                    if (downloadingUpdate) return@SettingsBottomSheet
                    scope.launch {
                        downloadingUpdate = true
                        downloadProgress = 0f
                        val res = AppUpdater.downloadAndInstall(context, info) { p ->
                            scope.launch { downloadProgress = p }
                        }
                        downloadingUpdate = false
                        res.fold(
                            onSuccess = { showToast(it) },
                            onFailure = { showToast(it.message ?: "Update failed") },
                        )
                    }
                },
            )
        }
        if (devicesOpen) {
            fun startControlPeer(peer: ConnectPeerDevice) {
                if (peer.pairingRequired && !peer.paired) {
                    pairingPendingAction = "control"
                    pairingPromptPeer = peer
                    return
                }
                haptics.tap()
                player.pause()
                remotePeer = peer
                devicesOpen = false
                showToast("Controlling ${peer.name}")
                scope.launch {
                    try {
                        remoteSnapshot = GlassApi.connectFetchPeerState(peer.deviceId)
                    } catch (_: GlassApi.PairingRequiredException) {
                        remotePeer = null
                        remoteSnapshot = null
                        pairingPendingAction = "control"
                        pairingPromptPeer = peer
                        devicesOpen = true
                        connectStatus = "${peer.name} requires a 4-digit pairing PIN"
                    } catch (_: Throwable) {
                        // Poll loop retries
                    }
                }
            }

            fun startTransferPeer(peer: ConnectPeerDevice) {
                if (peer.pairingRequired && !peer.paired) {
                    pairingPendingAction = "transfer"
                    pairingPromptPeer = peer
                    return
                }
                haptics.confirm()
                scope.launch {
                    try {
                        GlassApi.connectPostState(player.buildConnectSnapshot())
                        GlassApi.connectTransfer(peer.deviceId)
                        player.pause()
                        remotePeer = peer
                        showToast("Playing on ${peer.name}")
                        devicesOpen = false
                    } catch (t: Throwable) {
                        val msg = t.message.orEmpty()
                        if (msg.contains("401") || msg.contains("PIN", ignoreCase = true)) {
                            pairingPendingAction = "transfer"
                            pairingPromptPeer = peer
                            connectStatus = "${peer.name} requires a 4-digit pairing PIN"
                        } else {
                            connectStatus = "Transfer failed: ${msg.ifBlank { "check pairing PIN" }}"
                        }
                    }
                }
            }

            fun startPullPeer(peer: ConnectPeerDevice) {
                if (peer.pairingRequired && !peer.paired) {
                    pairingPendingAction = "pull"
                    pairingPromptPeer = peer
                    return
                }
                haptics.confirm()
                scope.launch {
                    try {
                        val snap = GlassApi.connectFetchPeerState(peer.deviceId)
                        if (snap.queue.isEmpty()) {
                            connectStatus = "${peer.name} has nothing queued yet"
                        } else {
                            val paused = try {
                                GlassApi.connectSendPeerAction(peer.deviceId, "pause")
                            } catch (_: Throwable) {
                                false
                            }
                            if (!paused) {
                                connectStatus = "Pulled track (could not pause ${peer.name})"
                            }
                            remotePeer = null
                            remoteSnapshot = null
                            // Explicitly resume playback on this phone when user taps Pull Here
                            player.applyRemoteSnapshot(snap.copy(isPlaying = true))
                            playerExpanded = true
                            devicesOpen = false
                            showToast("Pulled from ${peer.name}")
                        }
                    } catch (_: GlassApi.PairingRequiredException) {
                        pairingPendingAction = "pull"
                        pairingPromptPeer = peer
                        connectStatus = "${peer.name} requires a 4-digit pairing PIN"
                    } catch (t: Throwable) {
                        connectStatus = "Pull failed: ${t.message ?: "unreachable"}"
                    }
                }
            }

            DevicesBottomSheet(
                selfInfo = connectSelf,
                peers = connectPeers,
                activeRemotePeerId = remotePeer?.deviceId,
                activeRemoteTrackTitle = remoteActiveTrack?.title,
                activeRemoteTrackArtist = remoteActiveTrack?.artist,
                pairingPromptPeer = pairingPromptPeer,
                scanning = connectScanning,
                statusMessage = connectStatus,
                palette = palette,
                accent = accent,
                onDismiss = { devicesOpen = false },
                onScan = { refreshConnectPeers(runScan = true) },
                onSelectLocal = {
                    haptics.tick()
                    remotePeer = null
                    remoteSnapshot = null
                    devicesOpen = false
                    showToast("Controlling this phone")
                },
                onControlPeer = ::startControlPeer,
                onTransfer = ::startTransferPeer,
                onPullHere = ::startPullPeer,
                onAddManualPeer = { host, port, pin ->
                    scope.launch {
                        try {
                            val added = GlassApi.connectManualPeer(host, port, pin)
                            connectStatus = "Added ${added.name}"
                            refreshConnectPeers(runScan = false)
                        } catch (t: Throwable) {
                            connectStatus = "Could not add device: ${t.message ?: "error"}"
                        }
                    }
                },
                onToggleAllowLanGuests = { allow ->
                    scope.launch {
                        try {
                            val updated = GlassApi.connectSetAllowLanGuests(allow)
                            connectSelf = connectSelf?.copy(allowLanGuests = updated.allowLanGuests)
                            connectStatus = if (updated.allowLanGuests) {
                                "Anyone on this Wi-Fi can now see & control this device"
                            } else {
                                "Restricted to devices signed into your account"
                            }
                            refreshConnectPeers(runScan = allow)
                        } catch (t: Throwable) {
                            connectStatus = "Could not update Wi-Fi privacy: ${t.message ?: "error"}"
                        }
                    }
                },
                onSubmitPairingPin = { peer, pin ->
                    scope.launch {
                        try {
                            GlassApi.connectSetPeerPin(peer.deviceId, pin)
                            val updatedPeer = peer.copy(paired = true)
                            connectPeers = connectPeers.map { if (it.deviceId == peer.deviceId) updatedPeer else it }
                            pairingPromptPeer = null
                            connectStatus = "Paired with ${peer.name}"
                            when (pairingPendingAction) {
                                "transfer" -> startTransferPeer(updatedPeer)
                                "pull" -> startPullPeer(updatedPeer)
                                else -> startControlPeer(updatedPeer)
                            }
                        } catch (t: Throwable) {
                            connectStatus = "PIN rejected: ${t.message ?: "invalid PIN"}"
                        }
                    }
                },
                onDismissPairingPrompt = { pairingPromptPeer = null },
            )
        }
        artistSheet?.let { ar ->
            ArtistDetailSheet(
                artist = ar,
                palette = palette,
                accent = accent,
                activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                isPlaying = displayedPlayback.isPlaying,
                onDismiss = { artistSheet = null },
                onPlayTracks = { list, idx -> playTracksOrRemote(list, idx); artistSheet = null },
                onOpenAlbum = { alb -> artistSheet = null; openAlbum(alb) },
                onOpenArtist = { name, id -> openArtist(name, id) },
            )
        }
        detailSheet?.let { det ->
            CollectionDetailSheet(
                detail = det,
                palette = palette,
                accent = accent,
                activeTrackKey = displayedPlayback.activeTrack?.stableKey,
                isPlaying = displayedPlayback.isPlaying,
                onDismiss = { detailSheet = null },
                onPlayTrack = { list, idx -> playTracksOrRemote(list, idx) },
                onOpenArtist = ::openArtist,
            )
        }
    }
}

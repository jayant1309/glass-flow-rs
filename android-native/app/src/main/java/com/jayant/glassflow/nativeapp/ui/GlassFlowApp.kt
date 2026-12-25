package com.jayant.glassflow.nativeapp.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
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
import com.jayant.glassflow.nativeapp.ConnectDeviceInfo
import com.jayant.glassflow.nativeapp.ConnectPeerDevice
import com.jayant.glassflow.nativeapp.ExploreAlbum
import com.jayant.glassflow.nativeapp.ExploreResponse
import com.jayant.glassflow.nativeapp.GlassApi
import com.jayant.glassflow.nativeapp.GlassStore
import com.jayant.glassflow.nativeapp.PersonalizedHomeResponse
import com.jayant.glassflow.nativeapp.PlaybackController
import com.jayant.glassflow.nativeapp.PlaylistDetail
import com.jayant.glassflow.nativeapp.RecommendHomeRequest
import com.jayant.glassflow.nativeapp.SpotifyAuth
import com.jayant.glassflow.nativeapp.TasteArtistSeed
import com.jayant.glassflow.nativeapp.TasteTrackSeed
import com.jayant.glassflow.nativeapp.UpdateInfo
import com.jayant.glassflow.nativeapp.theme.contrastOn
import com.jayant.glassflow.nativeapp.theme.rememberArtworkAccent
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
    val storeState by store.state.collectAsState()
    val playback by player.state.collectAsState()

    val palette = themeById(storeState.themeId)
    val accent = rememberArtworkAccent(playback.activeTrack?.bestArtwork, palette.defaultAccent, palette.isLight)

    LaunchedEffect(palette.isLight) {
        onLightBarsChanged(palette.isLight)
    }

    var currentTab by remember { mutableStateOf(AppTab.HOME) }
    var playerExpanded by remember { mutableStateOf(false) }
    var lyricsOpen by remember { mutableStateOf(false) }
    var queueOpen by remember { mutableStateOf(false) }
    var moreOpen by remember { mutableStateOf(false) }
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
                homeData = GlassApi.recommendHome(
                    RecommendHomeRequest(
                        artistSeeds = artistWeights.entries.take(8).map { TasteArtistSeed(it.key, it.value) },
                        trackSeeds = trackSeeds,
                        recentKeys = storeState.recentTracks.take(20).map { it.stableKey },
                        likedKeys = storeState.likedTracks.take(40).map { it.stableKey },
                        refreshSeed = refreshSeed,
                    )
                )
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

    LaunchedEffect(serverReady) {
        if (serverReady) {
            loadHome()
            loadExplore()
            checkForUpdates(silent = true)
        }
    }

    // Glass Connect: publish local playback state to LAN peers every 2s
    LaunchedEffect(serverReady) {
        if (!serverReady) return@LaunchedEffect
        while (true) {
            GlassApi.connectPostState(player.buildConnectSnapshot())
            delay(2000L)
        }
    }

    // Glass Connect: receive remote control & transferIn commands from Mac/Windows/TV
    LaunchedEffect(serverReady) {
        if (!serverReady) return@LaunchedEffect
        var sinceSeq = 0L
        while (true) {
            try {
                val res = GlassApi.connectCommands(sinceSeq)
                if (res.latestSeq > sinceSeq) sinceSeq = res.latestSeq
                for (entry in res.commands) {
                    val cmd = entry.command
                    when (cmd.action) {
                        "transferIn" -> cmd.snapshot?.let { snap ->
                            player.applyRemoteSnapshot(snap)
                            playerExpanded = true
                            showToast("Transferred playback here")
                        }
                        "play" -> player.play()
                        "pause" -> player.pause()
                        "togglePlay" -> player.togglePlayPause()
                        "next" -> player.skipNext()
                        "prev" -> player.skipPrevious()
                        "seek" -> cmd.position?.let { player.seekTo((it * 1000.0).toLong()) }
                        "playIndex" -> cmd.index?.let { player.playIndex(it) }
                        "playTrack" -> cmd.track?.let { player.playQueue(listOf(it), 0) }
                        "playPlaylist" -> cmd.tracks?.takeIf { it.isNotEmpty() }?.let { list ->
                            player.playQueue(list, cmd.startIndex ?: 0)
                        }
                        "setShuffle" -> player.toggleShuffle()
                        "setRepeat" -> player.cycleRepeat()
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

    BackHandler(enabled = settingsOpen || devicesOpen || artistSheet != null || moreOpen || queueOpen || addPlaylistOpen || detailSheet != null || lyricsOpen || playerExpanded || currentTab != AppTab.HOME) {
        when {
            detailSheet != null -> detailSheet = null
            artistSheet != null -> artistSheet = null
            devicesOpen -> devicesOpen = false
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
    val dockBottomPad by animateDpAsState(
        targetValue = if (playerExpanded) navBottom + 10.dp else navBottom + 80.dp,
        animationSpec = spring(dampingRatio = 0.80f, stiffness = 320f),
        label = "dockBottom",
    )
    val navBarAlpha by animateFloatAsState(if (playerExpanded) 0f else 1f, label = "navAlpha")

    Box(modifier = Modifier.fillMaxSize()) {
        // Live crossfading artwork aurora backdrop
        AmbientAuroraBackdrop(palette = palette, accent = accent, isPlaying = playback.isPlaying)

        if (!serverReady) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = accent)
                    Spacer(Modifier.height(14.dp))
                    Text("Starting Rust audio engine…", color = palette.textSecondary, fontSize = 14.sp)
                }
            }
            return@Box
        }

        // Main Tabbed Content Layer (Home / Explore / Library / Search)
        val homeLayerAlpha by animateFloatAsState(
            targetValue = if (playerExpanded) 0f else 1f,
            animationSpec = spring(dampingRatio = 0.85f, stiffness = 320f),
            label = "homeLayerAlpha",
        )
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = statusTop)
                .alpha(homeLayerAlpha),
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
                            activeTrackKey = playback.activeTrack?.stableKey,
                            isPlaying = playback.isPlaying,
                            contentBottomPad = padBottom,
                            onRefresh = { loadHome(System.currentTimeMillis()) },
                            onOpenDevices = {
                                devicesOpen = true
                                refreshConnectPeers(runScan = true)
                            },
                            onOpenSettings = { settingsOpen = true },
                            onToggleTasteArtist = { name ->
                                scope.launch {
                                    store.toggleTasteArtist(name)
                                    loadHome(System.currentTimeMillis())
                                }
                            },
                            onPlayTracks = { list, idx -> player.playQueue(list, idx) },
                            onPlayAndExpand = { list, idx ->
                                val picked = list.getOrNull(idx)
                                val alreadyActive = picked != null && picked.stableKey == playback.activeTrack?.stableKey
                                if (alreadyActive) {
                                    if (!playback.isPlaying) player.togglePlayPause()
                                } else {
                                    player.playQueue(list, idx)
                                }
                                playerExpanded = true
                            },
                            onTogglePlayPause = { player.togglePlayPause() },
                            onToggleLike = { track -> scope.launch { store.toggleLike(track) } },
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
                        activeTrackKey = playback.activeTrack?.stableKey,
                        isPlaying = playback.isPlaying,
                        contentBottomPad = padBottom,
                        onRefresh = { loadExplore(true) },
                        onOpenDevices = {
                            devicesOpen = true
                            refreshConnectPeers(runScan = true)
                        },
                        onOpenSettings = { settingsOpen = true },
                        onOpenAlbum = ::openAlbum,
                        onPlayTracks = { list, idx -> player.playQueue(list, idx) },
                    )
                    AppTab.LIBRARY -> LibraryScreen(
                        likedTracks = storeState.likedTracks,
                        recentTracks = storeState.recentTracks,
                        playlists = storeState.customPlaylists,
                        spotifyPlaylists = (homeData?.savedPlaylists.orEmpty() + homeData?.playlists.orEmpty()).distinctBy { it.id },
                        palette = palette,
                        accent = accent,
                        activeTrackKey = playback.activeTrack?.stableKey,
                        isPlaying = playback.isPlaying,
                        contentBottomPad = padBottom,
                        onOpenSettings = { settingsOpen = true },
                        onPlayTracks = { list, idx -> player.playQueue(list, idx) },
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
                            scope.launch {
                                store.clearRecent()
                                showToast("History cleared")
                            }
                        },
                    )
                    AppTab.SEARCH -> SearchScreen(
                        palette = palette,
                        accent = accent,
                        activeTrackKey = playback.activeTrack?.stableKey,
                        isPlaying = playback.isPlaying,
                        contentBottomPad = padBottom,
                        onOpenSettings = { settingsOpen = true },
                        onPlayTracks = { list, idx -> player.playQueue(list, idx) },
                        onOpenAlbum = ::openAlbum,
                        onOpenArtist = ::openArtist,
                    )
                }
            }
        }

        // Fullscreen Now Playing Stage (Cover Flow Carousel + Idle Tuck + Lyrics)
        AnimatedVisibility(
            visible = playerExpanded,
            enter = fadeIn() + slideInVertically(spring(dampingRatio = 0.82f, stiffness = 280f)) { it / 6 },
            exit = fadeOut() + slideOutVertically(spring(dampingRatio = 0.88f, stiffness = 320f)) { it / 6 },
            modifier = Modifier
                .fillMaxSize()
                .zIndex(20f)
                .graphicsLayer { translationY = dismissDragPx },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = statusTop + 8.dp, bottom = navBottom + 256.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // Drag handle
                Box(
                    modifier = Modifier
                        .width(42.dp)
                        .height(4.5.dp)
                        .clip(CircleShape)
                        .background(palette.textPrimary.copy(alpha = 0.34f)),
                )
                Spacer(Modifier.height(10.dp))

                // Top Stage Pills (< Browse, CD, Visualizer)
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(palette.surfaceStrong)
                            .border(0.8.dp, palette.border, CircleShape)
                            .clickable { playerExpanded = false; lyricsOpen = false }
                            .padding(horizontal = 14.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.KeyboardArrowDown, null, tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Browse", color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.weight(1f))
                    IconButton(
                        onClick = { cdMode = !cdMode },
                        modifier = Modifier
                            .size(42.dp)
                            .clip(CircleShape)
                            .background(if (cdMode) accent else palette.surfaceStrong)
                            .border(0.8.dp, palette.border, CircleShape),
                    ) {
                        Icon(Icons.Rounded.Album, "CD Mode", tint = if (cdMode) contrastOn(accent) else palette.textPrimary, modifier = Modifier.size(20.dp))
                    }
                    Spacer(Modifier.width(8.dp))
                    IconButton(
                        onClick = { visualizerOn = !visualizerOn },
                        modifier = Modifier
                            .size(42.dp)
                            .clip(CircleShape)
                            .background(if (visualizerOn) accent else palette.surfaceStrong)
                            .border(0.8.dp, palette.border, CircleShape),
                    ) {
                        Icon(Icons.Rounded.GraphicEq, "Visualizer", tint = if (visualizerOn) contrastOn(accent) else palette.textPrimary, modifier = Modifier.size(20.dp))
                    }
                }

                Spacer(Modifier.height(14.dp))

                Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    AnimatedContent(
                        targetState = lyricsOpen,
                        transitionSpec = { fadeIn() togetherWith fadeOut() },
                        label = "stageOrLyrics",
                    ) { showLyrics ->
                        if (showLyrics) {
                            LyricsPanelCard(
                                playback = playback,
                                palette = palette,
                                accent = accent,
                                onSeek = { player.seekTo(it) },
                                onClose = { lyricsOpen = false },
                                modifier = Modifier.padding(horizontal = 14.dp),
                            )
                        } else {
                            CoverFlowCarousel(
                                tracks = playback.queue,
                                activeIndex = playback.activeIndex,
                                isPlaying = playback.isPlaying,
                                cdMode = cdMode,
                                visualizerOn = visualizerOn,
                                accent = accent,
                                forceTuck = queueOpen,
                                onSelectIndex = { player.playIndex(it) },
                                onTogglePlay = { player.togglePlayPause() },
                                onDismissDrag = { dy -> dismissDragPx = dy },
                                onDismissRelease = { shouldDismiss ->
                                    dismissDragPx = 0f
                                    if (shouldDismiss) playerExpanded = false
                                },
                                onUserInteract = {},
                            )
                        }
                    }
                }
            }
        }

        // SINGLE Consistent Morphing Glass Dock shared between Home & Fullscreen!
        GlassDock(
            playback = playback,
            palette = palette,
            accent = accent,
            isExpanded = playerExpanded,
            isLiked = store.isLiked(playback.activeTrack),
            lyricsOpen = lyricsOpen,
            queueOpen = queueOpen,
            onExpand = { playerExpanded = true },
            onCollapse = { playerExpanded = false; lyricsOpen = false },
            onTogglePlay = { player.togglePlayPause() },
            onPrev = { player.skipPrevious() },
            onNext = { player.skipNext() },
            onSeek = { player.seekTo(it) },
            onToggleLike = {
                playback.activeTrack?.let { tr -> scope.launch { store.toggleLike(tr) } }
            },
            onOpenAddPlaylist = { addPlaylistOpen = true },
            onToggleLyrics = { lyricsOpen = !lyricsOpen; if (lyricsOpen) queueOpen = false },
            onToggleQueue = { queueOpen = !queueOpen },
            onOpenDevices = {
                devicesOpen = true
                refreshConnectPeers(runScan = true)
            },
            onOpenArtist = {
                playback.activeTrack?.artist?.let { openArtist(it) }
            },
            onOpenMore = { moreOpen = true },
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(start = 12.dp, end = 12.dp, bottom = dockBottomPad)
                .zIndex(30f),
        )

        // Floating 4-Tab Pill Bottom Navigation with Sliding Spring Indicator
        if (!playerExpanded || navBarAlpha > 0.02f) {
            BoxWithConstraints(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(start = 12.dp, end = 12.dp, bottom = navBottom + 10.dp)
                    .fillMaxWidth()
                    .height(62.dp)
                    .alpha(navBarAlpha)
                    .zIndex(25f)
                    .shadow(18.dp, CircleShape)
                    .clip(CircleShape)
                    .background(palette.surfaceStrong)
                    .border(1.dp, palette.border, CircleShape)
                    .padding(5.dp),
            ) {
                val tabWidth = maxWidth / 4
                val pillOffset by animateDpAsState(
                    targetValue = tabWidth * currentTab.ordinal,
                    animationSpec = spring(dampingRatio = 0.78f, stiffness = 380f),
                    label = "tabPillOffset",
                )
                Box(
                    modifier = Modifier
                        .offset(x = pillOffset)
                        .width(tabWidth)
                        .height(52.dp)
                        .clip(CircleShape)
                        .background(accent.copy(alpha = if (palette.isLight) 0.14f else 0.22f))
                        .border(0.8.dp, accent.copy(alpha = 0.35f), CircleShape),
                )
                Row(modifier = Modifier.fillMaxSize()) {
                    AppTab.entries.forEach { tab ->
                        val active = tab == currentTab
                        val icon = when (tab) {
                            AppTab.HOME -> Icons.Rounded.Home
                            AppTab.EXPLORE -> Icons.Rounded.Explore
                            AppTab.LIBRARY -> Icons.Rounded.LibraryMusic
                            AppTab.SEARCH -> Icons.Rounded.Search
                        }
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .height(52.dp)
                                .clip(CircleShape)
                                .clickable { currentTab = tab },
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Icon(
                                icon,
                                contentDescription = tab.label,
                                tint = if (active) accent else palette.textSecondary,
                                modifier = Modifier.size(21.dp),
                            )
                            Text(
                                tab.label,
                                color = if (active) palette.textPrimary else palette.textSecondary,
                                fontSize = 10.5.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }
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
                playback = playback,
                palette = palette,
                accent = accent,
                onDismiss = { queueOpen = false },
                onJump = { idx -> player.playIndex(idx); queueOpen = false },
                onRemove = { player.removeFromQueue(it) },
                onClearUpcoming = { player.clearUpcoming() },
            )
        }
        if (moreOpen) {
            MoreBottomSheet(
                playback = playback,
                palette = palette,
                accent = accent,
                onDismiss = { moreOpen = false },
                onToggleShuffle = { player.toggleShuffle() },
                onCycleRepeat = { player.cycleRepeat() },
                onSelectQuality = { player.setQuality(it); moreOpen = false },
                onAddToPlaylist = { addPlaylistOpen = true },
            )
        }
        if (addPlaylistOpen) {
            AddToPlaylistSheet(
                playlists = storeState.customPlaylists,
                palette = palette,
                accent = accent,
                onDismiss = { addPlaylistOpen = false },
                onPick = { plId ->
                    playback.activeTrack?.let { tr -> scope.launch { store.addTrackToPlaylist(plId, tr); showToast("Added to playlist") } }
                },
                onCreateAndAdd = { name ->
                    playback.activeTrack?.let { tr ->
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
                palette = palette,
                accent = accent,
                onDismiss = { settingsOpen = false },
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
            DevicesBottomSheet(
                selfInfo = connectSelf,
                peers = connectPeers,
                scanning = connectScanning,
                statusMessage = connectStatus,
                palette = palette,
                accent = accent,
                onDismiss = { devicesOpen = false },
                onScan = { refreshConnectPeers(runScan = true) },
                onTransfer = { peer ->
                    scope.launch {
                        try {
                            GlassApi.connectPostState(player.buildConnectSnapshot())
                            GlassApi.connectTransfer(peer.deviceId)
                            player.pause()
                            showToast("Sent to ${peer.name}")
                            devicesOpen = false
                        } catch (t: Throwable) {
                            connectStatus = "Transfer failed: ${t.message ?: "check pairing PIN"}"
                        }
                    }
                },
                onPullHere = { peer ->
                    scope.launch {
                        try {
                            val snap = GlassApi.connectFetchPeerState(peer.ip, peer.port)
                            if (snap.queue.isEmpty()) {
                                connectStatus = "${peer.name} has nothing queued yet"
                            } else {
                                player.applyRemoteSnapshot(snap)
                                playerExpanded = true
                                devicesOpen = false
                                showToast("Pulled from ${peer.name}")
                            }
                        } catch (t: Throwable) {
                            connectStatus = "Pull failed: ${t.message ?: "unreachable"}"
                        }
                    }
                },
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
            )
        }
        artistSheet?.let { ar ->
            ArtistDetailSheet(
                artist = ar,
                palette = palette,
                accent = accent,
                activeTrackKey = playback.activeTrack?.stableKey,
                isPlaying = playback.isPlaying,
                onDismiss = { artistSheet = null },
                onPlayTracks = { list, idx -> player.playQueue(list, idx); artistSheet = null },
                onOpenAlbum = { alb -> artistSheet = null; openAlbum(alb) },
                onOpenArtist = { name, id -> openArtist(name, id) },
            )
        }
        detailSheet?.let { det ->
            CollectionDetailSheet(
                detail = det,
                palette = palette,
                accent = accent,
                activeTrackKey = playback.activeTrack?.stableKey,
                isPlaying = playback.isPlaying,
                onDismiss = { detailSheet = null },
                onPlayTrack = { list, idx -> player.playQueue(list, idx) },
                onOpenArtist = ::openArtist,
            )
        }
    }
}

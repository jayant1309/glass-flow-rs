package com.jayant.glassflow.nativeapp

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class PlaybackUiState(
    val queue: List<Track> = emptyList(),
    val activeIndex: Int = -1,
    val isPlaying: Boolean = false,
    val isLoading: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val quality: AudioQuality = AudioQuality.HIGH,
    val codecLabel: String = "",
    val streamSource: String = "",
    val streamCodec: String = "",
    val streamBitrateKbps: Int = 0,
    val shuffle: Boolean = false,
    val repeat: RepeatMode = RepeatMode.OFF,
    val lyrics: LyricsResponse? = null,
    val lyricsLoading: Boolean = false,
    val sleepRemainingMs: Long? = null,
    val sleepEndOfTrack: Boolean = false,
    val error: String? = null,
) {
    val activeTrack: Track?
        get() = queue.getOrNull(activeIndex)
}

class PlaybackController(
    private val context: Context,
    private val store: GlassStore,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var controller: MediaController? = null
    private var progressJob: Job? = null
    private var loadJob: Job? = null
    private var radioJob: Job? = null
    private var lyricsJob: Job? = null
    private var sleepJob: Job? = null
    private var retryJob: Job? = null
    private var streamRetryCount: Int = 0
    private var lastRetryTrackKey: String = ""

    private val _state = MutableStateFlow(
        PlaybackUiState(
            quality = AudioQuality.entries.firstOrNull { it.apiValue == store.state.value.quality }
                ?: AudioQuality.HIGH
        )
    )
    val state: StateFlow<PlaybackUiState> = _state.asStateFlow()

    init {
        AudioEqBus.update(store.state.value.eqEnabled, store.state.value.eqBandsDb)
        MediaSessionTransport.onNext = { skipNext(autoAdvance = false) }
        MediaSessionTransport.onPrev = { skipPrevious() }
        connectService()
    }

    private fun connectService() {
        val token = SessionToken(context, ComponentName(context, GlassPlaybackService::class.java))
        val future = MediaController.Builder(context, token).buildAsync()
        future.addListener(
            {
                try {
                    val mc = future.get()
                    controller = mc
                    mc.addListener(playerListener)
                    startProgressPolling()
                } catch (_: Throwable) {
                    // Retry if service not yet ready
                }
            },
            ContextCompat.getMainExecutor(context),
        )
    }

    private val playerListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            _state.value = _state.value.copy(isPlaying = isPlaying)
            if (isPlaying) {
                streamRetryCount = 0
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val idx = _state.value.activeIndex
            val tr = _state.value.queue.getOrNull(idx) ?: run {
                _state.value = _state.value.copy(isLoading = false, error = error.message ?: "Playback error")
                return
            }
            val pos = (controller?.currentPosition ?: _state.value.positionMs).coerceAtLeast(0L)
            if (lastRetryTrackKey != tr.stableKey) {
                lastRetryTrackKey = tr.stableKey
                streamRetryCount = 0
            }
            if (streamRetryCount < 2) {
                streamRetryCount++
                val delayMs = if (streamRetryCount == 1) 450L else 1400L
                retryJob?.cancel()
                retryJob = scope.launch {
                    delay(delayMs)
                    if (_state.value.activeIndex == idx && _state.value.activeTrack?.stableKey == tr.stableKey) {
                        playIndex(idx, startPositionMs = pos, autoPlay = true, forceRefresh = true)
                    }
                }
            } else {
                _state.value = _state.value.copy(
                    isLoading = false,
                    error = "Stream interrupted — tap play to retry",
                )
            }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            val loading = playbackState == Player.STATE_BUFFERING
            _state.value = _state.value.copy(isLoading = loading)
            if (playbackState == Player.STATE_ENDED) {
                val dur = (controller?.duration?.takeIf { it > 0L } ?: _state.value.durationMs).coerceAtLeast(0L)
                val pos = (controller?.currentPosition ?: _state.value.positionMs).coerceAtLeast(0L)
                val active = _state.value.activeTrack
                val endedEarly = dur > 15_000L && pos > 1_000L && pos < (dur - 8_000L)
                if (endedEarly && active != null && streamRetryCount < 2) {
                    if (lastRetryTrackKey != active.stableKey) {
                        lastRetryTrackKey = active.stableKey
                        streamRetryCount = 0
                    }
                    streamRetryCount++
                    val idx = _state.value.activeIndex
                    retryJob?.cancel()
                    retryJob = scope.launch {
                        delay(400L)
                        if (_state.value.activeIndex == idx && _state.value.activeTrack?.stableKey == active.stableKey) {
                            playIndex(idx, startPositionMs = pos, autoPlay = true, forceRefresh = true)
                        }
                    }
                    return
                }
                if (_state.value.sleepEndOfTrack) {
                    cancelSleepTimer()
                    pause()
                    seekTo(0L)
                    return
                }
                if (_state.value.repeat == RepeatMode.ONE) {
                    seekTo(0L)
                    controller?.play()
                } else {
                    skipNext(autoAdvance = true)
                }
            }
        }
    }

    private fun startProgressPolling() {
        progressJob?.cancel()
        progressJob = scope.launch {
            while (isActive) {
                val mc = controller
                if (mc != null) {
                    val pos = mc.currentPosition.coerceAtLeast(0L)
                    val dur = mc.duration.takeIf { it > 0L }
                        ?: ((_state.value.activeTrack?.duration ?: 0L) * 1000L)
                    if (pos != _state.value.positionMs || dur != _state.value.durationMs) {
                        _state.value = _state.value.copy(positionMs = pos, durationMs = dur)
                    }
                    delay(if (mc.isPlaying) 65L else 400L)
                } else {
                    delay(300L)
                }
            }
        }
    }

    fun playQueue(tracks: List<Track>, startIndex: Int = 0, expandRadio: Boolean = true) {
        if (tracks.isEmpty()) return
        val idx = startIndex.coerceIn(0, tracks.lastIndex)
        _state.value = _state.value.copy(queue = tracks, activeIndex = idx, error = null)
        playIndex(idx)
        if (expandRadio) {
            expandSmartRadio(tracks[idx])
        }
    }

    fun playIndex(
        index: Int,
        startPositionMs: Long = 0L,
        autoPlay: Boolean = true,
        forceRefresh: Boolean = false,
    ) {
        val list = _state.value.queue
        if (index !in list.indices) return
        val track = list[index]
        if (!forceRefresh) {
            retryJob?.cancel()
            lastRetryTrackKey = track.stableKey
            streamRetryCount = 0
        }
        _state.value = _state.value.copy(
            activeIndex = index,
            isLoading = true,
            positionMs = startPositionMs.coerceAtLeast(0L),
            durationMs = track.duration * 1000L,
            error = null,
            lyrics = null,
            codecLabel = "",
            streamSource = "",
            streamCodec = "",
            streamBitrateKbps = 0,
        )
        fetchLyricsFor(track)
        loadJob?.cancel()
        loadJob = scope.launch {
            try {
                val cachedForExisting = OfflineCache.fileFor(context, track.id)
                val resolvedId = when {
                    cachedForExisting != null -> track.id!!
                    track.id?.startsWith("js:") == true -> track.id
                    !track.id.isNullOrBlank() -> {
                        val saavnTry = try {
                            GlassApi.resolveTrack(track, prefer = "jiosaavn")
                        } catch (_: Throwable) {
                            null
                        }
                        if (saavnTry != null && saavnTry.videoId.startsWith("js:")) {
                            val updated = track.copy(
                                id = saavnTry.videoId,
                                duration = if (track.duration > 0) track.duration else saavnTry.duration,
                                thumbnail = track.thumbnail.ifBlank { saavnTry.thumbnail },
                                thumbnailFallback = track.thumbnailFallback.ifBlank { saavnTry.thumbnailFallback },
                            )
                            val q = _state.value.queue.toMutableList()
                            if (index in q.indices && q[index].stableKey == track.stableKey) {
                                q[index] = updated
                                _state.value = _state.value.copy(queue = q)
                            }
                            saavnTry.videoId
                        } else {
                            track.id
                        }
                    }
                    else -> {
                        val res = GlassApi.resolveTrack(track)
                        val updated = track.copy(
                            id = res.videoId,
                            duration = if (track.duration > 0) track.duration else res.duration,
                            thumbnail = track.thumbnail.ifBlank { res.thumbnail },
                            thumbnailFallback = track.thumbnailFallback.ifBlank { res.thumbnailFallback },
                        )
                        val q = _state.value.queue.toMutableList()
                        if (index in q.indices && q[index].stableKey == track.stableKey) {
                            q[index] = updated
                            _state.value = _state.value.copy(queue = q)
                        }
                        res.videoId
                    }
                }

                val qVal = _state.value.quality.apiValue
                val currentTrack = _state.value.queue.getOrNull(index) ?: track
                val offlineFile = cachedForExisting ?: OfflineCache.fileFor(context, resolvedId)
                val inferredSource = if (offlineFile != null) {
                    "offline"
                } else if (resolvedId.startsWith("js:")) {
                    "jiosaavn"
                } else {
                    "youtube"
                }
                val streamUri = if (offlineFile != null) {
                    Uri.fromFile(offlineFile)
                } else {
                    Uri.parse(GlassApi.streamUrl(resolvedId, qVal, refresh = forceRefresh))
                }
                _state.value = _state.value.copy(
                    streamSource = inferredSource,
                    codecLabel = when (inferredSource) {
                        "offline" -> "OFFLINE"
                        "jiosaavn" -> "JioSaavn"
                        else -> "YouTube"
                    },
                )
                val item = MediaItem.Builder()
                    .setMediaId(resolvedId)
                    .setUri(streamUri)
                    .setMediaMetadata(
                        MediaMetadata.Builder()
                            .setTitle(currentTrack.title)
                            .setArtist(currentTrack.artist)
                            .setArtworkUri(currentTrack.bestArtwork.takeIf { it.isNotBlank() }?.let(Uri::parse))
                            .build()
                    )
                    .build()

                val mc = controller
                if (mc != null) {
                    mc.setMediaItem(item, startPositionMs.coerceAtLeast(0L))
                    mc.prepare()
                    if (autoPlay) mc.play() else mc.pause()
                }
                store.recordRecent(currentTrack.copy(id = resolvedId))

                // Populate live source/codec/bitrate badge & pre-cache current head
                if (offlineFile == null) {
                    launch {
                        try {
                            val prep = GlassApi.prepare(resolvedId, qVal)
                            if (_state.value.activeTrack?.id == resolvedId) {
                                val src = prep.source.ifBlank { inferredSource }
                                val srcLabel = when (src) {
                                    "jiosaavn" -> "JioSaavn"
                                    "youtube" -> "YouTube"
                                    else -> src.replaceFirstChar { it.uppercase() }
                                }
                                _state.value = _state.value.copy(
                                    streamSource = src,
                                    streamCodec = prep.codec,
                                    streamBitrateKbps = prep.bitrateKbps,
                                    codecLabel = "$srcLabel · ${prep.codec} ${prep.bitrateKbps}k",
                                )
                            }
                        } catch (_: Throwable) {
                            // Optional metadata
                        }
                    }
                }

                // Pre-resolve & pre-warm adjacent queue tracks so Next/Prev skip starts in ~50ms
                listOf(index + 1, index - 1).forEach { adjIdx ->
                    val adjTrack = _state.value.queue.getOrNull(adjIdx) ?: return@forEach
                    launch {
                        try {
                            val adjOffline = OfflineCache.fileFor(context, adjTrack.id)
                            val adjId = when {
                                adjOffline != null -> adjTrack.id!!
                                adjTrack.id?.startsWith("js:") == true -> adjTrack.id
                                !adjTrack.id.isNullOrBlank() -> {
                                    val saavnTry = try {
                                        GlassApi.resolveTrack(adjTrack, prefer = "jiosaavn")
                                    } catch (_: Throwable) {
                                        null
                                    }
                                    if (saavnTry != null && saavnTry.videoId.startsWith("js:")) {
                                        val q = _state.value.queue.toMutableList()
                                        if (adjIdx in q.indices && q[adjIdx].stableKey == adjTrack.stableKey) {
                                            q[adjIdx] = q[adjIdx].copy(
                                                id = saavnTry.videoId,
                                                duration = if (q[adjIdx].duration > 0) q[adjIdx].duration else saavnTry.duration,
                                                thumbnail = q[adjIdx].thumbnail.ifBlank { saavnTry.thumbnail },
                                                thumbnailFallback = q[adjIdx].thumbnailFallback.ifBlank { saavnTry.thumbnailFallback },
                                            )
                                            _state.value = _state.value.copy(queue = q)
                                        }
                                        saavnTry.videoId
                                    } else {
                                        adjTrack.id
                                    }
                                }
                                else -> {
                                    val res = GlassApi.resolveTrack(adjTrack)
                                    val q = _state.value.queue.toMutableList()
                                    if (adjIdx in q.indices && q[adjIdx].stableKey == adjTrack.stableKey) {
                                        q[adjIdx] = q[adjIdx].copy(
                                            id = res.videoId,
                                            duration = if (q[adjIdx].duration > 0) q[adjIdx].duration else res.duration,
                                            thumbnail = q[adjIdx].thumbnail.ifBlank { res.thumbnail },
                                            thumbnailFallback = q[adjIdx].thumbnailFallback.ifBlank { res.thumbnailFallback },
                                        )
                                        _state.value = _state.value.copy(queue = q)
                                    }
                                    res.videoId
                                }
                            }
                            if (adjOffline == null) {
                                GlassApi.prepare(adjId, qVal)
                            }
                        } catch (_: Throwable) {
                            // Best-effort prewarm
                        }
                    }
                }
                prefetchNeighbor(index + 1)
            } catch (t: Throwable) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    error = t.message ?: "Playback failed",
                )
            }
        }
    }

    private fun prefetchNeighbor(idx: Int) {
        val tr = _state.value.queue.getOrNull(idx) ?: return
        val id = tr.id ?: return
        val qVal = _state.value.quality.apiValue
        scope.launch {
            try {
                GlassApi.prepare(id, qVal)
            } catch (_: Throwable) {
                // Ignore prefetch error
            }
        }
    }

    private fun expandSmartRadio(seed: Track) {
        radioJob?.cancel()
        radioJob = scope.launch {
            try {
                val cur = _state.value.queue
                val recs = GlassApi.smartRadio(
                    SmartRadioRequest(
                        currentTrack = TasteTrackSeed(id = seed.id, title = seed.title, artist = seed.artist, duration = seed.duration),
                        recentTracks = store.state.value.recentTracks.take(8).map {
                            TasteTrackSeed(id = it.id, title = it.title, artist = it.artist, duration = it.duration)
                        },
                        excludeIds = cur.mapNotNull { it.id },
                        excludeKeys = cur.map { it.stableKey },
                        limit = 22,
                    )
                )
                if (recs.isNotEmpty() && _state.value.activeTrack?.stableKey == seed.stableKey) {
                    val existing = _state.value.queue.map { it.stableKey }.toSet()
                    val fresh = recs.filterNot { it.stableKey in existing }
                    if (fresh.isNotEmpty()) {
                        _state.value = _state.value.copy(queue = _state.value.queue + fresh)
                    }
                }
            } catch (_: Throwable) {
                // Ignore radio expansion failure
            }
        }
    }

    fun refreshLyrics(sourceOverride: String? = null) {
        val track = _state.value.activeTrack ?: return
        fetchLyricsFor(track, sourceOverride)
    }

    private fun fetchLyricsFor(track: Track, sourceOverride: String? = null) {
        lyricsJob?.cancel()
        val chosenSource = sourceOverride?.takeIf { it.isNotBlank() } ?: store.state.value.lyricsSource
        _state.value = _state.value.copy(lyricsLoading = true)
        lyricsJob = scope.launch {
            try {
                val res = GlassApi.lyrics(track, chosenSource)
                if (_state.value.activeTrack?.stableKey == track.stableKey) {
                    _state.value = _state.value.copy(lyrics = res, lyricsLoading = false)
                }
            } catch (_: Throwable) {
                if (_state.value.activeTrack?.stableKey == track.stableKey) {
                    _state.value = _state.value.copy(lyricsLoading = false)
                }
            }
        }
    }

    fun pause() {
        controller?.pause()
    }

    fun play() {
        controller?.play()
    }

    fun buildConnectSnapshot(): ConnectPlaybackSnapshot {
        val s = _state.value
        val rep = when (s.repeat) {
            RepeatMode.OFF -> "off"
            RepeatMode.ALL -> "all"
            RepeatMode.ONE -> "one"
        }
        return ConnectPlaybackSnapshot(
            queue = s.queue.take(60),
            activeIndex = s.activeIndex,
            isPlaying = s.isPlaying,
            currentTime = s.positionMs / 1000.0,
            duration = s.durationMs / 1000.0,
            volume = 0.85,
            shuffle = s.shuffle,
            repeat = rep,
            quality = s.quality.apiValue,
            queueMode = "radio",
            updatedAtMs = System.currentTimeMillis(),
        )
    }

    fun applyRemoteSnapshot(snap: ConnectPlaybackSnapshot) {
        if (snap.queue.isEmpty()) return
        val idx = snap.activeIndex.coerceIn(0, snap.queue.lastIndex)
        val rep = when (snap.repeat.lowercase()) {
            "all" -> RepeatMode.ALL
            "one" -> RepeatMode.ONE
            else -> RepeatMode.OFF
        }
        val q = AudioQuality.entries.firstOrNull { it.apiValue == snap.quality.lowercase() } ?: _state.value.quality
        _state.value = _state.value.copy(
            queue = snap.queue,
            activeIndex = idx,
            shuffle = snap.shuffle,
            repeat = rep,
            quality = q,
            error = null,
        )
        playIndex(
            index = idx,
            startPositionMs = (snap.currentTime * 1000.0).toLong().coerceAtLeast(0L),
            autoPlay = snap.isPlaying,
        )
    }

    fun togglePlayPause() {
        val mc = controller ?: return
        if (mc.isPlaying) {
            mc.pause()
        } else if (mc.mediaItemCount > 0) {
            mc.play()
        } else if (_state.value.queue.isNotEmpty()) {
            playIndex(_state.value.activeIndex.coerceAtLeast(0))
        }
    }

    fun seekTo(positionMs: Long) {
        controller?.seekTo(positionMs.coerceAtLeast(0L))
        _state.value = _state.value.copy(positionMs = positionMs.coerceAtLeast(0L))
    }

    fun skipNext(autoAdvance: Boolean = false) {
        val list = _state.value.queue
        if (list.isEmpty()) return
        val next = when {
            _state.value.shuffle && list.size > 1 -> {
                var r = list.indices.random()
                if (r == _state.value.activeIndex) r = (r + 1) % list.size
                r
            }
            _state.value.activeIndex + 1 < list.size -> _state.value.activeIndex + 1
            _state.value.repeat == RepeatMode.ALL || !autoAdvance -> 0
            else -> return
        }
        playIndex(next)
        if (next >= list.size - 3) {
            list.getOrNull(next)?.let { expandSmartRadio(it) }
        }
    }

    fun skipPrevious() {
        if (_state.value.positionMs > 4000L) {
            seekTo(0L)
            return
        }
        val list = _state.value.queue
        if (list.isEmpty()) return
        val prev = if (_state.value.activeIndex > 0) _state.value.activeIndex - 1 else list.lastIndex
        playIndex(prev)
    }

    fun toggleShuffle() {
        _state.value = _state.value.copy(shuffle = !_state.value.shuffle)
    }

    fun setShuffle(enabled: Boolean) {
        _state.value = _state.value.copy(shuffle = enabled)
    }

    fun cycleRepeat() {
        val next = when (_state.value.repeat) {
            RepeatMode.OFF -> RepeatMode.ALL
            RepeatMode.ALL -> RepeatMode.ONE
            RepeatMode.ONE -> RepeatMode.OFF
        }
        _state.value = _state.value.copy(repeat = next)
    }

    fun setRepeat(mode: RepeatMode) {
        _state.value = _state.value.copy(repeat = mode)
    }

    fun setQuality(quality: AudioQuality) {
        val pos = _state.value.positionMs
        _state.value = _state.value.copy(quality = quality)
        scope.launch { store.setQuality(quality) }
        if (_state.value.activeIndex in _state.value.queue.indices) {
            playIndex(_state.value.activeIndex)
            scope.launch {
                delay(300L)
                if (pos > 0L) seekTo(pos)
            }
        }
    }

    fun removeFromQueue(index: Int) {
        val cur = _state.value.queue
        if (index !in cur.indices || index == _state.value.activeIndex) return
        val next = cur.toMutableList().apply { removeAt(index) }
        val nextActive = if (index < _state.value.activeIndex) _state.value.activeIndex - 1 else _state.value.activeIndex
        _state.value = _state.value.copy(queue = next, activeIndex = nextActive)
    }

    fun clearUpcoming() {
        val active = _state.value.activeTrack ?: return
        _state.value = _state.value.copy(queue = listOf(active), activeIndex = 0)
    }

    fun setSleepTimerMinutes(minutes: Int) {
        sleepJob?.cancel()
        if (minutes <= 0) {
            _state.value = _state.value.copy(sleepRemainingMs = null, sleepEndOfTrack = false)
            return
        }
        val deadline = System.currentTimeMillis() + minutes * 60_000L
        _state.value = _state.value.copy(sleepRemainingMs = minutes * 60_000L, sleepEndOfTrack = false)
        sleepJob = scope.launch {
            while (isActive) {
                val left = (deadline - System.currentTimeMillis()).coerceAtLeast(0L)
                _state.value = _state.value.copy(sleepRemainingMs = left)
                if (left <= 0L) {
                    pause()
                    _state.value = _state.value.copy(sleepRemainingMs = null, sleepEndOfTrack = false)
                    break
                }
                delay(1000L)
            }
        }
    }

    fun setSleepEndOfTrack() {
        sleepJob?.cancel()
        _state.value = _state.value.copy(sleepRemainingMs = null, sleepEndOfTrack = true)
    }

    fun cancelSleepTimer() {
        sleepJob?.cancel()
        _state.value = _state.value.copy(sleepRemainingMs = null, sleepEndOfTrack = false)
    }

    fun clearError() {
        _state.value = _state.value.copy(error = null)
    }

    fun release() {
        progressJob?.cancel()
        loadJob?.cancel()
        radioJob?.cancel()
        lyricsJob?.cancel()
        sleepJob?.cancel()
        retryJob?.cancel()
        controller?.removeListener(playerListener)
        controller?.release()
        controller = null
    }
}

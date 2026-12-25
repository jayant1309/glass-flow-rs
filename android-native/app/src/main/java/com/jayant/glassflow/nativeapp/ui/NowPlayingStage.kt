package com.jayant.glassflow.nativeapp.ui

import android.content.Context
import android.media.AudioManager
import android.os.Build
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Repeat
import androidx.compose.material.icons.rounded.RepeatOne
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material.icons.rounded.VolumeDown
import androidx.compose.material.icons.rounded.VolumeOff
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.AudioQuality
import com.jayant.glassflow.nativeapp.GlassApi
import com.jayant.glassflow.nativeapp.LyricsLine
import com.jayant.glassflow.nativeapp.LyricsSource
import com.jayant.glassflow.nativeapp.PlaybackUiState
import com.jayant.glassflow.nativeapp.RepeatMode
import com.jayant.glassflow.nativeapp.rememberAudioReactiveState
import com.jayant.glassflow.nativeapp.theme.ArtworkColors
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * Full-bleed open Apple Music-style Now Playing stage.
 * - Zero thick dock box: controls float directly over the breathing aurora mesh.
 * - Cover-Flow swipe carousel with dual-tone breathing aurora halo behind artwork.
 * - 2-line live synced lyric peek right above the title (tap for full-screen lyrics).
 * - Borderless full-screen karaoke lyrics with true DstIn top & bottom fade masks.
 * - Ultra-slim floating pill strictly for Lyrics · Devices · Queue.
 */
@Composable
fun NowPlayingStage(
    playback: PlaybackUiState,
    palette: GlassPalette,
    artworkColors: ArtworkColors,
    isLiked: Boolean,
    lyricsOpen: Boolean,
    queueOpen: Boolean,
    cdMode: Boolean,
    remoteDeviceName: String? = null,
    statusTop: Dp,
    navBottom: Dp,
    onCollapse: () -> Unit,
    onToggleCdMode: () -> Unit,
    onSelectIndex: (Int) -> Unit,
    onTogglePlay: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onSeek: (Long) -> Unit,
    onToggleLike: () -> Unit,
    onOpenAddPlaylist: () -> Unit,
    onOpenMore: () -> Unit,
    onToggleLyrics: () -> Unit,
    onOpenDevices: () -> Unit,
    onToggleQueue: () -> Unit,
    onOpenArtist: () -> Unit,
    onToggleShuffle: () -> Unit = {},
    onCycleRepeat: () -> Unit = {},
    onSelectQuality: (AudioQuality) -> Unit = {},
    remoteVolume: Float? = null,
    onSetRemoteVolume: (Float) -> Unit = {},
    onPullDragDelta: (Float) -> Unit,
    onPullRelease: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val track = playback.activeTrack
    val haptics = rememberGlassHaptics()
    val context = LocalContext.current
    val accent = artworkColors.primary
    val playFg = contrastOn(accent)
    val progress = if (playback.durationMs > 0) {
        (playback.positionMs.toFloat() / playback.durationMs.toFloat()).coerceIn(0f, 1f)
    } else 0f
    var dragSeek by remember { mutableStateOf<Float?>(null) }
    var showRemaining by remember { mutableStateOf(false) }
    var qualitySheetOpen by remember { mutableStateOf(false) }
    val audioReactive = rememberAudioReactiveState(playback.isPlaying)

    val audioManager = remember(context) {
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }
    var localVolume by remember {
        val maxV = (audioManager?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 15).coerceAtLeast(1)
        val curV = audioManager?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: maxV
        mutableFloatStateOf((curV.toFloat() / maxV.toFloat()).coerceIn(0f, 1f))
    }
    val activeVolume = remoteVolume?.coerceIn(0f, 1f) ?: localVolume

    val lyrics = playback.lyrics
    val isKaraoke = lyrics?.karaoke == true
    val posSec = rememberSmoothPositionSec(
        basePositionMs = playback.positionMs,
        isPlaying = playback.isPlaying,
        smoothActive = isKaraoke && !playback.isLoading,
    )
    val activeLyricIdx = remember(lyrics, (posSec * 8.0).toLong()) {
        if (lyrics == null || !lyrics.synced || lyrics.lines.isEmpty()) -1
        else {
            var idx = -1
            for (i in lyrics.lines.indices) {
                if (lyrics.lines[i].time <= posSec + 0.16) idx = i else break
            }
            idx
        }
    }

    val isIntroGap = lyrics != null && lyrics.synced && lyrics.lines.isNotEmpty() && posSec < (lyrics.lines[0].time - 0.6)
    val inInterludeGap = remember(lyrics, activeLyricIdx, (posSec * 4.0).toLong()) {
        if (lyrics == null || !lyrics.synced || activeLyricIdx !in lyrics.lines.indices) false
        else {
            val cur = lyrics.lines[activeLyricIdx]
            val next = lyrics.lines.getOrNull(activeLyricIdx + 1)
            val gapStart = cur.end ?: (cur.time + 2.6)
            next != null && (next.time - gapStart) >= 4.2 && posSec >= gapStart && posSec < (next.time - 0.35)
        }
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                var totalDy = 0f
                detectVerticalDragGestures(
                    onDragStart = { totalDy = 0f },
                    onVerticalDrag = { change, dragAmount ->
                        if (dragAmount > 0f || totalDy > 0f) {
                            change.consume()
                            totalDy = (totalDy + dragAmount).coerceAtLeast(0f)
                            onPullDragDelta(dragAmount)
                        }
                    },
                    onDragEnd = {
                        val dismiss = totalDy > 150f
                        totalDy = 0f
                        onPullRelease(dismiss)
                    },
                    onDragCancel = {
                        totalDy = 0f
                        onPullRelease(false)
                    },
                )
            },
    ) {
        val isLandscapeSplit = maxWidth > maxHeight && maxWidth >= 560.dp

        // Dedicated rich breathing aurora layer behind open Now Playing
        AmbientAuroraBackdrop(
            palette = palette,
            colors = artworkColors,
            isPlaying = playback.isPlaying,
            intensity = 1.25f,
        )

        val setVolumeValue: (Float) -> Unit = { next ->
            val clamped = next.coerceIn(0f, 1f)
            if (remoteVolume != null) {
                onSetRemoteVolume(clamped)
            } else {
                localVolume = clamped
                audioManager?.let { am ->
                    val maxV = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, (clamped * maxV).toInt().coerceIn(0, maxV), 0)
                }
            }
        }

        if (isLandscapeSplit) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = statusTop + 6.dp, bottom = navBottom + 10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.08f))
                            .clickable(onClick = onCollapse),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Collapse", tint = palette.textPrimary, modifier = Modifier.size(22.dp))
                    }
                    Spacer(Modifier.weight(1f))
                    Box(
                        modifier = Modifier
                            .width(40.dp)
                            .height(4.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.28f))
                            .clickable(onClick = onCollapse),
                    )
                    Spacer(Modifier.weight(1f))
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(if (cdMode) accent.copy(alpha = 0.9f) else palette.textPrimary.copy(alpha = 0.08f))
                            .border(0.8.dp, if (cdMode) accent.copy(alpha = 0.65f) else palette.textPrimary.copy(alpha = 0.12f), CircleShape)
                            .clickable(onClick = onToggleCdMode),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Album, contentDescription = "CD Mode", tint = if (cdMode) playFg else palette.textPrimary, modifier = Modifier.size(18.dp))
                    }
                }
                Spacer(Modifier.height(6.dp))
                Row(modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp)) {
                    Column(
                        modifier = Modifier.weight(1f).fillMaxSize(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        CoverFlowCarousel(
                            tracks = playback.queue,
                            activeIndex = playback.activeIndex,
                            isPlaying = playback.isPlaying,
                            cdMode = cdMode,
                            artworkColors = artworkColors,
                            accent = accent,
                            forceTuck = queueOpen,
                            onSelectIndex = onSelectIndex,
                            onTogglePlay = onTogglePlay,
                            onDismissDrag = { dy -> if (dy > 0f) onPullDragDelta(dy * 0.25f) },
                            onDismissRelease = { shouldDismiss -> onPullRelease(shouldDismiss) },
                            onUserInteract = {},
                        )
                    }
                    Column(
                        modifier = Modifier.weight(1.05f).fillMaxSize().padding(start = 8.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                            BorderlessLyricsStage(
                                playback = playback,
                                palette = palette,
                                accent = accent,
                                activeIdx = activeLyricIdx,
                                posSec = posSec,
                                onSeek = onSeek,
                                onClose = onCollapse,
                                showHeader = true,
                            )
                        }
                        NowPlayingControlsSection(
                            playback = playback,
                            palette = palette,
                            accent = accent,
                            isLiked = isLiked,
                            lyricsOpen = true,
                            queueOpen = queueOpen,
                            remoteDeviceName = remoteDeviceName,
                            dragSeek = dragSeek,
                            progress = progress,
                            showRemaining = showRemaining,
                            volume = activeVolume,
                            audioReactive = audioReactive,
                            onDragSeekChange = { dragSeek = it },
                            onToggleRemaining = { haptics.tick(); showRemaining = !showRemaining },
                            onSeek = onSeek,
                            onTogglePlay = onTogglePlay,
                            onPrev = onPrev,
                            onNext = onNext,
                            onToggleShuffle = onToggleShuffle,
                            onCycleRepeat = onCycleRepeat,
                            onToggleLike = onToggleLike,
                            onOpenAddPlaylist = onOpenAddPlaylist,
                            onOpenMore = onOpenMore,
                            onOpenQuality = { haptics.tick(); qualitySheetOpen = true },
                            onToggleLyrics = onToggleLyrics,
                            onOpenDevices = onOpenDevices,
                            onToggleQueue = onToggleQueue,
                            onOpenArtist = onOpenArtist,
                            onVolumeChange = setVolumeValue,
                            compact = true,
                        )
                    }
                }
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = statusTop + 6.dp, bottom = navBottom + 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // Subtle pull handle
                Box(
                    modifier = Modifier
                        .width(40.dp)
                        .height(4.dp)
                        .clip(CircleShape)
                        .background(palette.textPrimary.copy(alpha = 0.28f))
                        .clickable(onClick = onCollapse),
                )
                Spacer(Modifier.height(10.dp))

                // Switch seamlessly between Cover-Flow stage and full-screen borderless lyrics
                AnimatedContent(
                    targetState = lyricsOpen,
                    transitionSpec = {
                        (fadeIn(tween(260)) + slideInVertically(tween(280)) { it / 14 }) togetherWith
                            (fadeOut(tween(200)) + slideOutVertically(tween(220)) { -it / 16 })
                    },
                    label = "stageLyricsSwitch",
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                ) { showLyrics ->
                    if (showLyrics) {
                        BorderlessLyricsStage(
                            playback = playback,
                            palette = palette,
                            accent = accent,
                            activeIdx = activeLyricIdx,
                            posSec = posSec,
                            onSeek = onSeek,
                            onClose = onToggleLyrics,
                            onPullDragDelta = onPullDragDelta,
                            onPullRelease = onPullRelease,
                        )
                    } else {
                        Column(
                            modifier = Modifier.fillMaxSize(),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            // Minimal open top controls: collapse chevron + CD toggle
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(38.dp)
                                        .clip(CircleShape)
                                        .background(palette.textPrimary.copy(alpha = 0.08f))
                                        .clickable(onClick = onCollapse),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.KeyboardArrowDown,
                                        contentDescription = "Collapse",
                                        tint = palette.textPrimary,
                                        modifier = Modifier.size(22.dp),
                                    )
                                }
                                Spacer(Modifier.weight(1f))
                                Box(
                                    modifier = Modifier
                                        .size(38.dp)
                                        .clip(CircleShape)
                                        .background(if (cdMode) accent.copy(alpha = 0.9f) else palette.textPrimary.copy(alpha = 0.08f))
                                        .border(0.8.dp, if (cdMode) accent.copy(alpha = 0.65f) else palette.textPrimary.copy(alpha = 0.12f), CircleShape)
                                        .clickable(onClick = onToggleCdMode),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.Album,
                                        contentDescription = "CD Mode",
                                        tint = if (cdMode) playFg else palette.textPrimary,
                                        modifier = Modifier.size(19.dp),
                                    )
                                }
                            }

                            Spacer(Modifier.weight(1f))

                            // Cover-Flow Swipe Carousel with Breathing Aurora Halo
                            CoverFlowCarousel(
                                tracks = playback.queue,
                                activeIndex = playback.activeIndex,
                                isPlaying = playback.isPlaying,
                                cdMode = cdMode,
                                artworkColors = artworkColors,
                                accent = accent,
                                forceTuck = queueOpen,
                                onSelectIndex = onSelectIndex,
                                onTogglePlay = onTogglePlay,
                                onDismissDrag = { dy -> if (dy > 0f) onPullDragDelta(dy * 0.25f) },
                                onDismissRelease = { shouldDismiss -> onPullRelease(shouldDismiss) },
                                onUserInteract = {},
                            )

                            Spacer(Modifier.weight(1f))

                            // 2-line live synced lyric peek — bigger, soft edge-masked glide (breathing dots during intro/interlude!)
                            val peekIdx = if (lyrics != null && lyrics.synced && lyrics.lines.isNotEmpty()) {
                                if (activeLyricIdx in lyrics.lines.indices) activeLyricIdx else -1
                            } else -1

                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(88.dp)
                                    .padding(horizontal = 24.dp)
                                    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                                    .drawWithContent {
                                        drawContent()
                                        drawRect(
                                            brush = Brush.verticalGradient(
                                                0f to Color.Transparent,
                                                0.14f to Color.Black,
                                                0.84f to Color.Black,
                                                1f to Color.Transparent,
                                            ),
                                            blendMode = BlendMode.DstIn,
                                        )
                                    }
                                    .clip(RoundedCornerShape(16.dp))
                                    .clickable(
                                        interactionSource = remember { MutableInteractionSource() },
                                        indication = null,
                                        onClick = onToggleLyrics,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if ((isIntroGap || inInterludeGap) && lyrics?.synced == true) {
                                    BreathingLyricDots(
                                        posSec = posSec,
                                        color = palette.textPrimary,
                                        accent = accent,
                                    )
                                } else if (peekIdx >= 0 && lyrics != null) {
                                    val enterEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
                                    val exitEase = CubicBezierEasing(0.4f, 0f, 0.8f, 1f)
                                    AnimatedContent(
                                        targetState = peekIdx,
                                        transitionSpec = {
                                            (
                                                fadeIn(tween(420, easing = FastOutSlowInEasing)) +
                                                    slideInVertically(tween(480, easing = enterEase)) { (it * 0.44f).toInt() } +
                                                    scaleIn(tween(460, easing = enterEase), initialScale = 0.96f)
                                                ) togetherWith (
                                                fadeOut(tween(300, easing = FastOutSlowInEasing)) +
                                                    slideOutVertically(tween(360, easing = exitEase)) { -(it * 0.38f).toInt() } +
                                                    scaleOut(tween(320, easing = exitEase), targetScale = 0.96f)
                                                ) using SizeTransform(clip = false)
                                        },
                                        contentAlignment = Alignment.Center,
                                        label = "lyricPeek",
                                    ) { slotIdx ->
                                        val slotLine = lyrics.lines.getOrNull(slotIdx)
                                        val slotNext = lyrics.lines.getOrNull(slotIdx + 1)
                                        if (slotLine != null) {
                                            Column(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(vertical = 6.dp),
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                verticalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                Text(
                                                    text = if (lyrics.karaoke && slotLine.words.isNotEmpty() && slotIdx == peekIdx) {
                                                        karaokeSpan(
                                                            line = slotLine,
                                                            posSec = posSec,
                                                            baseColor = palette.textPrimary,
                                                            accent = accent,
                                                            isLight = palette.isLight,
                                                        )
                                                    } else {
                                                        buildAnnotatedString {
                                                            withStyle(SpanStyle(color = palette.textPrimary)) {
                                                                append(slotLine.text)
                                                            }
                                                        }
                                                    },
                                                    style = TextStyle(
                                                        shadow = if (!palette.isLight) {
                                                            Shadow(
                                                                color = accent.copy(alpha = 0.28f),
                                                                offset = Offset.Zero,
                                                                blurRadius = 16f,
                                                            )
                                                        } else null,
                                                    ),
                                                    fontSize = 19.sp,
                                                    lineHeight = 25.sp,
                                                    letterSpacing = (-0.3).sp,
                                                    fontWeight = FontWeight.Bold,
                                                    textAlign = TextAlign.Center,
                                                    maxLines = 2,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                if (slotNext != null && slotNext.text.isNotBlank()) {
                                                    Text(
                                                        text = slotNext.text,
                                                        color = palette.textPrimary.copy(alpha = 0.40f),
                                                        fontSize = 15.sp,
                                                        lineHeight = 21.sp,
                                                        letterSpacing = (-0.15).sp,
                                                        fontWeight = FontWeight.Medium,
                                                        textAlign = TextAlign.Center,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                } else if (playback.lyricsLoading) {
                                    Text(
                                        "Loading lyrics…",
                                        color = palette.textSecondary.copy(alpha = 0.6f),
                                        fontSize = 14.sp,
                                    )
                                }
                            }
                        }
                    }
                }

                Spacer(Modifier.height(10.dp))

                NowPlayingControlsSection(
                    playback = playback,
                    palette = palette,
                    accent = accent,
                    isLiked = isLiked,
                    lyricsOpen = lyricsOpen,
                    queueOpen = queueOpen,
                    remoteDeviceName = remoteDeviceName,
                    dragSeek = dragSeek,
                    progress = progress,
                    showRemaining = showRemaining,
                    volume = activeVolume,
                    audioReactive = audioReactive,
                    onDragSeekChange = { dragSeek = it },
                    onToggleRemaining = { haptics.tick(); showRemaining = !showRemaining },
                    onSeek = onSeek,
                    onTogglePlay = onTogglePlay,
                    onPrev = onPrev,
                    onNext = onNext,
                    onToggleShuffle = onToggleShuffle,
                    onCycleRepeat = onCycleRepeat,
                    onToggleLike = onToggleLike,
                    onOpenAddPlaylist = onOpenAddPlaylist,
                    onOpenMore = onOpenMore,
                    onOpenQuality = { haptics.tick(); qualitySheetOpen = true },
                    onToggleLyrics = onToggleLyrics,
                    onOpenDevices = onOpenDevices,
                    onToggleQueue = onToggleQueue,
                    onOpenArtist = onOpenArtist,
                    onVolumeChange = setVolumeValue,
                    compact = false,
                )
            }
        }

        if (qualitySheetOpen) {
            QualityPickerBottomSheet(
                currentQuality = playback.quality,
                palette = palette,
                accent = accent,
                onDismiss = { qualitySheetOpen = false },
                onSelect = { q ->
                    haptics.confirm()
                    qualitySheetOpen = false
                    onSelectQuality(q)
                },
            )
        }
    }
}

@Composable
private fun rememberSmoothPositionSec(
    basePositionMs: Long,
    isPlaying: Boolean,
    smoothActive: Boolean,
): Double {
    var smoothSec by remember { mutableDoubleStateOf(basePositionMs / 1000.0) }
    LaunchedEffect(basePositionMs, isPlaying, smoothActive) {
        smoothSec = basePositionMs / 1000.0
        if (!smoothActive || !isPlaying) return@LaunchedEffect
        var anchorNano = 0L
        while (true) {
            withFrameNanos { frameNano ->
                if (anchorNano == 0L) anchorNano = frameNano
                val elapsedSec = ((frameNano - anchorNano).coerceAtLeast(0L)) / 1_000_000_000.0
                smoothSec = (basePositionMs / 1000.0) + elapsedSec.coerceAtMost(0.45)
            }
        }
    }
    return if (smoothActive && isPlaying) smoothSec else basePositionMs / 1000.0
}

@Composable
private fun NowPlayingControlsSection(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    isLiked: Boolean,
    lyricsOpen: Boolean,
    queueOpen: Boolean,
    remoteDeviceName: String?,
    dragSeek: Float?,
    progress: Float,
    showRemaining: Boolean,
    volume: Float,
    audioReactive: com.jayant.glassflow.nativeapp.AudioReactiveState,
    onDragSeekChange: (Float?) -> Unit,
    onToggleRemaining: () -> Unit,
    onSeek: (Long) -> Unit,
    onTogglePlay: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onToggleShuffle: () -> Unit,
    onCycleRepeat: () -> Unit,
    onToggleLike: () -> Unit,
    onOpenAddPlaylist: () -> Unit,
    onOpenMore: () -> Unit,
    onOpenQuality: () -> Unit,
    onToggleLyrics: () -> Unit,
    onOpenDevices: () -> Unit,
    onToggleQueue: () -> Unit,
    onOpenArtist: () -> Unit,
    onVolumeChange: (Float) -> Unit,
    compact: Boolean,
) {
    val track = playback.activeTrack
    val haptics = rememberGlassHaptics()

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = if (compact) 16.dp else 24.dp),
    ) {
        if (!lyricsOpen || compact) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = track?.title ?: "Nothing Playing",
                        color = palette.textPrimary,
                        fontSize = if (compact) 18.sp else 22.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        modifier = Modifier.basicMarquee(iterations = Int.MAX_VALUE),
                    )
                    Spacer(Modifier.height(2.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = track?.artist.orEmpty(),
                            color = palette.textSecondary,
                            fontSize = if (compact) 13.sp else 14.5.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .weight(1f, fill = false)
                                .clickable(enabled = !track?.artist.isNullOrBlank(), onClick = onOpenArtist),
                        )
                        val badge = playback.codecLabel.takeIf { it.isNotBlank() }
                        if (badge != null) {
                            val badgeColor = when {
                                playback.streamSource == "offline" -> Color(0xFF38BDF8)
                                playback.streamSource == "jiosaavn" && playback.streamBitrateKbps >= 256 -> Color(0xFF34D399)
                                playback.streamSource == "jiosaavn" && playback.streamBitrateKbps >= 128 -> Color(0xFFFBBF24)
                                else -> palette.textPrimary.copy(alpha = 0.72f)
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .background(badgeColor.copy(alpha = 0.14f))
                                    .border(0.6.dp, badgeColor.copy(alpha = 0.28f), CircleShape)
                                    .clickable(onClick = onOpenQuality)
                                    .padding(horizontal = 8.dp, vertical = 2.5.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(5.dp)
                                        .clip(CircleShape)
                                        .background(badgeColor),
                                )
                                Text(
                                    text = badge,
                                    color = badgeColor,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    softWrap = false,
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.width(10.dp))
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onToggleLike),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                        contentDescription = "Like",
                        tint = if (isLiked) Color(0xFFFB7185) else palette.textPrimary,
                        modifier = Modifier.size(22.dp),
                    )
                }
                Spacer(Modifier.width(4.dp))
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(palette.textPrimary.copy(alpha = 0.09f))
                        .clickable(onClick = onOpenAddPlaylist),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "Add to playlist", tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                }
                Spacer(Modifier.width(6.dp))
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(palette.textPrimary.copy(alpha = 0.09f))
                        .clickable(onClick = onOpenMore),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.MoreHoriz, contentDescription = "More", tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                }
            }
            Spacer(Modifier.height(if (compact) 8.dp else 14.dp))
        }

        val shownFrac = (dragSeek ?: progress).coerceIn(0f, 1f)
        val thumbSize by animateDpAsState(
            targetValue = if (dragSeek != null) 14.dp else 8.dp,
            animationSpec = spring(dampingRatio = 0.7f, stiffness = 500f),
            label = "npThumb",
        )
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(24.dp)
                .pointerInput(playback.durationMs) {
                    detectTapGestures { offset ->
                        if (playback.durationMs > 0) {
                            haptics.tick()
                            val f = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                            onSeek((f * playback.durationMs).toLong())
                        }
                    }
                }
                .pointerInput(playback.durationMs) {
                    var hitEdge = false
                    detectHorizontalDragGestures(
                        onDragStart = { offset ->
                            if (playback.durationMs > 0) {
                                haptics.tick()
                                hitEdge = false
                                onDragSeekChange((offset.x / size.width.toFloat()).coerceIn(0f, 1f))
                            }
                        },
                        onHorizontalDrag = { change, _ ->
                            change.consume()
                            if (playback.durationMs > 0) {
                                val f = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                                val atEdge = f <= 0.005f || f >= 0.995f
                                if (atEdge && !hitEdge) haptics.tick()
                                hitEdge = atEdge
                                onDragSeekChange(f)
                            }
                        },
                        onDragEnd = {
                            val f = dragSeek
                            onDragSeekChange(null)
                            if (f != null && playback.durationMs > 0) {
                                haptics.tick()
                                onSeek((f * playback.durationMs).toLong())
                            }
                        },
                        onDragCancel = { onDragSeekChange(null) },
                    )
                },
            contentAlignment = Alignment.CenterStart,
        ) {
            if (dragSeek != null && playback.durationMs > 0) {
                val pillX = ((maxWidth - 52.dp) * shownFrac).coerceAtLeast(0.dp)
                Box(
                    modifier = Modifier
                        .offset(x = pillX, y = (-26).dp)
                        .clip(CircleShape)
                        .background(palette.surfaceStrong.copy(alpha = 0.92f))
                        .border(0.7.dp, accent.copy(alpha = 0.5f), CircleShape)
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                ) {
                    Text(
                        formatMs((shownFrac * playback.durationMs).toLong()),
                        color = palette.textPrimary,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
            val trackH = if (dragSeek != null) 6.dp else 3.5.dp
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(trackH)
                    .clip(CircleShape)
                    .background(palette.textPrimary.copy(alpha = 0.18f)),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(shownFrac)
                    .height(trackH)
                    .clip(CircleShape)
                    .background(palette.textPrimary),
            )
            val thumbOffset = (maxWidth - thumbSize) * shownFrac
            Box(
                modifier = Modifier
                    .offset(x = thumbOffset)
                    .size(thumbSize)
                    .shadow(4.dp, CircleShape)
                    .clip(CircleShape)
                    .background(palette.textPrimary),
            )
        }
        val currentMs = if (dragSeek != null) (dragSeek * playback.durationMs).toLong() else playback.positionMs
        val rightLabel = if (showRemaining && playback.durationMs > 0) {
            "-${formatMs((playback.durationMs - currentMs).coerceAtLeast(0L))}"
        } else {
            formatMs(playback.durationMs)
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(
                formatMs(currentMs),
                color = palette.textSecondary,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
            )
            Text(
                rightLabel,
                color = palette.textSecondary,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onToggleRemaining)
                    .padding(horizontal = 4.dp),
            )
        }

        Spacer(Modifier.height(if (compact || lyricsOpen) 4.dp else 10.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TransportToggleIcon(
                icon = Icons.Rounded.Shuffle,
                contentDescription = "Shuffle",
                active = playback.shuffle,
                accent = accent,
                palette = palette,
                onClick = onToggleShuffle,
            )
            Box(
                modifier = Modifier
                    .size(if (compact) 46.dp else 54.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onPrev),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Rounded.SkipPrevious,
                    contentDescription = "Previous",
                    tint = palette.textPrimary,
                    modifier = Modifier.size(if (compact) 32.dp else 38.dp),
                )
            }
            val playSize = if (compact) 56.dp else 68.dp
            Box(
                modifier = Modifier
                    .size(playSize)
                    .drawBehind {
                        if (playback.isPlaying) {
                            val energy = (audioReactive.bass * 0.65f + audioReactive.beat * 0.55f).coerceIn(0f, 1.3f)
                            val radius = size.minDimension * (0.68f + energy * 0.28f)
                            val glowAlpha = (0.18f + energy * 0.30f).coerceIn(0.14f, 0.55f)
                            drawCircle(
                                brush = Brush.radialGradient(
                                    colors = listOf(accent.copy(alpha = glowAlpha), Color.Transparent),
                                    center = center,
                                    radius = radius,
                                ),
                                radius = radius,
                            )
                        }
                    }
                    .shadow(14.dp, CircleShape, ambientColor = accent.copy(alpha = 0.40f), spotColor = accent.copy(alpha = 0.45f))
                    .clip(CircleShape)
                    .background(palette.textPrimary)
                    .clickable(onClick = onTogglePlay),
                contentAlignment = Alignment.Center,
            ) {
                if (playback.isLoading) {
                    CircularProgressIndicator(strokeWidth = 2.5.dp, color = palette.bg, modifier = Modifier.size(24.dp))
                } else {
                    Icon(
                        imageVector = if (playback.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = "Play/Pause",
                        tint = palette.bg,
                        modifier = Modifier.size(if (compact) 30.dp else 36.dp),
                    )
                }
            }
            Box(
                modifier = Modifier
                    .size(if (compact) 46.dp else 54.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onNext),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Rounded.SkipNext,
                    contentDescription = "Next",
                    tint = palette.textPrimary,
                    modifier = Modifier.size(if (compact) 32.dp else 38.dp),
                )
            }
            TransportToggleIcon(
                icon = if (playback.repeat == RepeatMode.ONE) Icons.Rounded.RepeatOne else Icons.Rounded.Repeat,
                contentDescription = "Repeat",
                active = playback.repeat != RepeatMode.OFF,
                accent = accent,
                palette = palette,
                onClick = onCycleRepeat,
            )
        }

        if (!compact) {
            Spacer(Modifier.height(10.dp))
            val volIcon = when {
                volume <= 0.01f -> Icons.Rounded.VolumeOff
                volume < 0.5f -> Icons.Rounded.VolumeDown
                else -> Icons.Rounded.VolumeUp
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    volIcon,
                    contentDescription = "Volume",
                    tint = palette.textSecondary,
                    modifier = Modifier.size(16.dp).clickable { onVolumeChange(if (volume > 0.01f) 0f else 0.7f) },
                )
                BoxWithConstraints(
                    modifier = Modifier
                        .weight(1f)
                        .height(22.dp)
                        .pointerInput(remoteDeviceName) {
                            detectTapGestures { offset ->
                                onVolumeChange((offset.x / size.width.toFloat()).coerceIn(0f, 1f))
                            }
                        }
                        .pointerInput(remoteDeviceName) {
                            detectHorizontalDragGestures { change, _ ->
                                change.consume()
                                onVolumeChange((change.position.x / size.width.toFloat()).coerceIn(0f, 1f))
                            }
                        },
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(3.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.16f)),
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(volume.coerceIn(0f, 1f))
                            .height(3.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.78f)),
                    )
                    Box(
                        modifier = Modifier
                            .offset(x = ((maxWidth - 10.dp) * volume.coerceIn(0f, 1f)))
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary),
                    )
                }
            }
        }

        Spacer(Modifier.height(if (compact) 6.dp else 10.dp))

        val isRemoteActive = !remoteDeviceName.isNullOrBlank()
        Row(
            modifier = Modifier
                .align(Alignment.CenterHorizontally)
                .heightIn(min = if (compact) 42.dp else 46.dp)
                .clip(CircleShape)
                .background(palette.textPrimary.copy(alpha = 0.08f))
                .border(0.7.dp, palette.textPrimary.copy(alpha = 0.12f), CircleShape)
                .padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            UtilityPillIcon(
                icon = Icons.Rounded.FormatQuote,
                label = "Lyrics",
                active = lyricsOpen && !compact,
                accent = accent,
                palette = palette,
                onClick = onToggleLyrics,
            )
            UtilityPillIcon(
                icon = Icons.Rounded.Devices,
                label = if (isRemoteActive) remoteDeviceName.orEmpty().take(12) else "Devices",
                active = isRemoteActive,
                accent = if (isRemoteActive) Color(0xFF22C55E) else accent,
                palette = palette,
                onClick = onOpenDevices,
                showDot = isRemoteActive,
            )
            UtilityPillIcon(
                icon = Icons.Rounded.QueueMusic,
                label = "Queue",
                active = queueOpen,
                accent = accent,
                palette = palette,
                onClick = onToggleQueue,
            )
        }
    }
}

@Composable
private fun TransportToggleIcon(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDescription: String,
    active: Boolean,
    accent: Color,
    palette: GlassPalette,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            icon,
            contentDescription = contentDescription,
            tint = if (active) accent else palette.textSecondary.copy(alpha = 0.72f),
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.height(2.dp))
        Box(
            modifier = Modifier
                .size(4.dp)
                .clip(CircleShape)
                .background(if (active) accent else Color.Transparent),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QualityPickerBottomSheet(
    currentQuality: AudioQuality,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onSelect: (AudioQuality) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp)
                .padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Audio Quality", color = palette.textPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Text("Prefer JioSaavn 320 kbps AAC with automatic YouTube fallback.", color = palette.textSecondary, fontSize = 12.5.sp)
            Spacer(Modifier.height(4.dp))
            listOf(
                Triple(AudioQuality.HIGH, "High", "Up to 320 kbps AAC"),
                Triple(AudioQuality.MEDIUM, "Standard", "Up to 160 kbps AAC"),
                Triple(AudioQuality.LOW, "Data Saver", "Up to 96 kbps AAC"),
            ).forEach { (q, title, sub) ->
                val active = q == currentQuality
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(if (active) accent.copy(alpha = 0.16f) else palette.surface)
                        .border(if (active) 1.dp else 0.8.dp, if (active) accent.copy(alpha = 0.7f) else palette.border, RoundedCornerShape(16.dp))
                        .clickable { onSelect(q) }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(title, color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                        Text(sub, color = palette.textSecondary, fontSize = 12.sp)
                    }
                    if (active) Icon(Icons.Rounded.Check, contentDescription = null, tint = accent, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

@Composable
private fun UtilityPillIcon(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    active: Boolean,
    accent: Color,
    palette: GlassPalette,
    onClick: () -> Unit,
    showDot: Boolean = false,
) {
    val fg = if (active) contrastOn(accent) else palette.textPrimary.copy(alpha = 0.85f)
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(if (active) accent else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (showDot) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(fg),
            )
        }
        Icon(icon, contentDescription = label, tint = fg, modifier = Modifier.size(18.dp))
        if (active) {
            Text(label, color = fg, fontSize = 12.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        }
    }
}

@Composable
private fun BorderlessLyricsStage(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    activeIdx: Int,
    posSec: Double = playback.positionMs / 1000.0,
    onSeek: (Long) -> Unit,
    onClose: () -> Unit,
    showHeader: Boolean = true,
    onPullDragDelta: (Float) -> Unit = {},
    onPullRelease: (Boolean) -> Unit = {},
) {
    val lyrics = playback.lyrics
    val haptics = rememberGlassHaptics()
    val track = playback.activeTrack
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var userScrolledAtMs by remember { mutableLongStateOf(0L) }
    var showJumpPill by remember { mutableStateOf(false) }
    var resyncNonce by remember { mutableIntStateOf(0) }
    var translateOn by remember { mutableStateOf(false) }
    var translating by remember { mutableStateOf(false) }
    var translatedLines by remember(track?.stableKey, lyrics?.source) { mutableStateOf<List<String>>(emptyList()) }
    var detectedLang by remember(track?.stableKey, lyrics?.source) { mutableStateOf("") }

    LaunchedEffect(translateOn, track?.stableKey, lyrics?.source, lyrics?.found) {
        if (!translateOn || lyrics == null || !lyrics.found) {
            translating = false
            return@LaunchedEffect
        }
        if (translatedLines.isNotEmpty() || detectedLang == "en") return@LaunchedEffect
        val srcLines = if (lyrics.lines.isNotEmpty()) {
            lyrics.lines.map { it.text }
        } else if (lyrics.plainLyrics.isNotBlank()) {
            lyrics.plainLyrics.split("\n")
        } else {
            emptyList()
        }
        if (srcLines.isEmpty()) return@LaunchedEffect
        translating = true
        try {
            val res = GlassApi.translateLyrics(srcLines, "en")
            detectedLang = res.detectedLang
            translatedLines = if (res.detectedLang == "en") emptyList() else res.lines
        } catch (_: Throwable) {
            translateOn = false
        } finally {
            translating = false
        }
    }

    // Only pause auto-scroll on real user drags (never on programmatic animateScrollToItem!)
    LaunchedEffect(listState) {
        listState.interactionSource.interactions.collect { interaction ->
            when (interaction) {
                is DragInteraction.Start -> {
                    showJumpPill = true
                    userScrolledAtMs = 0L
                }
                is DragInteraction.Stop, is DragInteraction.Cancel -> {
                    userScrolledAtMs = System.currentTimeMillis()
                }
            }
        }
    }

    LaunchedEffect(userScrolledAtMs) {
        if (userScrolledAtMs == 0L) return@LaunchedEffect
        delay(4500L)
        showJumpPill = false
        userScrolledAtMs = 0L
        resyncNonce += 1
    }

    val isIntroGap = lyrics != null && lyrics.synced && lyrics.lines.isNotEmpty() && posSec < (lyrics.lines[0].time - 0.6)
    val inInterludeGap = remember(lyrics, activeIdx, (playback.positionMs / 250L)) {
        if (lyrics == null || !lyrics.synced || activeIdx !in lyrics.lines.indices) false
        else {
            val cur = lyrics.lines[activeIdx]
            val next = lyrics.lines.getOrNull(activeIdx + 1)
            val gapStart = cur.end ?: (cur.time + 2.6)
            next != null && (next.time - gapStart) >= 4.2 && posSec >= gapStart && posSec < (next.time - 0.35)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        if (showHeader) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .pointerInput(Unit) {
                        var totalDy = 0f
                        detectVerticalDragGestures(
                            onDragStart = { totalDy = 0f },
                            onVerticalDrag = { change, dy ->
                                if (dy > 0f || totalDy > 0f) {
                                    change.consume()
                                    totalDy = (totalDy + dy).coerceAtLeast(0f)
                                    onPullDragDelta(dy)
                                }
                            },
                            onDragEnd = {
                                val dismiss = totalDy > 140f
                                totalDy = 0f
                                onPullRelease(dismiss)
                            },
                            onDragCancel = {
                                totalDy = 0f
                                onPullRelease(false)
                            },
                        )
                    }
                    .padding(horizontal = 24.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AnimatedContent(
                    targetState = track?.bestArtwork.orEmpty(),
                    transitionSpec = { fadeIn(tween(320)) togetherWith fadeOut(tween(240)) },
                    label = "lyricsMiniCover",
                ) { artUrl ->
                    AsyncImage(
                        model = artUrl.ifBlank { null },
                        contentDescription = track?.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(46.dp)
                            .shadow(8.dp, RoundedCornerShape(12.dp))
                            .clip(RoundedCornerShape(12.dp))
                            .background(palette.bgElevated)
                            .clickable(onClick = onClose),
                    )
                }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    track?.title ?: "",
                    color = palette.textPrimary,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    track?.artist ?: "",
                    color = palette.textSecondary,
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(CircleShape)
                    .background(
                        if (translateOn) accent.copy(alpha = 0.24f)
                        else palette.textPrimary.copy(alpha = 0.10f)
                    )
                    .border(
                        width = if (translateOn) 0.9.dp else 0.dp,
                        color = if (translateOn) accent.copy(alpha = 0.55f) else Color.Transparent,
                        shape = CircleShape,
                    )
                    .clickable(enabled = lyrics?.found == true) {
                        haptics.tick()
                        translateOn = !translateOn
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (translating) {
                    CircularProgressIndicator(
                        color = accent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(15.dp),
                    )
                } else {
                    Icon(
                        Icons.Rounded.Translate,
                        contentDescription = "Translate lyrics",
                        tint = if (translateOn) accent else palette.textPrimary.copy(alpha = 0.86f),
                        modifier = Modifier.size(17.dp),
                    )
                }
            }
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(CircleShape)
                    .background(palette.textPrimary.copy(alpha = 0.10f))
                    .clickable(onClick = onClose),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Close, contentDescription = "Close lyrics", tint = palette.textPrimary, modifier = Modifier.size(18.dp))
            }
        }
        }

        // Full-screen borderless lyrics with Apple Music-style focus scaling, depth blur & smooth centering
        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    drawRect(
                        brush = Brush.verticalGradient(
                            0.0f to Color.Transparent,
                            0.10f to Color.Black,
                            0.84f to Color.Black,
                            1.0f to Color.Transparent,
                        ),
                        blendMode = BlendMode.DstIn,
                    )
                },
        ) {
            val viewportHeightPx = constraints.maxHeight
            val targetScrollOffset = -(viewportHeightPx * 0.28f).toInt()
            val itemOffset = if (isIntroGap) 1 else 0

            LaunchedEffect(activeIdx, resyncNonce, viewportHeightPx) {
                if (!showJumpPill && lyrics?.synced == true) {
                    val targetIdx = if (activeIdx >= 0) activeIdx + itemOffset else 0
                    val offset = if (activeIdx >= 0) targetScrollOffset else 0
                    try {
                        listState.animateScrollToItem(
                            index = targetIdx,
                            scrollOffset = offset,
                        )
                    } catch (_: Throwable) {
                        // Ignore layout cancellation
                    }
                }
            }

            when {
                playback.lyricsLoading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = accent, strokeWidth = 2.5.dp)
                }
                lyrics == null || !lyrics.found -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("No lyrics found for this track", color = palette.textSecondary, fontSize = 15.sp)
                }
                lyrics.instrumental -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Instrumental", color = palette.textPrimary, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
                }
                lyrics.lines.isNotEmpty() -> LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 24.dp, end = 24.dp, top = 48.dp, bottom = 140.dp),
                    verticalArrangement = Arrangement.spacedBy(22.dp),
                ) {
                    if (isIntroGap) {
                        item(key = "intro-dots") {
                            BreathingLyricDots(
                                posSec = posSec,
                                color = palette.textPrimary,
                                accent = accent,
                                modifier = Modifier.padding(vertical = 8.dp),
                            )
                        }
                    }
                    itemsIndexed(lyrics.lines, key = { i, l -> "$i-${l.time}" }) { idx, line ->
                        val isActive = idx == activeIdx
                        val isPast = activeIdx >= 0 && idx < activeIdx
                        val dist = if (activeIdx >= 0) abs(idx - activeIdx) else 1
                        val focusEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

                        val targetAlpha by animateFloatAsState(
                            targetValue = when {
                                !lyrics.synced -> 0.88f
                                isActive -> 1f
                                isPast && dist == 1 -> 0.34f
                                dist == 1 -> 0.48f
                                dist == 2 -> 0.27f
                                else -> 0.15f
                            },
                            animationSpec = tween(durationMillis = 360, easing = focusEase),
                            label = "lyricAlpha",
                        )
                        // GPU-only scale transition prevents vertical layout reflow jitter!
                        val targetScale by animateFloatAsState(
                            targetValue = when {
                                !lyrics.synced -> 1f
                                isActive -> 1.035f
                                dist == 1 -> 0.91f
                                else -> 0.86f
                            },
                            animationSpec = spring(dampingRatio = 0.82f, stiffness = 240f),
                            label = "lyricScale",
                        )
                        val targetLiftDp by animateFloatAsState(
                            targetValue = if (isActive) -2f else 0f,
                            animationSpec = spring(dampingRatio = 0.80f, stiffness = 240f),
                            label = "lyricLift",
                        )
                        val blurDp = if (!lyrics.synced || isActive || dist <= 1 || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                            0.dp
                        } else if (dist == 2) {
                            0.9.dp
                        } else {
                            1.8.dp
                        }

                        val text = if (isActive && lyrics.karaoke && line.words.isNotEmpty()) {
                            karaokeSpan(
                                line = line,
                                posSec = posSec,
                                baseColor = palette.textPrimary,
                                accent = accent,
                                isLight = palette.isLight,
                            )
                        } else {
                            buildAnnotatedString {
                                withStyle(SpanStyle(color = palette.textPrimary.copy(alpha = targetAlpha))) {
                                    append(line.text)
                                }
                            }
                        }

                        Column(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = text,
                                style = TextStyle(
                                    shadow = if (isActive && !palette.isLight) {
                                        Shadow(
                                            color = accent.copy(alpha = 0.26f),
                                            offset = Offset.Zero,
                                            blurRadius = 20f,
                                        )
                                    } else null,
                                ),
                                fontSize = 25.sp,
                                fontWeight = if (isActive || !lyrics.synced) FontWeight.ExtraBold else FontWeight.Bold,
                                lineHeight = 32.sp,
                                letterSpacing = (-0.4).sp,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .graphicsLayer {
                                        transformOrigin = TransformOrigin(0f, 0.5f)
                                        scaleX = targetScale
                                        scaleY = targetScale
                                        translationY = targetLiftDp * density
                                    }
                                    .then(if (blurDp > 0.dp) Modifier.blur(blurDp) else Modifier)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable(enabled = lyrics.synced) {
                                        haptics.tick()
                                        showJumpPill = false
                                        onSeek((line.time * 1000.0).toLong())
                                    }
                                    .padding(vertical = 3.dp),
                            )
                            val trText = if (translateOn) translatedLines.getOrNull(idx)?.trim().orEmpty() else ""
                            if (trText.isNotEmpty() && !trText.equals(line.text.trim(), ignoreCase = true)) {
                                Text(
                                    text = trText,
                                    color = palette.textSecondary.copy(
                                        alpha = if (isActive) 0.9f else (targetAlpha * 0.85f).coerceAtLeast(0.28f)
                                    ),
                                    fontSize = 14.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    lineHeight = 20.sp,
                                    modifier = Modifier.padding(top = 2.dp, bottom = 4.dp),
                                )
                            }
                            if (isActive && inInterludeGap) {
                                BreathingLyricDots(
                                    posSec = posSec,
                                    color = palette.textPrimary,
                                    accent = accent,
                                    modifier = Modifier.padding(top = 14.dp, bottom = 2.dp),
                                )
                            }
                        }
                    }
                }
                else -> LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 24.dp, end = 24.dp, top = 36.dp, bottom = 64.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val plainLines = lyrics.plainLyrics.split("\n")
                    itemsIndexed(plainLines) { idx, orig ->
                        val clean = orig.trim()
                        if (clean.isEmpty()) {
                            Spacer(Modifier.height(8.dp))
                        } else {
                            Column {
                                Text(
                                    clean,
                                    color = palette.textPrimary.copy(alpha = 0.9f),
                                    fontSize = 19.sp,
                                    lineHeight = 28.sp,
                                    letterSpacing = (-0.2).sp,
                                    fontWeight = FontWeight.Medium,
                                )
                                val trText = if (translateOn) translatedLines.getOrNull(idx)?.trim().orEmpty() else ""
                                if (trText.isNotEmpty() && !trText.equals(clean, ignoreCase = true)) {
                                    Text(
                                        trText,
                                        color = palette.textSecondary.copy(alpha = 0.82f),
                                        fontSize = 14.sp,
                                        lineHeight = 20.sp,
                                        fontWeight = FontWeight.Normal,
                                        modifier = Modifier.padding(top = 2.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Floating "Jump to current" chip when user browses away from synced line
            androidx.compose.animation.AnimatedVisibility(
                visible = showJumpPill && activeIdx >= 0 && lyrics?.synced == true,
                enter = fadeIn(tween(180)) + scaleIn(tween(180), initialScale = 0.92f),
                exit = fadeOut(tween(160)) + scaleOut(tween(160), targetScale = 0.92f),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 18.dp),
            ) {
                Box(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(palette.surfaceStrong.copy(alpha = 0.90f))
                        .border(0.8.dp, accent.copy(alpha = 0.50f), CircleShape)
                        .clickable {
                            haptics.tick()
                            showJumpPill = false
                            userScrolledAtMs = 0L
                            resyncNonce += 1
                        }
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    Text(
                        "Back to live line",
                        color = palette.textPrimary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

@Composable
private fun BreathingLyricDots(
    posSec: Double,
    color: Color,
    accent: Color,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        repeat(3) { i ->
            val phase = (posSec * 2.6 - i * 0.72) % (2.0 * PI)
            val pulse = ((sin(phase) + 1.0) * 0.5).toFloat()
            val dotAlpha = 0.25f + pulse * 0.72f
            val dotScale = 0.80f + pulse * 0.34f
            Box(
                modifier = Modifier
                    .size(10.dp)
                    .graphicsLayer {
                        scaleX = dotScale
                        scaleY = dotScale
                        alpha = dotAlpha
                    }
                    .clip(CircleShape)
                    .background(
                        Brush.radialGradient(
                            listOf(color, accent.copy(alpha = 0.75f))
                        )
                    ),
            )
        }
    }
}

/**
 * Progressive character-level Apple Music Sing-style karaoke wipe.
 * Past words glow at full brightness; the active word sweeps smoothly left-to-right across its letters.
 */
private fun karaokeSpan(
    line: LyricsLine,
    posSec: Double,
    baseColor: Color,
    accent: Color,
    isLight: Boolean,
) = buildAnnotatedString {
    val words = line.words
    words.forEachIndexed { idx, w ->
        val nextStart = words.getOrNull(idx + 1)?.start
        val wordEnd = when {
            w.end > w.start + 0.04 -> w.end
            nextStart != null && nextStart > w.start + 0.04 -> nextStart
            else -> w.start + 0.26
        }
        val dur = (wordEnd - w.start).coerceAtLeast(0.08)
        val rawP = ((posSec - w.start) / dur).coerceIn(0.0, 1.0).toFloat()

        when {
            posSec >= wordEnd -> {
                withStyle(SpanStyle(color = baseColor.copy(alpha = 1f))) {
                    append(w.text)
                }
            }
            posSec <= w.start -> {
                withStyle(SpanStyle(color = baseColor.copy(alpha = 0.34f))) {
                    append(w.text)
                }
            }
            else -> {
                val len = w.text.length.coerceAtLeast(1)
                val feather = 0.32f
                val head = rawP * (1f + feather)
                w.text.forEachIndexed { ci, ch ->
                    val charPos = (ci + 0.5f) / len
                    val t = ((head - charPos) / feather).coerceIn(0f, 1f)
                    val eased = t * t * (3f - 2f * t)
                    val alpha = 0.34f + eased * 0.66f
                    val tint = if (!isLight && t in 0.25f..0.92f) {
                        androidx.compose.ui.graphics.lerp(baseColor, accent, 0.22f * eased)
                    } else {
                        baseColor
                    }
                    withStyle(SpanStyle(color = tint.copy(alpha = alpha))) {
                        append(ch)
                    }
                }
            }
        }
        if (w.spaceAfter) append(" ")
    }
}

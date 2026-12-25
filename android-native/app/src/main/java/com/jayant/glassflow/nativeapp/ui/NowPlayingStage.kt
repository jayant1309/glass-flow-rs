package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.AnimatedContent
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
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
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
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.LyricsLine
import com.jayant.glassflow.nativeapp.PlaybackUiState
import com.jayant.glassflow.nativeapp.theme.ArtworkColors
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn
import kotlin.math.abs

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
    onPullDragDelta: (Float) -> Unit,
    onPullRelease: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val track = playback.activeTrack
    val haptics = rememberGlassHaptics()
    val accent = artworkColors.primary
    val playFg = contrastOn(accent)
    val progress = if (playback.durationMs > 0) {
        (playback.positionMs.toFloat() / playback.durationMs.toFloat()).coerceIn(0f, 1f)
    } else 0f
    var dragSeek by remember { mutableStateOf<Float?>(null) }

    val lyrics = playback.lyrics
    val posSec = playback.positionMs / 1000.0
    val activeLyricIdx = remember(lyrics, (playback.positionMs / 180L)) {
        if (lyrics == null || !lyrics.synced || lyrics.lines.isEmpty()) -1
        else {
            var idx = -1
            for (i in lyrics.lines.indices) {
                if (lyrics.lines[i].time <= posSec + 0.14) idx = i else break
            }
            idx
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                var totalDy = 0f
                detectVerticalDragGestures(
                    onDragStart = { totalDy = 0f },
                    onVerticalDrag = { change, dragAmount ->
                        if (!lyricsOpen && (dragAmount > 0f || totalDy > 0f)) {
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
        // Dedicated rich breathing aurora layer behind open Now Playing
        AmbientAuroraBackdrop(
            palette = palette,
            colors = artworkColors,
            isPlaying = playback.isPlaying,
            intensity = 1.25f,
        )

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
                        onSeek = onSeek,
                        onClose = onToggleLyrics,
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
                                    .background(if (cdMode) accent else palette.textPrimary.copy(alpha = 0.08f))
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

                        // 2-line live synced lyric peek — bigger, soft edge-masked glide (tap for full-screen lyrics)
                        val peekIdx = if (lyrics != null && lyrics.synced && lyrics.lines.isNotEmpty()) {
                            if (activeLyricIdx in lyrics.lines.indices) activeLyricIdx else 0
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
                            if (peekIdx >= 0 && lyrics != null) {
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
                                                    karaokeSpan(slotLine, posSec, palette.textPrimary)
                                                } else {
                                                    buildAnnotatedString {
                                                        withStyle(SpanStyle(color = palette.textPrimary)) {
                                                            append(slotLine.text)
                                                        }
                                                    }
                                                },
                                                fontSize = 18.5.sp,
                                                lineHeight = 25.sp,
                                                letterSpacing = (-0.2).sp,
                                                fontWeight = FontWeight.Bold,
                                                textAlign = TextAlign.Center,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            if (slotNext != null && slotNext.text.isNotBlank()) {
                                                Text(
                                                    text = slotNext.text,
                                                    color = palette.textPrimary.copy(alpha = 0.44f),
                                                    fontSize = 15.sp,
                                                    lineHeight = 21.sp,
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

            // Open Floating Controls — ZERO thick dock box!
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
            ) {
                // Track Title + Artist + minimal icons (hidden while full-screen lyrics open)
                if (!lyricsOpen) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = track?.title ?: "Nothing Playing",
                                color = palette.textPrimary,
                                fontSize = 22.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(2.dp))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = track?.artist.orEmpty(),
                                    color = palette.textSecondary,
                                    fontSize = 14.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .weight(1f, fill = false)
                                        .clickable(enabled = !track?.artist.isNullOrBlank(), onClick = onOpenArtist),
                                )
                                val badge = playback.codecLabel.takeIf { it.isNotBlank() }
                                if (badge != null) {
                                    Text(
                                        text = badge,
                                        color = palette.textPrimary.copy(alpha = 0.72f),
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        softWrap = false,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .background(palette.textPrimary.copy(alpha = 0.10f))
                                            .padding(horizontal = 7.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.width(10.dp))
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .clickable(onClick = onToggleLike),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                                contentDescription = "Like",
                                tint = if (isLiked) Color(0xFFFB7185) else palette.textPrimary,
                                modifier = Modifier.size(23.dp),
                            )
                        }
                        Spacer(Modifier.width(4.dp))
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(CircleShape)
                                .background(palette.textPrimary.copy(alpha = 0.09f))
                                .clickable(onClick = onOpenAddPlaylist),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = "Add to playlist", tint = palette.textPrimary, modifier = Modifier.size(19.dp))
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(CircleShape)
                                .background(palette.textPrimary.copy(alpha = 0.09f))
                                .clickable(onClick = onOpenMore),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.MoreHoriz, contentDescription = "More", tint = palette.textPrimary, modifier = Modifier.size(19.dp))
                        }
                    }
                    Spacer(Modifier.height(14.dp))
                }

                // Hairline Apple Music Scrubber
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
                                        dragSeek = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                                    }
                                },
                                onHorizontalDrag = { change, _ ->
                                    change.consume()
                                    if (playback.durationMs > 0) {
                                        val f = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                                        val atEdge = f <= 0.005f || f >= 0.995f
                                        if (atEdge && !hitEdge) haptics.tick()
                                        hitEdge = atEdge
                                        dragSeek = f
                                    }
                                },
                                onDragEnd = {
                                    val f = dragSeek
                                    dragSeek = null
                                    if (f != null && playback.durationMs > 0) {
                                        haptics.tick()
                                        onSeek((f * playback.durationMs).toLong())
                                    }
                                },
                                onDragCancel = { dragSeek = null },
                            )
                        },
                    contentAlignment = Alignment.CenterStart,
                ) {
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
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                        formatMs(if (dragSeek != null) (dragSeek!! * playback.durationMs).toLong() else playback.positionMs),
                        color = palette.textSecondary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Text(
                        formatMs(playback.durationMs),
                        color = palette.textSecondary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }

                Spacer(Modifier.height(if (lyricsOpen) 6.dp else 10.dp))

                // Airy Open Transport Row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onPrev),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.SkipPrevious,
                            contentDescription = "Previous",
                            tint = palette.textPrimary,
                            modifier = Modifier.size(38.dp),
                        )
                    }
                    Spacer(Modifier.width(24.dp))
                    Box(
                        modifier = Modifier
                            .size(68.dp)
                            .shadow(16.dp, CircleShape, ambientColor = accent.copy(alpha = 0.45f), spotColor = accent.copy(alpha = 0.50f))
                            .clip(CircleShape)
                            .background(palette.textPrimary)
                            .clickable(onClick = onTogglePlay),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (playback.isLoading) {
                            CircularProgressIndicator(strokeWidth = 2.5.dp, color = palette.bg, modifier = Modifier.size(26.dp))
                        } else {
                            Icon(
                                imageVector = if (playback.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = "Play/Pause",
                                tint = palette.bg,
                                modifier = Modifier.size(36.dp),
                            )
                        }
                    }
                    Spacer(Modifier.width(24.dp))
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onNext),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.SkipNext,
                            contentDescription = "Next",
                            tint = palette.textPrimary,
                            modifier = Modifier.size(38.dp),
                        )
                    }
                }

                Spacer(Modifier.height(14.dp))

                // Slim Floating Utility Pill strictly for Lyrics · Devices · Queue
                Row(
                    modifier = Modifier
                        .align(Alignment.CenterHorizontally)
                        .heightIn(min = 48.dp)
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
                        active = lyricsOpen,
                        accent = accent,
                        palette = palette,
                        onClick = onToggleLyrics,
                    )
                    UtilityPillIcon(
                        icon = Icons.Rounded.Devices,
                        label = "Devices",
                        active = false,
                        accent = accent,
                        palette = palette,
                        onClick = onOpenDevices,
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
                if (!remoteDeviceName.isNullOrBlank()) {
                    Spacer(Modifier.height(12.dp))
                    val remoteFg = if (palette.isLight) Color(0xFF14532D) else Color(0xFFDCFCE7)
                    val remoteIcon = if (palette.isLight) Color(0xFF15803D) else Color(0xFF4ADE80)
                    Row(
                        modifier = Modifier
                            .align(Alignment.CenterHorizontally)
                            .clip(CircleShape)
                            .background(Color(0xFF1DB954).copy(alpha = if (palette.isLight) 0.16f else 0.22f))
                            .border(0.8.dp, Color(0xFF1DB954).copy(alpha = 0.55f), CircleShape)
                            .clickable(onClick = onOpenDevices)
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(Icons.Rounded.Devices, null, tint = remoteIcon, modifier = Modifier.size(13.dp))
                        Text(
                            "Controlling $remoteDeviceName",
                            color = remoteFg,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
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
        Icon(icon, contentDescription = label, tint = fg, modifier = Modifier.size(18.dp))
        if (active) {
            Text(label, color = fg, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun BorderlessLyricsStage(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    activeIdx: Int,
    onSeek: (Long) -> Unit,
    onClose: () -> Unit,
) {
    val lyrics = playback.lyrics
    val haptics = rememberGlassHaptics()
    val track = playback.activeTrack
    val posSec = playback.positionMs / 1000.0
    val listState = rememberLazyListState()

    LaunchedEffect(activeIdx) {
        if (activeIdx >= 0) {
            try {
                listState.animateScrollToItem((activeIdx - 2).coerceAtLeast(0))
            } catch (_: Throwable) {
                // Ignore
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Sleek floating artwork + title strip (no bordered box!)
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AsyncImage(
                model = track?.bestArtwork,
                contentDescription = track?.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(46.dp)
                    .shadow(8.dp, RoundedCornerShape(12.dp))
                    .clip(RoundedCornerShape(12.dp))
                    .background(palette.bgElevated)
                    .clickable(onClick = onClose),
            )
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
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        track?.artist ?: "",
                        color = palette.textSecondary,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    val badge = when {
                        lyrics?.karaoke == true -> "KARAOKE"
                        lyrics?.synced == true -> "SYNCED"
                        else -> ""
                    }
                    if (badge.isNotEmpty()) {
                        Text(
                            badge,
                            color = accent,
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            letterSpacing = 0.8.sp,
                        )
                    }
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

        // Full-screen borderless lyrics with true Apple Music top + bottom DstIn fade mask
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    drawRect(
                        brush = Brush.verticalGradient(
                            0.0f to Color.Transparent,
                            0.09f to Color.Black,
                            0.86f to Color.Black,
                            1.0f to Color.Transparent,
                        ),
                        blendMode = BlendMode.DstIn,
                    )
                },
        ) {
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
                    contentPadding = PaddingValues(start = 24.dp, end = 24.dp, top = 40.dp, bottom = 72.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    itemsIndexed(lyrics.lines) { idx, line ->
                        val isActive = idx == activeIdx
                        val dist = if (activeIdx >= 0) abs(idx - activeIdx) else 1
                        val targetAlpha by animateFloatAsState(
                            targetValue = when {
                                !lyrics.synced -> 0.88f
                                isActive -> 1f
                                dist == 1 -> 0.50f
                                dist == 2 -> 0.30f
                                else -> 0.18f
                            },
                            animationSpec = tween(260),
                            label = "lyricAlpha",
                        )
                        val text = if (isActive && lyrics.karaoke && line.words.isNotEmpty()) {
                            karaokeSpan(line, posSec, palette.textPrimary)
                        } else {
                            buildAnnotatedString {
                                withStyle(SpanStyle(color = palette.textPrimary.copy(alpha = targetAlpha))) {
                                    append(line.text)
                                }
                            }
                        }
                        Text(
                            text = text,
                            fontSize = if (isActive) 26.sp else 20.sp,
                            fontWeight = if (isActive) FontWeight.ExtraBold else FontWeight.Bold,
                            lineHeight = if (isActive) 32.sp else 26.sp,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable(enabled = lyrics.synced) {
                                    haptics.tick()
                                    onSeek((line.time * 1000.0).toLong())
                                }
                                .padding(vertical = 2.dp),
                        )
                    }
                }
                else -> LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 24.dp, end = 24.dp, top = 36.dp, bottom = 64.dp),
                ) {
                    item {
                        Text(
                            lyrics.plainLyrics,
                            color = palette.textPrimary.copy(alpha = 0.9f),
                            fontSize = 18.sp,
                            lineHeight = 30.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}

private fun karaokeSpan(line: LyricsLine, posSec: Double, baseColor: Color) = buildAnnotatedString {
    line.words.forEach { w ->
        val sung = posSec >= w.start
        withStyle(SpanStyle(color = baseColor.copy(alpha = if (sung) 1f else 0.36f))) {
            append(w.text)
            if (w.spaceAfter) append(" ")
        }
    }
}

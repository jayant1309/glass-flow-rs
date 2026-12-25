package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QueueMusic
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.PlaybackUiState
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn

/**
 * SINGLE Consistent Morphing Glass Dock shared between Home & Fullscreen Now Playing.
 * Smoothly animates height, corner radius, artwork, scrubber, and transport controls in place.
 */
@Composable
fun GlassDock(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    isExpanded: Boolean,
    isLiked: Boolean,
    lyricsOpen: Boolean,
    queueOpen: Boolean,
    onExpand: () -> Unit,
    onCollapse: () -> Unit,
    onTogglePlay: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onSeek: (Long) -> Unit,
    onToggleLike: () -> Unit,
    onOpenAddPlaylist: () -> Unit,
    onToggleLyrics: () -> Unit,
    onToggleQueue: () -> Unit,
    onOpenDevices: () -> Unit,
    onOpenArtist: () -> Unit,
    onOpenMore: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val track = playback.activeTrack
    val morphSpring = spring<androidx.compose.ui.unit.Dp>(dampingRatio = 0.80f, stiffness = 320f)
    val dockRadius by animateDpAsState(if (isExpanded) 30.dp else 22.dp, morphSpring, label = "dockRadius")
    val dockHeight by animateDpAsState(if (isExpanded) 236.dp else 64.dp, morphSpring, label = "dockHeight")
    val expandedAlpha by animateFloatAsState(
        targetValue = if (isExpanded) 1f else 0f,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 360f),
        label = "expandedAlpha",
    )

    val progress = if (playback.durationMs > 0L) {
        (playback.positionMs.toFloat() / playback.durationMs.toFloat()).coerceIn(0f, 1f)
    } else 0f

    var dragSeek by remember { mutableStateOf<Float?>(null) }
    var vertDrag by remember { mutableFloatStateOf(0f) }

    val shape = RoundedCornerShape(dockRadius)
    val bgBrush = Brush.verticalGradient(
        if (palette.isLight) {
            listOf(Color.White.copy(alpha = 0.96f), Color(0xFFF3F4F6).copy(alpha = 0.98f))
        } else {
            listOf(Color(0xFF1A1B23).copy(alpha = 0.95f), Color(0xFF0D0D13).copy(alpha = 0.98f))
        }
    )
    val playFg = contrastOn(accent)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(dockHeight)
            .shadow(22.dp, shape, ambientColor = accent.copy(alpha = 0.25f))
            .clip(shape)
            .background(bgBrush)
            .border(1.dp, palette.border, shape)
            .pointerInput(isExpanded) {
                detectVerticalDragGestures(
                    onDragStart = { vertDrag = 0f },
                    onVerticalDrag = { _, dy -> vertDrag += dy },
                    onDragEnd = {
                        if (!isExpanded && vertDrag < -40f && track != null) onExpand()
                        else if (isExpanded && vertDrag > 52f) onCollapse()
                        vertDrag = 0f
                    },
                    onDragCancel = { vertDrag = 0f },
                )
            }
            .clickable(enabled = !isExpanded && track != null) { onExpand() },
    ) {
        if (!isExpanded) {
            // Compact Home pill layout inside the same morphing container
            Row(
                modifier = Modifier.fillMaxSize().padding(start = 10.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(palette.bgElevated)
                        .border(0.8.dp, palette.border, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    if (track != null && track.bestArtwork.isNotBlank()) {
                        AsyncImage(
                            model = track.bestArtwork,
                            contentDescription = track.title,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        Icon(Icons.Rounded.MusicNote, null, tint = palette.textSecondary, modifier = Modifier.size(20.dp))
                    }
                }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    AnimatedContent(
                        targetState = track?.title ?: "Nothing Playing",
                        transitionSpec = { fadeIn() togetherWith fadeOut() },
                        label = "dockTitle",
                    ) { t ->
                        Text(
                            text = t,
                            color = palette.textPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = track?.artist ?: "Pick a song to start",
                            color = palette.textSecondary,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        val badge = playback.codecLabel.takeIf { track != null && it.isNotBlank() }
                        if (badge != null) {
                            val badgeColor = when {
                                playback.streamSource == "offline" -> Color(0xFF38BDF8)
                                playback.streamSource == "jiosaavn" && playback.streamBitrateKbps >= 256 -> Color(0xFF34D399)
                                playback.streamSource == "jiosaavn" && playback.streamBitrateKbps >= 128 -> Color(0xFFFBBF24)
                                else -> palette.textSecondary
                            }
                            Text(
                                text = badge,
                                color = badgeColor,
                                fontSize = 9.5.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .background(badgeColor.copy(alpha = 0.13f))
                                    .padding(horizontal = 5.dp, vertical = 1.dp),
                            )
                        }
                        if (playback.isPlaying) {
                            EqualizerBars(color = accent, isPlaying = true)
                        }
                    }
                }
                if (track != null) {
                    IconButton(onClick = onToggleLike, modifier = Modifier.size(40.dp)) {
                        Icon(
                            imageVector = if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                            contentDescription = "Like",
                            tint = if (isLiked) Color(0xFFFB7185) else palette.textPrimary,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(accent)
                        .clickable(onClick = onTogglePlay),
                    contentAlignment = Alignment.Center,
                ) {
                    if (playback.isLoading) {
                        CircularProgressIndicator(strokeWidth = 2.dp, color = playFg, modifier = Modifier.size(20.dp))
                    } else {
                        Icon(
                            imageVector = if (playback.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                            contentDescription = "Play/Pause",
                            tint = playFg,
                            modifier = Modifier.size(24.dp),
                        )
                    }
                }
                IconButton(onClick = onNext, modifier = Modifier.size(40.dp)) {
                    Icon(Icons.Rounded.SkipNext, contentDescription = "Next", tint = palette.textPrimary, modifier = Modifier.size(24.dp))
                }
            }

            // Razor-thin progress edge along bottom of compact dock
            Box(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .fillMaxWidth()
                    .height(3.dp)
                    .background(palette.border),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(progress)
                        .height(3.dp)
                        .background(accent),
                )
            }
        } else {
            // Fullscreen deck layout inside the exact same morphing container
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .alpha(expandedAlpha)
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = track?.title ?: "Nothing Playing",
                                color = palette.textPrimary,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            if (playback.isPlaying) {
                                Spacer(Modifier.width(8.dp))
                                EqualizerBars(color = accent, isPlaying = true)
                            }
                        }
                        Spacer(Modifier.height(2.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = track?.artist.orEmpty(),
                                color = palette.textSecondary,
                                fontSize = 13.sp,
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
                                    else -> palette.textSecondary
                                }
                                Text(
                                    text = badge,
                                    color = badgeColor,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    softWrap = false,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(badgeColor.copy(alpha = 0.14f))
                                        .padding(horizontal = 6.dp, vertical = 1.5.dp),
                                )
                            }
                        }
                    }
                    IconButton(onClick = onToggleLike, modifier = Modifier.size(38.dp)) {
                        Icon(
                            if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                            contentDescription = "Like",
                            tint = if (isLiked) Color(0xFFFB7185) else palette.textPrimary,
                            modifier = Modifier.size(21.dp),
                        )
                    }
                    Spacer(Modifier.width(6.dp))
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.09f))
                            .border(0.8.dp, palette.border, CircleShape)
                            .clickable(onClick = onOpenAddPlaylist),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = "Add to playlist", tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                    }
                    Spacer(Modifier.width(8.dp))
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(palette.textPrimary.copy(alpha = 0.09f))
                            .border(0.8.dp, palette.border, CircleShape)
                            .clickable(onClick = onOpenMore),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.MoreHoriz, contentDescription = "More", tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                    }
                }

                // Sleek Apple-Music-style thin rounded scrubber + circular thumb
                Column {
                    val shownFrac = (dragSeek ?: progress).coerceIn(0f, 1f)
                    androidx.compose.foundation.layout.BoxWithConstraints(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(26.dp)
                            .pointerInput(playback.durationMs) {
                                detectTapGestures { offset ->
                                    val frac = (offset.x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                                    onSeek((frac * playback.durationMs).toLong())
                                }
                            }
                            .pointerInput(playback.durationMs) {
                                detectHorizontalDragGestures(
                                    onDragStart = { offset ->
                                        dragSeek = (offset.x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                                    },
                                    onHorizontalDrag = { change, _ ->
                                        change.consume()
                                        dragSeek = (change.position.x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                                    },
                                    onDragEnd = {
                                        dragSeek?.let { frac -> onSeek((frac * playback.durationMs).toLong()) }
                                        dragSeek = null
                                    },
                                    onDragCancel = { dragSeek = null },
                                )
                            },
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        val thumbSize = if (dragSeek != null) 14.dp else 11.dp
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(if (dragSeek != null) 5.dp else 4.dp)
                                .clip(CircleShape)
                                .background(palette.textPrimary.copy(alpha = 0.16f)),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(shownFrac)
                                    .height(if (dragSeek != null) 5.dp else 4.dp)
                                    .clip(CircleShape)
                                    .background(accent),
                            )
                        }
                        Box(
                            modifier = Modifier
                                .padding(start = ((maxWidth - thumbSize) * shownFrac).coerceAtLeast(0.dp))
                                .size(thumbSize)
                                .shadow(6.dp, CircleShape, ambientColor = accent.copy(alpha = 0.5f))
                                .clip(CircleShape)
                                .background(accent),
                        )
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(
                            formatMs(if (dragSeek != null) (dragSeek!! * playback.durationMs).toLong() else playback.positionMs),
                            color = palette.textSecondary,
                            fontSize = 11.5.sp,
                        )
                        Text(formatMs(playback.durationMs), color = palette.textSecondary, fontSize = 11.5.sp)
                    }
                }

                // Main Transport Row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = onPrev, modifier = Modifier.size(54.dp)) {
                        Icon(Icons.Rounded.SkipPrevious, contentDescription = "Previous", tint = palette.textPrimary, modifier = Modifier.size(34.dp))
                    }
                    Spacer(Modifier.width(20.dp))
                    Box(
                        modifier = Modifier
                            .size(64.dp)
                            .shadow(14.dp, CircleShape, ambientColor = accent.copy(alpha = 0.45f))
                            .clip(CircleShape)
                            .background(accent)
                            .clickable(onClick = onTogglePlay),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (playback.isLoading) {
                            CircularProgressIndicator(strokeWidth = 2.5.dp, color = playFg, modifier = Modifier.size(26.dp))
                        } else {
                            Icon(
                                imageVector = if (playback.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = "Play/Pause",
                                tint = playFg,
                                modifier = Modifier.size(34.dp),
                            )
                        }
                    }
                    Spacer(Modifier.width(20.dp))
                    IconButton(onClick = onNext, modifier = Modifier.size(54.dp)) {
                        Icon(Icons.Rounded.SkipNext, contentDescription = "Next", tint = palette.textPrimary, modifier = Modifier.size(34.dp))
                    }
                }

                HorizontalDivider(color = palette.border)

                // Utility row: Lyrics, Devices (Glass Connect), Queue
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AnimatedVisibility(visible = true) {
                        Box(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(if (lyricsOpen) accent else Color.Transparent)
                                .clickable(onClick = onToggleLyrics)
                                .padding(horizontal = 22.dp, vertical = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Rounded.FormatQuote,
                                contentDescription = "Lyrics",
                                tint = if (lyricsOpen) playFg else palette.textPrimary,
                                modifier = Modifier.size(22.dp),
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .clickable(onClick = onOpenDevices)
                            .padding(horizontal = 22.dp, vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.Devices,
                            contentDescription = "Devices",
                            tint = palette.textPrimary,
                            modifier = Modifier.size(21.dp),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (queueOpen) accent else Color.Transparent)
                            .clickable(onClick = onToggleQueue)
                            .padding(horizontal = 22.dp, vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.QueueMusic,
                            contentDescription = "Queue",
                            tint = if (queueOpen) playFg else palette.textPrimary,
                            modifier = Modifier.size(22.dp),
                        )
                    }
                }
            }
        }
    }
}

package com.jayant.glassflow.nativeapp.ui

import android.content.Context
import android.graphics.drawable.BitmapDrawable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.palette.graphics.Palette
import coil.Coil
import coil.compose.AsyncImage
import coil.request.ImageRequest
import coil.request.SuccessResult
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

private val FALLBACK_CARD_TINTS = listOf(
    Color(0xFF5D531B), // olive gold
    Color(0xFF15388A), // royal blue
    Color(0xFF7D4B2B), // warm amber brown
    Color(0xFF5E2430), // deep burgundy
    Color(0xFF7E3A24), // terracotta
    Color(0xFF234A42), // deep teal
    Color(0xFF452E5B), // muted plum
    Color(0xFF333640), // slate charcoal
)

// Shared across tab switches so returning to Home never flashes fallback colors.
private val GLOBAL_TINT_CACHE = mutableStateMapOf<String, Color>()

/**
 * Apple Smart Stack-style vertical swipe card deck for Quick Picks.
 * Features a smooth physical peel-over arc, synchronous 120Hz drag tracking,
 * persistent artwork-sampled matte tints (zero mid-swipe color jumps),
 * and subtle alternating crate tilt on peeking neighbor cards.
 */
@Composable
fun QuickPicksStack(
    tracks: List<Track>,
    likedKeys: Set<String>,
    activeTrackKey: String?,
    isPlaying: Boolean,
    palette: GlassPalette,
    accent: Color,
    onPlayOnly: (List<Track>, Int) -> Unit,
    onPlayAndExpand: (List<Track>, Int) -> Unit,
    onTogglePlayPause: () -> Unit,
    onToggleLike: (Track) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (tracks.isEmpty()) return

    val context = LocalContext.current
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val scope = rememberCoroutineScope()

    val animPos = remember { Animatable(0f) }
    var isDragging by remember { mutableStateOf(false) }
    var dragPos by remember { mutableFloatStateOf(0f) }

    // Keep position valid when recommendations refresh or shrink
    LaunchedEffect(tracks.size) {
        val maxIdx = tracks.lastIndex.coerceAtLeast(0).toFloat()
        if (animPos.value > maxIdx) animPos.snapTo(maxIdx)
        if (dragPos > maxIdx) dragPos = maxIdx
    }

    val currentPos = if (isDragging) dragPos else animPos.value
    val settledIndex = currentPos.roundToInt().coerceIn(0, tracks.lastIndex)

    // Pre-extract ALL track tints radiating outward from current card so colors
    // are locked in before the user swipes to them (eliminates sudden color jumps).
    LaunchedEffect(tracks) {
        val ordered = tracks.indices.sortedBy { abs(it - settledIndex) }
        ordered.forEach { i ->
            val url = tracks[i].bestArtwork
            if (url.isNotBlank() && !GLOBAL_TINT_CACHE.containsKey(url)) {
                launch {
                    extractCardTint(context, url)?.let { GLOBAL_TINT_CACHE[url] = it }
                }
            }
        }
    }

    val peekStepPx = with(density) { 24.dp.toPx() }
    val deepStepPx = with(density) { 18.dp.toPx() }
    val peelLiftPx = with(density) { 84.dp.toPx() }
    val flipDistancePx = with(density) { 165.dp.toPx() }
    val stackHeight = 264.dp
    val cardHeight = 178.dp

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Quick Picks",
                color = palette.textPrimary,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(palette.surface)
                    .border(0.8.dp, palette.border, CircleShape)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = "${settledIndex + 1} / ${tracks.size}",
                    color = palette.textSecondary,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier.fillMaxWidth().height(stackHeight),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // Vertical Smart Stack deck
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .pointerInput(tracks.size) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val pointerId = down.id
                            val tracker = VelocityTracker()
                            var draggingLocal = false
                            var dragOriginY = down.position.y
                            var dragStartPos = animPos.value

                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == pointerId } ?: break
                                if (!change.pressed) break

                                val totalDx = change.position.x - down.position.x
                                val totalDy = change.position.y - down.position.y

                                if (!draggingLocal) {
                                    if (abs(totalDx) > touchSlop && abs(totalDx) > abs(totalDy) * 1.15f) {
                                        break
                                    }
                                    if (abs(totalDy) > touchSlop && abs(totalDy) > abs(totalDx)) {
                                        draggingLocal = true
                                        dragOriginY = change.position.y
                                        dragStartPos = if (isDragging) dragPos else animPos.value
                                        dragPos = dragStartPos
                                        isDragging = true
                                        tracker.resetTracking()
                                        tracker.addPosition(change.uptimeMillis, change.position)
                                        change.consume()
                                    }
                                } else {
                                    change.consume()
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    val deltaPos = -(change.position.y - dragOriginY) / flipDistancePx
                                    val raw = dragStartPos + deltaPos
                                    val maxIdx = tracks.lastIndex.toFloat()
                                    // Synchronous 120Hz update — zero coroutine-per-frame jitter
                                    dragPos = when {
                                        raw < 0f -> raw * 0.22f
                                        raw > maxIdx -> maxIdx + (raw - maxIdx) * 0.22f
                                        else -> raw
                                    }
                                }
                            }

                            if (draggingLocal) {
                                val vy = tracker.calculateVelocity().y
                                val baseIdx = dragStartPos.roundToInt().coerceIn(0, tracks.lastIndex)
                                val releasePos = dragPos
                                val moved = releasePos - dragStartPos
                                val target = when {
                                    vy < -380f -> baseIdx + 1
                                    vy > 380f -> baseIdx - 1
                                    moved > 0.24f -> baseIdx + 1
                                    moved < -0.24f -> baseIdx - 1
                                    else -> baseIdx
                                }.coerceIn(0, tracks.lastIndex)
                                if (target != baseIdx) {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                }
                                scope.launch {
                                    animPos.snapTo(releasePos)
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = target.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.86f, stiffness = 290f),
                                    )
                                }
                            }
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                val startIdx = max(0, settledIndex - 2)
                val endIdx = min(tracks.lastIndex, settledIndex + 2)

                for (idx in startIdx..endIdx) {
                    val track = tracks[idx]
                    val rel = idx - currentPos
                    val absRel = abs(rel)
                    if (absRel > 2.25f) continue

                    val isFront = idx == settledIndex && absRel < 0.45f
                    val isCurrentTrack = track.stableKey == activeTrackKey
                    val isTrackPlaying = isCurrentTrack && isPlaying
                    val isLiked = likedKeys.contains(track.stableKey)

                    val fallbackTint = FALLBACK_CARD_TINTS[abs(track.stableKey.hashCode()) % FALLBACK_CARD_TINTS.size]
                    val cachedTint = GLOBAL_TINT_CACHE[track.bestArtwork]
                    val cardTint by animateColorAsState(
                        targetValue = cachedTint ?: fallbackTint,
                        animationSpec = tween(durationMillis = if (cachedTint != null) 380 else 0),
                        label = "qpCardTint",
                    )

                    val tiltDir = if (idx % 2 == 0) 1f else -1f

                    // Smooth physical Smart Stack peel-over trajectory:
                    // - Cards leaving upward (rel in -1..0) lift clear on a sine arc and
                    //   hand off zIndex at the apex so they never pop through the deck.
                    // - Incoming cards below (rel in 0..1) glide straight forward calmly.
                    val translateYPx: Float
                    val scale: Float
                    val rotX: Float
                    val rotZ: Float
                    val z: Float

                    when {
                        rel in -1f..0f -> {
                            val t = -rel
                            val e = smoothstep(t)
                            val arc = sin(t * PI).toFloat()
                            translateYPx = -t * peekStepPx - arc * peelLiftPx
                            scale = 1f - e * 0.06f
                            rotX = -arc * 7.5f
                            rotZ = tiltDir * 2.1f * e
                            z = if (t < 0.5f) 20f - t else 10f - t
                        }
                        rel in 0f..1f -> {
                            val t = rel
                            val e = smoothstep(t)
                            translateYPx = t * peekStepPx
                            scale = 1f - e * 0.06f
                            rotX = 0f
                            rotZ = tiltDir * 2.1f * e
                            z = 12f - t
                        }
                        else -> {
                            val sign = if (rel < 0f) -1f else 1f
                            val extra = (absRel - 1f).coerceAtMost(1.3f)
                            translateYPx = sign * (peekStepPx + extra * deepStepPx)
                            scale = (0.94f - extra * 0.055f).coerceAtLeast(0.84f)
                            rotX = 0f
                            rotZ = tiltDir * 2.1f
                            z = 8f - absRel
                        }
                    }

                    // Keep front + adjacent peeking cards 100% solid opaque (zero ghost text)
                    val cardAlpha = when {
                        absRel <= 1.55f -> 1f
                        absRel <= 2.15f -> 1f - (absRel - 1.55f) / 0.60f
                        else -> 0f
                    }

                    QuickPickCard(
                        track = track,
                        cardTint = cardTint,
                        isPlaying = isTrackPlaying,
                        isLiked = isLiked,
                        accent = accent,
                        elevation = (18f - absRel * 4.5f).coerceAtLeast(3f),
                        onCardClick = {
                            if (isFront) {
                                onPlayAndExpand(tracks, idx)
                            } else {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                scope.launch {
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = idx.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.86f, stiffness = 290f),
                                    )
                                }
                            }
                        },
                        onPlayClick = {
                            if (isFront) {
                                if (isCurrentTrack) onTogglePlayPause() else onPlayOnly(tracks, idx)
                            } else {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                scope.launch {
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = idx.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.86f, stiffness = 290f),
                                    )
                                }
                            }
                        },
                        onLikeClick = {
                            if (isFront) {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                onToggleLike(track)
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(cardHeight)
                            .zIndex(z)
                            .graphicsLayer {
                                translationY = translateYPx
                                scaleX = scale
                                scaleY = scale
                                rotationX = rotX
                                rotationZ = rotZ
                                cameraDistance = 14f * density.density
                                alpha = cardAlpha
                            },
                    )
                }
            }

            Spacer(Modifier.width(10.dp))

            // Vertical Smart Stack dot rail (windowed to max 7 dots)
            SmartStackDotRail(
                count = tracks.size,
                activeIndex = settledIndex,
                accent = accent,
                palette = palette,
            )
        }
    }
}

private fun smoothstep(x: Float): Float {
    val t = x.coerceIn(0f, 1f)
    return t * t * (3f - 2f * t)
}

@Composable
private fun QuickPickCard(
    track: Track,
    cardTint: Color,
    isPlaying: Boolean,
    isLiked: Boolean,
    accent: Color,
    elevation: Float,
    onCardClick: () -> Unit,
    onPlayClick: () -> Unit,
    onLikeClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(24.dp)
    val topColor = shiftBrightness(cardTint, 1.08f)
    val bottomColor = shiftBrightness(cardTint, 0.85f)
    val likeScale by animateFloatAsState(
        targetValue = if (isLiked) 1.04f else 1f,
        animationSpec = spring(dampingRatio = 0.6f, stiffness = 500f),
        label = "qpLikeScale",
    )

    val metaLine = remember(track.album, track.duration, track.reason) {
        buildList {
            track.album?.takeIf { it.isNotBlank() }?.let { add(it) }
                ?: track.reason?.takeIf { it.isNotBlank() }?.let { add(it) }
            if (track.duration > 0) add(formatSec(track.duration))
        }.joinToString(" · ")
    }

    Box(
        modifier = modifier
            .shadow(elevation.dp, shape, ambientColor = Color.Black.copy(alpha = 0.55f), spotColor = Color.Black.copy(alpha = 0.55f))
            .clip(shape)
            .background(Brush.verticalGradient(listOf(topColor, bottomColor)))
            .border(1.dp, Color.White.copy(alpha = 0.14f), shape)
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onCardClick,
            )
            .padding(horizontal = 16.dp, vertical = 15.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxSize(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f).fillMaxHeight(),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Text(
                        text = track.title,
                        color = Color.White,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.ExtraBold,
                        lineHeight = 22.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = track.artist,
                        color = Color.White.copy(alpha = 0.86f),
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (metaLine.isNotEmpty()) {
                        Spacer(Modifier.height(3.dp))
                        Text(
                            text = metaLine,
                            color = Color.White.copy(alpha = 0.62f),
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                // Bottom-left quick action pills: Play (plays inline) & Like
                Row(
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val playBg = if (isPlaying) Color.White else Color.White.copy(alpha = 0.22f)
                    val playFg = if (isPlaying) Color(0xFF0B0B10) else Color.White
                    Row(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(playBg)
                            .border(0.8.dp, Color.White.copy(alpha = if (isPlaying) 0f else 0.24f), CircleShape)
                            .clickable(onClick = onPlayClick)
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                            contentDescription = if (isPlaying) "Pause" else "Play",
                            tint = playFg,
                            modifier = Modifier.size(15.dp),
                        )
                        Spacer(Modifier.width(3.dp))
                        Text(
                            text = if (isPlaying) "PAUSE" else "PLAY",
                            color = playFg,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.4.sp,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }

                    val likeBg = if (isLiked) Color(0xFFFF4F6D).copy(alpha = 0.28f) else Color.White.copy(alpha = 0.16f)
                    val likeBorder = if (isLiked) Color(0xFFFF8CA0).copy(alpha = 0.55f) else Color.White.copy(alpha = 0.22f)
                    val likeFg = if (isLiked) Color(0xFFFFDDE4) else Color.White
                    Row(
                        modifier = Modifier
                            .graphicsLayer { scaleX = likeScale; scaleY = likeScale }
                            .clip(CircleShape)
                            .background(likeBg)
                            .border(0.8.dp, likeBorder, CircleShape)
                            .clickable(onClick = onLikeClick)
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                            contentDescription = if (isLiked) "Unlike" else "Like",
                            tint = if (isLiked) Color(0xFFFF6B86) else likeFg,
                            modifier = Modifier.size(13.5.dp),
                        )
                        Spacer(Modifier.width(3.dp))
                        Text(
                            text = if (isLiked) "LIKED" else "LIKE",
                            color = likeFg,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.4.sp,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
            }

            Spacer(Modifier.width(12.dp))

            // Right square album cover (tapping opens fullscreen + plays)
            Box(
                modifier = Modifier
                    .size(112.dp)
                    .shadow(10.dp, RoundedCornerShape(18.dp))
                    .clip(RoundedCornerShape(18.dp))
                    .background(Color.Black.copy(alpha = 0.28f))
                    .border(0.8.dp, Color.White.copy(alpha = 0.18f), RoundedCornerShape(18.dp)),
            ) {
                AsyncImage(
                    model = track.bestArtwork,
                    contentDescription = track.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                if (isPlaying) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .padding(7.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.62f))
                            .padding(horizontal = 7.dp, vertical = 5.dp),
                    ) {
                        EqualizerBars(color = accent, isPlaying = true)
                    }
                }
            }
        }
    }
}

@Composable
private fun SmartStackDotRail(
    count: Int,
    activeIndex: Int,
    accent: Color,
    palette: GlassPalette,
) {
    val maxDots = 7
    val visibleCount = min(count, maxDots)
    val windowStart = when {
        count <= maxDots -> 0
        activeIndex < maxDots / 2 -> 0
        activeIndex > count - maxDots / 2 - 1 -> count - maxDots
        else -> activeIndex - maxDots / 2
    }

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        for (i in 0 until visibleCount) {
            val realIdx = windowStart + i
            val isActive = realIdx == activeIndex
            val h by animateDpAsState(
                targetValue = if (isActive) 18.dp else 5.dp,
                animationSpec = spring(dampingRatio = 0.72f, stiffness = 420f),
                label = "dotHeight",
            )
            val color = if (isActive) {
                if (palette.isLight) palette.textPrimary else accent
            } else {
                palette.textPrimary.copy(alpha = 0.24f)
            }
            Box(
                modifier = Modifier
                    .width(5.dp)
                    .height(h)
                    .clip(CircleShape)
                    .background(color),
            )
        }
    }
}

private fun shiftBrightness(color: Color, factor: Float): Color {
    return Color(
        red = (color.red * factor).coerceIn(0f, 1f),
        green = (color.green * factor).coerceIn(0f, 1f),
        blue = (color.blue * factor).coerceIn(0f, 1f),
        alpha = color.alpha,
    )
}

private suspend fun extractCardTint(context: Context, url: String): Color? =
    withContext(Dispatchers.IO) {
        try {
            val loader = Coil.imageLoader(context)
            val req = ImageRequest.Builder(context)
                .data(url)
                .allowHardware(false)
                .size(96)
                .build()
            val result = loader.execute(req)
            val bmp = ((result as? SuccessResult)?.drawable as? BitmapDrawable)?.bitmap ?: return@withContext null
            val pal = Palette.from(bmp).clearFilters().generate()
            val swatch = pal.darkMutedSwatch
                ?: pal.mutedSwatch
                ?: pal.vibrantSwatch
                ?: pal.dominantSwatch
                ?: return@withContext null
            val hsv = FloatArray(3)
            android.graphics.Color.colorToHSV(swatch.rgb, hsv)
            if (hsv[1] < 0.12f) {
                return@withContext Color(0xFF32333A)
            }
            hsv[1] = hsv[1].coerceIn(0.38f, 0.70f)
            hsv[2] = hsv[2].coerceIn(0.32f, 0.54f)
            Color(android.graphics.Color.HSVToColor(hsv))
        } catch (_: Throwable) {
            null
        }
    }

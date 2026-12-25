package com.jayant.glassflow.nativeapp.ui

import android.content.Context
import android.graphics.drawable.BitmapDrawable
import android.os.Build
import android.view.HapticFeedbackConstants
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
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
 * Supports two distinct gestures & haptic signatures:
 * - Single swipe / short flick: advances +/-1 card with a crisp CLOCK_TICK detent.
 * - Longer continuous scroll / strong fling: scrubs multiple cards with soft
 *   TEXT_HANDLE_MOVE ticks per card passed and a heavier LONG_PRESS settle thump.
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
    val view = LocalView.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val scope = rememberCoroutineScope()

    val animPos = remember { Animatable(0f) }
    var isDragging by remember { mutableStateOf(false) }
    var dragPos by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(tracks.size) {
        val maxIdx = tracks.lastIndex.coerceAtLeast(0).toFloat()
        if (animPos.value > maxIdx) animPos.snapTo(maxIdx)
        if (dragPos > maxIdx) dragPos = maxIdx
    }

    val currentPos = if (isDragging) dragPos else animPos.value
    val settledIndex = currentPos.roundToInt().coerceIn(0, tracks.lastIndex)

    // Pre-extract ALL track tints radiating outward from current card so colors
    // are locked in before the user swipes to them (zero mid-swipe color jumps).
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

    val peekStepPx = with(density) { 16.dp.toPx() }
    val deepStepPx = with(density) { 11.dp.toPx() }
    val peelLiftPx = with(density) { 78.dp.toPx() }
    // Slightly tighter drag-per-card so a longer vertical drag easily scrubs 3–5 cards
    val dragCardPx = with(density) { 110.dp.toPx() }
    val stackHeight = 228.dp
    val cardHeight = 172.dp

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

        Spacer(Modifier.height(6.dp))

        Row(
            modifier = Modifier.fillMaxWidth().height(stackHeight),
            verticalAlignment = Alignment.CenterVertically,
        ) {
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
                            var lastPassedIdx = dragStartPos.roundToInt()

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
                                        lastPassedIdx = dragStartPos.roundToInt().coerceIn(0, tracks.lastIndex)
                                        isDragging = true
                                        tracker.resetTracking()
                                        tracker.addPosition(change.uptimeMillis, change.position)
                                        change.consume()
                                    }
                                } else {
                                    change.consume()
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    val deltaPos = -(change.position.y - dragOriginY) / dragCardPx
                                    val raw = dragStartPos + deltaPos
                                    val maxIdx = tracks.lastIndex.toFloat()
                                    val bounded = when {
                                        raw < 0f -> raw * 0.22f
                                        raw > maxIdx -> maxIdx + (raw - maxIdx) * 0.22f
                                        else -> raw
                                    }
                                    dragPos = bounded

                                    // Ultra-soft scrub tick whenever dragging across another card boundary
                                    val curRounded = bounded.roundToInt().coerceIn(0, tracks.lastIndex)
                                    if (curRounded != lastPassedIdx) {
                                        lastPassedIdx = curRounded
                                        val tick = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                                            HapticFeedbackConstants.TEXT_HANDLE_MOVE
                                        } else {
                                            HapticFeedbackConstants.KEYBOARD_TAP
                                        }
                                        view.performHapticFeedback(tick)
                                    }
                                }
                            }

                            if (draggingLocal) {
                                val vy = tracker.calculateVelocity().y
                                val baseIdx = dragStartPos.roundToInt().coerceIn(0, tracks.lastIndex)
                                val releasePos = dragPos
                                val moved = releasePos - dragStartPos

                                val target = when {
                                    // Long continuous drag (scrubbed >= 1.35 cards) -> land right where finger stopped
                                    abs(moved) >= 1.35f -> {
                                        val proj = if (abs(vy) > 1400f) (-vy / 1100f).roundToInt().coerceIn(-3, 3) else 0
                                        (releasePos.roundToInt() + proj)
                                    }
                                    // Strong fast fling -> jump multiple cards proportionally
                                    abs(vy) >= 2200f -> {
                                        val jump = (-vy / 950f).roundToInt().coerceIn(-5, 5)
                                        baseIdx + jump
                                    }
                                    // Crisp single swipe / short flick -> move exactly +/-1 card
                                    vy < -360f || moved > 0.25f -> baseIdx + 1
                                    vy > 360f || moved < -0.25f -> baseIdx - 1
                                    else -> baseIdx
                                }.coerceIn(0, tracks.lastIndex)

                                val steps = abs(target - baseIdx)
                                if (steps == 1) {
                                    // Crisp light detent for single-card swipe
                                    view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                } else if (steps >= 2) {
                                    // Distinct firm thump for multi-card long scroll / power-fling
                                    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                }

                                val animSpec = if (steps >= 2) {
                                    spring<Float>(dampingRatio = 0.88f, stiffness = 240f)
                                } else {
                                    spring(dampingRatio = 0.86f, stiffness = 300f)
                                }

                                scope.launch {
                                    animPos.snapTo(releasePos)
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = target.toFloat(),
                                        animationSpec = animSpec,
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
                            scale = 1f - e * 0.055f
                            rotX = -arc * 7f
                            rotZ = tiltDir * 1.9f * e
                            z = if (t < 0.5f) 20f - t else 10f - t
                        }
                        rel in 0f..1f -> {
                            val t = rel
                            val e = smoothstep(t)
                            translateYPx = t * peekStepPx
                            scale = 1f - e * 0.055f
                            rotX = 0f
                            rotZ = tiltDir * 1.9f * e
                            z = 12f - t
                        }
                        else -> {
                            val sign = if (rel < 0f) -1f else 1f
                            val extra = (absRel - 1f).coerceAtMost(1.3f)
                            translateYPx = sign * (peekStepPx + extra * deepStepPx)
                            scale = (0.945f - extra * 0.05f).coerceAtLeast(0.85f)
                            rotX = 0f
                            rotZ = tiltDir * 1.9f
                            z = 8f - absRel
                        }
                    }

                    // Keep matte sleeve solid opaque; fade inner text/pills so peeking
                    // cards show clean colored edges with zero clipped titles or buttons.
                    val cardAlpha = when {
                        absRel <= 1.55f -> 1f
                        absRel <= 2.15f -> 1f - (absRel - 1.55f) / 0.60f
                        else -> 0f
                    }
                    val contentAlpha = (1f - absRel * 2.1f).coerceIn(0f, 1f)

                    QuickPickCard(
                        track = track,
                        cardTint = cardTint,
                        contentAlpha = contentAlpha,
                        isPlaying = isTrackPlaying,
                        isLiked = isLiked,
                        accent = accent,
                        elevation = (16f - absRel * 4f).coerceAtLeast(3f),
                        onCardClick = {
                            if (isFront) {
                                onPlayAndExpand(tracks, idx)
                            } else {
                                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                scope.launch {
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = idx.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.86f, stiffness = 300f),
                                    )
                                }
                            }
                        },
                        onPlayClick = {
                            if (isFront) {
                                if (isCurrentTrack) onTogglePlayPause() else onPlayOnly(tracks, idx)
                            } else {
                                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                scope.launch {
                                    isDragging = false
                                    animPos.animateTo(
                                        targetValue = idx.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.86f, stiffness = 300f),
                                    )
                                }
                            }
                        },
                        onLikeClick = {
                            if (isFront) {
                                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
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

            Spacer(Modifier.width(8.dp))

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
    contentAlpha: Float,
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
    val topColor = shiftBrightness(cardTint, 1.07f)
    val bottomColor = shiftBrightness(cardTint, 0.86f)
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
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxSize().graphicsLayer { alpha = contentAlpha },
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
                        fontSize = 18.5.sp,
                        fontWeight = FontWeight.ExtraBold,
                        lineHeight = 21.5.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = track.artist,
                        color = Color.White.copy(alpha = 0.86f),
                        fontSize = 13.sp,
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
                            .background(Color.Black.copy(alpha = 0.72f))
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
                targetValue = if (isActive) 16.dp else 4.dp,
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
                    .width(4.dp)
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
            // Prefer vibrant/signature album hues so covers like SOUR stay violet, not shadow-brown.
            val swatch = pal.vibrantSwatch
                ?: pal.lightVibrantSwatch
                ?: pal.mutedSwatch
                ?: pal.darkMutedSwatch
                ?: pal.dominantSwatch
                ?: return@withContext null
            val hsv = FloatArray(3)
            android.graphics.Color.colorToHSV(swatch.rgb, hsv)
            if (hsv[1] < 0.12f) {
                return@withContext Color(0xFF32333A)
            }
            hsv[1] = hsv[1].coerceIn(0.40f, 0.72f)
            hsv[2] = hsv[2].coerceIn(0.34f, 0.54f)
            Color(android.graphics.Color.HSVToColor(hsv))
        } catch (_: Throwable) {
            null
        }
    }

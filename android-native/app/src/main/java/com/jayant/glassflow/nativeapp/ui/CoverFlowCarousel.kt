package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.rememberAudioReactiveState
import com.jayant.glassflow.nativeapp.theme.ArtworkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 120Hz GPU-accelerated 3D Cover-Flow Carousel with:
 * - 6-second idle card tuck (side cards hide behind active hero cover)
 * - Skip while idle-hidden choreography: zoom-out -> emerge -> slide
 * - Horizontal velocity-tracked drag + spring snap
 * - Vertical pull-down dismiss (zero horizontal drift)
 * - Optional spinning CD/vinyl disc mode
 */
@Composable
fun CoverFlowCarousel(
    tracks: List<Track>,
    activeIndex: Int,
    isPlaying: Boolean,
    cdMode: Boolean,
    artworkColors: ArtworkColors,
    accent: Color,
    forceTuck: Boolean,
    onSelectIndex: (Int) -> Unit,
    onTogglePlay: () -> Unit,
    onDismissDrag: (Float) -> Unit,
    onDismissRelease: (Boolean) -> Unit,
    onUserInteract: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (tracks.isEmpty()) return
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val cardSizeDp = 296.dp
    val cardSizePx = with(density) { cardSizeDp.toPx() }

    val position = remember { Animatable(activeIndex.coerceAtLeast(0).toFloat()) }
    var idleHidden by remember { mutableStateOf(false) }
    var interactionTick by remember { mutableIntStateOf(0) }
    var isDraggingH by remember { mutableStateOf(false) }

    // Continuous 33rpm-style CD rotation that freezes cleanly when paused
    var cdAngle by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(cdMode, isPlaying) {
        if (!cdMode || !isPlaying) return@LaunchedEffect
        var last = androidx.compose.runtime.withFrameNanos { it }
        while (true) {
            val now = androidx.compose.runtime.withFrameNanos { it }
            val dt = (now - last) / 1_000_000_000f
            last = now
            cdAngle = (cdAngle + dt * 42f) % 360f
        }
    }

    // 6-second idle timer: tuck neighbor cards smoothly behind active cover
    LaunchedEffect(interactionTick, forceTuck, isDraggingH, activeIndex) {
        if (forceTuck) {
            idleHidden = true
            return@LaunchedEffect
        }
        if (isDraggingH) {
            idleHidden = false
            return@LaunchedEffect
        }
        delay(6000L)
        idleHidden = true
    }

    // Choreography when activeIndex changes: zoom-out -> emerge -> slide if currently hidden!
    LaunchedEffect(activeIndex) {
        val target = activeIndex.coerceIn(0, tracks.lastIndex).toFloat()
        if (abs(position.value - target) < 0.01f) return@LaunchedEffect
        if (idleHidden && !forceTuck) {
            idleHidden = false
            // 1. Zoom-out & 2. Emerge neighbor cards behind hero cover
            delay(280L)
        }
        // 3. Slide smoothly to target cover with spring physics
        position.animateTo(
            targetValue = target,
            animationSpec = spring(
                dampingRatio = 0.80f,
                stiffness = 260f,
            ),
        )
    }

    val tuckProgress by animateFloatAsState(
        targetValue = if (idleHidden || forceTuck) 1f else 0f,
        animationSpec = if (idleHidden || forceTuck) {
            tween(durationMillis = 480, easing = LinearEasing)
        } else {
            spring(dampingRatio = 0.78f, stiffness = 240f)
        },
        label = "tuckProgress",
    )

    val heroBoost by animateFloatAsState(
        targetValue = if (idleHidden && !forceTuck) 1.075f else 1f,
        animationSpec = spring(dampingRatio = 0.78f, stiffness = 210f),
        label = "heroBoost",
    )

    val currentPos = position.value
    val centerIdx = currentPos.roundToInt().coerceIn(0, tracks.lastIndex)
    val startIdx = (centerIdx - 2).coerceAtLeast(0)
    val endIdx = (centerIdx + 2).coerceAtMost(tracks.lastIndex)
    val haptics = rememberGlassHaptics()
    val latestActiveIndex by rememberUpdatedState(activeIndex)
    val latestOnSelectIndex by rememberUpdatedState(onSelectIndex)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(350.dp)
            .pointerInput(tracks.size) {
                val tracker = VelocityTracker()
                var lastDetent = -1
                detectHorizontalDragGestures(
                    onDragStart = {
                        isDraggingH = true
                        idleHidden = false
                        interactionTick++
                        onUserInteract()
                        tracker.resetTracking()
                        lastDetent = position.value.roundToInt()
                    },
                    onHorizontalDrag = { change, dragAmount ->
                        change.consume()
                        tracker.addPosition(change.uptimeMillis, change.position)
                        val delta = -dragAmount / (cardSizePx * 0.78f)
                        val next = (position.value + delta).coerceIn(-0.35f, tracks.lastIndex + 0.35f)
                        val detent = next.roundToInt().coerceIn(0, tracks.lastIndex)
                        if (detent != lastDetent) {
                            lastDetent = detent
                            haptics.tick()
                        }
                        scope.launch { position.snapTo(next) }
                    },
                    onDragEnd = {
                        isDraggingH = false
                        val velX = tracker.calculateVelocity().x
                        val projected = position.value - (velX / (cardSizePx * 4.2f)).coerceIn(-1.4f, 1.4f)
                        val snapped = projected.roundToInt().coerceIn(0, tracks.lastIndex)
                        interactionTick++
                        scope.launch {
                            position.animateTo(
                                snapped.toFloat(),
                                animationSpec = spring(dampingRatio = 0.80f, stiffness = 280f),
                            )
                        }
                        if (snapped != latestActiveIndex) {
                            haptics.tick()
                            latestOnSelectIndex(snapped)
                        }
                    },
                    onDragCancel = {
                        isDraggingH = false
                        scope.launch {
                            position.animateTo(
                                latestActiveIndex.coerceIn(0, tracks.lastIndex).toFloat(),
                                animationSpec = spring(dampingRatio = 0.80f, stiffness = 280f),
                            )
                        }
                    },
                )
            }
            .pointerInput(Unit) {
                var totalDy = 0f
                detectVerticalDragGestures(
                    onDragStart = {
                        totalDy = 0f
                        interactionTick++
                        onUserInteract()
                    },
                    onVerticalDrag = { change, dragAmount ->
                        val next = (totalDy + dragAmount).coerceAtLeast(0f)
                        if (next > 0f) {
                            change.consume()
                            totalDy = next
                            onDismissDrag(totalDy)
                        }
                    },
                    onDragEnd = {
                        val dismiss = totalDy > 140f
                        totalDy = 0f
                        onDismissRelease(dismiss)
                    },
                    onDragCancel = {
                        totalDy = 0f
                        onDismissRelease(false)
                    },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        // Desktop-style music-reactive aurora halo pulsing behind the hero cover
        val audio = rememberAudioReactiveState(isPlaying)
        BreathingCoverHalo(
            colors = artworkColors,
            isPlaying = isPlaying,
            modifier = Modifier
                .align(Alignment.Center)
                .zIndex(0f),
        )

        for (i in startIdx..endIdx) {
            val offset = i - currentPos
            val absOff = abs(offset)
            val isCenter = i == centerIdx
            val spread = 1f - tuckProgress
            val tx = offset * cardSizePx * 0.72f * spread
            val baseScale = (1f - absOff * 0.22f).coerceAtLeast(0.62f)
            val tuckedScale = if (isCenter) heroBoost else (0.76f - absOff * 0.06f).coerceAtLeast(0.55f)
            val finalScale = baseScale + (tuckedScale - baseScale) * tuckProgress
            val rotY = (-offset * 24f * spread).coerceIn(-36f, 36f)
            val alpha = if (isCenter) 1f else ((1f - absOff * 0.28f) * (1f - tuckProgress * 0.96f)).coerceIn(0f, 1f)
            val z = (10f - absOff * 2f) + if (isCenter) 2f else 0f

            val track = tracks[i]
            val shape = if (cdMode && isCenter) CircleShape else RoundedCornerShape(28.dp)

            Box(
                modifier = Modifier
                    .size(cardSizeDp)
                    .zIndex(z)
                    .graphicsLayer {
                        val audioPump = if (isCenter && isPlaying) 1f + audio.bass * 0.014f + audio.beat * 0.022f else 1f
                        translationX = tx
                        scaleX = finalScale * audioPump
                        scaleY = finalScale * audioPump
                        rotationY = rotY
                        rotationZ = if (cdMode && isCenter) cdAngle else 0f
                        this.alpha = alpha
                        cameraDistance = 14f * density.density
                    }
                    .shadow(
                        elevation = if (isCenter) 28.dp else 10.dp,
                        shape = shape,
                        ambientColor = accent.copy(alpha = 0.45f),
                        spotColor = accent.copy(alpha = 0.55f),
                    )
                    .clip(shape)
                    .background(Color(0xFF14141B))
                    .border(
                        width = if (isCenter) 1.dp else 0.7.dp,
                        color = Color.White.copy(alpha = if (isCenter) 0.24f else 0.12f),
                        shape = shape,
                    )
                    .clickable {
                        interactionTick++
                        onUserInteract()
                        if (idleHidden && !forceTuck) {
                            idleHidden = false
                        } else if (i == activeIndex) {
                            onTogglePlay()
                        } else {
                            haptics.tick()
                            onSelectIndex(i)
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                AsyncImage(
                    model = track.bestArtwork,
                    contentDescription = track.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                if (cdMode && isCenter) {
                    // Authentic vinyl/CD center hub
                    Box(
                        modifier = Modifier
                            .size(64.dp)
                            .clip(CircleShape)
                            .background(
                                Brush.radialGradient(
                                    listOf(Color(0xFF0A0A0E), Color(0xFF1C1C24), Color.White.copy(alpha = 0.3f))
                                )
                            )
                            .border(2.dp, Color.White.copy(alpha = 0.35f), CircleShape),
                    )
                }
            }
        }
    }
}

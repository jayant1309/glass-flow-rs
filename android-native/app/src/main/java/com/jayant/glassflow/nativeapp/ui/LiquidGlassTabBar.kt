package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jayant.glassflow.nativeapp.AppTab
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * iOS 26-style Liquid Glass floating capsule tab bar.
 * - Tap any tab to spring-slide straight there.
 * - Press & hold anywhere, then drag left/right to lift the refracting glass lens pill
 *   with velocity squash-and-stretch, specular rim highlights, continuous icon magnification,
 *   and crisp haptic detents at every tab boundary.
 */
@Composable
fun LiquidGlassTabBar(
    currentTab: AppTab,
    palette: GlassPalette,
    accent: Color,
    haptics: GlassHaptics,
    onSelectTab: (AppTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    val tabs = AppTab.entries
    val tabCount = tabs.size
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current

    val currentTabState by rememberUpdatedState(currentTab)
    val onSelectTabState by rememberUpdatedState(onSelectTab)

    val pillPos = remember { Animatable(currentTab.ordinal.toFloat()) }
    var isPressed by remember { mutableStateOf(false) }
    var isDragging by remember { mutableStateOf(false) }
    var velocityStretch by remember { mutableFloatStateOf(0f) }

    // Keep resting pill synced when tab changes externally (e.g., Back button).
    LaunchedEffect(currentTab) {
        if (!isDragging) {
            pillPos.animateTo(
                targetValue = currentTab.ordinal.toFloat(),
                animationSpec = spring(dampingRatio = 0.76f, stiffness = 380f),
            )
        }
    }

    // Smoothly lift the glass droplet above the capsule when held/dragged.
    val lift by animateFloatAsState(
        targetValue = when {
            isDragging -> 1f
            isPressed -> 0.55f
            else -> 0f
        },
        animationSpec = spring(dampingRatio = 0.70f, stiffness = 420f),
        label = "glassLensLift",
    )

    // Smoothly relax velocity squash/stretch back to zero.
    val smoothStretch by animateFloatAsState(
        targetValue = velocityStretch,
        animationSpec = spring(dampingRatio = 0.65f, stiffness = 340f),
        label = "glassLensStretch",
    )

    val barBorderBrush = remember(palette.isLight, palette.border) {
        Brush.verticalGradient(
            listOf(
                Color.White.copy(alpha = if (palette.isLight) 0.72f else 0.24f),
                palette.border,
                Color.White.copy(alpha = if (palette.isLight) 0.35f else 0.08f),
            )
        )
    }

    // Outer capsule does NOT clip overflowing children so the lifted lens floats like iOS glass.
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(64.dp)
            .shadow(18.dp, CircleShape)
            .background(palette.surfaceStrong, CircleShape)
            .border(1.dp, barBorderBrush, CircleShape)
            .padding(5.dp),
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(tabCount) {
                    val slop = viewConfiguration.touchSlop
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        val trackW = size.width.toFloat().coerceAtLeast(1f)
                        val slotW = trackW / tabCount.toFloat()
                        val downSlot = (down.position.x / slotW).toInt().coerceIn(0, tabCount - 1)
                        val startX = down.position.x
                        var lastX = down.position.x
                        var lastTime = down.uptimeMillis
                        var dragged = false
                        var lastDetent = currentTabState.ordinal
                        val pointerId = down.id

                        isPressed = true
                        // Subtle immediate pickup feel if holding near current tab
                        if (downSlot == currentTabState.ordinal) {
                            haptics.tick()
                        }

                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == pointerId } ?: break

                            if (change.changedToUpIgnoreConsumed()) {
                                val targetIdx = if (dragged) {
                                    pillPos.value.roundToInt().coerceIn(0, tabCount - 1)
                                } else {
                                    downSlot
                                }
                                isPressed = false
                                isDragging = false
                                velocityStretch = 0f
                                if (targetIdx != currentTabState.ordinal && !dragged) {
                                    haptics.tick()
                                }
                                onSelectTabState(tabs[targetIdx])
                                scope.launch {
                                    pillPos.animateTo(
                                        targetValue = targetIdx.toFloat(),
                                        animationSpec = spring(dampingRatio = 0.72f, stiffness = 360f),
                                    )
                                }
                                break
                            }

                            val x = change.position.x
                            val now = change.uptimeMillis
                            if (!dragged && abs(x - startX) > slop) {
                                dragged = true
                                isDragging = true
                                lastDetent = ((x / slotW) - 0.5f).roundToInt().coerceIn(0, tabCount - 1)
                                haptics.tick()
                            }

                            if (dragged) {
                                change.consume()
                                // Track finger smoothly with subtle rubber-band stretch at edges.
                                val rawSlot = (x / slotW) - 0.5f
                                val clamped = when {
                                    rawSlot < 0f -> rawSlot * 0.22f
                                    rawSlot > tabCount - 1f -> (tabCount - 1f) + (rawSlot - (tabCount - 1f)) * 0.22f
                                    else -> rawSlot
                                }
                                val dt = (now - lastTime).coerceAtLeast(8L).toFloat()
                                val vx = abs(x - lastX) / dt // px per ms
                                velocityStretch = (vx * 0.085f).coerceIn(0f, 0.14f)

                                val detent = rawSlot.roundToInt().coerceIn(0, tabCount - 1)
                                if (detent != lastDetent) {
                                    lastDetent = detent
                                    haptics.tick()
                                }

                                scope.launch { pillPos.snapTo(clamped) }
                            }

                            lastX = x
                            lastTime = now
                        }

                        isPressed = false
                        isDragging = false
                        velocityStretch = 0f
                    }
                },
        ) {
            val tabWidthDp = maxWidth / tabCount
            val tabWidthPx = with(density) { tabWidthDp.toPx() }
            val currentPos = pillPos.value

            // Refracting Liquid Glass lens droplet
            val lensScaleX = 1f + lift * 0.07f + smoothStretch
            val lensScaleY = 1f + lift * 0.20f - smoothStretch * 0.30f

            Box(
                modifier = Modifier
                    .offset {
                        IntOffset(x = (currentPos * tabWidthPx).roundToInt(), y = 0)
                    }
                    .width(tabWidthDp)
                    .height(54.dp)
                    .graphicsLayer {
                        scaleX = lensScaleX
                        scaleY = lensScaleY
                        shadowElevation = lift * with(density) { 14.dp.toPx() }
                        shape = CircleShape
                        clip = false
                    },
            ) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val corner = CornerRadius(size.height / 2f, size.height / 2f)
                    val tintBaseAlpha = if (palette.isLight) 0.14f else 0.22f
                    val lensTintAlpha = tintBaseAlpha * (1f - lift * 0.38f)

                    // Base soft tint (rest) blends into clearer glass core (lifted)
                    drawRoundRect(
                        color = accent.copy(alpha = lensTintAlpha),
                        cornerRadius = corner,
                    )

                    // Translucent liquid glass body sheen
                    val sheenAlphaTop = (if (palette.isLight) 0.56f else 0.16f) + lift * (if (palette.isLight) 0.30f else 0.22f)
                    val sheenAlphaMid = 0.02f + lift * 0.05f
                    val sheenAlphaBot = (if (palette.isLight) 0.24f else 0.06f) + lift * 0.16f
                    drawRoundRect(
                        brush = Brush.verticalGradient(
                            0f to Color.White.copy(alpha = sheenAlphaTop),
                            0.46f to Color.White.copy(alpha = sheenAlphaMid),
                            1f to accent.copy(alpha = sheenAlphaBot),
                        ),
                        cornerRadius = corner,
                    )

                    // Subtle diagonal specular highlight crescent inside lifted glass lens
                    if (lift > 0.04f) {
                        drawRoundRect(
                            brush = Brush.radialGradient(
                                colors = listOf(
                                    Color.White.copy(alpha = 0.34f * lift),
                                    Color.Transparent,
                                ),
                                center = Offset(size.width * 0.32f, size.height * 0.24f),
                                radius = size.width * 0.55f,
                            ),
                            topLeft = Offset(1.dp.toPx(), 1.dp.toPx()),
                            size = Size(size.width - 2.dp.toPx(), size.height - 2.dp.toPx()),
                            cornerRadius = corner,
                        )
                    }

                    // Crisp refracting rim border (brightens dynamically when lifted)
                    val strokeW = (0.9f + lift * 0.65f).dp.toPx()
                    val rimTopAlpha = if (palette.isLight) (0.70f + lift * 0.25f) else (0.28f + lift * 0.36f)
                    val rimBotAlpha = if (palette.isLight) (0.30f + lift * 0.20f) else (0.14f + lift * 0.22f)
                    drawRoundRect(
                        brush = Brush.verticalGradient(
                            0f to Color.White.copy(alpha = rimTopAlpha),
                            0.55f to accent.copy(alpha = 0.35f + lift * 0.22f),
                            1f to Color.White.copy(alpha = rimBotAlpha),
                        ),
                        cornerRadius = corner,
                        style = Stroke(width = strokeW),
                    )
                }
            }

            // Tab icons & labels dynamically tint + magnify as the glass lens passes over them.
            Row(modifier = Modifier.fillMaxSize()) {
                tabs.forEachIndexed { idx, tab ->
                    val proximity = (1f - abs(currentPos - idx)).coerceIn(0f, 1f)
                    val iconTint = lerp(palette.textSecondary, accent, proximity)
                    val labelColor = lerp(palette.textSecondary, palette.textPrimary, proximity)
                    val itemScale = 1f + proximity * (0.04f + 0.11f * lift)
                    val icon = when (tab) {
                        AppTab.HOME -> Icons.Rounded.Home
                        AppTab.EXPLORE -> Icons.Rounded.Explore
                        AppTab.LIBRARY -> Icons.Rounded.LibraryMusic
                        AppTab.SEARCH -> Icons.Rounded.Search
                    }
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .height(54.dp)
                            .graphicsLayer {
                                scaleX = itemScale
                                scaleY = itemScale
                            },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Icon(
                            icon,
                            contentDescription = tab.label,
                            tint = iconTint,
                            modifier = Modifier.size(21.dp),
                        )
                        Text(
                            tab.label,
                            color = labelColor,
                            fontSize = 10.5.sp,
                            fontWeight = if (proximity > 0.5f) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}

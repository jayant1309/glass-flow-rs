package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.ExploreAlbum
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.theme.ArtworkColors
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * Desktop-style living breathing aurora mesh (3 drifting artwork-harmonized radial blobs).
 * Pure GPU radial gradients — buttery 120Hz with zero expensive RenderEffect blur pass.
 */
@Composable
fun AmbientAuroraBackdrop(
    palette: GlassPalette,
    colors: ArtworkColors,
    isPlaying: Boolean,
    intensity: Float = 1f,
    modifier: Modifier = Modifier,
) {
    val inf = rememberInfiniteTransition(label = "aurora")
    val driftA by inf.animateFloat(
        initialValue = 0f,
        targetValue = (2 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 18000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "driftA",
    )
    val driftB by inf.animateFloat(
        initialValue = 0f,
        targetValue = (2 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 24000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "driftB",
    )
    val breath by inf.animateFloat(
        initialValue = 0f,
        targetValue = (2 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = if (isPlaying) 3200 else 7600, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "breath",
    )

    Box(modifier = modifier.fillMaxSize().background(palette.bg)) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val breathWave = (sin(breath) + 1f) * 0.5f
            val pulse = if (isPlaying) 0.84f + 0.34f * breathWave else 0.88f
            val baseAlpha = (if (palette.isLight) 0.28f else if (isPlaying) 0.56f else 0.28f) * intensity

            val c1 = Offset(w * (0.18f + 0.24f * sin(driftA)), h * (0.18f + 0.14f * cos(driftA * 0.8f)))
            val r1 = w * 0.96f * pulse
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.primary.copy(alpha = (baseAlpha * 1.1f).coerceAtMost(0.76f)),
                        colors.primary.copy(alpha = baseAlpha * 0.38f),
                        Color.Transparent,
                    ),
                    center = c1,
                    radius = r1,
                ),
                radius = r1,
                center = c1,
            )

            val c2 = Offset(w * (0.84f - 0.22f * sin(driftB)), h * (0.68f - 0.16f * cos(driftB * 0.9f)))
            val r2 = w * 0.92f * (1.18f - 0.28f * breathWave)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.secondary.copy(alpha = (baseAlpha * 0.92f).coerceAtMost(0.68f)),
                        colors.secondary.copy(alpha = baseAlpha * 0.28f),
                        Color.Transparent,
                    ),
                    center = c2,
                    radius = r2,
                ),
                radius = r2,
                center = c2,
            )

            val c3 = Offset(w * (0.50f + 0.26f * cos(driftA * 0.7f)), h * (0.44f + 0.18f * sin(driftB * 0.6f)))
            val r3 = w * 0.82f * pulse
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.tertiary.copy(alpha = (baseAlpha * 0.75f).coerceAtMost(0.56f)),
                        Color.Transparent,
                    ),
                    center = c3,
                    radius = r3,
                ),
                radius = r3,
                center = c3,
            )
        }
    }
}

/**
 * Lush dual-tone breathing aurora halo blooming visibly around all 4 edges of the hero cover.
 */
@Composable
fun BreathingCoverHalo(
    colors: ArtworkColors,
    isPlaying: Boolean,
    modifier: Modifier = Modifier,
) {
    val inf = rememberInfiniteTransition(label = "halo")
    val phase by inf.animateFloat(
        initialValue = 0f,
        targetValue = (2 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = if (isPlaying) 2800 else 7200, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "haloPhase",
    )

    Canvas(modifier = modifier.size(440.dp)) {
        val wave = (sin(phase) + 1f) * 0.5f
        val pulse = if (isPlaying) 0.84f + 0.26f * wave else 0.76f
        val alpha = if (isPlaying) 0.50f + 0.24f * wave else 0.20f
        val r1 = (size.minDimension * 0.50f) * pulse
        val c1 = Offset(size.width * (0.47f + 0.07f * cos(phase)), size.height * (0.50f + 0.05f * sin(phase)))
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    colors.primary.copy(alpha = alpha.coerceAtMost(0.76f)),
                    colors.primary.copy(alpha = alpha * 0.36f),
                    Color.Transparent,
                ),
                center = c1,
                radius = r1,
            ),
            radius = r1,
            center = c1,
        )
        val r2 = (size.minDimension * 0.46f) * (1.08f - 0.16f * wave)
        val c2 = Offset(size.width * (0.55f - 0.08f * sin(phase)), size.height * (0.48f + 0.06f * cos(phase)))
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    colors.secondary.copy(alpha = (alpha * 0.78f).coerceAtMost(0.62f)),
                    Color.Transparent,
                ),
                center = c2,
                radius = r2,
            ),
            radius = r2,
            center = c2,
        )
    }
}

@Composable
fun EqualizerBars(
    color: Color,
    isPlaying: Boolean,
    modifier: Modifier = Modifier,
) {
    val inf = rememberInfiniteTransition(label = "eq")
    val p by inf.animateFloat(
        initialValue = 0f,
        targetValue = (2 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "eqPhase",
    )
    Row(
        modifier = modifier.height(14.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        for (i in 0..2) {
            val frac = if (isPlaying) 0.28f + 0.72f * abs(sin(p + i * 1.15f)) else 0.32f
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .height((14f * frac).dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(color),
            )
        }
    }
}

@Composable
fun TrackRowCard(
    track: Track,
    palette: GlassPalette,
    accent: Color,
    isCurrent: Boolean,
    isPlaying: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(18.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(if (isCurrent) accent.copy(alpha = 0.16f) else palette.surface)
            .border(
                width = if (isCurrent) 1.dp else 0.8.dp,
                color = if (isCurrent) accent.copy(alpha = 0.45f) else palette.border,
                shape = shape,
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).background(palette.bgElevated)) {
            AsyncImage(
                model = track.bestArtwork,
                contentDescription = track.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            if (isCurrent) {
                Box(
                    modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.44f)),
                    contentAlignment = Alignment.Center,
                ) {
                    EqualizerBars(color = accent, isPlaying = isPlaying)
                }
            }
        }
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = track.title,
                color = if (isCurrent) accent else palette.textPrimary,
                fontSize = 14.5.sp,
                fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = track.artist,
                color = palette.textSecondary,
                fontSize = 12.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (trailing != null) {
            trailing()
        } else if (track.duration > 0) {
            Spacer(Modifier.width(8.dp))
            Text(
                text = formatSec(track.duration),
                color = palette.textSecondary,
                fontSize = 12.sp,
            )
        }
    }
}

@Composable
fun AlbumSquareCard(
    album: ExploreAlbum,
    palette: GlassPalette,
    width: Dp? = 148.dp,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val sizeMod = if (width != null) modifier.width(width) else modifier.fillMaxWidth()
    Column(
        modifier = sizeMod.clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(width ?: 176.dp)
                .clip(RoundedCornerShape(18.dp))
                .background(palette.bgElevated)
                .border(0.8.dp, palette.border, RoundedCornerShape(18.dp)),
        ) {
            AsyncImage(
                model = album.cover,
                contentDescription = album.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(8.dp)
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.62f))
                    .border(0.8.dp, Color.White.copy(alpha = 0.25f), CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.PlayArrow,
                    contentDescription = "Play",
                    tint = Color.White,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        Text(
            text = album.title,
            color = palette.textPrimary,
            fontSize = 13.5.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 2.dp),
        )
        Text(
            text = listOfNotNull(album.year.takeIf { it.isNotBlank() }, album.artist.takeIf { it.isNotBlank() }).joinToString(" · "),
            color = palette.textSecondary,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 2.dp),
        )
    }
}

fun formatSec(seconds: Long): String {
    val s = seconds.coerceAtLeast(0)
    return "%d:%02d".format(s / 60, s % 60)
}

fun formatMs(ms: Long): String = formatSec(ms / 1000L)

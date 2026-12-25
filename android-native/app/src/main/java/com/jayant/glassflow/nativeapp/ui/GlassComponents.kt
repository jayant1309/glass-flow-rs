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
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import com.jayant.glassflow.nativeapp.rememberAudioReactiveState
import com.jayant.glassflow.nativeapp.theme.ArtworkColors
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Desktop-style living music-reactive aurora mesh (3 drifting artwork-harmonized radial blobs).
 * Bass drives blob 1 + kick bloom, mid drives blob 2, high drives blob 3.
 * Reads audio levels only inside the Canvas draw lambda (zero recomposition at 120Hz).
 */
@Composable
fun AmbientAuroraBackdrop(
    palette: GlassPalette,
    colors: ArtworkColors,
    isPlaying: Boolean,
    intensity: Float = 1f,
    modifier: Modifier = Modifier,
) {
    val audio = rememberAudioReactiveState(isPlaying)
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

    Box(modifier = modifier.fillMaxSize().background(palette.bg)) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val bass = audio.bass
            val mid = audio.mid
            val high = audio.high
            val beat = audio.beat

            val baseAlpha = (if (palette.isLight) 0.24f else if (isPlaying) 0.48f else 0.26f) * intensity

            val c1 = Offset(
                w * (0.20f + 0.22f * sin(driftA) + 0.04f * beat),
                h * (0.20f + 0.14f * cos(driftA * 0.8f)),
            )
            val r1 = w * (if (isPlaying) 0.72f + bass * 0.62f + beat * 0.26f else 0.82f)
            val a1 = (baseAlpha * (if (isPlaying) 0.62f + bass * 0.96f + beat * 0.34f else 0.9f)).coerceAtMost(0.86f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.primary.copy(alpha = a1),
                        colors.primary.copy(alpha = a1 * 0.38f),
                        Color.Transparent,
                    ),
                    center = c1,
                    radius = r1,
                ),
                radius = r1,
                center = c1,
            )

            val c2 = Offset(
                w * (0.82f - 0.20f * sin(driftB)),
                h * (0.66f - 0.15f * cos(driftB * 0.9f) - 0.03f * mid),
            )
            val r2 = w * (if (isPlaying) 0.68f + mid * 0.56f + beat * 0.14f else 0.78f)
            val a2 = (baseAlpha * (if (isPlaying) 0.54f + mid * 0.92f + beat * 0.18f else 0.82f)).coerceAtMost(0.78f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.secondary.copy(alpha = a2),
                        colors.secondary.copy(alpha = a2 * 0.32f),
                        Color.Transparent,
                    ),
                    center = c2,
                    radius = r2,
                ),
                radius = r2,
                center = c2,
            )

            val c3 = Offset(
                w * (0.50f + 0.24f * cos(driftA * 0.7f)),
                h * (0.43f + 0.17f * sin(driftB * 0.6f)),
            )
            val r3 = w * (if (isPlaying) 0.58f + high * 0.56f + bass * 0.18f else 0.72f)
            val a3 = (baseAlpha * (if (isPlaying) 0.44f + high * 0.88f + beat * 0.22f else 0.64f)).coerceAtMost(0.68f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.tertiary.copy(alpha = a3),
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
 * Dual-tone music-reactive aurora halo blooming around all 4 edges of the hero cover.
 * Punches visibly on bass kicks and shimmers with mids/highs.
 */
@Composable
fun BreathingCoverHalo(
    colors: ArtworkColors,
    isPlaying: Boolean,
    modifier: Modifier = Modifier,
) {
    val audio = rememberAudioReactiveState(isPlaying)

    Canvas(modifier = modifier.size(460.dp)) {
        val bass = audio.bass
        val mid = audio.mid
        val high = audio.high
        val beat = audio.beat
        val p = audio.phase

        val scale1 = if (isPlaying) 0.74f + bass * 0.38f + beat * 0.18f else 0.74f
        val alpha1 = if (isPlaying) (0.30f + bass * 0.54f + beat * 0.24f).coerceAtMost(0.88f) else 0.18f
        val r1 = (size.minDimension * 0.48f) * scale1
        val c1 = Offset(size.width * (0.47f + 0.06f * cos(p * 0.65f)), size.height * (0.50f + 0.05f * sin(p * 0.65f)))
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    colors.primary.copy(alpha = alpha1),
                    colors.primary.copy(alpha = alpha1 * 0.40f),
                    Color.Transparent,
                ),
                center = c1,
                radius = r1,
            ),
            radius = r1,
            center = c1,
        )

        val scale2 = if (isPlaying) 0.72f + mid * 0.36f + high * 0.16f else 0.72f
        val alpha2 = if (isPlaying) (0.24f + mid * 0.48f + high * 0.18f).coerceAtMost(0.76f) else 0.14f
        val r2 = (size.minDimension * 0.45f) * scale2
        val c2 = Offset(size.width * (0.55f - 0.07f * sin(p * 0.55f)), size.height * (0.48f + 0.06f * cos(p * 0.55f)))
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    colors.secondary.copy(alpha = alpha2),
                    colors.secondary.copy(alpha = alpha2 * 0.28f),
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
    val audio = rememberAudioReactiveState(isPlaying)
    Row(
        modifier = modifier.height(14.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        for (i in 0..2) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .height(14.dp)
                    .graphicsLayer {
                        val energy = when (i) {
                            0 -> audio.bass
                            1 -> audio.mid
                            else -> audio.high
                        }
                        scaleY = if (isPlaying) (0.20f + 0.80f * energy).coerceIn(0.2f, 1f) else 0.32f
                        transformOrigin = TransformOrigin(0.5f, 1f)
                    }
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

package com.jayant.glassflow.nativeapp.theme

import android.content.Context
import android.graphics.drawable.BitmapDrawable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.palette.graphics.Palette
import coil.ImageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Immutable
data class GlassPalette(
    val id: String,
    val label: String,
    val isLight: Boolean,
    val bg: Color,
    val bgElevated: Color,
    val surface: Color,
    val surfaceStrong: Color,
    val border: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val defaultAccent: Color,
)

val GlassThemes: List<GlassPalette> = listOf(
    GlassPalette(
        id = "black",
        label = "Black",
        isLight = false,
        bg = Color(0xFF050507),
        bgElevated = Color(0xFF0F0F14),
        surface = Color(0xFF14141B).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF14141B).copy(alpha = 0.96f),
        border = Color.White.copy(alpha = 0.14f),
        textPrimary = Color(0xFFF8FAFC),
        textSecondary = Color(0xFFF8FAFC).copy(alpha = 0.62f),
        defaultAccent = Color.White,
    ),
    GlassPalette(
        id = "dark",
        label = "Dark",
        isLight = false,
        bg = Color(0xFF101116),
        bgElevated = Color(0xFF181A22),
        surface = Color(0xFF1D202A).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF1D202A).copy(alpha = 0.96f),
        border = Color.White.copy(alpha = 0.14f),
        textPrimary = Color(0xFFF8FAFC),
        textSecondary = Color(0xFFF8FAFC).copy(alpha = 0.64f),
        defaultAccent = Color(0xFFE2E8F0),
    ),
    GlassPalette(
        id = "ocean",
        label = "Ocean",
        isLight = false,
        bg = Color(0xFF07111A),
        bgElevated = Color(0xFF0E1D2B),
        surface = Color(0xFF132638).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF112233).copy(alpha = 0.96f),
        border = Color(0xFF7DD3FC).copy(alpha = 0.22f),
        textPrimary = Color(0xFFF0F9FF),
        textSecondary = Color(0xFFBAE6FD).copy(alpha = 0.70f),
        defaultAccent = Color(0xFF38BDF8),
    ),
    GlassPalette(
        id = "purple",
        label = "Purple",
        isLight = false,
        bg = Color(0xFF0E0817),
        bgElevated = Color(0xFF180F28),
        surface = Color(0xFF221636).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF1E1330).copy(alpha = 0.96f),
        border = Color(0xFFC4B5FD).copy(alpha = 0.22f),
        textPrimary = Color(0xFFF5F3FF),
        textSecondary = Color(0xFFDDD6FE).copy(alpha = 0.68f),
        defaultAccent = Color(0xFFA78BFA),
    ),
    GlassPalette(
        id = "forest",
        label = "Forest",
        isLight = false,
        bg = Color(0xFF06110D),
        bgElevated = Color(0xFF0D1E18),
        surface = Color(0xFF122820).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF10231C).copy(alpha = 0.96f),
        border = Color(0xFF6EE7B7).copy(alpha = 0.20f),
        textPrimary = Color(0xFFECFDF5),
        textSecondary = Color(0xFFA7F3D0).copy(alpha = 0.68f),
        defaultAccent = Color(0xFF34D399),
    ),
    GlassPalette(
        id = "mocha",
        label = "Mocha",
        isLight = false,
        bg = Color(0xFF140E0A),
        bgElevated = Color(0xFF201711),
        surface = Color(0xFF2A1E16).copy(alpha = 0.88f),
        surfaceStrong = Color(0xFF241912).copy(alpha = 0.96f),
        border = Color(0xFFFDE68A).copy(alpha = 0.18f),
        textPrimary = Color(0xFFFFFBEB),
        textSecondary = Color(0xFFFDE68A).copy(alpha = 0.66f),
        defaultAccent = Color(0xFFFBBF24),
    ),
    GlassPalette(
        id = "paper",
        label = "Paper",
        isLight = true,
        bg = Color(0xFFF5F5F7),
        bgElevated = Color(0xFFFFFFFF),
        surface = Color.White.copy(alpha = 0.90f),
        surfaceStrong = Color.White.copy(alpha = 0.97f),
        border = Color(0xFF09090D).copy(alpha = 0.11f),
        textPrimary = Color(0xFF09090D),
        textSecondary = Color(0xFF09090D).copy(alpha = 0.58f),
        defaultAccent = Color(0xFF09090D),
    ),
)

fun themeById(id: String): GlassPalette =
    GlassThemes.firstOrNull { it.id == id } ?: GlassThemes.first()

@Composable
fun rememberArtworkAccent(artworkUrl: String?, fallback: Color, isLightTheme: Boolean = false): Color {
    val context = LocalContext.current
    var rawAccent by remember { mutableStateOf(fallback) }

    LaunchedEffect(artworkUrl, fallback, isLightTheme) {
        if (artworkUrl.isNullOrBlank()) {
            rawAccent = fallback
            return@LaunchedEffect
        }
        val extracted = extractAccentColor(context, artworkUrl, isLightTheme)
        rawAccent = extracted ?: fallback
    }

    val animated by animateColorAsState(
        targetValue = rawAccent,
        animationSpec = tween(durationMillis = 680),
        label = "artworkAccent",
    )
    return animated
}

fun contrastOn(accent: Color): Color =
    if (accent.luminance() > 0.45f) Color(0xFF09090D) else Color.White

private suspend fun extractAccentColor(context: Context, url: String, isLightTheme: Boolean): Color? =
    withContext(Dispatchers.IO) {
        try {
            val loader = ImageLoader(context)
            val req = ImageRequest.Builder(context)
                .data(url)
                .allowHardware(false)
                .size(128)
                .build()
            val result = loader.execute(req)
            val bmp = ((result as? SuccessResult)?.drawable as? BitmapDrawable)?.bitmap ?: return@withContext null
            val palette = Palette.from(bmp).clearFilters().generate()
            val swatch = palette.vibrantSwatch
                ?: palette.lightVibrantSwatch
                ?: palette.mutedSwatch
                ?: palette.dominantSwatch
                ?: return@withContext null
            // Clamp HSV brightness so buttons/tabs/equalizer always stay vibrant & high-contrast
            val hsv = FloatArray(3)
            android.graphics.Color.colorToHSV(swatch.rgb, hsv)
            if (isLightTheme) {
                hsv[2] = hsv[2].coerceAtMost(0.46f)
                if (hsv[1] > 0.15f) hsv[1] = hsv[1].coerceAtLeast(0.55f)
            } else {
                // Monochrome covers (e.g. Arctic Monkeys AM) become crisp bright white instead of dull grey
                if (hsv[1] < 0.14f) return@withContext Color.White
                hsv[2] = hsv[2].coerceAtLeast(0.82f)
                hsv[1] = hsv[1].coerceIn(0.42f, 0.88f)
            }
            Color(android.graphics.Color.HSVToColor(hsv))
        } catch (_: Throwable) {
            null
        }
    }

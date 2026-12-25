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

@Immutable
data class ArtworkColors(
    val primary: Color,
    val secondary: Color,
    val tertiary: Color,
)

@Composable
fun rememberArtworkColors(
    artworkUrl: String?,
    fallback: Color,
    isLightTheme: Boolean = false,
): ArtworkColors {
    val context = LocalContext.current
    val defaultColors = remember(fallback, isLightTheme) {
        ArtworkColors(
            primary = fallback,
            secondary = if (isLightTheme) Color(0xFFF472B6) else Color(0xFF9D4EDD),
            tertiary = if (isLightTheme) Color(0xFF38BDF8) else Color(0xFF14B8A6),
        )
    }
    var raw by remember(fallback, isLightTheme) { mutableStateOf(defaultColors) }

    LaunchedEffect(artworkUrl, fallback, isLightTheme) {
        if (artworkUrl.isNullOrBlank()) {
            raw = defaultColors
            return@LaunchedEffect
        }
        raw = extractArtworkColors(context, artworkUrl, isLightTheme) ?: defaultColors
    }

    val p by animateColorAsState(raw.primary, tween(850), label = "artPrimary")
    val s by animateColorAsState(raw.secondary, tween(950), label = "artSecondary")
    val t by animateColorAsState(raw.tertiary, tween(1050), label = "artTertiary")
    return ArtworkColors(primary = p, secondary = s, tertiary = t)
}

@Composable
fun rememberArtworkAccent(artworkUrl: String?, fallback: Color, isLightTheme: Boolean = false): Color =
    rememberArtworkColors(artworkUrl, fallback, isLightTheme).primary

fun contrastOn(accent: Color): Color =
    if (accent.luminance() > 0.45f) Color(0xFF09090D) else Color.White

private fun normalizeAccentHsv(rgb: Int, isLightTheme: Boolean, minV: Float = 0.80f): Color {
    val hsv = FloatArray(3)
    android.graphics.Color.colorToHSV(rgb, hsv)
    if (isLightTheme) {
        hsv[2] = hsv[2].coerceAtMost(0.46f)
        if (hsv[1] > 0.15f) hsv[1] = hsv[1].coerceAtLeast(0.55f)
    } else {
        if (hsv[1] < 0.14f) return Color.White
        hsv[2] = hsv[2].coerceAtLeast(minV)
        hsv[1] = hsv[1].coerceIn(0.42f, 0.88f)
    }
    return Color(android.graphics.Color.HSVToColor(hsv))
}

private fun shiftHue(color: Color, degrees: Float): Color {
    val hsv = FloatArray(3)
    val argb = android.graphics.Color.argb(
        255,
        (color.red * 255f).toInt().coerceIn(0, 255),
        (color.green * 255f).toInt().coerceIn(0, 255),
        (color.blue * 255f).toInt().coerceIn(0, 255),
    )
    android.graphics.Color.colorToHSV(argb, hsv)
    hsv[0] = (hsv[0] + degrees + 360f) % 360f
    hsv[1] = hsv[1].coerceIn(0.42f, 0.82f)
    hsv[2] = hsv[2].coerceIn(0.55f, 0.88f)
    return Color(android.graphics.Color.HSVToColor(hsv))
}

private suspend fun extractArtworkColors(context: Context, url: String, isLightTheme: Boolean): ArtworkColors? =
    withContext(Dispatchers.IO) {
        try {
            val loader = coil.Coil.imageLoader(context)
            val req = ImageRequest.Builder(context)
                .data(url)
                .allowHardware(false)
                .size(128)
                .build()
            val result = loader.execute(req)
            val bmp = ((result as? SuccessResult)?.drawable as? BitmapDrawable)?.bitmap ?: return@withContext null
            val palette = Palette.from(bmp).clearFilters().generate()
            val primarySwatch = palette.vibrantSwatch
                ?: palette.lightVibrantSwatch
                ?: palette.mutedSwatch
                ?: palette.dominantSwatch
                ?: return@withContext null
            val primary = normalizeAccentHsv(primarySwatch.rgb, isLightTheme)

            val secondarySwatch = palette.mutedSwatch?.takeIf { it.rgb != primarySwatch.rgb }
                ?: palette.lightVibrantSwatch?.takeIf { it.rgb != primarySwatch.rgb }
                ?: palette.darkVibrantSwatch?.takeIf { it.rgb != primarySwatch.rgb }
            val secondary = if (secondarySwatch != null) {
                normalizeAccentHsv(secondarySwatch.rgb, isLightTheme, minV = 0.62f)
            } else {
                shiftHue(primary, 52f)
            }

            val tertiarySwatch = palette.darkMutedSwatch?.takeIf { it.rgb != primarySwatch.rgb && it.rgb != secondarySwatch?.rgb }
                ?: palette.darkVibrantSwatch?.takeIf { it.rgb != primarySwatch.rgb && it.rgb != secondarySwatch?.rgb }
            val tertiary = if (tertiarySwatch != null) {
                normalizeAccentHsv(tertiarySwatch.rgb, isLightTheme, minV = 0.56f)
            } else {
                shiftHue(primary, -48f)
            }

            ArtworkColors(primary = primary, secondary = secondary, tertiary = tertiary)
        } catch (_: Throwable) {
            null
        }
    }

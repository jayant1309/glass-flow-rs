package com.jayant.glassflow.nativeapp.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jayant.glassflow.nativeapp.AudioEqBus
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EqualizerBottomSheet(
    eqEnabled: Boolean,
    eqPreset: String,
    eqBandsDb: List<Float>,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onToggleEnabled: (Boolean) -> Unit,
    onSelectPreset: (String, FloatArray) -> Unit,
    onChangeBand: (Int, Float) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.GraphicEq, null, tint = accent, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text("10-Band Equalizer", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Text(if (eqEnabled) "Active · $eqPreset" else "Bypassed (Flat)", fontSize = 12.sp, color = palette.textSecondary)
                }
                Switch(
                    checked = eqEnabled,
                    onCheckedChange = { haptics.tick(); onToggleEnabled(it) },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = contrastOn(accent),
                        checkedTrackColor = accent,
                        uncheckedThumbColor = palette.textSecondary,
                        uncheckedTrackColor = palette.bgElevated,
                        uncheckedBorderColor = palette.border,
                    ),
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AudioEqBus.PRESETS.forEach { (name, vals) ->
                    val selected = eqEnabled && eqPreset == name
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (selected) accent else palette.surface)
                            .border(0.8.dp, if (selected) accent else palette.border, CircleShape)
                            .clickable { haptics.tick(); onSelectPreset(name, vals) }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                    ) {
                        Text(
                            name,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (selected) contrastOn(accent) else palette.textPrimary,
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(palette.surface)
                    .border(0.8.dp, palette.border, RoundedCornerShape(18.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                AudioEqBus.LABELS.forEachIndexed { idx, freq ->
                    val gain = (eqBandsDb.getOrNull(idx) ?: 0f).coerceIn(-12f, 12f)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "${freq}Hz",
                            color = palette.textSecondary,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.width(44.dp),
                        )
                        Slider(
                            value = gain,
                            onValueChange = { onChangeBand(idx, (it * 2f).roundToInt() / 2f) },
                            valueRange = -12f..12f,
                            enabled = eqEnabled,
                            colors = SliderDefaults.colors(
                                thumbColor = if (eqEnabled) accent else palette.textSecondary,
                                activeTrackColor = accent,
                                inactiveTrackColor = palette.border,
                                disabledThumbColor = palette.textSecondary.copy(alpha = 0.45f),
                                disabledActiveTrackColor = palette.border,
                                disabledInactiveTrackColor = palette.border.copy(alpha = palette.border.alpha * 0.5f),
                            ),
                            modifier = Modifier.weight(1f).height(32.dp),
                        )
                        val sign = if (gain > 0f) "+" else ""
                        Text(
                            "$sign${gain.toInt()}dB",
                            color = if (eqEnabled) palette.textPrimary else palette.textSecondary,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Medium,
                            textAlign = TextAlign.End,
                            modifier = Modifier.width(44.dp),
                        )
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SleepTimerBottomSheet(
    remainingMs: Long?,
    endOfTrack: Boolean,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onPickMinutes: (Int) -> Unit,
    onPickEndOfTrack: () -> Unit,
    onCancel: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Timer, null, tint = accent, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Column {
                    Text("Sleep Timer", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Text(
                        when {
                            endOfTrack -> "Stops when this song ends"
                            remainingMs != null && remainingMs > 0L -> "Stops in ${formatSleepRemaining(remainingMs)}"
                            else -> "Pause playback automatically"
                        },
                        fontSize = 12.5.sp,
                        color = palette.textSecondary,
                    )
                }
            }
            val options = listOf(10 to "10 min", 15 to "15 min", 30 to "30 min", 45 to "45 min", 60 to "60 min", 90 to "90 min")
            options.chunked(3).forEach { row ->
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { (mins, label) ->
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(14.dp))
                                .background(palette.surface)
                                .border(0.8.dp, palette.border, RoundedCornerShape(14.dp))
                                .clickable { haptics.confirm(); onPickMinutes(mins); onDismiss() }
                                .padding(vertical = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(label, color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        }
                    }
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(if (endOfTrack) accent else palette.surface)
                    .border(0.8.dp, if (endOfTrack) accent else palette.border, RoundedCornerShape(14.dp))
                    .clickable { haptics.confirm(); onPickEndOfTrack(); onDismiss() }
                    .padding(vertical = 14.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    "End of Current Track",
                    color = if (endOfTrack) contrastOn(accent) else palette.textPrimary,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 14.sp,
                )
            }
            if (endOfTrack || (remainingMs != null && remainingMs > 0L)) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color(0xFFEF4444).copy(alpha = 0.16f))
                        .border(0.8.dp, Color(0xFFEF4444).copy(alpha = 0.45f), RoundedCornerShape(14.dp))
                        .clickable { haptics.reject(); onCancel(); onDismiss() }
                        .padding(vertical = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Turn Off Timer", color = if (palette.isLight) Color(0xFF991B1B) else Color(0xFFFCA5A5), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

fun formatSleepRemaining(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val mins = totalSec / 60L
    val secs = totalSec % 60L
    return if (mins >= 60L) "${mins / 60L}h ${mins % 60L}m" else "%d:%02d".format(mins, secs)
}

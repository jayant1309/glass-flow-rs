package com.jayant.glassflow.nativeapp.ui

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalView

/**
 * Shared Apple-style tactile haptic vocabulary backed by Android's native View haptics.
 * Requires zero permissions and automatically respects the user's system vibration toggle.
 */
class GlassHaptics(private val view: View) {
    /** Micro-detent for tab switches, toggles, filter pills, scrubber edges, and card detents. */
    fun tick() {
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }

    /** Crisp light press for Play/Pause, Next/Prev, dock expand, and device switching. */
    fun tap() {
        view.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
    }

    /** Satisfying positive confirmation for Like, Add to Playlist, Send/Transfer, and Pull Here. */
    fun confirm() {
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.CONFIRM
        } else {
            HapticFeedbackConstants.VIRTUAL_KEY
        }
        view.performHapticFeedback(code)
    }

    /** Soft negative cue for Unlike, Remove from Queue, and Clear History. */
    fun reject() {
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.REJECT
        } else {
            HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(code)
    }

    /** Subtle heavier settle for pull-down dismiss or major gesture completion. */
    fun thump() {
        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    }
}

@Composable
fun rememberGlassHaptics(): GlassHaptics {
    val view = LocalView.current
    return remember(view) { GlassHaptics(view) }
}

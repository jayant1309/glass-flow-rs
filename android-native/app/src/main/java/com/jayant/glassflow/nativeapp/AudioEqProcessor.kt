package com.jayant.glassflow.nativeapp

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

/**
 * Pure-Kotlin 10-band RBJ peaking biquad EQ wired directly into ExoPlayer's audio sink.
 * Zero permissions, identical across all Android OEMs/ROMs, safe real-time parameter updates.
 */
object AudioEqBus {
    val FREQS = floatArrayOf(31f, 62f, 125f, 250f, 500f, 1000f, 2000f, 4000f, 8000f, 16000f)
    val LABELS = listOf("31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k")

    val PRESETS: List<Pair<String, FloatArray>> = listOf(
        "Flat" to floatArrayOf(0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f),
        "Bass Boost" to floatArrayOf(5.5f, 4.5f, 3.2f, 1.5f, 0f, 0f, 0f, 0.5f, 1.0f, 1.0f),
        "Vocal" to floatArrayOf(-2f, -1.5f, -0.5f, 1.5f, 3.5f, 4.0f, 3.0f, 1.5f, 0f, -1f),
        "Pop" to floatArrayOf(1.5f, 2.5f, 1.5f, 0f, -0.5f, 1.0f, 2.0f, 2.5f, 2.0f, 1.5f),
        "Rock" to floatArrayOf(4.0f, 3.0f, 1.5f, -0.5f, -1.5f, 0f, 2.0f, 3.5f, 3.5f, 3.0f),
        "Electronic" to floatArrayOf(4.5f, 3.5f, 1.0f, 0f, -1.0f, 1.0f, 2.5f, 3.5f, 4.0f, 3.5f),
        "Late Night" to floatArrayOf(-2.0f, -1.0f, 0.5f, 1.5f, 1.5f, 1.0f, -0.5f, -1.5f, -2.5f, -3.5f),
    )

    @Volatile
    var enabled: Boolean = false

    @Volatile
    var gainsDb: FloatArray = FloatArray(10)

    @Volatile
    var version: Int = 0
        private set

    fun update(isEnabled: Boolean, bands: List<Float>) {
        enabled = isEnabled
        val arr = FloatArray(10) { i -> (bands.getOrNull(i) ?: 0f).coerceIn(-12f, 12f) }
        gainsDb = arr
        version++
    }
}

@OptIn(UnstableApi::class)
class AudioEqProcessor : BaseAudioProcessor() {
    private var sampleRateHz = 44100
    private var channelCount = 2
    private var lastVersion = -1
    private var preamp = 1.0

    // Coefficients per band (10 bands): b0, b1, b2, a1, a2
    private val b0 = DoubleArray(10) { 1.0 }
    private val b1 = DoubleArray(10)
    private val b2 = DoubleArray(10)
    private val a1 = DoubleArray(10)
    private val a2 = DoubleArray(10)

    // Precomputed active band indices (avoids boxed List<Int> allocations on the audio thread)
    private val activeBandIdx = IntArray(10)
    private var activeBandCount = 0

    // Delay states: [band][channel]
    private var x1 = Array(10) { DoubleArray(8) }
    private var x2 = Array(10) { DoubleArray(8) }
    private var y1 = Array(10) { DoubleArray(8) }
    private var y2 = Array(10) { DoubleArray(8) }

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT &&
            inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT
        ) {
            return AudioFormat.NOT_SET
        }
        sampleRateHz = inputAudioFormat.sampleRate.coerceAtLeast(8000)
        channelCount = inputAudioFormat.channelCount.coerceIn(1, 8)
        lastVersion = -1
        return inputAudioFormat
    }

    override fun onFlush() {
        for (b in 0 until 10) {
            x1[b].fill(0.0)
            x2[b].fill(0.0)
            y1[b].fill(0.0)
            y2[b].fill(0.0)
        }
    }

    private fun refreshCoeffsIfNeeded() {
        val v = AudioEqBus.version
        if (v == lastVersion) return
        lastVersion = v
        val gains = AudioEqBus.gainsDb
        val q = 1.41
        var maxBoost = 0f
        var count = 0
        for (i in 0 until 10) {
            val g = gains.getOrElse(i) { 0f }
            if (g > maxBoost) maxBoost = g
            if (kotlin.math.abs(g) > 0.05f) {
                activeBandIdx[count++] = i
            }
            val fc = AudioEqBus.FREQS[i].toDouble().coerceAtMost(sampleRateHz * 0.45)
            val a = 10.0.pow(g / 40.0)
            val w0 = 2.0 * PI * fc / sampleRateHz
            val cosW = cos(w0)
            val alpha = sin(w0) / (2.0 * q)

            val nb0 = 1.0 + alpha * a
            val nb1 = -2.0 * cosW
            val nb2 = 1.0 - alpha * a
            val na0 = 1.0 + alpha / a
            val na1 = -2.0 * cosW
            val na2 = 1.0 - alpha / a

            b0[i] = nb0 / na0
            b1[i] = nb1 / na0
            b2[i] = nb2 / na0
            a1[i] = na1 / na0
            a2[i] = na2 / na0
        }
        activeBandCount = count
        // Soft preamp headroom so +5dB boosts never digitally clip
        preamp = if (maxBoost > 0.5f) 10.0.pow((-maxBoost * 0.65) / 20.0) else 1.0
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return

        val out = replaceOutputBuffer(remaining)
        if (!AudioEqBus.enabled) {
            out.put(inputBuffer)
            out.flip()
            return
        }

        refreshCoeffsIfNeeded()
        val chs = channelCount
        val count = activeBandCount
        if (count == 0) {
            out.put(inputBuffer)
            out.flip()
            return
        }

        val src = inputBuffer.order(ByteOrder.nativeOrder())
        val dst = out.order(ByteOrder.nativeOrder())
        val isFloat = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT
        if (isFloat) {
            val samples = remaining / 4
            val frames = samples / chs
            for (f in 0 until frames) {
                for (c in 0 until chs) {
                    var s = src.float.toDouble() * preamp
                    for (k in 0 until count) {
                        val b = activeBandIdx[k]
                        val y = b0[b] * s + b1[b] * x1[b][c] + b2[b] * x2[b][c] - a1[b] * y1[b][c] - a2[b] * y2[b][c]
                        x2[b][c] = x1[b][c]
                        x1[b][c] = s
                        y2[b][c] = y1[b][c]
                        y1[b][c] = y
                        s = y
                    }
                    dst.putFloat(s.coerceIn(-1.0, 1.0).toFloat())
                }
            }
        } else {
            val samples = remaining / 2
            val frames = samples / chs
            for (f in 0 until frames) {
                for (c in 0 until chs) {
                    var s = (src.short.toDouble() / 32768.0) * preamp
                    for (k in 0 until count) {
                        val b = activeBandIdx[k]
                        val y = b0[b] * s + b1[b] * x1[b][c] + b2[b] * x2[b][c] - a1[b] * y1[b][c] - a2[b] * y2[b][c]
                        x2[b][c] = x1[b][c]
                        x1[b][c] = s
                        y2[b][c] = y1[b][c]
                        y1[b][c] = y
                        s = y
                    }
                    val v = (s * 32767.0).toInt().coerceIn(-32768, 32767).toShort()
                    dst.putShort(v)
                }
            }
        }
        // Copy any trailing partial bytes safely
        while (src.hasRemaining()) dst.put(src.get())
        dst.flip()
    }
}

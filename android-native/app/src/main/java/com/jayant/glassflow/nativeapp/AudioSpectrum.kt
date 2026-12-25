package com.jayant.glassflow.nativeapp

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import kotlinx.coroutines.delay
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Lock-free bridge between ExoPlayer's PCM audio tap and Compose's 60/120Hz aurora canvas.
 * Matches desktop Web Audio AnalyserNode settings: fftSize=512, smoothing=0.56, [-78, -18] dB.
 */
object AudioSpectrumBus {
    @Volatile var bass: Float = 0f
    @Volatile var mid: Float = 0f
    @Volatile var high: Float = 0f
    @Volatile var beat: Float = 0f
    @Volatile var lastUpdateMs: Long = 0L

    fun publish(bass: Float, mid: Float, high: Float, beat: Float, nowMs: Long) {
        this.bass = bass
        this.mid = mid
        this.high = high
        this.beat = beat
        this.lastUpdateMs = nowMs
    }

    fun clear() {
        bass = 0f
        mid = 0f
        high = 0f
        beat = 0f
        lastUpdateMs = 0L
    }

    fun isLive(nowMs: Long = SystemClock.elapsedRealtime()): Boolean {
        return lastUpdateMs > 0L && (nowMs - lastUpdateMs) <= 450L && (bass + mid + high) > 0.015f
    }
}

/**
 * Zero-permission, bit-transparent ExoPlayer AudioProcessor that computes real-time
 * 512-pt Hann-windowed FFT bass/mid/high energy and bass onset punch straight from decoded PCM.
 * Works across speakers, wired headphones, Bluetooth A2DP, and Xiaomi/HyperOS audio pipelines.
 */
@OptIn(UnstableApi::class)
class AudioSpectrumProcessor : BaseAudioProcessor() {

    private val ring = FloatArray(FFT_SIZE)
    private var ringIdx = 0
    private var samplesSinceFft = 0

    private val fftRe = FloatArray(FFT_SIZE)
    private val fftIm = FloatArray(FFT_SIZE)
    private val smoothedBins = FloatArray(MAX_BIN + 1)
    private var slowBass = 0f

    private val hann = FloatArray(FFT_SIZE) { i ->
        (0.5 * (1.0 - cos(2.0 * PI * i / (FFT_SIZE - 1)))).toFloat()
    }
    private val bitRev = IntArray(FFT_SIZE) { i ->
        var x = i
        var r = 0
        repeat(FFT_LOG2) {
            r = (r shl 1) or (x and 1)
            x = x ushr 1
        }
        r
    }

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        return when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_FLOAT -> inputAudioFormat
            else -> AudioFormat.NOT_SET
        }
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return

        val channels = inputAudioFormat.channelCount.coerceAtLeast(1)
        val startPos = inputBuffer.position()

        when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT -> {
                val frameBytes = channels * 2
                val frames = remaining / frameBytes
                for (f in 0 until frames) {
                    val base = startPos + f * frameBytes
                    var sum = 0f
                    for (c in 0 until channels) {
                        sum += inputBuffer.getShort(base + c * 2) / 32768f
                    }
                    pushSample(sum / channels)
                }
            }
            C.ENCODING_PCM_FLOAT -> {
                val frameBytes = channels * 4
                val frames = remaining / frameBytes
                for (f in 0 until frames) {
                    val base = startPos + f * frameBytes
                    var sum = 0f
                    for (c in 0 until channels) {
                        val s = inputBuffer.getFloat(base + c * 4)
                        if (s.isFinite()) sum += s
                    }
                    pushSample((sum / channels).coerceIn(-1f, 1f))
                }
            }
        }

        // Pass decoded PCM straight through untouched (bit-identical audio output).
        val out = replaceOutputBuffer(remaining)
        out.put(inputBuffer)
        out.flip()
    }

    private fun pushSample(sample: Float) {
        ring[ringIdx] = sample
        ringIdx = (ringIdx + 1) and (FFT_SIZE - 1)
        samplesSinceFft++
        if (samplesSinceFft >= FFT_HOP) {
            val now = SystemClock.elapsedRealtime()
            if (now - AudioSpectrumBus.lastUpdateMs >= MIN_UPDATE_MS) {
                samplesSinceFft = 0
                computeAndPublish(now)
            }
        }
    }

    private fun computeAndPublish(nowMs: Long) {
        // Fill bit-reversed arrays with Hann-windowed ring buffer contents.
        for (i in 0 until FFT_SIZE) {
            val s = ring[(ringIdx + i) and (FFT_SIZE - 1)] * hann[i]
            val dst = bitRev[i]
            fftRe[dst] = s
            fftIm[dst] = 0f
        }

        // Iterative radix-2 Cooley-Tukey FFT.
        var len = 2
        while (len <= FFT_SIZE) {
            val half = len ushr 1
            val angle = -2.0 * PI / len
            val wStepRe = cos(angle).toFloat()
            val wStepIm = sin(angle).toFloat()
            var start = 0
            while (start < FFT_SIZE) {
                var wRe = 1f
                var wIm = 0f
                for (k in 0 until half) {
                    val u = start + k
                    val v = u + half
                    val tRe = wRe * fftRe[v] - wIm * fftIm[v]
                    val tIm = wRe * fftIm[v] + wIm * fftRe[v]
                    fftRe[v] = fftRe[u] - tRe
                    fftIm[v] = fftIm[u] - tIm
                    fftRe[u] += tRe
                    fftIm[u] += tIm
                    val nextRe = wRe * wStepRe - wIm * wStepIm
                    wIm = wRe * wStepIm + wIm * wStepRe
                    wRe = nextRe
                }
                start += len
            }
            len = len shl 1
        }

        // Convert bins 1..63 using Web Audio AnalyserNode magnitude/dB scaling.
        for (k in 1..MAX_BIN) {
            val re = fftRe[k]
            val im = fftIm[k]
            val mag = sqrt(re * re + im * im) / FFT_SIZE
            val db = 20f * log10(mag.coerceAtLeast(1e-6f))
            val norm = ((db - MIN_DB) / (MAX_DB - MIN_DB)).coerceIn(0f, 1f)
            smoothedBins[k] = smoothedBins[k] * SMOOTHING + norm * (1f - SMOOTHING)
        }

        // Match desktop visualizer.js band ranges: bass 1..7, mid 8..27, high 28..63.
        var bSum = 0f
        for (i in 1..7) bSum += smoothedBins[i]
        var mSum = 0f
        for (i in 8..27) mSum += smoothedBins[i]
        var hSum = 0f
        for (i in 28..MAX_BIN) hSum += smoothedBins[i]

        val rawBass = bSum / 7f
        val rawMid = mSum / 20f
        val rawHigh = hSum / (MAX_BIN - 27)

        // Track slow bass floor so kick drums still punch visibly on loudness-compressed tracks.
        slowBass = slowBass * 0.90f + rawBass * 0.10f
        val beat = ((rawBass - slowBass) * 3.2f).coerceIn(0f, 1f)

        AudioSpectrumBus.publish(
            bass = rawBass.pow(1.22f).coerceIn(0f, 1f),
            mid = rawMid.pow(1.15f).coerceIn(0f, 1f),
            high = rawHigh.pow(1.10f).coerceIn(0f, 1f),
            beat = beat,
            nowMs = nowMs,
        )
    }

    override fun onFlush() {
        ring.fill(0f)
        smoothedBins.fill(0f)
        ringIdx = 0
        samplesSinceFft = 0
        slowBass = 0f
        AudioSpectrumBus.clear()
    }

    override fun onReset() {
        onFlush()
    }

    private companion object {
        const val FFT_SIZE = 512
        const val FFT_LOG2 = 9
        const val FFT_HOP = 512
        const val MAX_BIN = 63
        const val MIN_DB = -78f
        const val MAX_DB = -18f
        const val SMOOTHING = 0.56f
        const val MIN_UPDATE_MS = 16L
    }
}

/**
 * Snapshot-state holder whose properties are read only inside Canvas/graphicsLayer draw lambdas,
 * so 60/120Hz audio reactivity triggers zero Compose recomposition.
 */
@Stable
class AudioReactiveState {
    var bass by mutableFloatStateOf(0f)
    var mid by mutableFloatStateOf(0f)
    var high by mutableFloatStateOf(0f)
    var beat by mutableFloatStateOf(0f)
    var phase by mutableFloatStateOf(0f)
}

/**
 * Smoothly interpolates live PCM spectrum energy on every display frame.
 * Falls back smoothly to gentle breathing sine waves when paused or in Remote Mode.
 */
@Composable
fun rememberAudioReactiveState(isPlaying: Boolean): AudioReactiveState {
    val state = remember { AudioReactiveState() }
    LaunchedEffect(isPlaying) {
        var lastNanos = 0L
        while (true) {
            if (!isPlaying &&
                state.bass < 0.002f &&
                state.mid < 0.002f &&
                state.high < 0.002f &&
                state.beat < 0.002f
            ) {
                state.bass = 0f
                state.mid = 0f
                state.high = 0f
                state.beat = 0f
                lastNanos = 0L
                delay(180L)
                continue
            }
            withFrameNanos { nanos ->
                val dt = if (lastNanos == 0L) 0.016f
                else ((nanos - lastNanos) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
                lastNanos = nanos

                state.phase = (state.phase + dt * if (isPlaying) 1.35f else 0.55f) % (2f * PI.toFloat())

                val nowMs = SystemClock.elapsedRealtime()
                val live = isPlaying && AudioSpectrumBus.isLive(nowMs)

                val targetBass: Float
                val targetMid: Float
                val targetHigh: Float
                val targetBeat: Float

                if (live) {
                    targetBass = AudioSpectrumBus.bass
                    targetMid = AudioSpectrumBus.mid
                    targetHigh = AudioSpectrumBus.high
                    targetBeat = AudioSpectrumBus.beat
                } else if (isPlaying) {
                    // Fallback breathing wave (matches desktop visualizer.js when spectrum is idle/remote)
                    val p = state.phase
                    targetBass = 0.28f + 0.16f * sin(p * 1.4f)
                    targetMid = 0.22f + 0.12f * cos(p * 0.9f)
                    targetHigh = 0.16f + 0.08f * sin(p * 2.1f)
                    targetBeat = 0f
                } else {
                    targetBass = 0f
                    targetMid = 0f
                    targetHigh = 0f
                    targetBeat = 0f
                }

                // Snappy attack on hits, silky exponential glide down on decay.
                val kBass = 1f - exp(-dt * if (targetBass > state.bass) 20f else 7.2f)
                val kMid = 1f - exp(-dt * if (targetMid > state.mid) 16f else 6.5f)
                val kHigh = 1f - exp(-dt * if (targetHigh > state.high) 18f else 7.5f)
                val kBeat = 1f - exp(-dt * if (targetBeat > state.beat) 28f else 8.0f)

                state.bass += (targetBass - state.bass) * kBass
                state.mid += (targetMid - state.mid) * kMid
                state.high += (targetHigh - state.high) * kHigh
                state.beat += (targetBeat - state.beat) * kBeat
            }
        }
    }
    return state
}

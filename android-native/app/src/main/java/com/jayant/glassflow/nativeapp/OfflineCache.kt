package com.jayant.glassflow.nativeapp

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

object OfflineCache {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    private fun dir(context: Context): File =
        File(context.filesDir, "offline_audio").apply { if (!exists()) mkdirs() }

    private fun safeId(id: String): String =
        id.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(80)

    fun fileFor(context: Context, trackId: String?): File? {
        val clean = trackId?.trim().orEmpty()
        if (clean.isEmpty()) return null
        val f = File(dir(context), "${safeId(clean)}.audio")
        return f.takeIf { it.exists() && it.length() > 16_384L }
    }

    fun isCached(context: Context, track: Track?): Boolean =
        fileFor(context, track?.id) != null

    fun totalBytes(context: Context): Long =
        dir(context).listFiles()?.sumOf { if (it.isFile) it.length() else 0L } ?: 0L

    fun remove(context: Context, trackId: String?) {
        val clean = trackId?.trim().orEmpty()
        if (clean.isEmpty()) return
        File(dir(context), "${safeId(clean)}.audio").delete()
    }

    fun clearAll(context: Context) {
        dir(context).listFiles()?.forEach { it.delete() }
    }

    suspend fun download(
        context: Context,
        track: Track,
        quality: String,
    ): Result<Track> = withContext(Dispatchers.IO) {
        try {
            val resolvedTrack = if (!track.id.isNullOrBlank()) {
                track
            } else {
                val res = GlassApi.resolveTrack(track)
                track.copy(
                    id = res.videoId,
                    duration = if (track.duration > 0) track.duration else res.duration,
                    thumbnail = track.thumbnail.ifBlank { res.thumbnail },
                    thumbnailFallback = track.thumbnailFallback.ifBlank { res.thumbnailFallback },
                )
            }
            val videoId = resolvedTrack.id?.takeIf { it.isNotBlank() }
                ?: return@withContext Result.failure(IllegalStateException("Could not resolve track"))

            val outFile = File(dir(context), "${safeId(videoId)}.audio")
            val tmpFile = File(dir(context), "${safeId(videoId)}.tmp")
            try {
                val req = Request.Builder()
                    .url(GlassApi.streamUrl(videoId, quality))
                    .get()
                    .build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        return@withContext Result.failure(IllegalStateException("Download HTTP ${resp.code}"))
                    }
                    val body = resp.body ?: return@withContext Result.failure(IllegalStateException("Empty stream"))
                    tmpFile.outputStream().use { out ->
                        body.byteStream().use { input ->
                            input.copyTo(out, bufferSize = 32 * 1024)
                        }
                    }
                }
                if (tmpFile.length() <= 16_384L) {
                    tmpFile.delete()
                    return@withContext Result.failure(IllegalStateException("Downloaded file too small"))
                }
                if (outFile.exists()) outFile.delete()
                if (!tmpFile.renameTo(outFile)) {
                    tmpFile.copyTo(outFile, overwrite = true)
                    tmpFile.delete()
                }
                Result.success(resolvedTrack)
            } catch (t: Throwable) {
                tmpFile.delete()
                Result.failure(t)
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
}

package com.jayant.glassflow

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException
import org.schabi.newpipe.extractor.stream.AudioStream
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

object NewPipeBridge {
    private const val PORT = 17429
    private const val EXTRACTOR_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    private val started = AtomicBoolean(false)
    private val executor = Executors.newCachedThreadPool()

    @Volatile
    var serverPort: Int = 17420

    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var safeTopDp: Int = 0

    @Volatile
    private var safeBottomDp: Int = 0

    @Volatile
    private var hapticHandler: ((String) -> Unit)? = null

    fun initContext(ctx: Context) {
        appContext = ctx.applicationContext
    }

    fun setHapticHandler(handler: ((String) -> Unit)?) {
        hapticHandler = handler
    }

    fun updateInsets(topDp: Int, bottomDp: Int) {
        if (topDp > 0) safeTopDp = topDp
        if (bottomDp >= 0) safeBottomDp = bottomDp
    }

    private val okHttp: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private class OkHttpNewPipeDownloader(private val client: OkHttpClient) : Downloader() {
        override fun execute(request: Request): Response {
            val reqBuilder = okhttp3.Request.Builder().url(request.url())
            val method = request.httpMethod()
            val bodyBytes = request.dataToSend()
            when (method) {
                "POST" -> reqBuilder.post((bodyBytes ?: ByteArray(0)).toRequestBody(null))
                "HEAD" -> reqBuilder.head()
                else -> reqBuilder.get()
            }

            reqBuilder.header("User-Agent", EXTRACTOR_UA)
            for ((k, vals) in request.headers()) {
                val first = vals.firstOrNull() ?: continue
                if (vals.size == 1) {
                    // Replace default header instead of duplicating User-Agent
                    reqBuilder.header(k, first)
                } else {
                    reqBuilder.removeHeader(k)
                    for (v in vals) reqBuilder.addHeader(k, v)
                }
            }

            client.newCall(reqBuilder.build()).execute().use { resp ->
                if (resp.code == 429) {
                    throw ReCaptchaException("reCaptcha Challenge requested", request.url())
                }
                val bodyStr = resp.body?.string() ?: ""
                val latestUrl = resp.request.url.toString()
                return Response(
                    resp.code,
                    resp.message,
                    resp.headers.toMultimap(),
                    bodyStr,
                    latestUrl
                )
            }
        }
    }

    fun startOnce() {
        if (!started.compareAndSet(false, true)) return
        try {
            NewPipe.init(OkHttpNewPipeDownloader(okHttp))
        } catch (_: Throwable) {
            // Already initialized
        }

        executor.execute {
            try {
                val server = ServerSocket(PORT, 32, InetAddress.getByName("127.0.0.1"))
                while (true) {
                    val socket = server.accept()
                    executor.execute { handleClient(socket) }
                }
            } catch (_: Throwable) {
                started.set(false)
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 15000
            val input = BufferedInputStream(sock.getInputStream())
            val headerOut = ByteArrayOutputStream()
            var matchState = 0
            while (headerOut.size() < 16384) {
                val b = input.read()
                if (b == -1) break
                headerOut.write(b)
                matchState = when {
                    matchState == 0 && b == '\r'.code -> 1
                    matchState == 1 && b == '\n'.code -> 2
                    matchState == 2 && b == '\r'.code -> 3
                    matchState == 3 && b == '\n'.code -> 4
                    b == '\r'.code -> 1
                    else -> 0
                }
                if (matchState == 4) break
            }
            if (headerOut.size() == 0) return

            val headerLines = headerOut.toString(Charsets.UTF_8.name()).split("\r\n")
            val requestLine = headerLines.firstOrNull()?.takeIf { it.isNotEmpty() } ?: return
            var contentLength = 0
            for (i in 1 until headerLines.size) {
                val line = headerLines[i]
                if (line.isEmpty()) break
                if (line.startsWith("Content-Length:", ignoreCase = true)) {
                    contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                }
            }

            var bodyStr = ""
            if (contentLength > 0 && contentLength <= 65536) {
                val bodyBytes = ByteArray(contentLength)
                var readTotal = 0
                while (readTotal < contentLength) {
                    val n = input.read(bodyBytes, readTotal, contentLength - readTotal)
                    if (n <= 0) break
                    readTotal += n
                }
                bodyStr = String(bodyBytes, 0, readTotal, Charsets.UTF_8)
            }

            val parts = requestLine.split(" ")
            val pathAndQuery = if (parts.size >= 2) parts[1] else "/"
            val qIdx = pathAndQuery.indexOf('?')
            val path = if (qIdx >= 0) pathAndQuery.substring(0, qIdx) else pathAndQuery
            val queryStr = if (qIdx >= 0) pathAndQuery.substring(qIdx + 1) else ""
            val params = parseQuery(queryStr)

            when (path) {
                "/health" -> {
                    writeJson(sock, 200, """{"status":"ok","extractor":"newpipe"}""")
                }
                "/lan-ip" -> {
                    val ip = detectWifiIpv4()
                    writeJson(sock, 200, JSONObject().put("ip", ip).toString())
                }
                "/insets" -> {
                    val json = JSONObject()
                        .put("top", safeTopDp)
                        .put("bottom", safeBottomDp)
                        .toString()
                    writeJson(sock, 200, json)
                }
                "/server-port" -> {
                    try {
                        if (bodyStr.isNotBlank()) {
                            val payload = JSONObject(bodyStr)
                            val port = payload.optInt("port", 0)
                            if (port in 1..65535) {
                                serverPort = port
                            }
                        }
                        writeJson(sock, 200, JSONObject().put("port", serverPort).toString())
                    } catch (_: Throwable) {
                        writeJson(sock, 400, """{"ok":false}""")
                    }
                }
                "/data-dir" -> {
                    val dir = appContext?.filesDir?.absolutePath ?: ""
                    writeJson(sock, 200, JSONObject().put("dir", dir).toString())
                }
                "/haptic" -> {
                    val kind = try {
                        if (bodyStr.isNotBlank()) JSONObject(bodyStr).optString("kind", "tick") else "tick"
                    } catch (_: Throwable) {
                        "tick"
                    }
                    try {
                        hapticHandler?.invoke(kind)
                    } catch (_: Throwable) {
                        // Ignore on unsupported devices
                    }
                    writeJson(sock, 200, """{"ok":true}""")
                }
                "/install-apk" -> {
                    val ctx = appContext
                    if (ctx == null) {
                        writeJson(sock, 502, """{"ok":false,"error":"App context unavailable"}""")
                        return
                    }
                    try {
                        val payload = if (bodyStr.isNotBlank()) JSONObject(bodyStr) else JSONObject()
                        val rawPath = payload.optString("path", "").trim()
                        if (rawPath.isEmpty()) {
                            writeJson(sock, 400, """{"ok":false,"error":"Missing APK path"}""")
                            return
                        }
                        val target = File(rawPath).canonicalFile
                        val allowedFiles = File(ctx.filesDir, "updates").canonicalFile
                        val allowedCache = File(ctx.cacheDir, "updates").canonicalFile
                        val insideAllowed = target.path.startsWith(allowedFiles.path + File.separator) ||
                            target.path.startsWith(allowedCache.path + File.separator)
                        if (!insideAllowed || !target.isFile || !target.name.endsWith(".apk", ignoreCase = true)) {
                            writeJson(sock, 400, """{"ok":false,"error":"Invalid APK update path"}""")
                            return
                        }

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                            !ctx.packageManager.canRequestPackageInstalls()
                        ) {
                            val permIntent = Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:${ctx.packageName}")
                            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            ctx.startActivity(permIntent)
                            writeJson(
                                sock,
                                200,
                                """{"ok":false,"needsPermission":true,"error":"Grant install unknown apps permission"}"""
                            )
                            return
                        }

                        val authority = "${ctx.packageName}.fileprovider"
                        val apkUri = FileProvider.getUriForFile(ctx, authority, target)
                        val installIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(apkUri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        ctx.startActivity(installIntent)
                        writeJson(sock, 200, """{"ok":true}""")
                    } catch (t: Throwable) {
                        val err = JSONObject()
                            .put("ok", false)
                            .put("error", t.message ?: t.javaClass.simpleName)
                        writeJson(sock, 502, err.toString())
                    }
                }
                "/media-state" -> {
                    try {
                        if (bodyStr.isNotBlank()) {
                            val payload = JSONObject(bodyStr)
                            val port = payload.optInt("httpPort", 0)
                            if (port in 1..65535) {
                                serverPort = port
                            }
                            appContext?.let { MediaPlaybackService.updatePlayback(it, payload) }
                        }
                        writeJson(sock, 200, """{"ok":true}""")
                    } catch (_: Throwable) {
                        writeJson(sock, 400, """{"ok":false}""")
                    }
                }
                "/extract" -> {
                    val id = params["id"]?.trim().orEmpty()
                    val quality = params["quality"]?.trim()?.lowercase().orEmpty().ifEmpty { "high" }
                    if (!Regex("^[A-Za-z0-9_-]{11}$").matches(id)) {
                        writeJson(sock, 400, """{"ok":false,"error":"Invalid video id"}""")
                        return
                    }
                    try {
                        val payload = extractAudioJson(id, quality)
                        writeJson(sock, 200, payload.toString())
                    } catch (t: Throwable) {
                        val err = JSONObject()
                            .put("ok", false)
                            .put("error", t.message ?: t.javaClass.simpleName)
                        writeJson(sock, 502, err.toString())
                    }
                }
                else -> {
                    writeJson(sock, 404, """{"ok":false,"error":"Not found"}""")
                }
            }
        }
    }

    private fun extractAudioJson(videoId: String, quality: String): JSONObject {
        val extractor = ServiceList.YouTube.getStreamExtractor("https://www.youtube.com/watch?v=$videoId")
        extractor.fetchPage()

        val streams: List<AudioStream> = extractor.audioStreams
            .filter { it.isUrl && !it.content.isNullOrBlank() }

        if (streams.isEmpty()) {
            throw IllegalStateException("No audio streams returned by NewPipeExtractor")
        }

        val chosen = pickStream(streams, quality)
        val mime = chosen.format?.mimeType ?: "audio/mp4"
        val codec = when {
            mime.contains("webm", ignoreCase = true) || chosen.codec?.contains("opus", ignoreCase = true) == true -> "Opus"
            mime.contains("mp4", ignoreCase = true) || chosen.codec?.contains("mp4a", ignoreCase = true) == true -> "AAC"
            else -> chosen.format?.suffix?.uppercase() ?: "AAC"
        }
        val bitrate = chosen.averageBitrate.takeIf { it > 0 } ?: 128
        val headers = JSONObject()
            .put("User-Agent", EXTRACTOR_UA)
            .put("Referer", "https://www.youtube.com/")

        return JSONObject()
            .put("ok", true)
            .put("url", chosen.content)
            .put("mimeType", mime)
            .put("codec", codec)
            .put("bitrateKbps", bitrate)
            .put("duration", extractor.length.coerceAtLeast(0))
            .put("title", extractor.name ?: "")
            .put("httpHeaders", headers)
    }

    private fun pickStream(streams: List<AudioStream>, quality: String): AudioStream {
        fun isM4a(s: AudioStream): Boolean =
            (s.format?.mimeType ?: "").contains("mp4", ignoreCase = true)

        return when (quality) {
            "low" -> streams
                .filter { it.averageBitrate in 1..72 }
                .sortedWith(compareByDescending<AudioStream> { isM4a(it) }.thenByDescending { it.averageBitrate })
                .firstOrNull()
                ?: streams.minBy { if (it.averageBitrate > 0) it.averageBitrate else Int.MAX_VALUE }

            "medium" -> streams
                .filter { it.averageBitrate in 1..140 }
                .sortedWith(compareByDescending<AudioStream> { isM4a(it) }.thenByDescending { it.averageBitrate })
                .firstOrNull()
                ?: streams.maxBy { it.averageBitrate }

            else -> streams
                .sortedWith(compareByDescending<AudioStream> { isM4a(it) }.thenByDescending { it.averageBitrate })
                .first()
        }
    }

    private fun detectWifiIpv4(): String {
        var fallback = ""
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return ""
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback) continue
                val name = iface.name.lowercase()
                if (
                    name.startsWith("rmnet") ||
                    name.startsWith("v4-rmnet") ||
                    name.startsWith("ccmni") ||
                    name.startsWith("tun") ||
                    name.startsWith("tap") ||
                    name.startsWith("ppp") ||
                    name.startsWith("dummy") ||
                    name == "lo"
                ) {
                    continue
                }
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        val host = addr.hostAddress ?: continue
                        if (
                            name.startsWith("wlan") ||
                            name.startsWith("wifi") ||
                            name.startsWith("eth") ||
                            name.startsWith("ap")
                        ) {
                            return host
                        }
                        if (fallback.isEmpty()) fallback = host
                    }
                }
            }
        } catch (_: Throwable) {
            // Fall through to fallback
        }
        return fallback
    }

    private fun parseQuery(query: String): Map<String, String> {
        if (query.isEmpty()) return emptyMap()
        val map = HashMap<String, String>()
        for (pair in query.split('&')) {
            val idx = pair.indexOf('=')
            if (idx <= 0) continue
            val k = URLDecoder.decode(pair.substring(0, idx), "UTF-8")
            val v = URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
            map[k] = v
        }
        return map
    }

    private fun writeJson(socket: Socket, status: Int, body: String) {
        val reason = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            404 -> "Not Found"
            else -> "Bad Gateway"
        }
        val bodyBytes = body.toByteArray(Charsets.UTF_8)
        val headers = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: ${bodyBytes.size}\r\n" +
            "Connection: close\r\n\r\n"
        val out = socket.getOutputStream()
        out.write(headers.toByteArray(Charsets.UTF_8))
        out.write(bodyBytes)
        out.flush()
    }
}

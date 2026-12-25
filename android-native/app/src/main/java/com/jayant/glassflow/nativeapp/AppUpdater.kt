package com.jayant.glassflow.nativeapp

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

data class UpdateInfo(
    val currentVersion: String,
    val latestVersion: String? = null,
    val updateAvailable: Boolean = false,
    val releaseName: String? = null,
    val notes: String? = null,
    val assetName: String? = null,
    val downloadUrl: String? = null,
    val message: String = "",
)

object AppUpdater {
    private const val REPO = "jayant1309/glass-flow-rs"
    private const val RELEASES_URL = "https://api.github.com/repos/$REPO/releases?per_page=50"
    private const val RELEASES_ATOM_URL = "https://github.com/$REPO/releases.atom"
    private const val EXPANDED_ASSETS_PREFIX = "https://github.com/$REPO/releases/expanded_assets/"
    private val ATOM_TAG_REGEX = Regex("""releases/tag/([^"<&/\s]+)""")
    private val EXPANDED_ASSET_REGEX = Regex("""href="(/jayant1309/glass-flow-rs/releases/download/[^"]+)"""")

    private val json = Json { ignoreUnknownKeys = true }
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private data class ParsedVersion(
        val major: Int,
        val minor: Int,
        val patch: Int,
        val build: Int,
    ) : Comparable<ParsedVersion> {
        override fun compareTo(other: ParsedVersion): Int {
            if (major != other.major) return major.compareTo(other.major)
            if (minor != other.minor) return minor.compareTo(other.minor)
            if (patch != other.patch) return patch.compareTo(other.patch)
            return build.compareTo(other.build)
        }
    }

    private fun parseVersion(raw: String): ParsedVersion? {
        val cleaned = raw.trim()
            .removePrefix("native-")
            .removePrefix("NATIVE-")
            .trimStart('v', 'V')
        val coreAndSuffix = cleaned.split('-', limit = 2)
        val coreParts = coreAndSuffix[0].split('.')
        val major = coreParts.getOrNull(0)?.toIntOrNull() ?: return null
        val minor = coreParts.getOrNull(1)?.toIntOrNull() ?: 0
        val patch = coreParts.getOrNull(2)?.toIntOrNull() ?: 0
        val build = coreAndSuffix.getOrNull(1)
            ?.substringAfterLast('.', missingDelimiterValue = "")
            ?.toIntOrNull() ?: 0
        return ParsedVersion(major, minor, patch, build)
    }

    private fun isNewer(current: String, latest: String): Boolean {
        val c = parseVersion(current) ?: return false
        val l = parseVersion(latest) ?: return false
        return l > c
    }

    private fun isAllowedDownloadUrl(url: String): Boolean {
        return try {
            val uri = Uri.parse(url.trim())
            if (uri.scheme != "https") return false
            if (uri.port != -1 && uri.port != 443) return false
            val host = uri.host?.lowercase() ?: return false
            if (host == "objects.githubusercontent.com" || host == "release-assets.githubusercontent.com") {
                return true
            }
            if (host == "github.com") {
                val path = uri.path?.lowercase() ?: return false
                return path.startsWith("/${REPO.lowercase()}/releases/download/")
            }
            false
        } catch (_: Throwable) {
            false
        }
    }

    private fun isSupportedNativeTag(tag: String): Boolean =
        tag.startsWith("native-v", ignoreCase = true) ||
            (tag.startsWith("v", ignoreCase = true) && !tag.endsWith("-win", ignoreCase = true))

    private fun checkViaWebFeed(currentVersion: String): UpdateInfo? {
        return try {
            val atomReq = Request.Builder()
                .url(RELEASES_ATOM_URL)
                .header("Cache-Control", "no-cache")
                .header("User-Agent", "GlassFlowNative/$currentVersion")
                .build()
            val tags = client.newCall(atomReq).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val xml = resp.body?.string().orEmpty()
                ATOM_TAG_REGEX.findAll(xml)
                    .map { Uri.decode(it.groupValues[1]) }
                    .filter { isSupportedNativeTag(it) && parseVersion(it) != null }
                    .distinct()
                    .sortedByDescending { parseVersion(it) }
                    .take(10)
                    .toList()
            }
            for (tag in tags) {
                val assetsReq = Request.Builder()
                    .url("$EXPANDED_ASSETS_PREFIX${Uri.encode(tag)}")
                    .header("Cache-Control", "no-cache")
                    .header("User-Agent", "GlassFlowNative/$currentVersion")
                    .build()
                val nativeAsset = client.newCall(assetsReq).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val html = resp.body?.string().orEmpty()
                    EXPANDED_ASSET_REGEX.findAll(html)
                        .map { "https://github.com${it.groupValues[1]}" }
                        .firstOrNull { url ->
                            val name = Uri.decode(url.substringAfterLast('/')).lowercase()
                            name.endsWith(".apk") && name.contains("native") && isAllowedDownloadUrl(url)
                        }
                } ?: continue
                val assetName = Uri.decode(nativeAsset.substringAfterLast('/'))
                val newer = isNewer(currentVersion, tag)
                return UpdateInfo(
                    currentVersion = currentVersion,
                    latestVersion = tag,
                    updateAvailable = newer,
                    releaseName = tag,
                    assetName = assetName,
                    downloadUrl = nativeAsset,
                    message = if (newer) "Update $tag ready" else "You're up to date ($currentVersion)",
                )
            }
            null
        } catch (_: Throwable) {
            null
        }
    }

    suspend fun checkForUpdate(currentVersion: String = BuildConfig.VERSION_NAME): UpdateInfo =
        withContext(Dispatchers.IO) {
            checkViaWebFeed(currentVersion)?.let { return@withContext it }
            try {
                val req = Request.Builder()
                    .url(RELEASES_URL)
                    .header("Accept", "application/vnd.github+json")
                    .header("Cache-Control", "no-cache")
                    .header("User-Agent", "GlassFlowNative/$currentVersion")
                    .build()

                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        return@withContext UpdateInfo(
                            currentVersion = currentVersion,
                            message = "Could not check updates (HTTP ${resp.code})",
                        )
                    }
                    val body = resp.body?.string().orEmpty()
                    val releases = json.parseToJsonElement(body).jsonArray

                    var bestVersion: ParsedVersion? = null
                    var bestInfo: UpdateInfo? = null

                    for (el in releases) {
                        val obj = el.jsonObject
                        val draft = obj["draft"]?.jsonPrimitive?.booleanOrNull ?: false
                        val prerelease = obj["prerelease"]?.jsonPrimitive?.booleanOrNull ?: false
                        if (draft || prerelease) continue
                        val tag = obj["tag_name"]?.jsonPrimitive?.content.orEmpty()
                        if (!isSupportedNativeTag(tag)) continue
                        val parsed = parseVersion(tag) ?: continue
                        val assets = obj["assets"]?.jsonArray ?: continue

                        val nativeAsset = assets.firstOrNull { a ->
                            val aObj = a.jsonObject
                            val name = aObj["name"]?.jsonPrimitive?.content?.lowercase().orEmpty()
                            val url = aObj["browser_download_url"]?.jsonPrimitive?.content.orEmpty()
                            name.endsWith(".apk") && name.contains("native") && isAllowedDownloadUrl(url)
                        }?.jsonObject ?: continue

                        if (bestVersion == null || parsed > bestVersion) {
                            val assetName = nativeAsset["name"]?.jsonPrimitive?.content.orEmpty()
                            val downloadUrl = nativeAsset["browser_download_url"]?.jsonPrimitive?.content.orEmpty()
                            val releaseName = obj["name"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() } ?: tag
                            val notes = obj["body"]?.jsonPrimitive?.content?.trim()?.take(400)
                            val newer = isNewer(currentVersion, tag)

                            bestVersion = parsed
                            bestInfo = UpdateInfo(
                                currentVersion = currentVersion,
                                latestVersion = tag,
                                updateAvailable = newer,
                                releaseName = releaseName,
                                notes = notes,
                                assetName = assetName,
                                downloadUrl = downloadUrl,
                                message = if (newer) "Update $tag ready" else "You're up to date ($currentVersion)",
                            )
                        }
                    }

                    bestInfo ?: UpdateInfo(
                        currentVersion = currentVersion,
                        message = "No native APK release published yet",
                    )
                }
            } catch (t: Throwable) {
                UpdateInfo(
                    currentVersion = currentVersion,
                    message = "Update check failed: ${t.message ?: "Network error"}",
                )
            }
        }

    suspend fun downloadAndInstall(
        context: Context,
        info: UpdateInfo,
        onProgress: (Float) -> Unit,
    ): Result<String> = withContext(Dispatchers.IO) {
        val url = info.downloadUrl ?: return@withContext Result.failure(IllegalArgumentException("Missing download URL"))
        if (!isAllowedDownloadUrl(url)) {
            return@withContext Result.failure(SecurityException("Blocked untrusted download host"))
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            withContext(Dispatchers.Main) {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}"),
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(permIntent)
            }
            return@withContext Result.failure(
                IllegalStateException("Allow 'Install unknown apps' for Glass Flow Native, then tap Install again.")
            )
        }

        try {
            val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
            updatesDir.listFiles()?.forEach { it.delete() }
            val apkFile = File(updatesDir, "glass-flow-native-update.apk")

            val req = Request.Builder()
                .url(url)
                .header("User-Agent", "GlassFlowNative/${BuildConfig.VERSION_NAME}")
                .build()

            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return@withContext Result.failure(IllegalStateException("Download failed (HTTP ${resp.code})"))
                }
                val body = resp.body ?: return@withContext Result.failure(IllegalStateException("Empty APK response"))
                val total = body.contentLength()
                var read = 0L
                var lastPct = -1
                val buf = ByteArray(16 * 1024)

                body.byteStream().use { input ->
                    apkFile.outputStream().use { output ->
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            output.write(buf, 0, n)
                            read += n
                            if (total > 0L) {
                                val pct = ((read * 100L) / total).toInt().coerceIn(0, 100)
                                if (pct >= lastPct + 2 || read == total) {
                                    lastPct = pct
                                    onProgress(pct / 100f)
                                }
                            }
                        }
                    }
                }
            }

            if (apkFile.length() < 100_000L) {
                apkFile.delete()
                return@withContext Result.failure(IllegalStateException("Downloaded file looks incomplete"))
            }

            onProgress(1f)
            val contentUri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apkFile,
            )
            withContext(Dispatchers.Main) {
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(contentUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(installIntent)
            }
            Result.success("Opening installer…")
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
}

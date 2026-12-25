package com.jayant.glassflow.nativeapp

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

object GlassApi {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
    }

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    @Volatile
    var spotifyToken: String? = null

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    fun streamUrl(videoId: String, quality: String, refresh: Boolean = false): String =
        "${RustCore.baseUrl}/api/stream?id=${enc(videoId)}&quality=${enc(quality)}${if (refresh) "&refresh=1" else ""}"

    private fun Request.Builder.withSpotify(): Request.Builder {
        val tok = spotifyToken
        if (!tok.isNullOrBlank()) header("X-Spotify-Token", tok)
        return this
    }

    private suspend inline fun <reified T> getJson(pathAndQuery: String): T =
        withContext(Dispatchers.IO) {
            val req = Request.Builder()
                .url("${RustCore.baseUrl}$pathAndQuery")
                .withSpotify()
                .get()
                .build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    error("HTTP ${resp.code} on $pathAndQuery")
                }
                val body = resp.body?.string().orEmpty()
                json.decodeFromString<T>(body)
            }
        }

    private suspend inline fun <reified Req, reified Res> postJson(
        path: String,
        payload: Req,
    ): Res = withContext(Dispatchers.IO) {
        val bodyStr = json.encodeToString(payload)
        val req = Request.Builder()
            .url("${RustCore.baseUrl}$path")
            .withSpotify()
            .post(bodyStr.toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                error("HTTP ${resp.code} on $path")
            }
            val body = resp.body?.string().orEmpty()
            json.decodeFromString<Res>(body)
        }
    }

    suspend fun waitForHealth(): Boolean = withContext(Dispatchers.IO) {
        repeat(20) {
            try {
                val req = Request.Builder().url("${RustCore.baseUrl}/api/health").get().build()
                client.newCall(req).execute().use { if (it.isSuccessful) return@withContext true }
            } catch (_: Throwable) {
                // Retry while Tokio finishes binding
            }
            Thread.sleep(150)
        }
        false
    }

    suspend fun recommendHome(req: RecommendHomeRequest): PersonalizedHomeResponse =
        postJson("/api/recommend/home", req)

    suspend fun explore(refresh: Boolean = false): ExploreResponse =
        getJson("/api/explore${if (refresh) "?refresh=1" else ""}")

    suspend fun searchAll(query: String): UnifiedSearchResponse =
        getJson("/api/search/all?q=${enc(query)}")

    suspend fun searchTracks(query: String): List<Track> =
        try {
            searchAll(query).tracks
        } catch (_: Throwable) {
            emptyList()
        }

    suspend fun albumDetail(id: String): PlaylistDetail =
        getJson("/api/deezer/album?id=${enc(id)}")

    suspend fun spotifyPlaylist(urlOrId: String): PlaylistDetail =
        getJson("/api/spotify/playlist?url_or_id=${enc(urlOrId)}")

    suspend fun artistDetail(name: String, id: String? = null): ArtistDetail {
        val q = buildString {
            append("/api/artist?name=").append(enc(name))
            if (!id.isNullOrBlank()) append("&id=").append(enc(id))
        }
        return getJson(q)
    }

    suspend fun resolveTrack(track: Track, prefer: String? = null): ResolveResponse {
        val q = buildString {
            append("/api/resolve?title=").append(enc(track.title))
            if (track.artist.isNotBlank()) append("&artist=").append(enc(track.artist))
            if (track.duration > 0) append("&duration=").append(track.duration)
            if (!prefer.isNullOrBlank()) append("&prefer=").append(enc(prefer))
        }
        return getJson(q)
    }

    suspend fun prepare(videoId: String, quality: String): PrepareResponse =
        getJson("/api/prepare?id=${enc(videoId)}&quality=${enc(quality)}")

    suspend fun lyrics(track: Track): LyricsResponse {
        val q = buildString {
            append("/api/lyrics?title=").append(enc(track.title))
            if (track.artist.isNotBlank()) append("&artist=").append(enc(track.artist))
            if (track.duration > 0) append("&duration=").append(track.duration)
            append("&source=auto")
        }
        return getJson(q)
    }

    suspend fun translateLyrics(lines: List<String>, targetLang: String = "en"): LyricsTranslateResponse =
        postJson("/api/lyrics/translate", LyricsTranslateRequest(lines = lines, targetLang = targetLang))

    suspend fun smartRadio(req: SmartRadioRequest): List<Track> =
        postJson<SmartRadioRequest, RadioResponse>("/api/recommend/radio", req).tracks

    suspend fun connectPeers(): ConnectPeersResponse =
        getJson("/api/connect/peers")

    suspend fun connectScan(): ConnectPeersResponse =
        postJson("/api/connect/scan", emptyMap<String, String>())

    suspend fun connectManualPeer(host: String, port: Int?, pin: String?): ConnectPeerDevice =
        postJson("/api/connect/peers/manual", ConnectManualPeerRequest(host, port, pin))

    suspend fun connectTransfer(targetPeerId: String): ConnectOkResponse =
        postJson("/api/connect/transfer", ConnectTransferRequest(targetPeerId))

    suspend fun connectSetPeerPin(peerId: String, pin: String): ConnectOkResponse =
        postJson("/api/connect/peers/pin", ConnectPeerPinRequest(peerId, pin))

    suspend fun connectSetAllowLanGuests(allow: Boolean): ConnectPairingStatus =
        postJson("/api/connect/pairing", ConnectPairingUpdate(allowLanGuests = allow))

    suspend fun connectUpdateIdentity(name: String, deviceType: String = "android") {
        try {
            postJson<ConnectDeviceIdentityUpdate, ConnectDeviceInfo>(
                "/api/connect/identity",
                ConnectDeviceIdentityUpdate(name = name, deviceType = deviceType),
            )
        } catch (_: Throwable) {
            // Best-effort identity update
        }
    }

    class PairingRequiredException(val peerId: String, message: String) : Exception(message)

    suspend fun connectPostState(snapshot: ConnectPlaybackSnapshot) {
        try {
            postJson<ConnectPlaybackSnapshot, ConnectOkResponse>("/api/connect/state", snapshot)
        } catch (_: Throwable) {
            // Best-effort state broadcast
        }
    }

    suspend fun connectCommands(since: Long): ConnectCommandsResponse =
        getJson("/api/connect/commands?since=$since")

    suspend fun connectFetchPeerState(peerId: String): ConnectPlaybackSnapshot =
        withContext(Dispatchers.IO) {
            val req = Request.Builder()
                .url("${RustCore.baseUrl}/api/connect/remote/${enc(peerId)}/state")
                .get()
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (resp.code == 401) {
                    throw PairingRequiredException(peerId, "Pairing PIN required")
                }
                if (!resp.isSuccessful) error("HTTP ${resp.code} reading peer state")
                json.decodeFromString<ConnectPlaybackSnapshot>(body)
            }
        }

    suspend fun connectSendPeerAction(peerId: String, action: String): Boolean =
        connectSendPeerCommand(peerId, ConnectRemoteCommand(action = action))

    suspend fun connectSendPeerCommand(peerId: String, command: ConnectRemoteCommand): Boolean =
        withContext(Dispatchers.IO) {
            val payload = json.encodeToString(command)
            val req = Request.Builder()
                .url("${RustCore.baseUrl}/api/connect/remote/${enc(peerId)}/command")
                .post(payload.toRequestBody(jsonMedia))
                .build()
            client.newCall(req).execute().use { resp ->
                if (resp.code == 401) {
                    throw PairingRequiredException(peerId, "Pairing PIN required")
                }
                resp.isSuccessful
            }
        }

    suspend fun cloudStatus(): CloudStatusResponse =
        getJson("/api/cloud/status")

    suspend fun cloudConfigure(supabaseUrl: String, anonKey: String): CloudStatusResponse =
        postJson("/api/cloud/config", CloudConfigRequest(supabaseUrl, anonKey))

    suspend fun cloudSignup(email: String, password: String): CloudAuthResponse =
        postJson("/api/cloud/auth/signup", CloudAuthRequest(email, password))

    suspend fun cloudLogin(email: String, password: String): CloudAuthResponse =
        postJson("/api/cloud/auth/login", CloudAuthRequest(email, password))

    suspend fun cloudLogout(): CloudAuthResponse =
        postJson("/api/cloud/auth/logout", emptyMap<String, String>())

    suspend fun cloudSync(payload: CloudSyncLibraryPayload): CloudSyncResponse =
        postJson("/api/cloud/sync", CloudSyncRequest(payload))
}

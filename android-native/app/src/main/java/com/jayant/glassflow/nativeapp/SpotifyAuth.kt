package com.jayant.glassflow.nativeapp

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

object SpotifyAuth {
    // Reuse the loopback redirect URI registered in the Spotify Dashboard for desktop/mobile;
    // glass-core on Android bounces http://127.0.0.1:17420/?code=... to glassflow://spotify-callback.
    const val REDIRECT_URI = "http://127.0.0.1:17420/"
    private const val PREFS_NAME = "glass_spotify_pkce"
    private const val SCOPES = "user-read-private playlist-read-private playlist-read-collaborative user-top-read user-library-read"

    private val json = Json { ignoreUnknownKeys = true }
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    private fun randomUrlSafe(length: Int): String {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
        val rng = SecureRandom()
        val sb = StringBuilder(length)
        repeat(length) { sb.append(alphabet[rng.nextInt(alphabet.length)]) }
        return sb.toString()
    }

    private fun sha256Challenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun startLogin(context: Context, clientId: String): Result<Unit> {
        val cleanId = clientId.trim()
        if (!Regex("^[a-fA-F0-9]{20,40}$").matches(cleanId)) {
            return Result.failure(IllegalArgumentException("Enter your 32-char Spotify Client ID."))
        }
        val verifier = randomUrlSafe(64)
        val state = randomUrlSafe(24)
        val challenge = sha256Challenge(verifier)

        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString("verifier", verifier)
            .putString("state", state)
            .putString("client_id", cleanId)
            .putLong("ts", System.currentTimeMillis())
            .apply()

        val uri = Uri.parse("https://accounts.spotify.com/authorize").buildUpon()
            .appendQueryParameter("client_id", cleanId)
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("redirect_uri", REDIRECT_URI)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("state", state)
            .appendQueryParameter("scope", SCOPES)
            .build()

        return try {
            context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            Result.success(Unit)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun handleCallback(context: Context, uri: Uri, store: GlassStore): Result<String> =
        withContext(Dispatchers.IO) {
            val error = uri.getQueryParameter("error")
            if (!error.isNullOrBlank()) {
                return@withContext Result.failure(IllegalStateException("Spotify login cancelled: $error"))
            }
            val code = uri.getQueryParameter("code")
                ?: return@withContext Result.failure(IllegalStateException("Missing Spotify authorization code"))
            val returnedState = uri.getQueryParameter("state").orEmpty()

            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val savedState = prefs.getString("state", "").orEmpty()
            val verifier = prefs.getString("verifier", "").orEmpty()
            val clientId = prefs.getString("client_id", "").orEmpty()
            val ts = prefs.getLong("ts", 0L)
            prefs.edit().clear().apply()

            if (verifier.isBlank() || clientId.isBlank() || savedState != returnedState || System.currentTimeMillis() - ts > 10 * 60_000L) {
                return@withContext Result.failure(IllegalStateException("Spotify login session expired. Please try again."))
            }

            try {
                val form = FormBody.Builder()
                    .add("client_id", clientId)
                    .add("grant_type", "authorization_code")
                    .add("code", code)
                    .add("redirect_uri", REDIRECT_URI)
                    .add("code_verifier", verifier)
                    .build()
                val req = Request.Builder()
                    .url("https://accounts.spotify.com/api/token")
                    .post(form)
                    .build()
                client.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        return@withContext Result.failure(IllegalStateException("Spotify token error (HTTP ${resp.code})"))
                    }
                    val obj = json.parseToJsonElement(body).jsonObject
                    val access = obj["access_token"]?.jsonPrimitive?.content.orEmpty()
                    val refresh = obj["refresh_token"]?.jsonPrimitive?.content.orEmpty()
                    val expiresIn = obj["expires_in"]?.jsonPrimitive?.longOrNull ?: 3600L
                    if (access.isBlank()) {
                        return@withContext Result.failure(IllegalStateException("Empty Spotify access token"))
                    }
                    store.saveSpotifyAuth(
                        clientId = clientId,
                        accessToken = access,
                        refreshToken = refresh,
                        expiresAtMs = System.currentTimeMillis() + expiresIn * 1000L,
                    )
                    Result.success("Spotify connected!")
                }
            } catch (t: Throwable) {
                Result.failure(t)
            }
        }

    suspend fun ensureFreshToken(store: GlassStore): String? = withContext(Dispatchers.IO) {
        val snap = store.state.value
        if (snap.spotifyAccessToken.isBlank()) return@withContext null
        if (System.currentTimeMillis() + 60_000L < snap.spotifyExpiresAtMs) {
            return@withContext snap.spotifyAccessToken
        }
        if (snap.spotifyRefreshToken.isBlank() || snap.spotifyClientId.isBlank()) {
            return@withContext snap.spotifyAccessToken
        }
        try {
            val form = FormBody.Builder()
                .add("client_id", snap.spotifyClientId)
                .add("grant_type", "refresh_token")
                .add("refresh_token", snap.spotifyRefreshToken)
                .build()
            val req = Request.Builder()
                .url("https://accounts.spotify.com/api/token")
                .post(form)
                .build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext snap.spotifyAccessToken
                val obj = json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject
                val access = obj["access_token"]?.jsonPrimitive?.content.orEmpty()
                val refresh = obj["refresh_token"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() } ?: snap.spotifyRefreshToken
                val expiresIn = obj["expires_in"]?.jsonPrimitive?.longOrNull ?: 3600L
                if (access.isNotBlank()) {
                    store.saveSpotifyAuth(
                        clientId = snap.spotifyClientId,
                        accessToken = access,
                        refreshToken = refresh,
                        expiresAtMs = System.currentTimeMillis() + expiresIn * 1000L,
                    )
                    return@withContext access
                }
                snap.spotifyAccessToken
            }
        } catch (_: Throwable) {
            snap.spotifyAccessToken
        }
    }
}

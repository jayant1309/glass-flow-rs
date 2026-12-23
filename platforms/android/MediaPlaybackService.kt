package com.jayant.glassflow

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class MediaPlaybackService : Service() {
    companion object {
        private const val CHANNEL_ID = "glassflow_playback"
        private const val NOTIF_ID = 17420

        private const val ACTION_UPDATE = "com.jayant.glassflow.action.UPDATE"
        private const val ACTION_PREV = "com.jayant.glassflow.action.PREV"
        private const val ACTION_TOGGLE = "com.jayant.glassflow.action.TOGGLE"
        private const val ACTION_NEXT = "com.jayant.glassflow.action.NEXT"
        private const val ACTION_LIKE = "com.jayant.glassflow.action.LIKE"
        private const val ACTION_STOP = "com.jayant.glassflow.action.STOP"

        @Volatile
        private var activeInstance: MediaPlaybackService? = null

        @Volatile
        private var pendingState: PlaybackData? = null

        private const val MAX_ART_CACHE = 6
        private val artLock = Any()
        private val artCache = object : LinkedHashMap<String, Bitmap>(MAX_ART_CACHE + 1, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Bitmap>?): Boolean {
                return size > MAX_ART_CACHE
            }
        }

        private fun getCachedArt(url: String): Bitmap? = synchronized(artLock) {
            artCache[url]
        }

        private fun putCachedArt(url: String, bmp: Bitmap) = synchronized(artLock) {
            artCache[url] = bmp
        }

        private val bgExec = Executors.newCachedThreadPool()
        private val httpClient = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()

        data class PlaybackData(
            val title: String,
            val artist: String,
            val artworkUrl: String,
            val isPlaying: Boolean,
            val positionMs: Long,
            val durationMs: Long,
            val httpPort: Int,
        )

        fun updatePlayback(context: Context, json: JSONObject) {
            val title = json.optString("title", "").trim()
            if (title.isEmpty()) return
            val data = PlaybackData(
                title = title,
                artist = json.optString("artist", "Glass Flow").trim().ifEmpty { "Glass Flow" },
                artworkUrl = json.optString("artwork", "").trim(),
                isPlaying = json.optBoolean("isPlaying", false),
                positionMs = json.optLong("positionMs", 0L).coerceAtLeast(0L),
                durationMs = json.optLong("durationMs", 0L).coerceAtLeast(0L),
                httpPort = json.optInt("httpPort", 17420).takeIf { it > 0 } ?: 17420,
            )
            pendingState = data

            val running = activeInstance
            if (running != null) {
                running.mainHandler.post { running.applyState(data, forceForegroundStart = false) }
                return
            }

            if (!data.isPlaying) return

            val intent = Intent(context, MediaPlaybackService::class.java).apply {
                action = ACTION_UPDATE
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ContextCompat.startForegroundService(context, intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // Ignore if Android 12+ blocks starting foreground service while backgrounded
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private lateinit var mediaSession: MediaSessionCompat
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var resumeOnFocusGain: Boolean = false
    private var noisyReceiverRegistered: Boolean = false
    private var currentData: PlaybackData? = null
    private var loadingArtUrl: String = ""
    private var isInForeground: Boolean = false

    private val becomingNoisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                resumeOnFocusGain = false
                sendLocalCommand("""{"action":"pause"}""")
            }
        }
    }

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                resumeOnFocusGain = false
                sendLocalCommand("""{"action":"pause"}""")
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                if (currentData?.isPlaying == true) {
                    resumeOnFocusGain = true
                    sendLocalCommand("""{"action":"pause"}""")
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                if (resumeOnFocusGain) {
                    resumeOnFocusGain = false
                    sendLocalCommand("""{"action":"play"}""")
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        ensureNotificationChannel()

        mediaSession = MediaSessionCompat(this, "GlassFlowMedia").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() = sendLocalCommand("""{"action":"play"}""")
                override fun onPause() = sendLocalCommand("""{"action":"pause"}""")
                override fun onSkipToNext() = sendLocalCommand("""{"action":"next"}""")
                override fun onSkipToPrevious() = sendLocalCommand("""{"action":"prev"}""")
                override fun onSeekTo(pos: Long) {
                    val sec = (pos.coerceAtLeast(0L) / 1000.0)
                    sendLocalCommand("""{"action":"seek","position":$sec}""")
                }
                override fun onStop() {
                    sendLocalCommand("""{"action":"pause"}""")
                    stopSelf()
                }
            })
            isActive = true
        }

        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "glassflow:audio")
            wakeLock?.setReferenceCounted(false)
        } catch (_: Throwable) {
            // Non-fatal
        }

        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        try {
            registerReceiver(
                becomingNoisyReceiver,
                IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
            )
            noisyReceiverRegistered = true
        } catch (_: Throwable) {
            // Non-fatal
        }
    }

    private fun requestAudioFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
                val req = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusListener)
                    .build()
                    .also { audioFocusRequest = it }
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(
                    audioFocusListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                )
            }
        } catch (_: Throwable) {
            // Ignore on restricted OEM builds
        }
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusListener)
            }
        } catch (_: Throwable) {
            // Ignore
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PREV -> sendLocalCommand("""{"action":"prev"}""")
            ACTION_TOGGLE -> sendLocalCommand("""{"action":"toggle"}""")
            ACTION_NEXT -> sendLocalCommand("""{"action":"next"}""")
            ACTION_LIKE -> sendLocalCommand("""{"action":"toggle_like"}""")
            ACTION_STOP -> {
                sendLocalCommand("""{"action":"pause"}""")
                abandonAudioFocus()
                releaseWakeLock()
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                val data = pendingState ?: PlaybackData(
                    title = "Glass Flow",
                    artist = "Ready",
                    artworkUrl = "",
                    isPlaying = false,
                    positionMs = 0L,
                    durationMs = 0L,
                    httpPort = 17420,
                )
                applyState(data, forceForegroundStart = !isInForeground)
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        activeInstance = null
        if (noisyReceiverRegistered) {
            try {
                unregisterReceiver(becomingNoisyReceiver)
            } catch (_: Throwable) {
                // Ignore
            }
            noisyReceiverRegistered = false
        }
        abandonAudioFocus()
        releaseWakeLock()
        try {
            mediaSession.isActive = false
            mediaSession.release()
        } catch (_: Throwable) {
            // Ignore cleanup errors
        }
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Playback Controls",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Now Playing controls and lock screen playback"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun acquireWakeLock() {
        try {
            wakeLock?.let { if (!it.isHeld) it.acquire(4 * 60 * 60 * 1000L) }
        } catch (_: Throwable) {
            // Ignore
        }
    }

    private fun releaseWakeLock() {
        try {
            wakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
            // Ignore
        }
    }

    private fun applyState(data: PlaybackData, forceForegroundStart: Boolean = false) {
        currentData = data

        if (data.isPlaying) {
            acquireWakeLock()
            requestAudioFocus()
        } else {
            releaseWakeLock()
        }

        val stateCode = if (data.isPlaying) {
            PlaybackStateCompat.STATE_PLAYING
        } else {
            PlaybackStateCompat.STATE_PAUSED
        }
        val actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
            PlaybackStateCompat.ACTION_SEEK_TO or
            PlaybackStateCompat.ACTION_STOP

        mediaSession.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(stateCode, data.positionMs, if (data.isPlaying) 1.0f else 0.0f)
                .build()
        )

        val cached = if (data.artworkUrl.isNotEmpty()) getCachedArt(data.artworkUrl) else null
        updateMetadataAndNotification(data, cached, forceForegroundStart)

        if (data.artworkUrl.isNotEmpty() && cached == null && loadingArtUrl != data.artworkUrl) {
            val targetUrl = data.artworkUrl
            loadingArtUrl = targetUrl
            bgExec.execute {
                val bmp = fetchBitmap(targetUrl)
                if (bmp != null) {
                    putCachedArt(targetUrl, bmp)
                    mainHandler.post {
                        if (loadingArtUrl == targetUrl) loadingArtUrl = ""
                        if (activeInstance === this) {
                            currentData?.let { latest ->
                                if (latest.artworkUrl == targetUrl) {
                                    updateMetadataAndNotification(latest, bmp, forceForegroundStart = false)
                                }
                            }
                        }
                    }
                } else {
                    mainHandler.post {
                        if (loadingArtUrl == targetUrl) loadingArtUrl = ""
                    }
                }
            }
        }
    }

    private fun updateMetadataAndNotification(
        data: PlaybackData,
        art: Bitmap?,
        forceForegroundStart: Boolean,
    ) {
        val metaBuilder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, data.title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, data.artist)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_TITLE, data.title)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, data.artist)
        if (data.durationMs > 0) {
            metaBuilder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, data.durationMs)
        }
        if (art != null) {
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, art)
        }
        mediaSession.setMetadata(metaBuilder.build())

        val notif = buildNotification(data, art)
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager

        if (data.isPlaying || forceForegroundStart) {
            try {
                val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                } else {
                    0
                }
                ServiceCompat.startForeground(this, NOTIF_ID, notif, fgType)
                isInForeground = true
            } catch (_: Throwable) {
                nm?.notify(NOTIF_ID, notif)
            }
        }

        if (!data.isPlaying) {
            if (isInForeground) {
                try {
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
                } catch (_: Throwable) {
                    // Ignore
                }
                isInForeground = false
            }
            nm?.notify(NOTIF_ID, notif)
        }
    }

    private fun serviceActionIntent(action: String, reqCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).setAction(action)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getService(this, reqCode, intent, flags)
    }

    private fun buildNotification(data: PlaybackData, art: Bitmap?): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val smallIcon = R.drawable.ic_notif_glassflow
        val playPauseIcon = if (data.isPlaying) {
            R.drawable.ic_notif_pause
        } else {
            R.drawable.ic_notif_play
        }
        val playPauseLabel = if (data.isPlaying) "Pause" else "Play"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(smallIcon)
            .setLargeIcon(art)
            .setContentTitle(data.title)
            .setContentText(data.artist)
            .setContentIntent(contentPi)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOnlyAlertOnce(true)
            .setOngoing(data.isPlaying)
            .addAction(
                R.drawable.ic_notif_prev,
                "Previous",
                serviceActionIntent(ACTION_PREV, 1)
            )
            .addAction(
                playPauseIcon,
                playPauseLabel,
                serviceActionIntent(ACTION_TOGGLE, 2)
            )
            .addAction(
                R.drawable.ic_notif_next,
                "Next",
                serviceActionIntent(ACTION_NEXT, 3)
            )
            .addAction(
                R.drawable.ic_notif_like,
                "Like",
                serviceActionIntent(ACTION_LIKE, 4)
            )
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun fetchBitmap(url: String): Bitmap? {
        return try {
            val req = Request.Builder().url(url).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val bytes = resp.body?.bytes() ?: return null
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun sendLocalCommand(jsonBody: String) {
        val port = currentData?.httpPort ?: pendingState?.httpPort ?: NewPipeBridge.serverPort
        bgExec.execute {
            try {
                val mediaType = "application/json; charset=utf-8".toMediaType()
                val req = Request.Builder()
                    .url("http://127.0.0.1:$port/api/connect/command")
                    .post(jsonBody.toRequestBody(mediaType))
                    .build()
                httpClient.newCall(req).execute().close()
            } catch (_: Throwable) {
                // Ignore if server is shutting down
            }
        }
    }
}

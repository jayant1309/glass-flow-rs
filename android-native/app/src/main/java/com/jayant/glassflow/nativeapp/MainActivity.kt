package com.jayant.glassflow.nativeapp

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.jayant.glassflow.nativeapp.ui.GlassFlowApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private lateinit var store: GlassStore
    private lateinit var player: PlaybackController
    private var pendingSpotifyUri by mutableStateOf<Uri?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
        }

        store = GlassStore(applicationContext)
        player = PlaybackController(applicationContext, store)
        captureSpotifyIntent(intent)

        setContent {
            var serverReady by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                val ok = withContext(Dispatchers.IO) {
                    val port = RustCore.ensureStarted(applicationContext)
                    if (port > 0) GlassApi.waitForHealth() else false
                }
                serverReady = ok
            }

            GlassFlowApp(
                serverReady = serverReady,
                store = store,
                player = player,
                spotifyCallbackUri = pendingSpotifyUri,
                onSpotifyCallbackHandled = { pendingSpotifyUri = null },
                onLightBarsChanged = { isLight ->
                    val style = if (isLight) {
                        SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                    } else {
                        SystemBarStyle.dark(Color.TRANSPARENT)
                    }
                    enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
                },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        captureSpotifyIntent(intent)
    }

    private fun captureSpotifyIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "glassflow" && data.host == "spotify-callback") {
            pendingSpotifyUri = data
        }
    }

    override fun onDestroy() {
        player.release()
        super.onDestroy()
    }
}

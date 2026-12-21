package com.jayant.glassflow

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.ceil

class MainActivity : TauriActivity() {
    private var multicastLock: WifiManager.MulticastLock? = null
    private var activeWebView: WebView? = null
    private var lastSafeTopDp: Int = 0
    private var lastSafeBottomDp: Int = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        // Initialize bridge context for MediaPlaybackService and start standalone NewPipeExtractor bridge
        NewPipeBridge.initContext(applicationContext)
        NewPipeBridge.startOnce()

        // Acquire Wi-Fi multicast lock so Android phones & Fire TV Sticks receive Glass Connect LAN discovery packets
        try {
            val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val lock = wifi?.createMulticastLock("glassflow-connect")
            lock?.setReferenceCounted(true)
            lock?.acquire()
            multicastLock = lock
        } catch (_: Throwable) {
            // Non-fatal on devices without Wi-Fi multicast support
        }

        // Edge-to-edge transparent obsidian system bars with light icons
        try {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = false
            controller.isAppearanceLightNavigationBars = false
        } catch (_: Throwable) {
            // Ignore on older Fire OS builds
        }

        super.onCreate(savedInstanceState)

        // Request POST_NOTIFICATIONS on Android 13+ so MediaStyle Now Playing notification shows cleanly
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
                }
            } catch (_: Throwable) {
                // Ignore
            }
        }
    }

    override fun onResume() {
        super.onResume()
        injectSafeInsets()
    }

    override fun onDestroy() {
        try {
            multicastLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
            // Ignore cleanup errors
        }
        multicastLock = null
        activeWebView = null
        super.onDestroy()
    }

    private fun injectSafeInsets() {
        val wv = activeWebView ?: return
        val top = lastSafeTopDp
        val bottom = lastSafeBottomDp
        val js =
            "document.documentElement.style.setProperty('--safe-top','${top}px');" +
            "document.documentElement.style.setProperty('--safe-bottom','${bottom}px');"
        wv.post {
            try {
                wv.evaluateJavascript(js, null)
            } catch (_: Throwable) {
                // Ignore if WebView is not ready
            }
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        activeWebView = webView
        webView.setBackgroundColor(Color.BLACK)
        // Allow Fire TV remote & instant-skip audio playback without touchscreen tap gesture
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.domStorageEnabled = true

        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = view.resources.displayMetrics.density.coerceAtLeast(1f)
            lastSafeTopDp = ceil(bars.top / density).toInt()
            lastSafeBottomDp = ceil(bars.bottom / density).toInt()
            injectSafeInsets()
            windowInsets
        }
        ViewCompat.requestApplyInsets(webView)

        // Re-apply after initial localhost navigation completes so CSS vars stick on the live DOM
        webView.postDelayed({ injectSafeInsets() }, 450)
        webView.postDelayed({ injectSafeInsets() }, 1500)
        webView.postDelayed({ injectSafeInsets() }, 3200)
    }
}

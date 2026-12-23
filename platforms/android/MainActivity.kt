package com.jayant.glassflow

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.ceil

class MainActivity : TauriActivity() {
    private var multicastLock: WifiManager.MulticastLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var activeWebView: WebView? = null
    private var lastSafeTopDp: Int = 0
    private var lastSafeBottomDp: Int = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        // Initialize bridge context for MediaPlaybackService and start standalone NewPipeExtractor bridge
        NewPipeBridge.initContext(applicationContext)
        NewPipeBridge.setHapticHandler { kind ->
            window.decorView.post {
                val feedback = when (kind) {
                    "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        HapticFeedbackConstants.CONFIRM
                    } else {
                        HapticFeedbackConstants.VIRTUAL_KEY
                    }
                    "tap" -> HapticFeedbackConstants.VIRTUAL_KEY
                    else -> HapticFeedbackConstants.CLOCK_TICK
                }
                try {
                    window.decorView.performHapticFeedback(
                        feedback,
                        HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING
                    )
                } catch (_: Throwable) {
                    // Ignore on devices without vibrator
                }
            }
        }
        NewPipeBridge.startOnce()

        // Acquire Wi-Fi multicast + low-latency locks so Android phones & Fire TV Sticks keep
        // Glass Connect LAN sockets responsive during background/screen-off playback.
        try {
            val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val lock = wifi?.createMulticastLock("glassflow-connect")
            lock?.setReferenceCounted(true)
            lock?.acquire()
            multicastLock = lock

            val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            val wLock = wifi?.createWifiLock(wifiMode, "glassflow-lan")
            wLock?.setReferenceCounted(false)
            wLock?.acquire()
            wifiLock = wLock
        } catch (_: Throwable) {
            // Non-fatal on devices without Wi-Fi multicast/lock support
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

        // Read system bar & display cutout insets directly from decorView so Tauri parent views cannot swallow them
        try {
            ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, windowInsets ->
                captureInsetsFrom(windowInsets, view.resources.displayMetrics.density)
                injectSafeInsets()
                ViewCompat.onApplyWindowInsets(view, windowInsets)
            }
            ViewCompat.requestApplyInsets(window.decorView)
        } catch (_: Throwable) {
            // Fallback to resource dimen below
        }

        // Intercept Android swipe-back gesture & Fire TV Back button so overlays/menus/Now Playing close cleanly
        // instead of quitting the entire app; when already at Home root, minimize to background so audio keeps playing.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = activeWebView
                if (wv == null) {
                    moveTaskToBack(true)
                    return
                }
                try {
                    wv.evaluateJavascript(
                        "(function(){try{return window.__glassHandleBack?String(window.__glassHandleBack()):'false';}catch(e){return 'false';}})()"
                    ) { result ->
                        val handled = result != null && result.contains("true", ignoreCase = true)
                        if (!handled) {
                            moveTaskToBack(true)
                        }
                    }
                } catch (_: Throwable) {
                    moveTaskToBack(true)
                }
            }
        })

        // Request required Android 13+ / Android 17+ runtime permissions (notifications, nearby Wi-Fi,
        // and ACCESS_LOCAL_NETWORK which Android 17 requires for all LAN sockets when targetSdk >= 37).
        requestRequiredPermissions()
    }

    private fun requestRequiredPermissions() {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            val needed = mutableListOf<String>()
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            if (checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.NEARBY_WIFI_DEVICES)
            }
            if (Build.VERSION.SDK_INT >= 37) {
                val localNetPerm = "android.permission.ACCESS_LOCAL_NETWORK"
                if (checkSelfPermission(localNetPerm) != PackageManager.PERMISSION_GRANTED) {
                    needed.add(localNetPerm)
                }
            }
            if (needed.isNotEmpty()) {
                requestPermissions(needed.toTypedArray(), 1001)
            }
        } catch (_: Throwable) {
            // Ignore on older OEM builds
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 1001 && grantResults.any { it == PackageManager.PERMISSION_GRANTED }) {
            triggerConnectScan()
        }
    }

    private fun triggerConnectScan() {
        Thread {
            try {
                val port = NewPipeBridge.serverPort.takeIf { it in 1..65535 } ?: 17420
                val url = java.net.URL("http://127.0.0.1:$port/api/connect/scan")
                val conn = (url.openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 1500
                    readTimeout = 3000
                }
                conn.responseCode
                conn.disconnect()
            } catch (_: Throwable) {
                // Non-fatal if embedded server is still starting
            }
        }.start()
    }

    override fun onResume() {
        super.onResume()
        refreshRootInsets()
        injectSafeInsets()
        // Re-acquire Wi-Fi lock if released by OS and wake Glass Connect LAN discovery on the real bound port
        try {
            wifiLock?.let { if (!it.isHeld) it.acquire() }
        } catch (_: Throwable) {
            // Non-fatal
        }
        triggerConnectScan()
    }

    override fun onDestroy() {
        try {
            multicastLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
            // Ignore cleanup errors
        }
        try {
            wifiLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
            // Ignore cleanup errors
        }
        multicastLock = null
        wifiLock = null
        activeWebView = null
        NewPipeBridge.setHapticHandler(null)
        super.onDestroy()
    }

    private fun statusBarFallbackDp(density: Float): Int {
        return try {
            val resId = resources.getIdentifier("status_bar_height", "dimen", "android")
            if (resId > 0) {
                ceil(resources.getDimensionPixelSize(resId) / density).toInt()
            } else {
                0
            }
        } catch (_: Throwable) {
            0
        }
    }

    private fun captureInsetsFrom(windowInsets: WindowInsetsCompat, rawDensity: Float) {
        val density = rawDensity.coerceAtLeast(1f)
        val bars = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        var topDp = ceil(bars.top / density).toInt()
        val bottomDp = ceil(bars.bottom / density).toInt()
        if (topDp == 0) {
            topDp = statusBarFallbackDp(density)
        }
        if (topDp > 0) {
            lastSafeTopDp = topDp
        }
        lastSafeBottomDp = bottomDp
        NewPipeBridge.updateInsets(lastSafeTopDp, lastSafeBottomDp)
    }

    private fun refreshRootInsets() {
        try {
            val rootInsets = ViewCompat.getRootWindowInsets(window.decorView)
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            if (rootInsets != null) {
                captureInsetsFrom(rootInsets, density)
            } else if (lastSafeTopDp == 0) {
                lastSafeTopDp = statusBarFallbackDp(density)
                NewPipeBridge.updateInsets(lastSafeTopDp, lastSafeBottomDp)
            }
        } catch (_: Throwable) {
            // Ignore
        }
    }

    private fun injectSafeInsets() {
        val wv = activeWebView ?: return
        if (lastSafeTopDp == 0) {
            refreshRootInsets()
        }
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

        refreshRootInsets()
        injectSafeInsets()

        // Re-apply after initial localhost navigation completes so CSS vars stick on the live DOM
        webView.postDelayed({ refreshRootInsets(); injectSafeInsets() }, 250)
        webView.postDelayed({ refreshRootInsets(); injectSafeInsets() }, 900)
        webView.postDelayed({ refreshRootInsets(); injectSafeInsets() }, 2200)
    }
}

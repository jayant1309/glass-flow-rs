package com.jayant.glassflow

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Bundle
import android.webkit.WebView

class MainActivity : TauriActivity() {
    private var multicastLock: WifiManager.MulticastLock? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        // Start standalone NewPipeExtractor loopback bridge before Tauri boots glass-core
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

        super.onCreate(savedInstanceState)
    }

    override fun onDestroy() {
        try {
            multicastLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
            // Ignore cleanup errors
        }
        multicastLock = null
        super.onDestroy()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        // Allow Fire TV remote & instant-skip audio playback without touchscreen tap gesture
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.domStorageEnabled = true
    }
}

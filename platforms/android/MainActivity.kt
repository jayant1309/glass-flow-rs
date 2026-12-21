package com.jayant.glassflow

import android.os.Bundle
import android.webkit.WebView

class MainActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Start standalone NewPipeExtractor loopback bridge before Tauri boots glass-core
        NewPipeBridge.startOnce()
        super.onCreate(savedInstanceState)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        // Allow Fire TV remote & instant-skip audio playback without touchscreen tap gesture
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.domStorageEnabled = true
    }
}

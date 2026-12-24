package com.jayant.glassflow.nativeapp

import android.content.Context
import android.util.Log

object RustCore {
    private const val TAG = "GlassRustCore"

    @Volatile
    var serverPort: Int = 17420
        private set

    val baseUrl: String
        get() = "http://127.0.0.1:$serverPort"

    private var loaded = false

    @Synchronized
    fun ensureStarted(context: Context): Int {
        if (!loaded) {
            System.loadLibrary("glass_android")
            loaded = true
        }
        val port = nativeStartServer(17420, context.filesDir.absolutePath)
        if (port > 0) {
            serverPort = port
            Log.i(TAG, "Rust glass-core server listening on 127.0.0.1:$port")
        } else {
            Log.e(TAG, "Rust glass-core server failed to start (code=$port)")
        }
        return port
    }

    private external fun nativeStartServer(requestedPort: Int, dataDir: String): Int
}

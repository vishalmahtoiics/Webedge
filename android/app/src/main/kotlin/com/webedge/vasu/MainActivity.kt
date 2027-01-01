package com.webedge.vasu

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.webedge.vasu.data.PairingLink
import com.webedge.vasu.data.parsePairingLink
import com.webedge.vasu.ui.App
import com.webedge.vasu.ui.VasuTheme

class MainActivity : ComponentActivity() {
    /** From the panel's "open in the app" link. It only fills in the form; the person still presses Connect. */
    private var pairing by mutableStateOf<PairingLink?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(android.graphics.Color.TRANSPARENT), SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        pairing = intent.dataString?.let(::parsePairingLink)
        setContent { VasuTheme { App(application as VasuApp, pairing) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let(::parsePairingLink)?.let { pairing = it }
    }
}

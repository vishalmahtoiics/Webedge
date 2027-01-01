package com.webedge.vasu.ui

import android.Manifest
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Snackbar
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.webedge.vasu.UiState
import com.webedge.vasu.VasuApp
import com.webedge.vasu.data.PairingLink
import com.webedge.vasu.device.permissionSettings
import kotlinx.coroutines.delay

enum class Tab(val label: String, val icon: ImageVector) {
    TALK("Talk", Icons.mic),
    NEARBY("Nearby", Icons.people),
    HISTORY("History", Icons.history),
    SETTINGS("Settings", Icons.settings),
}

/** What the screens can ask for. */
interface Actions {
    fun toggleVoice()
    fun send(text: String)
    fun interrupt()
    fun answer(callId: String, approved: Boolean)
    fun newConversation()
    fun startNearby()
    fun pauseNearby(paused: Boolean)
    fun stopNearby()
}

@Composable
fun App(app: VasuApp, pairing: PairingLink?) {
    val session = app.session
    val state by session.state.collectAsStateWithLifecycle()
    if (!state.paired) return Surface(Modifier.fillMaxSize(), color = Hue.night) { PairScreen(pairing, state.notice, app::pair) }

    var afterMic by rememberSaveable { mutableStateOf("") }
    val context = LocalContext.current
    fun begin(what: String) {
        if (what == "nearby") session.startNearby() else session.startVoice()
    }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        app.session.sendHello()
        app.session.refresh()
        if (app.mayListen()) begin(afterMic)
        else {
            session.notify("The microphone is not allowed. You can allow it in Android's settings for this app.")
            context.startActivity(permissionSettings(context))
        }
    }
    fun withMic(what: String) {
        if (app.mayListen()) return begin(what)
        afterMic = what
        val wanted = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (android.os.Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        askMic.launch(wanted.toTypedArray())
    }

    val actions = object : Actions {
        override fun toggleVoice() = if (state.voiceOn) session.endVoice() else withMic("voice")
        override fun send(text: String) = session.sendText(text)
        override fun interrupt() = session.interrupt()
        override fun answer(callId: String, approved: Boolean) = session.answer(callId, approved)
        override fun newConversation() = session.newConversation()
        override fun startNearby() = withMic("nearby")
        override fun pauseNearby(paused: Boolean) = session.pauseNearby(paused)
        override fun stopNearby() = session.stopNearby()
    }

    LaunchedEffect(state.notice) {
        if (state.notice != null) {
            delay(8_000)
            session.clearNotice()
        }
    }

    var tab by rememberSaveable { mutableStateOf(Tab.TALK) }
    var reading by rememberSaveable { mutableStateOf<String?>(null) }
    BackHandler(tab != Tab.TALK || reading != null) { if (reading != null) reading = null else tab = Tab.TALK }

    // Ending a nearby conversation leads to what was written down, to keep, summarize or delete.
    val nearbyId = state.nearby?.conversationId
    var lastNearby by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(nearbyId) {
        if (nearbyId != null) lastNearby = nearbyId
        else if (lastNearby != null) {
            if (tab == Tab.NEARBY) { reading = lastNearby; tab = Tab.HISTORY }
            lastNearby = null
        }
    }

    Shell(state, tab, { tab = it; reading = null }) { wide ->
        when (tab) {
            Tab.TALK -> TalkScreen(state, { session.level.value }, actions, wide)
            Tab.NEARBY -> NearbyScreen(state, { session.level.value }, actions, wide)
            Tab.HISTORY -> {
                val open = reading
                if (open == null) HistoryScreen(app, onChat = { session.openConversation(it); tab = Tab.TALK }, onNearby = { reading = it })
                else TranscriptScreen(app, open) { reading = null }
            }
            Tab.SETTINGS -> SettingsScreen(app, state)
        }
    }
}

/** Navigation at the side on a tablet and at the bottom on a phone, with notices above everything. */
@Composable
fun Shell(state: UiState, tab: Tab, onTab: (Tab) -> Unit, content: @Composable (wide: Boolean) -> Unit) = Surface(Modifier.fillMaxSize(), color = Hue.night) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        @Composable
        fun tabIcon(t: Tab) = Icon(t.icon, null, tint = if (t == Tab.NEARBY && state.nearby != null) Hue.coral else androidx.compose.material3.LocalContentColor.current)

        if (wide) Row(Modifier.fillMaxSize().systemBarsPadding()) {
            NavigationRail(containerColor = Hue.night) {
                Spacer(Modifier.weight(1f))
                Tab.entries.forEach { t ->
                    NavigationRailItem(t == tab, { onTab(t) }, { tabIcon(t) }, Modifier.padding(vertical = 6.dp), label = { Text(t.label) })
                }
                Spacer(Modifier.weight(1f))
            }
            Box(Modifier.weight(1f)) { content(true) }
        } else Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) { content(false) }
            NavigationBar(containerColor = Hue.panel) {
                Tab.entries.forEach { t -> NavigationBarItem(t == tab, { onTab(t) }, { tabIcon(t) }, label = { Text(t.label) }) }
            }
        }
        state.notice?.let {
            Snackbar(
                Modifier.align(Alignment.TopCenter).systemBarsPadding().padding(16.dp).widthIn(max = 560.dp),
                containerColor = Hue.raised, contentColor = Hue.text,
            ) { Text(it) }
        }
    }
}

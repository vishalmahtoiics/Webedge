package com.webedge.vasu.ui

import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.webedge.vasu.UiState
import com.webedge.vasu.VasuApp
import com.webedge.vasu.voice.DeviceVoice
import com.webedge.vasu.voice.Lesson
import com.webedge.vasu.voice.Teacher
import com.webedge.vasu.voice.WAKE_PHRASES
import com.webedge.vasu.voice.Wakes
import com.webedge.vasu.voice.wakes
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.DisposableEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.catch
import android.content.Intent
import android.speech.tts.TextToSpeech
import kotlinx.coroutines.Job
import androidx.compose.material3.RadioButton
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.webedge.vasu.data.ApiException
import com.webedge.vasu.data.Memory
import com.webedge.vasu.data.Persona
import com.webedge.vasu.device.Access
import com.webedge.vasu.device.accessList
import com.webedge.vasu.device.permissionSettings
import kotlinx.coroutines.launch

private const val SAMPLE_HINDI = "नमस्ते, मैं वासु हूँ। बताओ, आज क्या करना है?"
private const val SAMPLE_ENGLISH = "Hi, I'm Vasu. So, what are we doing today?"

/** `voices` is null until the device has listed them. `canWake` is false when the assistant has another name. */
data class VoiceSettings(val wake: Boolean, val wakes: Wakes, val canWake: Boolean, val knowsOwner: Boolean, val voices: List<DeviceVoice>?, val chosen: Set<String>)

/** An access and whether it is allowed right now. */
data class AccessRow(val access: Access, val granted: Boolean)

@Composable
fun SettingsScreen(app: VasuApp, state: UiState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var checked by remember { mutableIntStateOf(0) }
    var remote by remember { mutableStateOf(app.acceptRemote) }
    var wake by remember { mutableStateOf(app.wakeByName) }
    var easily by remember { mutableStateOf(app.wakes) }
    var voices by remember { mutableStateOf<List<DeviceVoice>?>(null) }
    var chosen by remember { mutableStateOf(setOfNotNull(app.chosenVoice(true), app.chosenVoice(false))) }
    var sample by remember { mutableStateOf<Job?>(null) }
    var memories by remember { mutableStateOf<List<Memory>>(emptyList()) }
    var refused by remember { mutableStateOf(emptySet<String>()) }
    var asked by remember { mutableStateOf<Access?>(null) }
    var teaching by remember { mutableStateOf(false) }
    var unpairing by remember { mutableStateOf(false) }

    // The switches are in Android's own settings, so look again on the way back from there.
    LifecycleResumeEffect(Unit) {
        checked++
        app.session.sendHello()
        // Also off from the notification.
        wake = app.wakeByName
        // More voices may have been installed meanwhile.
        val looking = scope.launch { voices = app.voices.choices() }
        onPauseOrDispose { looking.cancel(); sample?.cancel() }
    }
    val rows = remember(checked) { accessList(context).map { AccessRow(it, it.granted(context)) } }

    fun act(block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
            } catch (e: ApiException) {
                app.session.notify(e.message.orEmpty())
            }
        }
    }
    suspend fun loadMemories() {
        app.vault.load()?.let { memories = app.api.memories(it) }
    }
    LaunchedEffect(Unit) { act { loadMemories() } }

    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        checked++
        app.session.sendHello()
        app.session.refresh()
        // Refused twice, Android stops showing the question; its settings are then the only way.
        asked?.let { if (result.values.any { ok -> !ok }) refused = refused + it.key }
    }

    SettingsContent(
        state, rows, memories, remote, app.vault.load()?.server.orEmpty(),
        VoiceSettings(wake, easily, wakes(state.config.names), state.knowsOwner, voices, chosen),
        onWake = { wake = it; app.wakeByName = it },
        onWakes = { easily = it; app.wakes = it },
        onTeach = { if (app.mayListen()) teaching = true else app.session.notify("Allow the microphone first, under Access.") },
        onForgetVoice = { app.voicePrint = null },
        onVoice = { hindi, voice ->
            app.chooseVoice(hindi, voice?.name)
            chosen = setOfNotNull(app.chosenVoice(true), app.chosenVoice(false))
        },
        onSample = { voice ->
            sample?.cancel()
            app.session.interrupt()
            sample = scope.launch { app.voices.say(if (voice.hindi) SAMPLE_HINDI else SAMPLE_ENGLISH, voice) {} }
        },
        onMoreVoices = {
            runCatching { context.startActivity(Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA)) }
                .onFailure { app.session.notify("Open Android's settings and search for “text-to-speech” to add voices.") }
        },
        onPersona = { act { app.api.setPersona(app.vault.load() ?: return@act, it.id) } },
        onName = { act { app.api.setPreferredName(app.vault.load() ?: return@act, it); app.session.notify("Saved.") } },
        onAllow = { access ->
            asked = access
            val settings = access.settings
            when {
                settings != null -> runCatching { context.startActivity(settings(context)) }
                    .onFailure { context.startActivity(permissionSettings(context)) }
                access.key in refused -> context.startActivity(permissionSettings(context))
                else -> ask.launch(access.permissions.toTypedArray())
            }
        },
        onAppInfo = { context.startActivity(permissionSettings(context)) },
        onRemote = { remote = it; app.acceptRemote = it },
        onForget = { act { app.api.forget(app.vault.load() ?: return@act, it.id); loadMemories() } },
        onUnpair = { unpairing = true },
    )
    if (teaching) TeachVoice(app) { teaching = false }
    if (unpairing) DeleteDialog(
        "Disconnect this device?", "It is removed from your WebEdge Panel and has to be paired again. Your history stays in WebEdge.",
        { unpairing = false }, action = "Disconnect",
    ) { scope.launch { app.unpair() } }
}

@Composable
private fun TeachVoice(app: VasuApp, onClose: () -> Unit) {
    val context = LocalContext.current
    var lesson by remember { mutableStateOf(Lesson(0)) }
    var failed by remember { mutableStateOf(false) }
    DisposableEffect(Unit) {
        app.teaching = true
        onDispose { app.teaching = false }
    }
    LifecycleResumeEffect(Unit) {
        // Android silences the microphone behind another app, so it starts over from there.
        onPauseOrDispose { if (lesson.print == null) onClose() }
    }
    LaunchedEffect(Unit) {
        // The wait for the name lets go of the microphone first.
        delay(400)
        Teacher.lessons(context.applicationContext).catch { failed = true }.collect {
            lesson = it
            it.print?.let { print -> app.voicePrint = print }
        }
    }
    LessonDialog(lesson, failed, onClose)
}

@Composable
fun LessonDialog(lesson: Lesson, failed: Boolean, onClose: () -> Unit) = AlertDialog(
    onDismissRequest = {},
    title = { Text(if (lesson.print != null) "It knows your voice" else "Say “${lesson.phrase}”") },
    text = {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            if (failed) Text("The microphone is not available. Close other apps that use it and try again.", color = Hue.coral)
            else if (lesson.print != null) Text("From now on, “${WAKE_PHRASES[0]}” and “${WAKE_PHRASES[1]}” wake it only in your voice.")
            else {
                Text(if (lesson.fromFurtherAway) "This time from a few steps away, in your normal voice." else "In your normal voice, then wait for the count to go up. Only you should speak.")
                LinearProgressIndicator({ lesson.heard / Lesson.TIMES.toFloat() }, Modifier.fillMaxWidth(), color = Hue.teal, trackColor = Hue.line)
                Muted("${lesson.heard} of ${Lesson.TIMES} heard")
                when (lesson.problem) {
                    Lesson.Problem.NOTHING_HEARD -> Text("I did not catch it. Say it a little louder and clearer.", color = Hue.warm)
                    Lesson.Problem.SOUNDED_DIFFERENT -> Text("One of them sounded like someone else, so say it once more.", color = Hue.warm)
                    null -> Unit
                }
            }
        }
    },
    confirmButton = { TextButton(onClose) { Text(if (lesson.print != null) "Done" else "Cancel") } },
    containerColor = Hue.raised,
)

@Composable
fun SettingsContent(
    state: UiState, access: List<AccessRow>, memories: List<Memory>, remote: Boolean, server: String,
    voice: VoiceSettings, onWake: (Boolean) -> Unit, onWakes: (Wakes) -> Unit, onTeach: () -> Unit, onForgetVoice: () -> Unit, onVoice: (hindi: Boolean, DeviceVoice?) -> Unit, onSample: (DeviceVoice) -> Unit, onMoreVoices: () -> Unit,
    onPersona: (Persona) -> Unit, onName: (String) -> Unit, onAllow: (Access) -> Unit, onAppInfo: () -> Unit,
    onRemote: (Boolean) -> Unit, onForget: (Memory) -> Unit, onUnpair: () -> Unit,
) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().padding(24.dp).wrapContentWidth(Alignment.Start).widthIn(max = 760.dp),
    verticalArrangement = Arrangement.spacedBy(18.dp),
) {
    Text("Settings", style = MaterialTheme.typography.headlineMedium)

    Section("Personality") {
        state.config.personas.forEach { p ->
            val chosen = p.id == state.config.persona?.id
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                    .background(if (chosen) Hue.teal.copy(alpha = 0.10f) else Hue.raised)
                    .border(1.dp, if (chosen) Hue.teal else Hue.line, RoundedCornerShape(14.dp))
                    .selectable(chosen, role = Role.RadioButton) { onPersona(p) }.padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(p.name, style = MaterialTheme.typography.titleMedium)
                    Muted(p.description)
                }
                if (chosen) Icon(Icons.check, "Chosen", tint = Hue.teal)
            }
        }
        var name by rememberSaveable(state.config.preferredName) { mutableStateOf(state.config.preferredName.orEmpty()) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(name, { name = it.take(60) }, Modifier.weight(1f), label = { Text("What it calls you") }, singleLine = true)
            TextButton({ onName(name) }, enabled = name.trim() != state.config.preferredName.orEmpty()) { Text("Save") }
        }
    }

    if (voice.canWake) Section("Wake it by voice") {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text("Start talking when I say “${WAKE_PHRASES[0]}” or “${WAKE_PHRASES[1]}”", style = MaterialTheme.typography.titleMedium)
                Muted("Also behind other apps and with the screen off. The microphone stays on for this, which uses some battery. The words are recognized on this device, and until you say them nothing is saved or sent. After a restart, open the app once.")
            }
            Switch(voice.wake, onWake)
        }
        if (voice.wake) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text("Only my voice", style = MaterialTheme.typography.titleMedium)
                    Muted(
                        if (voice.knowsOwner) "On. Other people saying it do not wake it. Someone who sounds very much like you, or a recording of you, still could, so it is not a lock."
                        else "Off: anyone can wake it. Teach it your voice by saying the two phrases ${Lesson.TIMES} times in all. Your voice stays on this device.",
                    )
                }
                if (voice.knowsOwner) TextButton(onForgetVoice) { Text("Forget") }
                OutlinedButton(onTeach) { Text(if (voice.knowsOwner) "Teach again" else "Teach my voice") }
            }
            Muted("How easily it wakes. Choose Easily if it misses you, Strictly if it wakes when nobody called.")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Wakes.entries.forEach { w -> FilterChip(w == voice.wakes, { onWakes(w) }, { Text(w.label) }) }
            }
        }
    }

    Section("Voice", "Play each one and keep the one you like. A voice chosen here is only for this device.") {
        when {
            voice.voices == null -> Muted("Looking for voices on this device.")
            voice.voices.isEmpty() -> Muted("No voices found. Install “Speech Recognition & Synthesis from Google”.")
            else -> listOf(true to "Hindi", false to "English").forEach { (hindi, language) ->
                val offered = voice.voices.filter { it.hindi == hindi }
                if (offered.isEmpty()) return@forEach
                Text(language, style = MaterialTheme.typography.labelLarge, color = Hue.muted)
                VoiceRow("Automatic", offered.none { it.name in voice.chosen }, null) { onVoice(hindi, null) }
                offered.forEach { v -> VoiceRow(v.label, v.name in voice.chosen, { onSample(v) }) { onVoice(hindi, v) } }
            }
        }
        if (voice.voices != null) TextButton(onMoreVoices) { Text("Get more voices") }
    }

    Section("Access", "Each one is optional. Without it, only what it is for stops working.") {
        access.forEach { row ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(row.access.label, style = MaterialTheme.typography.titleMedium)
                    Muted(row.access.why)
                }
                if (row.granted) Text("Allowed", color = Hue.teal, style = MaterialTheme.typography.labelLarge)
                else OutlinedButton({ onAllow(row.access) }) { Text("Allow") }
            }
        }
        if (Build.VERSION.SDK_INT >= 33 && access.any { !it.granted && it.access.settings != null }) {
            Muted("If Android says a setting is restricted: open App info, tap the three dots at the top, choose “Allow restricted settings”, then come back and allow it here.")
            TextButton(onAppInfo) { Text("Open App info") }
        }
    }

    Section("Devices") {
        state.devices.forEach { d ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Dot(if (d.online) Hue.teal else Hue.muted)
                Column(Modifier.weight(1f)) {
                    Text(d.name + if (d.id == state.thisDeviceId) " (this device)" else "", style = MaterialTheme.typography.titleMedium)
                    Muted(if (d.online) "Connected" else friendlyTime(d.lastSeenAt).let { if (it.isEmpty()) "Never connected" else "Last seen $it" })
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text("Let my other devices control this one", style = MaterialTheme.typography.titleMedium)
                Muted("For example, “play music on the tablet” from your phone. It also keeps this device connected in the background, which uses some battery.")
            }
            Switch(remote, onRemote)
        }
    }

    Section("What it remembers about you", "Saved in WebEdge when you tell it something lasting.") {
        if (memories.isEmpty()) Muted("Nothing yet.")
        memories.forEach { m ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(m.content, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                IconButton({ onForget(m) }) { Icon(Icons.delete, "Forget this", tint = Hue.muted) }
            }
        }
    }

    Section("What it can do", "Switched on and off in your WebEdge Panel, under AI Assistant.") {
        state.config.capabilities.groupBy { it.group }.forEach { (group, items) ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(group, style = MaterialTheme.typography.labelLarge, color = Hue.muted)
                items.forEach { c ->
                    Text(
                        c.label + when { !c.enabled -> " (off)"; c.confirm -> " (asks first)"; else -> "" },
                        color = if (c.enabled) Hue.text else Hue.muted, style = MaterialTheme.typography.bodyLarge,
                    )
                }
            }
        }
    }

    Section("WebEdge Panel", server) {
        OutlinedButton(onUnpair) { Text("Disconnect this device", color = Hue.coral) }
    }
}

@Composable
private fun VoiceRow(label: String, chosen: Boolean, onSample: (() -> Unit)?, onChoose: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).selectable(chosen, role = Role.RadioButton, onClick = onChoose),
    verticalAlignment = Alignment.CenterVertically,
) {
    RadioButton(chosen, null, Modifier.padding(12.dp))
    Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
    if (onSample != null) TextButton(onSample, Modifier.semantics { contentDescription = "Play sample, $label" }) { Text("Play sample") }
}

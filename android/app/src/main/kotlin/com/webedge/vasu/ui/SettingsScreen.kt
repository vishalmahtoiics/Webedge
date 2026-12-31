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
import com.webedge.vasu.data.ApiException
import com.webedge.vasu.data.Memory
import com.webedge.vasu.data.Persona
import com.webedge.vasu.device.Access
import com.webedge.vasu.device.accessList
import com.webedge.vasu.device.permissionSettings
import kotlinx.coroutines.launch

/** An access and whether it is allowed right now. */
data class AccessRow(val access: Access, val granted: Boolean)

@Composable
fun SettingsScreen(app: VasuApp, state: UiState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var checked by remember { mutableIntStateOf(0) }
    var remote by remember { mutableStateOf(app.acceptRemote) }
    var memories by remember { mutableStateOf<List<Memory>>(emptyList()) }
    var refused by remember { mutableStateOf(emptySet<String>()) }
    var asked by remember { mutableStateOf<Access?>(null) }
    var unpairing by remember { mutableStateOf(false) }

    // The switches are in Android's own settings, so look again on the way back from there.
    LifecycleResumeEffect(Unit) {
        checked++
        app.session.sendHello()
        onPauseOrDispose { }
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
        // Refused twice, Android stops showing the question; its settings are then the only way.
        asked?.let { if (result.values.any { ok -> !ok }) refused = refused + it.key }
    }

    SettingsContent(
        state, rows, memories, remote, app.vault.load()?.server.orEmpty(),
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
    if (unpairing) DeleteDialog(
        "Disconnect this device?", "It is removed from your WebEdge Panel and has to be paired again. Your history stays in WebEdge.",
        { unpairing = false }, action = "Disconnect",
    ) { scope.launch { app.unpair() } }
}

@Composable
fun SettingsContent(
    state: UiState, access: List<AccessRow>, memories: List<Memory>, remote: Boolean, server: String,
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

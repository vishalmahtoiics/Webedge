package com.webedge.vasu.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.webedge.vasu.voice.WAKE_PHRASES
import com.webedge.vasu.Phase
import com.webedge.vasu.UiState
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.Message

@Composable
fun TalkScreen(state: UiState, level: () -> Float, actions: Actions, wide: Boolean) {
    if (wide) Row(Modifier.fillMaxSize()) {
        Presence(state, level, actions, Modifier.weight(0.9f).fillMaxHeight())
        Box(Modifier.weight(1.1f).fillMaxHeight().padding(12.dp).clip(RoundedCornerShape(24.dp)).background(Hue.panel)) {
            Chat(state, actions, Modifier.fillMaxSize().imePadding())
        }
    } else Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
        Presence(state, level, actions, Modifier.fillMaxWidth().weight(if (state.messages.isEmpty()) 1.6f else 1f))
        Chat(state, actions, Modifier.fillMaxWidth().weight(1f))
    }
}

/** The orb, whose turn it is, and the one large button. */
@Composable
private fun Presence(state: UiState, level: () -> Float, actions: Actions, modifier: Modifier) = Column(
    modifier.padding(horizontal = 20.dp, vertical = 12.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Status(state)
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        // Its square can be wider than this half of the screen, and would then take the taps meant for the menu beside it.
        val tap = if (state.phase != Phase.SPEAKING) Modifier else Modifier
            .clickable(remember { MutableInteractionSource() }, indication = null, onClickLabel = "Interrupt") { actions.interrupt() }
        Orb(state.phase, level, Modifier.fillMaxHeight().aspectRatio(1f, matchHeightConstraintsFirst = true))
        Box(Modifier.matchParentSize().then(tap))
    }
    val confirm = state.confirm
    if (confirm != null) {
        ConfirmCard(confirm, state.voiceOn, { actions.answer(confirm.callId, it) }, Modifier.padding(bottom = 16.dp))
    } else Column(Modifier.heightIn(min = 76.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(headline(state), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        Text(
            caption(state), color = if (state.hearing.isNotEmpty()) Hue.text else Hue.muted,
            style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.StartEllipsis,
        )
    }
    Spacer(Modifier.size(12.dp))
    MicButton(state.voiceOn, state.phase == Phase.LISTENING, actions::toggleVoice)
    Spacer(Modifier.size(8.dp))
}

private fun headline(state: UiState): String {
    val name = state.preferred()
    return when {
        state.phase == Phase.SPEAKING -> "Speaking"
        state.phase == Phase.THINKING -> "Thinking"
        state.voiceOn && state.nameNeeded -> "Say “${state.config.assistantName}” first"
        state.phase == Phase.LISTENING -> "Listening"
        state.connection != Connection.ONLINE -> if (state.connection == Connection.CONNECTING) "Connecting" else "Offline"
        !state.config.enabled -> "Switched off in the panel"
        !state.config.ready -> "Almost ready"
        else -> if (name.isEmpty()) "Hello" else "Hello, $name"
    }
}

private fun caption(state: UiState): String = when {
    state.hearing.isNotEmpty() -> state.hearing
    state.phase == Phase.SPEAKING -> if (state.voiceOn) "Talk over me to interrupt" else "Tap the orb to stop"
    state.phase == Phase.THINKING -> ""
    state.voiceOn && state.nameNeeded -> "Something else is playing"
    state.phase == Phase.LISTENING -> "Just talk, there is nothing to press"
    state.connection == Connection.ONLINE && state.config.enabled && !state.config.ready -> "Add an AI key in your WebEdge Panel, under AI Assistant"
    state.waiting -> "Say “${WAKE_PHRASES[0]}” or “${WAKE_PHRASES[1]}”, or tap the microphone. Until then nothing is saved or sent." +
        if (state.knowsOwner) "" else " Anyone can wake it until you teach it your voice in Settings."
    state.connection == Connection.ONLINE && state.config.enabled -> "Tap the microphone and we'll talk"
    else -> ""
}

private fun UiState.preferred() = config.preferredName ?: config.ownerName.substringBefore(' ')

@Composable
private fun Status(state: UiState) = Row(
    Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically,
) {
    // Only a problem is worth a place here.
    if (state.connection != Connection.ONLINE) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        val (color, text) = when (state.connection) {
            Connection.CONNECTING -> Hue.warm to "Connecting to WebEdge"
            else -> Hue.coral to "WebEdge not connected"
        }
        Dot(color)
        Muted(text)
    }
}

@Composable
fun MicButton(on: Boolean, active: Boolean, onClick: () -> Unit) {
    val shape = CircleShape
    Box(
        Modifier.size(84.dp).clip(shape)
            .background(if (on) Hue.raised else Hue.teal)
            .border(if (active) 2.dp else 1.dp, if (on) Hue.teal else Color.Transparent, shape)
            .clickable(onClick = onClick)
            .semantics { contentDescription = if (on) "Stop listening" else "Start talking" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(if (on) Icons.stop else Icons.mic, null, Modifier.size(36.dp), tint = if (on) Hue.teal else Hue.night)
    }
}

@Composable
private fun Chat(state: UiState, actions: Actions, modifier: Modifier) = Column(modifier) {
    val list = rememberLazyListState()
    val last = state.messages.lastOrNull()
    LaunchedEffect(state.messages.size, last?.content?.length) {
        if (state.messages.isNotEmpty()) list.scrollToItem(state.messages.lastIndex, Int.MAX_VALUE / 2)
    }
    if (state.messages.isNotEmpty()) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.End) {
        TextButton(actions::newConversation) { Text("New conversation") }
    }
    if (state.messages.isEmpty()) {
        Column(Modifier.weight(1f).fillMaxWidth().padding(28.dp), verticalArrangement = Arrangement.Center) {
            Ideas(actions::send, state.config.ready && state.connection == Connection.ONLINE)
        }
    } else LazyColumn(
        Modifier.weight(1f).fillMaxWidth().padding(horizontal = 20.dp), list, verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.Bottom),
    ) {
        items(state.messages, key = { it.id }) { Bubble(it) }
    }
    Composer(state, actions::send)
}

@Composable
private fun Ideas(send: (String) -> Unit, enabled: Boolean) = Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Muted("Try saying")
    listOf("Play Arijit Singh on YouTube", "What are my latest notifications?", "Set a timer for ten minutes").forEach {
        TextButton({ send(it) }, enabled = enabled) { Text("“$it”", style = MaterialTheme.typography.titleMedium) }
    }
}

@Composable
fun Bubble(message: Message) {
    val mine = message.isUser
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        SelectionContainer {
            Text(
                message.content,
                if (mine) Modifier.widthIn(max = 480.dp).clip(RoundedCornerShape(18.dp, 18.dp, 4.dp, 18.dp)).background(Hue.raised).padding(16.dp, 11.dp)
                else Modifier.widthIn(max = 620.dp),
                style = MaterialTheme.typography.bodyLarge,
            )
        }
        if (message.interrupted) Muted("Interrupted", Modifier.padding(top = 4.dp))
        message.actions.orEmpty().forEach { action ->
            Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Dot(when (action.outcome) { "done" -> Hue.teal; "failed" -> Hue.coral; else -> Hue.muted }, Modifier.size(6.dp))
                Muted(action.summary + when (action.outcome) { "done" -> ""; "failed" -> " (did not work)"; else -> " (declined)" })
            }
        }
    }
}

@Composable
private fun Composer(state: UiState, send: (String) -> Unit) {
    var draft by rememberSaveable { mutableStateOf("") }
    val ready = draft.isNotBlank() && state.connection == Connection.ONLINE
    fun submit() {
        if (!ready) return
        send(draft)
        draft = ""
    }
    Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            draft, { draft = it },
            // A real keyboard has no Send action, so Enter would only add a line.
            Modifier.weight(1f).onPreviewKeyEvent {
                val enter = it.key == Key.Enter && !it.isShiftPressed
                if (enter && it.type == KeyEventType.KeyDown) submit()
                enter
            },
            placeholder = { Text("Message ${state.config.assistantName}", color = Hue.muted) },
            shape = RoundedCornerShape(26.dp), maxLines = 5,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { submit() }),
        )
        IconButton(::submit, enabled = ready) { Icon(Icons.send, "Send", tint = if (ready) Hue.teal else Hue.muted) }
    }
}

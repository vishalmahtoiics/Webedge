package com.webedge.vasu.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.webedge.vasu.NearbyLine
import com.webedge.vasu.NearbyState
import com.webedge.vasu.UiState
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.speakerLabel

@Composable
fun NearbyScreen(state: UiState, level: () -> Float, actions: Actions, wide: Boolean) {
    val nearby = state.nearby
    if (nearby == null) BeforeNearby(state, actions) else DuringNearby(state, nearby, level, actions, wide)
}

@Composable
private fun BeforeNearby(state: UiState, actions: Actions) {
    // Asked every time: the people in the room are not the same every time.
    var agreed by remember { mutableStateOf(false) }
    val name = state.config.assistantName
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().padding(28.dp).wrapContentWidth(Alignment.Start).widthIn(max = 620.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Text("Nearby conversation", style = MaterialTheme.typography.headlineMedium)
        Text(
            "$name listens to the people around you, writes down what is said, and joins in when someone says “$name”. Afterwards you can get a summary.",
            style = MaterialTheme.typography.bodyLarge,
        )
        Section("What happens to it") {
            Muted("It starts only when you press Start, says aloud that it is listening, and shows it on this screen and in a notification until you stop.")
            Muted(
                if (state.config.speechToText == "cloud") "Sound is sent through your WebEdge Panel to the speech service you chose there, to be turned into text. The sound is not stored."
                else "Sound is turned into text by this device's own speech service, which may be Google's. The sound is not stored.",
            )
            Muted("The text is kept in your history in WebEdge until you delete it.")
            if (!state.config.nearby.speakers) Muted("Telling speakers apart needs cloud listening, which is set in the panel.")
        }
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).toggleable(agreed, role = Role.Checkbox) { agreed = it }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Checkbox(agreed, null)
            Text("Everyone here knows about this and has agreed", style = MaterialTheme.typography.titleMedium)
        }
        Button(actions::startNearby, enabled = agreed && state.config.nearby.enabled && state.connection == Connection.ONLINE) { Text("Start listening") }
        if (!state.config.nearby.enabled) Muted("Nearby conversations are switched off in your WebEdge Panel.")
    }
}

@Composable
private fun DuringNearby(state: UiState, nearby: NearbyState, level: () -> Float, actions: Actions, wide: Boolean) {
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Recording(nearby.paused)
        val body: @Composable (Modifier) -> Unit = { m -> Transcript(nearby.lines, state.hearing, state.config.assistantName, m) }
        if (wide) Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(20.dp)) {
            Box(Modifier.weight(0.8f), contentAlignment = Alignment.Center) { Orb(state.phase, level, Modifier.size(340.dp), recording = !nearby.paused) }
            body(Modifier.weight(1.2f))
        } else body(Modifier.weight(1f))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally)) {
            OutlinedButton({ actions.pauseNearby(!nearby.paused) }) { Text(if (nearby.paused) "Resume" else "Pause") }
            Button(actions::stopNearby, colors = ButtonDefaults.buttonColors(containerColor = Hue.coral, contentColor = Hue.night)) { Text("Stop") }
        }
    }
}

/** Large enough to be read across a table. */
@Composable
private fun Recording(paused: Boolean) {
    val pulse by rememberInfiniteTransition(label = "recording").animateFloat(1f, 0.25f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "dot")
    val color = if (paused) Hue.muted else Hue.coral
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(color.copy(alpha = 0.13f)).border(1.dp, color.copy(alpha = 0.6f), RoundedCornerShape(18.dp)).padding(18.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Dot(color, Modifier.size(14.dp).alpha(if (paused) 1f else pulse))
        Text(if (paused) "Paused. Nothing is being heard." else "Listening to this conversation", style = MaterialTheme.typography.titleLarge, color = if (paused) Hue.text else Hue.coral)
    }
}

private val speakerColors = listOf(Hue.teal, Hue.blue, Hue.warm, Color(0xFFC79BFF), Color(0xFF9BE37A))

@Composable
fun Transcript(lines: List<NearbyLine>, hearing: String, assistantName: String, modifier: Modifier = Modifier, follow: Boolean = true) {
    val list = rememberLazyListState()
    LaunchedEffect(lines.size, hearing) { if (follow && lines.isNotEmpty()) list.scrollToItem(lines.lastIndex + 1) }
    LazyColumn(modifier.fillMaxWidth(), list, verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (lines.isEmpty() && hearing.isEmpty()) item { Muted("What is said will appear here.") }
        items(lines, key = { it.id }) { line -> TranscriptLine(line, assistantName) }
        item { if (hearing.isNotEmpty()) Text(hearing, color = Hue.muted, style = MaterialTheme.typography.bodyLarge) }
    }
}

@Composable
fun TranscriptLine(line: NearbyLine, assistantName: String) = Column {
    val number = line.speaker?.removePrefix("speaker_")?.toIntOrNull()
    Text(
        if (line.fromAssistant) assistantName else speakerLabel(line.speaker),
        color = if (line.fromAssistant) Hue.text else number?.let { speakerColors[it % speakerColors.size] } ?: Hue.muted,
        style = MaterialTheme.typography.labelLarge,
    )
    Text(line.text, style = MaterialTheme.typography.bodyLarge)
}

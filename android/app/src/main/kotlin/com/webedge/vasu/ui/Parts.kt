package com.webedge.vasu.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.webedge.vasu.Confirm
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
fun Dot(color: Color, modifier: Modifier = Modifier) = Box(modifier.size(8.dp).clip(CircleShape).background(color))

@Composable
fun Muted(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, color = Hue.muted, style = MaterialTheme.typography.bodySmall)

@Composable
fun Section(title: String, note: String? = null, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Hue.panel).border(1.dp, Hue.line, RoundedCornerShape(20.dp)).padding(20.dp),
    verticalArrangement = Arrangement.spacedBy(14.dp),
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        if (note != null) Muted(note)
    }
    content()
}

/** The exact thing about to happen, and two equally easy answers. */
@Composable
fun ConfirmCard(confirm: Confirm, byVoice: Boolean, onAnswer: (Boolean) -> Unit, modifier: Modifier = Modifier) = Column(
    modifier.widthIn(max = 520.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Hue.raised)
        .border(1.dp, Hue.teal.copy(alpha = 0.5f), RoundedCornerShape(20.dp)).padding(20.dp),
    verticalArrangement = Arrangement.spacedBy(14.dp),
) {
    Text(confirm.summary, style = MaterialTheme.typography.titleMedium)
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Button({ onAnswer(true) }) { Text("Approve") }
        OutlinedButton({ onAnswer(false) }) { Text("Don't") }
        if (byVoice) Muted("or say yes or no")
    }
}

@Composable
fun DeleteDialog(title: String, text: String, onDismiss: () -> Unit, action: String = "Delete", onDelete: () -> Unit) = AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title) },
    text = { Text(text) },
    confirmButton = { TextButton({ onDismiss(); onDelete() }) { Text(action, color = Hue.coral) } },
    dismissButton = { TextButton(onDismiss) { Text("Keep") } },
    containerColor = Hue.raised,
)

fun friendlyTime(iso: String?): String {
    val at = runCatching { Instant.parse(iso) }.getOrNull()?.atZone(ZoneId.systemDefault()) ?: return ""
    val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).format(at)
    return when (at.toLocalDate()) {
        LocalDate.now() -> "Today, $time"
        LocalDate.now().minusDays(1) -> "Yesterday, $time"
        else -> DateTimeFormatter.ofPattern("d MMM yyyy").format(at) + ", $time"
    }
}

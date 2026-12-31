package com.webedge.vasu.ui

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.webedge.vasu.Phase
import com.webedge.vasu.data.ApiException
import com.webedge.vasu.data.PairingLink
import com.webedge.vasu.data.panelOrigin
import kotlinx.coroutines.launch

@Composable
fun PairScreen(prefill: PairingLink?, notice: String?, pair: suspend (server: String, code: String, name: String) -> Unit) {
    var server by rememberSaveable { mutableStateOf(HOME) }
    var code by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf(Build.MODEL.orEmpty()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(prefill) {
        if (prefill != null) {
            server = prefill.server
            code = prefill.code
        }
    }

    fun connect() {
        val origin = panelOrigin(server)
        problem = when {
            origin == null -> "Enter your panel's address. It has to start with https://"
            code.count(Char::isLetterOrDigit) != 8 -> "Enter the 8-character code from the panel."
            else -> null
        }
        if (problem != null || busy) return
        busy = true
        scope.launch {
            try {
                pair(origin!!, code, name)
            } catch (e: ApiException) {
                problem = e.message
            } finally {
                busy = false
            }
        }
    }

    Column(
        Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Orb(Phase.IDLE, { 0f }, Modifier.size(200.dp))
        Text("Connect to your WebEdge Panel", style = MaterialTheme.typography.headlineMedium)
        Column(Modifier.widthIn(max = 440.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Muted("In the panel, open AI Assistant and choose “Pair a device”. Then enter the address and code it shows.")
            notice?.let { Text(it, color = Hue.warm, style = MaterialTheme.typography.bodyMedium) }
            OutlinedTextField(
                server, { server = it }, Modifier.fillMaxWidth(), label = { Text("Panel address") },
                placeholder = { Text("https://panel.example.com") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
            )
            OutlinedTextField(
                code, { code = it.uppercase() }, Modifier.fillMaxWidth(), label = { Text("Code") }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, imeAction = ImeAction.Next, autoCorrectEnabled = false),
            )
            OutlinedTextField(
                name, { name = it }, Modifier.fillMaxWidth(), label = { Text("Name for this device") }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { connect() }),
            )
            problem?.let { Text(it, color = Hue.coral, style = MaterialTheme.typography.bodyMedium) }
            Button(::connect, Modifier.fillMaxWidth(), enabled = !busy) { Text(if (busy) "Connecting…" else "Connect") }
        }
    }
}

/** The owner's own panel, so that only the code has to be typed. */
private const val HOME = "webedgesolution.in"

package com.webedge.vasu.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.webedge.vasu.NearbyLine
import com.webedge.vasu.VasuApp
import com.webedge.vasu.data.ApiException
import com.webedge.vasu.data.Conversation
import com.webedge.vasu.data.ConversationDetail
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun HistoryScreen(app: VasuApp, onChat: (String) -> Unit, onNearby: (String) -> Unit) {
    val changes by app.session.historyChanges.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var search by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<Conversation>?>(null) }
    var total by remember { mutableStateOf(0) }
    var deleting by remember { mutableStateOf<Conversation?>(null) }
    var deletingAll by remember { mutableStateOf(false) }

    suspend fun load(more: Boolean) {
        val link = app.vault.load() ?: return
        try {
            val page = app.api.conversations(link, kind, search, if (more) items.orEmpty().size else 0)
            items = if (more) (items.orEmpty() + page.items).distinctBy { it.id } else page.items
            total = page.total
        } catch (e: ApiException) {
            app.session.notify(e.message.orEmpty())
        }
    }
    fun act(block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
                load(false)
            } catch (e: ApiException) {
                app.session.notify(e.message.orEmpty())
            }
        }
    }
    LaunchedEffect(kind, search, changes) {
        delay(250)
        load(false)
    }

    HistoryList(
        items, total, search, kind, app.session.state.collectAsStateWithLifecycle().value.config.assistantName,
        onSearch = { search = it }, onKind = { kind = it },
        onOpen = { if (it.isNearby) onNearby(it.id) else onChat(it.id) },
        onDelete = { deleting = it }, onDeleteAll = { deletingAll = true }, onMore = { scope.launch { load(true) } },
    )
    deleting?.let { c ->
        DeleteDialog("Delete this conversation?", "“${c.title}” is removed from WebEdge and from all your devices. It cannot be brought back.", { deleting = null }) {
            act { app.api.deleteConversation(app.vault.load() ?: return@act, c.id) }
        }
    }
    if (deletingAll) DeleteDialog("Delete all history?", "Every conversation, nearby ones included, is removed from WebEdge and from all your devices. It cannot be brought back.", { deletingAll = false }) {
        act { app.api.deleteAllConversations(app.vault.load() ?: return@act) }
    }
}

@Composable
fun HistoryList(
    items: List<Conversation>?, total: Int, search: String, kind: String?, assistantName: String,
    onSearch: (String) -> Unit, onKind: (String?) -> Unit, onOpen: (Conversation) -> Unit,
    onDelete: (Conversation) -> Unit, onDeleteAll: () -> Unit, onMore: () -> Unit,
) = Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 24.dp).wrapContentWidth(Alignment.Start).widthIn(max = 860.dp)) {
    Row(Modifier.fillMaxWidth().padding(top = 20.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Text("History", style = MaterialTheme.typography.headlineMedium)
        if (!items.isNullOrEmpty()) TextButton(onDeleteAll) { Text("Delete all", color = Hue.coral) }
    }
    OutlinedTextField(search, onSearch, Modifier.fillMaxWidth().padding(vertical = 12.dp), placeholder = { Text("Search what was said", color = Hue.muted) }, singleLine = true, shape = RoundedCornerShape(26.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(null to "All", "CHAT" to "Chats", "NEARBY" to "Nearby").forEach { (value, label) ->
            FilterChip(kind == value, { onKind(value) }, { Text(label) })
        }
    }
    LazyColumn(Modifier.fillMaxSize().padding(top = 8.dp)) {
        if (items != null && items.isEmpty()) item {
            Muted(if (search.isBlank()) "Conversations with $assistantName will be here." else "Nothing matches “$search”.", Modifier.padding(vertical = 24.dp))
        }
        items(items.orEmpty(), key = { it.id }) { c ->
            Row(Modifier.fillMaxWidth().clickable { onOpen(c) }.padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Icon(if (c.isNearby) Icons.people else Icons.mic, if (c.isNearby) "Nearby conversation" else "Chat", tint = Hue.muted)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(c.title.ifBlank { "Untitled" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                    c.summary?.let { Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis, color = Hue.muted, style = MaterialTheme.typography.bodyMedium) }
                    Muted(listOfNotNull(friendlyTime(c.lastMessageAt), c.deviceName).joinToString("  ·  "))
                }
                IconButton({ onDelete(c) }) { Icon(Icons.delete, "Delete ${c.title}", tint = Hue.muted) }
            }
            HorizontalDivider(color = Hue.line)
        }
        if (items != null && items.size < total) item { TextButton(onMore) { Text("Show more") } }
    }
}

@Composable
fun TranscriptScreen(app: VasuApp, id: String, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var detail by remember(id) { mutableStateOf<ConversationDetail?>(null) }
    var working by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }

    fun act(block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
            } catch (e: ApiException) {
                app.session.notify(e.message.orEmpty())
                if (e.code == "RESOURCE_NOT_FOUND") onBack()
            } finally {
                working = false
            }
        }
    }
    LaunchedEffect(id) { act { app.vault.load()?.let { detail = app.api.conversation(it, id) } } }

    TranscriptDetail(
        detail, working, app.session.state.collectAsStateWithLifecycle().value.config.assistantName, onBack,
        onSummarize = {
            working = true
            act {
                val result = app.api.summarize(app.vault.load() ?: return@act, id)
                detail = detail?.let { it.copy(conversation = it.conversation.copy(summary = result.summary, keyPoints = result.keyPoints)) }
            }
        },
        onDelete = { deleting = true },
        onOlder = {
            act {
                val now = detail ?: return@act
                val older = app.api.conversation(app.vault.load() ?: return@act, id, now.messages.firstOrNull()?.createdAt)
                detail = now.copy(hasMore = older.hasMore, messages = (older.messages + now.messages).distinctBy { it.id })
            }
        },
    )
    if (deleting) DeleteDialog("Delete this conversation?", "The transcript and its summary are removed from WebEdge and from all your devices.", { deleting = false }) {
        act { app.api.deleteConversation(app.vault.load() ?: return@act, id); onBack() }
    }
}

@Composable
fun TranscriptDetail(
    detail: ConversationDetail?, working: Boolean, assistantName: String,
    onBack: () -> Unit, onSummarize: () -> Unit, onDelete: () -> Unit, onOlder: () -> Unit,
) = Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 20.dp).wrapContentWidth(Alignment.Start).widthIn(max = 860.dp)) {
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onBack) { Icon(Icons.back, "Back") }
        Text(detail?.conversation?.title.orEmpty(), Modifier.weight(1f).padding(horizontal = 8.dp), style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (detail != null) IconButton(onDelete) { Icon(Icons.delete, "Delete", tint = Hue.coral) }
    }
    if (detail == null) return@Column
    val c = detail.conversation
    LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            Section("Summary", c.consentAt?.let { "You confirmed that everyone agreed: ${friendlyTime(it)}" }) {
                c.summary?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
                c.keyPoints.forEach { point ->
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Dot(Hue.teal, Modifier.padding(top = 9.dp))
                        Text(point, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                    }
                }
                Button(onSummarize, enabled = !working && detail.messages.isNotEmpty()) {
                    Text(if (working) "Summarizing…" else if (c.summary == null) "Summarize" else "Summarize again")
                }
            }
        }
        if (detail.hasMore) item { TextButton(onOlder) { Text("Show earlier") } }
        items(detail.messages, key = { it.id }) { TranscriptLine(NearbyLine(it.id, it.speaker, it.content, !it.isUser), assistantName) }
    }
}

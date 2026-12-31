package com.webedge.vasu.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

enum class Connection { OFFLINE, CONNECTING, ONLINE }

/** Where the session sends and listens. An interface so it can be tested without a network. */
interface Live {
    fun connect(link: Link)
    fun disconnect()
    /** False when there is no connection to send it on. */
    fun send(type: String, build: JsonObjectBuilder.() -> Unit = {}): Boolean
    fun sendAudio(pcm: ByteArray)
}

interface LiveEvents {
    fun onConnection(state: Connection)
    fun onEvent(event: ServerEvent)
    fun onAudio(frame: AudioFrame)
    /** The panel removed this device; its token no longer works. */
    fun onRevoked()
}

/**
 * The one connection to the panel, kept open by reconnecting.
 *
 * `scope` must be single-threaded (the main thread): OkHttp calls back on its
 * own threads, and everything is handed over to `scope` in order.
 */
class LiveSocket(http: OkHttpClient, private val scope: CoroutineScope, private val events: LiveEvents) : Live {
    private val client = http.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(20, TimeUnit.SECONDS).build()
    private var link: Link? = null
    private var socket: WebSocket? = null
    private var retry: Job? = null
    private var attempts = 0

    override fun connect(link: Link) {
        if (this.link == link && (socket != null || retry?.isActive == true)) return
        disconnect()
        this.link = link
        open()
    }

    override fun disconnect() {
        link = null
        attempts = 0
        retry?.cancel()
        retry = null
        socket?.close(1000, null)
        socket = null
        events.onConnection(Connection.OFFLINE)
    }

    /** Skips the wait before the next attempt, when the network has just come back. */
    fun retryNow() {
        if (link == null || socket != null) return
        retry?.cancel()
        attempts = 0
        open()
    }

    override fun send(type: String, build: JsonObjectBuilder.() -> Unit): Boolean =
        socket?.send(buildJsonObject { put("type", type); build() }.toString()) ?: false

    override fun sendAudio(pcm: ByteArray) {
        val open = socket ?: return
        // Late speech is worse than missing speech: let a slow network drop some.
        if (open.queueSize() < MAX_QUEUED) open.send(pcm.toByteString())
    }

    private fun open() {
        val target = link ?: return
        events.onConnection(Connection.CONNECTING)
        val request = Request.Builder()
            .url("${target.server}/api/v1/assistant/live")
            .header("Authorization", "Bearer ${target.token}")
            .build()
        socket = client.newWebSocket(request, Listener())
    }

    private inner class Listener : WebSocketListener() {
        /** Anything from a connection already replaced is ignored. */
        private fun ifCurrent(ws: WebSocket, block: () -> Unit) {
            scope.launch { if (socket === ws) block() }
        }

        override fun onOpen(webSocket: WebSocket, response: Response) = ifCurrent(webSocket) {
            attempts = 0
            events.onConnection(Connection.ONLINE)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val event = parseEvent(text) ?: return
            ifCurrent(webSocket) { events.onEvent(event) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            val frame = parseAudioFrame(bytes.toByteArray()) ?: return
            ifCurrent(webSocket) { events.onAudio(frame) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            ifCurrent(webSocket) { ended(revoked = code == REVOKED) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val refused = response?.code == 401
            ifCurrent(webSocket) { ended(refused) }
        }
    }

    private fun ended(revoked: Boolean) {
        socket = null
        if (revoked) {
            link = null
            events.onConnection(Connection.OFFLINE)
            events.onRevoked()
            return
        }
        events.onConnection(Connection.CONNECTING)
        val wait = (1000L shl attempts.coerceAtMost(5)).coerceAtMost(30_000L)
        attempts++
        retry = scope.launch {
            delay(wait)
            open()
        }
    }

    private companion object {
        const val REVOKED = 4401
        const val MAX_QUEUED = 256L * 1024
    }
}

package com.webedge.vasu.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.addJsonObject
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException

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
 * The live conversation over plain requests, because shared hosting accepts no
 * WebSocket. Each message is one request, whose answer is read as it is written;
 * news from elsewhere is collected every few seconds.
 *
 * `scope` must be single-threaded (the main thread). Only reading from the
 * network happens elsewhere, so nothing here needs a lock.
 */
class LiveHttp(
    private val http: OkHttpClient,
    private val scope: CoroutineScope,
    private val events: LiveEvents,
    private val pollEvery: Long = 6_000,
    private val resumeEvery: Long = 3_000,
) : Live {
    /** Everything that ends when the connection does. */
    private val life = SupervisorJob(scope.coroutineContext.job)
    private val calls = mutableSetOf<Call>()
    private val wake = Channel<Unit>(Channel.CONFLATED)

    private var link: Link? = null
    private var state = Connection.OFFLINE
    /** Done once the last message that has to arrive in order has arrived. */
    private var before: CompletableDeferred<Unit>? = null

    private val voices = mutableMapOf<String, TurnVoice>()
    /** Questions on screen: call id to the turn that asked. */
    private val asking = mutableMapOf<String, String>()
    private val turnOfCall = mutableMapOf<String, String>()

    private var ear: Ear? = null
    private var earJob: Job? = null
    private var nearby = false
    private var speakers = 0

    override fun connect(link: Link) {
        if (this.link == link) return
        disconnect()
        this.link = link
        change(Connection.CONNECTING)
        scope.launch(life) { poll(link) }
    }

    override fun disconnect() {
        link = null
        drop()
        change(Connection.OFFLINE)
    }

    /** Skips the wait before the next attempt, when the network has just come back. */
    fun retryNow() {
        wake.trySend(Unit)
    }

    private fun change(to: Connection) {
        state = to
        events.onConnection(to)
    }

    private fun drop() {
        life.cancelChildren()
        giveUp()
    }

    /** Leaves every reply and all listening behind. */
    private fun giveUp() {
        voices.values.forEach { it.stop() }
        calls.toList().forEach(Call::cancel)
        calls.clear()
        voices.clear()
        asking.clear()
        turnOfCall.clear()
        before = null
        closeEar()
        nearby = false
    }

    // ── News ──

    private suspend fun poll(link: Link) {
        var cursor: String? = null
        var failures = 0
        while (true) {
            try {
                val url = "${link.server}/$BASE/poll".toHttpUrl().newBuilder().apply { cursor?.let { addQueryParameter("after", it) } }.build()
                val answer = exchange(Request.Builder().url(url), link) { AppJson.parseToJsonElement(it.body.string()).jsonObject }
                failures = 0
                val news = answer.getValue("events").jsonArray
                cursor = answer.getValue("cursor").jsonPrimitive.content
                if (state != Connection.ONLINE) change(Connection.ONLINE)
                news.forEach { receive(it.toString()) }
            } catch (_: Revoked) {
                return revoked()
            } catch (_: Exception) {
                kotlin.coroutines.coroutineContext.job.let { if (!it.isActive) return }
                // One lost request is not a lost connection.
                if (++failures >= 2 && state == Connection.ONLINE) {
                    // Start afresh next time, as the panel will: a transcript does not carry on over a gap.
                    cursor = null
                    giveUp()
                    change(Connection.CONNECTING)
                }
            }
            val wait = if (failures == 0) pollEvery else (1_000L shl (failures - 1).coerceAtMost(5)).coerceAtMost(30_000)
            withTimeoutOrNull(wait) { wake.receive() }
        }
    }

    private fun revoked() {
        if (link == null) return
        disconnect()
        events.onRevoked()
    }

    // ── Messages ──

    override fun send(type: String, build: JsonObjectBuilder.() -> Unit): Boolean {
        if (state != Connection.ONLINE) return false
        val message = buildJsonObject { put("type", type); build() }
        when (type) {
            "listen.start" -> openEar(null)
            "listen.stop" -> closeEar()
            else -> {
                when (type) {
                    "turn.cancel" -> message.str("turnId")?.let(::silence)
                    "confirm.result" -> message.str("callId")?.let(asking::remove)
                    "nearby.pause", "nearby.stop" -> closeEar()
                    "nearby.resume" -> if (nearby) openEar(::hearNearby)
                }
                if (type == "nearby.stop") nearby = false
                post(message)
            }
        }
        return true
    }

    private fun post(message: JsonObject) {
        val link = link ?: return
        val type = message.str("type").orEmpty()
        var turn = message.str("turnId") ?: message.str("callId")?.let(turnOfCall::get)
        val previous = before
        val arrived = CompletableDeferred<Unit>()
        if (type in ORDERED) before = arrived
        if (type == "user.message") message.str("turnId")?.let { voices[it] = TurnVoice(it) }

        scope.launch(life) {
            previous?.await()
            // Whether the reply reached a point where it is finished or waits for something.
            var settled = turn == null || type == "turn.cancel"
            try {
                val request = Request.Builder().url("${link.server}/$BASE/live").post(message.toString().toRequestBody(JSON))
                exchange(request, link) { response ->
                    lines(response).collect { line ->
                        arrived.complete(Unit)
                        val end = receive(line) {
                            turn = it
                            settled = false
                        }
                        if (end != null && end == turn) settled = true
                    }
                }
                // It ended partway; or the panel had already given up on this turn.
                if (!settled) lost(turn)
            } catch (_: Revoked) {
                revoked()
            } catch (e: ApiException) {
                if (type != "hello") events.onEvent(ServerEvent.Failed(e.code, e.message.orEmpty(), turn))
            } catch (_: IOException) {
                if (!settled) lost(turn)
                wake.trySend(Unit)
            } finally {
                arrived.complete(Unit)
            }
        }
    }

    private fun lost(turn: String?) {
        // Already replaced by something newer: nobody is waiting for it.
        if (turn == null || voices.remove(turn) == null) return
        events.onEvent(ServerEvent.Failed("OFFLINE", "The connection to your panel dropped. Say that again.", turn))
    }

    /**
     * One message from the panel. Returns the turn it brings to a stop, whether
     * for good or until this device or the person answers.
     */
    private fun receive(line: String, onTurn: (String) -> Unit = {}): String? {
        val event = parseEvent(line) ?: return null
        when (event) {
            is ServerEvent.Speak -> voices[event.turnId]?.add(event) ?: events.onEvent(event)
            is ServerEvent.TurnDone -> {
                voices[event.turnId]?.add(event) ?: events.onEvent(event)
                return event.turnId
            }
            is ServerEvent.Failed -> {
                event.turnId?.let { voices[it] }?.add(event) ?: events.onEvent(event)
                return event.turnId
            }
            is ServerEvent.ConfirmRequest -> {
                turnOfCall[event.callId] = event.turnId
                ask(event)
                return event.turnId
            }
            is ServerEvent.Call -> {
                event.turnId?.takeIf { event.call.requestedBy == null }?.let { turnOfCall[event.call.callId] = it }
                events.onEvent(event)
                return event.turnId
            }
            is ServerEvent.Waiting -> {
                scope.launch(life) {
                    delay(resumeEvery)
                    if (event.turnId in voices) post(buildJsonObject { put("type", "turn.resume"); put("turnId", event.turnId) })
                }
                return event.turnId
            }
            is ServerEvent.TurnStarted -> {
                // A reply in a nearby conversation begins here and not with a message of ours.
                if (nearby) voices[event.turnId] = TurnVoice(event.turnId)
                onTurn(event.turnId)
                events.onEvent(event)
            }
            is ServerEvent.NearbyStarted -> {
                nearby = true
                speakers = 0
                if (event.cloud) openEar(::hearNearby)
                events.onEvent(event)
            }
            is ServerEvent.NearbyStopped -> {
                nearby = false
                closeEar()
                events.onEvent(event)
            }
            else -> events.onEvent(event)
        }
        return null
    }

    /** The question comes after what was said before it, and does not wait for ever. */
    private fun ask(event: ServerEvent.ConfirmRequest) {
        asking[event.callId] = event.turnId
        voices[event.turnId]?.add(event) ?: events.onEvent(event)
        scope.launch(life) {
            // A little early, so that a yes given at the last moment is not turned away by the panel.
            delay((event.expiresInMs - 2_000).coerceAtLeast(0))
            if (event.callId !in asking) return@launch
            events.onEvent(ServerEvent.ConfirmWithdrawn(event.callId))
            send("confirm.result") {
                put("callId", event.callId)
                put("approved", false)
            }
        }
    }

    // ── The reply's voice ──

    private fun silence(turn: String) {
        voices.remove(turn)?.stop()
        asking.values.removeAll { it == turn }
    }

    /**
     * Fetches a reply's sentences as sound and hands everything on in order, so
     * the end of a reply is not announced before its last sentence has arrived.
     */
    private inner class TurnVoice(private val turn: String) {
        private val waiting = Channel<ServerEvent>(Channel.UNLIMITED)
        private var call: Call? = null
        private var service = true
        /** When everything fetched so far will have been heard, at the latest. */
        private var playedAt = 0L
        private val job = scope.launch(life) {
            for (event in waiting) {
                if (event is ServerEvent.Speak && event.cloud && service && fetch(event)) continue
                events.onEvent(event)
                if (event is ServerEvent.TurnDone || event is ServerEvent.Failed) {
                    voices.remove(turn)
                    break
                }
            }
        }

        fun add(event: ServerEvent) {
            waiting.trySend(event)
        }

        fun stop() {
            job.cancel()
            call?.cancel()
        }

        /** False when there is no sound to be had, and the device should say it. */
        private suspend fun fetch(line: ServerEvent.Speak): Boolean {
            val link = link ?: return false
            // Sound is paid for: a reply cut short should not have been fetched to its end.
            delay((playedAt - now() - AHEAD_MS).coerceAtLeast(0))
            var began = false
            try {
                val body = buildJsonObject { put("text", line.text); put("format", "pcm") }
                val request = Request.Builder().url("${link.server}/$BASE/speech").post(body.toString().toRequestBody(JSON))
                exchange(request, link, { call = it }) { response ->
                    chunks(response).collect { pcm ->
                        if (!began) events.onEvent(ServerEvent.AudioBegin(turn, line.index, line.text, SPEECH_RATE))
                        began = true
                        playedAt = maxOf(playedAt, now()) + pcm.size * 1000L / (SPEECH_RATE * 2)
                        events.onAudio(AudioFrame(turnHead(turn), line.index, pcm))
                    }
                }
            } catch (_: Revoked) {
                revoked()
            } catch (_: IOException) {
                // The device's own voice carries on for the rest of this reply.
                service = false
            }
            if (began) events.onEvent(ServerEvent.AudioEnd(turn, line.index))
            return began
        }
    }

    // ── Listening ──

    override fun sendAudio(pcm: ByteArray) {
        ear?.audio(pcm)
    }

    /** `heard` null means a conversation with the assistant; otherwise the room. */
    private fun openEar(heard: ((List<Heard>) -> Unit)?) {
        val link = link ?: return
        closeEar()
        val opened = Ear(http, scope, object : Ear.Listener {
            override fun onPartial(text: String) = events.onEvent(ServerEvent.HeardPartial(text))
            override fun onHeard(said: List<Heard>) =
                heard?.invoke(said) ?: events.onEvent(ServerEvent.HeardFinal(said.joinToString(" ") { it.text }))

            override fun onMerged(from: String, to: String) {
                if (nearby) send("nearby.merged") { put("from", from); put("to", to) }
            }

            override fun onClosed(problem: String?) {
                ear = null
                events.onEvent(ServerEvent.ListenStopped(problem))
            }
        }, firstSpeaker = speakers)
        ear = opened
        earJob = scope.launch(life) {
            try {
                val body = buildJsonObject { put("speakers", heard != null) }
                val request = Request.Builder().url("${link.server}/$BASE/listen").post(body.toString().toRequestBody(JSON))
                val address = exchange(request, link) { AppJson.parseToJsonElement(it.body.string()).jsonObject.str("url") }
                opened.open(address ?: throw ApiException("OPERATION_FAILED", "Listening could not be started."))
            } catch (_: Revoked) {
                revoked()
            } catch (e: ApiException) {
                opened.fail(e.message)
            } catch (_: IOException) {
                opened.fail("Listening could not be started. Check your connection.")
            }
        }
    }

    private fun closeEar() {
        earJob?.cancel()
        earJob = null
        // After a pause the service counts people from the start again; do not call a newcomer by someone's name.
        ear?.let { speakers = it.nextSpeaker }
        ear?.close()
        ear = null
    }

    private fun hearNearby(said: List<Heard>) {
        send("nearby.said") {
            putJsonArray("segments") {
                said.forEach { addJsonObject { put("text", it.text); put("speaker", JsonPrimitive(it.speaker)) } }
            }
        }
    }

    // ── Requests ──

    private class Revoked : IOException()

    /** Sends a request and reads its answer. Cancelling, or `disconnect`, ends it. */
    private suspend fun <T> exchange(request: Request.Builder, link: Link, started: (Call) -> Unit = {}, read: suspend (Response) -> T): T {
        val call = http.newCall(request.header("Authorization", "Bearer ${link.token}").build())
        calls += call
        started(call)
        try {
            val response = withContext(Dispatchers.IO) { call.execute() }
            response.use {
                if (it.isSuccessful) return if (it.header("Content-Type").orEmpty().startsWith("application/json")) withContext(Dispatchers.IO) { read(it) } else read(it)
                if (it.code == 401) throw Revoked()
                val text = withContext(Dispatchers.IO) { it.body.string() }
                val error = runCatching { AppJson.decodeFromString<ErrorBody>(text).error }.getOrNull()
                throw ApiException(error?.code ?: "OPERATION_FAILED", error?.message ?: "Your panel could not answer (${it.code}). Try again in a moment.")
            }
        } finally {
            calls -= call
        }
    }

    private fun lines(response: Response): Flow<String> = flow {
        val source = response.body.source()
        while (true) emit(source.readUtf8Line() ?: break)
    }.flowOn(Dispatchers.IO)

    private fun chunks(response: Response): Flow<ByteArray> = flow {
        val source = response.body.source()
        val buffer = ByteArray(4_800)
        while (true) {
            val size = source.read(buffer)
            if (size < 0) break
            if (size > 0) emit(buffer.copyOf(size))
        }
    }.flowOn(Dispatchers.IO)

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        const val BASE = "api/assistant"
        const val SPEECH_RATE = 24_000
        const val AHEAD_MS = 8_000L
        val JSON = "application/json".toMediaType()
        /** What comes next has to reach the panel after these. */
        val ORDERED = setOf("turn.cancel", "nearby.start", "nearby.said", "nearby.merged", "nearby.pause", "nearby.resume", "nearby.stop")
    }
}

internal fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

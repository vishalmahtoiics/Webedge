package com.webedge.vasu

import com.webedge.vasu.data.AppJson
import com.webedge.vasu.data.AudioFrame
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.Link
import com.webedge.vasu.data.LiveEvents
import com.webedge.vasu.data.LiveHttp
import com.webedge.vasu.data.ServerEvent
import com.webedge.vasu.data.Wire
import com.webedge.vasu.data.WireWord
import com.webedge.vasu.data.bySpeaker
import com.webedge.vasu.data.str
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** The connection itself, against a real HTTP server playing the panel. */
class LiveHttpTest {
    private val server = MockWebServer()
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val scope = CoroutineScope(thread)
    private val seen = CopyOnWriteArrayList<Any>()
    /** Messages in the order they reached the panel. */
    private val got = CopyOnWriteArrayList<JsonObject>()
    private val spoken = CopyOnWriteArrayList<String>()
    private val ears = CopyOnWriteArrayList<WebSocket>()
    private val audio = CopyOnWriteArrayList<String>()

    @Volatile private var poll: () -> MockResponse = { json("""{"events":[],"cursor":"5"}""") }
    @Volatile private var speech: (String) -> MockResponse = { MockResponse.Builder().addHeader("Content-Type", "audio/L16").body("x".repeat(480)).build() }
    @Volatile private var live: (JsonObject) -> MockResponse = { stream() }

    private val connection = LiveHttp(OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).build(), scope, object : LiveEvents {
        override fun onConnection(state: Connection) { seen += state }
        override fun onEvent(event: ServerEvent) { seen += event }
        override fun onAudio(frame: AudioFrame) { seen += "audio ${frame.index}" }
        override fun onRevoked() { seen += "revoked" }
    }, pollEvery = 100, resumeEvery = 50)

    private fun json(body: String, code: Int = 200) = MockResponse.Builder().code(code).addHeader("Content-Type", "application/json").body(body).build()
    private fun stream(vararg lines: String) = MockResponse.Builder().addHeader("Content-Type", "application/x-ndjson").body(lines.joinToString("") { "$it\n" }).build()

    private fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = request.body?.utf8().orEmpty()
                assertEquals(if (request.url.encodedPath == "/ear") null else "Bearer wed_x", request.headers["Authorization"])
                return when (request.url.encodedPath) {
                    "/api/assistant/poll" ->
                        if (request.url.queryParameter("after") == null && got.isEmpty() && seen.none { it == Connection.ONLINE })
                            json("""{"events":[{"type":"ready","deviceId":"1","config":{"enabled":true,"ready":true}}],"cursor":"4"}""").takeIf { poll().code == 200 } ?: poll()
                        else poll()
                    "/api/assistant/live" -> AppJson.parseToJsonElement(body).jsonObject.let { got += it; live(it) }
                    "/api/assistant/speech" -> AppJson.parseToJsonElement(body).jsonObject.str("text")!!.let { spoken += it; speech(it) }
                    "/api/assistant/listen" -> {
                        val speakers = AppJson.parseToJsonElement(body).jsonObject.getValue("speakers").jsonPrimitive.boolean
                        json("""{"url":"ws://127.0.0.1:${server.port}/ear?token=once${if (speakers) "&diarize=true" else ""}","speakers":$speakers}""")
                    }
                    "/ear" -> MockResponse.Builder().webSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) { ears += webSocket; webSocket.send("""{"message_type":"session_started"}""") }
                        override fun onMessage(webSocket: WebSocket, text: String) { audio += text }
                    }).build()
                    else -> MockResponse(code = 404)
                }
            }
        }
        server.start()
        on { connection.connect(Link("http://127.0.0.1:${server.port}", "wed_x", "1")) }
    }

    private fun online() { start(); until("online") { Connection.ONLINE in seen && seen.any { it is ServerEvent.Config } } }
    private fun <T> on(block: () -> T): T = runBlocking { withContext(thread) { block() } }
    private fun until(what: String, check: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!check()) {
            if (System.nanoTime() > end) throw AssertionError("Never happened: $what. Saw $seen, sent $got")
            Thread.sleep(5)
        }
    }
    private inline fun <reified T> all() = seen.filterIsInstance<T>()
    private fun types() = got.map { it.str("type") }
    private fun ask(turn: String = T) = on { connection.send("user.message") { put("turnId", turn); put("text", "hi") } }

    @After fun stop() {
        on { connection.disconnect() }
        scope.cancel()
        server.close()
        thread.close()
    }

    @Test fun `a reply is heard in order and ends after its last sound`() {
        live = {
            stream(
                """{"type":"turn.started","turnId":"$T","conversationId":"7"}""",
                """{"type":"speak","turnId":"$T","index":0,"text":"One.","cloud":true}""",
                """{"type":"speak","turnId":"$T","index":1,"text":"Two.","cloud":true}""",
                """{"type":"turn.done","turnId":"$T","messageId":"9","text":"One. Two."}""",
            )
        }
        online()
        assertTrue(ask())
        until("done") { all<ServerEvent.TurnDone>().isNotEmpty() }
        val order = seen.filter { it !is Connection }.map { if (it is ServerEvent) it::class.simpleName else it }
            .let { l -> l.filterIndexed { i, x -> i == 0 || l[i - 1] != x } }
        assertEquals(listOf("Config", "TurnStarted", "AudioBegin", "audio 0", "AudioEnd", "AudioBegin", "audio 1", "AudioEnd", "TurnDone"), order)
        assertEquals(listOf("One.", "Two."), spoken)
    }

    @Test fun `without the voice service the device speaks for itself`() {
        speech = { json("""{"error":{"code":"RESOURCE_NOT_FOUND","message":"No voice"}}""", 404) }
        live = {
            stream(
                """{"type":"speak","turnId":"$T","index":0,"text":"One.","cloud":true}""",
                """{"type":"speak","turnId":"$T","index":1,"text":"Two.","cloud":true}""",
                """{"type":"turn.done","turnId":"$T","messageId":"9","text":"One. Two."}""",
            )
        }
        online()
        ask()
        until("done") { all<ServerEvent.TurnDone>().isNotEmpty() }
        assertEquals(listOf("One.", "Two."), all<ServerEvent.Speak>().map { it.text })
        assertEquals("it does not keep asking", 1, spoken.size)
        assertTrue(all<ServerEvent.Failed>().isEmpty())
    }

    @Test fun `what was heard reaches the panel before the next message`() {
        live = { if (it.str("type") == "turn.cancel") stream().newBuilder().headersDelay(300, TimeUnit.MILLISECONDS).build() else stream("""{"type":"turn.done","turnId":"$T2","messageId":"9","text":"ok"}""") }
        online()
        on {
            connection.send("turn.cancel") { put("turnId", T); put("heard", 0) }
            connection.send("user.message") { put("turnId", T2); put("text", "again") }
        }
        Thread.sleep(100)
        assertEquals(listOf("turn.cancel"), types())
        until("the next message") { types() == listOf("turn.cancel", "user.message") }
    }

    @Test fun `an action's result brings the rest of the reply, here or on another device`() {
        live = {
            when (it.str("type")) {
                "user.message" -> stream("""{"type":"tool.call","turnId":"$T","callId":"c1","name":"set_volume","args":{},"approved":false,"requestedBy":null}""")
                "tool.result" -> stream("""{"type":"turn.waiting","turnId":"$T"}""")
                else -> if (types().count { t -> t == "turn.resume" } < 3) stream("""{"type":"turn.waiting","turnId":"$T"}""") else stream("""{"type":"turn.done","turnId":"$T","messageId":"9","text":"Done."}""")
            }
        }
        online()
        ask()
        until("the action") { all<ServerEvent.Call>().isNotEmpty() }
        on { connection.send("tool.result") { put("callId", "c1"); put("ok", true); put("result", "ok") } }
        until("done") { all<ServerEvent.TurnDone>().isNotEmpty() }
        assertEquals(3, types().count { it == "turn.resume" })
        assertTrue("stopping for an action is not a failure", all<ServerEvent.Failed>().isEmpty())
    }

    @Test fun `a question nobody answers is answered no`() {
        live = { if (it.str("type") == "user.message") stream("""{"type":"confirm.request","turnId":"$T","callId":"c1","capability":"call_contact","summary":"Call Asha","expiresInMs":2200}""") else stream("""{"type":"turn.done","turnId":"$T","messageId":"9","text":"Fine."}""") }
        online()
        ask()
        until("the answer") { "confirm.result" in types() }
        assertFalse(got.last { it.str("type") == "confirm.result" }.getValue("approved").jsonPrimitive.boolean)
        assertEquals("c1", all<ServerEvent.ConfirmWithdrawn>().single().callId)
        until("done") { all<ServerEvent.TurnDone>().isNotEmpty() }
    }

    @Test fun `a reply cut off by the network is reported once`() {
        live = {
            MockResponse.Builder().addHeader("Content-Type", "application/x-ndjson").body("""{"type":"turn.delta","turnId":"$T","text":"Hel"}""" + "\n" + "x".repeat(200_000))
                .onResponseBody(SocketEffect.ShutdownConnection).build()
        }
        online()
        ask()
        until("the failure") { all<ServerEvent.Failed>().isNotEmpty() }
        Thread.sleep(150)
        assertEquals(T, all<ServerEvent.Failed>().single().turnId)
    }

    @Test fun `a refused message says why`() {
        live = { json("""{"error":{"code":"RATE_LIMITED","message":"That is enough for today."}}""", 429) }
        online()
        ask()
        until("the reason") { all<ServerEvent.Failed>().any { it.message == "That is enough for today." && it.turnId == T } }
    }

    @Test fun `one lost request is not a lost connection, two are`() {
        online()
        var lost = 0
        poll = { if (lost++ < 1) MockResponse(code = 502) else json("""{"events":[],"cursor":"5"}""") }
        Thread.sleep(1_500)
        assertEquals(1, all<Connection>().count { it == Connection.ONLINE })
        assertEquals(1, all<Connection>().count { it == Connection.CONNECTING })
        poll = { MockResponse(code = 502) }
        until("the drop") { all<Connection>().count { it == Connection.CONNECTING } == 2 }
        assertFalse("nothing is sent into the void", ask())
        poll = { json("""{"events":[],"cursor":"5"}""") }
        on { connection.retryNow() }
        until("back") { all<Connection>().count { it == Connection.ONLINE } == 2 }
    }

    @Test fun `a removed device stops at once`() {
        online()
        poll = { json("""{"error":{"code":"UNAUTHENTICATED","message":"no"}}""", 401) }
        until("revoked") { "revoked" in seen }
        val asked = server.requestCount
        Thread.sleep(300)
        assertEquals(asked, server.requestCount)
    }

    @Test fun `listening goes straight to the voice service`() {
        online()
        on {
            connection.send("listen.start")
            connection.sendAudio(byteArrayOf(1, 2, 3, 4))
        }
        until("the early audio") { audio.isNotEmpty() }
        assertEquals("AQIDBA==", AppJson.parseToJsonElement(audio[0]).jsonObject.str("audio_base_64"))
        ears[0].send("""{"message_type":"partial_transcript","text":"hel"}""")
        ears[0].send("""{"message_type":"insufficient_audio_activity","error":"quiet"}""")
        ears[0].send("""{"message_type":"committed_transcript","text":" hello "}""")
        until("the words") { all<ServerEvent.HeardFinal>().isNotEmpty() }
        assertEquals("hello", all<ServerEvent.HeardFinal>().single().text)
        assertEquals("the audio never reaches the panel", emptyList<String>(), types())
        ears[0].send("""{"message_type":"quota_exceeded","error":"x"}""")
        until("the end") { all<ServerEvent.ListenStopped>().singleOrNull()?.problem == "The voice service credit has run out." }
    }

    @Test fun `a pause in a nearby conversation closes the line, and a newcomer is not taken for someone else`() {
        live = { if (it.str("type") == "nearby.start") stream("""{"type":"nearby.started","conversationId":"3","cloud":true}""") else stream() }
        online()
        on { connection.send("nearby.start") { put("consent", true) } }
        until("listening") { ears.size == 1 }
        val said = """{"message_type":"diarized_transcript","text":"hi there","words":[{"text":"hi","speaker_id":"speaker_0"},{"text":"there","speaker_id":"speaker_1"}]}"""
        ears[0].send(said)
        until("the words") { "nearby.said" in types() }
        on { connection.send("nearby.pause") }
        ears[0].send(said)
        on { connection.sendAudio(ByteArray(10)) }
        Thread.sleep(150)
        assertEquals("nothing after the pause", 1, types().count { it == "nearby.said" })
        assertTrue(audio.isEmpty())
        on { connection.send("nearby.resume") }
        until("listening again") { ears.size == 2 }
        ears[1].send(said)
        until("the words again") { types().count { it == "nearby.said" } == 2 }
        fun speakers(m: JsonObject) = m.getValue("segments").jsonArray.map { it.jsonObject.str("speaker") }
        assertEquals(listOf(listOf("speaker_0", "speaker_1"), listOf("speaker_2", "speaker_3")), got.filter { it.str("type") == "nearby.said" }.map(::speakers))
        assertEquals(listOf("nearby.start", "nearby.said", "nearby.pause", "nearby.resume", "nearby.said"), types())
    }

    @Test fun `words are split by who said them, however the spaces arrive`() {
        val joined = bySpeaker(Wire(words = listOf(WireWord("Hi", speaker_id = "a"), WireWord("there", speaker_id = "a"), WireWord("yes", speaker_id = "b"))))
        val spaced = bySpeaker(Wire(words = listOf(WireWord("Hi", "word", "a"), WireWord(" ", "spacing"), WireWord("there", "word", "a"), WireWord(" ", "spacing"), WireWord("yes", "word", "b"))))
        assertEquals(joined, spaced)
        assertEquals(listOf("a" to "Hi there", "b" to "yes"), joined.map { it.speaker to it.text })
    }

    private companion object {
        const val T = "11111111-1111-4111-8111-111111111111"
        const val T2 = "22222222-2222-4222-8222-222222222222"
    }
}

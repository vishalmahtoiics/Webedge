package com.webedge.vasu

import com.webedge.vasu.data.Api
import com.webedge.vasu.data.AudioFrame
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.DeviceConfig
import com.webedge.vasu.data.Link
import com.webedge.vasu.data.Live
import com.webedge.vasu.data.LiveEvents
import com.webedge.vasu.data.Message
import com.webedge.vasu.data.NearbyConfig
import com.webedge.vasu.data.Persona
import com.webedge.vasu.data.ServerEvent
import com.webedge.vasu.data.ToolCall
import com.webedge.vasu.data.turnHead
import com.webedge.vasu.voice.MicFrame
import com.webedge.vasu.voice.Recognizer
import com.webedge.vasu.voice.Voices
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The conversation itself, with the panel, the voice and the microphone replaced. */
class SessionTest {
    private class World(val scope: TestScope, cloud: Boolean) {
        val sent = mutableListOf<Pair<String, JsonObject>>()
        val audioSent = mutableListOf<ByteArray>()
        lateinit var events: LiveEvents
        var recognizer: Recognizer.Listener? = null
        val said = mutableListOf<String>()
        val played = mutableListOf<Int>()
        val mic = MutableSharedFlow<MicFrame>()
        var music = false
        var remote = false
        var mayWait = false
        val name = MutableSharedFlow<Unit>()
        var chimes = 0
        var connects = 0
        var reachable = true
        val performed = mutableListOf<String>()

        val session = Session(
            scope = scope.backgroundScope,
            host = object : Host {
                override fun mayListen() = true
                override fun mayWait() = mayWait
                override fun knowsOwner() = false
                override fun otherSoundPlaying() = music
                override fun permissions() = mapOf("microphone" to true)
                override fun hello() = "16" to "1.0"
                override fun allowRemote() = remote
            },
            api = Api(OkHttpClient()),
            voices = object : Voices {
                override suspend fun say(text: String, onLevel: (Float) -> Unit) { said += text; delay(1_000) }
                override suspend fun play(pcm: Channel<ByteArray>, sampleRate: Int, onStart: () -> Unit, onLevel: (Float) -> Unit) {
                    onStart()
                    for (chunk in pcm) { played += chunk.size; delay(500) }
                }
                override fun configure(language: String?, persona: Persona?) = Unit
                override fun focus(take: Boolean) = Unit
                override fun chime() { chimes++ }
            },
            recognizer = object : Recognizer {
                override fun start(language: String?, listener: Recognizer.Listener) { recognizer = listener }
                override fun stop() { recognizer = null }
            },
            microphone = { mic },
            actions = { call -> performed += call.name; ActionResult(true, "Done.") },
            wakeWord = { name },
            clock = { scope.testScheduler.currentTime },
            live = { e ->
                events = e
                object : Live {
                    override fun connect(link: Link) { connects++; if (reachable) e.onConnection(Connection.ONLINE) }
                    override fun disconnect() = e.onConnection(Connection.OFFLINE)
                    override fun send(type: String, build: JsonObjectBuilder.() -> Unit): Boolean {
                        sent += type to buildJsonObject(build)
                        return true
                    }
                    override fun sendAudio(pcm: ByteArray) { audioSent += pcm }
                }
            },
        )
        val state get() = session.state.value

        init {
            session.attach(Link("https://panel.example.com", "wed_x", "d1"))
            on(ServerEvent.Config(DeviceConfig(enabled = true, ready = true, nearby = NearbyConfig(true), speechToText = if (cloud) "cloud" else "device"), true))
        }

        val named get() = name.subscriptionCount.value > 0
        fun waitForName() { mayWait = true; session.refresh(); scope.runCurrent() }
        fun callByName() { scope.backgroundScope.launch { name.emit(Unit) }; scope.runCurrent() }

        fun on(event: ServerEvent) { events.onEvent(event); scope.runCurrent() }
        fun after(ms: Long) { scope.advanceTimeBy(ms); scope.runCurrent() }
        fun last(type: String) = sent.last { it.first == type }.second
        fun count(type: String) = sent.count { it.first == type }
        fun JsonObject.s(key: String) = getValue(key).jsonPrimitive.content

        /** A sentence ends the recognizer's session, as Android's does. */
        fun hear(text: String) {
            val listener = recognizer!!
            recognizer = null
            listener.onHeard(text)
            scope.runCurrent()
        }

        /** Says something and returns the turn it started. */
        fun ask(text: String): String {
            hear(text)
            val turn = last("user.message").s("turnId")
            on(ServerEvent.TurnStarted(turn, "c1"))
            return turn
        }
    }

    private fun world(cloud: Boolean = false, block: World.() -> Unit) = runTest { World(this, cloud).block() }

    @Test fun `saying the name starts a conversation, and silence goes back to waiting`() = world {
        assertFalse(state.waiting)
        waitForName()
        assertTrue(state.waiting && named)
        assertNull("nothing is recognized while it waits", recognizer)
        callByName()
        assertTrue(state.voiceOn)
        assertFalse(state.waiting || named)
        assertEquals(1, chimes)
        assertEquals(Phase.LISTENING, state.phase)
        after(31_000)
        hear("")
        assertFalse(state.voiceOn)
        assertTrue(state.waiting && named)
        assertNull("the screen already says so", state.notice)
        assertTrue(sent.none { it.first == "user.message" })
    }

    @Test fun `it does not wait for its name in a nearby conversation, while it speaks, or when told not to`() = world {
        waitForName()
        val spoken = run { session.sendText("hello"); last("user.message").s("turnId") }
        on(ServerEvent.Speak(spoken, 0, "I am Vasu."))
        assertFalse("its own voice says its name", named)
        on(ServerEvent.TurnDone(spoken, "m", "I am Vasu.", false))
        after(1_100)
        assertTrue(named)

        on(ServerEvent.NearbyStarted("n1", false))
        after(1_100)
        assertFalse(state.waiting || named)
        session.pauseNearby(true)
        after(100)
        assertFalse("paused means nothing is heard", state.waiting || named)
        session.stopNearby()
        after(100)
        assertTrue(named)

        mayWait = false
        session.refresh()
        after(1)
        assertFalse(state.waiting || named)
    }

    @Test fun `called by name while disconnected, it connects first`() = world {
        waitForName()
        session.rest()
        assertTrue(state.waiting && named)
        reachable = false
        val before = connects
        callByName()
        assertEquals(before + 1, connects)
        assertFalse(state.voiceOn)
        events.onConnection(Connection.ONLINE)
        on(ServerEvent.Config(state.config, true))
        assertTrue(state.voiceOn)
    }

    @Test fun `another name does not wait`() = world {
        on(ServerEvent.Config(state.config.copy(assistantName = "Meera"), false))
        waitForName()
        assertFalse(state.waiting || named)
    }

    @Test fun `a conversation goes on without touching the screen`() = world {
        session.startVoice()
        assertEquals(Phase.LISTENING, state.phase)
        val turn = ask("What's the weather")
        assertEquals("true", last("user.message").s("speak"))
        assertEquals(Phase.THINKING, state.phase)
        assertNull("it must not hear itself think", recognizer)

        on(ServerEvent.TurnDelta(turn, "Sunny."))
        on(ServerEvent.Speak(turn, 0, "Sunny."))
        assertEquals(Phase.SPEAKING, state.phase)
        on(ServerEvent.TurnDone(turn, "m2", "Sunny.", false))
        assertEquals("still being heard", Phase.SPEAKING, state.phase)
        after(1_100)
        assertEquals(Phase.LISTENING, state.phase)
        assertTrue(recognizer != null)
        assertEquals(listOf("What's the weather", "Sunny."), state.messages.map { it.content })

        ask("And tomorrow")
        assertEquals("c1", last("user.message").s("conversationId"))
    }

    @Test fun `speaking over a reply stops it and reports what was heard`() = world {
        session.startVoice()
        val turn = ask("Tell me a story")
        for (i in 0..3) on(ServerEvent.Speak(turn, i, "Sentence $i."))
        after(1_500)
        assertEquals(listOf("Sentence 0.", "Sentence 1."), said)
        // A voice, well above what the speaker leaves in the microphone.
        repeat(40) { i -> scope.runTestEmit(mic, if (i < 15) 0.2f else 0.8f) }
        val cancel = last("turn.cancel")
        assertEquals(turn, cancel.s("turnId"))
        assertEquals("1", cancel.s("heard"))
        assertEquals(Phase.LISTENING, state.phase)
        on(ServerEvent.Speak(turn, 4, "Late."))
        after(2_000)
        assertFalse("Late." in said)
    }

    @Test fun `with cloud listening only real words interrupt`() = world(cloud = true) {
        session.startVoice()
        assertEquals(1, count("listen.start"))
        on(ServerEvent.HeardFinal("Tell me about Pune"))
        val turn = last("user.message").s("turnId")
        on(ServerEvent.AudioBegin(turn, 0, "Pune is a large city in Maharashtra.", 24_000))
        events.onAudio(AudioFrame(turnHead(turn), 0, ByteArray(100)))
        events.onAudio(AudioFrame("ffffffff", 0, ByteArray(999)))
        after(100)
        assertEquals("audio of another reply is dropped", listOf(100), played)
        on(ServerEvent.HeardPartial("large city in"))
        assertEquals("its own echo", 0, count("turn.cancel"))
        on(ServerEvent.HeardPartial("no I meant Mumbai"))
        assertEquals(1, count("turn.cancel"))
        assertEquals("the microphone stays open throughout", 1, count("listen.start"))
    }

    @Test fun `a call waits for a yes, and a changed mind is not a yes`() = world {
        session.startVoice()
        val turn = ask("Call Asha")
        on(ServerEvent.ConfirmRequest(turn, "k1", "call_contact", "Call Asha", 60_000))
        assertEquals("Call Asha", state.confirm?.summary)
        assertEquals("Call Asha. Shall I?", said.last())
        after(1_100)
        assertEquals(Phase.LISTENING, state.phase)
        hear("haan")
        assertEquals("true", last("confirm.result").s("approved"))
        assertNull(state.confirm)

        on(ServerEvent.ConfirmRequest(turn, "k2", "send_message", "Send Asha: hi", 60_000))
        after(1_100)
        hear("yes but say hello instead")
        assertEquals("no approval was sent", 1, count("confirm.result"))
        assertEquals("yes but say hello instead", last("user.message").s("text"))
        assertNull(state.confirm)
        session.answer("k2", true)
        assertEquals("too late to approve it", 1, count("confirm.result"))
    }

    @Test fun `with music playing it answers only to its name`() = world {
        session.startVoice()
        music = true
        hear("tum hi ho ab tum hi ho")
        assertEquals(0, count("user.message"))
        assertTrue(state.nameNeeded)
        after(200)
        hear("Vasu pause it")
        assertEquals("Vasu pause it", last("user.message").s("text"))
    }

    @Test fun `nearby stops hearing the moment it is paused`() = world(cloud = true) {
        session.startNearby()
        assertNull("nothing is recorded before the panel has noted the consent", state.nearby)
        assertEquals("true", last("nearby.start").s("consent"))
        on(ServerEvent.NearbyStarted("n1", true))
        assertTrue("it says so aloud", said.first().startsWith("I'm listening to this conversation"))
        scope.runTestEmit(mic, 0.6f)
        assertTrue("its own voice is not recorded as a person", audioSent.last().all { it == 0.toByte() })
        after(1_100)
        scope.runTestEmit(mic, 0.6f)
        assertTrue(audioSent.last().any { it != 0.toByte() })

        val before = audioSent.size
        session.pauseNearby(true)
        scope.runCurrent()
        assertEquals("the microphone is closed, not just ignored", 0, mic.subscriptionCount.value)
        assertEquals(before, audioSent.size)
        assertEquals(1, count("nearby.pause"))
        session.stopNearby()
        assertNull(state.nearby)
    }

    @Test fun `a lost connection ends a nearby conversation in plain sight`() = world {
        session.startNearby()
        on(ServerEvent.NearbyStarted("n1", false))
        after(1_100)
        hear("shall we meet on Friday")
        assertEquals("shall we meet on Friday", last("nearby.said").s("text"))
        events.onConnection(Connection.CONNECTING)
        scope.runCurrent()
        assertNull(state.nearby)
        assertNull(recognizer)
        assertTrue(state.notice!!.contains("ended"))
    }

    @Test fun `another device is obeyed only when that is allowed`() = world {
        val call = ToolCall("t1", "set_volume", JsonObject(emptyMap()), false, "Phone")
        on(ServerEvent.Call(call))
        assertEquals("false", last("tool.result").s("ok"))
        assertTrue(performed.isEmpty())
        remote = true
        on(ServerEvent.Call(call))
        assertEquals("true", last("tool.result").s("ok"))
        on(ServerEvent.Call(call.copy(requestedBy = null)))
        assertEquals(2, performed.size)
    }

    @Test fun `messages from other devices appear, and its own do not double`() = world {
        session.sendText("Hello")
        val turn = last("user.message").s("turnId")
        assertEquals("typed words are not read out", "false", last("user.message").s("speak"))
        on(ServerEvent.TurnStarted(turn, "c1"))
        on(ServerEvent.MessageSaved(Message("m1", "c1", "USER", "Hello")))
        on(ServerEvent.TurnDelta(turn, "Hi there."))
        on(ServerEvent.MessageSaved(Message("m2", "c1", "ASSISTANT", "Hi there.")))
        on(ServerEvent.TurnDone(turn, "m2", "Hi there.", false))
        on(ServerEvent.MessageSaved(Message("m3", "c1", "USER", "From the phone")))
        on(ServerEvent.MessageSaved(Message("m9", "other", "USER", "Elsewhere")))
        assertEquals(listOf("m1", "m2", "m3"), state.messages.map { it.id })
        on(ServerEvent.ConversationDeleted("c1"))
        assertTrue(state.messages.isEmpty())
        assertNull(state.conversationId)
    }

    @Test fun `a removed device forgets everything`() = world {
        session.sendText("Hello")
        events.onRevoked()
        assertFalse(state.paired)
        assertTrue(state.messages.isEmpty())
        assertTrue(state.notice!!.contains("removed"))
    }
}

private fun TestScope.runTestEmit(mic: MutableSharedFlow<MicFrame>, level: Float) {
    backgroundScope.launch { mic.emit(MicFrame(ShortArray(640) { 500 }, level)) }
    runCurrent()
}

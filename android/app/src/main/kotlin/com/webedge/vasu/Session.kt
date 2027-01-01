package com.webedge.vasu

import com.webedge.vasu.data.Api
import com.webedge.vasu.data.ApiException
import com.webedge.vasu.data.AudioFrame
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.DeviceConfig
import com.webedge.vasu.data.Link
import com.webedge.vasu.data.Live
import com.webedge.vasu.data.LiveEvents
import com.webedge.vasu.data.Message
import com.webedge.vasu.data.PairedDevice
import com.webedge.vasu.data.ServerEvent
import com.webedge.vasu.data.ToolCall
import com.webedge.vasu.data.turnHead
import com.webedge.vasu.voice.MicFrame
import com.webedge.vasu.voice.Microphone
import com.webedge.vasu.voice.Recognizer
import com.webedge.vasu.voice.Speaker
import com.webedge.vasu.voice.SpeechGate
import com.webedge.vasu.voice.Voices
import com.webedge.vasu.voice.isEcho
import com.webedge.vasu.voice.isInterruption
import com.webedge.vasu.voice.isStop
import com.webedge.vasu.voice.mentions
import com.webedge.vasu.voice.spokenAnswer
import com.webedge.vasu.voice.wakes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.put
import java.util.UUID

enum class Phase { IDLE, LISTENING, THINKING, SPEAKING }

data class Confirm(val callId: String, val capability: String, val summary: String, val fromOtherDevice: Boolean = false)

data class NearbyLine(val id: String, val speaker: String?, val text: String, val fromAssistant: Boolean = false)

data class NearbyState(
    val conversationId: String? = null,
    val paused: Boolean = false,
    val cloud: Boolean = false,
    val lines: List<NearbyLine> = emptyList(),
)

data class UiState(
    val paired: Boolean = false,
    val server: String = "",
    val connection: Connection = Connection.OFFLINE,
    val config: DeviceConfig = DeviceConfig(),
    val devices: List<PairedDevice> = emptyList(),
    val thisDeviceId: String = "",
    /** A hands-free conversation is on: it listens again after each reply. */
    val voiceOn: Boolean = false,
    val phase: Phase = Phase.IDLE,
    /** The microphone is on for one thing only: hearing “Vasu suno” or “Hey Vasu”. Nothing is recognized, kept or sent. */
    val waiting: Boolean = false,
    /** Only the owner's voice wakes it. */
    val knowsOwner: Boolean = false,
    /** What is being said right now, still changing. */
    val hearing: String = "",
    /** Something else is playing, so only words that begin with the name count. */
    val nameNeeded: Boolean = false,
    val conversationId: String? = null,
    val messages: List<Message> = emptyList(),
    val confirm: Confirm? = null,
    val nearby: NearbyState? = null,
    val notice: String? = null,
)

/** Carries out a tool call on this device. */
fun interface DeviceActions {
    suspend fun run(call: ToolCall): ActionResult
}

data class ActionResult(val ok: Boolean, val text: String)

/** What the session needs from Android, so it can be tested without one. */
interface Host {
    fun mayListen(): Boolean
    /** The owner wants the name to wake it, and Android would allow the microphone right now. */
    fun mayWait(): Boolean
    /** It has been taught whose voice may wake it. */
    fun knowsOwner(): Boolean
    /** Sound from another app is playing. */
    fun otherSoundPlaying(): Boolean
    fun permissions(): Map<String, Boolean>
    fun hello(): Pair<String, String>
    /** This device lets the owner's other devices act on it. */
    fun allowRemote(): Boolean
}

/**
 * One person's conversation with the assistant: what is on screen, whose turn it
 * is to speak, and every message to and from the panel.
 *
 * Runs on `scope`'s single thread throughout.
 */
class Session(
    private val scope: CoroutineScope,
    private val host: Host,
    private val api: Api,
    private val voices: Voices,
    private val recognizer: Recognizer,
    private val microphone: () -> Flow<MicFrame>,
    private val actions: DeviceActions,
    /** A value each time the name is said. */
    private val wakeWord: () -> Flow<Unit>,
    /** Milliseconds that only go forward. */
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    live: (LiveEvents) -> Live,
) : LiveEvents {
    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state
    /** 0..1, for the orb. Apart from `state` because it changes many times a second. */
    private val _level = MutableStateFlow(0f)
    val level: StateFlow<Float> = _level

    private val live = live(this)
    private val speaker = Speaker(scope, voices, { _level.value = it }, ::onSpeechEnded)
    private var link: Link? = null

    /** The reply now being made or spoken. */
    private var turnId: String? = null
    private var turnDone = true
    private var mic: Job? = null
    private var recognizing = false
    private var restart: Job? = null
    private var lastWords = 0L
    private var emptyInARow = 0
    private var spokeUntil = 0L
    private val gate = SpeechGate(Microphone.FRAME_MS)
    /** The voice service is listening for this device. */
    private var cloudOpen = false
    private var opening: Job? = null
    private var waiter: Job? = null
    /** Called by name while the panel was out of reach; the conversation starts once it is back. */
    private var calledAt: Long? = null
    /** The conversation was started by name, so a short silence ends it. */
    private var byName = false

    private val idleLimit get() = if (byName && host.mayWait()) NAMED_IDLE_LIMIT_MS else IDLE_LIMIT_MS
    private val now get() = clock()
    private val s get() = _state.value
    private val cloud get() = s.nearby?.cloud ?: (s.config.speechToText == "cloud")

    // ── Connection ──

    fun attach(link: Link) {
        this.link = link
        _state.update { it.copy(paired = true, server = link.server, thisDeviceId = link.deviceId) }
        live.connect(link)
    }

    fun reconnect() {
        link?.let(live::connect)
    }

    /** Lets the connection go while nothing is happening and nobody is looking. */
    fun rest() {
        if (!s.voiceOn && s.nearby == null && turnId == null && !calling()) live.disconnect()
    }

    fun detach(notice: String? = null) {
        endVoice()
        speaker.stop()
        opening?.cancel()
        stopWaiting()
        link = null
        turnId = null
        live.disconnect()
        _state.value = UiState(notice = notice)
    }

    fun sendHello() {
        val (os, app) = host.hello()
        live.send("hello") {
            put("timeZone", java.util.TimeZone.getDefault().id)
            put("permissions", JsonObject(host.permissions().mapValues { JsonPrimitive(it.value) }))
            put("osVersion", os)
            put("appVersion", app)
        }
    }

    override fun onConnection(state: Connection) {
        val was = s.connection
        _state.update { it.copy(connection = state) }
        if (state == was || state == Connection.ONLINE) return
        if (was != Connection.ONLINE) return
        // The panel has forgotten the turn and any transcript with the connection.
        cloudOpen = false
        turnDone = true
        _state.update { it.copy(confirm = null) }
        if (s.nearby != null) {
            closeNearby()
            notify("The connection dropped, so the nearby conversation was ended. What was heard until then is saved.")
        }
        if (!speaker.speaking) settle()
    }

    override fun onRevoked() = detach("This device was removed in the panel. Pair it again to use it.")

    // ── Talking ──

    fun startVoice() {
        if (s.voiceOn || !usable() || !free()) return
        if (!host.mayListen()) return notify("Allow the microphone to talk to ${s.config.assistantName}.")
        calledAt = null
        byName = false
        stopWaiting()
        _state.update { it.copy(voiceOn = true, waiting = false) }
        lastWords = now
        emptyInARow = 0
        speaker.stop()
        settle()
    }

    fun endVoice() {
        if (!s.voiceOn && s.nearby == null) return
        val nearby = s.nearby != null
        _state.update { it.copy(voiceOn = false, hearing = "") }
        if (nearby) stopNearby()
        interrupt()
        stopListening()
        settle()
    }

    // ── Waiting for the name ──

    /** Looks again at whether to wait for the name: a setting, a permission or what is on screen has changed. */
    fun refresh() = settle()

    /** Leaves the microphone alone; Android would not let it run. */
    fun giveUp() {
        endVoice()
        stopWaiting()
        _state.update { it.copy(waiting = false) }
    }

    private fun waitForName() {
        val wait = link != null && s.config.enabled && !s.voiceOn && s.nearby == null && wakes(s.config.names) && host.mayListen() && host.mayWait()
        if (s.waiting != wait || s.knowsOwner != host.knowsOwner()) _state.update { it.copy(waiting = wait, knowsOwner = host.knowsOwner()) }
        // Its own voice says its name too.
        if (!wait || speaker.speaking) return stopWaiting()
        if (waiter?.isActive == true) return
        waiter = scope.launch {
            while (true) {
                // Another app may hold the microphone for a while; try again rather than give up.
                wakeWord().catch { e -> if (e is CancellationException) throw e }.collect { called() }
                delay(5_000)
            }
        }
    }

    private fun stopWaiting() {
        waiter?.cancel()
        waiter = null
    }

    private fun calling() = calledAt?.let { now - it < CALL_LIMIT_MS } == true

    /** Someone said the name. */
    private fun called() {
        if (s.voiceOn || s.nearby != null) return
        if (s.connection != Connection.ONLINE) {
            // It lets the connection go while it waits in the background.
            calledAt = now
            return reconnect()
        }
        // Whatever it was doing for a typed message, it is being spoken to now.
        interrupt()
        startVoice()
        if (!s.voiceOn) return
        byName = true
        voices.chime()
    }

    fun sendText(text: String) {
        if (text.isBlank() || !usable() || !free()) return
        say(text.trim(), typed = true)
    }

    /** Stops the reply being spoken, leaving a hands-free conversation on. */
    fun interrupt() {
        val current = turnId ?: return speaker.stop()
        live.send("turn.cancel") {
            put("turnId", current)
            put("heard", speaker.heard)
        }
        cutShort(current)
        turnId = null
        turnDone = true
        if (speaker.speaking) spokeUntil = now
        speaker.stop()
        _state.update { it.copy(confirm = null) }
        settle()
    }

    fun newConversation() {
        interrupt()
        opening?.cancel()
        _state.update { it.copy(conversationId = null, messages = emptyList(), hearing = "") }
    }

    fun openConversation(id: String) {
        val to = link ?: return
        interrupt()
        opening?.cancel()
        _state.update { it.copy(conversationId = id, messages = emptyList()) }
        opening = scope.launch {
            try {
                val page = api.conversation(to, id)
                if (s.conversationId == id) _state.update { it.copy(messages = page.messages) }
            } catch (e: ApiException) {
                notify(e.message.orEmpty())
            }
        }
    }

    private fun free(): Boolean {
        if (s.nearby == null) return true
        notify("End the nearby conversation first.")
        return false
    }

    private fun usable(): Boolean {
        val problem = when {
            s.connection != Connection.ONLINE -> "Not connected to your WebEdge Panel yet."
            !s.config.enabled -> "The assistant is switched off in your WebEdge Panel."
            !s.config.ready -> "Add an AI key in your WebEdge Panel first, under AI Assistant."
            else -> return true
        }
        notify(problem)
        return false
    }

    private fun say(text: String, typed: Boolean) {
        turnId?.let { current ->
            live.send("turn.cancel") {
                put("turnId", current)
                put("heard", speaker.heard)
            }
            cutShort(current)
        }
        speaker.begin()
        stopRecognizer()
        val id = UUID.randomUUID().toString()
        val aloud = !typed || s.voiceOn
        val sent = live.send("user.message") {
            put("turnId", id)
            s.conversationId?.let { put("conversationId", it) }
            put("text", text)
            put("mode", if (typed) "text" else "voice")
            put("speak", aloud)
        }
        if (!sent) return notify("Not connected to your WebEdge Panel yet.")
        turnId = id
        turnDone = false
        _state.update {
            it.copy(
                hearing = "", confirm = null, phase = Phase.THINKING,
                messages = it.messages + Message(id = "$LOCAL$id", role = "USER", content = text),
            )
        }
    }

    /** What was not heard comes off the screen too, as it does from the history. */
    private fun cutShort(turn: String) {
        _state.update { st ->
            st.copy(messages = st.messages.map { if (it.id == REPLY + turn) it.copy(interrupted = true) else it })
        }
    }

    // ── Listening ──

    /** Puts the microphone in the state the conversation calls for. */
    private fun settle() {
        val nearby = s.nearby
        val wanted = s.connection == Connection.ONLINE && (s.voiceOn || (nearby != null && !nearby.paused))
        if (!wanted) {
            stopListening()
            waitForName()
            _state.update { it.copy(phase = if (speaker.speaking) Phase.SPEAKING else if (turnDone) Phase.IDLE else Phase.THINKING) }
            return
        }
        stopWaiting()
        _state.update { it.copy(waiting = false) }
        val phase = when {
            speaker.speaking -> Phase.SPEAKING
            !turnDone && s.confirm == null -> Phase.THINKING
            else -> Phase.LISTENING
        }
        _state.update { it.copy(phase = phase) }

        if (cloud) {
            if (nearby == null && !cloudOpen) {
                cloudOpen = true
                live.send("listen.start")
            }
            openMic()
        } else if (phase == Phase.LISTENING) {
            closeMic()
            startRecognizer()
        } else {
            stopRecognizer()
            // The device's recognizer cannot hear past the reply, so only listen for a voice over it.
            if (phase == Phase.SPEAKING && nearby == null) openMic() else closeMic()
        }
    }

    private fun stopListening() {
        stopRecognizer()
        closeMic()
        if (cloudOpen) live.send("listen.stop")
        cloudOpen = false
        _state.update { it.copy(hearing = "") }
    }

    private fun openMic() {
        if (mic?.isActive == true) return
        gate.reset()
        mic = scope.launch {
            microphone().catch { e ->
                if (e is CancellationException) throw e
                notify(e.message ?: "The microphone is not available.")
                endVoice()
            }.collect(::onMic)
        }
    }

    private fun closeMic() {
        mic?.cancel()
        mic = null
    }

    private fun onMic(frame: MicFrame) {
        if (cloud) {
            // In a room, the assistant's own voice must not be written down as somebody's.
            val mute = s.nearby != null && speaker.speaking
            live.sendAudio(if (mute) ByteArray(frame.samples.size * 2) else frame.toBytes())
            if (!speaker.speaking) _level.value = frame.level
        } else if (speaker.speaking && gate.hear(frame.level)) {
            talkedOver()
        }
        if (s.voiceOn && s.phase == Phase.LISTENING && now - lastWords > idleLimit) wentQuiet()
    }

    private fun startRecognizer() {
        if (recognizing || restart?.isActive == true) return
        recognizing = true
        recognizer.start(s.config.language, object : Recognizer.Listener {
            override fun onPartial(text: String) = heard(text)
            override fun onLevel(level: Float) {
                if (!speaker.speaking) _level.value = level
            }

            override fun onHeard(text: String) {
                recognizing = false
                if (text.isNotEmpty()) {
                    emptyInARow = 0
                    understood(text)
                } else {
                    emptyInARow++
                }
                if (s.voiceOn && now - lastWords > idleLimit) return wentQuiet()
                // Some recognizers give up at once when they are busy; do not spin on them.
                restart?.cancel()
                restart = scope.launch {
                    delay(if (emptyInARow > 5) 1_500 else 150)
                    restart = null
                    settle()
                }
            }

            override fun onProblem(message: String) {
                recognizing = false
                notify(message)
                if (s.nearby != null) stopNearby() else endVoice()
            }
        })
    }

    private fun stopRecognizer() {
        restart?.cancel()
        restart = null
        if (recognizing) recognizer.stop()
        recognizing = false
    }

    private fun wentQuiet() {
        endVoice()
        // Back to waiting for the name, which the screen and the notification already say.
        if (!s.waiting) notify("I stopped listening because it was quiet. Tap the microphone to carry on.")
    }

    /** Someone spoke over the assistant. While it waits for a yes, that is an answer and not a change of mind. */
    private fun talkedOver() {
        if (s.confirm == null) return interrupt()
        speaker.stop()
        settle()
    }

    /** Words still being recognized. */
    private fun heard(text: String) {
        if (text.isBlank()) return
        if (speaker.speaking) {
            if (s.nearby != null || !isInterruption(text, speaker.spoken) || !meant(text)) return
            talkedOver()
        }
        lastWords = now
        _state.update { it.copy(hearing = text) }
    }

    /** A finished sentence. */
    private fun understood(text: String) {
        _state.update { it.copy(hearing = "") }
        if (text.isBlank()) return
        if (s.nearby != null) {
            live.send("nearby.said") { put("text", text) }
            return
        }
        if (!s.voiceOn) return
        // Just after the assistant stops, the tail of its own voice can still arrive.
        if ((speaker.speaking || now - spokeUntil < ECHO_TAIL_MS) && isEcho(text, speaker.spoken)) return
        lastWords = now
        val question = s.confirm
        if (question != null) {
            spokenAnswer(text)?.let { return answer(question.callId, it) }
        }
        // Already obeyed when it was heard; it needs no reply.
        if (isStop(text)) return interrupt()
        if (!meant(text)) return
        say(text, typed = false)
    }

    /**
     * With music or a video playing, its words reach the microphone too, so
     * then only a sentence with the assistant's name in it is for the assistant.
     */
    private fun meant(text: String): Boolean {
        val needed = !speaker.speaking && host.otherSoundPlaying()
        _state.update { it.copy(nameNeeded = needed) }
        return !needed || mentions(text, s.config.names)
    }

    private fun onSpeechEnded() {
        spokeUntil = now
        if (turnDone) {
            turnId = null
            lastWords = now
        }
        _state.update { it.copy(nameNeeded = s.voiceOn && host.otherSoundPlaying()) }
        settle()
    }

    // ── Approval ──

    fun answer(callId: String, approved: Boolean) {
        if (s.confirm?.callId != callId) return
        _state.update { it.copy(confirm = null) }
        live.send("confirm.result") {
            put("callId", callId)
            put("approved", approved)
        }
        speaker.stop()
        settle()
    }

    // ── Nearby conversations ──

    /** Only after everyone present has agreed; the screen asks before calling this. */
    fun startNearby() {
        if (!usable()) return
        if (!s.config.nearby.enabled) return notify("Nearby conversations are switched off in your WebEdge Panel.")
        if (!host.mayListen()) return notify("Allow the microphone to use nearby conversations.")
        if (s.voiceOn) endVoice()
        interrupt()
        live.send("nearby.start") { put("consent", true) }
    }

    fun pauseNearby(paused: Boolean) {
        if (s.nearby == null) return
        // Here first: nothing more is recorded, whatever the network does.
        _state.update { it.copy(nearby = it.nearby?.copy(paused = paused), hearing = "") }
        if (paused) {
            speaker.stop()
            stopListening()
        }
        live.send(if (paused) "nearby.pause" else "nearby.resume")
        settle()
    }

    fun stopNearby() {
        if (s.nearby == null) return
        live.send("nearby.stop")
        closeNearby()
    }

    private fun closeNearby() {
        _state.update { it.copy(nearby = null) }
        speaker.stop()
        stopListening()
        settle()
    }

    private fun nearbyLines(change: (List<NearbyLine>) -> List<NearbyLine>) =
        _state.update { it.copy(nearby = it.nearby?.copy(lines = change(it.nearby.lines))) }

    // ── From the panel ──

    override fun onEvent(event: ServerEvent) {
        when (event) {
            is ServerEvent.Config -> {
                val engineChanged = !event.first && event.config.speechToText != s.config.speechToText
                _state.update { it.copy(config = event.config) }
                voices.configure(event.config.language, event.config.persona)
                if (event.first) sendHello()
                if (engineChanged) stopListening()
                if (!event.config.enabled && s.voiceOn) endVoice()
                settle()
                if (event.first && calling()) called()
            }
            is ServerEvent.Devices -> _state.update { it.copy(devices = event.devices, thisDeviceId = event.thisDeviceId) }

            is ServerEvent.TurnStarted -> {
                if (s.nearby != null) {
                    turnId = event.turnId
                    turnDone = false
                    speaker.begin()
                } else if (event.turnId == turnId) {
                    _state.update { it.copy(conversationId = event.conversationId ?: it.conversationId) }
                }
                settle()
            }
            is ServerEvent.TurnDelta -> if (event.turnId == turnId) append(event.turnId, event.text)
            is ServerEvent.TurnDone -> if (event.turnId == turnId) finished(event)
            is ServerEvent.Failed -> failed(event)
            is ServerEvent.Notice -> notify(event.message)

            is ServerEvent.Speak -> if (event.turnId == turnId) { speaker.say(event.index, event.text); settle() }
            is ServerEvent.AudioBegin -> if (event.turnId == turnId) { speaker.beginAudio(event.index, event.text, event.sampleRate); settle() }
            is ServerEvent.AudioEnd -> if (event.turnId == turnId) speaker.endAudio(event.index)

            is ServerEvent.ConfirmRequest -> if (event.turnId == turnId) {
                _state.update { it.copy(confirm = Confirm(event.callId, event.capability, event.summary)) }
                // Heard as well as shown: the person may not be looking.
                if (s.voiceOn) speaker.say(speaker.heard, "${event.summary}. Shall I?")
                settle()
            }
            is ServerEvent.ConfirmWithdrawn -> if (s.confirm?.callId == event.callId) {
                _state.update { it.copy(confirm = null) }
                settle()
            }
            is ServerEvent.Call -> perform(event.call)
            is ServerEvent.Waiting -> Unit

            is ServerEvent.ListenStopped -> {
                cloudOpen = false
                if (event.problem != null) notify(event.problem)
                if (s.nearby != null) stopNearby() else if (s.voiceOn) endVoice()
            }
            is ServerEvent.HeardPartial -> heard(event.text)
            is ServerEvent.HeardFinal -> understood(event.text)

            is ServerEvent.NearbyStarted -> {
                _state.update { it.copy(nearby = NearbyState(event.conversationId, cloud = event.cloud)) }
                // Said aloud, so that nobody in the room has to see the screen to know.
                speaker.begin()
                speaker.say(0, "I'm listening to this conversation now. Say ${s.config.assistantName} when you want me.")
                settle()
            }
            is ServerEvent.NearbyState -> Unit
            is ServerEvent.NearbySegment -> nearbyLines { it + NearbyLine(event.id, event.speaker, event.text) }
            is ServerEvent.NearbyMerged -> nearbyLines { lines -> lines.map { if (it.speaker == event.from) it.copy(speaker = event.to) else it } }
            is ServerEvent.NearbyStopped -> if (s.nearby?.conversationId == event.conversationId) closeNearby()

            is ServerEvent.MessageSaved -> saved(event.message)
            is ServerEvent.ConversationChanged -> Unit
            is ServerEvent.ConversationDeleted -> if (event.id == null || event.id == s.conversationId) newConversation()
        }
        _changes.update { it + if (event is ServerEvent.ConversationChanged || event is ServerEvent.ConversationDeleted) 1 else 0 }
    }

    /** Goes up whenever the saved history changes on any device. */
    private val _changes = MutableStateFlow(0)
    val historyChanges: StateFlow<Int> = _changes

    override fun onAudio(frame: AudioFrame) {
        if (turnId?.let(::turnHead) == frame.turnHead) speaker.audio(frame.index, frame.pcm)
    }

    private fun append(turn: String, text: String) {
        val id = REPLY + turn
        if (s.nearby != null) {
            nearbyLines { lines ->
                if (lines.any { it.id == id }) lines.map { if (it.id == id) it.copy(text = it.text + text) else it }
                else lines + NearbyLine(id, null, text.trimStart(), fromAssistant = true)
            }
            return
        }
        _state.update { st ->
            val existing = st.messages.any { it.id == id }
            st.copy(
                messages = if (existing) st.messages.map { if (it.id == id) it.copy(content = it.content + text) else it }
                else st.messages + Message(id = id, role = "ASSISTANT", content = text.trimStart()),
            )
        }
    }

    private fun finished(event: ServerEvent.TurnDone) {
        turnDone = true
        if (s.nearby == null && event.messageId != null) {
            _state.update { st ->
                st.copy(messages = st.messages.map { if (it.id == REPLY + event.turnId) it.copy(content = event.text) else it })
            }
        }
        if (!speaker.speaking) {
            turnId = null
            settle()
        }
    }

    private fun failed(event: ServerEvent.Failed) {
        notify(event.message)
        if (event.turnId != null && event.turnId != turnId) return
        if (event.turnId != null) {
            turnId = null
            turnDone = true
            _state.update { it.copy(confirm = null) }
        } else if (cloudOpen && event.code != "INVALID_REQUEST") {
            // Listening could not be opened; stay out rather than look as though it is.
            cloudOpen = false
            if (s.voiceOn) return endVoice()
        }
        settle()
    }

    /**
     * A message now in the history. Its own copy on screen has a temporary id;
     * one from another device in the same conversation is new here.
     */
    private fun saved(message: Message) {
        if (message.conversationId != s.conversationId) return
        _state.update { st ->
            if (st.messages.any { it.id == message.id }) {
                return@update st.copy(messages = st.messages.map { if (it.id == message.id) message else it })
            }
            val mine = st.messages.indexOfLast {
                (it.id.startsWith(LOCAL) || it.id.startsWith(REPLY)) && it.role == message.role && sameWords(it.content, message.content)
            }
            st.copy(
                messages = if (mine >= 0) st.messages.toMutableList().also { it[mine] = message.copy(interrupted = message.interrupted || it[mine].interrupted) }
                else st.messages + message,
            )
        }
    }

    private fun sameWords(a: String, b: String) = a.filterNot(Char::isWhitespace).let { x ->
        val y = b.filterNot(Char::isWhitespace)
        x == y || (y.isNotEmpty() && x.startsWith(y))
    }

    private fun perform(call: ToolCall) {
        scope.launch {
            val result = when {
                call.requestedBy != null && !host.allowRemote() ->
                    ActionResult(false, "This device does not accept requests from other devices. It can be allowed in the app's settings, under Devices.")
                else -> actions.run(call)
            }
            live.send("tool.result") {
                put("callId", call.callId)
                put("ok", result.ok)
                put("result", result.text.take(50_000))
            }
        }
    }

    // ── Notices ──

    fun notify(message: String) = _state.update { it.copy(notice = message) }
    fun clearNotice() = _state.update { it.copy(notice = null) }

    private companion object {
        /** A forgotten microphone turns itself off. */
        const val IDLE_LIMIT_MS = 180_000L
        /** Called by name it goes back to waiting sooner, since the name brings it back. */
        const val NAMED_IDLE_LIMIT_MS = 30_000L
        const val CALL_LIMIT_MS = 15_000L
        const val ECHO_TAIL_MS = 1_500L
        const val LOCAL = "local:"
        const val REPLY = "reply:"
    }
}

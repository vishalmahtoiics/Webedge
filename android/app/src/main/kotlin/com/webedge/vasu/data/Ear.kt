package com.webedge.vasu.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.Base64
import java.util.concurrent.TimeUnit

/** One person's part in what was just said. */
data class Heard(val speaker: String?, val text: String)

/**
 * Live transcription straight from the voice service: microphone audio out,
 * words back. The panel hands over an address that works once, so this device
 * never holds the key and the audio never passes through the panel.
 *
 * Everything is called on `scope`, and nothing after `onClosed` or `close`.
 */
class Ear(private val http: OkHttpClient, private val scope: CoroutineScope, private val listener: Listener, private val firstSpeaker: Int = 0) {
    interface Listener {
        fun onPartial(text: String)
        fun onHeard(said: List<Heard>)
        /** Two speakers turned out to be the same person. */
        fun onMerged(from: String, to: String)
        fun onClosed(problem: String?)
    }

    private var socket: WebSocket? = null
    private val pending = ArrayDeque<ByteArray>()
    private var pendingBytes = 0
    private var ready = false
    private var done = false
    private var diarizing = false

    /** One past the highest speaker number given out. */
    var nextSpeaker = firstSpeaker
        private set

    fun open(address: String) {
        if (done) return
        // OkHttp speaks of WebSockets as http; and nothing said may travel in the clear.
        if (!address.startsWith("wss://") && !address.startsWith("ws://127.0.0.1:")) return fail("The panel gave an address that is not secure.")
        diarizing = "diarize=true" in address
        val client = http.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(20, TimeUnit.SECONDS).build()
        socket = client.newWebSocket(Request.Builder().url(address).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                scope.launch { receive(text) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                scope.launch { fail(if (ready) null else UNREACHABLE) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scope.launch { fail(UNREACHABLE) }
            }
        })
    }

    /** 16-bit mono PCM at 16 kHz. */
    fun audio(chunk: ByteArray) {
        if (done) return
        if (ready) return send(chunk)
        pending += chunk
        pendingBytes += chunk.size
        while (pendingBytes > MAX_PENDING) pendingBytes -= pending.removeFirst().size
    }

    fun close() {
        done = true
        pending.clear()
        // Not a polite goodbye: whatever is still being recognized is not wanted.
        socket?.cancel()
        socket = null
    }

    fun fail(problem: String?) {
        if (done) return
        close()
        listener.onClosed(problem)
    }

    private fun send(chunk: ByteArray) {
        val open = socket ?: return
        // Late speech is worse than missing speech: let a slow network drop some.
        if (open.queueSize() > MAX_QUEUED) return
        open.send(
            buildJsonObject {
                put("message_type", "input_audio_chunk")
                put("audio_base_64", Base64.getEncoder().encodeToString(chunk))
                put("commit", false)
                put("sample_rate", 16_000)
            }.toString(),
        )
    }

    private fun receive(raw: String) {
        if (done) return
        val m = runCatching { AppJson.decodeFromString<Wire>(raw) }.getOrNull() ?: return
        val text = m.text?.trim().orEmpty()
        when (m.message_type) {
            "session_started" -> {
                ready = true
                pending.forEach(::send)
                pending.clear()
            }
            "partial_transcript" -> if (text.isNotEmpty()) listener.onPartial(text)
            // When diarizing, the same words follow with speakers attached.
            "committed_transcript" -> if (!diarizing && text.isNotEmpty()) listener.onHeard(listOf(Heard(null, text)))
            "diarized_transcript" -> bySpeaker(m).map { it.copy(speaker = renumber(it.speaker)) }.takeIf { it.isNotEmpty() }?.let(listener::onHeard)
            "speakers_merged" -> {
                val from = renumber(m.from_speaker_id)
                val to = renumber(m.to_speaker_id)
                if (from != null && to != null) listener.onMerged(from, to)
            }
            // Errors are the messages that carry `error`. A too-quiet stretch is reported as one and is not a failure.
            else -> if (m.error != null && m.message_type != "insufficient_audio_activity") fail(ERRORS[m.message_type] ?: "The voice service stopped listening.")
        }
    }

    private fun renumber(speaker: String?): String? {
        val number = speaker?.removePrefix("speaker_")?.toIntOrNull() ?: return speaker
        nextSpeaker = maxOf(nextSpeaker, firstSpeaker + number + 1)
        return "speaker_${firstSpeaker + number}"
    }

    private companion object {
        /** Audio held while the connection opens: five seconds, and no more. */
        const val MAX_PENDING = 16_000 * 2 * 5
        const val MAX_QUEUED = 256L * 1024
        const val UNREACHABLE = "The voice service couldn't be reached."
        val ERRORS = mapOf(
            "auth_error" to "The voice key was not accepted.",
            "quota_exceeded" to "The voice service credit has run out.",
            "rate_limited" to "The voice service is limiting requests.",
            "session_time_limit_exceeded" to "The listening session reached its time limit.",
        )
    }
}

@Suppress("PropertyName")
@Serializable
internal class Wire(
    val message_type: String = "",
    val text: String? = null,
    val error: String? = null,
    val words: List<WireWord> = emptyList(),
    val from_speaker_id: String? = null,
    val to_speaker_id: String? = null,
)

@Suppress("PropertyName")
@Serializable
internal class WireWord(val text: String = "", val type: String? = null, val speaker_id: String? = null)

internal fun bySpeaker(message: Wire): List<Heard> {
    if (message.words.isEmpty()) return listOfNotNull(message.text?.trim()?.takeIf { it.isNotEmpty() }?.let { Heard(null, it) })
    // Spacing arrives either as entries of its own or not at all.
    val spaced = message.words.any { it.type == "spacing" }
    val out = mutableListOf<Heard>()
    for (word in message.words) {
        val last = out.lastOrNull()
        if (last != null && (word.type == "spacing" || last.speaker == word.speaker_id)) {
            out[out.lastIndex] = last.copy(text = last.text + (if (spaced) "" else " ") + word.text)
        } else {
            out += Heard(word.speaker_id, word.text)
        }
    }
    return out.map { it.copy(text = it.text.replace(Regex("\\s+"), " ").trim()) }.filter { it.text.isNotEmpty() }
}

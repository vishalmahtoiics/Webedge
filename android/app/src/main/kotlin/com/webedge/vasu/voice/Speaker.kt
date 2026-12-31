package com.webedge.vasu.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import com.webedge.vasu.data.Persona
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import kotlin.coroutines.resume

/** Says one piece, returning when it has been heard to the end. Cancelling stops it at once. */
interface Voices {
    suspend fun say(text: String, onLevel: (Float) -> Unit)
    suspend fun play(pcm: Channel<ByteArray>, sampleRate: Int, onStart: () -> Unit, onLevel: (Float) -> Unit)
    fun configure(language: String?, persona: Persona?)
    fun focus(take: Boolean)
}

/**
 * Speaks a reply piece by piece, in order, and knows which piece is being heard.
 *
 * `scope` is the main thread, so nothing here needs a lock.
 */
class Speaker(
    private val scope: CoroutineScope,
    private val voices: Voices,
    private val onLevel: (Float) -> Unit,
    /** Everything given so far has been said. */
    private val onIdle: () -> Unit,
) {
    private sealed interface Piece { val index: Int; val text: String }
    private class Say(override val index: Int, override val text: String) : Piece
    private class Play(override val index: Int, override val text: String, val rate: Int, val pcm: Channel<ByteArray>) : Piece

    private val waiting = ArrayDeque<Piece>()
    private val streams = mutableMapOf<Int, Channel<ByteArray>>()
    private var worker: Job? = null

    /** The last sentence that started playing; -1 when none has. */
    var heard = -1
        private set
    /** Recent words from this reply, to tell its echo from a person. */
    var spoken = ""
        private set
    val speaking get() = worker?.isActive == true

    /** Forgets the last reply. */
    fun begin() {
        stop()
        heard = -1
        spoken = ""
    }

    fun say(index: Int, text: String) = add(Say(index, text))

    fun beginAudio(index: Int, text: String, sampleRate: Int) {
        val pcm = Channel<ByteArray>(Channel.UNLIMITED)
        streams[index] = pcm
        add(Play(index, text, sampleRate, pcm))
    }

    fun audio(index: Int, pcm: ByteArray) {
        streams[index]?.trySend(pcm)
    }

    fun endAudio(index: Int) {
        streams.remove(index)?.close()
    }

    /** Silence now, mid-word. */
    fun stop() {
        worker?.cancel()
        worker = null
        waiting.clear()
        streams.values.forEach { it.close() }
        streams.clear()
        onLevel(0f)
    }

    private fun add(piece: Piece) {
        waiting += piece
        if (speaking) return
        worker = scope.launch {
            voices.focus(true)
            try {
                while (true) {
                    val next = waiting.removeFirstOrNull() ?: break
                    val started = {
                        heard = maxOf(heard, next.index)
                        spoken = (spoken + " " + next.text).takeLast(600)
                    }
                    when (next) {
                        is Say -> { started(); voices.say(next.text, onLevel) }
                        is Play -> voices.play(next.pcm, next.rate, started, onLevel)
                    }
                }
            } finally {
                voices.focus(false)
            }
            onLevel(0f)
            worker = null
            onIdle()
        }
    }
}

/** Android's text-to-speech for `say`, and an audio track for streamed speech. */
class AndroidVoices(private val context: Context, private val onProblem: (String) -> Unit) : Voices {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build()

    private var tts: TextToSpeech? = null
    private var ready = CompletableDeferred<Boolean>()
    private var language: String? = null
    private var persona: Persona? = null
    private var utterance = 0
    private var focusHolders = 0

    /** Counted, because one reply can begin before the last has let go. */
    override fun focus(take: Boolean) {
        focusHolders += if (take) 1 else -1
        if (take && focusHolders == 1) audio.requestAudioFocus(focusRequest)
        if (!take && focusHolders == 0) audio.abandonAudioFocusRequest(focusRequest)
    }

    override fun configure(language: String?, persona: Persona?) {
        this.language = language
        this.persona = persona
    }

    override suspend fun say(text: String, onLevel: (Float) -> Unit) {
        val engine = engine() ?: return onProblem("This device has no working text-to-speech voice, so replies are silent. Install “Speech Recognition & Synthesis from Google”.")
        val hindi = text.any { it in '\u0900'..'\u097F' }
        val locale = if (hindi) Locale.forLanguageTag("hi-IN") else Locale.forLanguageTag(language ?: "en-IN")
        if (engine.setLanguage(locale) < TextToSpeech.LANG_AVAILABLE) engine.setLanguage(Locale.getDefault())
        pickVoice(engine, locale)?.let { engine.voice = it }
        engine.setSpeechRate(persona?.speed ?: 1f)
        engine.setPitch(persona?.pitch ?: 1f)

        // The engine reports no loudness, so the orb moves to a stand-in rhythm.
        val pulse = CoroutineScope(currentCoroutineContext()).launch {
            var t = 0.0
            while (isActive) {
                onLevel((0.42 + 0.22 * kotlin.math.sin(t * 7.1) + 0.14 * kotlin.math.sin(t * 12.7)).toFloat())
                t += 0.05
                delay(50)
            }
        }
        try {
            suspendCancellableCoroutine { waiting ->
                val id = "u${++utterance}"
                fun finish(done: String?) {
                    if (done == id && waiting.isActive) waiting.resume(Unit)
                }
                engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) = Unit
                    override fun onDone(utteranceId: String?) = finish(utteranceId)
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) = finish(utteranceId)
                    override fun onStop(utteranceId: String?, interrupted: Boolean) = finish(utteranceId)
                })
                waiting.invokeOnCancellation { engine.stop() }
                if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), id) != TextToSpeech.SUCCESS) finish(id)
            }
        } finally {
            pulse.cancel()
        }
    }

    private suspend fun engine(): TextToSpeech? {
        if (tts == null) {
            val started = ready
            tts = TextToSpeech(context) { status -> started.complete(status == TextToSpeech.SUCCESS) }.apply { setAudioAttributes(attributes) }
        }
        if (withTimeoutOrNull(6_000) { ready.await() } == true) return tts
        // Leave room for a later try, after an engine has been installed.
        tts?.shutdown()
        tts = null
        ready = CompletableDeferred()
        return null
    }

    /**
     * Android does not say whether a voice is female or male. Google's engine
     * puts a code in the name, and these are the ones known for English and
     * Hindi; on any other engine its default voice is used.
     */
    private fun pickVoice(engine: TextToSpeech, locale: Locale): Voice? {
        val wanted = persona?.voiceGender ?: return null
        val codes = when (wanted) {
            "FEMALE" -> listOf("ena", "enc", "hia", "hic", "cfn", "sfg", "tpf", "iob")
            "MALE" -> listOf("end", "ene", "hid", "hie", "iom", "tpd", "iol")
            else -> return null
        }
        val offered = runCatching { engine.voices }.getOrNull().orEmpty()
            .filter { it.locale.language == locale.language && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features }
            .sortedWith(compareByDescending<Voice> { it.locale.country == locale.country }.thenByDescending { it.quality })
        return codes.firstNotNullOfOrNull { code -> offered.firstOrNull { "-x-$code-" in it.name } }
            ?: offered.firstOrNull { "#$wanted".lowercase() in it.name.lowercase() }
    }

    override suspend fun play(pcm: Channel<ByteArray>, sampleRate: Int, onStart: () -> Unit, onLevel: (Float) -> Unit) {
        // Wait for sound before opening the track, so a slow start is silence and not a click.
        val first = pcm.receiveCatching().getOrNull() ?: return
        val least = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val track = AudioTrack.Builder()
            .setAudioAttributes(attributes)
            .setAudioFormat(
                AudioFormat.Builder().setSampleRate(sampleRate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
            )
            .setBufferSizeInBytes(maxOf(least, sampleRate / 5 * 2))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
        try {
            track.play()
            onStart()
            var written = 0L
            var odd: Byte? = null
            suspend fun write(chunk: ByteArray) {
                // A chunk can end halfway through a sample; carry that byte over.
                val whole = odd?.let { byteArrayOf(it) + chunk } ?: chunk
                val usable = whole.size and 1.inv()
                odd = if (usable < whole.size) whole.last() else null
                var at = 0
                while (at < usable) {
                    val size = minOf(sampleRate / 25 * 2, usable - at)
                    val samples = ShortArray(size / 2).also { ByteBuffer.wrap(whole, at, size).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
                    onLevel(loudness(samples))
                    val done = withContext(Dispatchers.IO) { track.write(whole, at, size) }
                    if (done <= 0) return
                    at += done
                    written += done / 2
                }
            }
            write(first)
            for (chunk in pcm) write(chunk)

            // Silence behind the last word pushes it out of the buffer, however short the sentence was.
            val end = written
            write(ByteArray(track.bufferSizeInFrames * 2))
            withTimeoutOrNull(2_000) {
                while ((track.playbackHeadPosition.toLong() and 0xffffffffL) < end) delay(15)
            }
        } finally {
            withContext(NonCancellable) {
                runCatching { track.pause(); track.flush() }
                track.release()
            }
        }
    }
}

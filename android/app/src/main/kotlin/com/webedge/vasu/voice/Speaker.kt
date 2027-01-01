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
import kotlinx.coroutines.SupervisorJob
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
    /** A short sound that says it is listening now. */
    fun chime()
}

/** One of the device's own voices. `male` is null when nothing says which it is. */
data class DeviceVoice(val name: String, val hindi: Boolean, val label: String, val male: Boolean?)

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

private val MALE = setOf("end", "ene", "hid", "hie", "iom", "iol", "tpd")
private val FEMALE = setOf("ena", "enc", "hia", "hic", "cfn", "sfg", "tpf", "iob")

/**
 * Android does not say whether a voice is a man's or a woman's. Google's engine
 * puts a code in the name, and these are the ones known for Hindi and English.
 */
fun isMale(voice: String): Boolean? {
    val name = voice.lowercase()
    val code = Regex("-x-([a-z]+)-").find(name)?.groupValues?.get(1)
    return when {
        code in MALE -> true
        code in FEMALE -> false
        "female" in name -> false
        "male" in name -> true
        else -> null
    }
}

/** Android's text-to-speech for `say`, and an audio track for streamed speech. */
class AndroidVoices(
    private val context: Context,
    /** The voice the owner chose for Hindi, or for anything else. */
    private val chosen: (hindi: Boolean) -> String?,
    private val onProblem: (String) -> Unit,
) : Voices {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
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

    override suspend fun say(text: String, onLevel: (Float) -> Unit) = say(text, null, onLevel)

    /** `with` is a voice to try out, whatever is chosen. */
    suspend fun say(text: String, with: DeviceVoice?, onLevel: (Float) -> Unit) {
        val engine = engine() ?: return onProblem("This device has no working text-to-speech voice, so replies are silent. Install “Speech Recognition & Synthesis from Google”.")
        val hindi = with?.hindi ?: text.any { it in '\u0900'..'\u097F' }
        val locale = if (hindi) Locale.forLanguageTag("hi-IN") else Locale.forLanguageTag(language ?: "en-IN")
        if (engine.setLanguage(locale) < TextToSpeech.LANG_AVAILABLE) engine.setLanguage(Locale.getDefault())
        val voice = pickVoice(engine, locale, hindi, with?.name)
        voice?.let { engine.voice = it }
        engine.setSpeechRate(persona?.speed ?: 1f)
        // Better a deepened voice than a woman's for someone who is a man.
        val deepen = persona?.voiceGender == "MALE" && voice == null
        engine.setPitch((persona?.pitch ?: 1f) * if (deepen) 0.82f else 1f)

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

    private fun installed(engine: TextToSpeech, language: String) = runCatching { engine.voices }.getOrNull().orEmpty()
        .filter { it.locale.language == language && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features }

    /** The owner's choice, or the best one for the personality; null leaves the engine's default. */
    private fun pickVoice(engine: TextToSpeech, locale: Locale, hindi: Boolean, name: String?): Voice? {
        val offered = installed(engine, locale.language)
        offered.firstOrNull { it.name == (name ?: chosen(hindi)) }?.let { return it }
        val male = when (persona?.voiceGender) { "MALE" -> true; "FEMALE" -> false; else -> return null }
        return offered.filter { isMale(it.name) == male }.maxWithOrNull(
            compareBy<Voice> { it.locale.country == locale.country }.thenBy { it.quality }.thenBy { !it.isNetworkConnectionRequired }.thenByDescending { it.name },
        )
    }

    /** Hindi and Indian English voices on this device, for the owner to choose from; men first. */
    suspend fun choices(): List<DeviceVoice> {
        val engine = engine() ?: return emptyList()
        return listOf(true, false).flatMap { hindi ->
            val all = installed(engine, if (hindi) "hi" else "en")
            val counts = mutableMapOf<Boolean?, Int>()
            all.filter { it.locale.country == "IN" }.ifEmpty { all }
                .sortedWith(compareBy<Voice> { when (isMale(it.name)) { true -> 0; null -> 1; false -> 2 } }.thenByDescending { it.quality }.thenBy { it.name })
                .map {
                    val male = isMale(it.name)
                    val number = counts.merge(male, 1, Int::plus)
                    val kind = when (male) { true -> "Male"; false -> "Female"; null -> "Voice" }
                    DeviceVoice(it.name, hindi, "$kind $number" + if (it.isNetworkConnectionRequired) ", needs internet" else "", male)
                }
        }
    }

    override fun chime() {
        scope.launch {
            val rate = 24_000
            val notes = listOf(660.0, 990.0)
            val each = rate / 11
            val pcm = ByteBuffer.allocate(notes.size * each * 2).order(ByteOrder.LITTLE_ENDIAN)
            for (note in notes) for (i in 0 until each) {
                val fade = kotlin.math.sin(Math.PI * i / each)
                pcm.putShort((kotlin.math.sin(2 * Math.PI * note * i / rate) * fade * 7_000).toInt().toShort())
            }
            val sound = Channel<ByteArray>(1).apply { trySend(pcm.array()); close() }
            play(sound, rate, {}, {})
        }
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

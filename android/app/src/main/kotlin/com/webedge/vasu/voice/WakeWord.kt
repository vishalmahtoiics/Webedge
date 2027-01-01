package com.webedge.vasu.voice

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.media.MediaRecorder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import java.nio.FloatBuffer
import kotlin.math.max
import kotlin.math.min

/**
 * How sure it must be that it heard a phrase (`sure`), and that the voice was
 * the owner's (`alike`). Measured on recordings the models had not seen; see android/wake.
 */
enum class Wakes(val label: String, val sure: Float, val alike: Float) {
    EASILY("Easily", 0.35f, 0.38f), NORMALLY("Normally", 0.5f, 0.44f), STRICTLY("Strictly", 0.8f, 0.52f);

    /** Somebody who is always heard faintly gets a lower bar: their voice has to match as well. */
    fun sureFor(print: VoicePrint?): Float = if (print == null || this == STRICTLY) sure else min(sure, max(0.2f, print.sure))
}

/** What wakes it. The name alone does not. */
val WAKE_PHRASES = listOf("Vasu suno", "Hey Vasu")

/** The names the wake model knows. It was trained on "Vasu", so another name cannot wake it. */
fun wakes(names: List<String>): Boolean = mentions(names.joinToString(" "), listOf("Vasu", "वासु"))

/**
 * Hears "Vasu suno" and "Hey Vasu" in a stream of 16 kHz sound, on the device alone.
 *
 * Sound becomes a mel spectrogram, that becomes speech features (both by
 * openWakeWord's Apache-2.0 models), and a small network of our own decides
 * whether the last second or so of features was a phrase. `isOwner` is then
 * given the sound of it, and has the last word. See docs/assistant.md.
 */
class WakeWord(mel: ByteArray, features: ByteArray, phrase: ByteArray, private val sure: () -> Float = { Wakes.NORMALLY.sure }, private val isOwner: (ShortArray) -> Boolean = { true }) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val sessions = listOf(mel, features, phrase).map { model ->
        OrtSession.SessionOptions().use { options ->
            // It runs all day: one thread, and no spinning while it waits for the next sound.
            options.setIntraOpNumThreads(1)
            options.setInterOpNumThreads(1)
            options.addConfigEntry("session.intra_op.allow_spinning", "0")
            env.createSession(model, options)
        }
    }

    private val sound = FloatArray(STEP + OVERLAP)
    private var fresh = 0
    /** The last two seconds, for the voice. */
    private val heard = ShortArray(Microphone.RATE * 2)
    private val spectrum = FloatArray(MEL_FRAMES * MEL_BANDS)
    private val recent = FloatArray(WINDOW * FEATURES)
    /** Until this many steps have been heard, the buffers still hold made-up silence. */
    private var warmUp = 0
    private var streak = 0
    private var rest = 0

    /** How sure the last step was, 0..1. */
    var score = 0f
        private set

    /** Takes the next sound and says whether a phrase has just been completed. */
    fun hear(samples: ShortArray): Boolean {
        var woken = false
        for (sample in samples) {
            sound[OVERLAP + fresh++] = sample.toFloat()
            if (fresh == STEP) {
                heard.copyInto(heard, 0, STEP)
                for (i in 0 until STEP) heard[heard.size - STEP + i] = sound[OVERLAP + i].toInt().toShort()
                woken = step() || woken
                sound.copyInto(sound, 0, STEP, STEP + OVERLAP)
                fresh = 0
            }
        }
        return woken
    }

    fun latest(): ShortArray = heard.copyOf()

    private fun step(): Boolean {
        val bands = run(sessions[0], sound, longArrayOf(1, sound.size.toLong()))
        push(spectrum, FloatArray(bands.size) { bands[it] / 10 + 2 })
        push(recent, run(sessions[1], spectrum, longArrayOf(1, MEL_FRAMES.toLong(), MEL_BANDS.toLong(), 1)))
        score = run(sessions[2], recent, longArrayOf(1, recent.size.toLong()))[0]
        if (warmUp < MEL_FRAMES / 8 + WINDOW) {
            warmUp++
            return false
        }
        if (rest > 0) rest--
        streak = if (score >= sure()) streak + 1 else 0
        if (streak < IN_A_ROW || rest > 0) return false
        // The phrase may not be quite over yet, so a voice that does not match gets another look.
        val owner = isOwner(latest())
        if (owner || streak >= IN_A_ROW + LOOKS) rest = REST
        return owner
    }

    private fun push(into: FloatArray, new: FloatArray) {
        into.copyInto(into, 0, new.size, into.size)
        new.copyInto(into, into.size - new.size)
    }

    private fun run(session: OrtSession, input: FloatArray, shape: LongArray): FloatArray =
        OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape).use { tensor ->
            session.run(mapOf(session.inputNames.first() to tensor)).use { result ->
                val out = (result[0] as OnnxTensor).floatBuffer
                FloatArray(out.remaining()).also(out::get)
            }
        }

    override fun close() = sessions.forEach { it.close() }

    companion object {
        /** 80 ms of sound a step, with what the spectrum needs from the step before. */
        private const val STEP = 1280
        private const val OVERLAP = 480
        private const val MEL_FRAMES = 76
        private const val MEL_BANDS = 32
        private const val FEATURES = 96
        private const val WINDOW = 10
        private const val IN_A_ROW = 2
        private const val LOOKS = 2
        private const val REST = 12

        fun open(context: Context, isOwner: (ShortArray) -> Boolean = { true }, sure: () -> Float): WakeWord {
            fun asset(name: String) = context.assets.open("wake/$name.onnx").use { it.readBytes() }
            return WakeWord(asset("melspectrogram"), asset("embedding"), asset("vasu"), sure, isOwner)
        }

        /**
         * Gives a value each time a phrase is said, for as long as it is collected: by the
         * owner of `print`, or by anyone while there is none. Nothing it hears is kept or sent.
         */
        fun listen(context: Context, wakes: () -> Wakes, print: () -> VoicePrint?): Flow<Unit> = flow {
            val voices = lazy { Voiceprints.open(context) }
            fun isOwner(said: ShortArray): Boolean {
                val owner = print() ?: return true
                return voices.value.of(said)?.let { alike(it, owner.voice) >= wakes().alike } == true
            }
            try {
                open(context, ::isOwner) { wakes().sureFor(print()) }.use { word ->
                    Microphone.frames(MediaRecorder.AudioSource.VOICE_RECOGNITION).collect { if (word.hear(it.samples)) emit(Unit) }
                }
            } finally {
                if (voices.isInitialized()) voices.value.close()
            }
        }.flowOn(Dispatchers.Default)
    }
}

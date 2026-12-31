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

/** How sure it must be that it heard the name. Measured on recordings the model had not seen; see android/wake. */
enum class Wakes(val label: String, val sure: Float) { EASILY("Easily", 0.35f), NORMALLY("Normally", 0.5f), STRICTLY("Strictly", 0.8f) }

/** The names the wake model knows. It was trained on this one word, so another name cannot wake it. */
fun wakes(names: List<String>): Boolean = mentions(names.joinToString(" "), listOf("Vasu", "वासु"))

/**
 * Hears one word, "Vasu", in a stream of 16 kHz sound, on the device alone.
 *
 * Sound becomes a mel spectrogram, that becomes speech features (both by
 * openWakeWord's Apache-2.0 models), and a small network of our own decides
 * whether the last second or so of features was the name. See docs/assistant.md.
 */
class WakeWord(mel: ByteArray, features: ByteArray, name: ByteArray, private val wakes: () -> Wakes = { Wakes.NORMALLY }) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val sessions = listOf(mel, features, name).map { model ->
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
    private val spectrum = FloatArray(MEL_FRAMES * MEL_BANDS)
    private val recent = FloatArray(WINDOW * FEATURES)
    /** Until this many steps have been heard, the buffers still hold made-up silence. */
    private var warmUp = 0
    private var streak = 0
    private var rest = 0

    /** How sure the last step was, 0..1. */
    var score = 0f
        private set

    /** Takes the next sound and says whether the name has just been completed. */
    fun hear(samples: ShortArray): Boolean {
        var heard = false
        for (sample in samples) {
            sound[OVERLAP + fresh++] = sample.toFloat()
            if (fresh == STEP) {
                heard = step() || heard
                sound.copyInto(sound, 0, STEP, STEP + OVERLAP)
                fresh = 0
            }
        }
        return heard
    }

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
        streak = if (score >= wakes().sure) streak + 1 else 0
        if (streak < IN_A_ROW || rest > 0) return false
        rest = REST
        return true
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
        private const val WINDOW = 8
        private const val IN_A_ROW = 2
        private const val REST = 12

        /** Gives a value each time the name is said, for as long as it is collected. Nothing it hears is kept or sent. */
        fun listen(context: Context, wakes: () -> Wakes): Flow<Unit> = flow {
            fun asset(name: String) = context.assets.open("wake/$name.onnx").use { it.readBytes() }
            WakeWord(asset("melspectrogram"), asset("embedding"), asset("vasu"), wakes).use { word ->
                Microphone.frames(MediaRecorder.AudioSource.VOICE_RECOGNITION).collect { if (word.hear(it.samples)) emit(Unit) }
            }
        }.flowOn(Dispatchers.Default)
    }
}

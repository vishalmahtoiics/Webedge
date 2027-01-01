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
import kotlinx.coroutines.flow.transformWhile
import java.io.File
import java.nio.ByteBuffer
import java.nio.FloatBuffer
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * What the owner's voice is like: a list of numbers that no sound can be made
 * from. `sure` is how clearly the wake model hears this person's phrases.
 */
class VoicePrint(val voice: FloatArray, val sure: Float) {
    fun toBytes(): ByteArray = ByteBuffer.allocate(4 + voice.size * 4).putFloat(sure).apply { voice.forEach(::putFloat) }.array()

    companion object {
        fun of(bytes: ByteArray): VoicePrint? {
            if (bytes.size != 4 + Voiceprints.SIZE * 4) return null
            val b = ByteBuffer.wrap(bytes)
            val sure = b.getFloat()
            return VoicePrint(FloatArray(Voiceprints.SIZE) { b.getFloat() }, sure)
        }
    }
}

/** Keeps the voice print in a private file that Android leaves out of backups. It never leaves the device. */
class VoicePrintFile(context: Context) {
    private val file = File(context.noBackupFilesDir, "voiceprint")
    @Volatile
    var print: VoicePrint? = runCatching { VoicePrint.of(file.readBytes()) }.getOrNull()
        private set

    fun save(new: VoicePrint?) {
        if (new == null) file.delete() else file.writeBytes(new.toBytes())
        print = new
    }
}

/** Turns speech into a voice print, with 3D-Speaker's CAM++ model (Apache-2.0). See android/wake. */
class Voiceprints(model: ByteArray) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(2)
        options.addConfigEntry("session.intra_op.allow_spinning", "0")
        env.createSession(model, options)
    }

    fun of(samples: ShortArray): FloatArray? {
        val speech = speechPart(samples)
        if (speech.size < LEAST) return null
        val bands = FilterBank.of(speech)
        return OnnxTensor.createTensor(env, FloatBuffer.wrap(bands), longArrayOf(1, bands.size.toLong() / FilterBank.BANDS, FilterBank.BANDS.toLong())).use { tensor ->
            session.run(mapOf(session.inputNames.first() to tensor)).use { result ->
                val out = (result[0] as OnnxTensor).floatBuffer
                unit(FloatArray(out.remaining()).also(out::get))
            }
        }
    }

    override fun close() = session.close()

    companion object {
        const val SIZE = 192
        /** Under half a second there is too little voice to tell people apart. */
        private const val LEAST = Microphone.RATE / 2

        fun open(context: Context) = Voiceprints(context.assets.open("wake/voice.onnx").use { it.readBytes() })
    }
}

/** 1 for the same voice, around 0 for two people's. Both of length 1. */
fun alike(a: FloatArray, b: FloatArray): Float {
    var sum = 0f
    for (i in a.indices) sum += a[i] * b[i]
    return sum
}

private fun unit(v: FloatArray): FloatArray {
    val length = sqrt(alike(v, v)).coerceAtLeast(1e-6f)
    return FloatArray(v.size) { v[it] / length }
}

internal fun average(voices: List<FloatArray>) = unit(FloatArray(voices[0].size) { i -> voices.sumOf { it[i].toDouble() }.toFloat() })

/** The last thing said in `samples`, back to the pause before it: what came earlier may be another person. */
internal fun speechPart(samples: ShortArray): ShortArray {
    val step = 160
    val loud = FloatArray(samples.size / step) { i ->
        var sum = 0.0
        for (k in i * step until (i + 1) * step) sum += samples[k].toDouble() * samples[k]
        sqrt(sum / step).toFloat()
    }
    val least = 0.12f * (loud.maxOrNull() ?: return samples)
    val end = loud.indexOfLast { it >= least }
    var start = end
    var i = end
    while (i >= 0 && start - i < 25 && end - i < 160) {
        if (loud[i] >= least) start = i
        i--
    }
    return samples.copyOfRange(max(0, (start - 2) * step), min(samples.size, (end + 3) * step))
}

/** The sound picture the voice model was trained on: Kaldi's 80 log mel bands every 10 ms, each with its mean taken off. */
internal object FilterBank {
    const val BANDS = 80
    private const val FRAME = 400
    private const val STEP = 160
    private const val FFT = 512
    private val window = DoubleArray(FRAME) { (0.5 - 0.5 * cos(2 * Math.PI * it / (FRAME - 1))).pow(0.85) }
    private val weights = run {
        fun mel(f: Double) = 1127 * ln(1 + f / 700)
        val low = mel(20.0)
        val width = (mel(8000.0) - low) / (BANDS + 1)
        Array(BANDS) { b ->
            DoubleArray(FFT / 2) { k ->
                val at = (mel(k * 16000.0 / FFT) - low) / width - b
                max(0.0, min(at, 2 - at))
            }
        }
    }

    fun of(samples: ShortArray): FloatArray {
        val frames = (samples.size - FRAME) / STEP + 1
        val out = FloatArray(frames * BANDS)
        val re = DoubleArray(FFT)
        val im = DoubleArray(FFT)
        for (t in 0 until frames) {
            re.fill(0.0)
            im.fill(0.0)
            var mean = 0.0
            for (i in 0 until FRAME) mean += samples[t * STEP + i] / 32768.0
            mean /= FRAME
            for (i in FRAME - 1 downTo 0) {
                val here = samples[t * STEP + i] / 32768.0 - mean
                val before = samples[t * STEP + max(0, i - 1)] / 32768.0 - mean
                re[i] = (here - 0.97 * before) * window[i]
            }
            fft(re, im)
            for (b in 0 until BANDS) {
                var sum = 0.0
                for (k in 0 until FFT / 2) if (weights[b][k] > 0) sum += weights[b][k] * (re[k] * re[k] + im[k] * im[k])
                out[t * BANDS + b] = ln(max(sum, 1.1920929e-7)).toFloat()
            }
        }
        for (b in 0 until BANDS) {
            var mean = 0.0
            for (t in 0 until frames) mean += out[t * BANDS + b]
            for (t in 0 until frames) out[t * BANDS + b] -= (mean / frames).toFloat()
        }
        return out
    }

    private fun fft(re: DoubleArray, im: DoubleArray) {
        var j = 0
        for (i in 1 until FFT) {
            var bit = FFT shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            if (i < j) {
                re[i] = re[j].also { re[j] = re[i] }
                im[i] = im[j].also { im[j] = im[i] }
            }
        }
        var size = 2
        while (size <= FFT) {
            val half = size / 2
            for (k in 0 until half) {
                val wr = cos(2 * Math.PI * k / size)
                val wi = -sin(2 * Math.PI * k / size)
                for (a in k until FFT step size) {
                    val b = a + half
                    val xr = re[b] * wr - im[b] * wi
                    val xi = re[b] * wi + im[b] * wr
                    re[b] = re[a] - xr
                    im[b] = im[a] - xi
                    re[a] += xr
                    im[a] += xi
                }
            }
            size *= 2
        }
    }
}

/** Where teaching has got to. `print` is there once it has heard enough. */
data class Lesson(val heard: Int, val problem: Problem? = null, val print: VoicePrint? = null) {
    enum class Problem { NOTHING_HEARD, SOUNDED_DIFFERENT }

    /** What to say next: both phrases, each from nearby and from further away. */
    val phrase get() = WAKE_PHRASES[heard / (TIMES / 2) % 2]
    val fromFurtherAway get() = heard % (TIMES / 2) == TIMES / 2 - 1

    companion object {
        const val TIMES = 6
    }
}

/** Learns a voice from the wake phrases said a few times. Keeps the sound only until its numbers are made. */
class Teacher(private val word: WakeWord, private val voiceOf: (ShortArray) -> FloatArray?) {
    private val said = mutableListOf<Pair<FloatArray, Float>>()
    private var sure = 0f
    private var after = 0
    private var quiet = 0

    /** Takes the next sound; gives the lesson when it has changed. */
    fun hear(samples: ShortArray): Lesson? {
        if (word.hear(samples) && after == 0) {
            after = AFTER
            sure = 0f
        }
        if (after == 0) {
            if (++quiet < PATIENCE) return null
            quiet = 0
            return Lesson(said.size, Lesson.Problem.NOTHING_HEARD)
        }
        sure = max(sure, word.score)
        if (--after > 0) return null
        quiet = 0
        said += (voiceOf(word.latest()) ?: return Lesson(said.size, Lesson.Problem.NOTHING_HEARD)) to sure
        // One that is unlike the others was somebody else, or a noise.
        if (said.size >= 4) {
            val odd = said.minBy { one -> alike(one.first, average(said.filter { it !== one }.map { it.first })) }
            if (alike(odd.first, average(said.filter { it !== odd }.map { it.first })) < SAME) {
                said -= odd
                return Lesson(said.size, Lesson.Problem.SOUNDED_DIFFERENT)
            }
        }
        if (said.size < Lesson.TIMES) return Lesson(said.size)
        // A little under how clearly the second weakest was heard, so that one mumble does not set it.
        return Lesson(said.size, print = VoicePrint(average(said.map { it.first }), said.map { it.second }.sorted()[1] * 0.7f))
    }

    companion object {
        /** Lower than for waking: here the person is known to be saying it. */
        const val SURE = 0.15f
        private const val SAME = 0.28f
        // In frames of 40 ms.
        private const val AFTER = 6
        private const val PATIENCE = 250

        fun lessons(context: Context): Flow<Lesson> = flow {
            Voiceprints.open(context).use { voices ->
                WakeWord.open(context) { SURE }.use { word ->
                    val teacher = Teacher(word, voices::of)
                    Microphone.frames(MediaRecorder.AudioSource.VOICE_RECOGNITION).collect { frame -> teacher.hear(frame.samples)?.let { emit(it) } }
                }
            }
        }.transformWhile { emit(it); it.print == null }.flowOn(Dispatchers.Default)
    }
}

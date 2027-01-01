package com.webedge.vasu

import com.webedge.vasu.voice.Lesson
import com.webedge.vasu.voice.Teacher
import com.webedge.vasu.voice.VoicePrint
import com.webedge.vasu.voice.Voiceprints
import com.webedge.vasu.voice.WakeWord
import com.webedge.vasu.voice.Wakes
import com.webedge.vasu.voice.alike
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The shipped models, run on sound: the app must hear what the training measured. */
class WakeWordTest {
    private fun model(name: String) = File("src/main/assets/wake/$name.onnx").readBytes()

    private fun sound(name: String): ShortArray {
        val wav = javaClass.getResourceAsStream("/wake/$name.wav")!!.readBytes()
        return ShortArray((wav.size - 44) / 2).also { ByteBuffer.wrap(wav, 44, wav.size - 44).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
    }

    /** As the microphone gives it, in frames of 40 ms, after two seconds of an empty room. */
    private fun frames(name: String): List<ShortArray> {
        val quiet = java.util.Random(1).let { r -> ShortArray(32_000) { (r.nextGaussian() * 12).toInt().toShort() } }
        val all = quiet + sound(name) + quiet.copyOf(16_000)
        return (0 until all.size / 640).map { all.copyOfRange(it * 640, (it + 1) * 640) }
    }

    private fun word(sure: Float = Wakes.NORMALLY.sure, isOwner: (ShortArray) -> Boolean = { true }) =
        WakeWord(model("melspectrogram"), model("embedding"), model("vasu"), { sure }, isOwner)

    /** When it woke, in seconds from the start of the recording. */
    private fun woke(name: String, sure: Float = Wakes.NORMALLY.sure, isOwner: (ShortArray) -> Boolean = { true }): List<Double> =
        word(sure, isOwner).use { word -> frames(name).mapIndexedNotNull { i, f -> if (word.hear(f)) i * 0.04 - 2.0 else null } }

    @Test fun `it wakes once on each phrase, by the time it has been said`() {
        for (name in listOf("suno-hindi", "hey-hindi", "suno-english", "hey-english")) {
            val times = woke(name)
            assertEquals("$name $times", 1, times.size)
            val length = sound(name).size / 16_000.0
            assertTrue("$name took until $times of $length s", times.single() < length + 0.35)
        }
    }

    @Test fun `the name alone does not wake it, nor does other talk`() {
        for (name in listOf("vasu-hindi", "vasu-english", "other-hindi", "other-english")) assertEquals(name, emptyList<Double>(), woke(name))
    }

    private fun teach(name: String, voices: Voiceprints): List<Lesson> = word(Teacher.SURE).use { word ->
        val teacher = Teacher(word, voices::of)
        frames(name).mapNotNull(teacher::hear)
    }

    @Test fun `once taught, it wakes for the owner and not for other people`() = Voiceprints(model("voice")).use { voices ->
        val lessons = teach("owner", voices)
        assertEquals(listOf(1, 2, 3, 4, 5, 6), lessons.map { it.heard })
        val print = lessons.last().print!!
        val isOwner = { said: ShortArray -> voices.of(said)?.let { alike(it, print.voice) >= Wakes.NORMALLY.alike } == true }
        val sure = Wakes.NORMALLY.sureFor(print)
        assertEquals("said twice by the owner", 2, woke("owner-again", sure, isOwner).size)
        assertEquals("both phrases by three others", emptyList<Double>(), woke("stranger", sure, isOwner))
        assertTrue("the others said it well enough to wake it untaught", woke("stranger", sure).size >= 5)
    }

    @Test fun `silence gets a hint, not a lesson`() = Voiceprints(model("voice")).use { voices ->
        word(Teacher.SURE).use { word ->
            val teacher = Teacher(word, voices::of)
            val lessons = (0 until 300).mapNotNull { teacher.hear(ShortArray(640)) }
            assertEquals(listOf(Lesson(0, Lesson.Problem.NOTHING_HEARD)), lessons)
        }
    }

    @Test fun `a voice print survives being saved, and a damaged one is not used`() {
        val print = VoicePrint(FloatArray(Voiceprints.SIZE) { it / 7f }, 0.4f)
        val back = VoicePrint.of(print.toBytes())
        assertNotNull(back)
        assertArrayEquals(print.voice, back!!.voice, 0f)
        assertEquals(0.4f, back.sure, 0f)
        assertNull(VoicePrint.of(print.toBytes().copyOf(100)))
    }

    /** The numbers are from the script that measured the voice model, so the two hear the same. */
    @Test fun `the voice is turned into numbers as it was when it was measured`() = Voiceprints(model("voice")).use { voices ->
        val expected = javaClass.getResourceAsStream("/wake/voice.txt")!!.bufferedReader().readText().trim().split(" ").map { it.toFloat() }.toFloatArray()
        val same = alike(expected, voices.of(sound("suno-english"))!!)
        assertTrue("$same", same > 0.995f)
    }
}

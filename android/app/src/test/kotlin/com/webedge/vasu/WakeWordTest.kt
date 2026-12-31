package com.webedge.vasu

import com.webedge.vasu.voice.WakeWord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The shipped models, run on sound: the app must hear what the training measured. The voices were not used in training. */
class WakeWordTest {
    private fun model(name: String) = File("src/main/assets/wake/$name.onnx").readBytes()

    private fun sound(name: String): ShortArray {
        val wav = javaClass.getResourceAsStream("/wake/$name.wav")!!.readBytes()
        return ShortArray((wav.size - 44) / 2).also { ByteBuffer.wrap(wav, 44, wav.size - 44).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
    }

    /** As the microphone gives it, after two seconds of an empty room. Returns when it was heard, in seconds. */
    private fun heard(name: String): List<Double> = WakeWord(model("melspectrogram"), model("embedding"), model("vasu")).use { word ->
        val quiet = java.util.Random(1).let { r -> ShortArray(32_000) { (r.nextGaussian() * 12).toInt().toShort() } }
        val all = quiet + sound(name) + quiet.copyOf(16_000)
        (0 until all.size / 640).filter { word.hear(all.copyOfRange(it * 640, (it + 1) * 640)) }.map { it * 0.04 - 2.0 }
    }

    @Test fun `it hears the name once, by the time it has been said`() {
        for (name in listOf("vasu-hindi", "vasu-english")) {
            val times = heard(name)
            assertEquals("$name $times", 1, times.size)
            val length = sound(name).size / 16_000.0
            assertTrue("$name took until $times of $length s", times.single() < length + 0.35)
        }
    }

    @Test fun `it stays asleep for other talk, even with words like the name`() {
        assertEquals(emptyList<Double>(), heard("other-hindi"))
        assertEquals(emptyList<Double>(), heard("other-english"))
    }
}

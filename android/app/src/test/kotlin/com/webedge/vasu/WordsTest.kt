package com.webedge.vasu

import com.webedge.vasu.voice.SpeechGate
import com.webedge.vasu.voice.isEcho
import com.webedge.vasu.voice.isInterruption
import com.webedge.vasu.voice.isMale
import com.webedge.vasu.voice.isStop
import com.webedge.vasu.voice.loudness
import com.webedge.vasu.voice.mentions
import com.webedge.vasu.voice.spokenAnswer
import com.webedge.vasu.voice.wakes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WordsTest {
    @Test fun `only a plain yes approves`() {
        for (yes in listOf("Yes", "yes please", "haan", "Haan bhej do", "OK send it", "go ahead", "हाँ", "ठीक है")) assertEquals(yes, true, spokenAnswer(yes))
        for (no in listOf("no", "No, don't", "nahi", "yes no wait", "cancel", "don’t send it", "नहीं")) assertEquals(no, false, spokenAnswer(no))
        for (other in listOf("yes but change the time to six", "what does it say", "send it to Priya instead", "okay who is Asha", "")) assertNull(other, spokenAnswer(other))
    }

    @Test fun `the name counts only as a word of its own`() {
        val names = listOf("Vasu", "वासु", "Hey Vee")
        assertTrue(mentions("hey vasu, pause it", names))
        assertTrue(mentions("वासु, गाना रोको", names))
        assertTrue(mentions("ok hey vee next", names))
        assertFalse(mentions("the vasudev song", names))
        assertFalse(mentions("anything at all", emptyList()))
    }

    @Test fun `its own voice does not interrupt it`() {
        val spoken = "The weather in Pune is warm today, with a little rain in the evening."
        assertTrue(isEcho("warm today with a little", spoken))
        assertFalse(isInterruption("rain in the evening", spoken))
        assertTrue(isInterruption("actually tell me about Mumbai", spoken))
        assertTrue(isInterruption("stop", "I will not stop until you say so"))
        assertFalse(isInterruption("uh", spoken))
        // The same words in the other script are still its own.
        assertTrue(isEcho("aaj mausam bahut accha hai", "आज मौसम बहुत अच्छा है, बाहर चलो।"))
        assertTrue(isEcho("द वेदर इन पुणे", spoken))
        assertFalse(isEcho("gaana bajao na yaar", "आज मौसम बहुत अच्छा है, बाहर चलो।"))
        assertTrue(isStop("ruko, stop"))
        assertFalse(isStop("stop the music"))
    }

    @Test fun `the gate opens for a voice and not for steady leftover echo`() {
        val gate = SpeechGate(40)
        repeat(100) { assertFalse(gate.hear(0.35f + (it % 3) * 0.02f)) }
        assertTrue((1..12).any { gate.hear(0.75f) })
        gate.reset()
        repeat(30) { gate.hear(0.1f) }
        // A click is not a voice.
        assertFalse(gate.hear(0.9f) || gate.hear(0.1f) || gate.hear(0.1f))
    }

    @Test fun `voices known to be a man's are told apart`() {
        assertEquals(true, isMale("hi-in-x-hid-network"))
        assertEquals(false, isMale("hi-in-x-hia-local"))
        assertEquals(false, isMale("en-us-x-sfg#female_1-local"))
        assertNull(isMale("hi-IN-default"))
        assertTrue(wakes(listOf("Assistant", "वासु")))
        assertFalse(wakes(listOf("Meera")))
    }

    @Test fun `loudness covers silence to shouting`() {
        assertEquals(0f, loudness(ShortArray(100)), 0.001f)
        assertEquals(1f, loudness(ShortArray(100) { if (it % 2 == 0) 20_000 else -20_000 }), 0.001f)
    }
}

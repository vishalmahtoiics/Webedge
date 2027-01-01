package com.webedge.vasu.voice

import kotlin.math.log10
import kotlin.math.sqrt

/** Loudness of 16-bit samples as 0..1, over the range a voice at arm's length covers. */
fun loudness(samples: ShortArray, count: Int = samples.size): Float {
    if (count == 0) return 0f
    var sum = 0.0
    for (i in 0 until count) sum += samples[i].toDouble() * samples[i]
    val db = 20 * log10(sqrt(sum / count) / 32768.0 + 1e-9)
    return ((db + 60) / 50).coerceIn(0.0, 1.0).toFloat()
}

/**
 * Notices someone starting to speak over the assistant, from loudness alone.
 *
 * Used only with the device's own recognizer, which cannot listen while the
 * assistant talks. It learns the level that is left after echo cancellation and
 * opens when the sound stays clearly above it.
 */
class SpeechGate(private val frameMs: Int, private val holdMs: Int = 260, private val settleMs: Int = 500) {
    private var floor = 0f
    private var elapsed = 0
    private var loud = 0

    fun reset() {
        floor = 0f
        elapsed = 0
        loud = 0
    }

    /** True once, when speech has gone on for `holdMs`. */
    fun hear(level: Float): Boolean {
        elapsed += frameMs
        if (elapsed <= settleMs) {
            floor = maxOf(floor, level)
            return false
        }
        if (level > maxOf(floor + 0.14f, 0.38f)) {
            loud += frameMs
            if (loud >= holdMs) {
                loud = 0
                return true
            }
        } else {
            loud = (loud - frameMs).coerceAtLeast(0)
            floor += (level - floor) * 0.03f
        }
        return false
    }
}

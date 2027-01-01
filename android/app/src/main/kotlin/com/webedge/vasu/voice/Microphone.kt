package com.webedge.vasu.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.isActive
import java.nio.ByteBuffer
import java.nio.ByteOrder

class MicFrame(val samples: ShortArray, val level: Float) {
    fun toBytes(): ByteArray =
        ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN).also { it.asShortBuffer().put(samples) }.array()
}

object Microphone {
    const val RATE = 16_000
    const val FRAME_MS = 40

    /**
     * 16 kHz mono for as long as it is collected. The usual source is the one
     * with echo cancellation. The caller holds the microphone permission.
     */
    @SuppressLint("MissingPermission")
    fun frames(source: Int = MediaRecorder.AudioSource.VOICE_COMMUNICATION): Flow<MicFrame> = flow {
        val frame = RATE * FRAME_MS / 1000
        val least = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = AudioRecord(
            source, RATE, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, maxOf(least, frame * 2 * 4),
        )
        val effects = mutableListOf<android.media.audiofx.AudioEffect>()
        try {
            check(record.state == AudioRecord.STATE_INITIALIZED) { "The microphone is not available." }
            // Each is missing on some devices; the recording still works without it.
            if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(record.audioSessionId)?.let(effects::add)
            if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(record.audioSessionId)?.let(effects::add)
            if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(record.audioSessionId)?.let(effects::add)
            effects.forEach { it.enabled = true }
            record.startRecording()
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "Another app is using the microphone." }

            while (currentCoroutineContext().isActive) {
                val samples = ShortArray(frame)
                var filled = 0
                while (filled < frame) {
                    val read = record.read(samples, filled, frame - filled)
                    check(read > 0) { "The microphone stopped." }
                    filled += read
                }
                emit(MicFrame(samples, loudness(samples)))
            }
        } finally {
            effects.forEach { it.release() }
            runCatching { record.stop() }
            record.release()
        }
    }.flowOn(Dispatchers.IO)
}

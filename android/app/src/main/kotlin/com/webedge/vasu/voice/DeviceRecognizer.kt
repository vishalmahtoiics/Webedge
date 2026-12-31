package com.webedge.vasu.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.Locale

/** Turns speech into text one sentence at a time. Main thread only. */
interface Recognizer {
    interface Listener {
        fun onPartial(text: String)
        /** Empty when nobody spoke. */
        fun onHeard(text: String)
        fun onLevel(level: Float)
        fun onProblem(message: String)
    }

    fun start(language: String?, listener: Listener)
    fun stop()
}

/** Android's own recognizer, usually Google's. */
class DeviceRecognizer(private val context: Context) : Recognizer {
    private var recognizer: SpeechRecognizer? = null
    private var session = 0

    override fun start(language: String?, listener: Recognizer.Listener) {
        stop()
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            return listener.onProblem("This device has no speech recognition. Install or enable “Speech Recognition & Synthesis from Google”, or switch the panel to cloud listening.")
        }
        val mine = ++session
        val fresh = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = fresh
        fresh.setRecognitionListener(object : RecognitionListener {
            private fun live() = mine == session
            private fun best(results: Bundle?) =
                results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()

            override fun onPartialResults(results: Bundle?) {
                if (live()) best(results).takeIf { it.isNotEmpty() }?.let(listener::onPartial)
            }

            override fun onResults(results: Bundle?) {
                if (!live()) return
                stop()
                listener.onHeard(best(results))
            }

            override fun onRmsChanged(rmsdB: Float) {
                // Documented only as "a dB value"; in practice about -2 to 10.
                if (live()) listener.onLevel(((rmsdB + 2) / 12).coerceIn(0f, 1f))
            }

            override fun onError(error: Int) {
                if (!live()) return
                stop()
                when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                    SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
                    -> listener.onHeard("")
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> listener.onProblem("Vasu needs the microphone permission to listen.")
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER,
                    -> listener.onProblem("Speech recognition could not reach the internet.")
                    LANGUAGE_NOT_SUPPORTED, LANGUAGE_UNAVAILABLE ->
                        listener.onProblem("Speech recognition does not have this language yet. Download it in the Google app, or change the language in the panel.")
                    else -> listener.onProblem("Speech recognition stopped working. Tap the microphone to try again.")
                }
            }

            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        fresh.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language ?: Locale.getDefault().toLanguageTag())
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName),
        )
    }

    override fun stop() {
        session++
        recognizer?.run {
            cancel()
            destroy()
        }
        recognizer = null
    }

    private companion object {
        // SpeechRecognizer.ERROR_LANGUAGE_*, added in API 31.
        const val LANGUAGE_NOT_SUPPORTED = 12
        const val LANGUAGE_UNAVAILABLE = 13
    }
}

package com.webedge.vasu

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.webedge.vasu.data.Api
import com.webedge.vasu.data.DeviceInfo
import com.webedge.vasu.data.KeystoreVault
import com.webedge.vasu.data.Link
import com.webedge.vasu.data.LiveHttp
import com.webedge.vasu.data.Vault
import com.webedge.vasu.device.AndroidActions
import com.webedge.vasu.device.accessList
import com.webedge.vasu.voice.AndroidVoices
import com.webedge.vasu.voice.DeviceRecognizer
import com.webedge.vasu.voice.Microphone
import com.webedge.vasu.voice.VoicePrint
import com.webedge.vasu.voice.VoicePrintFile
import com.webedge.vasu.voice.WakeWord
import com.webedge.vasu.voice.Wakes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** Holds the one session, which outlives any screen: a conversation carries on while another app is open. */
class VasuApp : Application(), Host, DefaultLifecycleObserver {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val prefs by lazy { getSharedPreferences("settings", Context.MODE_PRIVATE) }
    private val http by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(100, TimeUnit.SECONDS).build() }
    val vault: Vault by lazy { KeystoreVault(this) }
    val api by lazy { Api(http) }

    val voices by lazy { AndroidVoices(this, { prefs.getString(voiceKey(it), null) }) { session.notify(it) } }

    private lateinit var connection: LiveHttp
    lateinit var session: Session
        private set

    var visible = false
        private set
    private var resting: Job? = null

    override fun onCreate() {
        super<Application>.onCreate()
        Notices.createChannels(this)
        session = Session(
            scope = scope,
            host = this,
            api = api,
            voices = voices,
            recognizer = DeviceRecognizer(this),
            microphone = Microphone::frames,
            actions = AndroidActions(this) { visible },
            wakeWord = { WakeWord.listen(this, { wakes }) { voicePrint } },
            live = { events -> LiveHttp(http, scope, events).also { connection = it } },
        )
        vault.load()?.let(session::attach)
        ProcessLifecycleOwner.get().lifecycle.addObserver(this)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch { connection.retryNow() }
                }
            },
        )
        followSession()
    }

    private fun followSession() {
        // While the microphone is in use there is always a notification saying so, with a way to stop it.
        scope.launch {
            session.state.map { ListeningService.wanted(it) }.distinctUntilChanged().collect { shown ->
                val service = Intent(this@VasuApp, ListeningService::class.java)
                if (!shown) stopService(service)
                else try {
                    ContextCompat.startForegroundService(this@VasuApp, service)
                } catch (_: IllegalStateException) {
                    // Android refuses this from the background; then the microphone would go silent there too.
                    session.giveUp()
                    session.notify("Open ${session.state.value.config.assistantName} first, then start listening.")
                }
            }
        }
        scope.launch {
            session.state.map { it.confirm }.distinctUntilChanged().collect { confirm ->
                if (confirm != null && !visible) Notices.askApproval(this@VasuApp, confirm) else Notices.clearApproval(this@VasuApp)
            }
        }
        // The token is no use once the panel has removed the device.
        scope.launch {
            session.state.map { it.paired }.distinctUntilChanged().collect { paired -> if (!paired && vault.load() != null) vault.clear() }
        }
    }

    suspend fun pair(server: String, code: String, name: String) {
        val link = api.pair(server, code, deviceInfo(name))
        vault.save(link)
        session.attach(link)
    }

    /** Removes this device in the panel when it can be reached, and forgets the token either way. */
    suspend fun unpair() {
        val link: Link? = vault.load()
        runCatching { link?.let { api.revokeDevice(it, it.deviceId) } }
        vault.clear()
        session.detach()
    }

    private fun deviceInfo(name: String) = DeviceInfo(
        name = name.trim().take(80).ifEmpty { Build.MODEL },
        model = "${Build.MANUFACTURER} ${Build.MODEL}".take(80),
        formFactor = if (resources.configuration.smallestScreenWidthDp >= 600) "tablet" else "phone",
        osVersion = Build.VERSION.RELEASE,
        appVersion = BuildConfig.VERSION_NAME,
    )

    var acceptRemote: Boolean
        get() = prefs.getBoolean("remote", false)
        set(value) = prefs.edit { putBoolean("remote", value) }

    /** Saying the name starts a conversation, also behind other apps and with the screen off. */
    var wakeByName: Boolean
        get() = prefs.getBoolean("wake", true)
        set(value) {
            prefs.edit { putBoolean("wake", value) }
            session.refresh()
        }

    private val voicePrints by lazy { VoicePrintFile(this) }

    /** The voice that may wake it; null means any. */
    var voicePrint: VoicePrint?
        get() = voicePrints.print
        set(value) {
            voicePrints.save(value)
            session.refresh()
        }

    /** The microphone is being used to learn a voice, so nothing else may have it. */
    var teaching = false
        set(value) {
            field = value
            if (value) session.endVoice()
            session.refresh()
        }

    /** Read for every sound, from another thread. */
    @Volatile
    private var wakesNow: Wakes? = null
    var wakes: Wakes
        get() = wakesNow ?: (Wakes.entries.firstOrNull { it.name == prefs.getString("wakes", null) } ?: Wakes.NORMALLY).also { wakesNow = it }
        set(value) {
            wakesNow = value
            prefs.edit { putString("wakes", value.name) }
        }

    /** The voice chosen on this device for Hindi, or for anything else; null leaves it to the personality. */
    fun chosenVoice(hindi: Boolean): String? = prefs.getString(voiceKey(hindi), null)

    fun chooseVoice(hindi: Boolean, name: String?) = prefs.edit { putString(voiceKey(hindi), name) }

    private fun voiceKey(hindi: Boolean) = if (hindi) "voice.hi" else "voice.en"

    // ── In and out of sight ──

    override fun onStart(owner: LifecycleOwner) {
        visible = true
        resting?.cancel()
        session.reconnect()
        // Access may have changed in Android's settings meanwhile.
        session.sendHello()
        session.refresh()
        Notices.clearApproval(this)
    }

    override fun onStop(owner: LifecycleOwner) {
        visible = false
        if (acceptRemote) return
        resting = scope.launch {
            while (true) {
                delay(60_000)
                session.rest()
            }
        }
    }

    // ── Host ──

    override fun mayListen() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    override fun knowsOwner() = voicePrint != null

    override fun mayWait() = wakeByName && !teaching && (visible || ListeningService.running)

    override fun otherSoundPlaying(): Boolean = getSystemService(AudioManager::class.java).activePlaybackConfigurations.any {
        it.audioAttributes.usage == AudioAttributes.USAGE_MEDIA || it.audioAttributes.usage == AudioAttributes.USAGE_GAME
    }

    override fun permissions(): Map<String, Boolean> = accessList(this).associate { it.key to it.granted(this) }

    override fun hello() = Build.VERSION.RELEASE to BuildConfig.VERSION_NAME

    override fun allowRemote() = acceptRemote
}

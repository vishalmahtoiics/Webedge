package com.webedge.vasu

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.webedge.vasu.voice.WAKE_PHRASES
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Lets the microphone work while another app is on screen, and shows the
 * notification that says it is on. It runs exactly as long as a conversation
 * does, or the wait for the name that starts one.
 */
class ListeningService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val session get() = (application as VasuApp).session
    private val awake by lazy {
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vasu:talking").apply { setReferenceCounted(false) }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val type = if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        try {
            ServiceCompat.startForeground(this, Notices.LISTENING, Notices.listening(this, session.state.value), type)
        } catch (_: RuntimeException) {
            // Without this Android would silence the microphone; better to stop and say so.
            session.giveUp()
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        scope.launch {
            session.state.map { listOf(it.nearby?.paused, it.phase, it.nameNeeded, it.waiting) }.distinctUntilChanged().collect {
                if (wanted(session.state.value)) Notices.show(this@ListeningService, Notices.LISTENING, Notices.listening(this@ListeningService, session.state.value))
            }
        }
        // With the screen off, the time between a question and its answer has no sound to keep the device awake.
        scope.launch {
            session.state.map { it.voiceOn || it.nearby != null }.distinctUntilChanged().collect { talking ->
                if (talking) awake.acquire(TALK_LIMIT_MS) else awake.release()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        scope.cancel()
        if (awake.isHeld) awake.release()
        super.onDestroy()
    }

    /** Swiping the app away ends the conversation. The wait for the name goes on, and the notification says so and turns it off. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        session.endVoice()
    }

    companion object {
        private const val TALK_LIMIT_MS = 4 * 60 * 60 * 1000L

        /** Android lets the microphone be used from the background only while this is already running. */
        var running = false
            private set

        fun wanted(state: UiState) = state.voiceOn || state.nearby != null || state.waiting
    }
}

/** The buttons on the notifications. */
class NotificationActions : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as VasuApp
        val session = app.session
        when (intent.action) {
            STOP -> session.endVoice()
            WAKE_OFF -> app.wakeByName = false
            PAUSE -> session.pauseNearby(true)
            RESUME -> session.pauseNearby(false)
            APPROVE, DECLINE -> session.answer(intent.getStringExtra(CALL) ?: return, intent.action == APPROVE)
        }
    }

    companion object {
        const val STOP = "stop"
        const val WAKE_OFF = "wake_off"
        const val PAUSE = "pause"
        const val RESUME = "resume"
        const val APPROVE = "approve"
        const val DECLINE = "decline"
        const val CALL = "call"
    }
}

object Notices {
    const val LISTENING = 1
    private const val APPROVAL = 2
    private const val CHANNEL_LISTENING = "listening"
    private const val CHANNEL_APPROVAL = "approval"

    fun createChannels(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannels(
            listOf(
                NotificationChannel(CHANNEL_LISTENING, "Listening", NotificationManager.IMPORTANCE_LOW)
                    .apply { description = "Shown for as long as the microphone is in use." },
                NotificationChannel(CHANNEL_APPROVAL, "Approval", NotificationManager.IMPORTANCE_HIGH)
                    .apply { description = "Asks before a call, a message or anything else that needs your yes." },
            ),
        )
    }

    private fun act(context: Context, action: String, callId: String? = null): PendingIntent = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, NotificationActions::class.java).setAction(action).putExtra(NotificationActions.CALL, callId),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun open(context: Context) =
        PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    fun listening(context: Context, state: UiState) = NotificationCompat.Builder(context, CHANNEL_LISTENING).apply {
        val name = state.config.assistantName
        setSmallIcon(R.drawable.ic_mic)
        setOngoing(true)
        setContentIntent(open(context))
        setCategory(NotificationCompat.CATEGORY_SERVICE)
        foregroundServiceBehavior = NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE
        val nearby = state.nearby
        if (nearby != null) {
            setContentTitle(if (nearby.paused) "Nearby conversation paused" else "Listening to a nearby conversation")
            setContentText(if (nearby.paused) "Nothing is being heard or written down." else "What is said nearby is being written down.")
            if (nearby.paused) addAction(0, "Resume", act(context, NotificationActions.RESUME))
            else addAction(0, "Pause", act(context, NotificationActions.PAUSE))
        } else if (state.waiting) {
            setContentTitle("Say “${WAKE_PHRASES[0]}” or “${WAKE_PHRASES[1]}”")
            setContentText("The microphone is on only to hear that. Nothing is saved or sent.")
            addAction(0, "Turn off", act(context, NotificationActions.WAKE_OFF))
            return@apply
        } else {
            setContentTitle("$name is listening")
            setContentText(if (state.nameNeeded) "Something is playing, so start with “$name”." else "Just talk. Say “stop” to interrupt.")
        }
        addAction(0, "Stop", act(context, NotificationActions.STOP))
    }.build()

    fun askApproval(context: Context, confirm: Confirm) {
        val approve = NotificationCompat.Action.Builder(0, "Approve", act(context, NotificationActions.APPROVE, confirm.callId))
            // On a locked screen, anybody could press it.
            .setAuthenticationRequired(true)
            .build()
        show(
            context, APPROVAL,
            NotificationCompat.Builder(context, CHANNEL_APPROVAL)
                .setSmallIcon(R.drawable.ic_mic)
                .setContentTitle("Approve this?")
                .setContentText(confirm.summary)
                .setStyle(NotificationCompat.BigTextStyle().bigText(confirm.summary))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setTimeoutAfter(60_000)
                .setContentIntent(open(context))
                .addAction(approve)
                .addAction(0, "Don't", act(context, NotificationActions.DECLINE, confirm.callId))
                .build(),
        )
    }

    fun clearApproval(context: Context) = NotificationManagerCompat.from(context).cancel(APPROVAL)

    @android.annotation.SuppressLint("MissingPermission")
    fun show(context: Context, id: Int, notification: android.app.Notification) {
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) NotificationManagerCompat.from(context).notify(id, notification)
    }
}

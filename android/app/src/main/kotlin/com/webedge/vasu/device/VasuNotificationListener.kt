package com.webedge.vasu.device

import android.app.Notification
import android.service.notification.NotificationListenerService

/** Reads notifications when asked to, and at no other time. */
class VasuNotificationListener : NotificationListenerService() {
    override fun onListenerConnected() {
        instance = this
    }

    override fun onListenerDisconnected() {
        instance = null
    }

    data class Item(val app: String, val title: String, val text: String)

    fun current(): List<Item> = activeNotifications.orEmpty()
        .filter { it.packageName != packageName && !it.isOngoing && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
        .sortedByDescending { it.postTime }
        .mapNotNull { sbn ->
            val extras = sbn.notification.extras
            val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
            val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
            if (title.isBlank() && text.isBlank()) return@mapNotNull null
            val app = runCatching {
                packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
            }.getOrDefault(sbn.packageName)
            // Title and text together, because the word "OTP" may be in one and the code in the other.
            val (safeTitle, safeText) = hideCodes("$title\u0000$text").split("\u0000", limit = 2)
            Item(app, safeTitle, safeText.take(500))
        }

    companion object {
        @Volatile var instance: VasuNotificationListener? = null
            private set
    }
}

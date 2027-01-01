package com.webedge.vasu.device

import android.Manifest
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat

/** One thing Android lets the person allow. `key` is what the panel is told. */
class Access(
    val key: String,
    val label: String,
    val why: String,
    /** Asked for in a dialog. Empty when it is a switch in Android's settings instead. */
    val permissions: List<String> = emptyList(),
    val settings: ((Context) -> Intent)? = null,
    val granted: (Context) -> Boolean,
)

private fun Context.has(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

private fun runtime(key: String, label: String, why: String, permission: String) =
    Access(key, label, why, listOf(permission)) { it.has(permission) }

private fun appSettings(context: Context) =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))

fun accessList(context: Context): List<Access> = buildList {
    val telephony = context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
    add(runtime("microphone", "Microphone", "To hear you. A notification shows whenever it is on.", Manifest.permission.RECORD_AUDIO))
    if (Build.VERSION.SDK_INT >= 33) {
        add(runtime("notifications", "Show notifications", "To show that it is listening, and to ask for your approval while another app is open.", Manifest.permission.POST_NOTIFICATIONS))
    }
    add(runtime("contacts", "Contacts", "To find who you mean when you call or message someone.", Manifest.permission.READ_CONTACTS))
    if (telephony) {
        add(runtime("phone", "Phone calls", "To place a call you approved. Without it, the dialler opens with the number filled in.", Manifest.permission.CALL_PHONE))
        add(runtime("sms", "SMS", "To send a text message you approved.", Manifest.permission.SEND_SMS))
    }
    if (Build.VERSION.SDK_INT >= 31) {
        add(runtime("bluetooth", "Nearby devices", "To see whether Bluetooth is on and offer to change it.", Manifest.permission.BLUETOOTH_CONNECT))
    }
    add(
        Access(
            "display_over_apps", "Open apps from anywhere",
            "To open an app you ask for while another one is on screen. Android calls this Display over other apps; nothing is drawn over them.",
            settings = { Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.fromParts("package", it.packageName, null)) },
        ) { Settings.canDrawOverlays(it) },
    )
    add(
        Access(
            "accessibility_access", "Screen control",
            "To press Send in WhatsApp, start a YouTube result, scroll, and read the screen when you ask. Android calls this Accessibility.",
            settings = { Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS) },
        ) { VasuAccessibilityService.instance != null },
    )
    add(
        Access(
            "notification_access", "Read notifications",
            "To read your notifications out when you ask, and to know what is playing. One-time codes are always hidden.",
            settings = { Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS) },
        ) { NotificationManagerCompat.getEnabledListenerPackages(it).contains(it.packageName) },
    )
    add(
        Access(
            "do_not_disturb", "Do Not Disturb", "To switch Do Not Disturb on and off.",
            settings = { Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS) },
        ) { it.getSystemService(NotificationManager::class.java).isNotificationPolicyAccessGranted },
    )
}

/** Where to go when a dialog will no longer appear because it was refused twice. */
fun permissionSettings(context: Context): Intent = appSettings(context)

val Context.listenerComponent get() = ComponentName(this, VasuNotificationListener::class.java)

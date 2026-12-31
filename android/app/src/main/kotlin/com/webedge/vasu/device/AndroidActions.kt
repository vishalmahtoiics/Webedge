package com.webedge.vasu.device

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.SearchManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.location.LocationManager
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.provider.AlarmClock
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.telephony.PhoneNumberUtils
import android.telephony.SmsManager
import android.telephony.TelephonyManager
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.content.ContextCompat
import com.webedge.vasu.ActionResult
import com.webedge.vasu.DeviceActions
import com.webedge.vasu.data.ToolCall
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale

private fun done(text: String) = ActionResult(true, text)
private fun failed(text: String) = ActionResult(false, text)

/**
 * Carries out requests with Android's own interfaces.
 *
 * Every result says what really happened, including "a switch is waiting for
 * the person": the assistant repeats it, and must not claim more than was done.
 */
class AndroidActions(
    private val context: Context,
    /** The app's own window is on screen. */
    private val visible: () -> Boolean,
) : DeviceActions {
    private val packages = context.packageManager
    private val audio = context.getSystemService(AudioManager::class.java)
    private val screen get() = VasuAccessibilityService.instance

    override suspend fun run(call: ToolCall): ActionResult {
        // The panel asks first. This is the second lock, in case the panel is ever wrong.
        if (call.name in NEEDS_APPROVAL && !call.approved) return failed("The person has not approved this.")
        val locked = context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (locked && call.name !in WHILE_LOCKED) return failed("The device is locked. Ask the person to unlock it first.")

        return try {
            when (call.name) {
                "open_app" -> openApp(call.str("app_name").orEmpty())
                "web_search" -> webSearch(call.str("query").orEmpty())
                "open_camera" -> openCamera(call.str("mode") == "video")
                "navigate_to" -> navigate(call.str("destination").orEmpty())
                "play_media" -> play(call.str("query").orEmpty(), call.str("app_name"))
                "media_control" -> mediaControl(call.str("action").orEmpty())
                "set_volume" -> setVolume(call.str("action").orEmpty(), call.int("percent"))
                "set_connectivity" -> setConnectivity(call.str("setting").orEmpty(), call.bool("on") ?: true)
                "set_flashlight" -> flashlight(call.bool("on") ?: true)
                "set_alarm" -> alarm(call)
                "device_status" -> status()
                "call_contact" -> callContact(call.str("who").orEmpty())
                "send_message" -> sendMessage(call.str("who").orEmpty(), call.str("text").orEmpty(), call.str("via") == "sms")
                "read_notifications" -> readNotifications(call.str("app_name"))
                "read_screen" -> readScreen()
                "screen_action" -> screenAction(call.str("action").orEmpty())
                "tap_on_screen" -> tap(call.str("label").orEmpty(), call.str("type_text"))
                else -> failed("This version of the app cannot do that. It may need an update.")
            }
        } catch (e: ActivityNotFoundException) {
            failed("No app on this device can do that.")
        } catch (e: SecurityException) {
            failed("Android did not allow that. A permission is missing; the person can check the app's Access page.")
        }
    }

    // ── Opening things ──

    private fun has(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** Null when it opened. Android silently drops an app opened from the background without this access. */
    private fun open(intent: Intent): ActionResult? {
        if (!visible() && screen == null && !Settings.canDrawOverlays(context)) {
            return failed("Android only lets Vasu open other apps while Vasu is on screen. The person can allow it from anywhere under Access, “Open apps from anywhere”.")
        }
        (screen ?: context).startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return null
    }

    private fun installed(packageName: String) = packages.getLaunchIntentForPackage(packageName) != null

    private suspend fun apps(): List<Pair<String, String>> = withContext(Dispatchers.IO) {
        packages.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.loadLabel(packages).toString() to it.activityInfo.packageName }
            .filter { it.second != context.packageName }
            .distinctBy { it.second }
    }

    private suspend fun openApp(name: String): ActionResult {
        val apps = apps()
        val target = bestApp(name, apps) ?: return failed("No installed app is called “$name”.")
        val label = apps.first { it.second == target }.first
        val intent = packages.getLaunchIntentForPackage(target) ?: return failed("$label cannot be opened.")
        return open(intent) ?: done("Opened $label.")
    }

    private fun webSearch(query: String): ActionResult {
        val uri = Uri.parse(query)
        val address = if (uri.scheme == "https" || uri.scheme == "http") uri
        else Uri.parse("https://www.google.com/search").buildUpon().appendQueryParameter("q", query).build()
        val view = Intent(Intent.ACTION_VIEW, address)
        if (installed(CHROME)) view.setPackage(CHROME)
        return open(view) ?: done("The results are on screen.")
    }

    private fun openCamera(video: Boolean): ActionResult {
        val action = if (video) MediaStore.INTENT_ACTION_VIDEO_CAMERA else MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA
        return open(Intent(action)) ?: done("The camera is open. The person takes the picture themselves.")
    }

    private fun navigate(destination: String): ActionResult {
        val uri = Uri.parse("https://www.google.com/maps/dir/?api=1").buildUpon().appendQueryParameter("destination", destination).build()
        val intent = Intent(Intent.ACTION_VIEW, uri)
        if (installed(MAPS)) intent.setPackage(MAPS)
        return open(intent) ?: done("Directions to $destination are open.")
    }

    // ── Media ──

    private suspend fun play(query: String, appName: String?): ActionResult {
        val apps = apps()
        val target = if (appName == null) YOUTUBE.takeIf(::installed)
        else bestApp(appName, apps) ?: return failed("No installed app is called “$appName”.")

        if (target == YOUTUBE || target == null) return playOnYouTube(query, target != null)

        val label = apps.first { it.second == target }.first
        val request = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH)
            .setPackage(target)
            .putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            .putExtra(SearchManager.QUERY, query)
        if (request.resolveActivity(packages) == null) {
            return failed("$label cannot be asked to play something directly. It can be opened, or the song played on YouTube.")
        }
        open(request)?.let { return it }
        return if (soundStarts()) done("Playing “$query” in $label.")
        else done("Asked $label to play “$query”, but no sound has started yet. The person may need to press play.")
    }

    private suspend fun playOnYouTube(query: String, app: Boolean): ActionResult {
        // Quiet first, or music that was already playing would look like success.
        if (audio.isMusicActive) key(KeyEvent.KEYCODE_MEDIA_PAUSE)
        val uri = Uri.parse("https://www.youtube.com/results").buildUpon().appendQueryParameter("search_query", query).build()
        open(Intent(Intent.ACTION_VIEW, uri).apply { if (app) setPackage(YOUTUBE) })?.let { return it }

        val control = screen
        if (!app || control == null) {
            return done(
                "YouTube is showing results for “$query”. The person has to tap one" +
                    if (app && control == null) "; with Screen control allowed under Access, Vasu can start the first one itself." else ".",
            )
        }
        val title = withTimeoutOrNull(12_000) {
            while (true) {
                delay(700)
                if (control.packageOnScreen != YOUTUBE) continue
                val result = control.find { isPlayableResult(it.contentDescription?.toString().orEmpty()) } ?: continue
                val name = result.contentDescription.toString().substringBefore(" - ").take(120)
                if (control.press(result)) return@withTimeoutOrNull name
            }
            @Suppress("UNREACHABLE_CODE") null
        } ?: return done("YouTube is showing results for “$query”, but the first one could not be started. The person has to tap one.")
        return if (soundStarts()) done("Playing “$title” on YouTube.")
        else done("Opened “$title” on YouTube. No sound yet; an advertisement or the connection may be holding it up.")
    }

    private suspend fun soundStarts(): Boolean = withTimeoutOrNull(6_000) {
        while (!audio.isMusicActive) delay(300)
        true
    } ?: false

    /** Needs notification access; empty without it. */
    private fun players(): List<MediaController> = runCatching {
        context.getSystemService(MediaSessionManager::class.java).getActiveSessions(context.listenerComponent)
    }.getOrDefault(emptyList())

    private fun key(code: Int) {
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
    }

    private suspend fun mediaControl(action: String): ActionResult {
        val player = players().let { all -> all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING } ?: all.firstOrNull() }
        val controls = player?.transportControls
        when (action) {
            "play" -> controls?.play() ?: key(KeyEvent.KEYCODE_MEDIA_PLAY)
            "pause" -> controls?.pause() ?: key(KeyEvent.KEYCODE_MEDIA_PAUSE)
            "stop" -> controls?.pause() ?: key(KeyEvent.KEYCODE_MEDIA_PAUSE)
            "next" -> controls?.skipToNext() ?: key(KeyEvent.KEYCODE_MEDIA_NEXT)
            "previous" -> controls?.skipToPrevious() ?: key(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            else -> return failed("Unknown playback control.")
        }
        delay(900)
        val playing = audio.isMusicActive
        return when (action) {
            "play" -> if (playing) done("Playing.") else failed("Nothing started. There may be nothing to resume.")
            "pause", "stop" -> if (playing) failed("It is still playing.") else done("Paused.")
            else -> done("Skipped. ${nowPlaying(player) ?: ""}".trim())
        }
    }

    private fun nowPlaying(player: MediaController?): String? {
        val data = player?.metadata ?: return null
        val title = data.getString(MediaMetadata.METADATA_KEY_TITLE) ?: return null
        val artist = data.getString(MediaMetadata.METADATA_KEY_ARTIST)
        return "Now playing: $title" + (artist?.let { " by $it" } ?: "")
    }

    private fun setVolume(action: String, percent: Int?): ActionResult {
        val stream = AudioManager.STREAM_MUSIC
        val max = audio.getStreamMaxVolume(stream)
        when (action) {
            // Two steps: one of fifteen is too little to notice.
            "up", "down" -> repeat(2) {
                audio.adjustStreamVolume(stream, if (action == "up") AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI)
            }
            "mute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_MUTE, AudioManager.FLAG_SHOW_UI)
            "unmute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI)
            "set" -> audio.setStreamVolume(stream, Math.round(max * (percent ?: return failed("No percentage was given.")) / 100f), AudioManager.FLAG_SHOW_UI)
            else -> return failed("Unknown volume change.")
        }
        return done(if (audio.isStreamMute(stream)) "Muted." else "Volume is now ${audio.getStreamVolume(stream) * 100 / max}%.")
    }

    // ── Device ──

    private suspend fun setConnectivity(setting: String, on: Boolean): ActionResult {
        val word = if (on) "on" else "off"
        fun waiting(what: String) = done("Android does not let apps change $what. Its switch is on screen now, and the person has to turn it $word.")
        when (setting) {
            "bluetooth" -> return bluetooth(on)
            "wifi" -> {
                @Suppress("DEPRECATION") val wifi = context.applicationContext.getSystemService(WifiManager::class.java)
                if (wifi.isWifiEnabled == on) return done("Wi-Fi is already $word.")
                val panel = if (Build.VERSION.SDK_INT >= 29) Settings.Panel.ACTION_WIFI else Settings.ACTION_WIFI_SETTINGS
                return open(Intent(panel)) ?: waiting("Wi-Fi")
            }
            "mobile_data" -> {
                val panel = if (Build.VERSION.SDK_INT >= 29) Settings.Panel.ACTION_INTERNET_CONNECTIVITY else Settings.ACTION_WIRELESS_SETTINGS
                return open(Intent(panel)) ?: waiting("mobile data")
            }
            "hotspot" -> {
                val direct = Intent("android.settings.TETHER_SETTINGS")
                val intent = if (direct.resolveActivity(packages) != null) direct else Intent(Settings.ACTION_WIRELESS_SETTINGS)
                return open(intent) ?: waiting("the hotspot")
            }
            "location" -> {
                val now = context.getSystemService(LocationManager::class.java).let { if (Build.VERSION.SDK_INT >= 28) it.isLocationEnabled else null }
                if (now == on) return done("Location is already $word.")
                return open(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) ?: waiting("location")
            }
            "flight_mode" -> {
                val now = Settings.Global.getInt(context.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0) == 1
                if (now == on) return done("Flight mode is already $word.")
                return open(Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS)) ?: waiting("flight mode")
            }
            "do_not_disturb" -> {
                val manager = context.getSystemService(NotificationManager::class.java)
                if (!manager.isNotificationPolicyAccessGranted) {
                    return open(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
                        ?: failed("Vasu needs Do Not Disturb access first. The page to allow it is on screen.")
                }
                manager.setInterruptionFilter(if (on) NotificationManager.INTERRUPTION_FILTER_PRIORITY else NotificationManager.INTERRUPTION_FILTER_ALL)
                return done("Do Not Disturb is $word.")
            }
            else -> return failed("Unknown setting.")
        }
    }

    @Suppress("DEPRECATION", "MissingPermission")
    private suspend fun bluetooth(on: Boolean): ActionResult {
        val word = if (on) "on" else "off"
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter ?: return failed("This device has no Bluetooth.")
        if (Build.VERSION.SDK_INT >= 31 && !has(Manifest.permission.BLUETOOTH_CONNECT)) {
            return open(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
                ?: done("The Bluetooth page is open, and the person has to turn it $word. With “Nearby devices” allowed under Access, Vasu can offer the switch directly.")
        }
        if (adapter.isEnabled == on) return done("Bluetooth is already $word.")
        if (Build.VERSION.SDK_INT < 33) {
            // From Android 13 these do nothing for apps like this one.
            if (on) adapter.enable() else adapter.disable()
        } else {
            open(Intent(if (on) BluetoothAdapter.ACTION_REQUEST_ENABLE else Settings.ACTION_BLUETOOTH_SETTINGS))?.let { return it }
        }
        // Give the person time to answer Android's own question.
        val changed = withTimeoutOrNull(12_000) {
            while (adapter.isEnabled != on) delay(400)
            true
        } ?: false
        return when {
            changed -> done("Bluetooth is $word.")
            on -> done("Android is asking the person to allow Bluetooth to turn on. It is not on yet.")
            else -> done("The Bluetooth page is open, and the person has to turn it off there. It is still on.")
        }
    }

    private fun flashlight(on: Boolean): ActionResult {
        val cameras = context.getSystemService(CameraManager::class.java)
        val id = cameras.cameraIdList.firstOrNull { cameras.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
            ?: return failed("This device has no flashlight.")
        return runCatching { cameras.setTorchMode(id, on) }.fold(
            { done("The flashlight is ${if (on) "on" else "off"}.") },
            { failed("The flashlight is in use by the camera.") },
        )
    }

    private fun alarm(call: ToolCall): ActionResult {
        val seconds = call.int("timer_seconds")
        val hour = call.int("hour")
        val label = call.str("label")
        val intent = when {
            seconds != null -> Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, seconds)
            hour != null -> Intent(AlarmClock.ACTION_SET_ALARM)
                .putExtra(AlarmClock.EXTRA_HOUR, hour)
                .putExtra(AlarmClock.EXTRA_MINUTES, call.int("minute") ?: 0)
            else -> return failed("No time was given.")
        }
        intent.putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        label?.let { intent.putExtra(AlarmClock.EXTRA_MESSAGE, it) }
        if (intent.resolveActivity(packages) == null) return failed("This device has no clock app that can be asked.")
        open(intent)?.let { return it }
        return done(if (seconds != null) "Asked the clock for a timer of $seconds seconds." else "Asked the clock for an alarm at %02d:%02d.".format(hour, call.int("minute") ?: 0))
    }

    private fun status(): ActionResult {
        val battery = context.getSystemService(BatteryManager::class.java)
        val network = context.getSystemService(ConnectivityManager::class.java).run { getNetworkCapabilities(activeNetwork) }
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        return done(
            listOfNotNull(
                "Battery ${battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)}%${if (battery.isCharging) ", charging" else ""}",
                "Network: " + when {
                    network == null -> "none"
                    network.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                    network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile data"
                    network.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "cable"
                    else -> "connected"
                },
                "Volume ${audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / max}%",
                nowPlaying(players().firstOrNull()),
            ).joinToString("\n"),
        )
    }

    // ── People ──

    private suspend fun phoneBook(): List<PhoneEntry> = withContext(Dispatchers.IO) {
        val phone = ContactsContract.CommonDataKinds.Phone.CONTENT_URI
        val columns = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.TYPE,
            ContactsContract.CommonDataKinds.Phone.LABEL,
            ContactsContract.CommonDataKinds.Phone.IS_SUPER_PRIMARY,
        )
        buildList {
            context.contentResolver.query(phone, columns, null, null, null)?.use { row ->
                while (row.moveToNext()) {
                    val type = ContactsContract.CommonDataKinds.Phone.getTypeLabel(context.resources, row.getInt(2), row.getString(3))
                    add(PhoneEntry(row.getString(0) ?: continue, row.getString(1) ?: continue, type.toString().lowercase(), row.getInt(4) != 0))
                }
            }
        }
    }

    private suspend fun person(who: String): Pair<PhoneEntry?, ActionResult?> {
        val book = if (has(Manifest.permission.READ_CONTACTS)) phoneBook() else emptyList()
        return when (val match = matchContact(who, book)) {
            is ContactMatch.One -> match.entry to null
            is ContactMatch.Ask -> null to failed("Nobody was contacted. It is not certain who “$who” is. Ask the person which they mean: ${match.options.joinToString("; ")}.")
            ContactMatch.None -> null to failed(
                if (has(Manifest.permission.READ_CONTACTS)) "No contact is called “$who”." else "Vasu may not see contacts yet. It can be allowed under Access.",
            )
        }
    }

    private suspend fun callContact(who: String): ActionResult {
        if (!packages.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return failed("This device cannot make phone calls. It could be done from a paired phone.")
        val (person, problem) = person(who)
        if (person == null) return problem!!
        val number = Uri.fromParts("tel", person.number, null)
        return if (has(Manifest.permission.CALL_PHONE)) open(Intent(Intent.ACTION_CALL, number)) ?: done("Calling ${person.name}.")
        else open(Intent(Intent.ACTION_DIAL, number)) ?: done("The dialler is open with ${person.name}'s number. The person has to press call.")
    }

    private suspend fun sendMessage(who: String, text: String, sms: Boolean): ActionResult {
        val (person, problem) = person(who)
        if (person == null) return problem!!
        return if (sms) sendSms(person, text) else sendWhatsApp(person, text)
    }

    private suspend fun sendSms(person: PhoneEntry, text: String): ActionResult {
        if (!packages.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return failed("This device cannot send SMS. WhatsApp may work.")
        if (!has(Manifest.permission.SEND_SMS)) {
            return open(Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", person.number, null)).putExtra("sms_body", text))
                ?: done("The message to ${person.name} is written but not sent. The person has to press send. SMS can be allowed under Access.")
        }
        val action = "${context.packageName}.SMS_SENT.${System.nanoTime()}"
        val sent = CompletableDeferred<Boolean>()
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                sent.complete(resultCode == android.app.Activity.RESULT_OK)
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
        try {
            val manager = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else @Suppress("DEPRECATION") SmsManager.getDefault()
            val parts = manager.divideMessage(text)
            val report = PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), PendingIntent.FLAG_IMMUTABLE)
            // One report, for the last part: earlier parts are sent before it.
            manager.sendMultipartTextMessage(person.number, null, parts, ArrayList(List(parts.size) { if (it == parts.lastIndex) report else null }), null)
            return when (withTimeoutOrNull(20_000) { sent.await() }) {
                true -> done("The SMS to ${person.name} was sent.")
                false -> failed("The SMS to ${person.name} could not be sent. There may be no signal or balance.")
                null -> done("The SMS to ${person.name} was handed to the network, which has not confirmed it yet.")
            }
        } finally {
            context.unregisterReceiver(receiver)
        }
    }

    private suspend fun sendWhatsApp(person: PhoneEntry, text: String): ActionResult {
        val app = listOf("com.whatsapp", "com.whatsapp.w4b").firstOrNull(::installed) ?: return failed("WhatsApp is not installed on this device.")
        val number = international(person.number) ?: return failed("The number saved for ${person.name} has no country code, so WhatsApp cannot use it.")
        val uri = Uri.parse("https://api.whatsapp.com/send").buildUpon()
            .appendQueryParameter("phone", number.filter(Char::isDigit)).appendQueryParameter("text", text).build()
        open(Intent(Intent.ACTION_VIEW, uri).setPackage(app))?.let { return it }

        val control = screen
            ?: return done("The message to ${person.name} is written in WhatsApp but not sent. The person has to press send. With Screen control allowed under Access, Vasu can press it.")
        fun entry() = control.find { it.viewIdResourceName == "$app:id/entry" }
        fun written(node: AccessibilityNodeInfo?) = node?.text?.toString()?.trim() == text.trim()

        val pressed = withTimeoutOrNull(15_000) {
            while (true) {
                delay(500)
                // Send only what was approved, never a draft that was there before.
                if (control.packageOnScreen != app || !written(entry())) continue
                val send = control.find { it.viewIdResourceName == "$app:id/send" } ?: continue
                if (control.press(send)) return@withTimeoutOrNull true
            }
            @Suppress("UNREACHABLE_CODE") false
        } ?: false
        if (pressed) {
            val gone = withTimeoutOrNull(4_000) {
                while (written(entry())) delay(250)
                true
            }
            if (gone == true) return done("Sent to ${person.name} on WhatsApp.")
        }
        return done("The message to ${person.name} is open in WhatsApp, but it was not confirmed as sent. Ask the person to look and press send. ${person.name} may not be on WhatsApp.")
    }

    private fun international(number: String): String? {
        val phone = context.getSystemService(TelephonyManager::class.java)
        val country = listOf(phone?.simCountryIso, phone?.networkCountryIso, Locale.getDefault().country).firstOrNull { !it.isNullOrEmpty() } ?: "IN"
        return PhoneNumberUtils.formatNumberToE164(number, country.uppercase())
    }

    // ── Reading and pressing ──

    private fun readNotifications(appName: String?): ActionResult {
        val listener = VasuNotificationListener.instance
            ?: return failed("Vasu may not read notifications yet. It can be allowed under Access, “Read notifications”.")
        val wanted = appName?.lowercase()?.replace(" ", "")
        val items = listener.current().filter { wanted == null || wanted in it.app.lowercase().replace(" ", "") }
        if (items.isEmpty()) return done(if (appName == null) "There are no notifications." else "There are no notifications from $appName.")
        val shown = items.take(30)
        val more = if (items.size > shown.size) "\n(${items.size - shown.size} older ones left out)" else ""
        return done(shown.joinToString("\n") { "[${it.app}] ${it.title}: ${it.text}" } + more)
    }

    private fun control(): Pair<VasuAccessibilityService?, ActionResult?> =
        screen?.let { it to null } ?: (null to failed("Vasu may not control the screen yet. It can be allowed under Access, “Screen control”."))

    private fun readScreen(): ActionResult {
        val (control, problem) = control()
        if (control == null) return problem!!
        val app = control.packageOnScreen
        if (app == context.packageName) return failed("Vasu itself is on screen. The person has to open the app they mean first.")
        if (isMoneyApp(app)) return failed("This is a payment or banking app, and Vasu does not read those.")
        val text = control.readScreen()
        return if (text.isEmpty()) failed("This app does not let its screen be read.") else done("App: ${label(app)}\n$text")
    }

    private fun label(packageName: String) =
        runCatching { packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)).toString() }.getOrDefault(packageName)

    private suspend fun screenAction(action: String): ActionResult {
        val (control, problem) = control()
        if (control == null) return problem!!
        val ok = when (action) {
            "back" -> control.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            "home" -> control.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME)
            "recents" -> control.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_RECENTS)
            "notifications" -> control.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS)
            "scroll_down" -> control.scroll(true)
            "scroll_up" -> control.scroll(false)
            else -> return failed("Unknown action.")
        }
        delay(400)
        return if (ok) done("Done.") else failed(if (action.startsWith("scroll")) "There is nothing to scroll here." else "Android refused that.")
    }

    private suspend fun tap(label: String, typeText: String?): ActionResult {
        val (control, problem) = control()
        if (control == null) return problem!!
        val app = control.packageOnScreen
        if (app == context.packageName) return failed("Vasu itself is on screen. The person has to open the app they mean first.")
        if (isMoneyAction(app, label)) return failed("Vasu does not press anything that pays or buys. The person has to do this step themselves.")

        if (typeText != null) {
            val field = control.findLabel(label)?.takeIf { it.isEditable }
                ?: control.find { it.isEditable && it.isFocused }
                ?: control.find { it.isEditable }
                ?: return failed("There is no text field on this screen.")
            if (field.isPassword) return failed("That is a password field, and Vasu does not fill those in.")
            return if (control.type(field, typeText)) done("Typed it. It has not been submitted.") else failed("The field did not accept the text.")
        }
        val item = control.findLabel(label) ?: return failed("Nothing on this screen is called “$label”.")
        // The label asked for may only be part of what the button says.
        val says = (item.text ?: item.contentDescription ?: "").toString()
        if (isMoneyAction(app, says)) return failed("Vasu does not press anything that pays or buys. The person has to do this step themselves.")
        if (!control.press(item)) return failed("“$label” is there, but cannot be pressed.")
        delay(600)
        return done("Pressed “$label”.")
    }

    private companion object {
        const val YOUTUBE = "com.google.android.youtube"
        const val CHROME = "com.android.chrome"
        const val MAPS = "com.google.android.apps.maps"
        val NEEDS_APPROVAL = setOf("call_contact", "send_message", "tap_on_screen")
        val WHILE_LOCKED = setOf("media_control", "set_volume", "set_flashlight", "device_status")
    }
}

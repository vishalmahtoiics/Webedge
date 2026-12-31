package com.webedge.vasu.device

import com.webedge.vasu.voice.words

/** Decisions about names and text, kept apart from Android so each can be tested. */

private fun squash(name: String) = words(name).joinToString("")

/**
 * The best app for a spoken name, or null. "youtube" is YouTube and not
 * YouTube Music; "whats app" is WhatsApp; "chrome" is Google Chrome.
 */
fun <T> bestApp(spoken: String, apps: List<Pair<String, T>>): T? {
    val asked = squash(spoken.lowercase().removeSuffix(" app"))
    if (asked.isEmpty()) return null
    fun score(label: String): Int {
        val name = squash(label)
        return when {
            name == asked -> 1000
            asked in words(label) -> 700
            name.startsWith(asked) && asked.length >= 3 -> 600
            asked.length >= 4 && asked in name -> 400
            name.length >= 4 && name in asked -> 300
            asked.length >= 5 && distance(name, asked) <= 1 + asked.length / 8 -> 200
            else -> 0
        } - if (name == asked) 0 else name.length.coerceAtMost(60)
    }
    return apps.map { it to score(it.first) }.filter { it.second > 0 }.maxByOrNull { it.second }?.first?.second
}

fun distance(a: String, b: String): Int {
    var row = IntArray(b.length + 1) { it }
    for (i in a.indices) {
        val next = IntArray(b.length + 1)
        next[0] = i + 1
        for (j in b.indices) next[j + 1] = minOf(next[j] + 1, row[j + 1] + 1, row[j] + if (a[i] == b[j]) 0 else 1)
        row = next
    }
    return row[b.length]
}

data class PhoneEntry(val name: String, val number: String, val label: String = "", val primary: Boolean = false)

sealed interface ContactMatch {
    data class One(val entry: PhoneEntry) : ContactMatch
    /** More than one person or number fits, or only something similar does. */
    data class Ask(val options: List<String>) : ContactMatch
    data object None : ContactMatch
}

private val DIALLED = Regex("^\\+?[0-9 ()\\-.]{3,20}$")

/**
 * Who a spoken name means. It never guesses: the person approved a name, so
 * reaching somebody whose name is only similar would not be what they approved.
 */
fun matchContact(spoken: String, contacts: List<PhoneEntry>): ContactMatch {
    val text = spoken.trim()
    if (DIALLED.matches(text) && text.count(Char::isDigit) >= 3) {
        return ContactMatch.One(PhoneEntry(text, text.filter { it.isDigit() || it == '+' }))
    }
    val asked = words(text)
    if (asked.isEmpty()) return ContactMatch.None

    val exact = contacts.filter { words(it.name) == asked }
    val found = exact.ifEmpty { contacts.filter { entry -> words(entry.name).let { name -> asked.all { it in name } } } }
    if (found.isEmpty()) {
        val similar = contacts.map { it.name }.distinct().filter { name ->
            words(name).any { w -> asked.any { a -> a.length >= 3 && (w.startsWith(a) || distance(w, a) <= if (a.length > 4) 2 else 1) } }
        }
        return if (similar.isEmpty()) ContactMatch.None else ContactMatch.Ask(similar.take(6))
    }
    val people = found.groupBy { it.name }
    if (people.size > 1) return ContactMatch.Ask(people.keys.take(6))

    // One number written two ways, "+91 98…" and "098…", is one number.
    val numbers = found.distinctBy { e -> e.number.filter(Char::isDigit).takeLast(10) }
    val chosen = numbers.singleOrNull() ?: numbers.singleOrNull { it.primary }
        ?: numbers.filter { it.label.equals("mobile", ignoreCase = true) }.singleOrNull()
    return chosen?.let { ContactMatch.One(it) }
        ?: ContactMatch.Ask(numbers.take(6).map { "${it.name} (${it.label.ifEmpty { "number" }} ending ${it.number.filter(Char::isDigit).takeLast(4)})" })
}

private val CODE_WORD = Regex("(?i)\\b(otp|one[- ]?time|passcode|verification|verify|security code|login code|cvv|pin|password)\\b|ओटीपी")
private val CODE = Regex("(?<![\\p{L}\\d])(?:\\d[ -]?){3,7}\\d(?![\\p{L}\\d])")

/** One-time codes are never passed on, whoever asked for the notifications. */
fun hideCodes(text: String): String = if (CODE_WORD.containsMatchIn(text)) CODE.replace(text, "••••") else text

private val MONEY_APPS = listOf(
    "com.google.android.apps.nbu.paisa.user", "com.phonepe.app", "net.one97.paytm", "in.org.npci.upiapp",
    "in.amazon.mShop.android.shopping.pay", "com.google.android.apps.walletnfcrel", "com.paypal.android.p2pmobile",
    "com.dreamplug.androidapp", "com.mobikwik_new", "com.freecharge.android",
)
private val BANK_PACKAGE = Regex("(?i)(bank|\\bupi|wallet|paytm|paisa|payment)")
private val MONEY_LABEL = Regex(
    "(?i)\\b(pay|pay now|buy|buy now|purchase|place (your )?order|order now|checkout|check out|transfer|send money|subscribe|donate|proceed to pay|confirm payment|add money|withdraw)\\b|₹|भुगतान|खरीदें",
)

fun isMoneyApp(packageName: String): Boolean = packageName in MONEY_APPS || BANK_PACKAGE.containsMatchIn(packageName)

/** Whether pressing this could spend money. It is refused here, whatever the panel or the model says. */
fun isMoneyAction(packageName: String, label: String): Boolean = isMoneyApp(packageName) || MONEY_LABEL.containsMatchIn(label)

/** A search result in YouTube that plays, rather than an advertisement or a channel. */
fun isPlayableResult(description: String): Boolean {
    if (Regex("(?i)\\b(sponsored|advertisement|ad)\\b").containsMatchIn(description)) return false
    return Regex("(?i)play video|play short|\\d+ (minutes?|seconds?|hours?)\\b").containsMatchIn(description)
}

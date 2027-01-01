package com.webedge.vasu.voice

private val WORD = Regex("[\\p{L}\\p{M}\\p{N}]+")

fun words(text: String): List<String> = WORD.findAll(text.lowercase()).map { it.value }.toList()

/** Whether someone said one of `names`, on its own rather than inside another word. */
fun mentions(text: String, names: List<String>): Boolean {
    val said = words(text)
    return names.map(::words).any { name -> name.isNotEmpty() && said.windowed(name.size).any { it == name } }
}

/**
 * Whether what the microphone heard is the assistant's own voice.
 *
 * Echo cancellation is good but not perfect, and a scrap of the reply coming
 * back would otherwise interrupt the reply it is a scrap of.
 */
fun isEcho(heard: String, spoken: String): Boolean {
    val h = words(heard)
    if (h.isEmpty()) return true
    if (h.size <= 2 && h.any { it in STOP_WORDS }) return false
    val s = words(spoken)
    val exact = s.toSet()
    // The recognizer may write Hindi in Latin letters, or English in Hindi ones: then compare how it sounds.
    val sounds = listOf(false, true).associateWith { hindi -> s.filter { it.hindi() == hindi }.map(::sound).toSet() }
    return h.count { it in exact || sound(it) in sounds.getValue(!it.hindi()) } >= h.size * 0.7
}

private fun String.hindi() = any { it in '\u0900'..'\u097F' }

/** The consonants of a word, roughly, the same for "gaana", "gana" and "गाना". */
internal fun sound(word: String): String {
    val latin = if (word.hindi()) word.map { DEVANAGARI[it] ?: "" }.joinToString("") else word
    return latin
        .replace("sh", "s").replace("ch", "c").replace("ph", "f").replace(Regex("(?<=[kgcjtdpb])h"), "")
        .replace('d', 't').replace('w', 'v').replace('z', 'j').replace('q', 'k').replace('x', 'k').replace('m', 'n').replace(Regex("[aeiouy]"), "")
        .replace(Regex("(.)\\1+"), "$1")
        // A nasal at the end is often not written: "hain" and "hai".
        .let { if (it.length > 1) it.removeSuffix("n") else it }
        .ifEmpty { word }
}

private val DEVANAGARI = mapOf(
    'क' to "k", 'ख' to "k", 'ग' to "g", 'घ' to "g", 'च' to "c", 'छ' to "c", 'ज' to "j", 'झ' to "j",
    'ट' to "t", 'ठ' to "t", 'ड' to "d", 'ढ' to "d", 'ण' to "n", 'त' to "t", 'थ' to "t", 'द' to "d", 'ध' to "d", 'न' to "n",
    'प' to "p", 'फ' to "f", 'ब' to "b", 'भ' to "b", 'म' to "n", 'र' to "r", 'ल' to "l", 'व' to "v",
    'श' to "s", 'ष' to "s", 'स' to "s", 'ह' to "h", 'ं' to "n", 'ँ' to "n",
)

/** Enough to stop talking for: a word that means stop, or more than a stray sound. */
fun isInterruption(heard: String, spoken: String): Boolean {
    val h = words(heard)
    if (h.any { it in STOP_WORDS } && h.size <= 3) return true
    return (h.size >= 2 || heard.trim().length >= 6) && !isEcho(heard, spoken)
}

/** Nothing but "stop". */
fun isStop(text: String): Boolean = words(text).let { it.isNotEmpty() && it.all { w -> w in STOP_WORDS } }

private val STOP_WORDS = setOf("stop", "wait", "ruko", "ruk", "bas", "chup", "रुको", "रुक", "बस", "चुप")

private val YES = setOf(
    "yes", "yeah", "yep", "yup", "sure", "ok", "okay", "confirm", "approve", "haan", "han", "haa", "ha", "ji",
    "हाँ", "हां", "हा", "जी", "ठीक",
)
private val NO = setOf(
    "no", "nope", "nah", "cancel", "dont", "stop", "wait", "not", "never", "nahi", "nahin", "nai", "mat", "ruko", "na",
    "नहीं", "नही", "मत", "रुको", "ना",
)
/** Approval without a "yes" in it. */
private val GO = listOf("go ahead", "send it", "do it", "bhej do", "kar do", "भेज दो", "कर दो").map(::words)
private val FILLER = setOf(
    "please", "do", "it", "go", "ahead", "send", "call", "kar", "karo", "de", "bhej", "theek", "thik", "hai", "that", "s", "fine", "right",
    "press", "read", "कर", "करो", "दो", "है", "भेज", "now", "correct", "him", "her", "them",
)

/**
 * Approval by voice: true, false, or null when it was neither.
 *
 * Any "no" wins. "Yes" counts only when nothing else of substance was said:
 * "yes but change the time" is a new request, not approval of the old one.
 */
fun spokenAnswer(text: String): Boolean? {
    val said = words(text.replace("’", "'").replace("don't", "dont"))
    if (said.any { it in NO }) return if (said.size <= 5) false else null
    if (said.none { it in YES } && GO.none { go -> said.windowed(go.size).any { it == go } }) return null
    return if (said.all { it in YES || it in FILLER }) true else null
}

package com.webedge.vasu.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** What the panel sends. A newer panel may add fields, so unknown ones are ignored. */
val AppJson = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

@Serializable
data class DeviceConfig(
    val enabled: Boolean = false,
    /** False until the owner has added an AI key in the panel. */
    val ready: Boolean = false,
    val assistantName: String = "Vasu",
    val nameAliases: List<String> = emptyList(),
    val ownerName: String = "",
    val preferredName: String? = null,
    val language: String? = null,
    val speechToText: String = "device",
    val textToSpeech: String = "device",
    val nearby: NearbyConfig = NearbyConfig(),
    val persona: Persona? = null,
    val personas: List<Persona> = emptyList(),
    val capabilities: List<CapabilityInfo> = emptyList(),
) {
    val names: List<String> get() = listOf(assistantName) + nameAliases
}

@Serializable
data class NearbyConfig(val enabled: Boolean = false, val speakers: Boolean = false)

@Serializable
data class Persona(
    val id: String,
    val name: String,
    val description: String = "",
    val voiceGender: String = "NEUTRAL",
    val speed: Float = 1f,
    val pitch: Float = 1f,
)

@Serializable
data class CapabilityInfo(
    val key: String,
    val label: String,
    val group: String = "",
    val needs: String? = null,
    val enabled: Boolean = true,
    val confirm: Boolean = false,
)

@Serializable
data class PairedDevice(
    val id: String,
    val name: String,
    val model: String? = null,
    val formFactor: String? = null,
    val online: Boolean = false,
    val lastSeenAt: String? = null,
)

@Serializable
data class Conversation(
    val id: String,
    val kind: String = "CHAT",
    val title: String = "",
    val summary: String? = null,
    val keyPoints: List<String> = emptyList(),
    val consentAt: String? = null,
    val endedAt: String? = null,
    val lastMessageAt: String = "",
    val deviceName: String? = null,
    val messageCount: Int = 0,
) {
    val isNearby get() = kind == "NEARBY"
}

@Serializable
data class ActionNote(val name: String = "", val summary: String = "", val outcome: String = "done")

@Serializable
data class Message(
    val id: String,
    val conversationId: String = "",
    val role: String = "USER",
    val content: String = "",
    val speaker: String? = null,
    val interrupted: Boolean = false,
    val actions: List<ActionNote>? = null,
    val createdAt: String = "",
) {
    val isUser get() = role == "USER"
}

@Serializable
data class Memory(val id: String, val content: String)

@Serializable
data class ConversationPage(val total: Int = 0, val items: List<Conversation> = emptyList())

@Serializable
data class ConversationDetail(val conversation: Conversation, val hasMore: Boolean = false, val messages: List<Message> = emptyList())

@Serializable
data class SummaryResult(val summary: String, val keyPoints: List<String> = emptyList())

@Serializable
data class PairResult(val deviceToken: String, val deviceId: String)

@Serializable
data class ErrorBody(val error: ErrorDetail)

@Serializable
data class ErrorDetail(val code: String = "", val message: String = "")

/** A request to do something on this device. */
data class ToolCall(
    val callId: String,
    val name: String,
    val args: JsonObject,
    /** The person approved this exact action. */
    val approved: Boolean,
    /** The other device it was asked from, or null when it was this one. */
    val requestedBy: String?,
) {
    fun str(key: String): String? = args[key]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    fun int(key: String): Int? = args[key]?.jsonPrimitive?.intOrNull
    fun bool(key: String): Boolean? = args[key]?.jsonPrimitive?.booleanOrNull
}

sealed interface ServerEvent {
    data class Config(val config: DeviceConfig, val first: Boolean) : ServerEvent
    data class Devices(val devices: List<PairedDevice>, val thisDeviceId: String) : ServerEvent
    data class TurnStarted(val turnId: String, val conversationId: String?) : ServerEvent
    data class TurnDelta(val turnId: String, val text: String) : ServerEvent
    data class TurnDone(val turnId: String, val messageId: String?, val text: String, val interrupted: Boolean) : ServerEvent
    /** Say this with the device's own voice. */
    data class Speak(val turnId: String, val index: Int, val text: String) : ServerEvent
    data class AudioBegin(val turnId: String, val index: Int, val text: String, val sampleRate: Int) : ServerEvent
    data class AudioEnd(val turnId: String, val index: Int) : ServerEvent
    data class Failed(val code: String, val message: String, val turnId: String?) : ServerEvent
    data class Notice(val message: String) : ServerEvent
    data class ConfirmRequest(val turnId: String, val callId: String, val capability: String, val summary: String, val expiresInMs: Long) : ServerEvent
    data class ConfirmWithdrawn(val callId: String) : ServerEvent
    data class Call(val call: ToolCall) : ServerEvent
    data object ListenStarted : ServerEvent
    data class ListenStopped(val problem: String?) : ServerEvent
    data class HeardPartial(val text: String) : ServerEvent
    data class HeardFinal(val text: String) : ServerEvent
    data class NearbyStarted(val conversationId: String, val cloud: Boolean) : ServerEvent
    data class NearbyState(val paused: Boolean) : ServerEvent
    data class NearbySegment(val id: String, val speaker: String?, val text: String) : ServerEvent
    data class NearbyMerged(val from: String, val to: String) : ServerEvent
    data class NearbyStopped(val conversationId: String) : ServerEvent
    data class MessageSaved(val message: Message) : ServerEvent
    data class ConversationChanged(val id: String) : ServerEvent
    /** `id` is null when several were deleted at once. */
    data class ConversationDeleted(val id: String?) : ServerEvent
}

/** Null for a message this version does not know. */
fun parseEvent(raw: String): ServerEvent? = runCatching {
    val o = AppJson.parseToJsonElement(raw).jsonObject
    fun opt(key: String) = o[key]?.jsonPrimitive?.contentOrNull
    fun s(key: String) = requireNotNull(opt(key)) { key }
    fun n(key: String) = requireNotNull(o[key]?.jsonPrimitive?.intOrNull) { key }
    fun <T> obj(key: String, decode: (JsonElement) -> T) = decode(o.getValue(key))

    when (val type = s("type")) {
        "ready", "config" -> ServerEvent.Config(obj("config") { AppJson.decodeFromJsonElement(it) }, type == "ready")
        "devices" -> ServerEvent.Devices(obj("devices") { AppJson.decodeFromJsonElement(it) }, s("thisDeviceId"))
        "turn.started" -> ServerEvent.TurnStarted(s("turnId"), opt("conversationId"))
        "turn.delta" -> ServerEvent.TurnDelta(s("turnId"), s("text"))
        "turn.done" -> ServerEvent.TurnDone(s("turnId"), opt("messageId"), s("text"), o["interrupted"]?.jsonPrimitive?.booleanOrNull ?: false)
        "speak" -> ServerEvent.Speak(s("turnId"), n("index"), s("text"))
        "audio.begin" -> ServerEvent.AudioBegin(s("turnId"), n("index"), s("text"), n("sampleRate"))
        "audio.end" -> ServerEvent.AudioEnd(s("turnId"), n("index"))
        "error" -> ServerEvent.Failed(s("code"), s("message"), opt("turnId"))
        "notice" -> ServerEvent.Notice(s("message"))
        "confirm.request" -> ServerEvent.ConfirmRequest(s("turnId"), s("callId"), s("capability"), s("summary"), n("expiresInMs").toLong())
        "confirm.withdrawn" -> ServerEvent.ConfirmWithdrawn(s("callId"))
        "tool.call" -> ServerEvent.Call(
            ToolCall(s("callId"), s("name"), o["args"]?.jsonObject ?: JsonObject(emptyMap()), o.getValue("approved").jsonPrimitive.boolean, opt("requestedBy")),
        )
        "listen.started" -> ServerEvent.ListenStarted
        "listen.stopped" -> ServerEvent.ListenStopped(opt("problem"))
        "heard.partial" -> ServerEvent.HeardPartial(s("text"))
        "heard.final" -> ServerEvent.HeardFinal(s("text"))
        "nearby.started" -> ServerEvent.NearbyStarted(s("conversationId"), o.getValue("cloud").jsonPrimitive.boolean)
        "nearby.state" -> ServerEvent.NearbyState(s("state") == "paused")
        "nearby.segment" -> ServerEvent.NearbySegment(s("id"), opt("speaker"), s("text"))
        "nearby.merged" -> ServerEvent.NearbyMerged(s("from"), s("to"))
        "nearby.stopped" -> ServerEvent.NearbyStopped(s("conversationId"))
        "message.saved" -> ServerEvent.MessageSaved(obj("message") { AppJson.decodeFromJsonElement(it) })
        "conversation.changed" -> ServerEvent.ConversationChanged(s("id"))
        "conversation.deleted" -> ServerEvent.ConversationDeleted(opt("id"))
        else -> null
    }
}.getOrNull()

/** One piece of spoken audio: [4 bytes of the turn id][2 bytes sentence][PCM16]. */
class AudioFrame(val turnHead: String, val index: Int, val pcm: ByteArray)

fun parseAudioFrame(bytes: ByteArray): AudioFrame? {
    if (bytes.size < 6) return null
    val head = bytes.take(4).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    val index = ((bytes[4].toInt() and 0xff) shl 8) or (bytes[5].toInt() and 0xff)
    return AudioFrame(head, index, bytes.copyOfRange(6, bytes.size))
}

fun turnHead(turnId: String) = turnId.replace("-", "").take(8).lowercase()

/** "speaker_0" is "Speaker 1" to everyone but the recognizer. */
fun speakerLabel(speaker: String?): String =
    speaker?.removePrefix("speaker_")?.toIntOrNull()?.let { "Speaker ${it + 1}" } ?: "Someone"

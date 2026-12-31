package com.webedge.vasu.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

/** Something to tell the person. `code` is the panel's own. */
class ApiException(val code: String, message: String) : IOException(message)

data class DeviceInfo(val name: String, val model: String, val formFactor: String, val osVersion: String, val appVersion: String)

class Api(private val http: OkHttpClient) {
    /** Trades the code shown in the panel for this device's own token. */
    suspend fun pair(server: String, code: String, device: DeviceInfo): Link {
        val body = buildJsonObject {
            put("code", code.trim().uppercase())
            put("device", buildJsonObject {
                put("name", device.name)
                put("model", device.model)
                put("formFactor", device.formFactor)
                put("osVersion", device.osVersion)
                put("appVersion", device.appVersion)
            })
        }
        val result: PairResult = AppJson.decodeFromString(send(url(server, "pair"), null, "POST", body))
        return Link(server, result.deviceToken, result.deviceId)
    }

    suspend fun conversations(link: Link, kind: String?, search: String, skip: Int): ConversationPage {
        val url = url(link.server, "conversations").newBuilder().apply {
            kind?.let { addQueryParameter("kind", it) }
            if (search.isNotBlank()) addQueryParameter("search", search.trim())
            addQueryParameter("skip", skip.toString())
            addQueryParameter("take", "30")
        }.build()
        return AppJson.decodeFromString(send(url, link))
    }

    suspend fun conversation(link: Link, id: String, before: String? = null): ConversationDetail {
        val url = url(link.server, "conversations", id).newBuilder().apply {
            before?.let { addQueryParameter("before", it) }
            addQueryParameter("take", "60")
        }.build()
        return AppJson.decodeFromString(send(url, link))
    }

    suspend fun deleteConversation(link: Link, id: String) {
        send(url(link.server, "conversations", id), link, "DELETE")
    }

    suspend fun deleteAllConversations(link: Link) {
        send(url(link.server, "conversations"), link, "DELETE")
    }

    suspend fun summarize(link: Link, id: String): SummaryResult =
        AppJson.decodeFromString(send(url(link.server, "conversations", id, "summary"), link, "POST"))

    suspend fun setPersona(link: Link, id: String) {
        send(url(link.server, "profile"), link, "PATCH", buildJsonObject { put("personaId", id) })
    }

    suspend fun setPreferredName(link: Link, name: String) {
        val value = name.trim().takeIf { it.isNotEmpty() }
        send(url(link.server, "profile"), link, "PATCH", buildJsonObject { put("preferredName", JsonPrimitive(value)) })
    }

    suspend fun memories(link: Link): List<Memory> = AppJson.decodeFromString(send(url(link.server, "memories"), link))

    suspend fun forget(link: Link, id: String) {
        send(url(link.server, "memories", id), link, "DELETE")
    }

    suspend fun revokeDevice(link: Link, id: String) {
        send(url(link.server, "devices", id), link, "DELETE")
    }

    private fun url(server: String, vararg path: String): HttpUrl =
        server.toHttpUrl().newBuilder().addPathSegments("api/v1/assistant").apply { path.forEach { addPathSegment(it) } }.build()

    private suspend fun send(url: HttpUrl, link: Link?, method: String = "GET", body: JsonObject? = null): String =
        withContext(Dispatchers.IO) {
            val payload = when {
                body != null -> body.toString().toRequestBody(JSON)
                method == "POST" || method == "PATCH" -> "{}".toRequestBody(JSON)
                else -> null
            }
            val request = Request.Builder().url(url).method(method, payload)
                .apply { link?.let { header("Authorization", "Bearer ${it.token}") } }
                .build()
            val response = try {
                http.newCall(request).execute()
            } catch (_: IOException) {
                throw ApiException("OFFLINE", "Could not reach your WebEdge Panel. Check the address and your connection.")
            }
            response.use {
                val text = it.body.string()
                if (it.isSuccessful) return@withContext text
                // A page instead of an answer means the address is some other site, or an older panel.
                val error = runCatching { AppJson.decodeFromString<ErrorBody>(text).error }.getOrNull()
                    ?: throw ApiException("NOT_THE_PANEL", "That address did not answer as a WebEdge Panel with the assistant installed.")
                throw ApiException(error.code, error.message)
            }
        }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}

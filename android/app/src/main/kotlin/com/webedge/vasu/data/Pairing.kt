package com.webedge.vasu.data

import java.net.URI
import java.net.URLDecoder

data class PairingLink(val server: String, val code: String)

/** The panel's origin from whatever was typed, or null when it is not an https address. */
fun panelOrigin(typed: String): String? {
    val text = typed.trim()
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null
    val uri = runCatching { URI(if ("://" in text) text else "https://$text") }.getOrNull() ?: return null
    // A device token over plain http can be read by anyone on the same network.
    if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrEmpty() || uri.userInfo != null) return null
    return "https://${uri.host.lowercase()}${if (uri.port in 1..65535 && uri.port != 443) ":${uri.port}" else ""}"
}

/** vasu://pair?server=…&code=… as the panel's "open in the app" link sends it. */
fun parsePairingLink(link: String): PairingLink? {
    val uri = runCatching { URI(link) }.getOrNull() ?: return null
    if (uri.scheme != "vasu" || uri.host != "pair") return null
    val query = uri.rawQuery.orEmpty().split("&").mapNotNull { part ->
        val (k, v) = part.split("=", limit = 2).takeIf { it.size == 2 } ?: return@mapNotNull null
        k to URLDecoder.decode(v, "UTF-8")
    }.toMap()
    return PairingLink(panelOrigin(query["server"].orEmpty()) ?: return null, query["code"] ?: return null)
}

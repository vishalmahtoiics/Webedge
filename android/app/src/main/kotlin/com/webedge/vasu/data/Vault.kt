package com.webedge.vasu.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Which panel this device belongs to, and the token that proves it. */
data class Link(val server: String, val token: String, val deviceId: String)

interface Vault {
    fun load(): Link?
    fun save(link: Link)
    fun clear()
}

/** Keeps the device token encrypted with a key that never leaves Android's keystore. */
class KeystoreVault(context: Context) : Vault {
    private val prefs = context.getSharedPreferences("link", Context.MODE_PRIVATE)

    override fun load(): Link? {
        val server = prefs.getString("server", null) ?: return null
        val deviceId = prefs.getString("device", null) ?: return null
        val sealed = prefs.getString("token", null) ?: return null
        // The keystore can lose its key, after a restore for one. Pairing again is the way back.
        val token = runCatching { open(sealed) }.getOrNull() ?: return null
        return Link(server, token, deviceId)
    }

    override fun save(link: Link) = prefs.edit {
        putString("server", link.server)
        putString("device", link.deviceId)
        putString("token", seal(link.token))
    }

    override fun clear() = prefs.edit { clear() }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    private fun seal(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return encode(cipher.iv) + "." + encode(cipher.doFinal(plain.toByteArray()))
    }

    private fun open(sealed: String): String {
        val (iv, body) = sealed.split(".").map { Base64.decode(it, Base64.NO_WRAP) }
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        return String(cipher.doFinal(body))
    }

    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val ALIAS = "vasu-device-token"
        const val TRANSFORM = "AES/GCM/NoPadding"
    }
}

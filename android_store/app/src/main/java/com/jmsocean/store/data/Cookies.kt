package com.jmsocean.store.data

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The JMS login session (cookie jms_session), kept over restarts. Saved encrypted with a key of the
 * Android Keystore and left out of backups (res/xml), so a copied file cannot be used to log in.
 */
class PersistentCookieJar : CookieJar {
    private val store = ConcurrentHashMap<String, MutableList<Cookie>>()
    private var prefs: SharedPreferences? = null

    /** Loads saved cookies. Call once before the first request. */
    fun init(context: Context) {
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        store.clear()
        val stored = p.getString(KEY, null) ?: return
        // Undecryptable (key lost, file restored onto another phone, or an older
        // plaintext build): drop it — the user simply logs in again.
        val raw = CookieCrypto.decrypt(stored)
        if (raw == null) {
            p.edit().remove(KEY).apply()
            return
        }
        runCatching {
            val arr = JSONArray(raw)
            val now = System.currentTimeMillis()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val expiresAt = o.getLong("expiresAt")
                if (expiresAt <= now) continue
                val b = Cookie.Builder()
                    .name(o.getString("name"))
                    .value(o.getString("value"))
                    .path(o.optString("path", "/"))
                    .expiresAt(expiresAt)
                val domain = o.getString("domain")
                if (o.optBoolean("hostOnly", true)) b.hostOnlyDomain(domain) else b.domain(domain)
                if (o.optBoolean("secure", false)) b.secure()
                if (o.optBoolean("httpOnly", false)) b.httpOnly()
                store.getOrPut(o.getString("host")) { mutableListOf() }.add(b.build())
            }
        }
    }

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        val list = store.getOrPut(url.host) { mutableListOf() }
        synchronized(list) {
            for (c in cookies) {
                list.removeAll { it.name == c.name }
                // An expired Set-Cookie is how the server clears a cookie.
                if (c.expiresAt > System.currentTimeMillis()) list.add(c)
            }
        }
        persist()
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val list = store[url.host] ?: return emptyList()
        val now = System.currentTimeMillis()
        return synchronized(list) { list.filter { it.expiresAt > now && it.matches(url) } }
    }

    /** True when an unexpired login session cookie is held for the API host. */
    fun hasSession(host: String): Boolean {
        val list = store[host] ?: return false
        val now = System.currentTimeMillis()
        return synchronized(list) { list.any { it.name == SESSION_COOKIE && it.expiresAt > now } }
    }

    fun clear() {
        store.clear()
        prefs?.edit()?.remove(KEY)?.apply()
    }

    private fun persist() {
        val p = prefs ?: return
        val arr = JSONArray()
        for ((host, list) in store) {
            val snapshot = synchronized(list) { list.toList() }
            for (c in snapshot) {
                arr.put(
                    JSONObject()
                        .put("host", host)
                        .put("name", c.name)
                        .put("value", c.value)
                        .put("domain", c.domain)
                        .put("path", c.path)
                        .put("expiresAt", c.expiresAt)
                        .put("secure", c.secure)
                        .put("httpOnly", c.httpOnly)
                        .put("hostOnly", c.hostOnly)
                )
            }
        }
        val encrypted = CookieCrypto.encrypt(arr.toString())
        if (encrypted == null) {
            p.edit().remove(KEY).apply() // never fall back to storing plaintext
            return
        }
        p.edit().putString(KEY, encrypted).apply()
    }

    companion object {
        private const val PREFS = "store_cookies"
        private const val KEY = "cookies"
        const val SESSION_COOKIE = "jms_session"
    }
}

/**
 * AES-256-GCM with a non-exportable key in the Android Keystore. Output is
 * "base64(iv):base64(ciphertext)". Returns null on any failure.
 */
object CookieCrypto {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "store_session_cookie_key"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    fun encrypt(plain: String): String? = runCatching {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
    }.getOrNull()

    fun decrypt(stored: String): String? = runCatching {
        val parts = stored.split(":")
        require(parts.size == 2) { "bad format" }
        val iv = Base64.decode(parts[0], Base64.NO_WRAP)
        val ct = Base64.decode(parts[1], Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        String(cipher.doFinal(ct), Charsets.UTF_8)
    }.getOrNull()
}

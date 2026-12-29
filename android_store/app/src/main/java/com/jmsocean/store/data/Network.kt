package com.jmsocean.store.data

import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.TimeUnit

/** Network work. Whoever asked goes on in the main thread, where the screens are changed. */
internal suspend fun <T> offMain(work: suspend () -> T): T = withContext(Dispatchers.Main.immediate) { withContext(Dispatchers.IO) { work() } }

/** The server refused: [message] is its own text. */
class ServerError(message: String, val code: Int) : Exception(message)

/** The login session is gone (HTTP 401). */
class SessionExpired(message: String) : Exception(message)

/** No answer from the server. A save may or may not have arrived. */
class Offline : IOException("Can't reach the JMS server. Check the Wi-Fi or internet of the phone.")

object Network {
    val json = Json { ignoreUnknownKeys = true; isLenient = true; coerceInputValues = true; explicitNulls = false }
    val cookieJar = PersistentCookieJar()
    val host: String get() = Servers.url.toHttpUrl().host

    /** The JVM tests give a server two addresses. */
    @VisibleForTesting internal var addresses: (String) -> List<InetAddress> = Dns.SYSTEM::lookup
    private val client = OkHttpClient.Builder().cookieJar(cookieJar).dns(object : Dns { override fun lookup(hostname: String) = addresses(hostname) })
        .connectTimeout(8, TimeUnit.SECONDS).readTimeout(40, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS).build()
    /**
     * OkHttp may try another address of the server, but never sends a body a second time by itself:
     * for a save that must stay visible.
     */
    private class Once(text: String) : RequestBody() {
        private val bytes = text.toByteArray()
        override fun contentType() = "application/json".toMediaType()
        override fun contentLength() = bytes.size.toLong()
        override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
        override fun isOneShot() = true
    }

    suspend fun get(path: String, vararg query: Pair<String, Any?>): JsonObject {
        val url = (Servers.url + path).toHttpUrl().newBuilder().apply {
            query.forEach { (k, v) -> if (v != null && v.toString().isNotEmpty()) addQueryParameter(k, v.toString()) }
        }.build()
        // phones drop off the factory Wi-Fi for a moment when they move: reads are tried again
        return call(Request.Builder().url(url).build(), tries = 3)
    }

    /** Sent once: the caller decides whether it is safe to send again. */
    suspend fun post(path: String, body: JsonElement): JsonObject =
        call(Request.Builder().url(Servers.url + path).post(Once(body.toString())).build(), tries = 1)

    private suspend fun call(req: Request, tries: Int): JsonObject {
        val (code, text) = offMain { runInterruptible {
            var n = 0
            while (true) {
                n += 1
                try {
                    return@runInterruptible client.newCall(req).execute().use { it.code to it.body?.string().orEmpty() }
                } catch (e: IOException) {
                    if (n >= tries) throw Offline()
                    Thread.sleep(700L * n)
                }
            }
            @Suppress("UNREACHABLE_CODE") error("")
        } }
        val o = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
        val msg = o?.get("error")?.let { runCatching { it.jsonPrimitive.contentOrNull }.getOrNull() }
        if (code == 401) throw SessionExpired(msg ?: "Your login has expired. Please log in again.")
        val ok = o?.get("ok")?.let { runCatching { it.jsonPrimitive.booleanOrNull }.getOrNull() } ?: false
        // a page of a proxy in between (such as 502 or 504), not an answer of JMS: the server may have saved all the same
        if (o == null && (code >= 500 || code < 400)) throw Offline()
        if (o == null || !ok || code >= 400) {
            throw ServerError(msg ?: if (code == 404) "This server does not have Store Stock yet. It must be updated first." else "Server error (HTTP $code).", code)
        }
        return o
    }

    /** The update feed is a plain file, without "ok". Null when there is none yet. */
    fun readText(url: String): String? = client.newCall(Request.Builder().url(url).build()).execute().use { if (it.isSuccessful) it.body?.string() else null }

    fun downloadTo(url: String, dest: File): Boolean = client.newCall(Request.Builder().url(url).build()).execute().use { r ->
        val body = r.body
        if (!r.isSuccessful || body == null) return false
        dest.outputStream().use { out -> body.byteStream().copyTo(out) }
        true
    }
}

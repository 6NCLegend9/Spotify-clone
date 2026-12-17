package app.heykasa.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

const val origin = "https://heykasa.vercel.app"
class Unavailable(msg:String="HeyKasa is offline. Please try again later."): IOException(msg)

// Store only session cookies. They are never attached to artwork, streams, or the PC.
private class Session(ctx: Context): CookieJar {
    private val disk=ctx.getSharedPreferences("session",0)
    private val key:SecretKey by lazy {
        val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("session",null) as? SecretKey) ?: KeyGenerator.getInstance("AES","AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("session",KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build())
            generateKey()
        }
    }
    private val jar=mutableMapOf<String,Cookie>()
    init {
        disk.getString("saved",null)?.let { encoded ->
            runCatching {
                val bytes=Base64.decode(encoded,Base64.NO_WRAP)
                val c=Cipher.getInstance("AES/GCM/NoPadding")
                c.init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,bytes.copyOfRange(0,12)))
                val raw=String(c.doFinal(bytes,12,bytes.size-12),Charsets.UTF_8)
                JSONArray(raw).strings().mapNotNull { Cookie.parse(origin.toHttpUrl(),it) }.forEach { jar[it.name]=it }
            }.onFailure { clear() }
        }
    }
    @Synchronized override fun loadForRequest(url:HttpUrl) =
        jar.values.filter { it.matches(url) && it.expiresAt>System.currentTimeMillis() && url.host==origin.toHttpUrl().host && url.isHttps }
    @Synchronized override fun saveFromResponse(url:HttpUrl,cookies:List<Cookie>) {
        if(url.host!=origin.toHttpUrl().host || !url.isHttps)return
        cookies.forEach { if(it.expiresAt<=System.currentTimeMillis()) jar.remove(it.name) else jar[it.name]=it }
        if(cookies.none { "next-auth.session-token" in it.name }) return
        val values=jar.values.filter { "next-auth.session-token" in it.name }.map { it.toString() }
        if(values.isEmpty()) { disk.edit().clear().apply();return }
        runCatching {
            val c=Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE,key)
            val bytes=c.iv+c.doFinal(JSONArray(values).toString().toByteArray())
            disk.edit().putString("saved",Base64.encodeToString(bytes,Base64.NO_WRAP)).apply()
        }.onFailure { disk.edit().clear().apply() }
    }
    @Synchronized fun clear() { jar.clear();disk.edit().clear().apply() }
}

class Service(private val context: Context) {
    private var session=Session(context)
    private fun makeClient()=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .cookieJar(session).connectTimeout(6,TimeUnit.SECONDS).readTimeout(20,TimeUnit.SECONDS).build()
    @Volatile private var client=makeClient()
    fun clear() {
        val old=client
        old.dispatcher.cancelAll()
        session.clear()
        session=Session(context)
        client=makeClient()
    }
    suspend fun request(route:String, query:Map<String,String> = emptyMap(), body:JSONObject?=null,
                        method:String="POST", form:FormBody?=null, timeout:Int=20): JSONObject {
        val owner=client
        return withContext(Dispatchers.IO) {
            val url="$origin/api/$route".toHttpUrl().newBuilder().apply { query.forEach { (k,v)->addQueryParameter(k,v) } }.build()
            val request=Request.Builder().url(url).apply {
                if(body!=null || form!=null) method(method,form ?: body.toString().toRequestBody("application/json".toMediaType())).header("Origin",origin)
            }.build()
            owner.newCall(request).apply { timeout().timeout(timeout.toLong(),TimeUnit.SECONDS) }.execute().use { r ->
                ensureActive()
                if(client!==owner) throw CancellationException()
                if(!r.isSuccessful) throw Unavailable(when(r.code) {
                    401 -> "Please log in again."
                    429 -> "Too many requests. Try again in a minute."
                    402,502,503,504 -> "HeyKasa is offline. Please try again later."
                    else -> "The service returned an error ("+r.code+"). Please try again."
                })
                JSONObject(r.body?.string().orEmpty())
            }
        }
    }
    suspend fun change(path:String,body:JSONObject,method:String="POST") = request(path,body=body,method=method)
    private suspend fun auth(action:String, fields:Map<String,String>) {
        val csrf=request("auth/csrf").getString("csrfToken")
        val form=FormBody.Builder().add("csrfToken",csrf).add("json","true").add("callbackUrl","/")
        fields.forEach { (k,v)->form.add(k,v) }
        val url=request("auth/$action",form=form.build()).text("url").toHttpUrlOrNull()
        if(url==null || !url.isHttps || url.host!=origin.toHttpUrl().host || url.port!=443 ||
            url.queryParameterNames.any { it=="error" || it=="csrf" }) throw Unavailable("Check your email and password.")
    }
    suspend fun login(email:String,password:String): JSONObject {
        clear()
        return try {
            auth("callback/credentials",mapOf("email" to email.trim(),"password" to password))
            request("auth/session").getJSONObject("user")
        } catch(e:Exception) { clear(); throw e }
    }
    suspend fun logout() { try { auth("signout",emptyMap()) } finally { clear() } }

    suspend fun page(q:String,kind:Int,card:Item?,token:String?):Page {
        val params=when {
            card==null-> mutableMapOf("q" to q,"type" to listOf("video","channel","playlist")[kind],"limit" to "40")
            kind==1 -> mutableMapOf("id" to card.id,"name" to card.title)
            else -> mutableMapOf("id" to card.id)
        }
        if(token!=null) params["pageToken"]=token
        val route=if(card==null) "youtube-search" else if(kind==1)"youtube-channel" else "youtube-playlist"
        val res=request(route,params,timeout=8)
        val arr=res.optJSONArray(if(card==null) "results" else "tracks")
        return Page(if(card==null && kind>0) arr.items() else arr.songs(),res.text("nextPageToken").takeIf { it.isNotEmpty() })
    }
    suspend fun hosted(id:String, receipt:(String)->Unit):String {
        check(videoId.matches(id))
        if(!request("media/resolve",timeout=4).optBoolean("enabled")) throw Unavailable()
        return withTimeout(30000) {
            var body=json("action" to "create","videoId" to id,"mode" to "video","profile" to "mp4-aac","maxHeight" to 1080)
            var result:String?=null
            while(result==null) {
                val r=request("media/resolve",body=body,timeout=12)
                val ticket=r.getString("receipt")
                check(ticket.isNotBlank())
                receipt(ticket)
                when(r.text("state")) {
                    "pending" -> { delay(1500); body=json("action" to "poll","receipt" to ticket) }
                    "ready" -> {
                        val asset=r.getJSONObject("asset")
                        val u=asset.getString("url").toHttpUrl()
                        check(asset.text("mimeType")=="video/mp4" && asset.text("codec")=="h264/aac" &&
                            asset.getLong("expiresAt")>System.currentTimeMillis() && u.isHttps && u.fragment==null &&
                            u.username.isEmpty() && u.password.isEmpty() && u.encodedPath.matches(Regex("/v1/assets/[0-9a-f]{32}")) &&
                            !u.queryParameter("signature").isNullOrEmpty() && !u.queryParameter("expires").isNullOrEmpty())
                        result=u.toString()
                    }
                    else -> throw Unavailable()
                }
            }
            result
        }
    }
}

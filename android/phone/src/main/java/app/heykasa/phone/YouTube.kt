package app.heykasa.phone

import android.annotation.SuppressLint
import android.content.Intent
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.json.JSONObject
import kotlin.math.roundToInt

// A session survives Compose layout changes without retaining an Activity or WebView.
class YouTubeSession(val id:String, var target:Long, var wantsPlay:Boolean) {
    var offset by mutableStateOf(IntOffset.Zero)
    var size by mutableStateOf(IntSize.Zero)
    var playVersion = 0
    var seekVersion = 0
    var lastState = -1

    fun play(value:Boolean) {
        playVersion++
        wantsPlay = value
        lastState = -1
    }
    fun seek(ms:Long) { target = ms; seekVersion++ }
}

@Composable
fun VideoSlot(session:YouTubeSession, modifier:Modifier, label:String) {
    Box(modifier.background(Color.Black).semantics { contentDescription=label }
        .onGloballyPositioned {
            val pos=it.positionInRoot()
            session.offset=IntOffset(pos.x.roundToInt(),pos.y.roundToInt())
            session.size=it.size
        })
}

@Composable
fun YouTubeSurface(deck:Deck, session:YouTubeSession) {
    val size=session.size
    if(size==IntSize.Zero) return
    val density=LocalDensity.current
    val width=with(density){size.width.toDp()}.coerceAtLeast(200.dp)
    val height=with(density){size.height.toDp()}.coerceAtLeast(200.dp)
    key(session) {
        AndroidView(factory={ctx -> WebView(ctx).apply { prepareVideo(deck,session) }},
            modifier=Modifier.offset { session.offset }.requiredSize(width,height),
            onRelease={ it.stopLoading();it.destroy() },update={})
    }
}

@SuppressLint("SetJavaScriptEnabled")
private fun WebView.prepareVideo(deck:Deck, session:YouTubeSession) {
    require(videoId.matches(session.id))
    settings.apply {
        allowFileAccess=false
        allowContentAccess=false
        javaScriptEnabled=true
        domStorageEnabled=true
        mediaPlaybackRequiresUserGesture=false
    }
    setBackgroundColor(android.graphics.Color.BLACK)
    webViewClient=object:WebViewClient() {
        override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest):Boolean {
            if(!request.isForMainFrame) return false
            if(request.hasGesture() && request.url.scheme=="https") {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW,request.url)) }
            }
            return true
        }
    }
    val origin="https://"+context.packageName.lowercase()
    val html=context.assets.open("YouTubePlayer.html").bufferedReader().use { it.readText() }
        .replace("__VIDEO_ID__",session.id).replace("__APP_ORIGIN__",origin)
    loadDataWithBaseURL(origin+"/",html,"text/html","UTF-8",null)
    // Poll only this controlled top-level document. No JavaScript interface is exposed to frames.
    var waiting=0
    val monitor=object:Runnable {
        override fun run() {
            if(deck.embed!==session || !isAttachedToWindow) return
            val play=session.playVersion
            val seek=session.seekVersion
            val js="window.kasa && window.kasa($play,${session.wantsPlay},$seek,${session.target/1000.0})"
            evaluateJavascript(js) { raw ->
                if(deck.embed!==session || !isAttachedToWindow) return@evaluateJavascript
                if(play==session.playVersion && seek==session.seekVersion) {
                    val result=runCatching { JSONObject(raw) }.getOrNull()
                    if(result?.optBoolean("ready")==true) {
                        waiting=0
                        val state=if(result.optBoolean("blocked")) 2 else result.optInt("state",-1)
                        val changed=state!=session.lastState
                        session.lastState=state
                        if(state==1 || state==2) session.wantsPlay=state==1
                        val ms=(result.optDouble("time",0.0)*1000).toLong()
                        val duration=(result.optDouble("duration",0.0)*1000).toLong()
                        if(state==1 || state==2) session.target=ms
                        deck.embedChanged(state,changed,ms,duration)
                    } else if((result?.optInt("error")?:0)!=0 || ++waiting>=60) {
                        deck.embedFailed()
                        return@evaluateJavascript
                    }
                }
                if(deck.embed===session) postDelayed(this,350)
            }
        }
    }
    addOnAttachStateChangeListener(object:View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(v:View) { post(monitor) }
        override fun onViewDetachedFromWindow(v:View) { removeCallbacks(monitor) }
    })
}

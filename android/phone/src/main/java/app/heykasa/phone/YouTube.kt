package app.heykasa.phone

import android.annotation.SuppressLint
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.*
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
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
    private var attached:java.lang.ref.WeakReference<WebView>?=null
    fun attach(view:WebView) { attached=java.lang.ref.WeakReference(view) }
    fun detach(view:WebView) { if(attached?.get()===view)attached=null }
    fun stop() {
        // Compose can defer disposal after the Activity stops. Silence this frame now.
        attached?.get()?.let { view ->
            view.stopLoading()
            view.loadUrl("about:blank")
            view.onPause()
        }
        attached=null
    }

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
    if(size.width<=0 || size.height<=0) return
    val density=LocalDensity.current
    // Lay out the full frame once and fit the entire video into the current slot.
    // Keeping a single WebView preserves the stream and playback position.
    val slotWidth=with(density){size.width.toDp()}
    val slotHeight=with(density){size.height.toDp()}
    val scale=minOf(1f,slotWidth/360.dp,slotHeight/200.dp)
    key(session) {
        AndroidView(factory={ctx -> WebView(ctx).apply { prepareVideo(deck,session) }},
            modifier=Modifier.absoluteOffset { session.offset }
                .size(slotWidth,slotHeight).clipToBounds()
                .wrapContentSize(AbsoluteAlignment.TopLeft,unbounded=true)
                .requiredSize(slotWidth/scale,slotHeight/scale)
                .graphicsLayer {
                    transformOrigin=TransformOrigin(0f,0f)
                    scaleX=scale
                    scaleY=scale
                },
            onRelease={ session.detach(it);it.stopLoading();it.destroy() },update={})
    }
}

@SuppressLint("SetJavaScriptEnabled","ClickableViewAccessibility")
private fun WebView.prepareVideo(deck:Deck, session:YouTubeSession) {
    require(videoId.matches(session.id))
    session.attach(this)
    settings.apply {
        allowFileAccess=false
        allowContentAccess=false
        javaScriptEnabled=true
        domStorageEnabled=true
        mediaPlaybackRequiresUserGesture=false
    }
    // Native transport controls own taps, keyboard input and accessibility.
    isFocusable=false
    isFocusableInTouchMode=false
    isLongClickable=false
    importantForAccessibility=View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    setOnTouchListener { _,_ -> true }
    setBackgroundColor(android.graphics.Color.BLACK)
    webViewClient=object:WebViewClient() {
        override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest):Boolean {
            return request.isForMainFrame
        }
    }
    val origin="https://"+context.packageName.lowercase()
    val html=context.assets.open("YouTubePlayer.html").bufferedReader().use { it.readText() }
        .replace("__START_SECONDS__",(session.target.coerceAtLeast(0)/1000).toString())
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

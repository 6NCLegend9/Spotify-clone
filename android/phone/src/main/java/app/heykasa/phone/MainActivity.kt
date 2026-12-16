@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class,androidx.compose.material3.ExperimentalMaterial3Api::class)
package app.heykasa.phone

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import coil.compose.AsyncImage
import kotlinx.coroutines.*
import java.util.Locale

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.os.Bundle
import android.os.IBinder
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveableStateHolder

class MainActivity:ComponentActivity() {
    private val p get()=(application as Kasa).model
    private val picker=registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        if(it.isNotEmpty()) p.importAudio(it)
    }
    private var bound=false
    private val connection=object:ServiceConnection {
        override fun onServiceConnected(name:ComponentName?, binder:IBinder?) {}
        override fun onServiceDisconnected(name:ComponentName?) {}
    }
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),SystemBarStyle.dark(0xff040a18.toInt()))
        if(android.os.Build.VERSION.SDK_INT>=29)window.isNavigationBarContrastEnforced=false
        bound=bindService(Intent(this,PlayerService::class.java).setAction("app.heykasa.phone.BIND"),connection,Context.BIND_AUTO_CREATE)
        p.launchImport={ p.panel=null; picker.launch(arrayOf("audio/*")) }
        setContent {
            MaterialTheme(colorScheme=darkColorScheme(primary=Lagoon,onPrimary=Deep,background=Deep,surface=Ink,onSurface=Paper)) {
                CompositionLocalProvider(LocalPhone provides p, LocalFonts provides remember { Fonts(this) }) { Root() }
            }
        }
    }
    override fun onStart() {
        super.onStart()
        p.deck.screenVisible(true)
    }
    override fun onResume() {
        super.onResume()
        p.deck.screenVisible(true)
        p.refreshIfStale()
    }
    override fun onPause() {
        p.deck.leavingScreen()
        super.onPause()
    }
    override fun onStop() {
        if(!isChangingConfigurations) p.deck.screenVisible(false)
        p.checkpoint()
        super.onStop()
    }
    override fun onDestroy() {
        p.launchImport=null
        if(bound) unbindService(connection)
        super.onDestroy()
    }
}

val LocalPhone=staticCompositionLocalOf<Phone> { error("Phone missing") }
class Fonts(ctx:Context) {
    val title=FontFamily(Font("ShipporiMinchoB1-Bold.ttf",ctx.assets))
    val body=FontFamily(Font("ZenKakuGothicNew-Medium.ttf",ctx.assets))
    val bold=FontFamily(Font("ZenKakuGothicNew-Bold.ttf",ctx.assets))
}
val LocalFonts=staticCompositionLocalOf<Fonts>{ error("Fonts missing") }
val Ink=Color(0xff071328)
val Deep=Color(0xff040a18)
val Raised=Color(0xff122749)
val PanelBlue=Color(0xff19325a)
val Paper=Color(0xfff2eee6)
val Muted=Color(0xffa9b8cc)
val Lagoon=Color(0xff3cc8d8)
val Ocean=Color(0xff0e7385)
val Line=Color.White.copy(alpha=.1f)
val I=Icons.Rounded
val pill=RoundedCornerShape(50)
fun round(r:Int)=RoundedCornerShape(r.dp)
fun clock(ms:Long)=String.format(Locale.ROOT,"%d:%02d",ms/60000,ms/1000%60)
fun songCount(n:Int)=if(n==1)"1 song" else n.toString()+" songs"

@Composable fun Txt(s:String,n:Int=15,c:Color=Paper,b:Boolean=false,m:Modifier=Modifier,lines:Int=1,serif:Boolean=false,center:Boolean=false) {
    val f=LocalFonts.current
    Text(s,m,fontFamily=if(serif)f.title else if(b)f.bold else f.body,fontSize=n.sp,color=c,
        lineHeight=(n*1.31).sp,maxLines=lines,overflow=TextOverflow.Ellipsis,textAlign=if(center)TextAlign.Center else TextAlign.Start)
}
@Composable fun Title(s:String,n:Int=23,m:Modifier=Modifier,lines:Int=1) = Txt(s,n,m=m,lines=lines,serif=true)
@Composable fun Btn(icon:ImageVector,label:String,color:Color=Paper,size:Int=22,enabled:Boolean=true,action:()->Unit) {
    Box(Modifier.size(44.dp).clip(CircleShape).clickable(enabled,role=Role.Button,onClick=action),Alignment.Center) {
        Icon(icon,label,Modifier.size(size.dp),tint=if(enabled)color else color.copy(alpha=.35f))
    }
}
@Composable fun Primary(label:String,enabled:Boolean=true,click:()->Unit) {
    Box(Modifier.fillMaxWidth().heightIn(min=50.dp).clip(pill).background(if(enabled)Lagoon else Lagoon.copy(.42f))
        .clickable(enabled,role=Role.Button,onClick=click).padding(horizontal=12.dp),Alignment.Center) { Txt(label,16,Deep,true) }
}
@Composable fun Loader()=CircularProgressIndicator(Modifier.size(22.dp),color=Lagoon,strokeWidth=2.dp)
@Composable fun Art(s:Item?,size:Int=56,radius:Int=9,m:Modifier=Modifier) {
    val shape=round(radius)
    Box(m.then(if(size>0) Modifier.size(size.dp) else Modifier).clip(shape)
        .background(Brush.linearGradient(listOf(Ocean,PanelBlue))).border(1.dp,Line,shape),Alignment.Center) {
        Image(painterResource(R.drawable.mark),null,Modifier.fillMaxSize(.5f))
        if(s!=null && s.image.isNotBlank()) AsyncImage(s.image,null,Modifier.fillMaxSize(),contentScale=ContentScale.Crop)
    }
}
@Composable private fun Backdrop() {
    Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(Color(0xff103649),Ink,Deep)))) {
        Canvas(Modifier.fillMaxWidth().height(320.dp).graphicsLayer { compositingStrategy=CompositingStrategy.Offscreen }) {
            for(y in 0..33) for(x in -1..(size.width/40.dp.toPx()).toInt()+1) {
                val point=Offset((x*40+(y%2)*20).dp.toPx(),(y*10).dp.toPx())
                drawCircle(Ink,20.dp.toPx(),point)
                for(radius in listOf(20,14,8))drawCircle(Lagoon,radius.dp.toPx(),point,style=Stroke(1.dp.toPx()))
            }
            drawRect(Brush.verticalGradient(listOf(Color.Black.copy(.16f),Color.Transparent)),blendMode=BlendMode.DstIn)
        }
    }
}
@Composable fun Chips(names:List<String>,selected:Int,change:(Int)->Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(7.dp)) {
        names.forEachIndexed { i,label ->
            val active=selected==i
            Box(Modifier.heightIn(min=44.dp).semantics { this.selected=active }
                .clip(pill).clickable(role=Role.Tab){change(i)},Alignment.Center) {
                Box(Modifier.heightIn(min=35.dp).background(if(active)Lagoon else Line,pill).padding(horizontal=15.dp),Alignment.Center) {
                    Txt(label,14,if(active)Deep else Paper,true)
                }
            }
        }
    }
}
@Composable fun Input(value:String,hint:String,secret:Boolean=false,search:Boolean=false,
                      done:()->Unit={},changed:(String)->Unit) {
    val focus=LocalFocusManager.current
    Row(Modifier.fillMaxWidth().heightIn(min=50.dp).clip(round(13)).background(Line).padding(start=14.dp,end=4.dp),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
        if(search)Icon(I.Search,null,tint=Muted)
        BasicTextField(value,changed,Modifier.weight(1f).heightIn(min=44.dp).semantics { contentDescription=hint },
            singleLine=true,visualTransformation=if(secret) PasswordVisualTransformation() else VisualTransformation.None,
            cursorBrush=SolidColor(Lagoon),textStyle=TextStyle(color=Paper,fontSize=16.sp,fontFamily=LocalFonts.current.body),
            keyboardOptions=KeyboardOptions(keyboardType=if(secret) KeyboardType.Password else if(hint.startsWith("Email"))KeyboardType.Email else KeyboardType.Text,imeAction=if(search)ImeAction.Search else ImeAction.Done),
            keyboardActions=KeyboardActions(onAny={ focus.clearFocus();done() }),
            decorationBox={ inner -> Box(contentAlignment=Alignment.CenterStart) { if(value.isEmpty())Txt(hint,15,Muted);inner() } })
        if(value.isNotEmpty())Btn(I.Cancel,"Clear "+if(search)"search" else hint,Muted,19){ changed("") }
    }
}
@Composable fun Empty(title:String,note:String,icon:ImageVector=I.MusicNote) {
    Column(Modifier.fillMaxWidth().padding(horizontal=22.dp,vertical=28.dp),horizontalAlignment=Alignment.CenterHorizontally,
        verticalArrangement=Arrangement.spacedBy(10.dp)) {
        Icon(icon,null,Modifier.size(38.dp),tint=Lagoon)
        Txt(title,20,b=true,lines=3,center=true)
        Txt(note,15,Muted,lines=6,center=true)
    }
}

@Composable fun Root() {
    val p=LocalPhone.current
    val d=p.deck
    val typing=p.tab in 1..2 && WindowInsets.ime.getBottom(LocalDensity.current)>0
    val focus=LocalFocusManager.current
    LaunchedEffect(d.expanded,p.tab,p.panel) { focus.clearFocus() }
    BackHandler(d.expanded || p.tab!=0) { if(d.expanded)d.expanded=false else p.tab=0 }
    Box(Modifier.fillMaxSize()) {
        Backdrop()
        Column(Modifier.fillMaxSize().then(if(d.expanded) Modifier.clearAndSetSemantics { } else Modifier)
            .windowInsetsPadding(WindowInsets.safeDrawing).imePadding(),horizontalAlignment=Alignment.CenterHorizontally) {
            Box(Modifier.weight(1f).widthIn(max=800.dp).fillMaxWidth()) {
                // Discard inactive tabs as well as the current one on sign-out.
                key(p.uid) {
                    rememberSaveableStateHolder().SaveableStateProvider(p.tab) {
                        when(p.tab) { 0->Home();1->Search();2->Library() }
                    }
                }
            }
            Column(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Deep.copy(.35f),Deep,Deep))),
                horizontalAlignment=Alignment.CenterHorizontally) {
                if(d.current!=null && !d.expanded) MiniPlayer()
                if(!typing) Row(Modifier.widthIn(max=800.dp).fillMaxWidth().padding(start=5.dp,end=5.dp,top=4.dp)) {
                    listOf("Home" to I.Home,"Search" to I.Search,"Your Library" to I.LibraryMusic,"Create" to I.Add).forEachIndexed { i,(name,icon)->
                        val c=if(i==p.tab)Lagoon else Muted
                        Column(Modifier.weight(1f).heightIn(min=55.dp).semantics { selected=p.tab==i }
                            .clickable(role=Role.Tab){ focus.clearFocus();if(i==3)p.show("create") else p.tab=i },
                            horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) {
                            Icon(icon,null,Modifier.size(24.dp),tint=c);Spacer(Modifier.height(4.dp));Txt(name,11,c,true)
                        }
                    }
                }
            }
        }
        if(d.expanded && d.current!=null) NowPlaying()
        d.embed?.let { YouTubeSurface(d,it) }
        p.panel?.let { key(it) { Sheet(it) } }
        p.error?.let { message -> AlertDialog(onDismissRequest={p.error=null},
            title={Title("HeyKasa")},text={Txt(message,lines=8)},confirmButton={TextButton({p.error=null}){Txt("OK",c=Lagoon)}}) }
    }
}

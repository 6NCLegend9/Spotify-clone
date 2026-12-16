@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class,androidx.compose.material3.ExperimentalMaterial3Api::class)
package app.heykasa.phone

import android.content.Intent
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
import androidx.compose.ui.layout.onSizeChanged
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

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.viewinterop.AndroidView
import android.view.TextureView
import android.os.Build
import android.provider.Settings
import android.media.MediaRouter2
import org.json.JSONObject

@Composable fun PlayButton(d:Deck,mini:Boolean=false) {
    val face=if(mini)34 else 66
    val label=when { d.failure->"Retry"; d.playing||d.loading->"Pause"; else->"Play" }
    Box(Modifier.size((if(mini)44 else 68).dp).clip(CircleShape).clickable(role=Role.Button){d.toggle()},Alignment.Center){
        Box(Modifier.size(face.dp).background(Lagoon,CircleShape),Alignment.Center) {
            if(d.loading) CircularProgressIndicator(Modifier.size((face*.52f).dp).semantics { contentDescription="Pause" },color=Deep,strokeWidth=2.dp)
            else Icon(if(d.failure) I.Refresh else if(d.playing)I.Pause else I.PlayArrow,label,Modifier.size((face*.59f).dp),tint=Deep)
        }
    }
}

@Composable fun MiniPlayer() {
    val p=LocalPhone.current
    val d=p.deck
    val s=d.current ?: return
    BoxWithConstraints(Modifier.widthIn(max=800.dp).fillMaxWidth().padding(horizontal=10.dp).height(58.dp)
        .testTag("mini").clip(round(13)).background(Raised).border(1.dp,Line,round(13)).pointerInput(d) {
            var drag=Offset.Zero
            detectDragGestures(onDragStart={drag=Offset.Zero},onDragEnd={
                when { drag.y < -28.dp.toPx() -> d.expanded=true
                    drag.x < -58.dp.toPx() -> d.next()
                    drag.x > 58.dp.toPx() -> d.previous()
                }
            }) { change,amount->change.consume();drag+=amount }
        }) {
        val wide=maxWidth>=342.dp
        Row(Modifier.fillMaxSize().padding(start=8.dp,end=3.dp),verticalAlignment=Alignment.CenterVertically) {
            Row(Modifier.weight(1f).fillMaxHeight().testTag("mini.expand").clickable(role=Role.Button) {
                if(d.failure)d.toggle()
                d.expanded=true
            },verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                if(!d.videoMode || d.failure) Art(s,42,6) else ScreenVideo(d,mini=true)
                Column(Modifier.weight(1f)){
                    Txt(s.title,14,b=true)
                    Txt(if(d.failure)"Tap to retry" else s.artist,12,Muted)
                }
            }
            if(wide) Heart(s)
            Btn(I.SkipPrevious,"Previous track",size=22){d.previous()}
            PlayButton(d,true)
            Btn(I.SkipNext,"Next track",size=22,enabled=d.canNext){d.next()}
        }
        Box(Modifier.fillMaxWidth().padding(horizontal=11.dp).height(2.dp).align(Alignment.BottomCenter).background(Line)){
            Box(Modifier.fillMaxHeight().fillMaxWidth((d.position.toFloat()/d.duration.coerceAtLeast(1)).coerceIn(0f,1f)).background(Lagoon))
        }
    }
}
@Composable private fun Heart(s:Item) {
    val p=LocalPhone.current
    val liked=s.id in p.likes
    Btn(if(liked)I.Favorite else I.FavoriteBorder,if(liked)"Unlike" else "Like",if(liked)Lagoon else Paper,21){p.like(s)}
}
@Composable private fun ScreenVideo(d:Deck,mini:Boolean=false) {
    val session=d.embed
    if(session!=null) {
        if(mini) {
            VideoSlot(session,Modifier.size(68.dp,40.dp),"Mini video")
            return
        }
        VideoSlot(session,Modifier.padding(horizontal=16.dp).widthIn(max=620.dp)
            .fillMaxWidth().aspectRatio(16f/9f),"Music video")
        return
    }
    val bounds=if(mini) Modifier.size(68.dp,40.dp) else
        Modifier.padding(horizontal=22.dp).widthIn(max=620.dp).fillMaxWidth().aspectRatio(16f/9f)
    Box(bounds.clip(round(if(mini)7 else 14)).background(Color.Black)
        .semantics { contentDescription=if(mini)"Mini video" else "Music video" },Alignment.Center) {
        AndroidView(factory={ctx -> TextureView(ctx).apply { d.engine.setVideoTextureView(this) }},
            modifier=Modifier.fillMaxSize(),onRelease={ d.engine.clearVideoTextureView(it) },update={})
        if(d.loading && !mini)Loader()
    }
}
@Composable private fun Timeline(d:Deck) {
    var offset by remember(d.index){mutableStateOf<Float?>(null)}
    val pos=offset?:d.position.toFloat()
    Slider(value=pos.coerceIn(0f,d.duration.coerceAtLeast(1).toFloat()),
        onValueChange={offset=it},valueRange=0f..d.duration.coerceAtLeast(1).toFloat(),
        onValueChangeFinished={offset?.let { d.seek(it.toLong()) };offset=null},
        enabled=d.duration>0 && d.route!=null && !d.failure,
        thumb={Box(Modifier.size(18.dp).shadow(3.dp,CircleShape).background(Paper,CircleShape))},
        track={
            Box(Modifier.fillMaxWidth().height(5.dp).background(Color.White.copy(.23f),pill)) {
                Box(Modifier.fillMaxHeight().fillMaxWidth((pos/d.duration.coerceAtLeast(1)).coerceIn(0f,1f)).background(Lagoon,pill))
            }
        },
        modifier=Modifier.fillMaxWidth().semantics {contentDescription="Song position"})
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
        Txt(clock(pos.toLong()),13,Muted)
        Txt(clock(d.duration),13,Muted)
    }
}
@Composable fun NowPlaying() {
    val p=LocalPhone.current
    val d=p.deck
    val s=d.current ?:return
    val audioOnly=!d.videoMode
    Box(Modifier.fillMaxSize().background(Deep).pointerInput(Unit){awaitPointerEventScope { while(true) awaitPointerEvent() }}) {
        if(s.image.isNotEmpty()) AsyncImage(s.image,null,Modifier.fillMaxSize().blur(68.dp).alpha(if(Build.VERSION.SDK_INT>=31).45f else .12f),contentScale=ContentScale.Crop)
        Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(Ink.copy(.27f),Deep.copy(.98f)))))
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing),horizontalAlignment=Alignment.CenterHorizontally) {
            Row(Modifier.widthIn(max=650.dp).fillMaxWidth().padding(horizontal=9.dp,vertical=5.dp).pointerInput(Unit) {
                var distance=0f
                detectDragGestures(onDragStart={distance=0f},onDragEnd={if(distance>32.dp.toPx())d.expanded=false}) {change,amount->change.consume();distance+=amount.y}
            },verticalAlignment=Alignment.CenterVertically) {
                Btn(I.KeyboardArrowDown,"Minimize",size=31){d.expanded=false}
                Box(Modifier.weight(1f),Alignment.Center) {
                    if(s.local)Text("NOW PLAYING",color=Paper,fontWeight=FontWeight.Bold,fontSize=11.sp,letterSpacing=1.7.sp)
                    else Row(Modifier.clip(pill).background(Color.Black.copy(.4f)).padding(3.dp)) {
                        for(video in listOf(false,true)) {
                            val selected=video==d.videoMode
                            Box(Modifier.width(81.dp).height(38.dp).clip(pill)
                                .background(if(selected)Color.White.copy(.16f) else Color.Transparent)
                                .semantics { this.selected=selected }
                                .clickable(role=Role.Tab) { d.selectMode(video) },Alignment.Center) {
                                Txt(if(video)"Video" else "Song",15,if(selected)Paper else Muted,b=true)
                            }
                        }
                    }
                }
                Btn(I.MoreHoriz,"Song options"){p.show("actions",s)}
            }
            BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
                val video=!audioOnly && !d.failure
                val split=video && maxWidth>=480.dp && maxWidth>maxHeight
                val videoLimit=maxHeight*.5f
                Column(Modifier.fillMaxSize(),horizontalAlignment=Alignment.CenterHorizontally) {
                    if(video && !split) Box(Modifier.heightIn(max=videoLimit)) { ScreenVideo(d) }
                    Row(Modifier.widthIn(max=if(split)1250.dp else 650.dp).fillMaxSize(),verticalAlignment=Alignment.CenterVertically) {
                        if(split) Box(Modifier.fillMaxWidth(.45f),Alignment.Center) { ScreenVideo(d) }
                        PlayerControls(s,split,Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable private fun PlayerControls(s:Item,split:Boolean,modifier:Modifier) {
    val p=LocalPhone.current
    val d=p.deck
    val ctx=LocalContext.current
    var page by remember(s.id){mutableIntStateOf(0)}
    val scroll=rememberScrollState()
    var panelHeight by remember(page,s.id) { mutableIntStateOf(0) }
    val density=LocalDensity.current
    // Reveal the panel from its top, even when it is taller than the window.
    // Keep the toggle row reachable and account for the bottom content padding.
    LaunchedEffect(page,s.id,panelHeight,if(page==0)0 else scroll.maxValue) {
        if(page==0) scroll.animateScrollTo(0)
        else if(panelHeight>0 && scroll.maxValue!=Int.MAX_VALUE) {
            val space=with(density) { (32.dp+44.dp+11.dp).roundToPx() }
            val overflow=(panelHeight+space-scroll.viewportSize).coerceAtLeast(0)
            scroll.animateScrollTo((scroll.maxValue-overflow).coerceAtLeast(0))
        }
    }
    val compact=split || LocalConfiguration.current.screenHeightDp<620
    Column(modifier.fillMaxHeight().verticalScroll(scroll)
        .padding(horizontal=if(split)8.dp else 22.dp).padding(top=if(compact)2.dp else 15.dp,bottom=32.dp),
        verticalArrangement=Arrangement.spacedBy(if(compact)4.dp else 11.dp)) {
        if(!d.videoMode)Art(s,0,16,Modifier.widthIn(max=370.dp).fillMaxWidth().aspectRatio(1f).align(Alignment.CenterHorizontally))
        Row(verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Title(s.title,if(split)18 else 24,lines=if(split)1 else 2)
                Txt(s.artist,16,Muted,m=Modifier.then(if(s.channel.isEmpty())Modifier else Modifier.clickable {
                    p.show("browse",Item(s.channel,s.artist,cover=s.image),artist=true)
                }))
            }
            Heart(s)
        }
        if(d.failure) {
            Row(Modifier.fillMaxWidth().background(Line,round(12)).padding(10.dp),verticalAlignment=Alignment.CenterVertically){
                Txt(if(s.local)"Couldn’t open this file." else "This video couldn’t play. Try again or skip it.",14,m=Modifier.weight(1f),lines=4)
                TextButton({d.toggle()}){Txt("Retry",c=Lagoon)}
                if(d.canNext)TextButton({d.next()}){Txt("Skip")}
            }
        }
        Timeline(d)
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.SpaceBetween) {
            Btn(I.Shuffle,"Shuffle",if(d.shuffle)Lagoon else Muted){d.shuffle()}
            Btn(I.SkipPrevious,"Previous",size=34){d.previous()}
            PlayButton(d,mini=split)
            Btn(I.SkipNext,"Next",size=34,enabled=d.canNext){d.next()}
            Btn(if(d.repeat==2)I.RepeatOne else I.Repeat,"Repeat",if(d.repeat!=0)Lagoon else Muted){d.repeat=(d.repeat+1)%3}
        }
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
            Btn(I.SpeakerGroup,"Audio output"){
                runCatching {
                    if(Build.VERSION.SDK_INT<34 || !MediaRouter2.getInstance(ctx).showSystemOutputSwitcher())
                        ctx.startActivity(Intent(if(Build.VERSION.SDK_INT>=29) Settings.Panel.ACTION_VOLUME else Settings.ACTION_SOUND_SETTINGS))
                }.onFailure {p.toast("Choose an output from your phone’s volume controls.")}
            }
            Spacer(Modifier.weight(1f))
            if(d.sleepAt>0) {
                var remaining by remember(d.sleepAt){mutableLongStateOf(d.sleepAt-System.currentTimeMillis())}
                LaunchedEffect(d.sleepAt){while(isActive){ remaining=(d.sleepAt-System.currentTimeMillis()).coerceAtLeast(0);delay(1000) }}
                Txt(clock(remaining),13,Lagoon)
            }
            Btn(I.Bedtime,"Sleep timer",if(d.sleepAt>0)Lagoon else Paper){p.show("sleep")}
            if(!s.local)Btn(I.FormatQuote,"Lyrics",if(page==1)Lagoon else Paper){page=if(page==1)0 else 1}
            Btn(I.QueueMusic,"Queue",if(page==2)Lagoon else Paper){page=if(page==2)0 else 2}
        }
        if(page!=0) Box(Modifier.fillMaxWidth().onSizeChanged { panelHeight=it.height }) {
            if(page==1) Lyrics(s)
            else Box(Modifier.height(344.dp)){QueuePanel()}
        } else d.queue.getOrNull(d.index+1)?.song?.let { next ->
            Row(Modifier.fillMaxWidth().clip(round(12)).background(Line).clickable { page=2 }.padding(12.dp),
                verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                Art(next,45,6)
                Column(Modifier.weight(1f)){Txt("UP NEXT",11,Lagoon,true);Txt(next.title,b=true)}
                Icon(I.KeyboardArrowUp,null,tint=Paper)
            }
        }
    }
}

@Composable private fun Lyrics(s:Item) {
    val p=LocalPhone.current
    var attempt by remember { mutableIntStateOf(0) }
    var loading by remember {mutableStateOf(true)}
    var sheet by remember(s.id){mutableStateOf<JSONObject?>(null)}
    LaunchedEffect(s.id,attempt){
        loading=true
        sheet=runCatching { p.api.request("lyrics",mapOf("title" to s.title,"artist" to s.artist,
            "duration" to (p.deck.duration/1000).toString()),timeout=14) }.getOrNull()
        loading=false
    }
    val rows=remember(sheet){sheet?.optJSONArray("lines").objects()}
    val synced=sheet?.optBoolean("synced")==true
    val highlight=if(synced)rows.indexOfLast { it.optDouble("time")*1000<=p.deck.position } else -1
    val state=rememberLazyListState()
    LaunchedEffect(highlight) { if(highlight>=0)state.animateScrollToItem((highlight-1).coerceAtLeast(0)) }
    Column(Modifier.fillMaxWidth().background(Raised.copy(.74f),round(15)).padding(15.dp),verticalArrangement=Arrangement.spacedBy(12.dp)){
        Title("Lyrics",22)
        when {
            loading->Loader()
            sheet?.optBoolean("instrumental")==true -> Txt("Instrumental")
            rows.isEmpty()-> {
                Txt(if(!p.live)"Lyrics need the online service." else "Lyrics are unavailable right now.",c=Muted,lines=3)
                TextButton({attempt++}){Txt("Try loading lyrics again",c=Lagoon)}
            }
            else -> LazyColumn(Modifier.height(292.dp),state=state) {
                itemsIndexed(rows){ i,line ->
                    Txt(line.text("text"),19,if(i==highlight)Lagoon else if(synced)Muted else Paper,true,
                        Modifier.fillMaxWidth().clickable(enabled=synced){p.deck.seek((line.optDouble("time")*1000).toLong())}.padding(vertical=9.dp),8)
                }
            }
        }
        if(rows.isNotEmpty())Txt("Lyrics by LRCLIB",13,Muted)
    }
}
@Composable fun QueuePanel() {
    val p=LocalPhone.current
    val d=p.deck
    val upcoming=d.queue.drop(d.index+1)
    LazyColumn(Modifier.fillMaxWidth()) {
        item { Title("Up next",23,Modifier.padding(bottom=15.dp)) }
        if(upcoming.isEmpty())item{Empty("Your queue is empty","Use a song’s menu to add it.",I.QueueMusic)}
        itemsIndexed(upcoming,key={_,entry->entry.key}) { i,entry ->
            val n=d.index+i+1
            Row(Modifier.fillMaxWidth().heightIn(min=61.dp),verticalAlignment=Alignment.CenterVertically) {
                Art(entry.song,42,7)
                Column(Modifier.weight(1f).clickable { p.panel=null;d.pick(n) }.padding(9.dp)){
                    Txt(entry.song.title,b=true);Txt(entry.song.artist,13,Muted)
                }
                Btn(I.KeyboardArrowUp,"Move up",enabled=i>0){d.move(n,n-1)}
                Btn(I.KeyboardArrowDown,"Move down",enabled=i<upcoming.lastIndex){d.move(n,n+1)}
                Btn(I.RemoveCircleOutline,"Remove from queue",Muted,19){d.remove(n)}
            }
        }
    }
}

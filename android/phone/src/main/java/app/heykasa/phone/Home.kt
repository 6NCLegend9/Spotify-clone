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

import java.time.LocalTime

internal enum class MediaRowSize(val height:Int,val cover:Int,val title:Int,val subtitle:Int) {
    Normal(62,56,16,14), Compact(48,40,14,12)
}
internal val LocalMediaRowSize=compositionLocalOf { MediaRowSize.Normal }

@Composable fun Song(s:Item,action:()->Unit) {
    val size=LocalMediaRowSize.current
    val p=LocalPhone.current
    val active=p.deck.current?.id==s.id
    Row(Modifier.fillMaxWidth().heightIn(min=size.height.dp).combinedClickable(onClick=action,onLongClick={ p.show("actions",s) }),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(11.dp)) {
        Art(s,minOf(49,size.cover),7)
        Column(Modifier.weight(1f)) {
            Txt(s.title,size.title,if(active)Lagoon else Paper,true)
            Txt(s.artist,size.subtitle,Muted)
        }
        if(s.id in p.likes)Icon(I.Favorite,null,Modifier.size(16.dp),tint=Lagoon)
        Btn(I.MoreHoriz,"More for "+s.title,Muted){p.show("actions",s)}
    }
}
@Composable fun CardRow(name:String,sub:String="",icon:ImageVector=I.MusicNote,color:Color=Raised,
                        card:Item?=null,circle:Boolean=false,click:()->Unit) {
    val size=LocalMediaRowSize.current
    Row(Modifier.fillMaxWidth().heightIn(min=size.height.dp).clickable(onClick=click),verticalAlignment=Alignment.CenterVertically,
        horizontalArrangement=Arrangement.spacedBy(13.dp)) {
        if(card==null) Box(Modifier.size(size.cover.dp).clip(round(9)).background(Brush.linearGradient(listOf(color,color.copy(.68f)))),
            Alignment.Center){Icon(icon,null,tint=Paper)} else Art(card,size.cover,if(circle)size.cover/2 else 9)
        Column(Modifier.weight(1f)) { Txt(name,size.title,b=true);if(sub.isNotBlank())Txt(sub,size.subtitle,Muted) }
        Icon(I.ChevronRight,null,tint=Muted)
    }
}

@Composable fun Rail(title:String,tracks:List<Item>,lists:Boolean=false) {
    if(tracks.isEmpty())return
    val p=LocalPhone.current
    Column(verticalArrangement=Arrangement.spacedBy(10.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min=44.dp).then(if(lists)Modifier else Modifier.clickable { p.show("songs",title=title,rows=tracks) }),
            verticalAlignment=Alignment.CenterVertically) {
            Title(title,m=Modifier.weight(1f))
            if(!lists)Icon(I.ChevronRight,null,tint=Muted)
        }
        LazyRow(horizontalArrangement=Arrangement.spacedBy(14.dp)) {
            itemsIndexed(tracks.take(if(lists)12 else 15)) { i,s ->
                Column(Modifier.width(144.dp).combinedClickable(onClick={if(lists)p.show("browse",s) else p.play(tracks,i)},
                    onLongClick=if(lists)null else ({p.show("actions",s)}))) {
                    Art(s,144,10)
                    Spacer(Modifier.height(7.dp))
                    Txt(s.title,if(lists)15 else 16,b=true,lines=if(lists)2 else 1)
                    if(!lists)Txt(s.artist,14,Muted)
                }
            }
        }
    }
}

@Composable private fun Feature(tracks:List<Item>) {
    val p=LocalPhone.current
    val s=tracks.first()
    Box(Modifier.fillMaxWidth().heightIn(min=200.dp).clip(round(19)).border(1.dp,Line,round(19))
        .testTag("home.feature").clickable(role=Role.Button){p.play(tracks)},Alignment.BottomStart) {
        Art(s,0,19,Modifier.matchParentSize())
        Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(Color.Transparent,Deep.copy(.28f),Deep.copy(.95f)))))
        Row(Modifier.padding(18.dp),verticalAlignment=Alignment.Bottom,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(3.dp)) {
                Text("IN ROTATION",color=Color.White,fontSize=10.sp,fontWeight=FontWeight.Bold,letterSpacing=2.sp)
                Title(s.title,if(s.title.length>30)23 else 29,lines=2)
                Txt(s.artist,b=true)
            }
            Box(Modifier.size(48.dp).background(Lagoon,CircleShape),Alignment.Center) {
                Icon(I.PlayArrow,"Play "+s.title,tint=Deep,modifier=Modifier.size(27.dp))
            }
        }
    }
}
@Composable private fun RowScope.Quick(title:String,icon:ImageVector,color:Color,action:()->Unit) {
    Row(Modifier.weight(1f).clip(round(9)).background(Line).clickable(onClick=action),verticalAlignment=Alignment.CenterVertically) {
        Box(Modifier.size(43.dp,47.dp).background(Brush.verticalGradient(listOf(color,color.copy(.62f)))),Alignment.Center) {
            Icon(icon,null,Modifier.size(20.dp),tint=Paper)
        }
        Txt(title,14,b=true,m=Modifier.padding(horizontal=8.dp),lines=2)
    }
}
@Composable private fun Shortcuts(all:Boolean) {
    val p=LocalPhone.current
    Column(verticalArrangement=Arrangement.spacedBy(9.dp)) {
        Row(horizontalArrangement=Arrangement.spacedBy(9.dp)) {
            Quick("Liked Songs",I.Favorite,Color(0xff6651ad)){p.show("likes")}
            Quick("Recently played",I.History,Ocean){p.show("history")}
        }
        if(all && (p.live || p.saved.cards.size>=2))Row(horizontalArrangement=Arrangement.spacedBy(9.dp)) {
            fun openChart(id:String,title:String) {
                p.show("browse",p.saved.cards.firstOrNull { it.id==id } ?: Item(id,title))
            }
            Quick("Top songs",I.BarChart,Color(0xff36578b)){openChart("top","Top songs")}
            Quick("New releases",I.AutoAwesome,Color(0xffad5151)){openChart("new","New releases")}
        }
    }
}

@Composable fun Home() {
    val p=LocalPhone.current
    val feed=p.feed
    var filter by rememberSaveable { mutableIntStateOf(0) }
    val favorites=p.resolve(p.likes)
    val recent=p.resolve(p.history)
    var discoveries by remember { mutableStateOf(listOf<Item>()) }
    val greeting=when(LocalTime.now().hour) { in 0..11->"Good morning";in 12..17->"Good afternoon";else->"Good evening" }
    LaunchedEffect(filter,p.followed,favorites,recent) {
        if(filter==2) {
            val artists=p.followed.map { it.id } + (favorites+recent).map { it.channel }
            val known=(p.likes+p.history).toSet()
            discoveries=withContext(Dispatchers.IO){p.catalog.suggestions(artists,known)}
        }
    }
    LazyColumn(Modifier.fillMaxSize().testTag("home.list"),contentPadding=PaddingValues(start=19.dp,end=19.dp,top=6.dp,bottom=30.dp),
        verticalArrangement=Arrangement.spacedBy(21.dp)) {
        item {
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                Image(painterResource(R.drawable.mark),null,Modifier.size(27.dp));Spacer(Modifier.width(4.dp))
                Title("HeyKasa",20,Modifier.weight(1f))
                if(p.refreshing)Loader()
                Btn(I.Settings,"Settings"){p.show("settings")}
                Box(Modifier.size(44.dp).clip(CircleShape).clickable(role=Role.Button,onClickLabel=if(p.user==null)"Sign in" else "Account"){
                    p.show(if(p.user==null)"login" else "settings")
                },Alignment.Center) {
                    Box(Modifier.size(33.dp).background(Lagoon,CircleShape),Alignment.Center) {
                        Txt(if(p.user==null)"K" else p.listener.take(1).uppercase(),16,Deep,true)
                    }
                }
            }
        }
        item {
            Column(verticalArrangement=Arrangement.spacedBy(10.dp)){
                Title(greeting,33)
                Chips(listOf("All","Music","Made for you"),filter){filter=it}
            }
        }
        if(!p.ready) item { Box(Modifier.fillMaxWidth().padding(36.dp),Alignment.Center){Loader()} }
        else if(filter==2 && (p.user==null || !p.live)) {
            if(discoveries.isNotEmpty())item { Rail("From your artists",discoveries) }
            if(favorites.isNotEmpty())item { Rail("Your favorites",favorites) }
            if(recent.isNotEmpty())item { Rail("Jump back in",recent) }
            if(discoveries.isEmpty() && favorites.isEmpty() && recent.isEmpty())item {
                Empty("Start your mix","Like songs and follow artists to shape your recommendations.",I.GraphicEq)
            }
            if(feed.explore.isNotEmpty())item { Rail("New to you",feed.explore) }
        } else {
            if(filter==0 && feed.top.isNotEmpty()) item { Feature(feed.top) }
            if(filter!=2)item { Shortcuts(filter==0) }
            if(filter!=2 && recent.isNotEmpty())item { Rail("Jump back in",recent) }
            if(feed.top.isNotEmpty()) item { Rail(if(feed.personalized)"Made for you" else "Popular right now",feed.top) }
            if(filter!=1 && feed.cards.isNotEmpty())item { Rail("Playlists to explore",feed.cards,true) }
            if(filter!=2 && feed.fresh.isNotEmpty()) item { Rail("New releases",feed.fresh) }
            if(feed.explore.isNotEmpty()) item { Rail("New to you",feed.explore) }
            if(!p.live)item {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Txt(if(feed.count>0)"Catalog saved on this phone. Streaming needs internet." else "No saved catalog. Check your connection.",14,Muted,m=Modifier.weight(1f),lines=3)
                    Btn(I.Refresh,"Refresh",Lagoon){p.refresh()}
                }
            }
        }
    }
}

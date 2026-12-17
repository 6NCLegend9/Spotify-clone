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

import android.content.Context


private fun share(context:Context,path:String) {
    val send=Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,origin+"/"+path)
    context.startActivity(Intent.createChooser(send,"Share"))
}
@Composable fun Sheet(panel:Panel) {
    val p=LocalPhone.current
    val state=rememberModalBottomSheetState(skipPartiallyExpanded=true,confirmValueChange={ it!=SheetValue.Hidden || !p.busy })
    ModalBottomSheet(onDismissRequest={if(!p.busy)p.panel=null},sheetState=state,containerColor=Ink,contentColor=Paper,dragHandle=null,
        modifier=Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top+WindowInsetsSides.Horizontal))) {
        Column(Modifier.fillMaxWidth().padding(horizontal=20.dp).imePadding().navigationBarsPadding().padding(bottom=15.dp)) {
            Box(Modifier.fillMaxWidth().height(45.dp)) {
                Box(Modifier.align(Alignment.TopCenter).padding(top=9.dp).width(36.dp).height(4.dp).background(Muted.copy(.55f),pill))
                if(p.busy)Box(Modifier.align(Alignment.CenterStart)){Loader()}
                Box(Modifier.align(Alignment.CenterEnd)){Btn(I.Close,"Close",size=20,enabled=!p.busy){p.panel=null}}
            }
            when(panel.type) {
                "playlist","browse","likes","history","songs" -> Collection(panel)
                "queue" -> QueuePanel()
                else -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom=18.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
                    when(panel.type) {
                        "settings"->SettingsPanel()
                        "login"->Login()
                        "actions"->panel.item?.let { Actions(it) }
                        "new"->NewList(panel.item)
                        "add"->panel.item?.let { Add(it) }
                        "create"->{
                            Title("Create",30)
                            CardRow("New playlist","Collect your favorite songs",I.QueueMusic,Ocean){p.show("new")}
                            CardRow("Import music","Copy audio from Files",I.FileDownload){p.launchImport?.invoke()}
                            CardRow("Join a Jam","Listen together on HeyKasa web",I.People,PanelBlue){p.show("join")}
                        }
                        "join"->Join()
                        "sleep"->{
                            Title("Sleep timer",28)
                            if(p.deck.sleepAt>0) {
                                Txt("Music will pause at "+java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(p.deck.sleepAt)),c=Muted)
                                Action("Turn timer off",I.TimerOff){p.deck.timer(0);p.panel=null}
                            }
                            listOf(5,10,15,30,45,60,90).forEach { minutes ->
                                Action(minutes.toString()+" minutes",I.Bedtime){p.deck.timer(minutes);p.panel=null}
                            }
                        }
                    }
                }
            }
        }
    }
}
@Composable private fun Action(text:String,icon:ImageVector,color:Color=Paper,click:()->Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min=44.dp).clickable(role=Role.Button,onClick=click),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(13.dp)) {
        Icon(icon,null,tint=color,modifier=Modifier.size(22.dp));Txt(text,16,color,lines=2)
    }
}
@Composable private fun Actions(s:Item) {
    val p=LocalPhone.current
    val ctx=LocalContext.current
    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
        Art(s,58)
        Column {Txt(s.title,17,b=true,lines=2);Txt(s.artist,c=Muted)}
    }
    HorizontalDivider(color=Line)
    val liked=s.id in p.likes
    Action(if(liked)"Remove from Liked Songs" else "Like song",if(liked)I.Favorite else I.FavoriteBorder) {p.panel=null;p.like(s)}
    Action("Add to playlist",I.PlaylistAdd){p.show("add",s)}
    Action("Play next",I.PlaylistPlay){p.panel=null;p.deck.enqueue(s,true)}
    Action("Add to queue",I.QueueMusic){p.panel=null;p.deck.enqueue(s,false)}
    if(!s.local) {
        Action("Song radio",I.Radio){p.radio(s)}
        if(s.channel.isNotBlank())Action("Go to artist",I.AccountCircle){p.show("browse",Item(s.channel,s.artist,cover=s.image),artist=true)}
        Action("Share",I.Share){share(ctx,"song/"+s.id)}
    }
}

@Composable fun Collection(panel:Panel) {
    val p=LocalPhone.current
    val ctx=LocalContext.current
    val playlist=p.playlists.firstOrNull {it.id==panel.id}
    val ids=when(panel.type) { "likes"->p.likes; "history"->p.history; else->playlist?.songs.orEmpty() }
    val result=if(panel.type=="browse")loadPage("",if(panel.artist)1 else 2,panel.item) else null
    val title=when(panel.type) {
        "likes" -> "Liked Songs"; "history" -> "Recently played"
        else -> playlist?.name ?: panel.item?.title ?: panel.title
    }
    var hydrating by remember { mutableStateOf(false) }
    LaunchedEffect(ids) {
        hydrating=true
        try { p.hydrate(ids) } catch(_:Exception) {} finally { hydrating=false }
    }
    val rows=result?.rows ?: if(panel.type=="songs")panel.rows else p.resolve(ids)
    val scope=rememberCoroutineScope()
    fun playAll(mix:Boolean) {
        if(result==null || panel.item==null || result.next==null) {
            p.play(rows,mix=mix)
            return
        }
        if(result.loading)return
        val queue=p.deck.queue
        val entry=p.deck.queue.getOrNull(p.deck.index)
        scope.launch(Dispatchers.Main.immediate) {
            result.complete(p,panel.item,panel.artist)
            if(p.panel!==panel || p.deck.queue!==queue || p.deck.queue.getOrNull(p.deck.index)!=entry)return@launch
            if(result.failed)p.toast("Couldn’t load all songs. Tap play or shuffle to retry.")
            else p.play(result.rows,mix=mix)
        }
    }
    var editing by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var rename by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val cover=panel.item ?: rows.firstOrNull()
    LazyColumn(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(7.dp),contentPadding=PaddingValues(bottom=24.dp)) {
        item {
            Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(10.dp)){
                if(cover!=null)Art(cover,152,if(panel.artist)76 else 14)
                Title(title,27,lines=3)
                val total=result?.total
                val count=when {
                    total!=null -> songCount(total)
                    result?.next!=null -> "${rows.size} loaded"
                    result!=null && rows.isEmpty() && result.loading -> "Loading songs…"
                    else -> songCount(rows.size)
                }
                Txt(count,14,Muted)
            }
        }
        item {
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                if(panel.artist && panel.item!=null) {
                    val following=p.followed.any{ it.id==panel.item.id }
                    OutlinedButton({p.follow(panel.item)},enabled=!p.busy){Txt(if(following)"Following" else "Follow",c=Lagoon)}
                }
                if(playlist!=null) {
                    if(playlist.editable(p.uid))Btn(if(editing)I.Done else I.Edit,"Edit songs",Lagoon){editing=!editing}
                    if(playlist.owned(p.uid)) Box {
                        Btn(I.MoreHoriz,"Playlist options"){menu=true}
                        DropdownMenu(menu,{menu=false}) {
                            DropdownMenuItem({Txt("Rename")},{menu=false;rename=true})
                            DropdownMenuItem({Txt(if(playlist.pinned)"Unpin" else "Pin")},{menu=false;p.edit(playlist,"pinned",!playlist.pinned)})
                            DropdownMenuItem({Txt("Delete",c=Color(0xffffa29e))},{menu=false;deleting=true})
                        }
                    }
                    if(playlist.source?.text("visibility")=="public")Btn(I.Share,"Share playlist"){share(ctx,"playlist/"+playlist.id)}
                }
                Spacer(Modifier.weight(1f))
                if(hydrating || result?.loading==true) Loader()
                else if(rows.isNotEmpty()) {
                    Btn(I.Shuffle,"Shuffle",Lagoon){playAll(true)}
                    Box(Modifier.size(51.dp).background(Lagoon,CircleShape).clip(CircleShape).clickable { playAll(false) },Alignment.Center) {
                        Icon(I.PlayArrow,"Play all",tint=Ink)
                    }
                }
            }
        }
        if(hydrating)item {Loader()}
        if(!hydrating && rows.size<ids.size)item {Txt("Some songs are unavailable.",14,Muted)}
        if(playlist!=null && editing) {
            itemsIndexed(playlist.songs) { i,id ->
                val item=p.resolve(listOf(id)).firstOrNull()
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                    Txt(item?.title?:"Unavailable song",m=Modifier.weight(1f),lines=2)
                    Btn(I.KeyboardArrowUp,"Move up",enabled=i>0 && !p.busy){p.changeSong(playlist,i,i-1)}
                    Btn(I.KeyboardArrowDown,"Move down",enabled=i<playlist.songs.lastIndex && !p.busy){p.changeSong(playlist,i,i+1)}
                    Btn(I.RemoveCircleOutline,"Remove from playlist",Muted,20,!p.busy){p.changeSong(playlist,i)}
                }
            }
        } else itemsIndexed(rows) { i,s -> Song(s){p.play(rows,i)} }
        if(result!=null) endOfPage(result)
        else if(rows.isEmpty() && !hydrating)item{
            Empty("No songs yet",when(panel.type){"likes"->"Tap the heart on a song to save it.";"history"->"Songs you play will appear here.";else->"Use a song’s menu to add it to a playlist."})
        }
    }
    if(playlist!=null && rename) {
        var name by remember {mutableStateOf(playlist.name)}
        AlertDialog({rename=false},title={Title("Rename playlist")},text={Input(name,"Playlist name"){name=it.take(80)}},
            confirmButton={ TextButton({p.edit(playlist,"name",name.trim());rename=false},enabled=name.isNotBlank()){Txt("Save",c=Lagoon)} },
            dismissButton={TextButton({rename=false}){Txt("Cancel")}})
    }
    if(playlist!=null && deleting) AlertDialog({deleting=false},title={Title("Delete playlist?")},
        text={Txt(playlist.name+" will be removed from your library.",lines=4)},
        confirmButton={TextButton({p.edit(playlist,"delete",true);deleting=false}){Txt("Delete",c=Color(0xffffa29e))}},
        dismissButton={TextButton({deleting=false}){Txt("Cancel")}})
}

@Composable private fun NewList(s:Item?) {
    val p=LocalPhone.current
    var name by rememberSaveable { mutableStateOf("") }
    var sync by remember { mutableStateOf(p.user!=null && s?.local!=true) }
    Title("New playlist",28)
    Input(name,"Playlist name"){name=it.take(81)}
    if(name.length>80) Txt("Use 80 characters or fewer.",c=Color(0xffffbc72))
    if(p.user!=null && s?.local!=true)Row(verticalAlignment=Alignment.CenterVertically) {
        Txt("Sync with HeyKasa",m=Modifier.weight(1f));Switch(sync,{sync=it})
    }
    if(!sync)Txt("Saved on this phone",c=Muted)
    Primary("Create playlist",name.trim().length in 1..80 && !p.busy){p.create(name,s,sync)}
}
@Composable private fun Add(s:Item) {
    val p=LocalPhone.current
    Title("Add to playlist",27)
    Primary("New playlist"){p.show("new",s)}
    if(s.local)Txt("Choose a playlist on this phone.",c=Muted)
    p.playlists.filter { it.editable(p.uid) && (!s.local || it.local) }.forEach {
        CardRow(it.name,songCount(it.songs.size),I.QueueMusic){p.addTo(s,it)}
    }
}
private fun openWeb(ctx:Context,path:String,p:Phone) {
    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(origin+"/"+path))) }
        .onFailure {p.toast("No browser available.")}
}
@Composable private fun Web(label:String,path:String) {
    val p=LocalPhone.current
    val ctx=LocalContext.current
    Action(label,I.OpenInNew,Muted){openWeb(ctx,path,p)}
}
@Composable private fun SettingsPanel() {
    val p=LocalPhone.current
    Title(if(p.user==null)"Settings" else p.listener,30,lines=2)
    if(p.user==null) {
        Txt("Sign in for HeyKasa streaming, playlists and likes. Guest playlists stay on this phone.",c=Muted,lines=4)
        Primary("Log in"){p.show("login")}
    } else Action("Log out",I.Logout){p.auth()}
    Row(verticalAlignment=Alignment.CenterVertically) {
        Txt("Private listening",16,b=true,m=Modifier.weight(1f))
        Switch(p.privateMode || p.serverPrivate,{p.privateMode=it;p.save()},enabled=!p.serverPrivate)
    }
    Txt(when {
        p.privacyPending -> "Listening stays private until your account settings load."
        p.serverPrivate -> "Private session is enabled in your HeyKasa account."
        else -> "Private listening keeps new plays and searches out of your history."
    },14,Muted,lines=4)
    Txt("HeyKasa downloads audio for the current and next songs on Wi-Fi or mobile data. The temporary cache holds up to 128 MiB. Private listening skips downloads.",14,Muted,lines=5)
    Txt("If needed, HeyKasa searches Audius and Openverse by title and artist. Private listening skips these searches. Made using the Openverse API. Openverse does not endorse or certify HeyKasa.",13,Muted,lines=8)
    p.deck.recording?.takeIf { it.provider!=Provider.YOUTUBE }?.let { recording ->
        var expanded by remember(recording.page) { mutableStateOf(false) }
        Action("Song credits",if(expanded)I.ExpandLess else I.ExpandMore) { expanded=!expanded }
        if(expanded) {
            val uri=LocalUriHandler.current
            fun visit(url:String) {
                runCatching { uri.openUri(url) }.onFailure { p.toast("Couldn’t open this link.") }
            }
            TextButton({ visit(recording.page) }) { Txt(recording.provider.label,c=Lagoon) }
            if(recording.license!=null && recording.credit!=null) {
                TextButton({ visit(recording.license) }) { Txt(recording.credit,13,Muted,lines=5) }
            }
        }
    }
    Action("Play queue",I.QueueMusic){p.show("queue")}
    Action("Sleep timer",I.Bedtime){p.show("sleep")}
    HorizontalDivider(color=Line)
    Txt(if(p.live)"Live catalog" else "Saved catalog · %,d songs".format(p.feed.count),c=Lagoon)
    Action(if(p.refreshing)"Refreshing…" else "Refresh library",I.Refresh){if(!p.refreshing)p.refresh()}
    Title("HeyKasa on the web",20)
    if(!p.live)Txt("Online services are unavailable. Sign-in, lyrics and these links may not work.",14,Muted,lines=4)
    Web("Friends","friends");Web("Your Year","your-year");Web("Account settings","settings");Web("Privacy","privacy");Web("Terms","terms")
    Txt("Imported songs stay on this phone. HeyKasa doesn’t upload your files.",13,Muted,lines=4)
    Txt("HeyKasa "+BuildConfig.VERSION_NAME+" · Android build "+BuildConfig.VERSION_CODE,13,Muted)
}
@Composable private fun Login() {
    val p=LocalPhone.current
    var email by remember { mutableStateOf("") }
    var pass by remember { mutableStateOf("") }
    Title("Welcome back",30)
    Input(email,"Email address"){email=it}
    Input(pass,"Password",secret=true){pass=it}
    Primary(if(p.busy)"Signing in…" else "Log in",email.isNotBlank() && pass.isNotEmpty() && !p.busy){p.auth(email,pass)}
    Web("Reset password on the web","reset-password");Web("Create a HeyKasa account","signup")
    Action("Continue as guest",I.AccountCircle){if(!p.busy)p.panel=null}
}
@Composable private fun Join() {
    val p=LocalPhone.current
    val ctx=LocalContext.current
    var code by remember {mutableStateOf("")}
    Title("Join a Jam",28)
    Txt("Enter the six-character code from your host. The room opens on HeyKasa web.",c=Muted,lines=5)
    Input(code,"Room code"){code=it.trim().uppercase().take(6)}
    Primary("Open room in browser",code.matches(Regex("[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}"))){openWeb(ctx,"jam/"+code,p)}
}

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

private val hues=listOf(0xffac435d,0xff6b4893,0xffa44c2c,0xff086d7d,0xff345ab1,
    0xff84622f,0xff287060,0xff9d4668,0xff3c5876,0xff74508e).map {Color(it)}

class Results {
    var rows by mutableStateOf(listOf<Item>())
    var next by mutableStateOf<String?>(null)
    var total by mutableStateOf<Int?>(null)
    var attempt by mutableIntStateOf(0)
    var loading by mutableStateOf(true)
    var failed by mutableStateOf(false)
    fun more() { if(!loading) attempt++ }

    // Complete the collection before choosing the first shuffled entry. Keep
    // successful pages on screen if the next request needs to be retried.
    suspend fun complete(p:Phone,card:Item,artist:Boolean) {
        val seen=mutableSetOf<String>()
        loading=true
        failed=false
        try {
            while(true) {
                val cursor=next ?: break
                check(seen.add(cursor))
                val page=p.page("",if(artist)1 else 2,card,cursor)
                currentCoroutineContext().ensureActive()
                rows=(rows+page.items).distinctBy { it.id }
                p.remember(page.items)
                next=page.next
            }
        } catch(e:CancellationException) { throw e }
        catch(_:Exception) { failed=true }
        finally { loading=false }
    }
}
@Composable fun loadPage(q:String,kind:Int,card:Item?=null): Results {
    val p=LocalPhone.current
    val state=remember(q,kind,card,p.live,p.ready){ Results() }
    LaunchedEffect(state,state.attempt) {
        if(card==null && q.isBlank())return@LaunchedEffect
        state.loading=true
        state.failed=false
        try {
            if(card==null)delay(260)
            val page=p.page(q,kind,card,state.next)
            ensureActive()
            state.rows=(state.rows+page.items).distinctBy { it.id }
            state.total=page.total ?: state.total
            state.next=page.next
            if(kind==0 || card!=null)p.remember(page.items)
        } catch(e:CancellationException){ throw e }
        catch(_:Exception){state.failed=true}
        finally {state.loading=false}
    }
    return state
}
fun LazyListScope.endOfPage(r:Results) {
    item {
        Box(Modifier.fillMaxWidth().padding(vertical=16.dp),Alignment.Center) {
            when {
                r.loading -> Loader()
                r.failed -> Primary("Try again"){r.more()}
                r.next!=null -> Primary("Load more"){r.more()}
                r.rows.isEmpty() -> Empty("No results","Try another title or artist.",I.Search)
            }
        }
    }
}

// Keep the field in the same composition as the keyboard animates. In a
// short landscape window, the remaining height may only fit a single row.
@Composable private fun BrowseLayout(
    heading:@Composable RowScope.()->Unit,
    field:@Composable ()->Unit,
    filters:@Composable ()->Unit,
    filtersFirst:Boolean=false,
    actions:@Composable ()->Unit={},
    results:@Composable ()->Unit
) {
    val typing=WindowInsets.ime.getBottom(LocalDensity.current)>0
    BoxWithConstraints(Modifier.fillMaxSize().padding(horizontal=19.dp)) {
        val compact=typing || maxHeight<260.dp
        val sideBySide=maxWidth>=380.dp && maxHeight<155.dp
        val compactRows=maxHeight<MediaRowSize.Normal.height.dp
        val gap=if(compact)4.dp else 12.dp
        Row(Modifier.fillMaxSize(),horizontalArrangement=Arrangement.spacedBy(10.dp)) {
            val scroll=rememberScrollState()
            val controls=if(sideBySide) Modifier.verticalScroll(scroll) else Modifier
            Column(Modifier.weight(1f).then(controls).padding(top=if(sideBySide)0.dp else gap),
                verticalArrangement=Arrangement.spacedBy(gap)) {
                if(!compact) Row(verticalAlignment=Alignment.CenterVertically) {
                    heading()
                    actions()
                }
                if(filtersFirst && !sideBySide) filters()
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { field() }
                    if(compact && !typing && !sideBySide) actions()
                }
                if(!filtersFirst || sideBySide) filters()
                if(sideBySide && !typing) Row { actions() }
                if(!sideBySide) results()
            }
            if(sideBySide) {
                val size=if(compactRows) MediaRowSize.Compact else MediaRowSize.Normal
                Box(Modifier.weight(1.25f)) {
                    CompositionLocalProvider(LocalMediaRowSize provides size) { results() }
                }
            }
        }
    }
}

@Composable fun Search() {
    val p=LocalPhone.current
    var query by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableIntStateOf(0) }
    val q=query.trim()
    val state=loadPage(q,kind)
    val focus=LocalFocusManager.current
    BackHandler(query.isNotEmpty() && !p.deck.expanded) {query="";focus.clearFocus()}
    BrowseLayout(
        heading={
            Title("Search",32,Modifier.weight(1f))
            if(!p.live && p.feed.count>0)Txt("%,d songs".format(p.feed.count),14,Lagoon)
        },
        field={
            Input(query,"Songs, artists, playlists",search=true,done={p.searchTerm(q)}) {
                query=it.take(100)
                if(it.isEmpty()) {kind=0;focus.clearFocus()}
            }
        },
        filters={ if(q.isNotEmpty())Chips(listOf("Songs","Artists","Playlists"),kind){kind=it} }
    ) {
        key(kind,q) {
            LazyColumn(Modifier.fillMaxSize(),verticalArrangement=Arrangement.spacedBy(9.dp),contentPadding=PaddingValues(bottom=32.dp)) {
                if(q.isBlank()) {
                    if(p.searches.isNotEmpty()) {
                        item { Row(verticalAlignment=Alignment.CenterVertically) {
                            Title("Recent searches",21,Modifier.weight(1f))
                            TextButton({p.searches=listOf();p.save()}){Txt("Clear",14)}
                        } }
                        item { LazyRow(horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                            items(p.searches) { term -> Box(Modifier.clip(pill).background(Raised).clickable {query=term}
                                .heightIn(min=44.dp).padding(horizontal=15.dp),Alignment.Center){Txt(term,14)} }
                        } }
                    }
                    item { Title("Browse all",23,Modifier.padding(vertical=6.dp)) }
                    val cards=p.feed.cards
                    items((cards.size+1)/2) { row ->
                        Row(horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                            repeat(2) { col ->
                                val i=row*2+col
                                val card=cards.getOrNull(i)
                                if(card==null)Spacer(Modifier.weight(1f)) else {
                                    val hue=hues[i%hues.size]
                                    Box(Modifier.weight(1f).height(102.dp).clip(round(12)).background(
                                        Brush.verticalGradient(listOf(hue,hue.copy(.73f)))).testTag("search.card."+i)
                                        .clickable {focus.clearFocus();p.show("browse",card)}) {
                                        Art(card,77,7,Modifier.align(Alignment.BottomEnd).offset(15.dp,20.dp).rotate(23f).shadow(7.dp))
                                        Txt(card.title,18,Color.White,true,Modifier.padding(13.dp),2)
                                    }
                                }
                            }
                        }
                    }
                    if(cards.isEmpty() && !p.ready)item {Loader()}
                } else {
                    val rows=state.rows
                    itemsIndexed(rows) { i,s ->
                        if(kind==0) Song(s) { p.searchTerm(q);p.play(rows,i) }
                        else CardRow(s.title,if(kind==1)"Artist" else "Playlist",card=s,circle=kind==1) {
                            p.searchTerm(q);p.show("browse",s,artist=kind==1)
                        }
                    }
                    endOfPage(state)
                }
            }
        }
    }
}
@Composable fun Library() {
    val p=LocalPhone.current
    var kind by rememberSaveable { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    val q=query.trim()
    var removal by remember { mutableStateOf<Item?>(null) }
    val lists=p.playlists.filter { it.name.contains(q,true) }.sortedByDescending {it.pinned}
    val artists=p.followed.filter { it.title.contains(q,true) }
    val tracks=when {
        kind==0 && q.isNotEmpty() -> (p.resolve(p.likes)+p.imports).distinctBy { it.id }
        kind==3 -> p.imports
        else -> emptyList()
    }.filter { it.title.contains(q,true) || it.artist.contains(q,true) }
    BrowseLayout(
        heading={ Title("Your Library",29,Modifier.weight(1f)) },
        actions={
            Btn(I.Add,"Create"){p.show("create")}
            Btn(I.Settings,"Settings"){p.show("settings")}
        },
        filtersFirst=true,
        filters={ Chips(listOf("All","Playlists","Artists","On device"),kind){kind=it} },
        field={ Input(query,"Find in your library",search=true){query=it.take(100)} }
    ) {
        key(q,kind) {
            LazyColumn(Modifier.fillMaxSize().testTag("library.list"),verticalArrangement=Arrangement.spacedBy(12.dp),contentPadding=PaddingValues(bottom=26.dp)){
                if(kind==0 && q.isBlank()) {
                    item { CardRow("Liked Songs",songCount(p.likes.size),I.Favorite,Color(0xff5951a6)){p.show("likes")} }
                    item { CardRow("Recently played",songCount(p.history.size),I.History,Ocean){p.show("history")} }
                }
                if(kind==0 && q.isNotEmpty()) {
                    itemsIndexed(tracks) { i,s -> Song(s) { p.play(tracks,i) } }
                    if(tracks.isEmpty() && lists.isEmpty() && artists.isEmpty()) item {
                        Empty("No matches","Try another title, artist or playlist.",I.Search)
                    }
                }
                if(kind==0 || kind==1) {
                    items(lists) { list ->
                        val first=p.resolve(list.songs.take(1)).firstOrNull()
                        val desc=(if(list.pinned)"Pinned · " else "")+(if(list.local)"On device" else "HeyKasa")+" · "+songCount(list.songs.size)
                        CardRow(list.name,desc,I.QueueMusic,card=first){p.show("playlist",id=list.id)}
                    }
                    if(kind==1 && lists.isEmpty()) item {
                        Empty("No playlists here","Start a collection for your next listen.",I.QueueMusic)
                        Primary("New playlist"){p.show("new")}
                    }
                }
                if(kind==0 || kind==2) {
                    items(artists) { s -> CardRow(s.title,"Artist",card=s,circle=true) {p.show("browse",s,artist=true)} }
                    if(kind==2 && artists.isEmpty()) item {
                        Empty("Follow an artist","Open an artist from Search and tap Follow.",I.People)
                        Primary("Find artists"){p.tab=1}
                    }
                }
                if(kind==3) {
                    item {
                        Row(verticalAlignment=Alignment.CenterVertically) {
                            Title("On this phone",21,Modifier.weight(1f))
                            TextButton({p.launchImport?.invoke()}) { Icon(I.FileDownload,null);Txt("Import",c=Lagoon,b=true) }
                        }
                    }
                    if(tracks.isEmpty()) item { Empty(if(q.isBlank())"No imported music" else "No matches","Use Import to add music from Files.") }
                    itemsIndexed(tracks){ i,s ->
                        Row(verticalAlignment=Alignment.CenterVertically){
                            Box(Modifier.weight(1f)){ Song(s){p.play(tracks,i)} }
                            Btn(I.DeleteOutline,"Remove "+s.title,Muted,18){removal=s}
                        }
                    }
                }
                if(p.user==null)item {
                    TextButton({ p.show("login") }) { Icon(I.AccountCircle,null);Txt("  Log in to sync your HeyKasa library",c=Lagoon,lines=2) }
                }
            }
        }
    }
    removal?.let { s ->
        AlertDialog(onDismissRequest={removal=null},title={Title("Remove song?")},
            text={ Txt("Remove "+s.title+" and its local copy from HeyKasa?",lines=5) },
            confirmButton={TextButton({ p.remove(s);removal=null }) {Txt("Remove",c=Lagoon)}},
            dismissButton={TextButton({removal=null}) {Txt("Cancel")}})
    }
}

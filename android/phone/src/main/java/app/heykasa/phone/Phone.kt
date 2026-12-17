package app.heykasa.phone

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import java.io.File
import java.util.UUID
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

data class Panel(val type:String,val title:String="",val item:Item?=null,
                 val rows:List<Item> = emptyList(),val id:String="",val artist:Boolean=false)
data class Playlist(val id:String,val name:String,val songs:List<String>,val pinned:Boolean=false,
                    val source:JSONObject?=null) {
    val local get()=id.startsWith("device:")
    fun encode()=source ?: json("_id" to id,"name" to name,"songs" to JSONArray(songs),"pinned" to pinned)
    fun owned(user:String)=local || (user.isNotEmpty() && (source?.optJSONObject("user")?.text("_id")==user || source?.text("user")==user))
    fun editable(user:String)=owned(user) || source?.optJSONArray("collaborators").objects().any { it.text("_id")==user } ||
        user in source?.optJSONArray("collaborators").strings()
    companion object {
        fun read(j:JSONObject):Playlist {
            val id=j.getString("_id")
            return Playlist(id,j.getString("name"),j.optJSONArray("songs").strings(),j.optBoolean("pinned"),
                j.takeUnless { id.startsWith("device:") })
        }
    }
}
// Merge newest first. Undated likes and old libraries use the last known
// relative order, with new server entries ahead of previously seen tracks.
internal fun mergedIds(current:List<String>, remote:List<String>,
                       localDates:Map<String,Long> = emptyMap(), remoteDates:Map<String,Long> = emptyMap()):List<String> {
    val synced=remote.distinct()
    val ranks=synced.withIndex().associate { it.value to it.index }
    val known=current.toHashSet()
    var boundary=synced.takeWhile { it !in known }.size
    var cursor=0
    val result=linkedSetOf<String>()
    for(id in current) {
        ranks[id]?.let { boundary=maxOf(boundary,it+1) }
        if(!localId.matches(id) || id in result) continue
        val local=localDates[id]
        while(cursor<synced.size) {
            val next=synced[cursor]
            val date=remoteDates[next]
            if(local!=null && date!=null) {
                if(date<local) break
            } else if(cursor>=boundary) break
            result.add(next)
            cursor++
        }
        result.add(id)
    }
    result.addAll(synced.drop(cursor))
    return result.toList()
}

internal fun mergedLikes(current:List<String>, data:JSONObject, importLikes:Map<String,Long>):List<String> {
    val liked=data.optJSONArray("favourites").strings().asReversed()
    val added=data.optJSONObject("favouriteAddedAt")
    val dates=liked.mapNotNull { id ->
        val value=added?.text(id)?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
        runCatching { id to Instant.parse(value).toEpochMilli() }.getOrNull()
    }.toMap()
    return mergedIds(current,liked,importLikes,dates)
}

class Phone(val app:Kasa) {
    val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    val api=Service(app)
    val catalog=Catalog(app)
    val deck=Deck(this)
    private val prefs=app.getSharedPreferences("library",Context.MODE_PRIVATE)
    private var refreshedAt=0L
    private var revision=0
    private val cache=mutableStateMapOf<String,Item>()
    var user by mutableStateOf<JSONObject?>(null)
    val uid get()=user?.text("id").orEmpty()
    val listener get()=user?.text("name").orEmpty().ifBlank { user?.text("email")?.substringBefore("@")?:"Listener" }
    var panel by mutableStateOf<Panel?>(null)
    var tab by mutableIntStateOf(0)
    var error by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    var saved=Feed()
    var feed by mutableStateOf(Feed())
    var live by mutableStateOf(false)
    var refreshing by mutableStateOf(false)
    var ready by mutableStateOf(false)
    var privateMode by mutableStateOf(false)
    private var profilePrivate by mutableStateOf<Boolean?>(false)
    val privacyPending get()=profilePrivate==null
    val serverPrivate get()=profilePrivate!=false
    var likes by mutableStateOf(listOf<String>())
    var history by mutableStateOf(listOf<String>())
    private val importPlays=mutableMapOf<String,Long>()
    private val importLikes=mutableMapOf<String,Long>()
    var searches by mutableStateOf(listOf<String>())
    var playlists by mutableStateOf(listOf<Playlist>())
    var followed by mutableStateOf(listOf<Item>())
    var imports by mutableStateOf(listOf<Item>())
    var launchImport:(()->Unit)?=null
    private var refreshTask:Job?=null
    private val libKey get()="account:"+uid
    private var restored=false
    fun checkpoint() {
        val active=deck.current
        val editor=prefs.edit()
        if(!privateMode && !serverPrivate && active?.local==true) {
            editor.putString("last:"+uid,active.id).putLong("position:"+uid,deck.position)
        } else editor.remove("last:"+uid).remove("position:"+uid)
        editor.apply()
    }
    private fun restore() {
        if(restored || deck.current!=null) return
        restored=true
        if(privateMode || serverPrivate)return
        val last=prefs.getString("last:"+uid,null)
        imports.firstOrNull { it.id==last }?.let { deck.restore(it,prefs.getLong("position:"+uid,0)) }
    }
    init {
        imports=runCatching { JSONArray(prefs.getString("imports","[]")).items().filter { it.local && localFile(it).exists() } }.getOrDefault(listOf())
        remember(imports)
        loadLibrary()
        scope.launch {
            saved=runCatching { withContext(Dispatchers.IO) { catalog.home() } }.getOrElse { toast("Could not open the saved catalog.");Feed() }
            feed=saved
            remember(saved.top+saved.fresh+saved.explore)
            ready=true
            refresh()
        }
    }
    fun toast(s:String) { Toast.makeText(app,s,Toast.LENGTH_SHORT).show() }
    fun show(type:String,item:Item?=null,title:String="",rows:List<Item> = emptyList(),id:String="",artist:Boolean=false) {
        panel=Panel(type,title,item,rows,id,artist)
    }
    fun play(rows:List<Item>,i:Int=0,mix:Boolean=false) {
        if(rows.isEmpty()) return
        panel=null
        deck.play(rows,i,mix)
    }
    fun remember(items:List<Item>) { items.forEach { cache[it.id]=it } }
    fun resolve(ids:List<String>)=ids.mapNotNull { cache[it] }
    suspend fun hydrate(ids:List<String>) {
        val missing=ids.distinct().filter { videoId.matches(it) && !cache.containsKey(it) }
        if(missing.isEmpty())return
        remember(withContext(Dispatchers.IO){ catalog.find(missing) })
        if(live) missing.filterNot { it in cache }.chunked(50).forEach { batch ->
            val data=api.request("youtube-videos",mapOf("id" to batch.joinToString(",")))
            remember(data.optJSONArray("tracks").songs())
        }
    }
    private fun loadLibrary() {
        val data=runCatching { JSONObject(prefs.getString(libKey,"{}")!!) }.getOrElse { JSONObject() }
        // Imports belong to the device. Another listener may have removed a file.
        val available=imports.mapTo(hashSetOf()) { it.id }
        fun missing(id:String)=id.startsWith("file:") && id !in available
        likes=data.optJSONArray("likes").strings().filterNot(::missing)
        importLikes.clear()
        data.optJSONObject("importLikes")?.let { dates ->
            for(id in likes) if(localId.matches(id) && dates.optLong(id)>0) importLikes[id]=dates.optLong(id)
        }
        history=data.optJSONArray("history").strings().filterNot(::missing)
        importPlays.clear()
        data.optJSONObject("importPlays")?.let { dates ->
            for(id in history) if(localId.matches(id) && dates.optLong(id)>0) importPlays[id]=dates.optLong(id)
        }
        searches=data.optJSONArray("search").strings()
        followed=data.optJSONArray("followed").items()
        privateMode=data.optBoolean("privateMode")
        playlists=data.optJSONArray("lists").objects().mapNotNull { runCatching { Playlist.read(it) }.getOrNull() }
            .map { if(it.local) it.copy(songs=it.songs.filterNot(::missing)) else it }
        if(prefs.getString("last:"+uid,null)?.let(::missing)==true)
            prefs.edit().remove("last:"+uid).remove("position:"+uid).apply()
        remember(data.optJSONArray("known").songs())
    }
    fun save() {
        revision++
        if(privateMode || serverPrivate) checkpoint()
        val ids=(likes+history+playlists.flatMap { it.songs }).distinct().take(1500)
        importPlays.keys.retainAll(history.toSet())
        importLikes.keys.retainAll(likes.toSet())
        val data=json("likes" to JSONArray(likes),"history" to JSONArray(history),"privateMode" to privateMode,
            "importPlays" to JSONObject(importPlays),"importLikes" to JSONObject(importLikes),
            "followed" to JSONArray(followed.map { it.encode() }),"search" to JSONArray(searches),
            "lists" to JSONArray(playlists.map { it.encode() }),
            "known" to JSONArray(resolve(ids).filterNot { it.local }.map { it.encode() }))
        prefs.edit().putString(libKey,data.toString()).apply()
    }
    internal fun switchAccount(u:JSONObject?) {
        if(uid!=u?.text("id").orEmpty()) {
            deck.clear();panel=null;tab=0
            user=u;profilePrivate=if(u==null) false else null
            feed=saved;live=false
            loadLibrary()
        } else user=u
    }
    fun refreshIfStale() {
        val interval=if(live)300000L else 60000L
        if(!refreshing && android.os.SystemClock.elapsedRealtime()-refreshedAt>interval) refresh()
    }
    fun refresh() {
        if(!ready || busy)return
        refreshedAt=android.os.SystemClock.elapsedRealtime()
        refreshTask?.cancel()
        refreshTask=scope.launch {
            refreshing=true
            try {
                val who=api.request("auth/session",timeout=5).optJSONObject("user")
                ensureActive()
                switchAccount(who)
                val current=revision
                val response=api.request("recommendations",timeout=10)
                val sections=response.getJSONObject("sections")
                val picks=sections.getJSONObject("forYou")
                val top=picks.optJSONArray("tracks").songs()
                val fresh=sections.optJSONArray("newReleases").songs()
                val more=sections.optJSONObject("explore")?.optJSONArray("tracks").songs()
                ensureActive()
                profilePrivate=if(who==null) false else response.optJSONObject("profile")?.opt("privateSession") as? Boolean
                live=true
                feed=Feed(top.ifEmpty { saved.top },fresh.ifEmpty { saved.fresh },more.ifEmpty { saved.explore },
                    picks.optJSONArray("playlists").items().ifEmpty { saved.cards },saved.count,response.text("basis")!="popular")
                remember(top+fresh+more)
                if(who!=null) {
                    val liked=api.request("favourite").getJSONObject("data")
                    val lists=api.request("userPlaylists").getJSONObject("data").optJSONArray("playlists").objects().map { Playlist.read(it) }
                    val follows=api.request("followedArtists").optJSONArray("artists").items()
                    val rows=api.request("history").optJSONArray("data")
                    val past=rows.songs()
                    val dates=rows.objects().mapNotNull { row ->
                        val time=runCatching { Instant.parse(row.text("playedAt")).toEpochMilli() }.getOrNull()
                        time?.let { row.text("id") to it }
                    }.toMap()
                    if(revision==current && !busy) {
                        remember(past)
                        likes=mergedLikes(likes,liked,importLikes)
                        playlists=playlists.filter { it.local }+lists
                        followed=follows
                        history=mergedIds(history,past.map { it.id },importPlays,dates).take(100)
                        save()
                    }
                }
            } catch(e:CancellationException){throw e}
            catch(_:Exception) { live=false; feed=saved }
            finally { refreshing=false }
            restore()
            runCatching { hydrate(likes+history+playlists.mapNotNull { it.songs.firstOrNull() }) }
        }
    }
    suspend fun page(q:String,kind:Int,card:Item?=null,token:String?=null):Page {
        if((live || token!=null) && token?.startsWith("local:")!=true) {
            try {
                val p=api.page(q,kind,card,token)
                if(p.items.isNotEmpty() || token!=null) return p
            } catch(e:Exception) { if(e is CancellationException || token!=null)throw e }
        }
        return withContext(Dispatchers.IO) {
            val offset=token?.removePrefix("local:")?.toIntOrNull() ?: 0
            if(card!=null) catalog.collection(card.id,kind==1,offset) else catalog.search(q,kind,offset)
        }
    }
    fun action(block:suspend ()->Unit) {
        if(busy)return
        scope.launch {
            busy=true
            try { block() }
            catch(e:CancellationException) { throw e }
            catch(e:Exception) { error=(e as? Unavailable)?.message?:"Couldn’t finish that request. Check your connection and try again." }
            finally { busy=false }
        }
    }
    fun auth(email:String?=null,password:String="")=action {
        refreshTask?.cancelAndJoin()
        val account=if(email==null) { runCatching { api.logout() }; null } else api.login(email,password)
        switchAccount(account)
        panel=null
        busy=false
        refresh()
    }
    fun searchTerm(q:String) {
        if(privateMode || serverPrivate || q.isBlank()) return
        searches=(listOf(q)+searches.filter { it!=q }).take(10)
        save()
    }
    fun played(s:Item) {
        remember(listOf(s))
        checkpoint()
        if(privateMode || serverPrivate)return
        if(s.local) importPlays[s.id]=System.currentTimeMillis()
        history=(listOf(s.id)+history.filter { it!=s.id }).take(100)
        save()
        if(user!=null && !s.local) scope.launch {
            runCatching { api.change("history",json("entry" to s.encode().put("thumbnail",s.image))) }
        }
    }
    fun like(s:Item)=action {
        val enable=s.id !in likes
        if(user!=null && !s.local)api.change("favourite",json("id" to s.id,"liked" to enable))
        if(enable && s.local)importLikes[s.id]=System.currentTimeMillis()
        likes=if(enable) listOf(s.id)+likes else likes-s.id
        remember(listOf(s));save()
        toast(if(enable)"Added to Liked Songs" else "Removed from Liked Songs")
    }
    fun follow(item:Item)=action {
        val enable=followed.none { it.id==item.id }
        followed=if(user==null) {
            if(enable) listOf(item)+followed else followed.filterNot { it.id==item.id }
        } else api.change("followedArtists",json("channelId" to item.id,"name" to item.title,
            "thumbnail" to item.image,"followed" to enable)).optJSONArray("artists").items()
        save()
    }
    fun radio(song:Item)=action {
        val rows=if(live) runCatching { api.request("youtube-radio",mapOf("id" to song.id,"q" to song.title+" "+song.artist)).optJSONArray("results").songs() }.getOrNull() else null
        val other=rows?.takeIf { it.isNotEmpty() } ?: withContext(Dispatchers.IO) {
            catalog.suggestions(listOf(song.channel)+feed.explore.map { it.channel },setOf(song.id))
        }
        play((listOf(song)+other+feed.explore).distinctBy { it.id })
    }
    fun create(name:String,item:Item?,sync:Boolean)=action {
        val ids=listOfNotNull(item?.id)
        val list=if(sync && user!=null && item?.local!=true) Playlist.read(api.change("userPlaylists",
            json("name" to name.trim(),"songs" to JSONArray(ids))).getJSONObject("data").getJSONObject("playlist"))
        else Playlist("device:"+UUID.randomUUID(),name.trim(),ids)
        playlists=listOf(list)+playlists
        item?.let { remember(listOf(it)) }
        save();panel=null;toast("Playlist created")
    }
    private fun update(p:Playlist) { playlists=playlists.map { if(it.id==p.id)p else it };save() }
    fun edit(list:Playlist,op:String,v:Any)=action {
        if(op=="delete") {
            if(!list.local) api.change("userPlaylists",json("playlistId" to list.id),"DELETE")
            playlists=playlists.filterNot { it.id==list.id };save();panel=null
        } else if(list.local) {
            update(if(op=="name") list.copy(name=v.toString()) else list.copy(pinned=v as Boolean))
        } else {
            val r=api.change("userPlaylists",json("playlistId" to list.id,"action" to op,"value" to v),"PATCH")
            update(Playlist.read(r.getJSONObject("data").getJSONObject("playlist")))
        }
    }
    fun addTo(item:Item,p:Playlist)=action {
        if(item.id in p.songs)throw Unavailable("This song is already in the playlist.")
        if(!p.local && item.local)throw Unavailable("Choose a playlist on this phone.")
        remember(listOf(item))
        if(p.local)update(p.copy(songs=p.songs+item.id)) else {
            val r=api.change("userPlaylists/songs",json("playlistID" to p.id,"song" to item.id,"requestId" to UUID.randomUUID().toString()))
            update(Playlist.read(r.getJSONObject("data").getJSONObject("playlist")))
        }
        panel=null; toast("Added to "+p.name)
    }
    fun changeSong(p:Playlist,from:Int,to:Int?=null)=action {
        if(from !in p.songs.indices || (to!=null && to !in p.songs.indices))return@action
        if(p.local) {
            val items=p.songs.toMutableList()
            val id=items.removeAt(from)
            if(to!=null) items.add(to,id)
            update(p.copy(songs=items))
        } else {
            val entries=p.source?.optJSONArray("items").objects()
            val b=json("playlistID" to p.id,"expectedRevision" to p.source?.opt("revision"),"entryId" to entries.getOrNull(from)?.text("entryId"))
            if(to!=null) {
                val before=if(to>from) to+1 else to
                b.put("beforeEntryId",entries.getOrNull(before)?.text("entryId") ?: JSONObject.NULL)
            } else b.put("song",p.songs[from])
            val r=api.change("userPlaylists/songs",b,if(to==null)"DELETE" else "PATCH")
            update(Playlist.read((r.optJSONObject("data")?:r).getJSONObject("playlist")))
        }
    }
    fun localFile(s:Item):File {
        require(s.local)
        return File(app.filesDir,s.id.removePrefix("file:"))
    }
    private fun saveImports() { prefs.edit().putString("imports",JSONArray(imports.map { it.encode() }).toString()).apply() }
    fun remove(s:Item) {
        if(!s.local)return
        deck.forget(s.id)
        localFile(s).delete()
        cache.remove(s.id)
        imports=imports.filterNot { it.id==s.id }
        likes=likes.filterNot { it==s.id };history=history.filterNot { it==s.id }
        playlists=playlists.map { if(it.local)it.copy(songs=it.songs.filterNot { id -> id==s.id }) else it }
        if(prefs.getString("last:"+uid,null)==s.id) checkpoint()
        saveImports();save()
    }
    fun importAudio(uris:List<Uri>)=action {
        val added=withContext(Dispatchers.IO) {
            uris.distinct().mapNotNull { uri ->
                val blank=Item("file:"+UUID.randomUUID(),"")
                val f=localFile(blank)
                runCatching {
                    check(uri.scheme=="content")
                    val cr=app.contentResolver
                    val title=cr.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null)?.use {
                        if(it.moveToFirst()) it.getString(0)?.substringBeforeLast('.') else null
                    }
                    requireNotNull(cr.openInputStream(uri)).use { src-> f.outputStream().use { dst -> src.copyTo(dst) } }
                    val meta=MediaMetadataRetriever()
                    try {
                        meta.setDataSource(f.path)
                        check(meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO)=="yes")
                        blank.copy(title=meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?:title?:"Audio",
                            artist=meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?:"On this phone",
                            seconds=(meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.div(1000)?:0).toInt())
                    } finally { meta.release() }
                }.onFailure { f.delete() }.getOrNull()
            }
        }
        imports=added+imports;remember(added);saveImports()
        toast(if(added.isEmpty())"No playable audio found" else "Imported "+added.size+" tracks")
    }
}

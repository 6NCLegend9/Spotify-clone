package app.heykasa.phone

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

val videoId = Regex("[A-Za-z0-9_-]{11}")
val localId = Regex("file:[a-f0-9-]{36}")
fun String.artwork() = if (videoId.matches(this)) "https://i.ytimg.com/vi/$this/hqdefault.jpg" else ""
fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)
fun JSONArray?.strings() = if (this == null) emptyList() else List(length()){ optString(it) }.filter { it.isNotBlank() }
fun JSONArray?.objects() = if (this == null) emptyList() else List(length()){ optJSONObject(it) }.filterNotNull()
fun json(vararg pairs: Pair<String,Any?>) = JSONObject().apply { pairs.forEach { (k,v) -> put(k,v) } }

data class Item(val id:String, val title:String, val artist:String="", val seconds:Int=0, val channel:String="", val cover:String="") {
    val local get() = localId.matches(id)
    val image get() = if (cover.startsWith("https://")) cover else id.artwork()
    fun encode() = json("id" to id,"title" to title,"channel" to artist,"duration" to seconds,
        "channelId" to channel,"thumbnail" to cover)
    companion object {
        fun read(row:JSONObject) = Item(row.text("id").ifBlank { row.text("channelId") },
            row.text("title").ifBlank { row.text("name").ifBlank { row.text("channel").ifBlank { "Untitled" } } },
            row.text("channel"),row.optInt("duration"),row.text("channelId"),row.text("thumbnail"))
    }
}
fun JSONArray?.items() = objects().map { Item.read(it) }.filter { it.id.isNotBlank() }
fun JSONArray?.songs() = items().filter { videoId.matches(it.id) }
data class Feed(val top:List<Item> = listOf(), val fresh:List<Item> = listOf(),
    val explore:List<Item> = listOf(), val cards:List<Item> = listOf(), val count:Int=0, val personalized:Boolean=false)
data class Page(val items:List<Item>, val next:String? = null, val total:Int? = null)
class Catalog(private val ctx:Context) {
    private val db:SQLiteDatabase? by lazy {
        val f = File(ctx.noBackupFilesDir,"songs-"+BuildConfig.CATALOG_KEY+".db")
        if(!f.exists() && BuildConfig.CATALOG_KEY != "0") {
            val stage = File(f.parentFile,"index.tmp")
            ctx.assets.open("Catalog.sqlite").use { src -> stage.outputStream().use { src.copyTo(it) } }
            check(stage.renameTo(f))
            f.parentFile?.listFiles()?.filter { it != f && it.name.matches(Regex("songs-[0-9]+\\.db")) }?.forEach { it.delete() }
        }
        if(f.isFile) SQLiteDatabase.openDatabase(f.path,null,SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS) else null
    }
    private fun <T> query(sql:String, args:List<String>, map:(Cursor)->T): List<T> =
        db?.rawQuery(sql,args.toTypedArray())?.use { c -> buildList { while(c.moveToNext()) add(map(c)) } } ?: emptyList()
    private val fields="s.id,s.title,s.channel,s.duration,a.id"
    private val artists=" LEFT JOIN artists a ON a.n=s.artist "
    private fun songs(sql:String, args:List<String> = listOf()) =
        query("SELECT $fields FROM $sql",args){ Item(it.getString(0),it.getString(1),
            it.getString(2)?:"Unknown artist",it.getInt(3),it.getString(4)?:"") }
    private fun cards(sql:String,args:List<String> = listOf()) =
        query(sql,args){Item(it.getString(0),it.getString(1),cover=(it.getString(2)?:"").artwork())}
    fun home():Feed {
        val count=query("SELECT count(*) FROM songs",listOf()){it.getInt(0)}.firstOrNull()?:0
        val groups=cards("SELECT id,title,cover FROM lists ORDER BY CASE kind WHEN 'top' THEN 0 WHEN 'new' THEN 1 WHEN 'genre' THEN 2 ELSE 3 END,title COLLATE NOCASE")
        val picks=songs("entries e JOIN songs s ON e.song=s.n $artists WHERE e.list LIKE 'genre:%' AND e.position < 3 AND e.song NOT IN (SELECT song FROM entries WHERE list='top' AND position < 40) GROUP BY s.n ORDER BY min(e.position),s.n LIMIT 30")
        return Feed(collection("top",false).items.ifEmpty { songs("songs s $artists ORDER BY s.n LIMIT 40") },
            collection("new",false).items.take(30),picks,groups,count)
    }
    private fun page(start:Int,rows:List<Item>) = Page(rows.take(40),if(rows.size>40) "local:"+(start+40) else null)
    fun search(q:String,kind:Int,start:Int=0):Page {
        val range=" LIMIT 41 OFFSET "+start.coerceIn(0,10000000)
        val term=Regex("[\\p{L}\\p{N}]+").findAll(q.take(100)).take(16).joinToString(" ") { it.value+"*" }
        val results = when {
            kind==2 -> cards("SELECT id,title,cover FROM lists WHERE instr(lower(title),lower(?))>0 ORDER BY length(title),id$range",listOf(q))
            term.isBlank() -> listOf()
            kind==1 -> cards("SELECT a.id,a.name,a.cover FROM artists_fts f JOIN artists a ON a.n=f.rowid WHERE artists_fts MATCH ? ORDER BY f.rowid$range",listOf(term))
            else -> songs("songs_fts f JOIN songs s ON s.n=f.rowid $artists WHERE songs_fts MATCH ? ORDER BY f.rowid$range",listOf(term))
        }
        return page(start,results)
    }
    fun collection(id:String, artist:Boolean,start:Int=0):Page {
        val range=" LIMIT 41 OFFSET "+start.coerceIn(0,10000000)
        val rows=if(artist) songs("artists x JOIN credits c ON c.artist=x.n JOIN songs s ON s.n=c.song $artists WHERE x.id=? ORDER BY c.song$range",listOf(id))
        else songs("entries e JOIN songs s ON s.n=e.song $artists WHERE e.list=? ORDER BY e.position$range",listOf(id))
        val page=page(start,rows)
        if(artist || start!=0 || page.next==null)return page
        val total=query("SELECT count(DISTINCT song) FROM entries WHERE list=?",listOf(id)){it.getInt(0)}.firstOrNull()
        return page.copy(total=total)
    }
    fun find(ids:List<String>)=ids.distinct().chunked(100).flatMap { group ->
        songs("songs s $artists WHERE s.id IN ("+group.joinToString(","){"?"}+")",group)
    }
    fun suggestions(channels:List<String>,exclude:Set<String>):List<Item> {
        val candidates=channels.filter { it.isNotBlank() }.distinct().take(8).map { channel ->
            collection(channel,true).items.filterNot { it.id in exclude }
        }
        return (0..39).flatMap { i -> candidates.mapNotNull { it.getOrNull(i) } }.distinctBy(Item::id).take(24)
    }
}

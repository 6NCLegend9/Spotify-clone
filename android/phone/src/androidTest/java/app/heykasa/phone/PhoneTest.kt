package app.heykasa.phone

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PhoneTest {
    @get:Rule val ui=createAndroidComposeRule<MainActivity>()
    private val p get()=(ui.activity.application as Kasa).model
    private fun home() {
        ui.runOnIdle { p.panel=null; p.tab=0; p.deck.clear() }
        ui.waitUntil(20000){ui.onAllNodesWithTag("home.feature").fetchSemanticsNodes().isNotEmpty()}
    }
    private fun tap(text:String) = ui.onNodeWithText(text).performTouchInput { click() }
    private fun icon(text:String)=ui.onNodeWithContentDescription(text).performClick()
    private fun closeSheet() {
        val close=ui.onNodeWithContentDescription("Close")
        val top=ui.runOnIdle {
            ViewCompat.getRootWindowInsets(ui.activity.window.decorView)!!
                .getInsets(WindowInsetsCompat.Type.statusBars()).top
        }
        assertTrue("Close overlaps status bar",close.fetchSemanticsNode().boundsInWindow.top>=top)
        close.performTouchInput { click(center) }
        ui.runOnIdle { assertNull(p.panel) }
    }
    @Test fun accountChangeResetsFieldsAndProtectsUnconfirmedPrivacy() {
        home()
        ui.waitUntil(30000){!p.refreshing}
        val profile=json("id" to "test-listener")
        val search=ui.onNodeWithContentDescription("Songs, artists, playlists")
        val library=ui.onNodeWithContentDescription("Find in your library")
        try {
            ui.runOnIdle {
                p.switchAccount(profile)
                assertTrue(p.privacyPending && p.serverPrivate)
                val history=p.history
                p.searchTerm("private example")
                p.played(p.saved.top.first())
                assertFalse("private example" in p.searches)
                assertEquals(history,p.history)
                p.tab=1
            }
            search.performTextInput("Nirvana")
            ui.runOnIdle { p.tab=2 }
            library.performTextInput("Alice")
            ui.runOnIdle { p.switchAccount(null) }
            ui.waitForIdle()
            ui.runOnIdle { p.tab=1 }
            assertEquals("",search.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
            ui.runOnIdle { p.tab=2 }
            assertEquals("",library.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        } finally { ui.runOnIdle { p.switchAccount(null);p.tab=0 } }
    }

    @Test fun missingImportsArePrunedOnAccountLoad() {
        home()
        ui.waitUntil(30000){!p.refreshing}
        val id="file:12345678-1234-1234-1234-1234567890ab"
        val account=json("id" to "import-test")
        ui.runOnIdle {
            val song=p.saved.top.first().id
            p.switchAccount(account)
            p.likes=listOf(id,song)
            p.history=listOf(id)
            p.playlists=listOf(Playlist("device:qa","Offline",listOf(id,song,id)))
            p.save()
            p.switchAccount(null)
            p.switchAccount(account)
            assertEquals(listOf(song),p.likes)
            assertTrue(p.history.isEmpty())
            assertEquals(listOf(song),p.playlists.single().songs)
            p.switchAccount(null)
        }
    }

    @Test fun mixedLibraryPreservesOrderAndCapsAfterMerge() {
        val file="file:"+java.util.UUID.randomUUID()
        val current=listOf("B",file,"A")
        assertEquals(current,mergedIds(current,listOf("B","A")))
        val updated=mergedIds(current,listOf("C","B","B","A"))
        assertEquals(listOf("C","B",file,"A"),updated)
        assertEquals(updated,mergedIds(updated,listOf("C","B","A")))
        assertEquals(listOf("B",file,"A"),mergedIds(listOf(file,"A"),listOf("B","A")))
        val files=List(100) { "file:"+java.util.UUID.randomUUID() }
        assertEquals(listOf("B","A"),mergedIds(files,listOf("B","A")).take(100).take(2))
        assertEquals(listOf("A",file,"B"),mergedIds(current,listOf("A","B"),
            mapOf(file to 200L),mapOf("A" to 300L,"B" to 100L)))
    }

    @Test fun datedLikesSurviveSyncAndAccountReload() {
        home()
        ui.waitUntil(30000){!p.refreshing}
        val file=Item("file:"+java.util.UUID.randomUUID(),"Test import")
        val profile=json("id" to "like-order-test")
        val original=p.imports
        val added=json("old" to "2020-02-01T00:00:00.000Z","new" to "2099-01-01T00:00:00Z")
        val data=json("favourites" to org.json.JSONArray(listOf("old","new")),"favouriteAddedAt" to added)
        val dates=mapOf(file.id to System.currentTimeMillis())
        val expected=listOf("new",file.id,"old")
        assertEquals(expected,mergedLikes(listOf(file.id),data,dates))
        assertEquals(expected,mergedLikes(expected,data,dates))
        added.put("old",org.json.JSONObject.NULL)
        assertEquals(expected,mergedLikes(expected,data,dates))
        try {
            ui.runOnIdle {
                p.imports=listOf(file)
                p.switchAccount(profile)
                p.like(file)
                p.switchAccount(null)
                p.switchAccount(profile)
                assertEquals(listOf(file.id),p.likes)
                val prefs=p.app.getSharedPreferences("library",android.content.Context.MODE_PRIVATE)
                fun stored()=org.json.JSONObject(prefs.getString("account:"+p.uid,"{}")!!).getJSONObject("importLikes")
                assertTrue(stored().optLong(file.id)>0L)
                p.like(file)
                assertFalse(stored().has(file.id))
            }
        } finally { ui.runOnIdle { p.imports=original;p.switchAccount(null) } }
    }

    @Test fun removingCurrentFileKeepsSurvivorsAndPauseIntent() {
        home()
        ui.runOnIdle {
            val d=p.deck
            fun track(name:String)=Item("file:"+java.util.UUID.randomUUID(),name)
            val a=track("A")
            val b=track("B")
            val c=track("C")
            val removed=track("Remove")
            try {
                d.play(listOf(a,removed,removed,b,c),1)
                d.forget(removed.id)
                assertEquals(listOf(a,b,c),d.queue.map { it.song })
                assertEquals(b,d.current)
                assertTrue(d.engine.playWhenReady)
                d.play(listOf(removed,b,c,removed))
                d.shuffle()
                val next=d.queue.first { it.song!=removed }
                d.pause()
                d.forget(removed.id)
                assertEquals(next,d.queue[d.index])
                assertFalse(d.engine.playWhenReady)
                d.shuffle()
                assertEquals(listOf(b,c),d.queue.map { it.song })
                assertEquals(next,d.queue[d.index])
                d.play(listOf(a,removed),1)
                d.forget(removed.id)
                assertEquals(a,d.current)
                assertFalse(d.engine.playWhenReady)
                d.forget(a.id)
                assertTrue(d.queue.isEmpty())
            } finally { d.clear() }
        }
    }

    @Test fun allLibrarySearchIncludesLikesAndImportsOnce() {
        home()
        ui.waitUntil(30000){!p.refreshing}
        val liked=Item("liked000001","Library fixture","Test artist")
        val file=Item("file:"+java.util.UUID.randomUUID(),"Local fixture","Test artist")
        val originals=p.imports
        try {
            ui.runOnIdle {
                p.switchAccount(json("id" to "search-test"))
                p.imports=listOf(file)
                p.remember(listOf(liked,file))
                p.likes=listOf(liked.id,file.id)
                p.tab=2
            }
            val field=ui.onNodeWithContentDescription("Find in your library")
            field.performTextInput("Test artist")
            ui.onNodeWithText(liked.title).assertExists()
            ui.onNodeWithTag("library.list").performScrollToNode(hasText(file.title))
            ui.onAllNodesWithText(file.title).assertCountEquals(1)
            ui.onNodeWithText(file.title).assertIsDisplayed()
            field.performTextReplacement("Library fix")
            ui.onNodeWithText(liked.title).assertExists()
            ui.onNodeWithText(file.title).assertDoesNotExist()
            field.performTextReplacement("no such title")
            ui.onNodeWithText("No matches").assertExists()
        } finally {
            ui.runOnIdle { p.imports=originals;p.switchAccount(null) }
        }
    }

    @Test fun chartShortcutsPlayEveryPage() {
        home()
        ui.waitUntil(30000){!p.refreshing}
        val phone=p
        for((title,id) in listOf("Top songs" to "top","New releases" to "new")) {
            val expected=mutableListOf<String>()
            do {
                val page=phone.catalog.collection(id,false,expected.size)
                expected.addAll(page.items.map { it.id })
            } while(page.next!=null)
            assertTrue(expected.size>40)
            ui.runOnIdle { p.live=false }
            ui.onNodeWithTag("home.list").performScrollToNode(hasText(title))
            ui.onNodeWithText(title).performScrollTo().performClick()
            ui.waitUntil(10000){ui.onAllNodesWithContentDescription("Play all").fetchSemanticsNodes().isNotEmpty()}
            ui.runOnIdle { assertEquals(id,p.panel?.item?.id) }
            ui.onNodeWithText(songCount(expected.distinct().size)).assertExists()
            if(id=="top") {
                closeSheet()
                ui.onNodeWithText(title).performClick()
                ui.waitUntil(10000){ui.onAllNodesWithContentDescription("Play all").fetchSemanticsNodes().isNotEmpty()}
            }
            icon(if(id=="top")"Play all" else "Shuffle")
            ui.waitUntil(10000){phone.deck.queue.isNotEmpty()}
            ui.runOnIdle {
                val ids=p.deck.queue.map { it.song.id }
                if(id=="top")assertEquals(expected.distinct(),ids)
                else assertEquals(expected.distinct().sorted(),ids.sorted())
                p.deck.clear()
            }
        }
    }

    @Test fun explicitVideoRetryKeepsTheSelectedMode() {
        home()
        ui.runOnIdle {
            val deck=p.deck
            p.play(p.saved.top)
            deck.selectMode(true)
            deck.embedFailed()
            assertTrue(deck.failure)
            deck.toggle()
            assertTrue(deck.videoMode)
            assertNotNull(deck.embed)
            deck.pause()
            deck.leavingScreen()
            deck.screenVisible(false)
            assertFalse(deck.loading || deck.playing)
            assertTrue(deck.videoMode)
            deck.screenVisible(true)
            deck.next()
            assertFalse(deck.videoMode)
            deck.clear()
        }
    }
    @Test fun filtersAndNavigation() {
        home()
        for(y in listOf(.5f,.83f)) for(name in listOf("Music","All","Made for you","Music","Made for you","All")) {
            ui.onNodeWithText(name).performTouchInput {click(Offset(center.x,height*y))}
            ui.onNodeWithText(name).assertIsSelected()
            ui.runOnIdle { assertNull(p.deck.current) }
            if(name=="All")ui.onNodeWithTag("home.feature").assertIsDisplayed() else ui.onNodeWithTag("home.feature").assertDoesNotExist()
        }
        icon("Settings")
        ui.onNodeWithText("Private listening").assertIsDisplayed()
        closeSheet()
        tap("Search")
        ui.onNodeWithTag("search.card.0").performTouchInput {click()}
        ui.waitUntil(10000){ui.onAllNodesWithContentDescription("Play all").fetchSemanticsNodes().isNotEmpty()}
        icon("Close")
        ui.onNodeWithContentDescription("Songs, artists, playlists").performTextInput("Nirvana")
        ui.waitUntil(12000){ui.onAllNodesWithText("Nirvana",substring=true,ignoreCase=true).fetchSemanticsNodes().size>1}
        listOf("Artists","Playlists","Songs").forEach { tap(it);ui.onNodeWithText(it).assertIsSelected() }
        icon("Clear search")
        tap("Your Library")
        listOf("Playlists","Artists","On device","All").forEach {
            ui.onNodeWithText(it).performScrollTo().performTouchInput {click()}
            ui.onNodeWithText(it).assertIsSelected()
        }
        tap("Create")
        ui.onNodeWithText("New playlist").assertIsDisplayed()
        icon("Close")
        tap("Home")
        ui.onNodeWithTag("home.feature").assertIsDisplayed()
    }
    @Test fun catalogAndPlaylist() {
        home()
        val model=p
        val index=model.catalog
        assertTrue(model.saved.count>0)
        assertTrue(index.search("nirvan",0).items.isNotEmpty())
        assertTrue(index.search("Nirvana",1).items.isNotEmpty())
        assertTrue(index.search("Top",2).items.isNotEmpty())
        assertTrue(index.search("()/**",0).items.isEmpty())
        val items=index.collection("top",false).items
        assertTrue(items.size>=2)
        assertEquals(2,index.find(items.take(2).map{it.id}).size)
        val list=ui.runOnIdle {
            model.create("Test",items[0],false)
            model.playlists.first()
        }
        ui.runOnIdle {
            model.addTo(items[1],list)
            model.changeSong(model.playlists.first(),1,0)
            assertEquals(items[1].id,model.playlists.first().songs.first())
            model.edit(model.playlists.first(),"pinned",true)
            assertTrue(model.playlists.first().pinned)
            model.changeSong(model.playlists.first(),0)
            assertEquals(1,model.playlists.first().songs.size)
            model.edit(model.playlists.first(),"delete",true)
            assertFalse(model.playlists.any { it.id==list.id })
        }
    }
    @Test fun playerTransitions() {
        home()
        ui.onNodeWithTag("home.feature").performTouchInput {click()}
        ui.onNodeWithText("Song").assertIsSelected()
        ui.onNodeWithText("Video").performClick()
        ui.onNodeWithText("Video").assertIsSelected()
        ui.onNodeWithContentDescription("Music video").assertIsDisplayed()
        val id=ui.runOnIdle { p.deck.current!!.id }
        icon("Minimize")
        ui.onNodeWithTag("mini").assertIsDisplayed()
        ui.onNodeWithTag("mini").assertHeightIsEqualTo(androidx.compose.ui.unit.Dp(58f))
        ui.onNodeWithContentDescription("Mini video",useUnmergedTree=true)
            .assertWidthIsEqualTo(androidx.compose.ui.unit.Dp(68f))
            .assertHeightIsEqualTo(androidx.compose.ui.unit.Dp(40f))
        ui.runOnIdle { assertEquals(id,p.deck.current!!.id); assertFalse(p.deck.expanded) }
        ui.onNodeWithTag("mini.expand").performTouchInput {click()}
        ui.runOnIdle {assertTrue(p.deck.expanded)}
        ui.onNodeWithText("Song").performClick()
        ui.onNodeWithText("Song").assertIsSelected()
        ui.runOnIdle {assertEquals(id,p.deck.current!!.id)}
        ui.onNodeWithContentDescription("Queue").performScrollTo().performClick()
        ui.onNodeWithText("Up next").assertIsDisplayed()
        icon("Minimize")
        ui.runOnIdle {p.deck.clear()}
    }
}

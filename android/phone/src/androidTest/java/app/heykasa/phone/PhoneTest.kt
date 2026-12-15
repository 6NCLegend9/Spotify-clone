package app.heykasa.phone

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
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
        icon("Close")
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
        icon("Queue")
        ui.onNodeWithText("Up next").assertExists()
        icon("Minimize")
        ui.runOnIdle {p.deck.clear()}
    }
}

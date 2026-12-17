package app.heykasa.phone

import android.content.ComponentName
import android.os.Bundle
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionToken
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class SystemPlayerTest {
    @get:Rule val ui=createAndroidComposeRule<MainActivity>()

    // Real native playback and a controller bound through the service. No network,
    // speaker output or external music file required.
    private fun silence():ByteArray {
        val bytes=8000*2*30
        val data=ByteBuffer.allocate(44+bytes).order(ByteOrder.LITTLE_ENDIAN)
        data.put("RIFF".toByteArray()).putInt(bytes+36).put("WAVEfmt ".toByteArray())
        data.putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000)
        data.putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes)
        return data.array()
    }

    @Test fun systemControlsOperateTheSameQueue() {
        val app=ui.activity.application as Kasa
        val phone=app.model
        val deck=phone.deck
        val rows=listOf("First","Second").map { Item("file:"+UUID.randomUUID(),it,"Test",30) }
        val token=SessionToken(app,ComponentName(app,PlayerService::class.java))
        val request=ui.runOnUiThread { MediaController.Builder(app,token).buildAsync() }
        val controller=request.get(10,TimeUnit.SECONDS)
        fun waitFor(condition:()->Boolean) { ui.waitUntil(10000){ui.runOnUiThread(condition)} }
        fun action(id:String) {
            ui.runOnUiThread {
                val command=SessionCommand("app.heykasa.phone."+id,Bundle.EMPTY)
                assertTrue(controller.isSessionCommandAvailable(command))
                controller.sendCustomCommand(command,Bundle.EMPTY)
            }
        }
        try {
            rows.forEach { phone.localFile(it).writeBytes(silence()) }
            ui.runOnUiThread { deck.play(rows,open=false) }
            waitFor { controller.isPlaying && controller.mediaMetadata.title=="First" }
            ui.runOnUiThread {
                assertEquals("Test",controller.mediaMetadata.artist)
                assertNotNull(controller.mediaMetadata.artworkUri)
                assertEquals(30000L,controller.duration)
                assertTrue(controller.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT))
                controller.pause()
            }
            waitFor { !deck.playing && !controller.playWhenReady }
            ui.runOnUiThread { controller.seekTo(12000L) }
            waitFor { deck.position==12000L && controller.currentPosition==12000L }
            action("LIKE")
            waitFor { rows.first().id in phone.likes }
            action("LIKE")
            waitFor { rows.first().id !in phone.likes }
            action("SHUFFLE")
            waitFor { deck.shuffle && deck.current==rows.first() }
            ui.runOnUiThread { controller.play() }
            waitFor { deck.playing && controller.isPlaying }
            ui.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
            waitFor { !deck.visible && deck.playing && controller.currentPosition>12500L }
            ui.runOnUiThread { controller.pause() }
            waitFor { !deck.playing && !controller.playWhenReady }
            ui.runOnUiThread { controller.play() }
            waitFor { deck.playing && controller.isPlaying }
            ui.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            ui.runOnUiThread { controller.seekToNext() }
            waitFor { controller.mediaMetadata.title=="Second" && deck.current==rows.last() }
            ui.runOnUiThread {
                assertFalse(controller.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT))
                controller.seekToPrevious()
            }
            waitFor { controller.mediaMetadata.title=="First" && deck.current==rows.first() }
            ui.runOnUiThread { controller.stop() }
            waitFor { deck.current==null && controller.currentMediaItem==null }
        } finally {
            ui.runOnUiThread {
                controller.release()
                deck.clear()
                rows.forEach { phone.remove(it) }
            }
        }
    }
}

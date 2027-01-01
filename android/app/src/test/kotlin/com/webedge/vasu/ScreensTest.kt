package com.webedge.vasu

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import com.webedge.vasu.data.ActionNote
import com.webedge.vasu.data.CapabilityInfo
import com.webedge.vasu.data.Connection
import com.webedge.vasu.data.Conversation
import com.webedge.vasu.data.ConversationDetail
import com.webedge.vasu.data.DeviceConfig
import com.webedge.vasu.data.Memory
import com.webedge.vasu.data.Message
import com.webedge.vasu.data.NearbyConfig
import com.webedge.vasu.data.PairedDevice
import com.webedge.vasu.data.Persona
import com.webedge.vasu.device.accessList
import com.webedge.vasu.ui.AccessRow
import com.webedge.vasu.ui.Actions
import com.webedge.vasu.ui.HistoryList
import com.webedge.vasu.ui.NearbyScreen
import com.webedge.vasu.ui.PairScreen
import com.webedge.vasu.ui.SettingsContent
import com.webedge.vasu.ui.Shell
import com.webedge.vasu.ui.Tab
import com.webedge.vasu.ui.TalkScreen
import com.webedge.vasu.ui.TranscriptDetail
import com.webedge.vasu.ui.VasuTheme
import com.webedge.vasu.ui.VoiceSettings
import com.webedge.vasu.voice.DeviceVoice
import com.webedge.vasu.voice.Wakes
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

private const val TABLET = "w1280dp-h800dp-land-xhdpi"
private const val PHONE = "w411dp-h891dp-port-xhdpi"

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = TABLET, application = android.app.Application::class)
class ScreensTest {
    @get:Rule val compose = createComposeRule()

    @Before fun still() { compose.mainClock.autoAdvance = false }

    private val personas = listOf(
        Persona("p1", "Vasu", "Warm, witty and a little flirty", "MALE"),
        Persona("p2", "Kabir", "Relaxed, dry humour, a good listener", "MALE"),
        Persona("p3", "Focus", "Calm and brief, for getting things done"),
    )
    private val base = UiState(
        paired = true, connection = Connection.ONLINE, thisDeviceId = "d1",
        config = DeviceConfig(
            enabled = true, ready = true, ownerName = "Asha Rao", persona = personas[0], personas = personas, nearby = NearbyConfig(true, true), speechToText = "cloud",
            capabilities = listOf(CapabilityInfo("open_app", "Open apps", "Apps"), CapabilityInfo("send_message", "Send messages", "Communication", confirm = true), CapabilityInfo("read_screen", "Read the screen", "Screen", enabled = false)),
        ),
        devices = listOf(PairedDevice("d1", "Living room tablet", online = true), PairedDevice("d2", "Phone", online = true)),
    )
    private val chat = listOf(
        Message("1", role = "USER", content = "Play Arijit Singh on YouTube"),
        Message("2", role = "ASSISTANT", content = "Good taste. Tum Hi Ho is playing.", actions = listOf(ActionNote("play_media", "Play “Arijit Singh”", "done"))),
        Message("3", role = "USER", content = "Tell Ravi I'll be ten minutes late"),
    )

    private val heard = mutableListOf<String>()
    private val actions = object : Actions {
        override fun toggleVoice() { heard += "voice" }
        override fun send(text: String) { heard += "send:$text" }
        override fun interrupt() { heard += "interrupt" }
        override fun answer(callId: String, approved: Boolean) { heard += "$callId:$approved" }
        override fun newConversation() = Unit
        override fun startNearby() { heard += "nearby" }
        override fun pauseNearby(paused: Boolean) { heard += "pause:$paused" }
        override fun stopNearby() { heard += "stop" }
    }

    private fun show(name: String, state: UiState, tab: Tab, content: @Composable (Boolean) -> Unit) {
        compose.setContent { VasuTheme { Shell(state, tab, {}, content) } }
        compose.mainClock.advanceTimeBy(1_500)
        compose.onRoot().captureRoboImage("build/screens/$name.png")
    }

    private fun talk(name: String, state: UiState, level: Float = 0f) = show(name, state, Tab.TALK) { TalkScreen(state, { level }, actions, it) }

    @Test fun talkIdle() {
        talk("talk-idle", base)
        compose.onNodeWithText("connected", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Vasu").assertDoesNotExist()
    }
    @Test fun talkWaiting() {
        talk("talk-waiting", base.copy(waiting = true))
        compose.onNodeWithText("Say “Vasu suno” or “Hey Vasu”", substring = true).assertExists()
    }
    @Test fun talkOffline() {
        talk("talk-offline", base.copy(connection = Connection.OFFLINE))
        compose.onNodeWithText("WebEdge not connected").assertExists()
    }
    @Test fun talkListening() = talk("talk-listening", base.copy(voiceOn = true, phase = Phase.LISTENING, hearing = "and after that open the camera", messages = chat.take(2)), 0.7f)

    @Test fun talkConfirm() {
        talk("talk-confirm", base.copy(voiceOn = true, phase = Phase.LISTENING, messages = chat, confirm = Confirm("k1", "send_message", "Send Ravi on WhatsApp: “I'll be ten minutes late”")))
        compose.onNodeWithText("Approve").performClick()
        compose.onNodeWithText("Don't").performClick()
        assertEquals(listOf("k1:true", "k1:false"), heard)
    }

    @Test @Config(qualifiers = PHONE) fun phoneTalk() = talk("phone-talk", base)
    @Test @Config(qualifiers = PHONE) fun phoneSpeaking() = talk("phone-speaking", base.copy(voiceOn = true, phase = Phase.SPEAKING, messages = chat), 0.6f)
    @Test @Config(qualifiers = PHONE) fun phoneConfirm() = talk("phone-confirm", base.copy(voiceOn = true, phase = Phase.LISTENING, messages = chat, confirm = Confirm("k1", "send_message", "Send Ravi on WhatsApp: “I'll be ten minutes late, please start the meeting without me and I will join from the car”")))

    @Test fun nearbyNeedsConsent() {
        show("nearby-before", base, Tab.NEARBY) { NearbyScreen(base, { 0f }, actions, it) }
        compose.onNodeWithText("Start listening").assertIsNotEnabled()
        compose.onNodeWithText("Everyone here knows about this and has agreed").performClick()
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        compose.onNodeWithText("Start listening").assertIsEnabled().performClick()
        assertEquals(listOf("nearby"), heard)
    }

    @Test fun nearbyDuring() {
        val lines = listOf(
            NearbyLine("1", "speaker_0", "Shall we leave for Lonavala on Friday or Saturday?"),
            NearbyLine("2", "speaker_1", "Saturday. Vasu, what is the traffic like in the morning?"),
            NearbyLine("3", null, "Leave before seven and you'll miss most of it.", fromAssistant = true),
        )
        val state = base.copy(phase = Phase.LISTENING, nearby = NearbyState("n1", cloud = true, lines = lines), hearing = "then let's meet at")
        show("nearby-during", state, Tab.NEARBY) { NearbyScreen(state, { 0.5f }, actions, it) }
        compose.onNodeWithText("Pause").performClick()
        compose.onNodeWithText("Stop").performClick()
        assertEquals(listOf("pause:true", "stop"), heard)
    }

    @Test fun history() = show("history", base, Tab.HISTORY) {
        HistoryList(
            listOf(
                Conversation("1", "NEARBY", "Nearby, 31 Dec, 6:10 pm", "The group chose Saturday for the Lonavala trip.", deviceName = "Living room tablet", lastMessageAt = "2026-12-31T12:40:00Z"),
                Conversation("2", "CHAT", "Play Arijit Singh on YouTube", deviceName = "Phone", lastMessageAt = "2026-12-30T12:40:00Z"),
            ),
            2, "", null, "Vasu", {}, {}, {}, {}, {}, {},
        )
    }

    @Test fun transcript() = show("transcript", base, Tab.HISTORY) {
        TranscriptDetail(
            ConversationDetail(
                Conversation("1", "NEARBY", "Nearby, 31 Dec, 6:10 pm", "The group chose Saturday for the Lonavala trip.", listOf("Leave before 7 am", "Ravi books the car"), consentAt = "2026-12-31T12:40:00Z"),
                messages = listOf(Message("1", content = "Saturday then.", speaker = "speaker_1"), Message("2", role = "ASSISTANT", content = "Noted.")),
            ),
            false, "Vasu", {}, {}, {}, {},
        )
    }

    @Test @Config(qualifiers = "w800dp-h3600dp-port-mdpi") fun settings() {
        val context = RuntimeEnvironment.getApplication()
        show("settings", base, Tab.SETTINGS) {
            SettingsContent(
                base, accessList(context).mapIndexed { i, a -> AccessRow(a, i < 2) }, listOf(Memory("m", "Prefers tea to coffee.")), true, "https://panel.example.com",
                VoiceSettings(true, Wakes.NORMALLY, true, true, listOf(DeviceVoice("hid", true, "Male 1", true), DeviceVoice("hia", true, "Female 1", false), DeviceVoice("end", false, "Male 1, needs internet", true)), setOf("hid")),
                {}, {}, {}, {}, { _, v -> heard += "voice:${v?.name}" }, { heard += "sample:${it.name}" }, {},
                {}, {}, {}, {}, {}, {}, {},
            )
        }
    }

    @Test fun teachVoice() {
        compose.setContent { VasuTheme { com.webedge.vasu.ui.LessonDialog(com.webedge.vasu.voice.Lesson(4, com.webedge.vasu.voice.Lesson.Problem.NOTHING_HEARD), false) {} } }
        compose.onNodeWithText("Say “Hey Vasu”").assertExists()
        compose.onNodeWithText("4 of 6 heard").assertExists()
        compose.onNodeWithText("Say “Hey Vasu”").captureRoboImage("build/screens/teach.png")
    }

    @Test @Config(qualifiers = PHONE) fun pair() {
        val asked = mutableListOf<String>()
        compose.setContent { VasuTheme { androidx.compose.material3.Surface { PairScreen(com.webedge.vasu.data.PairingLink("https://panel.example.com", "RAB4-MXWA"), null) { s, c, _ -> asked += "$s $c" } } } }
        compose.mainClock.advanceTimeBy(500)
        compose.onRoot().captureRoboImage("build/screens/pair.png")
        assertEquals("a link only fills in the form", emptyList<String>(), asked)
        compose.onNodeWithText("Connect").performClick()
        compose.mainClock.advanceTimeBy(500)
        assertEquals(listOf("https://panel.example.com RAB4-MXWA"), asked)
    }
}

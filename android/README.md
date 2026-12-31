# Vasu for Android

Kotlin and Jetpack Compose. Android 8 (API 26) and later, tablet first, phone too.
See `../docs/assistant.md` for how it fits with the panel.

```bash
echo "sdk.dir=/path/to/android-sdk" > local.properties
./gradlew :app:assembleDebug            # an APK for development
./gradlew :app:testDebugUnitTest        # logic and screens, no device needed
./gradlew :app:testDebugUnitTest -Proborazzi.test.record=true   # pictures in app/build/screens
```

A release needs `keystore.properties` next to this file (never committed):

```
storeFile=/path/to/vasu-release.jks
storePassword=…
keyAlias=vasu
keyPassword=…
```

Keep that key. Android installs an update only if it is signed with the same one.

| Where | What |
|---|---|
| `Session.kt` | The conversation: whose turn it is, interruption, approval, nearby mode |
| `data/` | The panel's protocol, the live connection (`LiveHttp.kt`), cloud listening (`Ear.kt`), the encrypted token |
| `voice/` | Microphone, the wake word, recognizer, playback, and the rules for "was that meant for me" |
| `wake/` | How the wake word's model was trained, and how well it does |
| `device/` | Everything it does on the device. `Matching.kt` holds the decisions, without Android |
| `ui/` | Screens |
| `ListeningService.kt` | Keeps the microphone working behind other apps, and says so |

No key or password is in the app. It accepts only an https panel.

# The AI assistant

A personal voice assistant: an Android app here in `android/`, and the panel it
runs on. The panel is the PHP one, in the `WebEdgeHostingPHP` repository, not the
backend in this repository: it is what the owner's shared hosting can run. It
holds everything that matters (accounts, keys, personalities, history, rules);
the app is ears, a voice, hands and a screen.

```
Android app ──https──► PHP panel /api/assistant ──► AI provider
 microphone              pairing, turns, tools,      speech provider (optional)
 speaker                 history, admin section
 device control ───────► speech provider: microphone audio, with a one-time token
```

## The live connection

Shared hosting accepts no WebSocket and has few processes, so `data/LiveHttp.kt`
does it with plain requests:

- `POST /live` sends one message, and the answer is read line by line as it is
  written. It ends when the assistant needs the device or a yes from the person;
  `tool.result` or `confirm.result` is the next request and carries the reply on.
- `GET /poll`, every six seconds while the app is in use, brings what changed
  elsewhere: settings, other devices, a request to act.
- `POST /speech` turns one sentence into sound. Sentences are fetched in order and
  only a few seconds ahead, because sound is paid for.
- `POST /listen` gives a one-time address, and `data/Ear.kt` streams the microphone
  there. Without a speech key the device's own recognizer is used.

What a device may send is in the panel's `AssistantApiController::live()`, and
what the app understands is `ServerEvent` in `data/Protocol.kt`.

## Approval

Calls, messages and pressing things in other apps **always** ask, and no setting
changes that: they reach another person or cannot be undone, and the request may
have begun as text the assistant merely read. A question left open is answered
"no" when its time runs out.

The app checks again on its own. It refuses those three without approval, refuses
to press anything that pays, hides one-time codes, never fills in a password, and
does nothing personal on a locked device.

## Nearby conversations

Off until someone starts it, each time, by confirming that everyone present has
agreed; the moment is stored with the transcript. It says aloud that it is
listening, shows it on screen and in a notification, and stops when the
connection drops. It cannot use any tool. Audio is never stored; text is, until
it is deleted. A pause closes the line to the speech service.

## What Android does not allow

| Asked for | What happens |
|---|---|
| Bluetooth on | Android asks the person to allow it (Android 13 and later) |
| Bluetooth off, Wi-Fi, mobile data, hotspot, location, flight mode | The right switch is opened; the person presses it |
| Open an app while another is on screen | Needs “Display over other apps” or Accessibility |
| Press Send in WhatsApp, start a YouTube result | Needs Accessibility, and depends on how those apps lay out their screens |
| Calls and SMS | Need a device with a phone connection; most tablets have none |

The assistant is told the real outcome each time and repeats it.

## Setting it up

1. Update the PHP panel; its migration adds the tables and three personalities.
2. In the panel, open **AI assistant → Model & keys**, add an AI key and press
   *Test the AI key*. An ElevenLabs key is optional.
3. Install the app, create a pairing code under **Devices**, and type it in, or
   open the panel on the device itself and use its button.
4. In the app, open **Settings → Access** and allow what you want it to do.

The default model, Claude Opus 5.6, needs an Anthropic account with 30-day data
retention; with zero retention choose `claude-opus-5-5`.

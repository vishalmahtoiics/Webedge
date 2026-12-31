# The Vasu website

`/vasu` is a public page about the assistant. `/vasu/talk` is where its owner talks to it, by voice or text.
Both are part of the portal, so they deploy with it and need no settings of their own.

## How a browser signs in

A browser is a paired device, exactly like the tablet. Signing in at `/vasu/talk` checks the panel password,
creates a pairing code, redeems it, and ends the staff session it used. The browser keeps only a device token,
in an httpOnly cookie. That token opens the assistant and nothing else in the panel, and removing the browser
under **AI Assistant → Devices** disconnects it at once.

A browser cannot put an `Authorization` header on a WebSocket, so the live connection also accepts the cookie,
and only when the page that opened it is on the same host (`backend/src/assistant/live/browser-credential.ts`).
Without that check any website could open the socket as whoever is visiting it.

## What it needs

- **HTTPS.** Browsers do not give a page the microphone over plain HTTP. Text works either way.
- **A proxy that passes WebSocket upgrades** and the original `Host`, which Traefik does by default.
- **Voice settings in the panel.** With cloud listening and a voice key it works in every current browser. Without,
  it uses the browser's own speech recognition, which Chrome, Edge and Safari have and Firefox does not.

## What it cannot do

A web page cannot send messages, call, or open apps. It can open searches, YouTube, Spotify and directions in a
new tab, and it can ask a connected tablet or phone to do the rest. Nearby mode is only in the Android app.

## Publishing the Android app

Put the file at `frontend/public/vasu/download/vasu.apk`, with a `release.json` beside it:

```json
{ "version": "1.0", "android": "8" }
```

Then rebuild. Until both are there, the page says that the app is not ready.

# vasu.vishalmahto.com

The Vasu site, for shared PHP hosting: a page about the assistant, and
`/talk/`, where a browser talks to it.

- `public/` is the subdomain's folder. `npm ci && npm run build` makes
  `public/talk/app.js` from `src/`; the rest is served as it is.
- `public/api.php` passes calls to the WebEdge panel's `/api/assistant` and
  keeps this browser's device token in an httpOnly cookie. It stores nothing.
- `public/download/vasu-<version>.apk` is uploaded beside the rest and is not in git.
  A new version means changing its name, size and version in `index.html`.
- `test/run.sh` drives the built site in a browser against a fake panel.

The host accepts no incoming WebSockets, so a message is a request whose answer
streams back one JSON line at a time, and other devices' changes are polled for.
The browser does the listening; Firefox has no speech recognition.

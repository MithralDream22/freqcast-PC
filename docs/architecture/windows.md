# Windows program

`windows/` is a standalone Electron app (ADR-0081). Commands, run in that folder: `npm install`, `npm start`, `npm test` (units), `npm run e2e` (drives the real app against local stations, needs ffmpeg; under Linux `xvfb-run -a npm run e2e`; `-- alarm` / `-- -alarm` split the run), `npm run dist` (installer and portable `.exe`, needs Windows). `.github/workflows/windows.yml` does all of it and attaches the `.exe` files.

## Main process (`src/main.js`, `src/lib/`)
- `recorder.js` opens the stream, strips ICY titles, cuts MP3/ADTS into frames (`frames.js`) and keeps the last `bufferMb` in memory. Rewind and clips read from it; positions are exact because every frame has a known length. Input is sliced to 2 KB first, or a network burst would become one unseekable piece.
- `server.js` serves that buffer to `<audio>` on 127.0.0.1 under a random token path.
- `resolver.js` follows the Android order: check, directory, page scan, then a hidden browser window (`sniffer.js`). It prefers asking (`ambiguous`) over guessing.
- `library.js` is the only code that touches `freqcast.json`. New stations without a form go through `insertIfAbsent` (ADR-0003). Curated stations are read-only (ADR-0054).
- `alarms.js`: one task per enabled alarm in the Task Scheduler folder `Freqcast`, rebuilt on every change; it starts the program with `--alarm=<id>`. The in-app clock usually rings first; `fire()` ignores the second report.

## Window (`src/ui/`)
- `player.js` owns playback state; `app.js` menus, dialogs, transport, sleep and alarm; `screens.js` the six tabs. Everything reaches the main process through `host.call(name, ...)`, listed in `api` in `main.js`.
- HLS is played by `hls.js` in the page. It can rewind as far as the playlist allows but cannot save clips.
- Skins are CSS variables at the top of `style.css`; the frame is drawn by `drawFrame()` for the current size.
- Texts: `i18n.js`, one row per key in the order en, ru, es, zh. A unit test fails on missing keys or placeholders.

Environment variables for tests: `FREQCAST_DATA` (data folder), `FREQCAST_DIRECTORY_URL`, `FREQCAST_LOCATION`.

# Radio XP, the desktop program (Windows and Linux)

The program is called Radio XP; the data folder, `freqcast.json`, task and timer names keep the old name so that updates find them (ADR-0083).

`windows/` is a standalone Electron app (ADR-0081). Commands, run in that folder: `npm install`, `npm start`, `npm test` (units), `npm run e2e` (drives the real app against local stations, needs ffmpeg; under Linux `xvfb-run -a npm run e2e`; `-- alarm` / `-- -alarm` split the run), `npm run dist` (installer and portable `.exe`, needs Windows), `npm run dist:linux` (AppImage). `.github/workflows/windows.yml` does all of it and attaches the `.exe` files and the AppImage.

## Main process (`src/main.js`, `src/lib/`)
- `recorder.js` opens the stream, strips ICY titles, cuts MP3/ADTS into frames (`frames.js`) and keeps the last `bufferMb` in memory. Rewind and clips read from it; positions are exact because every frame has a known length. Input is sliced to 2 KB first, or a network burst would become one unseekable piece.
- `server.js` serves that buffer to `<audio>` on 127.0.0.1 under a random token path.
- `resolver.js` follows the Android order: check, directory, page scan, then a hidden browser window (`sniffer.js`). It prefers asking (`ambiguous`) over guessing.
- `library.js` is the only code that touches `freqcast.json`. New stations without a form go through `insertIfAbsent` (ADR-0003). Curated stations are read-only (ADR-0054).
- `alarms.js`: one task per enabled alarm in the Task Scheduler folder `Freqcast`, rebuilt on every change; it starts the program with `--alarm=<id>`. The in-app clock usually rings first; `fire()` ignores the second report.
- `linux.js`: the same for Linux, with systemd user timers (`freqcast-alarm-*`) and `~/.config/autostart/freqcast.desktop`. Only timers are stopped on a rebuild, because the running program may itself be one of the services. Without permission to wake the computer the timer is written again without `WakeSystem`.
- Missing on Linux: "Near me" (no dependable location service) and, on Wayland, "Always on top".

## Window (`src/ui/`)
- `player.js` owns playback state; `app.js` menus, dialogs, transport, sleep and alarm; `screens.js` the six tabs. Everything reaches the main process through `host.call(name, ...)`, listed in `api` in `main.js`.
- HLS is played by `hls.js` in the page. It can rewind as far as the playlist allows but cannot save clips.
- Skins are CSS variables at the top of `style.css`; the frame is drawn by `drawFrame()` for the current size.
- Text size: `settings.textSize` sets the zoom factor in `main.js`, limited so that the smallest window still fits the screen. Page sizes in CSS pixels do not change with it.
- Texts: `i18n.js`, one row per key in the order en, ru, es, zh, de. German is written for an older reader: plain words, "Sie", no English computer terms (Sender, Aufnahme, Ausschaltzeit). Keep it that way. `<key>_linux` replaces a text on Linux. A unit test fails on missing keys or placeholders.

Environment variables for tests: `FREQCAST_DATA` (data folder), `FREQCAST_DIRECTORY_URL`, `FREQCAST_LOCATION`.

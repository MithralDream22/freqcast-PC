# ADR-0081: The Windows program is a separate Electron app

Status: Accepted · Area: windows

**Decision.**
- `windows/` holds a Windows program written in plain JavaScript on Electron. It shares no code with `app/`; behaviour (backoff, resolver order, backup format, curated pack) is copied on purpose, and backup files work in both.
- The window looks like the Windows XP media player: "Classic Blue" by default, with the Android accents as further skins.
- The only runtime dependency is `hls.js`. Settings and stations are one JSON file.
- Alarms ring from the running app and from Windows Task Scheduler tasks with `WakeToRun`.

**Because.**
- Finding a stream behind a script-made website needs a real browser engine (`WebViewStreamSniffer` on Android), and MP3, AAC, Ogg and HLS must play without installing codecs. Electron brings both.
- The curved, skinnable frame is a page with SVG and CSS variables, so a skin is a list of colours.
- Without a scheduled task an alarm could not wake a sleeping PC.

**Accepting.** A download of over 100 MB, and changes to station finding have to be made in both apps.

**Rejected.**
- Compose Multiplatform for Desktop — the UI would be new anyway, and ExoPlayer, WebView, Room setup and the alarm code are Android-only.
- WebView2 with a native host — small, but depends on what is installed and needs a second toolchain.
- Playing the stream address straight in `<audio>` — no song titles, no rewinding, no clips, and old `ICY 200 OK` servers fail.

**Revisit** if the Android app gets a shared non-Android module.

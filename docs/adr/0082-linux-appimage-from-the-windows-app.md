# ADR-0082: The Linux AppImage is the Windows program with small platform branches

Status: Accepted · Area: windows

**Decision.** `windows/` also builds an x86_64 AppImage. Everything platform-specific sits in `src/lib/linux.js`, a few `process.platform` checks in `main.js`, and `_linux` texts. Alarms use systemd user timers. "Near me" is hidden on Linux.

**Because.** Electron already runs the rest unchanged. systemd is what can start a program, or wake the computer, while Freqcast is closed.

**Accepting.** Without systemd an alarm rings only while Freqcast is open, and the program says so. The folder keeps its name.

**Rejected.**
- `cron` or `at` — cannot wake the computer and are often not installed.
- GeoClue for "Near me" — it rarely has a location source on desktops; a guess from the time zone would show a wrong town.
- Electron's `Notification` for the tray hint — it froze the program on a desktop without a notification service, so `notify-send` is used.

**Revisit** if the folder gets a third platform.

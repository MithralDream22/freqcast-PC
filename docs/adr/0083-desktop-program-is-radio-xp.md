# ADR-0083: The desktop program is called Radio XP and starts with large text

Status: Accepted · Area: windows

**Decision.**
- The program in `windows/` is named Radio XP everywhere a user sees it. The Android app stays Freqcast.
- Internal names stay: app id `com.freqcast.windows`, data folder `Freqcast`, `freqcast.json`, `freqcast-alarm-*`, `freqcast.desktop` in autostart, `FREQCAST_*`.
- German is a full language, written for an older reader. Text size is a setting and starts at "Large".
- An alarm's time is chosen from two lists.

**Because.** An elderly German speaker uses it, so clear words and readable text matter most. Kept internal names mean that stations, alarms and an installed copy survive the update without migration code.

**Accepting.** The data folder's name does not match the program.

**Rejected.** `<input type="time">` — it follows the computer's language, not the chosen one, and showed AM/PM in German.

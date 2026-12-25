'use strict';
// Alarms and starting at login on Linux: systemd user timers and an autostart entry.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const configHome = () => process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');

/** When the timer fires, in systemd's own notation. */
function calendar(alarm, at) {
  const day = alarm.days.length ? `${alarm.days.map((d) => DAYS[d]).join(',')} *-*-*` : `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${day} ${alarm.time}:00`;
}

const unitText = (s) => s.replace(/%/g, '%%').replace(/\$/g, '$$$$');
const unitPath = (s) => `"${unitText(s).replace(/[\\"]/g, '\\$&')}"`;

function timerUnit(alarm, at, wake) {
  return `[Unit]
Description=Radio XP alarm ${alarm.time}

[Timer]
OnCalendar=${calendar(alarm, at)}
AccuracySec=1s
${wake ? 'WakeSystem=true\n' : ''}
[Install]
WantedBy=timers.target
`;
}

function serviceUnit(alarm, program, prefixArgs) {
  return `[Unit]
Description=Radio XP alarm ${alarm.time}

[Service]
Type=exec
ExecStart=${unitPath(program)} ${unitText(prefixArgs)}--alarm=${alarm.id}
`;
}

/** One timer per enabled alarm. All of this installation's timers are rebuilt each time. */
async function syncTimers({ alarms, program, prefixArgs, folder, nextRing, run }) {
  const units = path.join(configHome(), 'systemd', 'user');
  const prefix = `freqcast-alarm-${crypto.createHash('sha256').update(folder).digest('hex').slice(0, 8)}-`;
  const systemctl = (...args) => run('systemctl', ['--user', ...args]);
  const old = await fs.promises.readdir(units).then((all) => all.filter((f) => f.startsWith(prefix)), () => []);
  const enabled = alarms.filter((a) => a.enabled);
  if (!old.length && !enabled.length) return;
  // Only the timers are stopped: a service may be the very program that is running this.
  const timers = old.filter((f) => f.endsWith('.timer'));
  if (timers.length) await systemctl('disable', '--now', ...timers).catch(() => {});
  for (const file of old) await fs.promises.rm(path.join(units, file), { force: true });
  await fs.promises.mkdir(units, { recursive: true });
  const write = (alarm, wake) => fs.promises.writeFile(path.join(units, `${prefix}${alarm.id}.timer`), timerUnit(alarm, nextRing(alarm), wake));
  for (const alarm of enabled) {
    await fs.promises.writeFile(path.join(units, `${prefix}${alarm.id}.service`), serviceUnit(alarm, program, prefixArgs));
    await write(alarm, true);
  }
  await systemctl('daemon-reload');
  for (const alarm of enabled) {
    const timer = `${prefix}${alarm.id}.timer`;
    const start = async () => { await systemctl('enable', '--now', timer); await systemctl('is-active', timer); };
    try {
      await start();
    } catch {
      // Older systems do not let a user's timer wake the computer. It can still ring while it is on.
      await write(alarm, false);
      await systemctl('daemon-reload');
      await systemctl('reset-failed', timer).catch(() => {});
      await start();
    }
  }
}

/** Reads (without `enabled`) or changes whether Radio XP starts at login. */
function autostart({ program, prefixArgs, enabled }) {
  const file = path.join(configHome(), 'autostart', 'freqcast.desktop');
  if (enabled) {
    // The desktop entry format unescapes twice: once as a string, once as a quoted argument.
    const quoted = program.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Radio XP\nExec="${quoted}" ${prefixArgs}--hidden\nTerminal=false\n`);
  } else if (enabled === false) {
    fs.rmSync(file, { force: true });
  }
  return fs.existsSync(file);
}

module.exports = { calendar, timerUnit, serviceUnit, syncTimers, autostart };

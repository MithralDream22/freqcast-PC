'use strict';
// When alarms ring, and the scheduled tasks that wake a sleeping PC for them.
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');

/** The next time an alarm rings after `from`, in local time. No days means once. */
function nextRing(alarm, from = new Date()) {
  const [hour, minute] = alarm.time.split(':').map(Number);
  for (let offset = 0; offset <= 7; offset++) {
    const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, hour, minute);
    if (at > from && (!alarm.days.length || alarm.days.includes(at.getDay()))) return at;
  }
  return null;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const xml = (s) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');

/** Task Scheduler's own format. WakeToRun is what brings the PC out of sleep. */
function taskXml(alarm, program, args, now = new Date()) {
  const at = nextRing(alarm, now);
  const start = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${alarm.time}:00`;
  const end = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T23:59:59`;
  const trigger = alarm.days.length
    ? `<CalendarTrigger><StartBoundary>${start}</StartBoundary><Enabled>true</Enabled><ScheduleByWeek><DaysOfWeek>${alarm.days.map((d) => `<${DAY_NAMES[d]} />`).join('')}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek></CalendarTrigger>`
    : `<TimeTrigger><StartBoundary>${start}</StartBoundary><EndBoundary>${end}</EndBoundary><Enabled>true</Enabled></TimeTrigger>`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Freqcast alarm ${alarm.time}</Description></RegistrationInfo>
  <Triggers>${trigger}</Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>false</StartWhenAvailable><WakeToRun>true</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Enabled>true</Enabled></Settings>
  <Actions Context="Author"><Exec><Command>${xml(program)}</Command><Arguments>${xml(args)}</Arguments></Exec></Actions>
</Task>`;
}

const run = (file, args, input) => new Promise((resolve, reject) => {
  const child = execFile(file, args, { windowsHide: true, timeout: 20_000 }, (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout)));
  if (input !== undefined) child.stdin.end(input);
});

/** One task per enabled alarm, in a `Freqcast` folder that is rebuilt each time. */
async function syncTasks({ alarms, program, prefixArgs = '', folder }) {
  if (process.platform === 'linux') { await require('./linux').syncTimers({ alarms, program, prefixArgs, folder, nextRing, run }); return; }
  if (process.platform !== 'win32') return;
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const user = crypto.createHash('sha256').update(folder ?? os.userInfo().username).digest('hex').slice(0, 8);
  const listing = await run('schtasks', ['/Query', '/FO', 'CSV', '/NH']).catch(() => '');
  for (const name of new Set(listing.match(/\\Freqcast\\[0-9a-f]{8}-\d+/g) ?? [])) {
    if (name.startsWith(`\\Freqcast\\${user}-`)) await run('schtasks', ['/Delete', '/TN', name, '/F']).catch(() => {});
  }
  for (const alarm of alarms.filter((a) => a.enabled)) {
    const file = path.join(os.tmpdir(), `freqcast-alarm-${user}-${alarm.id}.xml`);
    await fs.writeFile(file, `\uFEFF${taskXml(alarm, program, `${prefixArgs}--alarm=${alarm.id}`)}`, 'utf16le');
    try {
      await run('schtasks', ['/Create', '/TN', `\\Freqcast\\${user}-${alarm.id}`, '/XML', file, '/F']);
    } finally {
      await fs.rm(file, { force: true });
    }
  }
}

/** Rings alarms while the app is open. `ring(alarm)` is called once per alarm and minute. */
class AlarmClock {
  constructor(list, ring) {
    this.list = list;
    this.ring = ring;
    this.lastRung = new Map();
    this.lastCheck = new Date();
  }

  start() { this.timer = setInterval(() => this.check(), 1000); }
  stop() { clearInterval(this.timer); }

  /** Also covers a clock that jumped a little, but not an alarm slept through for more than five minutes. */
  check(now = new Date()) {
    const from = new Date(Math.max(this.lastCheck.getTime(), now.getTime() - 5 * 60_000));
    for (const alarm of this.list().filter((a) => a.enabled)) {
      const at = nextRing(alarm, from);
      if (at && at <= now) this.fire(alarm, now);
    }
    this.lastCheck = now;
  }

  /** The scheduled task and this clock both report the same alarm; the second is ignored. */
  fire(alarm, now = new Date()) {
    if (now - (this.lastRung.get(alarm.id) ?? 0) < 6 * 60_000) return;
    this.lastRung.set(alarm.id, now);
    this.ring(alarm);
  }
}

module.exports = { nextRing, taskXml, syncTasks, AlarmClock, run };

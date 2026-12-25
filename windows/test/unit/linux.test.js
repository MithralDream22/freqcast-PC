'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { calendar, timerUnit, serviceUnit, syncTimers, autostart } = require('../../src/lib/linux');
const { nextRing } = require('../../src/lib/alarms');

const daily = { id: 4, enabled: true, time: '07:00', days: [1, 5] };
const once = { id: 5, enabled: true, time: '23:30', days: [] };

function withConfig(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'freqcast-config-'));
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  return Promise.resolve(run(home)).finally(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before;
    fs.rmSync(home, { recursive: true });
  });
}

test('timer and service texts', () => {
  assert.equal(calendar(daily, new Date()), 'Mon,Fri *-*-* 07:00:00');
  assert.equal(calendar(once, new Date(2026, 11, 5)), '2026-12-05 23:30:00');
  assert.match(timerUnit(daily, new Date(), true), /WakeSystem=true/);
  assert.match(serviceUnit(daily, '/home/a b/50% $x.AppImage', ''), /ExecStart="\/home\/a b\/50%% \$\$x\.AppImage" --alarm=4\n/);
});

test('timers are rebuilt, and work without wake-up where that is refused', () => withConfig(async (home) => {
  const calls = [];
  const units = path.join(home, 'systemd', 'user');
  const run = async (_file, args) => {
    calls.push(args.slice(1).join(' '));
    if (args[1] === 'is-active' && /WakeSystem/.test(fs.readFileSync(path.join(units, args[2]), 'utf8'))) throw new Error('failed');
  };
  const sync = (alarms) => syncTimers({ alarms, program: '/x', prefixArgs: '', folder: '/data', nextRing, run });
  await sync([]);
  assert.deepEqual(calls, []);
  await sync([daily, { ...once, enabled: false }]);
  const files = fs.readdirSync(units);
  assert.equal(files.length, 2);
  assert.doesNotMatch(fs.readFileSync(path.join(units, files.find((f) => f.endsWith('.timer'))), 'utf8'), /WakeSystem/);
  fs.writeFileSync(path.join(units, 'other.timer'), '');
  await sync([]);
  assert.deepEqual(fs.readdirSync(units), ['other.timer']);
  assert.ok(calls.some((c) => c.startsWith('disable --now freqcast-alarm-')));
}));

test('start at login', () => withConfig((home) => {
  const entry = { program: '/home/a b/Freqcast.AppImage', prefixArgs: '' };
  assert.equal(autostart(entry), false);
  assert.equal(autostart({ ...entry, enabled: true }), true);
  assert.match(fs.readFileSync(path.join(home, 'autostart', 'freqcast.desktop'), 'utf8'), /^Exec="\/home\/a b\/Freqcast\.AppImage" --hidden$/m);
  assert.equal(autostart({ ...entry, enabled: false }), false);
}));

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../../src/lib/library');
const { parse } = require('../../src/lib/playlists');
const { nextRing, taskXml, AlarmClock } = require('../../src/lib/alarms');

const CURATED = path.join(__dirname, '../../assets/stations');
const folder = (t) => { const f = fs.mkdtempSync(path.join(os.tmpdir(), 'freqcast-')); t.after(() => fs.rmSync(f, { recursive: true })); return f; };

test('curated stations come once and can be brought back', (t) => {
  const dir = folder(t);
  const lib = new Library(dir, CURATED);
  assert.equal(lib.stations.length, 6);
  for (const s of lib.stations) assert.ok(fs.existsSync(lib.iconPath(s.icon)), s.icon);
  lib.remove(lib.stations[0].id);
  assert.equal(new Library(dir, CURATED).stations.length, 5);
  assert.equal(lib.restoreCurated(), 1);
});

test('delete, undo and order', (t) => {
  const lib = new Library(folder(t), CURATED);
  const before = lib.stations.map((s) => s.id);
  lib.restore(lib.remove(before[2]));
  assert.deepEqual(lib.stations.map((s) => s.id), before);
  lib.reorder([...before].reverse());
  assert.deepEqual(lib.stations.map((s) => s.id), [...before].reverse());
});

test('the form checks names and addresses and keeps other fields', (t) => {
  const lib = new Library(folder(t), CURATED);
  assert.equal(lib.saveForm({ name: 'X', streamUrl: 'file:///c' }).error, 'invalidUrl');
  assert.equal(lib.saveForm({ name: 'HKCR', streamUrl: 'http://a/1' }).error, 'nameTaken');
  assert.equal(lib.saveForm({ name: 'X', streamUrl: lib.stations[0].streamUrl }).error, 'urlTaken');
  const { station } = lib.saveForm({ name: '', streamUrl: 'http://www.a.fm/1', uuid: 'u', isHls: true });
  assert.equal(station.name, 'a.fm');
  lib.saveForm({ id: station.id, name: 'New', streamUrl: 'http://www.a.fm/1' });
  assert.equal(station.uuid, 'u');
  assert.equal(station.isHls, true);
  assert.equal(lib.saveForm({ id: lib.stations[0].id, name: 'Q', streamUrl: 'http://q' }).error, 'gone');
});

test('a backup survives the trip, with icons', (t) => {
  const a = new Library(folder(t), CURATED);
  a.insertIfAbsent({ name: 'Emoji', streamUrl: 'http://e/1', icon: '🎷', uuid: 'id' });
  const b = new Library(folder(t), CURATED);
  for (const s of [...b.stations]) b.remove(s.id);
  assert.deepEqual(b.importRows(parse(a.exportJson())), { imported: 7, skipped: 0, failed: 0 });
  assert.ok(fs.existsSync(b.iconPath(b.stations[0].icon)));
  assert.equal(b.stations[6].icon, '🎷');
  assert.equal(b.stations[6].uuid, 'id');
  assert.deepEqual(b.importRows(parse(a.exportJson())), { imported: 0, skipped: 7, failed: 0 });
});

test('a damaged file falls back to the copy and is kept', (t) => {
  const dir = folder(t);
  const lib = new Library(dir, CURATED);
  lib.saveForm({ name: 'Mine', streamUrl: 'http://m/1' });
  lib.save();
  fs.writeFileSync(path.join(dir, 'freqcast.json'), '{"stations": [');
  assert.ok(new Library(dir, CURATED).nameTaken('Mine'));
  assert.ok(fs.existsSync(path.join(dir, 'freqcast.json.damaged')));
});

test('icons with a false name or outside path are refused', (t) => {
  const lib = new Library(folder(t), CURATED);
  assert.equal(lib.saveIcon(Buffer.from('<html>not an image</html>')), null);
  assert.equal(lib.iconPath('file:../../secret.png'), null);
  assert.equal(lib.setSettings({ skin: 'nope', volume: 3, unknown: 1, muted: 'x' }).skin, 'blue');
  assert.equal(lib.settings.volume, 0.75);
});

test('playlist formats', () => {
  const x = { name: 'A & B', streamUrl: 'http://a/1' };
  assert.deepEqual(parse('\uFEFF#EXTM3U\r\n#EXTINF:-1 x="1",A & B\r\nhttp://a/1\r\nhttp://b\r\n'), [x, { name: 'http://b', streamUrl: 'http://b' }]);
  assert.deepEqual(parse('[playlist]\nFile2=http://b\nFile1=http://a/1\nTitle1=A & B\n'), [x, { name: 'http://b', streamUrl: 'http://b' }]);
  assert.deepEqual(parse('<?xml version="1.0"?><opml><body><outline text="Folder"><outline text="A &amp; B" URL="http://a/1"/></outline></body></opml>'), [x]);
  assert.throws(() => parse('hello'));
});

test('alarm times', () => {
  const thursday = new Date(2026, 11, 24, 8, 0);
  assert.deepEqual(nextRing({ time: '07:00', days: [] }, thursday), new Date(2026, 11, 25, 7, 0));
  assert.deepEqual(nextRing({ time: '09:30', days: [4] }, thursday), new Date(2026, 11, 24, 9, 30));
  assert.deepEqual(nextRing({ time: '07:00', days: [4] }, thursday), new Date(2026, 11, 31, 7, 0));
  const task = taskXml({ time: '07:00', days: [1, 5] }, 'C:\\A & B\\x.exe', '--alarm=1', thursday);
  assert.match(task, /<Monday \/><Friday \/>/);
  assert.match(task, /A &#38; B/);
  assert.match(task, /2026-12-25T07:00:00/);
});

test('an alarm rings once, even when both the clock and Windows report it', () => {
  const rung = [];
  const alarm = { id: 1, enabled: true, time: '07:00', days: [1, 2, 3, 4, 5] };
  const clock = new AlarmClock(() => [alarm], (a) => rung.push(a.id));
  clock.lastCheck = new Date(2026, 11, 24, 6, 59, 59);
  clock.check(new Date(2026, 11, 24, 7, 0, 0));
  clock.check(new Date(2026, 11, 24, 7, 0, 1));
  clock.fire(alarm, new Date(2026, 11, 24, 7, 0, 20));
  assert.deepEqual(rung, [1]);
  clock.check(new Date(2026, 11, 25, 9, 0, 0));
  assert.deepEqual(rung, [1], 'an alarm slept through for hours stays silent');
});

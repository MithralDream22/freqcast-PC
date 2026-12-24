'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FrameSplitter } = require('../../src/lib/frames');
const { Recorder } = require('../../src/lib/recorder');
const { startServer } = require('../../src/lib/server');
const { serve, tone, until } = require('./helpers');

const FORMATS = {
  mp3: ['-c:a', 'libmp3lame', '-b:a', '128k', '-write_xing', '0', '-id3v2_version', '0', '-f', 'mp3'],
  mp3low: ['-c:a', 'libmp3lame', '-ar', '22050', '-b:a', '32k', '-write_xing', '0', '-id3v2_version', '0', '-f', 'mp3'],
  aac: ['-c:a', 'aac', '-b:a', '96k', '-f', 'adts'],
};

for (const [name, format] of Object.entries(FORMATS)) {
  test(`frames of ${name} give the right length in any chunk size, also from the middle`, () => {
    const audio = tone(4, ...format);
    for (const size of [1, 333, 8192]) {
      const splitter = new FrameSplitter();
      const out = [];
      let ms = 0;
      for (let i = 0; i < audio.length; i += size) { const r = splitter.push(audio.subarray(i, i + size)); out.push(r.data); ms += r.ms; }
      assert.ok(Math.abs(ms - 4000) < 120, `${ms} ms`);
      assert.equal(splitter.format, name.slice(0, 3));
      assert.ok(audio.includes(Buffer.concat(out)));
    }
    const middle = new FrameSplitter();
    assert.ok(Math.abs(middle.push(audio.subarray(1000)).ms - 4000) < 400);
  });
}

/** Adds Shoutcast titles the way a server does. */
function withTitles(audio, interval, titles) {
  const parts = [];
  for (let i = 0, n = 0; i + interval <= audio.length; i += interval, n++) {
    parts.push(audio.subarray(i, i + interval));
    const text = titles[n] ? Buffer.from(`StreamTitle='${titles[n]}';StreamUrl='';`) : Buffer.alloc(0);
    const blocks = Math.ceil(text.length / 16);
    parts.push(Buffer.from([blocks]), text, Buffer.alloc(blocks * 16 - text.length));
  }
  return Buffer.concat(parts);
}

test('titles are cut out of the audio and remembered with their position', async (t) => {
  const audio = tone(8, ...FORMATS.mp3);
  const base = await serve(t, (req, res) => {
    assert.equal(req.headers['icy-metadata'], '1');
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'icy-metaint': '16000' });
    res.write(withTitles(audio, 16000, { 0: 'One', 3: "It's Two; ок" }));
  });
  const recorder = new Recorder({ url: base, maxBytes: 1e7 }).start();
  t.after(() => recorder.stop());
  await until(() => recorder.endMs > 7000);
  assert.deepEqual(recorder.titles.map((x) => x.title), ['One', "It's Two; ок"]);
  assert.equal(recorder.titleAt(1500), 'One');
  assert.equal(recorder.titleAt(6000), "It's Two; ок");
  const { data, extension } = recorder.clip(2000);
  assert.equal(extension, 'mp3');
  assert.ok(audio.includes(data));
  assert.ok(Math.abs(data.length - 32000) < 5000);
});

test('the buffer stays within its size and drops the oldest audio', async (t) => {
  const audio = tone(20, ...FORMATS.mp3);
  const base = await serve(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.write(audio); });
  const recorder = new Recorder({ url: base, maxBytes: 100_000 }).start();
  t.after(() => recorder.stop());
  await until(() => recorder.endMs > 19_000);
  assert.ok(recorder.bytes <= 100_000);
  assert.ok(recorder.endMs - recorder.startMs > 5000 && recorder.endMs - recorder.startMs < 6500);
});

test('a dropped connection is picked up again and adds to the same buffer', async (t) => {
  const audio = tone(3, ...FORMATS.aac);
  let calls = 0;
  const base = await serve(t, (req, res) => { calls++; if (calls === 2) { res.writeHead(503).end(); return; } res.writeHead(200, { 'Content-Type': 'audio/aac' }); if (calls === 1) res.end(audio); else res.write(audio); });
  const recorder = new Recorder({ url: base, maxBytes: 1e7 });
  const states = [];
  recorder.on('change', () => states.push(recorder.state));
  recorder.start();
  t.after(() => recorder.stop());
  await until(() => recorder.endMs > 5000);
  assert.deepEqual(states, ['live', 'reconnecting', 'live']);
});

test('a missing station fails at once, a web page is not audio', async (t) => {
  const base = await serve(t, (req, res) => { if (req.url === '/gone') res.writeHead(404).end(); else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>'); });
  for (const [path, error] of [['/gone', 'http404'], ['/page', 'notAudio']]) {
    const recorder = new Recorder({ url: base + path, maxBytes: 1e6 }).start();
    await until(() => recorder.state === 'failed');
    assert.equal(recorder.error, error);
  }
});

test('playlist addresses lead to the stream, HLS is handed over', async (t) => {
  const audio = tone(2, ...FORMATS.mp3);
  const base = await serve(t, (req, res, self) => {
    if (req.url === '/a.pls') res.writeHead(200, { 'Content-Type': 'audio/x-scpls' }).end(`[playlist]\nFile1=${self}/live\n`);
    else if (req.url === '/b.m3u8') res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXT-X-VERSION:3\n');
    else { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.write(audio); }
  });
  const pls = new Recorder({ url: `${base}/a.pls`, maxBytes: 1e6 }).start();
  t.after(() => pls.stop());
  await until(() => pls.state === 'live');
  const hls = new Recorder({ url: `${base}/b.m3u8`, maxBytes: 1e6 }).start();
  await until(() => hls.state === 'hls');
  assert.equal(hls.hlsUrl, `${base}/b.m3u8`);
});

test('Ogg plays as it is', async (t) => {
  const audio = tone(2, '-c:a', 'libvorbis', '-f', 'ogg');
  const base = await serve(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'application/ogg' }); res.write(audio); });
  const recorder = new Recorder({ url: base, maxBytes: 1e6 }).start();
  t.after(() => recorder.stop());
  await until(() => recorder.bytes === audio.length);
  assert.equal(recorder.format, 'raw');
  assert.equal(recorder.clip(1000), null);
});

test('the player server serves audio from a position and only with its token', async (t) => {
  const audio = tone(6, ...FORMATS.mp3);
  const base = await serve(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.write(audio); });
  const recorder = new Recorder({ url: base, maxBytes: 1e7 }).start();
  await until(() => recorder.endMs > 5500);
  const server = await startServer({ getRecorder: (id) => (id === '1' ? recorder : null), getIcon: () => null });
  t.after(() => server.close());
  const response = await fetch(`${server.base}/audio/1?from=3000`);
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  setTimeout(() => recorder.stop(), 200);
  const body = Buffer.from(await response.arrayBuffer());
  assert.ok(body.length > 40_000 && body.length < 52_000, `${body.length}`);
  assert.equal((await fetch(`${server.base}/audio/2`)).status, 404);
  assert.equal((await fetch(`${new URL(server.base).origin}/wrong/audio/1`)).status, 404);
});

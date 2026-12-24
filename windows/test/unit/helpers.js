'use strict';
const http = require('node:http');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');

/** Starts a throwaway server. `handler(req, res, base)`. */
async function serve(t, handler) {
  const server = http.createServer((req, res) => handler(req, res, base));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.close(); server.closeAllConnections(); });
  return base;
}

/** A tone in any ffmpeg format. */
const tone = (seconds, ...format) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=440:d=${seconds}:r=44100`, ...format, '-'], { maxBuffer: 1e8 });

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${check}`);
    await new Promise((r) => { setTimeout(r, 10); });
  }
};

module.exports = { serve, tone, until };

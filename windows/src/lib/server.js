'use strict';
// A private server on this computer only. It feeds the player window with audio and icons.
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { once } = require('node:events');

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', svg: 'image/svg+xml' };

/** `getRecorder(id)` and `getIcon(icon)` look things up. The random token keeps other programs and websites out. */
async function startServer({ getRecorder, getIcon }) {
  const token = crypto.randomBytes(24).toString('base64url');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const [, given, kind, id] = url.pathname.split('/');
    if (given !== token || req.method !== 'GET') { res.writeHead(404).end(); return; }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (kind === 'icon') {
      const file = getIcon(decodeURIComponent(id));
      const type = IMAGE_TYPES[file?.split('.').pop()];
      if (!type) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=86400', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
      return;
    }
    const recorder = kind === 'audio' ? getRecorder(id) : null;
    if (!recorder) { res.writeHead(404).end(); return; }
    const closed = new AbortController();
    res.on('close', () => closed.abort());
    res.writeHead(200, { 'Content-Type': recorder.contentType, 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' });
    for await (const data of recorder.read(Number(url.searchParams.get('from')) || 0, closed.signal)) {
      if (!res.write(data)) await once(res, 'drain', { signal: closed.signal }).catch(() => {});
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${server.address().port}/${token}`, close: () => { server.close(); server.closeAllConnections(); } };
}

module.exports = { startServer };

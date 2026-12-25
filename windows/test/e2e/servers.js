'use strict';
// Local stand-ins for the internet: radio stations, station websites and the directory.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const RATE = 16_000; // bytes a second at 128 kbps

const rowsFor = (base) => [
  { stationuuid: 'u-1', name: 'Harbour Jazz', url: `${base}/mp3`, url_resolved: `${base}/mp3`, country: 'Germany', countrycode: 'DE', tags: 'jazz,smooth', bitrate: 128, codec: 'MP3', votes: 900, homepage: `${base}/`, favicon: `${base}/icon.png` },
  { stationuuid: 'u-2', name: 'Hill Radio', url: `${base}/live/index.m3u8`, country: 'France', countrycode: 'FR', language: 'french', tags: 'pop,news', bitrate: 96, codec: 'AAC', hls: 1, votes: 500, homepage: '', favicon: '' },
  { stationuuid: 'u-3', name: 'Old Certificate FM', url: `${base}/aac`, country: 'Spain', countrycode: 'ES', tags: 'rock', bitrate: 128, codec: 'AAC', votes: 100, ssl_error: 1, geo_distance: 3200 },
];

function startServers(folder) {
  fs.mkdirSync(path.join(folder, 'live'), { recursive: true });
  const source = ['-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*(220+110*floor(mod(t*2,6)))*t)*exp(-3*mod(t,0.5))+0.2*sin(2*PI*110*t)':s=44100"];
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...source, '-t', '60', '-b:a', '128k', '-write_xing', '0', '-id3v2_version', '0', path.join(folder, 'a.mp3'), '-t', '60', '-b:a', '128k', '-f', 'adts', path.join(folder, 'a.aac')]);
  const hls = spawn('ffmpeg', ['-loglevel', 'error', '-re', ...source, '-c:a', 'aac', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '8', '-hls_flags', 'delete_segments', path.join(folder, 'live', 'index.m3u8')], { stdio: 'inherit' });
  const audio = { mp3: fs.readFileSync(path.join(folder, 'a.mp3')), aac: fs.readFileSync(path.join(folder, 'a.aac')) };
  const state = { title: 'Blue Harbour – First Light', open: new Set(), clicks: [], refuse: false };

  /** Sends sound at the right speed, with song titles when asked for. A burst comes first, as stations do. */
  function stream(kind, write, meta) {
    let at = 0;
    let toMeta = 8192;
    let sent = null;
    const push = (bytes) => {
      while (bytes > 0) {
        const size = Math.min(bytes, meta ? toMeta : bytes, audio[kind].length - at);
        write(audio[kind].subarray(at, at + size));
        at = (at + size) % audio[kind].length;
        bytes -= size;
        toMeta -= size;
        if (meta && toMeta === 0) {
          const text = sent === state.title ? Buffer.alloc(0) : Buffer.from(`StreamTitle='${state.title}';`);
          sent = state.title;
          const blocks = Math.ceil(text.length / 16);
          write(Buffer.concat([Buffer.from([blocks]), text, Buffer.alloc(blocks * 16 - text.length)]));
          toMeta = 8192;
        }
      }
    };
    push(RATE * 4);
    const timer = setInterval(() => push(RATE / 10), 100);
    return () => clearInterval(timer);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    const kind = { '/mp3': 'mp3', '/aac': 'aac' }[url.pathname];
    if (kind) {
      if (state.refuse) { res.statusCode = 503; res.end(); return; }
      const meta = kind === 'mp3' && req.headers['icy-metadata'] === '1';
      res.writeHead(200, { 'Content-Type': kind === 'mp3' ? 'audio/mpeg' : 'audio/aac', 'icy-name': 'Harbour Jazz', 'icy-br': '128', ...(meta && { 'icy-metaint': '8192' }) });
      const stop = stream(kind, (b) => res.write(b), meta);
      state.open.add(res);
      res.on('close', () => { stop(); state.open.delete(res); });
    } else if (url.pathname === '/json/stations/search') {
      const rows = rowsFor(base);
      const q = url.searchParams;
      if (q.get('geo_lat')) json(rows.filter((r) => r.geo_distance));
      else if (q.get('name')) json(rows.filter((r) => r.name.toLowerCase().includes(q.get('name').toLowerCase())));
      else if (q.get('tag')) json(rows.filter((r) => r.tags.includes(q.get('tag'))));
      else if (q.get('country')) json(rows.filter((r) => r.country === q.get('country')));
      else if (q.get('countrycode')) json(rows.filter((r) => r.countrycode === q.get('countrycode')));
      else if (q.get('language')) json(rows.filter((r) => r.language === q.get('language')));
      else json(rows);
    } else if (url.pathname === '/json/tags') json([{ name: 'jazz', stationcount: 40 }, { name: 'smooth jazz', stationcount: 90 }]);
    else if (url.pathname.startsWith('/json/url/')) { state.clicks.push(url.pathname.slice(10)); json({}); }
    else if (url.pathname.startsWith('/json/')) json([]);
    else if (url.pathname === '/station') { res.setHeader('Content-Type', 'text/html'); res.end('<title>Page Radio</title><audio src="/aac"></audio>'); }
    else if (url.pathname === '/scripted') { res.setHeader('Content-Type', 'text/html'); res.end('<title>Scripted Radio</title><script>const parts = ["/a", "ac"]; setTimeout(() => { new Audio(parts.join("")).load(); const a = document.createElement("audio"); a.src = parts.join(""); document.body.append(a); a.play().catch(() => {}); }, 300)</script>'); }
    else if (url.pathname === '/nothing') { res.setHeader('Content-Type', 'text/html'); res.end('<title>No radio here</title>'); }
    else if (url.pathname === '/icon.png') fs.createReadStream(path.join(__dirname, '../../assets/icon.png')).pipe(res);
    else if (url.pathname.startsWith('/live/')) { const file = path.join(folder, 'live', path.basename(url.pathname)); res.setHeader('Content-Type', file.endsWith('8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t'); fs.createReadStream(file).on('error', () => { res.statusCode = 404; res.end(); }).pipe(res); }
    else { res.statusCode = 404; res.end(); }
  });
  // Very old stations do not even speak proper HTTP.
  const old = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write('ICY 200 OK\r\nicy-name:Old Tower\r\ncontent-type:audio/mpeg\r\nicy-br:128\r\n\r\n');
      const stop = stream('mp3', (b) => socket.write(b), false);
      socket.on('close', stop);
    });
  });
  let base;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      old.listen(0, '127.0.0.1', () => resolve({
        base, oldBase: `http://127.0.0.1:${old.address().port}`, state,
        drop: () => { for (const res of state.open) res.destroy(); },
        close: () => { hls.kill(); server.closeAllConnections(); server.close(); old.close(); },
      }));
    });
  });
}
module.exports = { startServers };

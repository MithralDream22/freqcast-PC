'use strict';
// Last resort for websites that only learn their stream address while running: opens the page in a
// hidden, muted, throwaway browser window and notes what it requests (ADR-0036, 0038 to 0041).
const { BrowserWindow, session } = require('electron');

const STATIC = new Set(['css', 'js', 'mjs', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'woff', 'woff2', 'ttf', 'ico', 'html', 'htm']);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let runs = 0;

const FIND_PLAY = `(() => {
  const words = /play|▶|слуш|listen|live|эфир|escuchar|在线收听/i;
  for (const e of document.querySelectorAll('button, a, [role="button"], [class*="play" i], [aria-label*="play" i]')) {
    const label = (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('class') || '') + ' ' + (e.innerText || '');
    if (!words.test(label) || e.offsetParent === null) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 1) continue;
    e.scrollIntoView({ block: 'center' });
    const at = e.getBoundingClientRect();
    return { x: Math.round(at.left + at.width / 2), y: Math.round(at.top + at.height / 2) };
  }
  return null;
})()`;

async function sniff(url, signal) {
  const box = session.fromPartition(`sniffer-${++runs}`, { cache: false });
  box.setPermissionRequestHandler((_c, _p, answer) => answer(false));
  box.on('will-download', (event) => event.preventDefault());
  const seen = new Map();
  let tlsFailed = false;
  box.webRequest.onBeforeSendHeaders((details, next) => {
    const { pathname, protocol } = new URL(details.url);
    const extension = /\.(\w+)$/.exec(pathname)?.[1].toLowerCase();
    const wanted = /^https?:$/.test(protocol) && details.method === 'GET' && details.resourceType !== 'mainFrame' && !['image', 'font', 'stylesheet', 'script', 'subFrame'].includes(details.resourceType) && !STATIC.has(extension);
    if (wanted && !seen.has(details.url)) {
      const { Range, 'Accept-Encoding': _encoding, ...headers } = details.requestHeaders;
      seen.set(details.url, { url: details.url, headers });
    }
    next({ requestHeaders: details.requestHeaders });
  });
  box.webRequest.onErrorOccurred((details) => { if (/ERR_SSL|ERR_CERT/.test(details.error)) tlsFailed = true; });

  const win = new BrowserWindow({ show: false, width: 420, height: 780, webPreferences: { session: box, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required' } });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => { if (!/^https?:/.test(event.url)) event.preventDefault(); });
  win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  signal?.addEventListener('abort', close);
  const limit = setTimeout(close, 15_000);
  try {
    await Promise.race([win.loadURL(url).catch(() => {}), sleep(6000)]);
    await sleep(1000);
    if (!seen.size && !win.isDestroyed()) {
      const spot = await win.webContents.executeJavaScript(FIND_PLAY).catch(() => null);
      if (spot && !win.isDestroyed()) {
        for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...spot, button: 'left', clickCount: 1 });
        await sleep(3000);
      }
    }
  } finally {
    clearTimeout(limit);
    signal?.removeEventListener('abort', close);
    close();
    box.clearStorageData().catch(() => {});
  }
  return { candidates: [...seen.values()].slice(0, 10), tlsFailed };
}

module.exports = { sniff };

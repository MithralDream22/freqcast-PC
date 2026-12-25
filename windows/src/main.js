'use strict';
const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, net: electronNet, powerSaveBlocker, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const net = require('./lib/net');
const directory = require('./lib/directory');
const { createResolver } = require('./lib/resolver');
const { Library } = require('./lib/library');
const { Recorder } = require('./lib/recorder');
const { startServer } = require('./lib/server');
const { AlarmClock, syncTasks } = require('./lib/alarms');
const { autostart } = require('./lib/linux');
const { sniff } = require('./lib/sniffer');
const { parse } = require('./lib/playlists');

const REPO = 'MithralDream22/freqcast-PC';
const ASSETS = path.join(__dirname, '..', 'assets');
const ICON = path.join(ASSETS, 'icon.png');
const FULL_MIN = [940, 600];
const FULL = [1000, 700];
const COMPACT = [420, 150];
const ZOOM = { normal: 1, large: 1.25, huge: 1.5 };

// The folder keeps the program's first name, so that stations saved before it became Radio XP are still there.
app.setPath('userData', process.env.FREQCAST_DATA || path.join(app.getPath('appData'), 'Freqcast'));
app.setAppUserModelId('com.freqcast.windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let tray = null;
let library;
let server;
let clock;
let resolver;
let quitting = false;
let compact = false;
let zoom = 1;
let fullBounds = null;
let playing = null; // { id, station, recorder }
let sessions = 0;
let playerInfo = { state: 'idle', labels: null };
let blocker = null;
const undo = new Map();

const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };
const pushState = () => send('state', { stations: library.stations, alarms: library.alarms, settings: library.settings });
const alarmArg = (argv) => Number(argv.find((a) => a.startsWith('--alarm='))?.slice(8)) || null;
const program = () => process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE || process.execPath;
const programArgs = () => (app.isPackaged ? '' : `"${app.getAppPath()}" `);
const clipFolder = () => library.settings.clipFolder || path.join(app.getPath('music'), 'Radio XP');
const safeName = (name) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 80) || 'station';

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    const alarm = library?.alarms.find((a) => a.id === alarmArg(argv));
    if (alarm) clock.fire(alarm); else showWindow();
  });
  app.whenReady().then(start).catch((error) => {
    dialog.showErrorBox('Radio XP', String(error?.stack || error));
    app.exit(1);
  });
}

async function start() {
  Menu.setApplicationMenu(null);
  net.setFetch((url, options) => electronNet.fetch(url, { ...options, bypassCustomProtocolHandlers: true, credentials: 'omit', cache: 'no-store' }));
  library = new Library(app.getPath('userData'), path.join(ASSETS, 'stations'));
  resolver = createResolver({ sniff });
  server = await startServer({ getRecorder: (id) => (playing?.id === Number(id) ? playing.recorder : null), getIcon: (icon) => library.iconPath(icon) });
  allowStreamsInPlayer();
  createWindow(!process.argv.includes('--hidden'));
  createTray();
  clock = new AlarmClock(() => library.alarms, ring);
  clock.start();
  if (process.platform === 'linux' && loginItem()) loginItem(true); // The AppImage may have been moved or replaced.
  updateTasks();
}

/** HLS streams are loaded by the player page itself, and many stations send no CORS headers. */
function allowStreamsInPlayer() {
  const { webRequest } = session.defaultSession;
  session.defaultSession.setUserAgent(net.STREAM_USER_AGENT);
  session.defaultSession.setPermissionRequestHandler((_c, permission, answer) => answer(permission === 'fullscreen'));
  webRequest.onHeadersReceived((details, next) => {
    if (!details.webContentsId || !/^https?:/.test(details.url) || details.url.startsWith(server.base)) return next({});
    const headers = Object.fromEntries(Object.entries(details.responseHeaders ?? {}).filter(([k]) => !/^access-control-allow-/i.test(k)));
    next({ responseHeaders: { ...headers, 'Access-Control-Allow-Origin': ['*'] } });
  });
}

/** How much everything is enlarged: the chosen text size, or less where the screen could not hold the window. */
function wantedZoom(area) {
  return Math.min(ZOOM[library.settings.textSize] ?? 1, Math.max(1, Math.min(area.width / FULL_MIN[0], area.height / FULL_MIN[1])));
}
const zoomed = (size) => size.map((n) => Math.round(n * zoom));

function applyTextSize() {
  const { workArea } = screen.getDisplayMatching(win.getBounds());
  const next = wantedZoom(workArea);
  if (next === zoom) return;
  const factor = next / zoom;
  zoom = next;
  win.webContents.setZoomFactor(zoom);
  if (compact) {
    fullBounds = { ...fullBounds, width: Math.round(fullBounds.width * factor), height: Math.round(fullBounds.height * factor) };
    return;
  }
  win.setMinimumSize(...zoomed(FULL_MIN));
  if (win.isMaximized()) return;
  const { x, y, width, height } = win.getBounds();
  const size = [Math.min(workArea.width, Math.round(width * factor)), Math.min(workArea.height, Math.round(height * factor))];
  win.setBounds({ x: inside(x, size[0], workArea.x, workArea.width), y: inside(y, size[1], workArea.y, workArea.height), width: size[0], height: size[1] });
}
const inside = (at, size, start, length) => Math.max(start, Math.min(at, start + length - size));

function createWindow(show) {
  const { workArea } = screen.getPrimaryDisplay();
  zoom = wantedZoom(workArea);
  const [minWidth, minHeight] = zoomed(FULL_MIN);
  const [width, height] = zoomed(FULL);
  win = new BrowserWindow({
    width: Math.min(width, workArea.width), height: Math.min(height, workArea.height), minWidth, minHeight, show: false, frame: false, icon: ICON, title: 'Radio XP',
    backgroundColor: '#0743B8', alwaysOnTop: library.settings.alwaysOnTop,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, zoomFactor: zoom, spellcheck: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('ready-to-show', () => { if (show) win.show(); });
  for (const event of ['maximize', 'unmaximize']) win.on(event, () => send('maximized', win.isMaximized()));
  win.on('close', (event) => {
    if (quitting || !library.settings.closeToTray) return;
    event.preventDefault();
    win.hide();
    if (!library.settings.trayHintShown) {
      library.setSettings({ trayHintShown: true });
      const content = playerInfo.labels?.trayHint;
      if (content && process.platform === 'win32') tray?.displayBalloon({ iconType: 'info', title: 'Radio XP', content });
      // Electron's own notification blocks the whole program while the desktop has no notification service.
      else if (content) execFile('notify-send', ['--app-name=Radio XP', 'Radio XP', content], () => {});
    }
  });
  win.on('closed', () => { win = null; app.quit(); });
  updateThumbar();
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  } catch {
    return; // No tray on this desktop.
  }
  tray.on('click', showWindow);
  updateTray();
}

function updateTray() {
  if (!tray || !playerInfo.labels) return;
  const { labels, state, title } = playerInfo;
  const active = state !== 'idle';
  tray.setToolTip(`Radio XP${title ? ` – ${title}` : ''}`.slice(0, 120));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: labels.open, click: showWindow },
    { type: 'separator' },
    { label: state === 'playing' ? labels.pause : labels.play, click: () => send('command', 'toggle') },
    { label: labels.stop, enabled: active, click: () => send('command', 'stop') },
    { label: labels.previous, click: () => send('command', 'previous') },
    { label: labels.next, click: () => send('command', 'next') },
    { type: 'separator' },
    { label: labels.exit, click: quit },
  ]));
}

/** The small buttons under the taskbar preview. */
function updateThumbar() {
  if (process.platform !== 'win32' || !win || !playerInfo.labels) return;
  const { labels, state } = playerInfo;
  const button = (tooltip, name, command) => ({ tooltip, icon: nativeImage.createFromPath(path.join(ASSETS, 'thumbar', `${name}.png`)), click: () => send('command', command) });
  win.setThumbarButtons([
    button(labels.previous, 'previous', 'previous'),
    state === 'playing' ? button(labels.pause, 'pause', 'toggle') : button(labels.play, 'play', 'toggle'),
    button(labels.next, 'next', 'next'),
  ]);
}

function quit() {
  quitting = true;
  app.quit();
}
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { clock?.stop(); stopSession(); server?.close(); });
app.on('window-all-closed', () => app.quit());

function stopSession() {
  playing?.recorder?.stop();
  playing = null;
}

function ring(alarm) {
  const station = library.station(alarm.stationId);
  if (!alarm.days.length) {
    alarm.enabled = false;
    library.save();
    updateTasks();
    pushState();
  }
  if (!station) return;
  const go = () => { showWindow(); send('command', 'alarm', { stationId: station.id, time: alarm.time }); };
  if (rendererReady) go(); else pendingAlarm = go;
}
let rendererReady = false;
let pendingAlarm = null;

let taskQueue = Promise.resolve();
function updateTasks() {
  taskQueue = taskQueue.then(() => syncTasks({ alarms: library.alarms, program: program(), prefixArgs: programArgs(), folder: app.getPath('userData') }))
    .catch((error) => { console.error('alarm tasks', error); send('command', 'taskFailed'); });
}

/** Loads a picture for a station added from the directory. The emoji stays when this fails. */
async function fetchIcon(url) {
  if (!url) return null;
  try {
    return await net.withTimeout(10_000, async (signal) => {
      const response = await net.request(url, { headers: { 'User-Agent': net.APP_USER_AGENT }, signal });
      return response.ok ? library.saveIcon(await net.readCapped(response, 5_000_001)) : null;
    });
  } catch {
    return null;
  }
}

/** Asks Windows itself where the PC is. Needs no key and sends nothing to a third party. */
function locate() {
  if (process.env.FREQCAST_LOCATION) return process.env.FREQCAST_LOCATION.split(',').map(Number);
  if (process.platform !== 'win32') return null;
  const script = `Add-Type -AssemblyName System.Device
$w = New-Object System.Device.Location.GeoCoordinateWatcher
$null = $w.TryStart($true, [TimeSpan]::FromSeconds(2))
$end = (Get-Date).AddSeconds(12)
while ($w.Position.Location.IsUnknown -and $w.Permission -ne 'Denied' -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 }
if ($w.Permission -eq 'Denied') { 'denied' } elseif (-not $w.Position.Location.IsUnknown) {
 $c = [Globalization.CultureInfo]::InvariantCulture
 $w.Position.Location.Latitude.ToString($c) + ',' + $w.Position.Location.Longitude.ToString($c) }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 25_000 }, (_error, stdout) => {
      const spot = String(stdout).trim().split(',').map(Number);
      resolve(spot.length === 2 && spot.every(Number.isFinite) ? spot : null);
    });
  });
}

const fileFilter = (name, ...extensions) => [{ name, extensions }];
async function saveAs(name, extension, data) {
  const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), `${name}.${extension}`), filters: fileFilter(extension.toUpperCase(), extension) });
  if (canceled) return null;
  await fs.promises.writeFile(filePath, data);
  return filePath;
}

function loginItem(enabled) {
  if (process.platform === 'linux') return autostart({ program: program(), prefixArgs: programArgs(), enabled });
  const options = { path: program(), args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'] };
  if (enabled !== undefined) app.setLoginItemSettings({ ...options, openAtLogin: enabled });
  return app.getLoginItemSettings(options).openAtLogin;
}

const isNewer = (current, latest) => {
  const [a, b] = [current, latest].map((v) => v.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0);
  return false;
};

const changed = (value) => { pushState(); return value; };

/** Everything the window may ask for. */
const api = {
  init() {
    return {
      base: server.base, stations: library.stations, alarms: library.alarms, settings: library.settings, version: app.getVersion(),
      locale: app.getPreferredSystemLanguages()[0] || app.getLocale(), platform: process.platform, startWithWindows: loginItem(),
      canLocate: process.platform === 'win32' || Boolean(process.env.FREQCAST_LOCATION),
      // Wayland does not let programs place themselves above others.
      canStayOnTop: !(process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'),
      clipFolder: clipFolder(), alarmStart: alarmArg(process.argv) !== null,
    };
  },
  ready() {
    rendererReady = true;
    const alarm = library.alarms.find((a) => a.id === alarmArg(process.argv));
    if (alarm) clock.fire(alarm);
    pendingAlarm?.();
    pendingAlarm = null;
  },

  // Playback
  play(stationId) {
    const station = library.station(stationId);
    if (!station) return null;
    stopSession();
    const current = playing = { id: ++sessions, station, recorder: null };
    library.setSettings({ lastStation: stationId });
    if (station.uuid) directory.registerClick(station.uuid);
    if (station.isHls || /\.m3u8(?:[?#]|$)/i.test(station.streamUrl)) return { session: current.id, hls: station.streamUrl };
    const recorder = current.recorder = new Recorder({ url: station.streamUrl, maxBytes: library.settings.bufferMb * 1024 * 1024 });
    let last = 0;
    const report = () => { last = Date.now(); if (playing === current) send('recorder', { session: current.id, ...recorder.status() }); };
    recorder.on('change', report);
    recorder.on('data', () => { if (Date.now() - last > 400) report(); });
    recorder.start();
    return { session: current.id };
  },
  stop() { stopSession(); },
  retry() { playing?.recorder?.retryNow(); },
  async saveClip(minutes, endMs) {
    const clip = playing?.recorder?.clip(minutes * 60_000, endMs);
    if (!clip) return null;
    const now = new Date();
    const stamp = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
    const title = playing.recorder.titleAt(endMs ?? Infinity);
    const file = path.join(clipFolder(), `${safeName([playing.station.name, title].filter(Boolean).join(' - '))} ${stamp}.${clip.extension}`);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, clip.data);
    return file;
  },
  playerInfo(info) {
    playerInfo = info;
    updateTray();
    updateThumbar();
    const active = info.state === 'playing' || info.state === 'connecting';
    if (active && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!active && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  },

  // Stations
  resolve: (url) => resolver.resolve(String(url), (stage) => send('stage', stage)),
  async useListing(row) {
    const station = await net.withTimeout(15_000, (signal) => resolver.fromListing(row, signal)).catch(() => null);
    return station && { ...station, homepage: row.homepage || null };
  },
  fetchIcon,
  saveStation: (form) => changed(library.saveForm(form)),
  async addListing(row) {
    const station = library.insertIfAbsent({ name: row.name, streamUrl: row.url, description: row.tags?.split(',').slice(0, 4).join(', '), isHls: row.hls, uuid: row.uuid, homepage: row.homepage }, { rename: true });
    library.save();
    pushState();
    if (!station) return null;
    const icon = await fetchIcon(row.favicon);
    if (icon && library.station(station.id)) { station.icon = icon; library.save(); pushState(); }
    return station.id;
  },
  removeStation(id) {
    const removed = library.remove(id);
    if (removed) undo.set(id, removed);
    return changed(Boolean(removed));
  },
  undoRemove(id) {
    if (undo.has(id)) library.restore(undo.get(id));
    undo.delete(id);
    pushState();
  },
  reorder: (ids) => changed(library.reorder(ids)),
  restoreCurated: () => changed(library.restoreCurated()),
  async pickIcon() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: fileFilter('Images', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg') });
    return canceled ? null : library.saveIcon(await fs.promises.readFile(filePaths[0])) ?? 'bad';
  },
  async importStations() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [...fileFilter('Stations', 'json', 'opml', 'xml', 'm3u', 'm3u8', 'pls'), ...fileFilter('*', '*')] });
    if (canceled) return null;
    try {
      return changed(library.importRows(parse(await fs.promises.readFile(filePaths[0], 'utf8'))));
    } catch {
      return { error: true };
    }
  },
  exportStations: () => saveAs('radio-xp-stations', 'json', library.exportJson()),
  shareStation: (id) => saveAs(safeName(library.station(id).name), 'json', library.exportJson([library.station(id)])),

  // Directory
  search: (query, by) => directory.search(String(query), ['name', 'tag', 'countrycode', 'language'].includes(by) ? by : 'name'),
  popular: () => directory.popular(app.getLocaleCountryCode()),
  tags: (prefix) => directory.tags(String(prefix)),
  async nearby() {
    const spot = await locate();
    return spot ? { rows: await directory.nearby(...spot) } : { noLocation: true };
  },

  // Alarms and settings
  saveAlarm(alarm) { const saved = library.saveAlarm(alarm); updateTasks(); return changed(Boolean(saved)); },
  removeAlarm(id) { library.removeAlarm(id); updateTasks(); pushState(); },
  setSettings(changes) {
    const settings = library.setSettings(changes);
    win.setAlwaysOnTop(settings.alwaysOnTop);
    applyTextSize();
    if (playing?.recorder) playing.recorder.maxBytes = settings.bufferMb * 1024 * 1024;
    pushState();
  },
  startWithWindows: (enabled) => loginItem(Boolean(enabled)),
  async chooseClipFolder() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { defaultPath: clipFolder(), properties: ['openDirectory', 'createDirectory'] });
    if (!canceled) library.setSettings({ clipFolder: filePaths[0] });
    return clipFolder();
  },
  async openClips() { await fs.promises.mkdir(clipFolder(), { recursive: true }); await shell.openPath(clipFolder()); },
  showFile: (file) => { if (path.dirname(file) === clipFolder()) shell.showItemInFolder(file); },
  copy: (text) => clipboard.writeText(String(text)),
  open: (url) => { if (/^https?:\/\//i.test(url)) return shell.openExternal(url); },
  openProject: () => shell.openExternal(`https://github.com/${REPO}`),
  async checkUpdate() {
    try {
      const response = await net.withTimeout(8000, async (signal) => {
        const r = await net.request(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': net.APP_USER_AGENT, Accept: 'application/vnd.github+json' }, signal });
        return { status: r.status, body: r.ok ? await r.json() : null };
      });
      if (response.status === 404) return { latest: null };
      const latest = response.body?.tag_name?.replace(/^[^\d]*/, '');
      return latest ? { latest: isNewer(app.getVersion(), latest) ? latest : null, url: response.body.html_url } : { error: true };
    } catch {
      return { error: true };
    }
  },

  // Window
  window(action) {
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (action === 'close') win.close();
    else if (action === 'exit') quit();
  },
  setCompact(on) {
    if (on === compact) return;
    compact = on;
    if (on) {
      if (win.isMaximized()) win.unmaximize();
      fullBounds = win.getBounds();
      const [small, low] = zoomed(COMPACT);
      win.setMinimumSize(small, low);
      win.setMaximizable(false);
      win.setBounds({ x: fullBounds.x + fullBounds.width - small, y: fullBounds.y, width: small, height: low });
      win.setResizable(false);
    } else {
      win.setResizable(true);
      win.setMaximizable(true);
      const { x, y } = win.getBounds();
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      const { width, height } = fullBounds;
      win.setBounds({ x: inside(x + zoomed(COMPACT)[0] - width, width, area.x, area.width), y: inside(y, height, area.y, area.height), width, height });
      win.setMinimumSize(...zoomed(FULL_MIN));
    }
  },
};

ipcMain.handle('api', (event, name, ...args) => {
  if (event.sender !== win?.webContents || !Object.hasOwn(api, name)) throw new Error('not allowed');
  return api[name](...args);
});

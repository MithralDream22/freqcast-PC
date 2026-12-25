'use strict';
/* global host, t, h, glyph, button, stationIcon, iconUrl, clockTime, setLanguage, Player, Visualizer, VISUALIZATIONS, SLEEP_MINUTES, SKINS, skinName, NowScreen, LibraryScreen, DiscoverScreen, AlarmScreen, SkinScreen, SettingsScreen */
// Ties the window together: state, menus, dialogs, transport controls and the sleep timer.

const $ = (id) => document.getElementById(id);
const EMOJI = ['📻', '🎵', '🎶', '🎧', '🎤', '🎸', '🎹', '🥁', '🎺', '🎷', '🎼', '🎯', '⭐', '🌟', '✨', '💫', '🔥', '💎', '🎪', '🎭'];
const CLIP_MINUTES = [1, 2, 5, 10];
const FADE_MS = 10_000;
const ALARM_RISE_MS = 15_000;
const ALARM_BACKUP_MS = 25_000;
const TABS = [['now', 'nowPlaying', NowScreen], ['library', 'library', LibraryScreen], ['discover', 'discover', DiscoverScreen], ['alarms', 'alarmsSleep', AlarmScreen], ['skins', 'skins', SkinScreen], ['settings', 'settings', SettingsScreen]];

const app = {
  state: null, sleep: null, screens: {}, current: 'now', compact: false,
  station: (id) => app.state.stations.find((s) => s.id === id) ?? null,
  set: (changes) => host.call('setSettings', changes),
};

// ---------------------------------------------------------------- Texts about the player

app.errorText = () => {
  const { error } = app.player;
  if (/^http\d+/.test(error ?? '')) return t('errHttp', error.slice(4));
  return { tls: t('errTls'), notAudio: t('errNotAudio'), format: t('errFormat') }[error] ?? t('errNetwork');
};
app.stateText = () => ({
  idle: t('ready'), connecting: t('stateConnecting'), playing: t('statePlaying'), paused: t('statePaused'), reconnecting: t('stateReconnecting'), failed: app.errorText(),
}[app.player.state]);

// ---------------------------------------------------------------- Small windows

app.toast = (text, action, run, ms = 8000) => {
  const element = h('div.toast', {}, h('span', {}, text), action && h('button', { type: 'button', onclick: () => { element.remove(); run(); } }, action));
  while ($('toasts').childElementCount > 2) $('toasts').firstChild.remove();
  $('toasts').append(element);
  if (ms) setTimeout(() => element.remove(), ms);
  return element;
};

/** Shows a dialog. `submit` may return `{ error }` to keep it open. Resolves to its result, or null when cancelled. */
app.dialog = (title, content, okText, submit = () => true) => new Promise((resolve) => {
  const error = h('p.error', { role: 'alert', hidden: true });
  const ok = h('button.btn.main', { type: 'submit' }, okText);
  const box = h('dialog', { 'aria-label': title }, h('h2', {}, title), h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      ok.disabled = true;
      error.hidden = true;
      const result = await Promise.resolve(submit((text) => { error.hidden = false; error.textContent = text; })).catch(() => ({ error: t('errNetwork') }));
      ok.disabled = false;
      if (result?.error) { error.hidden = false; error.textContent = result.error; } else if (result) { box.result = result; box.close(); }
    },
  }, content, error, h('footer', {}, ok, submit !== app.dialog.info && button(t('cancel'), () => box.close()))));
  box.addEventListener('close', () => { box.remove(); resolve(box.result ?? null); });
  document.body.append(box);
  box.showModal();
});
app.dialog.info = () => true;
app.ask = (title, text, okText) => app.dialog(title, [h('p', {}, text)], okText);

/** Arrow keys inside any menu. */
app.menuKeys = (e) => {
  const items = [...e.currentTarget.closest('.menu').querySelectorAll('button:not(:disabled)')];
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  e.stopPropagation();
  items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
};

/** Opens a menu at an element or a mouse event. Items: `[label, run, { key, checked, disabled }]` or null for a line. */
app.popup = (at, items) => {
  const menu = $('popup');
  const mouse = at instanceof Event;
  if (mouse) at.preventDefault();
  if (!mouse && menu.owner === at && !menu.hidden) { app.closePopup(); return; }
  app.closePopup();
  menu.owner = mouse ? null : at;
  menu.back = document.activeElement;
  menu.replaceChildren(...items.map((item) => (item ? h('button', {
    type: 'button', role: 'menuitem', disabled: item[2]?.disabled, 'data-check': item[2]?.checked ? '✓' : '', onkeydown: app.menuKeys, onclick: () => { app.closePopup(); item[1](); },
  }, h('span', {}, item[0]), item[2]?.key && h('kbd', {}, item[2].key.replace(/Ctrl|Space|Del/, (name) => t(`key_${name}`)))) : h('hr'))));
  menu.hidden = false;
  at.setAttribute?.('aria-expanded', 'true');
  const box = mouse ? { left: at.clientX, top: at.clientY, bottom: at.clientY } : at.getBoundingClientRect();
  const left = Math.min(box.left, innerWidth - menu.offsetWidth - 6);
  const below = box.bottom + menu.offsetHeight <= innerHeight - 6;
  menu.style.left = `${Math.max(6, left)}px`;
  menu.style.top = `${Math.max(6, below ? box.bottom : box.top - menu.offsetHeight)}px`;
  menu.querySelector('button:not(:disabled)')?.focus({ focusVisible: false });
};
app.closePopup = () => {
  const menu = $('popup');
  if (menu.hidden) return;
  menu.hidden = true;
  menu.owner?.setAttribute('aria-expanded', 'false');
  if (menu.contains(document.activeElement) || document.activeElement === document.body) menu.back?.focus?.({ focusVisible: false });
};

// ---------------------------------------------------------------- Stations

app.play = (station) => { app.endAlarm(); app.player.play(station); };

app.step = (by) => {
  const { stations } = app.state;
  if (!stations.length) return;
  const at = stations.findIndex((s) => s.id === app.player.station?.id);
  app.play(stations[at < 0 ? (by > 0 ? 0 : stations.length - 1) : (at + by + stations.length) % stations.length]);
};

app.removeStation = async (station) => {
  if (app.player.station?.id === station.id) app.player.stop();
  if (await host.call('removeStation', station.id)) app.toast(`${t('stationDeleted')}: ${station.name}`, t('undo'), () => host.call('undoRemove', station.id), 8000);
};

app.moveStation = (station, by) => {
  const ids = app.state.stations.map((s) => s.id);
  const from = ids.indexOf(station.id);
  if (from + by < 0 || from + by >= ids.length) return;
  ids.splice(from + by, 0, ...ids.splice(from, 1));
  host.call('reorder', ids);
};

const copy = (text) => { host.call('copy', text); app.toast(t('copied'), null, null, 2000); };
app.shareItems = (station) => [
  [t('copyLink'), () => copy(`${station.name}\n${station.streamUrl}`)],
  [t('saveAsFile'), async () => { if (await host.call('shareStation', station.id)) app.toast(t('fileSaved')); }],
];
app.stationMenu = (event, station) => {
  const { stations } = app.state;
  const at = stations.indexOf(app.station(station.id));
  app.popup(event, [
    [t('play'), () => app.play(station)], null,
    [t('edit'), () => app.editStation(station), { disabled: station.curated, key: 'F2' }],
    [t('delete'), () => app.removeStation(station), { key: 'Del' }], null,
    [t('moveUp'), () => app.moveStation(station, -1), { key: 'Alt+↑', disabled: at <= 0 }],
    [t('moveDown'), () => app.moveStation(station, 1), { key: 'Alt+↓', disabled: at === stations.length - 1 }], null,
    ...app.shareItems(station),
    [t('visitWebsite'), () => host.call('open', station.homepage), { disabled: !station.homepage }],
  ]);
};

/** Finds the stream behind an address, asking when several stations fit. Null when there is none. */
app.resolveLink = async (url, report) => {
  app.onStage = (stage) => report(t(`stage_${stage}`));
  const result = await host.call('resolve', url).catch(() => ({ notFound: true }));
  app.onStage = null;
  const page = /:\/\//.test(url) ? url : `http://${url}`;
  if (result.found) return { ...result.found, homepage: result.found.streamUrl === page ? null : page };
  if (result.ambiguous) {
    const row = await app.chooseListing(result.ambiguous);
    if (!row) { report(''); return null; }
    report(t('stage_checking'));
    const station = await host.call('useListing', row);
    if (station) return { ...station, homepage: station.homepage ?? page };
    report(t('stationUnreachable'));
    return null;
  }
  report(result.tlsBlocked ? t('streamBlocked') : t('streamNotFound'));
  return null;
};

app.chooseListing = async (rows) => {
  let chosen = null;
  const list = h('div.pick-list', {}, rows.map((row) => h('button', { type: 'button', onclick: (e) => { chosen = row; e.target.closest('dialog').close(); } },
    h('b', {}, row.name), h('br'), [row.country, row.bitrate && `${row.bitrate} kbps`, row.codec].filter(Boolean).join(' · '))));
  const box = app.dialog(t('severalFound'), [h('p', {}, t('severalText')), list], t('ok'), () => (chosen ? true : { error: t('severalText') }));
  await box;
  return chosen;
};

/** The add and edit window. `found` fills in what is already known. Resolves to the saved station or null. */
app.editStation = async (station, found = null) => {
  if (station?.curated) { app.toast(t('curatedReadOnly')); return null; }
  let icon = station?.icon ?? null;
  let known = found;
  const name = h('input.field', { type: 'text', maxlength: 300, value: station?.name ?? found?.name ?? '' });
  const url = h('input.field', { type: 'text', value: station?.streamUrl ?? found?.streamUrl ?? '', placeholder: t('linkHint') });
  const description = h('textarea.field', { maxlength: 300 }, station?.description ?? found?.description?.split(',').slice(0, 4).join(', ') ?? '');
  const picture = h('div');
  const emoji = EMOJI.map((e) => h('button', { type: 'button', 'aria-label': e, onclick: () => setIcon(e) }, e));
  const setIcon = (value) => { icon = value; picture.replaceChildren(stationIcon({ icon }, 60)); emoji.forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === icon))); };
  setIcon(icon);
  const loadIcon = async (address) => { if (address && !icon) { const loaded = await host.call('fetchIcon', address); if (loaded && !icon) setIcon(loaded); } };
  loadIcon(found?.favicon);
  const optional = (text) => h('span', {}, text, ' ', h('small', {}, `(${t('optional')})`));
  const result = await app.dialog(station ? t('editStation') : t('newStation'), [
    h('label', {}, t('address'), url), h('label', {}, optional(t('name')), name), h('label', {}, optional(t('description')), description),
    h('div', {}, t('icon'), h('div.icon-pick', { style: { 'margin-top': '4px' } }, picture, h('div', {}, h('div.emoji', {}, emoji), h('div.buttons', { style: { 'margin-top': '6px' } },
      button(t('chooseImage'), async () => { const picked = await host.call('pickIcon'); if (picked === 'bad') app.toast(t('badImage')); else if (picked) setIcon(picked); }), button(t('removeIcon'), () => setIcon(null)))))),
  ], t('save'), async (report) => {
    let address = url.value.trim();
    // A new address may be a website, so it goes through the same search as a pasted link.
    if (address !== station?.streamUrl && address !== known?.streamUrl) {
      if (!address) return { error: t('form_invalidUrl') };
      const resolved = await app.resolveLink(address, report);
      if (!resolved) return null;
      known = resolved;
      address = url.value = resolved.streamUrl;
      if (!name.value.trim() && resolved.name) name.value = resolved.name;
      await loadIcon(resolved.favicon);
    }
    const saved = await host.call('saveStation', { id: station?.id ?? null, name: name.value, streamUrl: address, description: description.value, icon, isHls: known?.isHls ?? false, uuid: known?.uuid ?? null, homepage: known?.homepage ?? null });
    return saved.error ? { error: { invalidUrl: t('form_invalidUrl'), nameTaken: t('form_nameTaken'), urlTaken: t('form_urlTaken'), gone: t('form_gone') }[saved.error] } : saved.station;
  });
  if (result) app.toast(`${t('stationSaved')}: ${result.name}`, t('play'), () => app.play(app.station(result.id) ?? result));
  return result;
};

// ---------------------------------------------------------------- Sleep timer and alarm

app.setSleep = (minutes, quiet = false) => {
  app.sleep = minutes ? { minutes, until: Date.now() + minutes * 60_000 } : null;
  app.player.fade = 1;
  app.player.applyVolume();
  if (!quiet) app.toast(minutes ? t('sleepSet', minutes) : t('sleepOff'), null, null, 3000);
  app.tick();
};

app.ring = ({ stationId, time }) => {
  const station = app.station(stationId);
  if (!station) return;
  app.setSleep(null, true);
  app.play(station);
  const alarm = app.alarm = { started: Date.now(), volume: Math.max(app.player.volume, 0.5) };
  app.player.fade = 0;
  app.player.setVolume(alarm.volume, false);
  alarm.toast = app.toast(`${t('alarmRinging', time)}: ${station.name}`, t('stopAlarm'), () => { app.endAlarm(); app.player.stop(); }, 0);
  alarm.toast.append(h('button', { type: 'button', onclick: () => app.endAlarm() }, t('keepListening')));
};

app.endAlarm = () => {
  if (!app.alarm) return;
  app.alarm.toast.remove();
  app.alarm.tone?.stop();
  app.alarm = null;
  app.player.fade = 1;
  const { volume, muted } = app.state.settings;
  app.player.setVolume(volume, muted);
};

/** An alarm must be heard, so a tone sounds when the station does not start in time. */
function alarmTone() {
  const { context } = app.player;
  const tone = context.createOscillator();
  const gain = context.createGain();
  tone.type = 'triangle';
  tone.frequency.value = 880;
  gain.gain.value = 0;
  for (let i = 0; i < 1200; i++) { gain.gain.setValueAtTime(i % 4 < 2 ? 0.35 : 0, context.currentTime + i * 0.25); }
  tone.connect(gain).connect(context.destination);
  tone.start();
  tone.stop(context.currentTime + 300);
  return tone;
}

/** Runs four times a second: clocks, fading and the position slider. */
app.tick = () => {
  const { player, alarm, sleep } = app;
  if (sleep) {
    const left = sleep.until - Date.now();
    if (left <= 0) { app.setSleep(null, true); player.stop(); } else if (left < FADE_MS) { player.fade = left / FADE_MS; player.applyVolume(); }
  }
  if (alarm) {
    if (player.state === 'playing') {
      alarm.playing ??= Date.now();
      alarm.tone?.stop();
      alarm.tone = null;
      player.fade = Math.min(1, 0.1 + (Date.now() - alarm.playing) / ALARM_RISE_MS);
      player.applyVolume();
    } else if (!alarm.playing && !alarm.tone && (player.state === 'failed' || Date.now() - alarm.started > ALARM_BACKUP_MS)) {
      alarm.tone = alarmTone();
      app.toast(t('alarmBackup'));
    }
  }
  $('sleep-label').textContent = app.sleep ? clockTime(app.sleep.until - Date.now()) : t('sleepTimer');
  app.screens.alarms?.updateSleep();
  app.updateTime();
};

// ---------------------------------------------------------------- Transport

let dragging = false;
let lastTitle = null;

app.updateTime = () => {
  const { player } = app;
  const { start, end, position, rewindable } = player;
  const seek = $('seek');
  seek.disabled = !rewindable;
  if (!dragging) {
    const share = rewindable && !player.isLive ? Math.max(0, Math.min(1, (position - start) / Math.max(1, end - start))) : 1;
    seek.value = Math.round(share * 1000);
    seek.style.setProperty('--at', `${(rewindable ? share : player.active ? 1 : 0) * 100}%`);
  }
  $('seek-start').textContent = rewindable ? `−${clockTime(end - start)}` : '';
  const late = rewindable && !player.isLive;
  $('go-live').classList.toggle('off', late || !player.active);
  $('go-live').disabled = !player.active;
  $('status-time').textContent = late ? `−${clockTime(player.behind)}` : player.active && app.playingSince ? clockTime(Date.now() - app.playingSince) : '';
  seek.setAttribute('aria-valuetext', late ? t('behindLive', clockTime(player.behind)) : t('live'));
  if (player.title !== lastTitle) { lastTitle = player.title; app.updatePlayer(); }
};

app.updatePlayer = () => {
  const { player } = app;
  const { station, state } = player;
  if (station && !['idle', 'failed'].includes(state)) app.playingSince ??= Date.now(); else app.playingSince = null;
  const title = player.active ? player.title : null;
  const running = player.active && state !== 'paused';
  for (const b of document.querySelectorAll('[data-toggle]')) { b.replaceChildren(glyph(running ? 'pause' : 'play')); b.title = running ? t('pause') : t('play'); b.setAttribute('aria-label', b.title); b.disabled = !station && !app.state.stations.length; }
  for (const b of document.querySelectorAll('[data-mute]')) { b.replaceChildren(glyph(player.muted ? 'muted' : 'volume')); b.title = player.muted ? t('unmute') : t('mute'); b.setAttribute('aria-label', b.title); }
  for (const b of document.querySelectorAll('[data-action="stop"]')) b.disabled = state === 'idle';
  $('status-icon').replaceChildren(glyph(state === 'paused' ? 'pause' : running ? 'play' : 'stop'));
  $('status-station').textContent = station ? t('station', station.name) : t('ready');
  $('status-state').textContent = station ? app.stateText() : '';
  $('quick').firstElementChild.textContent = station?.name ?? t('myStations');
  $('compact-icon').replaceChildren(stationIcon(station, 38));
  $('compact-station').textContent = station?.name ?? 'Radio XP';
  $('compact-title').textContent = title ?? (station ? app.stateText() : t('chooseStation'));
  $('compact-state').textContent = running && player.isLive ? t('live') : '';
  $('window-title').textContent = title && station ? `${title} – ${station.name}` : 'Radio XP';
  document.title = $('window-title').textContent;
  app.viz.setActive(state === 'playing');
  const logo = iconUrl(station?.icon) ?? station?.icon ?? '📻';
  if (logo !== app.logo) {
    app.logo = logo;
    if (/^http/.test(logo)) { const image = new Image(); image.onload = () => app.viz.setLogo(image); image.src = logo; } else app.viz.setLogo(logo);
  }
  app.screens.now?.updatePlayer();
  app.screens.library?.updatePlayer();
  const now = app.screens.now?.list;
  for (const b of now?.children ?? []) b.removeAttribute('aria-current');
  now?.children[app.state.stations.findIndex((s) => s.id === station?.id)]?.setAttribute('aria-current', 'true');
  mediaSession(title);
  host.call('playerInfo', { state: running ? (state === 'playing' ? 'playing' : 'connecting') : state === 'paused' ? 'paused' : 'idle', title: station && player.active ? [station.name, title].filter(Boolean).join(': ') : '', labels: { open: t('openApp'), play: t('play'), pause: t('pause'), stop: t('stop'), previous: t('previous'), next: t('next'), exit: t('exit'), trayHint: t('trayHint') } });
};

/** What Windows shows next to its volume control, and the keyboard media keys. */
function mediaSession(title) {
  const { player } = app;
  const session = navigator.mediaSession;
  const on = app.state.settings.mediaKeys;
  session.playbackState = !player.active ? 'none' : player.state === 'paused' ? 'paused' : 'playing';
  const url = iconUrl(player.station?.icon);
  session.metadata = player.station ? new MediaMetadata({ title: title ?? player.station.name, artist: title ? player.station.name : 'Radio XP', artwork: url ? [{ src: url }] : [] }) : null;
  const handlers = { play: () => player.toggle(), pause: () => player.pause(), stop: () => player.stop(), previoustrack: () => app.step(-1), nexttrack: () => app.step(1) };
  // Without its own handler Chromium would still react, so an empty one switches the keys off.
  for (const [name, run] of Object.entries(handlers)) session.setActionHandler(name, on ? run : () => {});
}

const setVolume = (volume, muted = false) => { app.player.setVolume(volume, muted); showVolume(); app.updatePlayer(); clearTimeout(setVolume.timer); setVolume.timer = setTimeout(() => app.set({ volume, muted }), 300); };
function showVolume() { for (const id of ['volume', 'compact-volume']) $(id).value = Math.round(app.player.volume * 100); }

app.actions = {
  minimize: () => host.call('window', 'minimize'),
  maximize: () => host.call('window', 'maximize'),
  close: () => host.call('window', 'close'),
  toggle: () => {
    app.endAlarm();
    if (app.player.station) app.player.toggle();
    else { const s = app.station(app.state.settings.lastStation) ?? app.state.stations[0]; if (s) app.play(s); }
  },
  stop: () => { app.endAlarm(); app.player.stop(); },
  previous: () => app.step(-1),
  next: () => app.step(1),
  goLive: () => app.player.goLive(),
  mute: () => setVolume(app.player.volume, !app.player.muted),
  louder: () => setVolume(Math.min(1, app.player.volume + 0.05)),
  quieter: () => setVolume(Math.max(0, app.player.volume - 0.05)),
  back: () => app.player.seek(app.player.position - 10_000),
  forward: () => app.player.seek(app.player.position + 10_000),
  copyTitle: () => copy(app.player.title),
  compact: () => {
    app.compact = !app.compact;
    app.closePopup();
    document.body.classList.toggle('compact', app.compact);
    host.call('setCompact', app.compact);
    app.updatePlayer();
  },
  clipItems: () => CLIP_MINUTES.map((m) => [t('lastMinutes', m), () => app.saveClip(m), { disabled: !app.player.canClip }]),
  clipMenu: (from) => { if (app.player.canClip) app.popup(from, [...app.actions.clipItems(), null, [t('openClips'), () => host.call('openClips')]]); else app.toast(t('clipUnsupported')); },
  sleepItems: () => [...SLEEP_MINUTES.map((m) => [t('minutes', m), () => app.setSleep(m), { checked: app.sleep?.minutes === m }]), [t('off'), () => app.setSleep(null), { checked: !app.sleep }]],
  sleepMenu: (from) => app.popup(from, app.actions.sleepItems()),
  visualization: (by) => { const at = VISUALIZATIONS.indexOf(app.state.settings.visualization); app.set({ visualization: VISUALIZATIONS[(at + by + VISUALIZATIONS.length) % VISUALIZATIONS.length] }); },
  fullScreen: async () => {
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    app.show('now');
    await app.screens.now.stage.requestFullscreen().catch(() => {});
  },
  async importStations() {
    const result = await host.call('importStations');
    if (result) app.toast(result.error ? t('importFailed') : t('importDone', result.imported, result.skipped, result.failed));
  },
  async exportStations() {
    if (!app.state.stations.length) app.toast(t('noStations'));
    else if (await host.call('exportStations')) app.toast(t('exportDone'));
  },
  restoreCurated: async () => app.toast(t('restored', await host.call('restoreCurated'))),
  async checkUpdates() {
    const { latest, url, error } = await host.call('checkUpdate');
    if (latest) app.toast(t('updateAvailable', latest), t('download'), () => host.call('open', url), 15_000);
    else app.toast(error ? t('updateFailed') : t('upToDate'));
  },
  about: () => app.dialog(t('about'), [h('p', {}, t('aboutText', app.version))], t('ok'), app.dialog.info),
};

app.saveClip = async (minutes) => {
  const file = await host.call('saveClip', minutes, app.player.position).catch(() => null);
  if (file) app.toast(`${t('clipSaved')}: ${file.split(/[\\/]/).pop()}`, t('showInFolder'), () => host.call('showFile', file), 8000);
  else app.toast(t('clipFailed'));
};

// ---------------------------------------------------------------- Window

app.show = (name) => {
  if (app.compact) app.actions.compact();
  app.current = name;
  $('content').replaceChildren(app.screens[name].element);
  for (const b of $('tabs').children) {
    const on = b.dataset.tab === name;
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    b.lastElementChild.hidden = !on;
  }
  app.screens[name].shown?.();
};

const MENUS = () => {
  const { actions: a, player } = app;
  const { settings } = app.state;
  return [
    [t('file'), [[t('addStation'), () => app.editStation(null), { key: 'Ctrl+N' }], null, [t('importStations'), a.importStations, { key: 'Ctrl+O' }], [t('exportStations'), a.exportStations, { key: 'Ctrl+S' }], [t('openClips'), () => host.call('openClips')], null, [t('close'), a.close, { key: 'Ctrl+W' }], [t('exit'), () => host.call('window', 'exit'), { key: 'Ctrl+Q' }]]],
    [t('view'), [...TABS.map(([name, key], i) => [t(key), () => app.show(name), { key: `Ctrl+${i + 1}`, checked: app.current === name }]), null, [t('compactPlayer'), a.compact, { key: 'Ctrl+M' }], [t('fullScreen'), a.fullScreen, { key: 'F11' }], ...(app.canStayOnTop ? [[t('alwaysOnTop'), () => app.set({ alwaysOnTop: !settings.alwaysOnTop }), { checked: settings.alwaysOnTop }]] : [])]],
    [t('playMenu'), [[player.active && player.state !== 'paused' ? t('pause') : t('play'), a.toggle, { key: 'Space' }], [t('stop'), a.stop, { key: 'Ctrl+.', disabled: player.state === 'idle' }], [t('previous'), a.previous, { key: 'Ctrl+←' }], [t('next'), a.next, { key: 'Ctrl+→' }], null,
      [t('rewind10'), a.back, { key: '←', disabled: !player.rewindable }], [t('forward10'), a.forward, { key: '→', disabled: !player.rewindable }], [t('goLive'), a.goLive, { key: 'Ctrl+L', disabled: !player.rewindable }], null,
      [t('volumeUp'), a.louder, { key: '+' }], [t('volumeDown'), a.quieter, { key: '−' }], [player.muted ? t('unmute') : t('mute'), a.mute, { key: 'M' }], null, [t('copyTitle'), a.copyTitle, { key: 'Ctrl+T', disabled: !player.title }]]],
    [t('tools'), [...a.clipItems().map(([label, ...rest]) => [`${t('saveClip')}: ${label}`, ...rest]), null, ...a.sleepItems().map(([label, ...rest]) => [`${t('sleepTimer')}: ${label}`, ...rest]), null, [t('settings'), () => app.show('settings')]]],
    [t('help'), [[t('projectPage'), () => host.call('openProject')], [t('checkUpdates'), a.checkUpdates], null, [t('about'), a.about]]],
  ];
};

/** Draws the curved frame to fit the window. */
function drawFrame() {
  const { clientWidth: w, clientHeight: H } = $('body');
  if (!w) return;
  const b = H - 100;
  const corner = w - 380;
  const stop = (offset, name) => `<stop offset="${offset}" style="stop-color:var(--${name})"/>`;
  const down = 'x1="0" y1="0" x2="0" y2="1"';
  $('frame').setAttribute('viewBox', `0 0 ${w} ${H}`);
  $('frame').innerHTML = `<defs><linearGradient id="f1" ${down}>${stop(0, 'frame1')}${stop(0.12, 'frame2')}${stop(1, 'frame2')}</linearGradient><linearGradient id="f2" ${down}>${stop(0, 'metal1')}${stop(1, 'metal2')}</linearGradient><linearGradient id="f3" ${down}>${stop(0, 'frame1')}${stop(1, 'frame3')}</linearGradient></defs>
<g stroke="none"><path d="M0 0H${w}V${H}H0Z" fill="url(#f1)"/><path d="M${corner} 38c30 0 28-33 60-33H${w}V38Z" fill="url(#f2)"/><path d="M0 ${H}V${b - 68}C40 ${b - 3} 80 ${b} 140 ${b}H${w}V${H}Z" fill="url(#f2)"/><path d="M516 ${H}c52 0 40-60 92-60H${w}V${H}Z" fill="url(#f3)"/></g>
<g style="stroke:var(--metal1)"><path d="M0 2H${w}" stroke-width="3" opacity=".6"/><path d="M0 12H${corner - 30}C${corner} 12 ${corner + 5} 5 ${corner + 20} 2" opacity=".55"/><path d="M516 ${H}c52 0 40-60 92-60H${w}"/></g>
<path d="M0 ${b - 68}C40 ${b - 3} 80 ${b} 140 ${b}H${w}" style="stroke:var(--frame3)" stroke-width="1.5"/>`;
}

/** Fills in everything that depends on the language. */
function buildTexts() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const e of document.querySelectorAll('[data-title]')) { e.title = t(e.dataset.title); e.setAttribute('aria-label', e.title); }
  $('menubar').replaceChildren(...MENUS().map(([label], i) => h('button', {
    type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => app.popup(e.currentTarget, MENUS()[i][1]),
    onpointerenter: (e) => { const { owner, hidden } = $('popup'); if (!hidden && owner !== e.currentTarget && owner?.parentElement === $('menubar')) app.popup(e.currentTarget, MENUS()[i][1]); },
  }, label)));
  $('tabs').replaceChildren(...TABS.map(([name, key]) => h('button', { type: 'button', 'data-tab': name, onclick: () => app.show(name) }, h('span', {}, t(key)), glyph('right'))));
  for (const [name] of TABS) app.screens[name]?.build();
}

function applySettings(before) {
  const { settings } = app.state;
  if (before?.skin !== settings.skin) {
    document.documentElement.dataset.skin = settings.skin;
    const css = getComputedStyle(document.documentElement);
    app.viz.setColors([1, 2, 3].map((n) => css.getPropertyValue(`--viz${n}`).trim()));
    if (before) app.screens.skins.chosen = settings.skin;
  }
  if (before?.visualization !== settings.visualization) app.viz.setKind(settings.visualization);
  app.player.bufferMb = settings.bufferMb;
  if (before && before.language !== settings.language) { setLanguage(settings.language, app.locale); buildTexts(); app.show(app.current); }
}

function shortcuts(e) {
  const popup = $('popup');
  if (e.key === 'Escape') { app.closePopup(); return; }
  if (document.querySelector('dialog[open]')) return;
  if (!popup.hidden && popup.owner?.parentElement === $('menubar') && /^Arrow(Left|Right)$/.test(e.key)) {
    const next = e.key === 'ArrowRight' ? popup.owner.nextElementSibling ?? $('menubar').firstChild : popup.owner.previousElementSibling ?? $('menubar').lastChild;
    e.preventDefault();
    next.click();
    return;
  }
  const a = app.actions;
  const { target } = e;
  if (e.ctrlKey && !e.altKey) {
    const tab = TABS[Number(e.key) - 1];
    const run = tab ? () => app.show(tab[0]) : { n: () => app.editStation(null), o: a.importStations, s: a.exportStations, w: a.close, q: () => host.call('window', 'exit'), m: a.compact, l: a.goLive, t: () => { if (app.player.title) a.copyTitle(); }, '.': a.stop }[e.key.toLowerCase()];
    const arrows = target.matches('input:not([type="range"]), textarea') ? null : { ArrowLeft: a.previous, ArrowRight: a.next }[e.key];
    if (run || arrows) { e.preventDefault(); (run ?? arrows)(); }
    return;
  }
  if (e.altKey) return;
  if (e.key === 'F11') { e.preventDefault(); a.fullScreen(); return; }
  if (target.matches('input, textarea, select') || !popup.hidden) return;
  if (e.key === ' ' && target.closest('button')) return;
  const run = { ' ': a.toggle, ArrowLeft: a.back, ArrowRight: a.forward, '+': a.louder, '=': a.louder, '-': a.quieter, m: a.mute, M: a.mute }[e.key];
  if (run) { e.preventDefault(); run(); }
}

async function begin() {
  const start = await host.call('init');
  Object.assign(app, { base: start.base, version: start.version, locale: start.locale, clipFolder: start.clipFolder, startWithWindows: start.startWithWindows, platform: start.platform, canLocate: start.canLocate, canStayOnTop: start.canStayOnTop });
  app.state = { stations: start.stations, alarms: start.alarms, settings: start.settings };
  setLanguage(start.settings.language, start.locale, start.platform);
  app.player = new Player(start.base);
  app.player.volume = start.settings.volume;
  app.player.muted = start.settings.muted;
  document.documentElement.dataset.skin = start.settings.skin;
  app.screens.now = new NowScreen();
  app.viz = new Visualizer(app.screens.now.canvas, app.player.analyser);
  for (const [name, , Screen] of TABS) app.screens[name] ??= new Screen();
  applySettings(null);

  for (const e of document.querySelectorAll('[data-icon]')) e.replaceChildren(glyph(e.dataset.icon));
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-action]'); if (b) app.actions[b.dataset.action](b); });
  document.addEventListener('pointerdown', (e) => { const popup = $('popup'); if (!popup.contains(e.target) && !popup.owner?.contains(e.target)) app.closePopup(); });
  document.addEventListener('keydown', shortcuts);
  addEventListener('blur', app.closePopup);
  new ResizeObserver(drawFrame).observe($('body'));
  $('quick').onclick = () => app.popup($('quick'), app.state.stations.length ? app.state.stations.map((s) => [s.name, () => app.play(s), { checked: s.id === app.player.station?.id }]) : [[t('noStations'), () => app.show('discover')]]);
  const seek = $('seek');
  seek.oninput = () => { dragging = true; seek.style.setProperty('--at', `${seek.value / 10}%`); };
  seek.onchange = () => {
    dragging = false;
    const { start: from, end } = app.player;
    if (seek.value >= 995) app.player.goLive(); else app.player.seek(from + (seek.value / 1000) * (end - from));
  };
  for (const id of ['volume', 'compact-volume']) $(id).oninput = (e) => setVolume(e.target.value / 100);
  buildTexts();
  showVolume();
  app.show('now');
  app.player.addEventListener('change', app.updatePlayer);
  app.updatePlayer();
  setInterval(app.tick, 250);
  app.tick();

  host.on('state', (state) => {
    const before = app.state.settings;
    app.state = state;
    const { station } = app.player;
    if (station) app.player.station = app.station(station.id) ?? (app.player.active ? station : null);
    applySettings(before);
    for (const [name] of TABS) app.screens[name].update();
    app.updatePlayer();
  });
  host.on('stage', (stage) => app.onStage?.(stage));
  host.on('command', (name, value) => {
    if (name === 'alarm') app.ring(value); else if (name === 'taskFailed') app.toast(t('taskFailed'), null, null, 12_000); else app.actions[name]?.();
  });

  const { launch, launchStation, lastStation } = start.settings;
  const first = launch === 'off' || start.alarmStart ? null : app.station(launch === 'last' ? lastStation : launchStation);
  if (first) app.play(first);
  host.call('ready');
  document.body.dataset.ready = 'true';
}
begin();

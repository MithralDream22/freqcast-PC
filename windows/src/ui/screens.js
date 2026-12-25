'use strict';
/* global host, t, language, app, VISUALIZATIONS */
// The six screens. Each one builds its element once, then `update()` brings it up to date.

/** Builds an element: `h('button.btn', { onclick }, 'text', child)`. */
function h(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const element = document.createElement(tag || 'div');
  if (classes.length) element.className = classes.join(' ');
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'style') for (const [k, v] of Object.entries(value)) element.style.setProperty(k, v);
    else if (key.startsWith('on') || ['value', 'checked', 'disabled', 'hidden', 'draggable', 'selected'].includes(key)) element[key] = value;
    else element.setAttribute(key, value === true ? 'true' : value);
  }
  element.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return element;
}

const ICONS = {
  play: '<path class="solid" d="M5 3l8 5-8 5z"/>',
  pause: '<path d="M5.5 3.500v9M10.500 3.500v9" stroke-width="2.600"/>',
  stop: '<path class="solid" d="M4.500 4.500h7v7h-7z"/>',
  previous: '<path class="solid" d="M12 4L7 8l5 4z"/><path d="M4.500 4v8"/>',
  next: '<path class="solid" d="M4 4l5 4-5 4z"/><path d="M11.500 4v8"/>',
  volume: '<path class="solid" d="M2 6h3l4-3v10L5 10H2z"/><path d="M11.500 5.500c1.300 1.500 1.300 3.500 0 5"/>',
  muted: '<path class="solid" d="M2 6h3l4-3v10L5 10H2z"/><path d="M11 6l4 4M15 6l-4 4"/>',
  clip: '<circle cx="4" cy="4.500" r="2"/><circle cx="4" cy="11.500" r="2"/><path d="M5.800 5.600L14 11.500M5.800 10.400L14 4.500"/>',
  moon: '<path d="M12.500 10A5.500 5.500 0 016 3.500a5.500 5.500 0 106.500 6.500z"/>',
  mini: '<path d="M2 3h12v10H2z"/><path class="solid" d="M8 9h4v2H8z"/>',
  full: '<path d="M2.500 6V2.500H6M10 2.500h3.500V6M13.500 10v3.500H10M6 13.500H2.500V10"/>',
  left: '<path class="solid" d="M10 4L5 8l5 4z"/>',
  right: '<path class="solid" d="M6 4l5 4-5 4z"/>',
};
function glyph(name) {
  const holder = document.createElement('template');
  holder.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
  return holder.content.firstChild;
}

const iconUrl = (icon) => (/^(curated|file):/.test(icon ?? '') ? `${app.base}/icon/${encodeURIComponent(icon)}` : null);
function stationIcon(station, size) {
  const url = iconUrl(station?.icon);
  const dark = station?.icon === 'curated:curated_krtd.png';
  return h(`span.icon${dark ? '.dark' : ''}`, { style: { '--size': `${size}px` }, 'aria-hidden': true }, url ? h('img', { src: url, alt: '', draggable: false }) : station?.icon || '📻');
}

const pad = (n) => String(n).padStart(2, '0');
function clockTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}
const button = (label, onclick, { main, pressed, ...props } = {}) => h(`button.btn${main ? '.main' : ''}`, { type: 'button', onclick, 'aria-pressed': pressed === undefined ? undefined : String(pressed), ...props }, label);

// ---------------------------------------------------------------- Now playing

class NowScreen {
  constructor() {
    this.canvas = h('canvas');
    this.message = h('div', { id: 'viz-message', hidden: true });
    this.stage = h('div', { id: 'viz', ondblclick: () => app.actions.fullScreen() }, this.canvas, this.message);
    this.element = h('div.now');
    this.build();
  }

  build() {
    this.station = h('div', { id: 'now-station' });
    this.title = h('div', { id: 'now-title' });
    this.kind = h('span');
    this.head = h('button.now-head', { type: 'button', onclick: () => host.call('open', app.player.station?.homepage) });
    this.art = h('div.now-art');
    this.artKey = null;
    this.list = h('div.now-list');
    this.count = h('span');
    this.format = h('span');
    const small = (icon, title, onclick) => h('button', { type: 'button', title, 'aria-label': title, onclick }, glyph(icon));
    this.element.replaceChildren(
      h('div.now-main', {}, h('div.now-text', {}, this.station, this.title), this.stage, h('div.viz-bar', {},
        small('left', t('previousViz'), () => app.actions.visualization(-1)), small('right', t('nextViz'), () => app.actions.visualization(1)),
        this.kind, small('full', t('fullScreen'), () => app.actions.fullScreen()))),
      h('div.now-side', {}, this.head, this.art, this.list, h('div.now-foot', {}, this.count, this.format)),
    );
    this.update();
    this.updatePlayer();
  }

  update() {
    const { stations, settings } = app.state;
    const viz = { starburst: t('vizStarburst'), bars: t('vizBars'), scope: t('vizScope'), logo: t('vizLogo') };
    this.kind.textContent = t('visualization', viz[settings.visualization]);
    this.count.textContent = t('stationCount', stations.length);
    const scroll = this.list.scrollTop;
    this.list.replaceChildren(...stations.map((s) => h('button', { type: 'button', 'aria-current': s.id === app.player.station?.id && 'true', onclick: () => app.play(s), oncontextmenu: (e) => app.stationMenu(e, s) }, stationIcon(s, 16), h('span', {}, s.name))));
    this.list.scrollTop = scroll;
  }

  updatePlayer() {
    const { player } = app;
    const { station } = player;
    this.station.textContent = station ? [station.name, station.description].filter(Boolean).join(' · ') : 'Radio XP';
    this.title.textContent = (station && player.active && player.title) || (!station ? t('chooseStation') : player.state === 'failed' ? '' : app.stateText());
    this.title.title = this.title.textContent;
    this.head.textContent = station?.homepage ? t('visitWebsite') : t('stationInfo');
    this.head.disabled = !station?.homepage;
    const key = `${station?.id}/${station?.icon}/${station?.name}`;
    if (key !== this.artKey) { this.artKey = key; this.art.replaceChildren(stationIcon(station, 124), h('span', {}, station?.name ?? '')); }
    const { recorder } = player;
    this.format.textContent = !player.active ? '' : player.hls ? 'HLS' : recorder?.format && recorder.format !== 'raw' ? `${recorder.format.toUpperCase()} · ${recorder.kbps} kbps` : '';
    this.message.hidden = player.state !== 'failed';
    this.message.textContent = player.state === 'failed' ? app.errorText() : '';
  }
}

// ---------------------------------------------------------------- Library

class LibraryScreen {
  constructor() {
    this.filter = 'all';
    this.query = '';
    this.selected = null;
    this.element = h('div.page');
    this.build();
  }

  build() {
    this.search = h('input.field', { type: 'search', placeholder: t('searchStations'), 'aria-label': t('searchStations'), value: this.query, style: { width: '190px' }, oninput: () => { this.query = this.search.value; this.update(); this.lookOnline(); } });
    const act = (run) => () => { const s = app.station(this.selected); if (s) run(s); else app.toast(t('selectFirst')); };
    this.editButton = button(t('edit'), act((s) => app.editStation(s)));
    this.listButton = button(t('list'), () => app.set({ view: 'list' }), { pressed: true });
    this.gridButton = button(t('grid'), () => app.set({ view: 'grid' }), { pressed: false });
    this.shareButton = button(t('share'), act((s) => app.popup(this.shareButton, app.shareItems(s))), { 'aria-haspopup': 'menu' });
    this.tree = h('nav.tree');
    this.main = h('div.scroll');
    this.element.replaceChildren(
      h('div.bar.top', {}, button(t('addStation'), () => app.editStation(null), { main: true }), this.editButton, button(t('delete'), act((s) => app.removeStation(s))), this.shareButton,
        h('div.grow'), this.listButton, this.gridButton, this.search),
      h('div.split', {}, this.tree, h('div.page.grow', { style: { 'min-width': '0' } }, this.main, h('div.foot', {}, t('libraryHint')))),
    );
    this.update();
  }

  words(station) { return station.curated || station.description ? (station.description ?? '').split(/[,·;/]/).map((w) => w.trim()).filter((w) => w.length > 1 && w.length < 24) : []; }

  visible() {
    const query = this.query.trim().toLowerCase();
    return app.state.stations.filter((s) => (this.filter === 'all' || (this.filter === 'curated' && s.curated) || (this.filter === 'mine' && !s.curated)
      || (this.filter.startsWith('#') && this.words(s).some((w) => w.toLowerCase() === this.filter.slice(1))))
      && (!query || `${s.name} ${s.description ?? ''}`.toLowerCase().includes(query)));
  }

  update() {
    const { stations, settings } = app.state;
    const words = new Map();
    for (const s of stations) for (const w of new Set(this.words(s))) { const k = w.toLowerCase(); words.set(k, { label: words.get(k)?.label ?? w, count: (words.get(k)?.count ?? 0) + 1 }); }
    if (this.filter.startsWith('#') && !words.has(this.filter.slice(1))) this.filter = 'all';
    const branch = (id, label, count) => h('button', { type: 'button', 'aria-current': this.filter === id && 'true', onclick: () => { this.filter = id; this.update(); } }, h('span', {}, label), h('span', {}, String(count)));
    const curated = stations.filter((s) => s.curated).length;
    this.tree.replaceChildren(branch('all', t('allStations'), stations.length), branch('curated', t('curatedPicks'), curated), branch('mine', t('addedByMe'), stations.length - curated),
      ...[...words].sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label)).slice(0, 30).map(([k, w]) => branch(`#${k}`, w.label, w.count)));
    const grid = settings.view === 'grid';
    this.listButton.setAttribute('aria-pressed', String(!grid));
    this.gridButton.setAttribute('aria-pressed', String(grid));
    const rows = this.visible();
    const keepFocus = this.main.contains(document.activeElement);
    const scroll = this.main.scrollTop;
    if (!rows.length) this.main.replaceChildren(...this.nothing());
    else if (grid) this.main.replaceChildren(h('div.tiles', { role: 'listbox', 'aria-label': t('library') }, rows.map((s) => this.item('button.tile', s, stationIcon(s, 64), h('span', {}, s.name)))));
    else {
      this.main.replaceChildren(h('div.row.head.stations', {}, h('span'), h('span', {}, t('colStation')), h('span', {}, t('colDescription')), h('span', {}, t('colStatus'))),
        h('div', { role: 'listbox', 'aria-label': t('library') }, rows.map((s) => this.item('div.row.item.stations', s, stationIcon(s, 24), h('b', {}, s.name), h('span', {}, s.description ?? s.streamUrl), h('span', {}, this.status(s))))));
    }
    this.main.scrollTop = scroll;
    if (keepFocus) this.main.querySelector('[aria-selected="true"]')?.focus();
    this.editButton.disabled = Boolean(app.station(this.selected)?.curated);
    this.editButton.title = this.editButton.disabled ? t('curatedReadOnly') : '';
  }

  updatePlayer() {
    const key = `${app.player.station?.id}/${app.player.state}`;
    if (key !== this.playerKey) { this.playerKey = key; this.update(); }
  }

  status(s) { return s.id === app.player.station?.id && app.player.state !== 'idle' ? app.stateText() : s.curated ? t('curated') : ''; }

  item(spec, s, ...children) {
    const { stations } = app.state;
    const element = h(spec, {
      role: 'option', tabindex: 0, 'data-id': s.id, 'aria-selected': String(s.id === this.selected), draggable: this.filter === 'all' && !this.query.trim(),
      onclick: () => this.select(s.id), ondblclick: () => app.play(s), oncontextmenu: (e) => { this.select(s.id); app.stationMenu(e, s); },
      onfocus: () => { if (this.selected !== s.id) this.select(s.id); },
      onkeydown: (e) => {
        const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step && e.altKey) app.moveStation(s, step);
        else if (step) { const all = [...this.main.querySelectorAll('[data-id]')]; all[all.findIndex((x) => Number(x.dataset.id) === s.id) + step]?.focus(); }
        else if (e.key === 'Enter') app.play(s);
        else if (e.key === 'F2' && !s.curated) app.editStation(s);
        else if (e.key === 'Delete') app.removeStation(s);
        else return;
        e.preventDefault();
        e.stopPropagation();
      },
      ondragstart: (e) => { this.dragged = s.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.name); },
      ondragover: (e) => {
        if (!this.dragged || this.dragged === s.id) return;
        e.preventDefault();
        const box = element.getBoundingClientRect();
        this.after = app.state.settings.view === 'grid' ? e.clientX > box.x + box.width / 2 : e.clientY > box.y + box.height / 2;
        element.classList.toggle('drop-after', this.after);
        element.classList.toggle('drop-before', !this.after);
      },
      ondragleave: () => element.classList.remove('drop-after', 'drop-before'),
      ondrop: (e) => {
        e.preventDefault();
        const ids = stations.map((x) => x.id).filter((id) => id !== this.dragged);
        ids.splice(ids.indexOf(s.id) + (this.after ? 1 : 0), 0, this.dragged);
        host.call('reorder', ids);
      },
      ondragend: () => { this.dragged = null; this.update(); },
    }, ...children);
    return element;
  }

  select(id) {
    this.selected = id;
    for (const e of this.main.querySelectorAll('[data-id]')) e.setAttribute('aria-selected', String(Number(e.dataset.id) === id));
    this.editButton.disabled = Boolean(app.station(id)?.curated);
    this.editButton.title = this.editButton.disabled ? t('curatedReadOnly') : '';
  }

  nothing() {
    if (!app.state.stations.length) return [h('div.empty', {}, t('noStations'), h('div.buttons', {}, button(t('discover'), () => app.show('discover'), { main: true }), button(t('restoreCurated'), app.actions.restoreCurated)))];
    const online = this.online?.query === this.query.trim() ? this.online : null;
    return [h('div.empty', {}, t('noMatches')), ...(online?.rows.length ? [h('div.bar', {}, h('b', {}, t('foundInDirectory'))), resultTable(online.rows)] : [])];
  }

  /** When nothing saved matches, the directory is searched as well (ADR-0030). */
  lookOnline() {
    clearTimeout(this.timer);
    const query = this.query.trim();
    if (query.length < 2 || this.visible().length) return;
    this.timer = setTimeout(async () => {
      const rows = await host.call('search', query, 'name').catch(() => []);
      if (query === this.query.trim()) { this.online = { query, rows }; this.update(); }
    }, 400);
  }
}

// ---------------------------------------------------------------- Discover

const GENRES = [['pop', 'genre_pop'], ['rock', 'genre_rock'], ['jazz', 'genre_jazz'], ['news', 'genre_news'], ['talk', 'genre_talk'], ['classical', 'genre_classical'], ['electronic', 'genre_electronic'], ['dance', 'genre_dance'], ['hip hop', 'genre_hiphop'], ['oldies', 'genre_oldies']];
const GERMAN_GENRES = [['schlager', 'Schlager'], ['volksmusik', 'Volksmusik']];
const COUNTRIES = ['RU', 'BY', 'US', 'ES', 'DE', 'FR', 'IT', 'GB', 'PL', 'CN'];
const german = () => language() === 'de';
const REGION_CODES = Array.from({ length: 676 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)))
  .filter((code) => Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`); // Leaves out countries that no longer exist, such as DD.
/** The code of a country or language typed in the reader's own words, or in English. */
function codeOf(query, codes, nameOf) {
  const wanted = query.trim().toLowerCase();
  const names = codes.map((code) => [code, [nameOf(code), nameOf(code, 'en')].map((n) => n.toLowerCase())]).filter(([code, [name]]) => name !== code.toLowerCase());
  return (names.find(([, both]) => both.includes(wanted)) ?? names.find(([, both]) => wanted.length > 2 && both.some((n) => n.startsWith(wanted))))?.[0];
}
const SEARCH_LANGUAGES = ['ru', 'en', 'es', 'de', 'fr', 'it', 'pt', 'pl', 'zh'];
const languageName = (code, lang = language()) => new Intl.DisplayNames([lang], { type: 'language' }).of(code);
const countryName = (code, lang = language()) => { try { return new Intl.DisplayNames([lang], { type: 'region' }).of(code); } catch { return code; } };

function resultTable(rows) {
  const row = (s) => {
    const have = app.state.stations.find((x) => x.streamUrl === s.url);
    const place = s.distanceKm !== null ? t('km', s.distanceKm.toLocaleString(language(), { maximumFractionDigits: 1 })) : s.countryCode ? countryName(s.countryCode) : s.country;
    const add = have ? h('span', { style: { 'align-self': 'center' } }, t('added')) : button(t('add'), async (e) => { e.target.disabled = true; const id = await host.call('addListing', s); if (!id) app.toast(t('form_urlTaken')); }, { main: true });
    return h('div.row.item.results.actions-cell', { 'data-uuid': s.uuid },
      h('b', { title: s.name }, s.name, s.sslError && h('span', { title: t('sslWarning') }, ' ⚠')), h('span', { title: place }, place), h('span', { title: s.tags }, s.tags.replaceAll(',', ', ')),
      h('span', {}, [s.bitrate ? `${s.bitrate} kbps` : '', s.codec !== 'UNKNOWN' && s.codec].filter(Boolean).join(' ')),
      h('div.cell-actions', {}, /^https?:/.test(s.homepage) && button(t('website'), () => host.call('open', s.homepage)), add));
  };
  return h('div', {}, h('div.row.head.results', {}, ...['colStation', 'colCountry', 'colGenre', 'colFormat'].map((k) => h('span', {}, t(k))), h('span')), h('div', {}, rows.map(row)));
}

class DiscoverScreen {
  constructor() {
    this.by = 'name';
    this.query = '';
    this.link = '';
    this.element = h('div.page');
    this.build();
  }

  build() {
    this.linkField = h('input.field', { type: 'text', placeholder: t('linkHint'), 'aria-label': t('addFromLink'), value: this.link, oninput: () => { this.link = this.linkField.value; } });
    this.findButton = h('button.btn.main', { type: 'submit' }, t('findStream'));
    this.stage = h('div.bar', { role: 'status', hidden: true });
    this.field = h('input.field', { type: 'search', oninput: () => { this.query = this.field.value; this.typed(); }, onkeydown: (e) => { if (e.key === 'Enter') this.search(); if (e.key === 'ArrowDown') this.suggestions.querySelector('button')?.focus(); } });
    this.suggestions = h('div.menu', { hidden: true });
    this.modes = ['name', 'tag', 'country', 'language'].map((by) => button(t(`by_${by}`), () => { const back = this.by === 'nearby'; this.by = by; this.query = ''; this.setMode(); this.field.focus(); if (back) this.popular(); }, { 'data-by': by, pressed: false }));
    this.near = button(t('nearMe'), () => this.nearby(), { pressed: false });
    this.chips = h('div.bar');
    this.heading = h('div.bar', { style: { 'min-height': '32px' } });
    this.results = h('div.scroll');
    this.element.replaceChildren(
      h('form.bar.top', { onsubmit: (e) => { e.preventDefault(); this.find(); } }, h('b', {}, t('addFromLink')), h('div.suggest', {}, this.linkField), this.findButton),
      this.stage,
      h('div.bar', {}, h('b', {}, t('searchDirectory')), h('div.suggest', { onfocusout: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) this.suggestions.hidden = true; } }, this.field, this.suggestions), ...this.modes, app.canLocate && this.near),
      this.chips, this.heading, this.results,
    );
    this.setMode();
    if (this.rows) this.showRows(this.rows, this.title());
  }

  setMode() {
    this.field.value = this.query;
    this.field.disabled = false;
    this.field.placeholder = this.by === 'nearby' ? t('hint_name') : t(`hint_${this.by}`);
    this.field.setAttribute('aria-label', this.field.placeholder);
    this.modes.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.by === this.by)));
    this.near.setAttribute('aria-pressed', String(this.by === 'nearby'));
    this.suggestions.hidden = true;
    const chips = this.by === 'country' ? (german() ? [...new Set(['DE', 'AT', 'CH', ...COUNTRIES])] : COUNTRIES).map((code) => button(countryName(code), () => this.search(code, 'countrycode')))
      : this.by === 'language' ? (german() ? [...new Set(['de', ...SEARCH_LANGUAGES])] : SEARCH_LANGUAGES).map((code) => button(languageName(code), () => this.search(languageName(code, 'en').toLowerCase(), 'language')))
      : [...(german() ? GERMAN_GENRES.map(([tag, name]) => button(name, () => this.search(tag, 'tag'))) : []), ...GENRES.map(([tag, key]) => button(t(key), () => this.search(tag, 'tag')))];
    this.chips.replaceChildren(...chips);
  }

  shown() { if (!this.rows && !this.loading) this.popular(); }
  update() { if (this.rows) this.showRows(this.rows, this.title()); }

  /** Runs one lookup. Only the newest one may show its result. */
  async load(title, work) {
    const run = this.loading = {};
    this.title = title;
    this.heading.replaceChildren(h('b', {}, title()));
    this.results.replaceChildren(h('div.empty', {}, t('searching')));
    try {
      const rows = await work();
      if (this.loading !== run) return;
      this.loading = null;
      if (rows) this.showRows(rows, this.title());
    } catch {
      if (this.loading !== run) return;
      this.loading = null;
      this.rows = null;
      this.results.replaceChildren(h('div.empty', {}, t('searchFailed'), button(t('retry'), () => this.load(title, work), { main: true })));
    }
  }

  showRows(rows, title) {
    this.rows = rows;
    const scroll = this.results.scrollTop;
    this.heading.replaceChildren(h('b', {}, title));
    this.results.replaceChildren(rows.length ? resultTable(rows) : h('div.empty', {}, t('noResults')));
    this.results.scrollTop = scroll;
  }

  popular() {
    return this.load(() => t('popular'), async () => {
      const { country, rows } = await host.call('popular');
      if (country) this.title = () => t('popularIn', countryName(country));
      return rows;
    });
  }

  search(query = this.query.trim(), by = this.by === 'nearby' ? 'name' : this.by) {
    clearTimeout(this.timer);
    this.suggestions.hidden = true;
    if (!query) return this.popular();
    if (by === 'country') {
      by = 'countrycode';
      query = codeOf(query, REGION_CODES, countryName);
    } else if (by === 'language') {
      const code = codeOf(query, SEARCH_LANGUAGES, languageName);
      if (code) query = languageName(code, 'en').toLowerCase();
    }
    return this.load(() => t('results'), () => (query ? host.call('search', query, by) : []));
  }

  typed() {
    clearTimeout(this.timer);
    if (this.by === 'nearby') { this.by = 'name'; const { query } = this; this.setMode(); this.field.value = this.query = query; }
    const { query } = this;
    this.timer = setTimeout(async () => {
      if (this.by === 'tag') this.suggest(query);
      if (query.trim().length !== 1) this.search();
    }, 400);
  }

  async suggest(query) {
    const tags = query.trim().length > 1 ? await host.call('tags', query).catch(() => []) : [];
    if (query !== this.query || this.by !== 'tag') return;
    this.suggestions.hidden = !tags.length || document.activeElement !== this.field;
    this.suggestions.replaceChildren(...tags.map((tag) => h('button', { type: 'button', onclick: () => { this.query = this.field.value = tag.name; this.search(); }, onkeydown: app.menuKeys }, h('span', {}, tag.name), h('kbd', {}, String(tag.count)))));
  }

  async nearby() {
    if (!this.mayLocate && !await app.ask(t('locationTitle'), t('locationText'), t('continue'))) return;
    this.mayLocate = true;
    this.by = 'nearby';
    this.query = '';
    this.setMode();
    await this.load(() => t('nearMe'), async () => {
      const { rows, noLocation } = await host.call('nearby');
      if (!noLocation) return rows;
      this.results.replaceChildren(h('div.empty', {}, t('noLocation'), button(t('retry'), () => this.nearby(), { main: true })));
      return null;
    });
  }

  /** A pasted address: find the stream behind it, then open the station window filled in. */
  async find() {
    const url = this.link.trim();
    if (!url || this.findButton.disabled) return;
    this.findButton.disabled = true;
    this.stage.hidden = false;
    try {
      const station = await app.resolveLink(url, (text) => { this.stage.textContent = text; });
      if (!station) return;
      this.stage.hidden = true;
      if (await app.editStation(null, station)) { this.link = ''; this.linkField.value = ''; }
    } finally {
      this.findButton.disabled = false;
    }
  }
}

// ---------------------------------------------------------------- Alarms and sleep

const SLEEP_MINUTES = [15, 30, 45, 60, 90];
const dayName = (day, style) => new Intl.DateTimeFormat(language(), { weekday: style }).format(new Date(2026, 1, 1 + day));
const WEEK = [1, 2, 3, 4, 5, 6, 0];

class AlarmScreen {
  constructor() { this.element = h('div.page'); this.build(); }

  build() {
    this.list = h('div.scroll');
    this.clock = h('output');
    this.sleepButtons = [...SLEEP_MINUTES.map((m) => button(t('minutes', m), () => app.setSleep(m), { 'data-minutes': m, pressed: false })), button(t('off'), () => app.setSleep(null), { 'data-minutes': '', pressed: false })];
    this.element.replaceChildren(
      h('div.bar.top', {}, button(t('newAlarm'), () => this.edit(null), { main: true }), h('span.grow', { style: { 'min-width': '200px' } }, t('alarmHint'))),
      h('div.split', {}, this.list, h('div.sleep', {}, h('h2', {}, t('sleepTimer')), h('div', {}, t('sleepText')), h('div.sleep-grid', {}, this.sleepButtons), this.clock)),
    );
    this.update();
  }

  daysText({ days }) {
    if (!days.length) return t('once');
    return days.length === 7 ? t('everyDay') : WEEK.filter((d) => days.includes(d)).map((d) => dayName(d, 'short')).join(' ');
  }

  update() {
    const { alarms } = app.state;
    this.list.replaceChildren(...(alarms.length ? [...alarms].sort((a, b) => a.time.localeCompare(b.time)).map((a) => h(`div.alarm${a.enabled ? '' : '.disabled'}`, {},
      h('input', { type: 'checkbox', checked: a.enabled, 'aria-label': `${t('alarmOn')} ${a.time}`, onchange: (e) => host.call('saveAlarm', { ...a, enabled: e.target.checked }) }),
      h('time', {}, a.time), h('div', {}, h('b', {}, app.station(a.stationId)?.name ?? '–'), h('br'), this.daysText(a)),
      button(t('edit'), () => this.edit(a)), button(t('delete'), () => host.call('removeAlarm', a.id)))) : [h('div.empty', {}, t('noAlarms'))]));
    this.updateSleep();
  }

  updateSleep() {
    const { sleep } = app;
    this.clock.textContent = sleep ? t('sleepIn', clockTime(sleep.until - Date.now())) : t('off');
    for (const b of this.sleepButtons) b.setAttribute('aria-pressed', String(b.dataset.minutes === String(sleep?.minutes ?? '')));
  }

  async edit(alarm) {
    const { stations } = app.state;
    if (!stations.length) { app.toast(t('alarmNeedsStation')); return; }
    const days = new Set(alarm?.days ?? []);
    // Two lists instead of a time field, which would show AM and PM whenever the computer itself is in English.
    const [hour, minute] = (alarm?.time ?? '07:00').split(':');
    const digits = (label, count, chosen) => h('select.field', { 'aria-label': label }, Array.from({ length: count }, (_, i) => h('option', { value: pad(i), selected: pad(i) === chosen }, pad(i))));
    const hours = digits(t('hour'), 24, hour);
    const minutes = digits(t('minute'), 60, minute);
    const station = h('select.field', {}, stations.map((s) => h('option', { value: s.id, selected: s.id === (alarm?.stationId ?? app.player.station?.id) }, s.name)));
    const dayButtons = WEEK.map((d) => button(dayName(d, 'short'), (e) => { if (!days.delete(d)) days.add(d); e.currentTarget.setAttribute('aria-pressed', String(days.has(d))); }, { pressed: days.has(d), 'aria-label': dayName(d, 'long') }));
    await app.dialog(t('editAlarm'), [
      h('div', {}, t('time'), h('div.clock', {}, hours, h('b', {}, ':'), minutes)), h('label', {}, t('station', '').replace(/[:：\s]+$/, ''), station),
      h('div', {}, t('days'), h('div.day-row', { style: { margin: '4px 0' } }, dayButtons), h('small', {}, t('daysHint'))),
    ], t('save'), () => host.call('saveAlarm', { id: alarm?.id ?? null, time: `${hours.value}:${minutes.value}`, stationId: Number(station.value), days: [...days], enabled: true }));
  }
}

// ---------------------------------------------------------------- Skins and settings

const SKINS = ['blue', 'amber', 'night', 'sea', 'pine', 'violet', 'rose'];
const skinName = (skin) => t(`skin_${skin}`);

class SkinScreen {
  constructor() { this.element = h('div.page'); this.build(); }

  build() {
    this.chosen = app.state.settings.skin;
    const use = (skin) => app.set({ skin });
    this.cards = SKINS.map((skin) => h('button.skin', { type: 'button', 'data-name': skin, onclick: () => { this.chosen = skin; this.update(); }, ondblclick: () => use(skin), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); use(skin); } } },
      h('div.skin-picture', { 'data-skin': skin }, h('i', {}, glyph('play')), h('u')), h('b', {}, skinName(skin)), h('span')));
    this.element.replaceChildren(h('div.bar.top', {}, button(t('useSkin'), () => use(this.chosen), { main: true }), t('skinHint')), h('div.scroll', {}, h('div.skins', {}, this.cards)));
    this.update();
  }

  update() {
    for (const card of this.cards) {
      card.setAttribute('aria-pressed', String(card.dataset.name === this.chosen));
      card.lastChild.textContent = card.dataset.name === app.state.settings.skin ? t('inUse') : '\u00a0';
    }
  }
}

class SettingsScreen {
  constructor() { this.element = h('div.page'); this.build(); }

  build() {
    const { settings, stations } = app.state;
    const line = (label, control) => h('label.setting', {}, h('span', {}, label), control);
    const choice = (key, options) => h('select.field', { onchange: (e) => app.set({ [key]: typeof settings[key] === 'number' || key === 'launchStation' ? Number(e.target.value) : e.target.value }) }, options.map(([value, label]) => h('option', { value, selected: value === settings[key] }, label)));
    const check = (label, checked, onchange) => h('label.check', {}, h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) }), h('span', {}, label));
    const group = (title, ...rows) => h('fieldset', {}, h('legend', {}, title), rows);
    this.element.replaceChildren(h('div.bar.top', {}, h('b', {}, t('settings'))), h('div.scroll', {}, h('div.settings', {}, h('div', {},
      group(t('playback'),
        line(t('playOnOpen'), choice('launch', [['off', t('launchOff')], ['last', t('lastStation')], ['station', t('specificStation')]])),
        settings.launch === 'station' && line(t('whichStation'), choice('launchStation', stations.map((s) => [s.id, s.name]))),
        line(t('bufferSize'), choice('bufferMb', [[15, 12], [30, 25], [60, 50], [120, 100]].map(([mb, min]) => [mb, t('bufferValue', mb, min)]))),
        h('div.setting', {}, h('span', {}, t('saveClipsTo')), h('div.path', {}, h('span', { title: app.clipFolder }, h('bdi', {}, app.clipFolder)), button(t('change'), async () => { app.clipFolder = await host.call('chooseClipFolder'); this.build(); })))),
      group(app.platform === 'win32' ? 'Windows' : t('system'),
        check(t('startWithWindows'), app.startWithWindows, async (on) => { app.startWithWindows = await host.call('startWithWindows', on); this.build(); }),
        check(t('closeToTray'), settings.closeToTray, (closeToTray) => app.set({ closeToTray })),
        check(t('mediaKeys'), settings.mediaKeys, (mediaKeys) => app.set({ mediaKeys })))),
    h('div', {},
      group(t('appearance'), line(t('textSize'), choice('textSize', ['normal', 'large', 'huge'].map((s) => [s, t(`size_${s}`)]))), line(t('skin'), choice('skin', SKINS.map((s) => [s, skinName(s)]))), line(t('language'), choice('language', [['system', t('systemDefault')], ['de', 'Deutsch'], ['en', 'English'], ['ru', 'Русский'], ['es', 'Español'], ['zh', '简体中文']]))),
      group(t('backup'), h('div.buttons', {}, button(t('importStations'), app.actions.importStations), button(t('exportStations'), app.actions.exportStations), button(t('restoreCurated'), app.actions.restoreCurated)), h('div', {}, t('backupHint'))),
      group(t('support'), h('div.buttons', {}, button(t('checkUpdates'), app.actions.checkUpdates), button(t('projectPage'), () => host.call('openProject')), button(t('about'), app.actions.about)))))));
  }

  update() {
    const key = JSON.stringify([app.state.settings, app.state.stations.map((s) => s.name)]);
    if (key === this.key) return;
    this.key = key;
    const index = [...this.element.querySelectorAll('select, input, button')].indexOf(document.activeElement);
    this.build();
    if (index >= 0) this.element.querySelectorAll('select, input, button')[index]?.focus();
  }
}

'use strict';
// Stations, alarms and settings, kept in one JSON file. The only code that changes them.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = {
  skin: 'blue', language: 'system', volume: 0.75, muted: false, bufferMb: 30, launch: 'off', launchStation: null,
  clipFolder: null, closeToTray: true, mediaKeys: true, view: 'list', visualization: 'starburst', alwaysOnTop: false,
  textSize: 'large', lastStation: null, seededCurated: false, trayHintShown: false,
};
const SETTING_CHECKS = {
  skin: (v) => ['blue', 'amber', 'night', 'sea', 'pine', 'violet', 'rose'].includes(v),
  language: (v) => ['system', 'en', 'ru', 'es', 'zh', 'de'].includes(v),
  textSize: (v) => ['normal', 'large', 'huge'].includes(v),
  volume: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  bufferMb: (v) => [15, 30, 60, 120].includes(v),
  launch: (v) => ['off', 'last', 'station'].includes(v),
  view: (v) => ['list', 'grid'].includes(v),
  visualization: (v) => ['starburst', 'bars', 'scope', 'logo'].includes(v),
};

const CURATED = [
  ['Радио Зимы не будет', 'https://server.radioznb.ru/listen/radioznb-live/radio.mp3', 'curated_znb.png', 'Independent Radio'],
  ['KRTD Radio', 'https://krtd.049406.xyz/listen/krtd/high', 'curated_krtd.png', 'Independent Radio · Electronic'],
  ['KURS Radio', 'https://listen9.myradio24.com/kursradio', 'curated_kurs.png', 'Independent Radio · Moscow'],
  ['HKCR', 'https://stream-test.hkcr.live/hls/main.m3u8', 'curated_hkcr.png', 'Underground Music · Hong Kong'],
  ['SURPRISE.FM', 'https://listen9.myradio24.com/surprise', 'curated_surprise.png', 'Radio, Shows & Podcasts'],
  ['Rough Radio', 'https://rough-radio-9a2b1da0.radiocult.fm/stream', 'curated_roughradio.png', 'Independent Radio · Rome'],
];

/** The image type from the first bytes, or null. The name and server type are not trusted. */
function imageType(b) {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.readUInt32BE(0) === 0x00000100) return 'ico';
  if (/^(?:\uFEFF)?\s*(?:<\?xml|<!--|<svg|<!DOCTYPE svg)/i.test(b.toString('utf8', 0, 200)) && /<svg/i.test(b.toString('utf8'))) return 'svg';
  return null;
}

const isStreamUrl = (url) => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } };
const clean = (value, max = 300) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

class Library {
  constructor(folder, curatedFolder) {
    this.file = path.join(folder, 'freqcast.json');
    this.iconFolder = path.join(folder, 'icons');
    this.curatedFolder = curatedFolder;
    fs.mkdirSync(this.iconFolder, { recursive: true });
    this.data = this.#load();
    this.data.settings = { ...DEFAULT_SETTINGS, ...this.data.settings };
    if (!this.data.settings.seededCurated) {
      this.restoreCurated();
      this.data.settings.seededCurated = true;
      this.save();
    }
  }

  #load() {
    for (const file of [this.file, `${this.file}.bak`]) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(data.stations)) return { nextId: 1, alarms: [], settings: {}, ...data };
      } catch (error) {
        // Keep an unreadable file, so nothing is lost for good.
        if (error.code !== 'ENOENT') try { fs.copyFileSync(file, `${file}.damaged`); } catch { /* best effort */ }
      }
    }
    return { nextId: 1, stations: [], alarms: [], settings: {} };
  }

  /** Writes to a second file first, so a crash cannot leave half a library. */
  save() {
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 1));
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    fs.renameSync(temp, this.file);
  }

  get stations() { return this.data.stations; }
  get alarms() { return this.data.alarms; }
  get settings() { return this.data.settings; }
  station(id) { return this.stations.find((s) => s.id === id) ?? null; }
  nameTaken(name, except) { return this.stations.some((s) => s.name === name && s.id !== except); }
  urlTaken(url, except) { return this.stations.some((s) => s.streamUrl === url && s.id !== except); }

  uniqueName(base) {
    let name = base;
    for (let n = 2; this.nameTaken(name); n++) name = `${base} (${n})`;
    return name;
  }

  /** The one way to add without asking (ADR-0003). The same address means the same station: returns null. */
  insertIfAbsent(fields, { rename = false } = {}) {
    const name = clean(fields.name);
    const streamUrl = clean(fields.streamUrl, 4000);
    if (!name || !isStreamUrl(streamUrl) || this.urlTaken(streamUrl) || (!rename && this.nameTaken(name))) return null;
    const station = {
      id: this.data.nextId++, name: rename ? this.uniqueName(name) : name, streamUrl, icon: fields.icon || null,
      description: clean(fields.description) || null, isHls: fields.isHls === true, uuid: fields.uuid || null,
      homepage: isStreamUrl(fields.homepage) ? fields.homepage : null, curated: fields.curated === true,
    };
    this.stations.push(station);
    return station;
  }

  /** Saves the add/edit window. Returns `{station}` or `{error}`. Other fields keep their value (ADR-0004). */
  saveForm({ id = null, name, streamUrl, description, icon, isHls, uuid, homepage }) {
    const fields = { name: clean(name), streamUrl: clean(streamUrl, 4000) };
    if (!isStreamUrl(fields.streamUrl)) return { error: 'invalidUrl' };
    if (!fields.name) fields.name = this.uniqueName(new URL(fields.streamUrl).hostname.replace(/^www\./, ''));
    if (this.nameTaken(fields.name, id)) return { error: 'nameTaken' };
    if (this.urlTaken(fields.streamUrl, id)) return { error: 'urlTaken' };
    let station = id === null ? null : this.station(id);
    if (id !== null && (!station || station.curated)) return { error: 'gone' };
    if (station) {
      const moved = station.streamUrl !== fields.streamUrl;
      Object.assign(station, fields, {
        description: clean(description) || null, icon: icon || null,
        isHls: moved ? isHls === true : isHls === true || station.isHls, uuid: uuid || (moved ? null : station.uuid),
        homepage: isStreamUrl(homepage) ? homepage : station.homepage,
      });
    } else {
      station = this.insertIfAbsent({ ...fields, description, icon, isHls, uuid, homepage });
    }
    this.save();
    return { station };
  }

  /** Removes a station. The result goes back into `restore` to undo it at the same place. */
  remove(id) {
    const index = this.stations.findIndex((s) => s.id === id);
    if (index < 0) return null;
    const [station] = this.stations.splice(index, 1);
    this.save();
    return { station, index };
  }

  restore({ station, index }) {
    if (this.urlTaken(station.streamUrl) || this.nameTaken(station.name)) return;
    this.stations.splice(Math.min(index, this.stations.length), 0, station);
    this.save();
  }

  reorder(ids) {
    const place = new Map(ids.map((id, i) => [id, i]));
    this.stations.sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || 0);
    this.save();
  }

  /** Adds missing curated stations and returns how many. */
  restoreCurated() {
    const added = CURATED.filter(([name, streamUrl, file, description]) => this.insertIfAbsent({
      name, streamUrl, description, icon: `curated:${file}`, isHls: streamUrl.endsWith('.m3u8'), curated: true,
    })).length;
    this.save();
    return added;
  }

  // Icons are an emoji, `curated:<file>` or `file:<file>`.
  saveIcon(bytes) {
    const type = bytes.length <= 5_000_000 && imageType(bytes);
    if (!type) return null;
    const name = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.${type}`;
    fs.writeFileSync(path.join(this.iconFolder, name), bytes);
    return `file:${name}`;
  }

  iconPath(icon) {
    const [, kind, name] = /^(curated|file):([\w.-]+)$/.exec(icon ?? '') ?? [];
    return name ? path.join(kind === 'curated' ? this.curatedFolder : this.iconFolder, name) : null;
  }

  /** The same JSON as the Android app writes, so backups move both ways. */
  exportJson(stations = this.stations) {
    return JSON.stringify(stations.map((s) => {
      const file = this.iconPath(s.icon);
      const row = { name: s.name, streamUrl: s.streamUrl, customIcon: file ? null : s.icon, description: s.description, isHls: s.isHls, radioBrowserUuid: s.uuid, homepage: s.homepage };
      try { if (file) row.iconData = fs.readFileSync(file).toString('base64'); } catch { /* icon file is gone */ }
      return row;
    }), null, 2);
  }

  importRows(rows) {
    const result = { imported: 0, skipped: 0, failed: 0 };
    for (const row of rows) {
      const name = clean(row?.name);
      const streamUrl = clean(row?.streamUrl, 4000);
      if (!name || !isStreamUrl(streamUrl)) { result.failed++; continue; }
      if (this.nameTaken(name) || this.urlTaken(streamUrl)) { result.skipped++; continue; }
      // A path from another device means nothing here; only a short emoji is kept.
      const emoji = typeof row.icon === 'string' && row.icon.length <= 16 && !/[\\/:.\w]/.test(row.icon) ? row.icon : null;
      const icon = typeof row.iconData === 'string' ? this.saveIcon(Buffer.from(row.iconData, 'base64')) : emoji;
      this.insertIfAbsent({ ...row, name, streamUrl, icon });
      result.imported++;
    }
    this.save();
    return result;
  }

  saveAlarm({ id = null, time, days, stationId, enabled }) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !this.station(stationId)) return null;
    const fields = { time, stationId, enabled: enabled !== false, days: [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() };
    let alarm = this.alarms.find((a) => a.id === id);
    if (alarm) Object.assign(alarm, fields);
    else this.alarms.push(alarm = { id: this.data.nextId++, ...fields });
    this.save();
    return alarm;
  }

  removeAlarm(id) {
    this.data.alarms = this.alarms.filter((a) => a.id !== id);
    this.save();
  }

  setSettings(changes) {
    for (const [key, value] of Object.entries(changes)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      const ok = SETTING_CHECKS[key]?.(value) ?? (typeof DEFAULT_SETTINGS[key] !== 'boolean' || typeof value === 'boolean');
      if (ok) this.settings[key] = value;
    }
    this.save();
    return this.settings;
  }
}

module.exports = { Library, imageType, CURATED };

'use strict';
// Client for the Radio Browser directory. Mirrors the Android app's RadioBrowserApi.
const { APP_USER_AGENT, request, withTimeout } = require('./net');

const HOSTS = (process.env.FREQCAST_DIRECTORY_URL || 'https://all.api.radio-browser.info,https://de1.api.radio-browser.info,https://de2.api.radio-browser.info,https://fi1.api.radio-browser.info').split(',');
const CACHE_MS = 15 * 60 * 1000;
const cache = new Map();

async function get(path, params = {}) {
  const query = new URLSearchParams(params).toString();
  let lastError;
  for (const host of HOSTS) {
    try {
      return await withTimeout(8000, async (signal) => {
        const response = await request(`${host}/${path}${query ? `?${query}` : ''}`, { headers: { 'User-Agent': APP_USER_AGENT }, signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

function parseStations(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const name = text(row?.name);
    const url = text(row?.url_resolved) || text(row?.url);
    if (!name || !/^https?:\/\//i.test(url)) return [];
    const metres = [row.geo_distance, row.distance].find((d) => typeof d === 'number' && Number.isFinite(d));
    return [{
      uuid: text(row.stationuuid), name, url, country: text(row.country), countryCode: text(row.countrycode),
      tags: text(row.tags), bitrate: Number(row.bitrate) || 0, codec: text(row.codec), hls: row.hls === 1,
      votes: Number(row.votes) || 0, homepage: text(row.homepage), favicon: text(row.favicon),
      distanceKm: metres === undefined ? null : metres / 1000, sslError: row.ssl_error === 1,
    }];
  });
}

async function stations(params) {
  const key = JSON.stringify(params);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.rows;
  const rows = parseStations(await get('json/stations/search', { hidebroken: 'true', ...params }));
  cache.set(key, { rows, expires: Date.now() + CACHE_MS });
  return rows;
}

const byVotes = { order: 'votes', reverse: 'true' };
/** `by` is `name`, `tag`, `countrycode` or `language`. */
const search = (query, by, limit = 30) => stations({ [by]: query, limit, ...byVotes });
const top = (limit = 30) => stations({ limit, ...byVotes });

/** Popular stations for a two-letter region, or worldwide when the region is unknown or has none. */
async function popular(regionCode) {
  let country = null;
  try {
    if (/^[A-Z]{2}$/i.test(regionCode || '')) country = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(regionCode.toUpperCase());
  } catch { /* unknown region */ }
  if (country) {
    const rows = await search(country, 'country');
    if (rows.length) return { country: regionCode.toUpperCase(), rows };
  }
  return { country: null, rows: await top() };
}

/** Ranks by distance here, because the directory cannot sort by it. An empty 50 km circle is widened once. */
async function nearby(lat, long) {
  for (const metres of [50_000, 100_000]) {
    const rows = await stations({ geo_lat: lat, geo_long: long, geo_distance: metres, limit: 10_000 });
    if (rows.length) return [...rows].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)).slice(0, 30);
  }
  return [];
}

let tagCache = null;
/** Genre suggestions. The explicit limit matters: without it the server returns only 1000 rows. */
async function tags(prefix) {
  tagCache ??= (await get('json/tags', { limit: 50_000 })).map((t) => ({ name: text(t.name), count: Number(t.stationcount) || 0 })).filter((t) => t.name);
  const needle = prefix.trim().toLowerCase();
  return tagCache.filter((t) => t.name.toLowerCase().includes(needle)).sort((a, b) => b.count - a.count).slice(0, 12);
}

/** Tells the directory that a station was played. Best effort. */
const registerClick = (uuid) => get(`json/url/${encodeURIComponent(uuid)}`).catch(() => {});

module.exports = { search, top, popular, nearby, tags, registerClick, parseStations };

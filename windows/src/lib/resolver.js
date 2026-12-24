'use strict';
// Turns a station's website address into a playable stream. A port of the Android app's
// StationUrlResolver: see docs/architecture/discovery.md and ADR-0036, 0037, 0059, 0064, 0078, 0079.
const net = require('./net');
const directory = require('./directory');

const RESOLVE_TIMEOUT_MS = 45_000;
const GENERIC_WORDS = new Set(['radio', 'live', 'stream', 'station', 'online', 'music', 'player', 'net', 'www', 'http', 'https']);
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'or', 'ne', 'nom', 'gob', 'go', 'ltd', 'plc']);
const IFRAME_BLOCKLIST = ['youtube.com', 'youtube-nocookie.com', 'facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'tiktok.com', 'vimeo.com', 'spotify.com', 'soundcloud.com', 'google.com', 'recaptcha.net', 'doubleclick.net', 'googletagmanager.com', 'googlesyndication.com', 'disqus.com', 'vk.com', 'ok.ru', 'rutube.ru', 'mail.ru', 'yandex.ru', 'dzen.ru'];
const BBC_LIVE = /^https?:\/\/(?:www\.)?bbc\.(?:com|co\.uk)(?::\d+)?\/(?:audio\/play\/live\/|sounds\/play\/live[:/])([A-Za-z0-9_]+)\/?(?:\?[^#]*)?(?:#.*)?$/i;

// [pattern, whether a relative address may be resolved against the page]
const STREAM_PATTERNS = [
  [/<(?:audio|source)\b[^>]*\bsrc=["']([^"']+)["']/gi, true],
  [/"(?:stream_url|streamUrl|stream|audio_url|audioUrl|mp3Url|radioUrl)"\s*:\s*"(https?:[^"]+)"/gi, false],
  [/["']([^"'\s]+\.(?:pls|m3u8?))(?:["'?]|\s)/gi, true],
  [/https?:\/\/[\w.-]+(?::\d{2,5})?(?:\/[\w\-./%]*)?\.(?:mp3|aac|ogg|opus|m3u8)(?:\?[\w=&%.-]*)?/gi, false],
  [/https?:\/\/[\w.-]+:(?:8000|8080|8888|9000)(?:\/[\w\-./%;]*)?/gi, false],
  [/https?:\/\/[\w.-]+(?::\d{2,5})?\/(?:stream|listen|live|;stream)(?:\.mp3)?[\w\-./%;]*/gi, false],
];

const withScheme = (url) => (url.includes('://') ? url : `http://${url}`);
const parseUrl = (url) => { try { return new URL(url); } catch { return null; } };
const hostOf = (url) => (url ? parseUrl(withScheme(url))?.hostname.replace(/^www\./, '').toLowerCase() || null : null);
const pathOf = (url) => (parseUrl(withScheme(url))?.pathname.replace(/\/+$/, '') || '/').toLowerCase();
const sameHomepage = (a, b) => hostOf(a) === hostOf(b) && pathOf(a) === pathOf(b);
const resolveAgainst = (ref, base) => { try { const u = new URL(ref, base); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } };
const spaced = (s) => s.replace(/[-_\s]+/g, ' ').trim();
const isHlsUrl = (url) => /\.m3u8/i.test(url);

/** The part of the host that station names tend to contain: `silver` from `silver.ru`. */
function searchKeyword(host) {
  const labels = host.split('.');
  if (labels.length < 2) return null;
  const skip = labels.length >= 3 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2;
  const label = labels[labels.length - skip];
  return label.length >= 3 ? label : null;
}

/** The joined label first, then spaced forms, because the directory search is a plain substring match. */
function searchKeywords(host) {
  const label = searchKeyword(host);
  if (!label) return [];
  const out = new Set([label, spaced(label)]);
  for (const suffix of ['radio', 'fm']) {
    if (!label.endsWith(suffix)) continue;
    const prefix = label.slice(0, -suffix.length).replace(/[-_]+$/, '');
    if (prefix.length >= 3) out.add(`${prefix} ${suffix}`);
  }
  if (label.startsWith('radio') && label.length >= 6) {
    const rest = label.slice(5).replace(/^[-_]+/, '');
    if (rest) out.add(`radio ${rest}`);
  }
  return [...out].filter(Boolean);
}

function pathKeywords(url) {
  const segment = pathOf(url).split('/').pop().trim();
  return segment.length < 3 ? [] : [...new Set([segment, spaced(segment)])].filter(Boolean);
}

const HTML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
function extractTitle(html) {
  const raw = /<title\b[^>]*>([^<]+)<\/title>/i.exec(html)?.[1];
  return raw?.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (e) => HTML_ENTITIES[e]).trim() || null;
}

function faviconScore({ rel, type, media, url, size }) {
  const path = url.split(/[?#]/)[0].toLowerCase();
  const svg = type.includes('svg') || path.endsWith('.svg');
  const ico = path.endsWith('.ico') || type.includes('x-icon') || type.includes('vnd.microsoft.icon');
  let score = size == null ? 48 : size <= 16 ? size - 300 : Math.min(size, 256);
  if (rel.includes('mask-icon')) score -= 2000;
  if (media.includes('prefers-color-scheme') && media.includes('dark')) score -= 800;
  if (svg) score -= 1000;
  if (ico) score -= 500;
  if (!svg && !ico && (/\.(png|jpe?g|webp|gif)$/.test(path) || /png|jpeg|webp|gif/.test(type))) score += 30;
  if (rel.includes('apple-touch-icon')) score += 10;
  return score;
}

/** The best declared page icon. Never guesses an address the page does not name. */
function extractFavicon(html, base) {
  let best = null;
  for (const [tag] of html.matchAll(/<link\b[^>]*\brel=["'][^"']*icon[^"']*["'][^>]*>/gi)) {
    const attrs = {};
    for (const m of tag.matchAll(/([A-Za-z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1].toLowerCase()] = m[2] ?? m[3];
    const sizes = attrs.sizes ?? '';
    const declared = /^any$/i.test(sizes) ? 256 : Math.max(0, ...[...sizes.matchAll(/(\d+)\s*x\s*\d+/gi)].map((m) => Number(m[1]))) || null;
    const refs = attrs.href ? [[attrs.href, declared]] : [];
    for (const part of (attrs.imagesrcset ?? '').split(',')) {
      const [url, d] = part.trim().split(/\s+/);
      if (url) refs.push([url, /^\d+w$/i.test(d) ? parseInt(d, 10) : /^[\d.]+x$/i.test(d) ? Math.trunc(parseFloat(d) * 48) : null]);
    }
    for (const [ref, size] of refs) {
      const url = resolveAgainst(ref, base);
      if (!url) continue;
      const score = faviconScore({ rel: (attrs.rel ?? '').toLowerCase(), type: (attrs.type ?? '').toLowerCase(), media: (attrs.media ?? '').toLowerCase(), url, size });
      if (!best || score > best.score) best = { url, score };
    }
  }
  return best?.url ?? null;
}

/** Everything in `body` that looks like a stream address, with the text before it for ranking. */
function extractCandidates(body, base) {
  const source = body.replaceAll('\\/', '/');
  const out = [];
  for (const [pattern, relative] of STREAM_PATTERNS) {
    for (const m of source.matchAll(pattern)) {
      const raw = m[1] ?? m[0];
      const url = relative ? resolveAgainst(raw, base) : raw;
      if (url?.startsWith('http')) out.push({ url, context: source.slice(Math.max(0, m.index - 200), m.index) });
    }
  }
  return out;
}

/** Puts the site's own stream first when a page lists several stations. */
function rank(candidates, host) {
  const unique = [...new Map([...candidates].reverse().map((c) => [c.url, c])).values()].reverse();
  const label = searchKeyword(host);
  if (!label) return unique.map((c) => c.url);
  const score = (c) => ((parseUrl(c.url)?.hostname.toLowerCase() ?? '').includes(label) ? 2 : 0)
    + (c.context.match(/[A-Za-z]+/g) ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w) && label.includes(w)).length;
  return unique.map((c) => [c.url, score(c)]).sort((a, b) => b[1] - a[1]).map(([url]) => url);
}

/** The best worldwide HLS address in a BBC media selector reply. */
function pickBbcHls(json) {
  const all = (json?.media ?? []).flatMap((m) => m?.connection ?? [])
    .filter((c) => /^hls$/i.test(c?.transferFormat ?? '') && /^https?:\/\//.test(c.href ?? ''))
    .map((c) => ({ https: /^https$/i.test(c.protocol ?? '') || c.href.startsWith('https:'), priority: Number.parseInt(c.priority, 10) || Infinity, href: c.href }));
  const pool = all.some((c) => c.https) ? all.filter((c) => c.https) : all;
  return pool.sort((a, b) => a.priority - b.priority)[0]?.href ?? null;
}

/**
 * `sniff(url, signal)` is the last resort: it renders the page and returns `{candidates, tlsFailed}`.
 * The result is `{found}`, `{ambiguous}` (several directory listings share the page) or `{notFound, tlsBlocked}`.
 */
function createResolver({ sniff = null, lookup = directory, timeout = RESOLVE_TIMEOUT_MS } = {}) {
  async function resolve(input, onStage = () => {}) {
    const url = withScheme(input.trim());
    if (!parseUrl(url)) return { notFound: true };
    onStage('checking');
    const probed = await net.probe(url);
    if (probed.reachable && probed.looksLikeAudio) {
      const inner = await materialize(url);
      if (inner) return { found: { streamUrl: inner, isHls: isHlsUrl(inner) || /mpegurl/i.test(probed.contentType ?? '') && inner === url } };
    }
    const state = { tlsBlocked: probed.tlsFailed };
    const outcome = await net.withTimeout(timeout, (signal) => Promise.race([
      fromHomepage(url, onStage, state, signal),
      new Promise((done) => { signal.addEventListener('abort', () => done(null)); }),
    ])).catch(() => null);
    return outcome ?? { notFound: true, tlsBlocked: state.tlsBlocked };
  }

  async function fromHomepage(url, onStage, state, signal) {
    const text = async (u, headers) => (await net.fetchPage(u, { headers, signal }))?.body ?? null;
    const playable = (u) => net.isPlayable(u, { signal });
    const firstPlayable = async (urls) => {
      for (const candidate of urls) {
        if (signal.aborted) return null;
        const inner = await materialize(candidate, signal);
        if (inner && await playable(inner)) return inner;
      }
      return null;
    };

    const bbc = BBC_LIVE.exec(url)?.[1].toLowerCase();
    if (bbc) {
      onStage('scanning');
      const station = await fromBbc(url, bbc, text, playable);
      if (station) return { found: station };
    }

    onStage('directory');
    const listed = await fromDirectory(url, signal);
    if (listed) return listed;
    const page = await net.fetchPage(url, { signal });
    if (page && !sameHomepage(page.finalUrl, url)) {
      const moved = await fromDirectory(page.finalUrl, signal);
      if (moved) return moved;
    }

    onStage('scanning');
    const pageUrl = page?.finalUrl ?? url;
    const host = hostOf(pageUrl);
    const html = page?.body ?? '';
    const name = extractTitle(html);
    const favicon = extractFavicon(html, pageUrl);
    let candidates = extractCandidates(html, pageUrl);
    if (!candidates.length) candidates = await fromScripts(html, pageUrl, host, text);
    if (!candidates.length) candidates = await fromIframes(html, pageUrl, text);
    const direct = await firstPlayable(rank(candidates, host));
    if (direct) return { found: { streamUrl: direct, isHls: isHlsUrl(direct), name, favicon } };
    if (!sniff || signal.aborted) return null;

    onStage('rendering');
    const seen = await sniff(pageUrl, signal).catch(() => ({ candidates: [], tlsFailed: false }));
    if (seen.tlsFailed) state.tlsBlocked = true;
    const headers = new Map(seen.candidates.map((c) => [c.url, c.headers]));
    for (const candidate of rank(seen.candidates.map((c) => ({ url: c.url, context: '' })), host)) {
      const own = await firstPlayable([candidate]);
      if (own) return { found: { streamUrl: own, isHls: isHlsUrl(own), name, favicon } };
      // The request itself may be an API call whose reply names the stream.
      const body = await text(candidate, headers.get(candidate));
      const nested = body && await firstPlayable(rank(extractCandidates(body, candidate), host));
      if (nested) {
        const logo = /"(?:favicon_url|faviconUrl|logo_url|logoUrl|icon_url|iconUrl)"\s*:\s*"(https?:[^"]+)"/i.exec(body.replaceAll('\\/', '/'))?.[1];
        return { found: { streamUrl: nested, isHls: isHlsUrl(nested), name, favicon: logo ?? favicon } };
      }
    }
    return null;
  }

  async function fromDirectory(url, signal) {
    const host = hostOf(url);
    if (!host) return null;
    const find = async (keywords, matches) => {
      for (const keyword of keywords) {
        const rows = (await lookup.search(keyword, 'name', 50).catch(() => [])).filter(matches);
        if (rows.length > 1) return { ambiguous: rows };
        if (rows.length === 1) {
          const station = await fromListing(rows[0], signal);
          return station ? { found: station } : null;
        }
      }
      return null;
    };
    if (pathOf(url) !== '/') {
      const byPath = await find([...new Set([...searchKeywords(host), ...pathKeywords(url)])], (row) => row.homepage && sameHomepage(row.homepage, url));
      if (byPath) return byPath;
    }
    return find(searchKeywords(host), (row) => hostOf(row.homepage) === host);
  }

  /** Checks one directory listing and finds its icon. Also used for the listing a person picks. */
  async function fromListing(row, signal) {
    const [ok, favicon] = await Promise.all([
      net.isPlayable(row.url, { signal }),
      row.favicon || (row.homepage ? net.fetchPage(withScheme(row.homepage), { signal }).then((p) => p && extractFavicon(p.body, p.finalUrl)) : null),
    ]);
    return ok ? { streamUrl: row.url, isHls: row.hls, uuid: row.uuid || null, name: row.name || null, favicon: favicon || null, description: row.tags || null } : null;
  }

  return { resolve, fromListing };
}

async function fromBbc(pageUrl, service, text, playable) {
  try {
    const { token } = JSON.parse(await text(`https://rms.api.bbc.co.uk/v2/sign/token/${service}`));
    const selector = await text(`https://open.live.bbc.co.uk/mediaselector/6/select/version/2.0/mediaset/pc/vpid/${service}/format/json`, { Authorization: `Bearer ${token}` });
    const streamUrl = pickBbcHls(JSON.parse(selector));
    if (!streamUrl || !await playable(streamUrl)) return null;
    const html = await text(pageUrl) ?? '';
    return { streamUrl, isHls: true, name: extractTitle(html), favicon: extractFavicon(html, pageUrl) };
  } catch {
    return null;
  }
}

/** Reads the stream inside a `.pls`/`.m3u` link; anything else passes through. */
async function materialize(url, signal) {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (!path.endsWith('.pls') && !path.endsWith('.m3u')) return url;
  const lines = ((await net.fetchPage(url, { signal }))?.body ?? '').split(/\r?\n/).map((l) => l.trim());
  const found = path.endsWith('.pls') ? lines.find((l) => /^File\d+=/i.test(l))?.replace(/^File\d+=\s*/i, '') : lines.find((l) => /^http/i.test(l));
  return found && /^http/i.test(found) ? found : null;
}

function linked(html, base, pattern, max, allowHost) {
  const urls = [...html.matchAll(pattern)].map((m) => resolveAgainst(m[1], base)).filter((u) => u && allowHost(new URL(u).hostname.toLowerCase()));
  return [...new Set(urls)].slice(0, max);
}

async function fromScripts(html, base, host, text) {
  const urls = linked(html, base, /<script\b[^>]*\bsrc=["']([^"']+)["']/gi, 8, (h) => h.replace(/^www\./, '') === host || h.endsWith(`.${host}`));
  const bodies = await Promise.all(urls.map(async (u) => [u, await text(u)]));
  const candidates = [];
  const origins = new Set();
  const subdomain = new RegExp(`https?://[\\w-]+\\.${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?::\\d+)?`, 'gi');
  for (const [u, body] of bodies) {
    if (!body) continue;
    candidates.push(...extractCandidates(body, u));
    for (const [origin] of body.replaceAll('\\/', '/').matchAll(subdomain)) origins.add(origin.toLowerCase());
  }
  if (candidates.length) return candidates;
  const panels = await Promise.all([...origins].slice(0, 12).map(async (o) => [o, await panelStream(o, text)]));
  return panels.filter(([, u]) => u).map(([o, u]) => ({ url: u, context: o }));
}

async function fromIframes(html, base, text) {
  const urls = linked(html, base, /<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi, 4, (h) => !IFRAME_BLOCKLIST.some((b) => h === b || h.endsWith(`.${b}`)));
  const found = await Promise.all(urls.map(async (u) => {
    const body = await text(u);
    const inside = body ? extractCandidates(body, u) : [];
    if (inside.length) return inside;
    const panel = await panelStream(new URL(u).origin, text);
    return panel ? [{ url: panel, context: u }] : [];
  }));
  return found.flat();
}

/** The status pages of the two most common self-hosted radio panels, AzuraCast and Icecast. */
async function panelStream(origin, text) {
  try {
    const url = JSON.parse(await text(`${origin}/api/nowplaying`))[0].station.listen_url;
    if (url) return url;
  } catch { /* not AzuraCast */ }
  try {
    const { source } = JSON.parse(await text(`${origin}/status-json.xsl`)).icestats;
    return (Array.isArray(source) ? source[0] : source)?.listenurl || null;
  } catch {
    return null;
  }
}

module.exports = { createResolver, searchKeyword, searchKeywords, pathKeywords, extractTitle, extractFavicon, extractCandidates, rank, pickBbcHls, BBC_LIVE };

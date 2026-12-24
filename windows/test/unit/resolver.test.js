'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../../src/lib/resolver');
const { parseStations } = require('../../src/lib/directory');
const { serve } = require('./helpers');

const empty = { search: async () => [] };
const audio = (res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end('x'); };
const page = (res, html) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); };

test('directory search words', () => {
  assert.deepEqual(r.searchKeywords('classicfm.com'), ['classicfm', 'classic fm']);
  assert.deepEqual(r.searchKeywords('heart.co.uk'), ['heart']);
  assert.deepEqual(r.searchKeywords('radiojazz.ru'), ['radiojazz', 'radio jazz']);
  assert.deepEqual(r.pathKeywords('https://hellorayo.co.uk/jazz-fm/'), ['jazz-fm', 'jazz fm']);
});

test('the best page icon wins', () => {
  const html = '<link rel="icon" href="/favicon.ico"><link rel="mask-icon" href="/m.svg"><link rel="icon" type="image/png" sizes="16x16" href="/s.png"><link rel="apple-touch-icon" sizes="180x180" href="/big.png"><link rel="icon" media="(prefers-color-scheme: dark)" sizes="256x256" href="/dark.png">';
  assert.equal(r.extractFavicon(html, 'https://a.fm/x'), 'https://a.fm/big.png');
  assert.equal(r.extractFavicon('<p>', 'https://a.fm'), null);
  assert.equal(r.extractTitle('<title> Rock &amp; Roll FM </title>'), 'Rock & Roll FM');
});

test('BBC live pages and their stream list', () => {
  assert.equal(r.BBC_LIVE.exec('https://www.bbc.co.uk/sounds/play/live:bbc_radio_one')[1], 'bbc_radio_one');
  assert.equal(r.BBC_LIVE.exec('https://www.bbc.com/news'), null);
  const c = (protocol, priority, transferFormat = 'hls') => ({ protocol, priority, transferFormat, href: `${protocol}://x/${priority}` });
  assert.equal(r.pickBbcHls({ media: [{ connection: [c('http', '1'), c('https', '20'), c('https', '10'), c('https', '5', 'dash')] }] }), 'https://x/10');
});

test("a page with several stations puts the site's own first", () => {
  const list = r.extractCandidates('{"title":"Rock","stream":"https:\\/\\/cdn.net\\/rock"} {"title":"Jazz","stream":"https:\\/\\/cdn.net\\/jazz"}', 'https://radiojazzfm.ru');
  assert.equal(r.rank(list, 'radiojazzfm.ru')[0], 'https://cdn.net/jazz');
});

test('a stream address is used as it is', async (t) => {
  const base = await serve(t, (req, res) => audio(res));
  assert.deepEqual(await r.createResolver({ lookup: empty }).resolve(`${base}/live`), { found: { streamUrl: `${base}/live`, isHls: false } });
});

test('a page is scanned, dead links are skipped, playlists are opened', async (t) => {
  const base = await serve(t, (req, res, self) => {
    if (req.url === '/') page(res, `<title>My FM</title><link rel="icon" href="/i.png"><audio src="/dead"></audio><a href="/radio.pls">`);
    else if (req.url === '/radio.pls') res.end(`[playlist]\nFile1=${self}/ok\n`);
    else if (req.url === '/ok') audio(res);
    else res.writeHead(404).end();
  });
  const stages = [];
  const { found } = await r.createResolver({ lookup: empty }).resolve(base, (s) => stages.push(s));
  assert.deepEqual(found, { streamUrl: `${base}/ok`, isHls: false, name: 'My FM', favicon: `${base}/i.png` });
  assert.deepEqual(stages, ['checking', 'directory', 'scanning']);
});

test('embedded players are followed to their Icecast status page', async (t) => {
  const panel = await serve(t, (req, res, self) => {
    if (req.url === '/status-json.xsl') res.end(JSON.stringify({ icestats: { source: [{ listenurl: `${self}/mount` }] } }));
    else if (req.url === '/mount') audio(res);
    else if (req.url === '/embed') page(res, '<p>player</p>');
    else res.writeHead(404).end();
  });
  const base = await serve(t, (req, res) => page(res, `<iframe src="https://www.youtube.com/embed/1"></iframe><iframe src="${panel}/embed"></iframe>`));
  assert.equal((await r.createResolver({ lookup: empty }).resolve(base)).found.streamUrl, `${panel}/mount`);
});

test('directory: one match is used, several are offered', async (t) => {
  const base = await serve(t, (req, res) => (req.url === '/s' ? audio(res) : page(res, '')));
  const row = (n) => ({ name: `S${n}`, url: `${base}/s`, homepage: 'http://silver.localhost', hls: false, uuid: `u${n}`, favicon: 'http://f/i.png', tags: 'jazz' });
  const make = (rows) => r.createResolver({ lookup: { search: async () => rows } });
  assert.equal((await make([row(1)]).resolve('silver.localhost')).found.uuid, 'u1');
  assert.equal((await make([row(1), row(2)]).resolve('silver.localhost')).ambiguous.length, 2);
});

test('requests seen in the hidden browser: a stream, or an API that names one', async (t) => {
  const base = await serve(t, (req, res, self) => {
    if (req.url === '/') page(res, '<div id=app></div>');
    else if (req.url === '/api') { if (req.headers.apikey !== 'k') res.writeHead(401).end(); else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ stream_url: `${self}/radio`, logo_url: 'https://x/logo.png' })); } }
    else if (req.url === '/radio') audio(res);
    else res.writeHead(404).end();
  });
  const sniff = async () => ({ candidates: [{ url: `${base}/api`, headers: { apikey: 'k' } }], tlsFailed: false });
  const { found } = await r.createResolver({ lookup: empty, sniff }).resolve(base);
  assert.equal(found.streamUrl, `${base}/radio`);
  assert.equal(found.favicon, 'https://x/logo.png');
  const none = await r.createResolver({ lookup: empty, sniff: async () => ({ candidates: [], tlsFailed: true }) }).resolve(base);
  assert.deepEqual(none, { notFound: true, tlsBlocked: true });
});

test('slow sites end at the time limit', async (t) => {
  const base = await serve(t, (req, res) => { if (req.method === 'HEAD') page(res); });
  const start = Date.now();
  assert.equal((await r.createResolver({ lookup: empty, timeout: 300 }).resolve(base)).notFound, true);
  assert.ok(Date.now() - start < 3000);
});

test('directory rows', () => {
  const [a, ...rest] = parseStations([{ name: ' A ', url: 'http://a', url_resolved: '', geo_distance: 1500, hls: 1 }, { name: '', url: 'http://b' }, { name: 'C', url: 'javascript:1' }, null]);
  assert.equal(rest.length, 0);
  assert.equal(a.name, 'A');
  assert.equal(a.distanceKm, 1.5);
  assert.equal(a.hls, true);
});

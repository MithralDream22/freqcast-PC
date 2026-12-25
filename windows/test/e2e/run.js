'use strict';
// Starts the real program against local radio stations and uses it like a person would.
// `npm run e2e` (on Linux: `xvfb-run -a npm run e2e`). Needs ffmpeg. Pictures land in test/e2e/out.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { startServers } = require('./servers');

const ROOT = path.join(__dirname, '../..');
const OUT = path.join(__dirname, 'out');
const PACKED = process.env.FREQCAST_EXE;
/** Lists the systemd timers, or null where no user session of systemd runs. */
const userTimers = (() => {
  if (process.platform !== 'linux') return null;
  const list = () => execFileSync('systemctl', ['--user', 'list-timers', '--all', '--full', '--no-pager'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  try { list(); return list; } catch { return null; }
})();
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// `run.js alarm` runs only the steps with that word, `run.js -alarm` all others, so two runs can share the work.
const filter = process.argv[2] ?? '';
const wanted = (name) => (filter.startsWith('-') ? !name.includes(filter.slice(1)) : name.includes(filter));

async function until(what, check, ms = 12_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await wait(100);
  }
  throw new Error(`${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'freqcast-e2e-'));
  const servers = await startServers(path.join(temp, 'media'));
  const data = path.join(temp, 'data');
  const clips = path.join(temp, 'clips');
  fs.mkdirSync(data);
  const env = { ...process.env, FREQCAST_DATA: data, FREQCAST_DIRECTORY_URL: servers.base, FREQCAST_LOCATION: '52.5,13.4' };
  for (const k of Object.keys(env)) if (/proxy/i.test(k)) delete env[k];
  const problems = [];
  let electron;
  let page;

  const launch = async (...args) => {
    electron = await _electron.launch({ executablePath: PACKED || require('electron'), args: [...(PACKED ? [] : [ROOT]), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--lang=en-US', ...args], env });
    page = await electron.firstWindow();
    page.on('pageerror', (e) => problems.push(`page error: ${e.stack}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) problems.push(`console: ${m.text()}`); });
    await page.waitForSelector('body[data-ready]').catch((error) => { throw new Error([error.message, ...problems].join('\n')); });
  };
  // Taken from the window itself, because the browser driver cuts off enlarged pages.
  const shot = async (name) => {
    await wait(120);
    const data = await electron.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')).catch(() => null);
    if (!data) return; // Now and then the graphics process has no picture. It is only for people to look at.
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const get = (expression) => page.evaluate(expression);
  const state = () => get('app.player.state');
  const text = (selector) => page.locator(selector).first().innerText();
  const tab = (name) => page.click(`[data-tab="${name}"]`);
  const answer = (method, filePath) => electron.evaluate(({ dialog }, [m, f]) => { dialog[m] = async () => ({ canceled: false, filePath: f, filePaths: [f] }); }, [method, filePath]);
  const play = async (name) => { await tab('library'); await page.locator('#content .item', { hasText: name }).first().dblclick(); };
  /** Loudness of what comes out of the speakers. */
  const level = () => get('(() => { const d = new Uint8Array(app.player.analyser.fftSize); app.player.analyser.getByteTimeDomainData(d); return Math.max(...d) - Math.min(...d); })()');
  const add = async (link) => { await tab('discover'); await page.fill('#content form input', link); await page.click('#content form button'); };

  const steps = {
    async 'first start shows the curated stations'() {
      await page.waitForSelector('.now-list button');
      assert.equal(await page.locator('.now-list button').count(), 6);
      assert.equal(await get('app.sleep'), null);
      await shot('01-first-start');
    },
    async 'add stations from the directory'() {
      await tab('discover');
      await page.locator('.results.item', { hasText: 'Harbour Jazz' }).getByText('Add', { exact: true }).click();
      await page.locator('.results.item', { hasText: 'Hill Radio' }).getByText('Add', { exact: true }).click();
      await until('added', () => get('app.state.stations.length === 8'));
      await until('icon loaded', () => get("app.state.stations.find((s) => s.name === 'Harbour Jazz').icon?.startsWith('file:')"));
      await page.fill('.suggest input[type="search"]', 'certif');
      await until('search', async () => (await page.locator('.results.item').count()) === 1);
      await page.click('[data-by="tag"]');
      await page.locator('.suggest input[type="search"]').pressSequentially('jaz');
      await page.locator('.suggest .menu button').first().waitFor();
      assert.match(await text('.suggest .menu button'), /smooth jazz/);
      await page.locator('.suggest .menu button', { hasText: /^jazz/ }).click();
      await until('genre search', async () => (await page.locator('.results.item').count()) === 1);
      await page.click('[data-by="country"]');
      await page.getByRole('button', { name: 'France' }).click();
      await until('country search', async () => /Hill Radio/.test(await text('.results.item')));
      await page.fill('.suggest input[type="search"]', 'Germany');
      await until('typed country', async () => /Harbour Jazz/.test(await text('.results.item')));
      await page.click('[data-by="language"]');
      await page.getByRole('button', { name: 'French' }).click();
      await until('language search', async () => /Hill Radio/.test(await text('.results.item')));
      await page.getByRole('button', { name: 'Near me' }).click();
      await page.click('dialog .main');
      await until('nearby', async () => /3\.2 km/.test(await text('.results.item')));
      await page.click('[data-by="name"]');
      await page.fill('.suggest input[type="search"]', '');
      await until('popular again', async () => (await page.locator('.results.item').count()) === 3);
      await shot('02-discover');
    },
    async 'a pasted website gives its stream'() {
      await add(`${servers.base}/station`);
      await page.waitForSelector('dialog');
      assert.equal(await page.inputValue('dialog input'), `${servers.base}/aac`);
      await page.click('dialog .emoji button >> nth=5');
      await shot('03-add-station');
      await page.click('dialog footer .main');
      await until('saved', () => get("app.state.stations.some((s) => s.streamUrl.endsWith('/aac') && s.icon === '🎸' && s.homepage.endsWith('/station'))"));
      await until('closed', async () => !(await page.locator('dialog').count()));
      await add(`${servers.base}/nothing`);
      await until('message', async () => /./.test(await text('#content [role=status]')) && !(await page.locator('#content form button').isDisabled()), 40_000);
      assert.equal(await page.locator('dialog').count(), 0);
    },
    async 'plays a station with its song title'() {
      await play('Harbour Jazz');
      await until('playing', async () => await state() === 'playing');
      await until('sound', async () => await level() > 10);
      await tab('now');
      await until('title', async () => (await text('#now-title')) === 'Blue Harbour – First Light');
      await wait(2500);
      await shot('04-playing');
      servers.state.title = "Second Song's Name";
      await until('new title', async () => (await text('#now-title')) === "Second Song's Name", 15_000);
      assert.ok(servers.state.clicks.includes('u-1'));
      assert.match(await text('#status-state'), /Playing/i);
    },
    async 'rewinds, pauses and goes live again'() {
      assert.equal(await get('app.player.isLive'), true);
      await until('enough sound', () => get('app.player.end - app.player.start > 14000'), 20_000);
      await get('document.activeElement.blur()');
      await page.keyboard.press('ArrowLeft');
      await until('ten seconds back', () => get('!app.player.isLive && app.player.state === "playing"'));
      await until('time behind live', async () => /−/.test(await text('#status-time')));
      await shot('05-rewound');
      await page.keyboard.press('Space');
      await until('paused', async () => await state() === 'paused');
      const at = await get('app.player.position');
      await wait(1500);
      assert.equal(await get('app.player.position'), at);
      await page.keyboard.press('Space');
      await until('resumed', () => get(`app.player.state === "playing" && app.player.position > ${at}`));
      assert.ok(await get('app.player.position') < at + 4000);
      const box = await page.locator('#seek').boundingBox();
      await page.mouse.click(box.x + box.width * 0.2, box.y + box.height / 2);
      await until('jumped', () => get('app.player.state === "playing" && app.player.position < app.player.end * 0.6'));
      await page.click('#go-live');
      await until('live', () => get('app.player.isLive && app.player.state === "playing"'));
    },
    async 'saves the last minute as a sound file'() {
      await get(`host.call('setSettings', { clipFolder: ${JSON.stringify(clips)} })`);
      await page.click('[data-action="clipMenu"]');
      await shot('06-clip-menu');
      await page.click('#popup button >> nth=0');
      const file = await until('file', () => fs.readdirSync(clips)[0]);
      assert.match(file, /^Harbour Jazz - .*\.mp3$/);
      await until('whole file', () => fs.statSync(path.join(clips, file)).size > 100_000);
    },
    async 'reconnects by itself'() {
      servers.state.refuse = true;
      servers.drop();
      await until('reconnecting', () => get("app.player.recorder.state === 'reconnecting'"));
      await wait(1500);
      servers.state.refuse = false;
      await until('back', () => get("app.player.recorder.state === 'live' && app.player.state === 'playing'"), 25_000);
      const before = await get('app.player.position');
      await until('moving', () => get(`app.player.position > ${before + 800}`));
    },
    async 'plays HLS, AAC and old Shoutcast stations'() {
      await play('Hill Radio');
      await until('hls plays', () => get('app.player.state === "playing" && !!app.player.hls'), 20_000);
      await until('hls sound', async () => await level() > 10);
      assert.equal(await get('app.player.canClip'), false);
      await play('Page Radio');
      await until('aac plays', () => get('app.player.state === "playing" && app.player.recorder.format === "aac"'));
      await until('aac sound', async () => await level() > 10);
      const saved = await get(`host.call('saveStation', { name: 'Old Tower', streamUrl: '${servers.oldBase}/' })`);
      assert.ok(saved.station, JSON.stringify(saved));
      await until('in the list', () => get("app.state.stations.some((s) => s.name === 'Old Tower')"));
      await play('Old Tower');
      await until('old station plays', () => get('app.player.state === "playing" && app.player.station.name === "Old Tower"'));
      await until('old station sound', async () => await level() > 10);
    },
    async 'a broken station says what is wrong'() {
      await get(`host.call('saveStation', { name: 'Just a page', streamUrl: '${servers.base}/nothing' })`);
      await until('in the list', () => get("app.state.stations.some((s) => s.name === 'Just a page')"));
      await play('Just a page');
      await until('failed', async () => await state() === 'failed');
      await tab('now');
      assert.ok((await text('#viz-message')).length > 10);
      await shot('07-error');
      await get("host.call('removeStation', app.station(app.player.station.id).id)");
    },
    async 'library: search, order, edit, delete and undo'() {
      await tab('library');
      await page.fill('#content input[type=search]', 'harbour');
      assert.equal(await page.locator('#content .item').count(), 1);
      await page.fill('#content input[type=search]', 'certificate');
      await until('directory results', async () => /Old Certificate/.test(await text('.results.item')));
      await page.fill('#content input[type=search]', '');
      const names = () => get('app.state.stations.map((s) => s.name)');
      const before = await names();
      await page.locator('#content .item >> nth=0').click();
      await page.keyboard.press('Alt+ArrowDown');
      await until('moved', async () => (await names())[1] === before[0]);
      await page.keyboard.press('Alt+ArrowUp');
      await until('moved back', async () => (await names())[0] === before[0]);
      await page.locator('#content .item >> nth=0').dragTo(page.locator('#content .item >> nth=3'), { targetPosition: { x: 100, y: 34 } });
      await until('dragged', async () => (await names())[3] === before[0]);
      const row = page.locator('#content .item', { hasText: 'Page Radio' });
      await row.click();
      await page.keyboard.press('F2');
      await page.locator('dialog input').nth(1).fill('Harbour Jazz');
      await page.click('dialog footer .main');
      await until('name taken', async () => (await text('dialog .error')).length > 3);
      await page.locator('dialog input').nth(1).fill('Page Radio Two');
      await page.click('dialog footer .main');
      await until('renamed', async () => (await names()).includes('Page Radio Two'));
      await until('closed', async () => !(await page.locator('dialog').count()));
      await page.locator('#content .item', { hasText: 'Page Radio Two' }).click({ button: 'right' });
      await shot('08-library-menu');
      await page.keyboard.press('Escape');
      const count = (await names()).length;
      await page.locator('#content .item', { hasText: 'Page Radio Two' }).click();
      await page.keyboard.press('Delete');
      await until('deleted', async () => (await names()).length === count - 1);
      await page.locator('.toast button', { hasText: 'Undo' }).click();
      await until('restored', async () => (await names()).length === count);
      await page.getByRole('button', { name: 'Grid', exact: true }).click();
      await until('grid', async () => await page.locator('.tile').count() === count);
      await shot('09-library-grid');
      await page.getByRole('button', { name: 'List', exact: true }).click();
    },
    async 'export and import'() {
      const file = path.join(temp, 'stations.json');
      await answer('showSaveDialog', file);
      await answer('showOpenDialog', file);
      await tab('settings');
      await page.getByRole('button', { name: /^Export/ }).click();
      await until('written', () => fs.existsSync(file) && fs.statSync(file).size > 100);
      const id = await get("app.state.stations.find((s) => s.name === 'Page Radio Two').id");
      await get(`host.call('removeStation', ${id})`);
      await page.getByRole('button', { name: /^Import/ }).click();
      await until('imported', () => get("app.state.stations.some((s) => s.name === 'Page Radio Two')"));
    },
    async 'starts at login on Linux'() {
      if (process.platform !== 'linux') return;
      const box = page.locator('#content .check input').first();
      await tab('settings');
      await box.check();
      await until('entry', () => get("app.startWithWindows"));
      const entry = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'freqcast.desktop');
      assert.match(fs.readFileSync(entry, 'utf8'), /^Exec=".+" (".+" )?--hidden$/m);
      await box.uncheck();
      await until('entry removed', () => !fs.existsSync(entry));
    },
    async 'sleep timer fades and stops'() {
      await play('Harbour Jazz');
      await until('playing', async () => await state() === 'playing');
      await page.click('[data-action="sleepMenu"]');
      await page.locator('#popup button').first().click();
      await until('running', async () => /14:5|15:0/.test(await text('#sleep-label')));
      await get('app.sleep.until = Date.now() + 5000');
      await until('quieter', () => get('app.player.audio.volume < app.player.volume * 0.45'));
      await until('stopped', async () => await state() === 'idle');
      assert.equal(await get('app.sleep'), null);
    },
    async 'alarm rings at its time'() {
      await tab('alarms');
      await page.click('#content .bar .main');
      await page.selectOption('dialog .clock select >> nth=0', '06');
      await page.selectOption('dialog .clock select >> nth=1', '45');
      await page.locator('dialog .day-row button').first().click();
      await shot('10-alarm-window');
      await page.click('dialog footer .main');
      await until('saved', () => get('app.state.alarms.length === 1'));
      if (process.platform === 'win32') {
        const tasks = () => execFileSync('schtasks', ['/Query', '/FO', 'CSV', '/V']).toString();
        await until('scheduled task', () => /Freqcast\\[0-9a-f]{8}-\d+/.test(tasks()));
        console.log(`     ${tasks().split('\n').find((l) => l.includes('Freqcast')).slice(0, 300)}`);
      }
      if (userTimers) {
        await until('timer', () => /freqcast-alarm-\w+-\d+\.timer/.test(userTimers()));
        const unit = userTimers().match(/freqcast-alarm-\S+\.timer/)[0];
        console.log(`     ${unit}: ${execFileSync('systemctl', ['--user', 'show', unit, '-p', 'ActiveState,WakeSystem,NextElapseUSecRealtime']).toString().replaceAll('\n', ' ')}`);
      }
      await get("app.setSleep(30, true)");
      await shot('11-alarms');
      // The next full minute may be up to 60 s away, so the clock itself is asked to ring.
      const soon = new Date(Date.now() + 61_000);
      const time = `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}`;
      const id = await get("app.state.stations.find((s) => s.name === 'Harbour Jazz').id");
      await get(`host.call('saveAlarm', { id: null, time: '${time}', days: [], stationId: ${id}, enabled: true })`);
      await until('rings', () => get('!!app.alarm && app.player.state === "playing"'), 125_000);
      await shot('12-alarm-ringing');
      await until('one-time alarm is off again', () => get(`!app.state.alarms.find((a) => a.time === '${time}').enabled`));
      await page.locator('.toast button', { hasText: 'Stop' }).click();
      await until('stopped', async () => await state() === 'idle' && await get('!app.alarm'));
      await get("app.state.alarms.forEach((a) => host.call('removeAlarm', a.id))");
      if (userTimers) await until('timers removed', () => !userTimers().includes('freqcast-alarm-'));
      if (process.platform === 'win32') await until('tasks removed', () => !execFileSync('schtasks', ['/Query', '/FO', 'CSV']).toString().includes('Freqcast'));
    },
    async 'menus and keyboard'() {
      await page.click('#menubar button >> nth=0');
      await page.keyboard.press('ArrowRight');
      await until('view menu', async () => /Always on top/i.test(await text('#popup')));
      await shot('13-menu');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+2');
      assert.equal(await get('app.current'), 'library');
      const quiet = await get('app.player.volume');
      await get('document.activeElement.blur()');
      await page.keyboard.press('-');
      assert.ok(await get('app.player.volume') < quiet);
      await page.keyboard.press('m');
      assert.equal(await get('app.player.audio.muted'), true);
      await page.keyboard.press('m');
    },
    async 'skins and compact player'() {
      await play('Harbour Jazz');
      await until('playing', async () => await state() === 'playing');
      await tab('skins');
      await shot('14-skins');
      for (const skin of ['amber', 'night', 'sea', 'pine', 'violet', 'rose']) {
        await page.locator(`[data-name="${skin}"]`).dblclick();
        await until(skin, () => get(`document.documentElement.dataset.skin === '${skin}'`));
        await tab(skin === 'amber' ? 'now' : skin === 'sea' ? 'settings' : skin === 'rose' ? 'discover' : 'library');
        await wait(150);
        await shot(`15-skin-${skin}`);
        await tab('skins');
      }
      await page.locator('[data-name="blue"]').click();
      await page.click('#content .bar .main');
      const full = await get('innerWidth');
      await page.click('.pill[data-action="compact"]');
      await until('small window', () => get('innerWidth === 420 && innerHeight === 150'));
      await shot('16-compact');
      await page.click('.compact-player [data-action="compact"]');
      await until('large window', () => get(`Math.abs(innerWidth - ${full}) <= 2`));
      for (const kind of ['bars', 'scope', 'logo', 'starburst']) {
        await get(`host.call('setSettings', { visualization: '${kind}' })`);
        await tab('now');
        await wait(700);
        await shot(`17-viz-${kind}`);
      }
    },
    async 'other languages fit'() {
      for (const language of ['ru', 'es', 'zh', 'de']) {
        await tab('settings');
        await get(`host.call('setSettings', { language: '${language}' })`);
        await until(language, () => get(`document.documentElement.lang === '${language}'`));
        await wait(200);
        for (const name of ['settings', 'library', 'discover', 'alarms', 'skins', 'now']) {
          await tab(name);
          await shot(`18-${language}-${name}`);
          const wide = await get("[...document.querySelectorAll('#content .btn, .tabs button, .pill')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)");
          assert.deepEqual(wide, [], `${language} ${name}`);
        }
      }
      // Still German here: names of countries and languages may be typed in the reader's own language.
      await tab('discover');
      await page.click('[data-by="country"]');
      await page.fill('.suggest input[type="search"]', 'Frankreich');
      await until('land', async () => /Hill Radio/.test(await text('.results.item')) && (await page.locator('.results.item').count()) === 1);
      await shot('18-de-country');
      await page.click('[data-by="language"]');
      await page.fill('.suggest input[type="search"]', 'Französisch');
      await until('sprache', async () => /Hill Radio/.test(await text('.results.item')) && (await page.locator('.results.item').count()) === 1);
      await page.click('[data-by="name"]');
      for (let i = 0; i < 5; i++) {
        await page.click(`#menubar button >> nth=${i}`);
        await shot(`18-de-menu-${i}`);
        await page.keyboard.press('Escape');
      }
      for (const [name, open] of [['add', () => { app.editStation(null); }], ['alarm', () => { app.screens.alarms.edit(null); }], ['near', () => { app.ask(t('locationTitle'), t('locationText'), t('continue')); }]]) {
        await page.evaluate(open);
        await page.waitForSelector('dialog');
        await shot(`18-de-window-${name}`);
        await page.click('dialog footer button >> nth=1');
      }
      const full = await get('innerWidth');
      await page.click('.pill[data-action="compact"]');
      await until('small window', () => get('innerWidth === 420'));
      await shot('18-de-compact');
      await page.click('.compact-player [data-action="compact"]');
      await until('large window', () => get(`Math.abs(innerWidth - ${full}) <= 2`));
      for (const [size, zoom] of [['huge', 1.5], ['normal', 1], ['large', 1.25]]) {
        await get(`host.call('setSettings', { textSize: '${size}' })`);
        // On a small screen the text only grows as far as the window still fits.
        await until(size, async () => {
          const [wanted, width] = await electron.evaluate(({ BrowserWindow, screen }, z) => {
            const { width: w, height } = screen.getPrimaryDisplay().workArea;
            const win = BrowserWindow.getAllWindows()[0];
            return [Math.min(z, Math.max(1, Math.min(w / 940, height / 600))), win.getContentSize()[0]];
          }, zoom);
          const inner = await get('innerWidth');
          return Math.abs(width / inner - wanted) < 0.02 && inner >= 936;
        });
      }
      await get("host.call('setSettings', { language: 'en' })");
      await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 600));
      await wait(300);
      await tab('discover');
      await shot('19-smallest');
      await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
      await wait(300);
      await tab('now');
      await shot('20-large');
    },
    async 'remembers everything and starts the last station'() {
      await get("host.call('setSettings', { launch: 'last', skin: 'amber', volume: 0.4, closeToTray: true })");
      const count = await get('app.state.stations.length');
      await page.click('.titlebar .close');
      await until('hidden, still running', () => electron.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()));
      assert.equal(await state(), 'playing');
      await get("app.set({ closeToTray: false })");
      await electron.close();
      await launch();
      assert.equal(await get('app.state.stations.length'), count);
      assert.equal(await get('document.documentElement.dataset.skin'), 'amber');
      await until('plays again', () => get('app.player.state === "playing" && app.player.station.name === "Harbour Jazz"'));
      assert.ok(await get('Math.abs(app.player.audio.volume - 0.4) < 0.001'));
    },
    async 'a scheduled task opens the program ringing'() {
      const id = await get("app.state.stations.find((s) => s.name === 'Harbour Jazz').id");
      await get(`host.call('saveAlarm', { id: null, time: '03:33', days: [2], stationId: ${id}, enabled: true })`);
      const alarm = await until('saved', () => get("app.state.alarms.find((a) => a.time === '03:33')?.id"));
      await electron.close();
      await launch(`--alarm=${alarm}`);
      await until('rings', () => get('!!app.alarm && app.player.state === "playing"'));
      assert.match(await text('.toast'), /03:33/);
      await page.locator('.toast button', { hasText: 'Stop' }).click();
      await get(`host.call('removeAlarm', ${alarm})`);
      await until('removed', () => get(`!app.state.alarms.some((a) => a.id === ${alarm})`));
    },
    async 'a script-made player is found'() {
      const result = await get(`host.call('resolve', '${servers.base}/scripted')`);
      assert.equal(result.found?.streamUrl, `${servers.base}/aac`, JSON.stringify(result));
    },
  };

  let failed = 0;
  try {
    await launch();
    for (const [name, run] of Object.entries(steps)) {
      if (!wanted(name) && !name.startsWith('add stations')) continue;
      const from = Date.now();
      try {
        await run();
        console.log(`ok   ${name} (${Date.now() - from} ms)`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${name}: ${error.message.slice(0, 700)}`);
        await shot(`fail-${failed}`).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await get("document.querySelector('dialog')?.close()").catch(() => {});
      }
    }
  } finally {
    await electron?.close().catch(() => {});
    servers.close();
    await wait(500);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
  for (const p of problems) console.log(p);
  process.exit(failed || problems.length ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });

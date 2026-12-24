'use strict';
// Keeps one station connected and holds its latest audio in memory, so the player can pause,
// rewind and save clips. Reconnects after a drop (ADR-0071).
const { EventEmitter } = require('node:events');
const { STREAM_USER_AGENT, request, isTlsError } = require('./net');
const { FrameSplitter } = require('./frames');

const PIECE_MS = 250;
const SLICE_BYTES = 2048;
const STALL_MS = 20_000;
const GIVE_UP_MS = 5 * 60_000;
const FIRST_GIVE_UP_MS = 30_000;
const HEALTHY_MS = 30_000;
const PLAYLIST_TYPES = /mpegurl|scpls/i;

/** Splits Shoutcast/Icecast titles out of the audio. `interval` 0 means there are none. */
class IcySplitter {
  constructor(interval, onTitle) { Object.assign(this, { interval, onTitle, audioLeft: interval, metaLeft: 0, meta: [] }); }

  push(chunk) {
    if (!this.interval) return chunk;
    const audio = [];
    let i = 0;
    while (i < chunk.length) {
      if (this.metaLeft) {
        const part = chunk.subarray(i, i + this.metaLeft);
        this.meta.push(Buffer.from(part));
        this.metaLeft -= part.length;
        i += part.length;
        if (!this.metaLeft) { this.#title(Buffer.concat(this.meta)); this.meta = []; }
      } else if (!this.audioLeft) {
        this.metaLeft = chunk[i++] * 16;
        this.audioLeft = this.interval;
      } else {
        const part = chunk.subarray(i, i + this.audioLeft);
        audio.push(part);
        this.audioLeft -= part.length;
        i += part.length;
      }
    }
    return Buffer.concat(audio);
  }

  #title(bytes) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = bytes.toString('latin1'); }
    const title = /StreamTitle='(.*?)';/s.exec(text.replace(/\0+$/, ';'))?.[1].trim();
    if (title) this.onTitle(title);
  }
}

/**
 * Events: `change` when `status()` has news, `data` when audio arrived, `end` when stopped.
 * `format` is `mp3`, `aac`, or `raw` for anything else, which plays but cannot be rewound.
 */
class Recorder extends EventEmitter {
  constructor({ url, maxBytes }) {
    super();
    this.setMaxListeners(50);
    Object.assign(this, { url, maxBytes, state: 'connecting', error: null, format: null, kbps: 0, pieces: [], bytes: 0, endMs: 0, firstPiece: 0, titles: [], connections: 0, stopped: false });
    this.splitter = new FrameSplitter();
    this.pending = { parts: [], ms: 0 };
  }

  start() { this.#run(); return this; }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.abort?.abort();
    this.wake?.();
    this.pieces = [];
    this.emit('end');
  }

  get startMs() { return this.pieces[0]?.ms ?? this.endMs; }

  titleAt(ms) { return this.titles.findLast((t) => t.ms <= ms)?.title ?? null; }

  status() {
    const { state, error, format, kbps, startMs, endMs, titles, connections, hlsUrl } = this;
    return { state, error, format, kbps: Math.round(kbps), startMs, endMs, titles, connections, hlsUrl: hlsUrl ?? null };
  }

  #set(state, error = null) {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.emit('change');
  }

  async #run() {
    let failingSince = Date.now();
    let delay = 200;
    while (!this.stopped) {
      const before = Date.now();
      this.gotAudio = false;
      const error = await this.#connect().then(() => null, (e) => e);
      if (this.stopped || this.state === 'hls') return;
      if (this.gotAudio) {
        failingSince = Date.now();
        if (Date.now() - before > HEALTHY_MS) delay = 200;
      }
      const limit = this.endMs || this.connections ? GIVE_UP_MS : FIRST_GIVE_UP_MS;
      if (error?.fatal || Date.now() - failingSince > limit) return this.#set('failed', error?.reason ?? (isTlsError(error) ? 'tls' : 'network'));
      this.#set(this.connections ? 'reconnecting' : 'connecting');
      await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, delay); });
      delay = Math.min(delay * 2, 15_000);
    }
  }

  /** Skips the rest of the waiting time, for when the network comes back. */
  retryNow() { this.wake?.(); }

  async #connect() {
    const abort = this.abort = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(), STALL_MS); };
    alive();
    try {
      const response = await request(this.url, { headers: { 'User-Agent': STREAM_USER_AGENT, 'Icy-MetaData': '1' }, signal: abort.signal });
      if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { reason: `http${response.status}`, fatal: [401, 403, 404, 410].includes(response.status) && !this.connections });
      const type = response.headers.get('content-type') ?? '';
      if (PLAYLIST_TYPES.test(type)) return await this.#playlist(response);
      if (/text\/html/i.test(type)) throw Object.assign(new Error('not audio'), { reason: 'notAudio', fatal: !this.connections });
      this.splitter.reset();
      let icy = new IcySplitter(Number(response.headers.get('icy-metaint')) || 0, (title) => this.#addTitle(title));
      let head = Buffer.alloc(0);
      let headDone = false;
      const raw = /ogg|opus|flac|wav|webm|mp4/i.test(type);
      if (raw) this.#setRaw(type);
      this.connections++;
      for await (const value of response.body) {
        alive();
        if (this.stopped) return;
        let chunk = Buffer.from(value);
        if (!headDone) {
          // An old Shoutcast server answers "ICY 200 OK", and its headers can arrive as part of the body.
          head = Buffer.concat([head, chunk]);
          if (head.length < 4) continue;
          if (head.toString('latin1', 0, 4) === 'ICY ') {
            const end = head.indexOf('\r\n\r\n');
            if (end < 0 && head.length < 16_384) continue;
            const metaint = Number(/icy-metaint:\s*(\d+)/i.exec(head.toString('latin1', 0, Math.max(end, 0)))?.[1]) || 0;
            icy = new IcySplitter(metaint, (title) => this.#addTitle(title));
            head = head.subarray(end + 4);
          }
          headDone = true;
          chunk = head;
        }
        // Small slices keep titles and rewind positions exact when a server sends a big burst.
        for (let i = 0; i < chunk.length; i += SLICE_BYTES) this.#audio(icy.push(chunk.subarray(i, i + SLICE_BYTES)), type);
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  /** The saved address is a playlist: use the stream inside, or hand HLS to the player. */
  async #playlist(response) {
    const text = await response.text();
    if (text.includes('#EXT-X-')) {
      this.hlsUrl = response.url || this.url;
      this.#set('hls');
      return;
    }
    const inner = /^(?:File\d+=)?\s*(https?:\/\/\S+)/im.exec(text)?.[1];
    if (!inner || inner === this.url || this.followed > 3) throw Object.assign(new Error('empty playlist'), { reason: 'notAudio', fatal: true });
    this.followed = (this.followed ?? 0) + 1;
    this.url = inner;
    return this.#connect();
  }

  #setRaw(type) {
    this.format = 'raw';
    this.contentType = type.split(';')[0].trim() || 'application/octet-stream';
  }

  #audio(bytes, type) {
    if (!bytes.length) return;
    if (this.format === 'raw') {
      this.#add(bytes, 0);
    } else {
      const { data, ms, kbps } = this.splitter.push(bytes);
      if (!data.length) {
        // Nothing recognisable in this much data: let the player try it as it is.
        if (!this.format && this.splitter.scanned > 65_536) this.#setRaw(type);
        return;
      }
      if (!this.format) {
        this.format = this.splitter.format;
        this.contentType = this.format === 'mp3' ? 'audio/mpeg' : 'audio/aac';
      }
      this.kbps = this.kbps ? this.kbps * 0.98 + kbps * 0.02 : kbps;
      this.pending.parts.push(data);
      this.pending.ms += ms;
      if (this.pending.ms < PIECE_MS) return;
      this.#add(Buffer.concat(this.pending.parts), this.pending.ms);
      this.pending = { parts: [], ms: 0 };
    }
    this.gotAudio = true;
    this.#set('live');
    this.emit('data');
  }

  #add(data, ms) {
    this.pieces.push({ data, ms: this.endMs });
    this.endMs += ms;
    this.bytes += data.length;
    while (this.bytes > this.maxBytes && this.pieces.length > 1) {
      this.bytes -= this.pieces.shift().data.length;
      this.firstPiece++;
    }
    const oldest = this.titles.findLastIndex((t) => t.ms <= this.startMs);
    if (oldest > 0) this.titles.splice(0, oldest);
  }

  #addTitle(title) {
    if (this.titles.at(-1)?.title === title) return;
    this.titles.push({ ms: this.endMs + this.pending.ms, title });
    this.emit('change');
  }

  /** Index of the piece playing at `ms`, within what is still held. */
  #indexAt(ms) {
    let low = 0;
    let high = this.pieces.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.pieces[mid].ms <= ms) low = mid; else high = mid - 1;
    }
    return Math.max(low, 0);
  }

  /** Audio from `ms` on, without end: waits for new pieces until the recorder or `signal` stops. */
  async* read(ms, signal) {
    let next = this.firstPiece + this.#indexAt(ms);
    while (!this.stopped && !signal.aborted) {
      next = Math.max(next, this.firstPiece);
      const piece = this.pieces[next - this.firstPiece];
      if (piece) { next++; yield piece.data; continue; }
      await new Promise((resolve) => {
        const done = () => { this.off('data', done); this.off('end', done); signal.removeEventListener('abort', done); resolve(); };
        this.on('data', done); this.on('end', done); signal.addEventListener('abort', done);
      });
    }
  }

  /** The `lengthMs` before `endMs` as one file, or null when there is nothing to save. */
  clip(lengthMs, endMs = this.endMs) {
    if (this.format !== 'mp3' && this.format !== 'aac') return null;
    const until = Math.min(endMs, this.endMs);
    const pieces = this.pieces.filter((p) => p.ms >= until - lengthMs && p.ms < until);
    return pieces.length ? { data: Buffer.concat(pieces.map((p) => p.data)), extension: this.format } : null;
  }
}

module.exports = { Recorder, IcySplitter };

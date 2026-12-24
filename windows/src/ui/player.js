'use strict';
/* global Hls, host */
// Plays the current station. Ordinary streams come from the recorder in the main process, which
// allows rewinding. HLS streams are played by hls.js and can be rewound as far as they are held.
//
// States: idle, connecting, playing, paused, reconnecting, failed. Times are in milliseconds.

const HLS_GIVE_UP_MS = 5 * 60_000;
const LIVE_SLACK_MS = 8_000;
const BUFFER_MINUTES = { 15: 12, 30: 25, 60: 50, 120: 100 };

class Player extends EventTarget {
  constructor(base) {
    super();
    Object.assign(this, { base, state: 'idle', error: null, station: null, session: 0, recorder: null, hls: null, opened: 0, pausedAt: null, fade: 1, volume: 1, muted: false });
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.context = new AudioContext({ latencyHint: 'playback' });
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.context.createMediaElementSource(this.audio).connect(this.analyser);
    this.analyser.connect(this.context.destination);
    this.audio.addEventListener('playing', () => { if (this.station && this.state !== 'paused') this.#set('playing'); });
    this.audio.addEventListener('waiting', () => { if (this.state === 'playing') this.#set(this.recorder?.state === 'reconnecting' ? 'reconnecting' : 'connecting'); });
    this.audio.addEventListener('error', () => this.#audioError());
    this.audio.addEventListener('ended', () => { if (this.recorder && !['idle', 'paused', 'failed'].includes(this.state)) this.#open(this.position); });
    host.on('recorder', (status) => { if (status.session === this.session) this.#recorded(status); });
    addEventListener('online', () => { host.call('retry'); if (this.hls && this.state === 'reconnecting') this.hls.startLoad(); });
  }

  #set(state, error = null) {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.dispatchEvent(new Event('change'));
  }

  get active() { return !['idle', 'failed'].includes(this.state); }
  get rewindable() { return this.active && (this.hls ? this.end - this.start > 5000 : ['mp3', 'aac'].includes(this.recorder?.format)); }
  get canClip() { return this.active && ['mp3', 'aac'].includes(this.recorder?.format); }

  get start() { return this.hls ? (this.audio.buffered.length ? this.audio.buffered.start(0) * 1000 : 0) : this.recorder?.startMs ?? 0; }
  get end() {
    if (!this.hls) return this.recorder?.endMs ?? 0;
    const live = this.hls.liveSyncPosition;
    return live ? live * 1000 : this.audio.currentTime * 1000;
  }
  get position() {
    if (this.pausedAt !== null) return this.pausedAt;
    return this.hls ? this.audio.currentTime * 1000 : this.opened + this.audio.currentTime * 1000;
  }
  get behind() { return this.rewindable ? Math.max(0, this.end - this.position) : 0; }
  get isLive() { return this.behind < LIVE_SLACK_MS + (this.lag ?? 0); }
  get title() {
    const titles = this.recorder?.titles ?? [];
    return titles.findLast((x) => x.ms <= this.position + 500)?.title ?? titles[0]?.title ?? null;
  }

  async play(station) {
    this.#release();
    this.station = station;
    this.fade = 1;
    this.applyVolume();
    this.#set('connecting');
    this.dispatchEvent(new Event('change'));
    this.context.resume();
    const wanted = this.request = {};
    const reply = await host.call('play', station.id);
    if (this.request !== wanted) return;
    if (!reply) { this.#set('failed', 'network'); return; }
    this.session = reply.session;
    if (reply.hls) this.#playHls(reply.hls);
  }

  stop() {
    this.request = null;
    this.#release();
    host.call('stop');
    this.#set('idle');
  }

  pause() {
    if (!this.active || this.state === 'paused') return;
    // Audio that cannot be rewound starts again at the live point.
    if (!this.hls) {
      this.pausedAt = this.rewindable ? this.position : null;
      this.#clearAudio();
      if (this.pausedAt === null) { host.call('stop'); this.session = 0; }
    } else {
      this.audio.pause();
    }
    this.#set('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    this.context.resume();
    if (this.hls) {
      this.#set('connecting');
      if (this.audio.currentTime * 1000 < this.start) this.audio.currentTime = this.start / 1000;
      this.audio.play().catch(() => {});
    } else if (this.pausedAt === null) {
      this.play(this.station);
    } else {
      this.#open(this.pausedAt);
    }
  }

  toggle() {
    if (this.state === 'paused') this.resume();
    else if (this.active) this.pause();
    else if (this.station) this.play(this.station);
  }

  seek(ms) {
    if (!this.rewindable) return;
    const to = Math.max(this.start + 200, Math.min(ms, this.end - 1500));
    if (this.hls) this.audio.currentTime = to / 1000;
    else if (this.state === 'paused') this.pausedAt = to;
    else this.#open(to);
    this.dispatchEvent(new Event('change'));
  }

  goLive() {
    const paused = this.state === 'paused';
    this.seek(this.end - 2500);
    if (paused) this.resume();
  }

  setVolume(volume, muted) { this.volume = volume; this.muted = muted; this.applyVolume(); }
  applyVolume() { this.audio.volume = Math.min(1, this.volume * this.fade); this.audio.muted = this.muted; }

  #clearAudio() {
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
  }

  #release() {
    clearTimeout(this.retry);
    this.hls?.destroy();
    Object.assign(this, { hls: null, recorder: null, session: 0, pausedAt: null, opened: 0, openedConnection: 0, failingSince: null, lag: 0 });
    this.#clearAudio();
  }

  #open(ms) {
    this.opened = Math.max(ms, this.recorder.startMs);
    this.pausedAt = null;
    this.openedConnection = this.recorder.connections;
    this.#set('connecting');
    this.audio.src = `${this.base}/audio/${this.session}?from=${Math.floor(this.opened)}&n=${Math.random()}`;
    this.audio.play().catch(() => {});
  }

  #recorded(status) {
    const first = !this.recorder;
    this.recorder = status;
    if (status.state === 'hls') { this.recorder = null; this.#playHls(status.hlsUrl); return; }
    if (status.state === 'failed') { this.#clearAudio(); this.#set('failed', status.error); return; }
    if (this.state === 'paused') return;
    const enough = status.format === 'raw' || status.endMs - status.startMs >= 1000;
    if (status.state === 'live' && enough && !this.audio.getAttribute('src')) this.#open(Math.max(status.startMs, status.endMs - 4000));
    // A new connection of an Ogg stream starts a new file.
    else if (status.format === 'raw' && status.state === 'live' && status.connections !== this.openedConnection) this.play(this.station);
    if (status.state === 'reconnecting' && this.state === 'connecting') this.#set('reconnecting');
    if (first) this.dispatchEvent(new Event('change'));
  }

  #audioError() {
    if (!this.audio.getAttribute('src') || this.hls || !this.recorder) return;
    // One bad spot in the audio should not end playback; a second error in a row should.
    if (Date.now() - (this.lastError ?? 0) > 10_000) { this.lastError = Date.now(); this.#open(this.recorder.format === 'raw' ? 0 : this.end - 2500); return; }
    host.call('stop');
    this.#clearAudio();
    this.#set('failed', 'format');
  }

  #playHls(url) {
    const hls = this.hls = new Hls({ enableWorker: false, backBufferLength: (BUFFER_MINUTES[this.bufferMb] ?? 25) * 60, liveDurationInfinity: true });
    let delay = 500;
    hls.on(Hls.Events.MANIFEST_PARSED, () => { if (this.state !== 'paused') this.audio.play().catch(() => {}); });
    hls.on(Hls.Events.FRAG_BUFFERED, () => { delay = 500; this.failingSince = null; });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal || this.hls !== hls) return;
      this.failingSince ??= Date.now();
      const code = data.response?.code;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && Date.now() - this.failingSince < 10_000) { hls.recoverMediaError(); this.audio.play().catch(() => {}); return; }
      const gone = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR && [401, 403, 404, 410].includes(code);
      if (data.type !== Hls.ErrorTypes.NETWORK_ERROR || gone || Date.now() - this.failingSince > HLS_GIVE_UP_MS) {
        this.#release();
        this.#set('failed', gone ? `http${code}` : data.type === Hls.ErrorTypes.NETWORK_ERROR ? 'network' : 'format');
        return;
      }
      if (this.state !== 'paused') this.#set('reconnecting');
      this.retry = setTimeout(() => { if (hls.levels.length) hls.startLoad(); else hls.loadSource(url); }, delay);
      delay = Math.min(delay * 2, 15_000);
    });
    hls.loadSource(url);
    hls.attachMedia(this.audio);
  }
}

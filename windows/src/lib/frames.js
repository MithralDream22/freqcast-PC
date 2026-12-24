'use strict';
// Splits MP3 and AAC (ADTS) audio into whole frames. Every frame says how long it plays, which
// gives exact positions for rewinding and clean cuts for clips.

const MP3_RATES = [44100, 48000, 32000];
const V1 = { 3: [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], 2: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], 1: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] };
const V2 = { 3: [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], 2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
V2[1] = V2[2];
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function mp3Frame(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1] >> 3) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
  const layer = (b[i + 1] >> 1) & 3; // 3 = layer I, 2 = II, 1 = III
  const rateIndex = b[i + 2] >> 4;
  const sampleIndex = (b[i + 2] >> 2) & 3;
  if (version === 1 || layer === 0 || rateIndex === 0 || rateIndex === 15 || sampleIndex === 3) return null;
  const kbps = (version === 3 ? V1 : V2)[layer][rateIndex - 1];
  const hz = MP3_RATES[sampleIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const padding = (b[i + 2] >> 1) & 1;
  const samples = layer === 3 ? 384 : layer === 1 && version !== 3 ? 576 : 1152;
  const size = layer === 3 ? (Math.floor((12000 * kbps) / hz) + padding) * 4 : Math.floor((samples * 125 * kbps) / hz) + padding;
  return { size, ms: (samples * 1000) / hz, kbps };
}

function aacFrame(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0) return null;
  const hz = AAC_RATES[(b[i + 2] >> 2) & 15];
  const size = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
  if (!hz || size < 7) return null;
  const ms = (((b[i + 6] & 3) + 1) * 1024 * 1000) / hz;
  return { size, ms, kbps: (size * 8) / ms };
}

const HEADER = 7;
const PARSERS = { mp3: mp3Frame, aac: aacFrame };

class FrameSplitter {
  constructor() { this.reset(); }

  /** Call after a reconnect: the new connection starts in the middle of a frame. */
  reset() { this.rest = Buffer.alloc(0); this.locked = false; this.scanned = 0; }

  /** Returns `{data, ms, kbps}` holding the whole frames completed by `chunk`. */
  push(chunk) {
    const b = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    const parts = [];
    let ms = 0;
    let kbps = 0;
    let i = 0;
    while (i + HEADER <= b.length) {
      const frame = this.#frameAt(b, i);
      if (frame === 'more') break;
      if (!frame) { i++; this.locked = false; this.scanned++; continue; }
      if (i + frame.size > b.length) break;
      parts.push(b.subarray(i, i + frame.size));
      ms += frame.ms;
      kbps = frame.kbps;
      i += frame.size;
    }
    this.rest = Buffer.from(b.subarray(i));
    return { data: Buffer.concat(parts), ms, kbps };
  }

  /** Until locked, a frame only counts when another one of the same kind follows it. */
  #frameAt(b, i) {
    if (this.locked) return PARSERS[this.format](b, i);
    if (b[i] !== 0xff) return null;
    for (const format of this.format ? [this.format] : ['aac', 'mp3']) {
      const frame = PARSERS[format](b, i);
      if (!frame) continue;
      const next = i + frame.size;
      if (next + HEADER > b.length) return 'more';
      if (!PARSERS[format](b, next)) continue;
      this.format = format;
      this.locked = true;
      return frame;
    }
    return null;
  }
}

module.exports = { FrameSplitter, mp3Frame, aacFrame };

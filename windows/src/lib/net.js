'use strict';
// One place for outgoing requests. The app injects Electron's net.fetch (system proxy, Windows
// certificate store, Shoutcast "ICY 200 OK" replies); unit tests use Node's own fetch.

/** Sent to stations. The same value is used when checking and when playing, as some servers filter by it. */
const STREAM_USER_AGENT = 'Mozilla/5.0 (compatible; Freqcast/2.0)';
/** Sent to the Radio Browser directory and GitHub, which ask clients to identify themselves. */
const APP_USER_AGENT = 'Freqcast/2.0 (github.com/z0rats/freqcast)';
const MAX_TEXT_BYTES = 2_000_000;

let fetchImpl = (...args) => globalThis.fetch(...args);
const setFetch = (fn) => { fetchImpl = fn; };
const request = (url, options) => fetchImpl(url, options);

/** Runs `work(signal)` and aborts it after `ms`. Always aborts at the end, so endless bodies are closed. */
async function withTimeout(ms, work, outerSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, ms);
  if (outerSignal?.aborted) abort();
  outerSignal?.addEventListener('abort', abort);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', abort);
    abort();
  }
}

/** Reads at most `max` bytes, so a stream mistaken for a page cannot hang or fill memory. */
async function readCapped(response, max = MAX_TEXT_BYTES) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, max);
}

/** GETs a page as text, or null on any failure. `finalUrl` is the address after redirects. */
async function fetchPage(url, { headers = {}, timeout = 8000, signal } = {}) {
  try {
    return await withTimeout(timeout, async (s) => {
      const response = await request(url, { headers: { 'User-Agent': STREAM_USER_AGENT, ...headers }, signal: s });
      if (!response.ok) return null;
      return { finalUrl: response.url || url, body: (await readCapped(response)).toString('utf8') };
    }, signal);
  } catch {
    return null;
  }
}

const isTlsError = (error) => /ERR_SSL|ERR_CERT|SSL|TLS|CERT_|self.signed/i.test(
  `${error?.message} ${error?.code} ${error?.cause?.code} ${error?.cause?.message}`);

const AUDIO_TYPES = new Set(['application/ogg', 'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'video/mp2t']);

/** A missing Content-Type is common on bare Icecast/Shoutcast mounts, so it counts as audio. */
function looksLikeAudio(contentType) {
  if (!contentType) return true;
  const type = contentType.split(';')[0].trim().toLowerCase();
  return type.startsWith('audio/') || AUDIO_TYPES.has(type);
}

/** Checks a stream address: HEAD first, then GET closed as soon as the headers arrive. */
async function probe(url, { signal, timeout = 5000 } = {}) {
  let tlsFailed = false;
  for (const method of ['HEAD', 'GET']) {
    try {
      const result = await withTimeout(timeout, async (s) => {
        const response = await request(url, { method, headers: { 'User-Agent': STREAM_USER_AGENT }, signal: s });
        response.body?.cancel().catch(() => {});
        return { ok: response.ok, contentType: response.headers.get('content-type') };
      }, signal);
      if (result.ok) return { reachable: true, contentType: result.contentType, looksLikeAudio: looksLikeAudio(result.contentType), tlsFailed: false };
    } catch (error) {
      if (isTlsError(error)) tlsFailed = true;
    }
  }
  return { reachable: false, contentType: null, looksLikeAudio: false, tlsFailed };
}

const isPlayable = async (url, options) => {
  const result = await probe(url, options);
  return result.reachable && result.looksLikeAudio;
};

module.exports = { STREAM_USER_AGENT, APP_USER_AGENT, setFetch, request, withTimeout, readCapped, fetchPage, probe, isPlayable, looksLikeAudio, isTlsError };

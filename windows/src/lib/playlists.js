'use strict';
// Reads station lists: Freqcast JSON backups, OPML, M3U and PLS. The format is taken from the content.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeXml = (s) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
  if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  return ENTITIES[name.toLowerCase()] ?? all;
});

function parseOpml(content) {
  return [...content.matchAll(/<outline\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)].flatMap(([, tag]) => {
    const attrs = {};
    for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1].toLowerCase()] = unescapeXml(m[2] ?? m[3]);
    const url = attrs.xmlurl ?? attrs.url;
    return url?.trim() ? [{ name: (attrs.text ?? attrs.title)?.trim() || url, streamUrl: url }] : [];
  });
}

function parseM3u(content) {
  const stations = [];
  let name = null;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#EXTINF:/i.test(line)) name = line.includes(',') ? line.slice(line.indexOf(',') + 1).trim() || null : null;
    else if (line && !line.startsWith('#')) { stations.push({ name: name ?? line, streamUrl: line }); name = null; }
  }
  return stations;
}

function parsePls(content) {
  const files = new Map();
  const titles = new Map();
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*(File|Title)(\d+)\s*=\s*(.*?)\s*$/i.exec(line);
    if (m) (m[1].toLowerCase() === 'file' ? files : titles).set(Number(m[2]), m[3]);
  }
  return [...files].sort((a, b) => a[0] - b[0]).map(([i, url]) => ({ name: titles.get(i) || url, streamUrl: url }));
}

/** Returns rows for the library. Throws when the format is not recognised. */
function parse(input) {
  const content = input.replace(/^\uFEFF/, '');
  const head = content.trimStart();
  if (head.startsWith('[') && !/^\[playlist\]/i.test(head)) {
    return JSON.parse(content).map((o) => ({
      name: o?.name, streamUrl: o?.streamUrl, icon: o?.customIcon ?? null, iconData: o?.iconData ?? null,
      description: o?.description ?? o?.genre ?? null, isHls: o?.isHls === true, uuid: o?.radioBrowserUuid ?? null, homepage: o?.homepage ?? null,
    }));
  }
  if (head.startsWith('<') && /<outline/i.test(head)) return parseOpml(content);
  if (/^#EXTM3U/i.test(head)) return parseM3u(content);
  if (/^\[playlist\]/i.test(head)) return parsePls(content);
  throw new Error('unrecognized');
}

module.exports = { parse };

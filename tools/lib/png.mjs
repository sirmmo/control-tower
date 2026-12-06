// Copied from Dirigente Movimento (https://github.com/sirmmo/dirigente-movimento, tools/lib/png.mjs, GPL-3.0-or-later, same author), unchanged.
// A small PNG reader and writer in plain Node (zlib only), for the art tools: reads 8-bit (and
// 1/2/4-bit palette or grey) non-interlaced PNGs of every colour type into RGBA, and writes RGBA.
import { inflateSync, deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An image: { width, height, data: Uint8Array RGBA }. */
export function blank(width, height) {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

export function decode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8; let w = 0; let h = 0; let depth = 8; let type = 6; let interlace = 0;
  let palette = null; let trns = null; const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const kind = buf.toString('ascii', pos + 4, pos + 8);
    const d = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
    else if (kind === 'PLTE') palette = d;
    else if (kind === 'tRNS') trns = d;
    else if (kind === 'IDAT') idat.push(d);
    else if (kind === 'IEND') break;
    pos += 12 + len;
  }
  if (interlace) throw new Error('interlaced PNGs are not supported');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = (w * channels * depth + 7) >> 3;
  const raw = inflateSync(Buffer.concat(idat));
  const rows = new Uint8Array(stride * h);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0; const b = prev[x]; const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[x] = v & 255;
    }
    prev = out;
  }
  const img = blank(w, h);
  const sample = (y, i) => {
    if (depth === 8) return rows[y * stride + i];
    if (depth === 16) return rows[y * stride + i * 2];
    const per = 8 / depth; const byte = rows[y * stride + Math.floor(i / per)];
    const shift = 8 - depth * ((i % per) + 1);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (type === 3) {
        const i = sample(y, x);
        img.data[o] = palette[i * 3]; img.data[o + 1] = palette[i * 3 + 1]; img.data[o + 2] = palette[i * 3 + 2];
        img.data[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (type === 0 || type === 4) {
        let g = sample(y, x * channels);
        if (depth < 8) g = Math.round((g * 255) / ((1 << depth) - 1));
        img.data[o] = img.data[o + 1] = img.data[o + 2] = g;
        img.data[o + 3] = type === 4 ? sample(y, x * 2 + 1) : 255;
      } else {
        img.data[o] = sample(y, x * channels); img.data[o + 1] = sample(y, x * channels + 1); img.data[o + 2] = sample(y, x * channels + 2);
        img.data[o + 3] = type === 6 ? sample(y, x * 4 + 3) : 255;
        if (type === 2 && trns && depth === 8 && img.data[o] === trns.readUInt16BE(0) && img.data[o + 1] === trns.readUInt16BE(2) && img.data[o + 2] === trns.readUInt16BE(4)) img.data[o + 3] = 0;
      }
    }
  }
  return img;
}

function chunk(kind, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(kind, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

export function encode(img) {
  const { width: w, height: h, data } = img;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export const read = (file) => decode(readFileSync(file));
export const write = (file, img) => writeFileSync(file, encode(img));

/** Copies a w×h block of `src` at (sx, sy) into `dst` at (dx, dy), alpha-blended. */
export function blit(dst, src, sx, sy, w, h, dx, dy, { flipX = false } = {}) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const X = sx + (flipX ? w - 1 - x : x); const Y = sy + y;
      if (X < 0 || Y < 0 || X >= src.width || Y >= src.height) continue;
      const tx = dx + x; const ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height) continue;
      const s = (Y * src.width + X) * 4; const d = (ty * dst.width + tx) * 4;
      const a = src.data[s + 3] / 255;
      if (a === 0) continue;
      for (let c = 0; c < 3; c++) dst.data[d + c] = Math.round(src.data[s + c] * a + dst.data[d + c] * (1 - a));
      dst.data[d + 3] = Math.max(dst.data[d + 3], src.data[s + 3]);
    }
  }
}

/** A copy scaled up by an integer factor (nearest neighbour). */
export function scale(img, k) {
  const out = blank(img.width * k, img.height * k);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const s = (Math.floor(y / k) * img.width + Math.floor(x / k)) * 4; const d = (y * out.width + x) * 4;
      out.data.set(img.data.subarray(s, s + 4), d);
    }
  }
  return out;
}

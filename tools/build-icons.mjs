// Builds the app's icons (icons/*.png) and the achievements' icons (icons/achievements/*.png,
// 256 x 256), drawn in code: a control tower's cab over a runway at night; each achievement a round
// enamel badge with its sign. The drawing helpers are Dirigente Movimento's (tools/build-icons.mjs,
// GPL-3.0-or-later, same author).
//   node tools/build-icons.mjs
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { write, blank } from './lib/png.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
const set = (img, x, y, c) => { if (x >= 0 && y >= 0 && x < img.width && y < img.height) img.data.set(c, (y * img.width + x) * 4); };
function rect(img, x, y, w, h, col) { const c = hex(col); for (let j = Math.round(y); j < Math.round(y + h); j++) for (let i = Math.round(x); i < Math.round(x + w); i++) set(img, i, j, c); }
function disc(img, cx, cy, r, col) { const c = hex(col); for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) set(img, x, y, c); }
function ring(img, cx, cy, r, w, col) { const c = hex(col); for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) { const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); if (d <= r && d >= r - w) set(img, x, y, c); } }
function line(img, x0, y0, x1, y1, w, col) {
  const c = hex(col); const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
  for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n; const y = y0 + (y1 - y0) * i / n; for (let dy = -w / 2; dy < w / 2; dy++) for (let dx = -w / 2; dx < w / 2; dx++) set(img, Math.round(x + dx), Math.round(y + dy), c); }
}
function star(img, cx, cy, r, col) {
  const c = hex(col); const pts = [];
  for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5; const rr = k % 2 ? r * 0.45 : r; pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
  for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i]; const [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; }
    if (inside) set(img, x, y, c);
  }
}

function poly(img, pts, col) {
  const c = hex(col);
  const ys = pts.map((p) => p[1]); const y0 = Math.floor(Math.min(...ys)); const y1 = Math.ceil(Math.max(...ys));
  const xs = pts.map((p) => p[0]); const x0 = Math.floor(Math.min(...xs)); const x1 = Math.ceil(Math.max(...xs));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i]; const [xj, yj] = pts[j]; if ((yi > y + 0.5) !== (yj > y + 0.5) && x + 0.5 < ((xj - xi) * (y + 0.5 - yi)) / (yj - yi) + xi) inside = !inside; }
    if (inside) set(img, x, y, c);
  }
}
/** A small aircraft seen from above, nose up, centred on (cx, cy), `s` its length. */
function plane(img, cx, cy, s, col) {
  rect(img, cx - s * 0.06, cy - s / 2, s * 0.12, s, col);
  poly(img, [[cx, cy - s * 0.12], [cx + s * 0.5, cy + s * 0.12], [cx + s * 0.5, cy + s * 0.2], [cx, cy + s * 0.06], [cx - s * 0.5, cy + s * 0.2], [cx - s * 0.5, cy + s * 0.12]], col);
  poly(img, [[cx, cy + s * 0.34], [cx + s * 0.2, cy + s * 0.48], [cx - s * 0.2, cy + s * 0.48]], col);
}

/** The app icon: the night, a runway with its lights below, the tower's cab and shaft. */
function appIcon(n, pad = 0) {
  const img = blank(n, n);
  rect(img, 0, 0, n, n, '#0e1620');
  const p = pad; const s = (n - 2 * p) / 64;
  rect(img, p, p, n - 2 * p, n - 2 * p, '#132233');
  // The runway, in perspective, with its edge lights.
  poly(img, [[p + 14 * s, p + 64 * s], [p + 50 * s, p + 64 * s], [p + 38 * s, p + 40 * s], [p + 26 * s, p + 40 * s]], '#2a3644');
  for (let k = 0; k < 5; k++) { const y = p + (42 + k * 5) * s; const w = (12 + k * 7.2) * s / 2; disc(img, p + 32 * s - w, y, Math.max(1, s * 0.8), '#ffe8b0'); disc(img, p + 32 * s + w, y, Math.max(1, s * 0.8), '#ffe8b0'); }
  for (let k = 0; k < 4; k++) rect(img, p + 31.4 * s, p + (43 + k * 5.5) * s, Math.max(1, 1.2 * s), 2.6 * s, '#e8eef2');
  // The tower: shaft, cab with its green-lit windows, the roof.
  rect(img, p + 27 * s, p + 22 * s, 10 * s, 20 * s, '#c9d2da');
  rect(img, p + 30 * s, p + 22 * s, 2 * s, 20 * s, '#aab6c1');
  poly(img, [[p + 19 * s, p + 12 * s], [p + 45 * s, p + 12 * s], [p + 42 * s, p + 22 * s], [p + 22 * s, p + 22 * s]], '#e8eef2');
  poly(img, [[p + 21 * s, p + 13.5 * s], [p + 43 * s, p + 13.5 * s], [p + 41 * s, p + 20 * s], [p + 23 * s, p + 20 * s]], '#47e07a');
  for (const x of [27, 32, 37]) rect(img, p + x * s, p + 13.5 * s, Math.max(1, s), 6.5 * s, '#1b6b3c');
  rect(img, p + 18 * s, p + 9 * s, 28 * s, 3.2 * s, '#ffb52e');
  rect(img, p + 31 * s, p + 4 * s, 2 * s, 5 * s, '#c9d2da');
  disc(img, p + 32 * s, p + 4 * s, 1.8 * s, '#ff5a4a');
  return img;
}

const BADGES = {
  'primo-turno': ['#2f7bd6', (i) => { rect(i, 116, 80, 24, 70, '#e8eef2'); poly(i, [[86, 60], [170, 60], [162, 86], [94, 86]], '#e8eef2'); poly(i, [[92, 64], [164, 64], [158, 82], [98, 82]], '#47e07a'); rect(i, 70, 170, 116, 12, '#e8eef2'); }],
  'tre-stelle': ['#e99a12', (i) => { star(i, 78, 136, 30, '#fff3c4'); star(i, 128, 104, 38, '#fff3c4'); star(i, 178, 136, 30, '#fff3c4'); }],
  promosso: ['#5b3fb0', (i) => { for (const y of [150, 124, 98]) { line(i, 90, y + 20, 128, y - 4, 14, '#f2c84b'); line(i, 128, y - 4, 166, y + 20, 14, '#f2c84b'); } }],
  nebbia: ['#5a6b74', (i) => { for (const [y, x0] of [[90, 60], [120, 80], [150, 54], [180, 90]]) line(i, x0, y, x0 + 110, y, 12, '#d8e0e4'); }],
  vento: ['#2b7a8a', (i) => { line(i, 70, 70, 70, 190, 8, '#e8eef2'); poly(i, [[74, 74], [186, 92], [186, 124], [74, 132]], '#ff7a2e'); for (const x of [102, 130, 158]) rect(i, x, 84, 12, 42, '#e8eef2'); }],
  neve: ['#3a6fa8', (i) => { for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; line(i, 128, 128, 128 + Math.cos(a) * 70, 128 + Math.sin(a) * 70, 10, '#eef6ff'); line(i, 128 + Math.cos(a) * 45, 128 + Math.sin(a) * 45, 128 + Math.cos(a + 0.5) * 62, 128 + Math.sin(a + 0.5) * 62, 6, '#eef6ff'); } }],
  emergenza: ['#b3261e', (i) => { rect(i, 112, 60, 32, 136, '#ffffff'); rect(i, 60, 112, 136, 32, '#ffffff'); }],
  'nessuna-riattaccata': ['#2aa36b', (i) => { plane(i, 128, 108, 110, '#e8eef2'); rect(i, 70, 178, 116, 10, '#f2c84b'); }],
  separazioni: ['#1f7a63', (i) => { plane(i, 128, 78, 60, '#e8eef2'); plane(i, 128, 168, 60, '#e8eef2'); line(i, 186, 82, 186, 168, 6, '#f2c84b'); line(i, 176, 92, 186, 82, 6, '#f2c84b'); line(i, 196, 92, 186, 82, 6, '#f2c84b'); line(i, 176, 158, 186, 168, 6, '#f2c84b'); line(i, 196, 158, 186, 168, 6, '#f2c84b'); }],
  'tutto-a-mano': ['#6b4a2a', (i) => { rect(i, 104, 70, 48, 90, '#d9c9a8'); disc(i, 128, 168, 30, '#d9c9a8'); rect(i, 112, 50, 32, 30, '#c7b089'); }],
  slot: ['#2b5d8a', (i) => { ring(i, 128, 128, 66, 12, '#ece6d2'); line(i, 128, 128, 128, 82, 10, '#ece6d2'); line(i, 128, 128, 162, 128, 10, '#f2c84b'); disc(i, 128, 128, 10, '#ece6d2'); }],
  hub: ['#1d2f5a', (i) => { for (const [a, b] of [[0, 0], [1, 1], [2, 2], [3, 3]]) { void b; line(i, 128, 128, 128 + Math.cos(a * Math.PI / 2 + 0.4) * 76, 128 + Math.sin(a * Math.PI / 2 + 0.4) * 76, 10, '#e8eef2'); } disc(i, 128, 128, 22, '#ffb52e'); }],
  'capo-sala': ['#7a5a1a', (i) => { for (let k = 0; k < 5; k++) rect(i, 66, 70 + k * 24, 124, 16, k % 2 ? '#f3e3b6' : '#cfe3f7'); }],
  sandbox: ['#2f6f9a', (i) => { ring(i, 128, 128, 70, 10, '#ece6d2'); line(i, 58, 128, 198, 128, 8, '#ece6d2'); line(i, 128, 58, 128, 198, 8, '#ece6d2'); disc(i, 150, 108, 14, '#ff5a4a'); }],
};

function badge(col, draw) {
  const img = blank(256, 256);
  disc(img, 128, 128, 124, '#070b10');
  disc(img, 128, 128, 116, col);
  ring(img, 128, 128, 116, 8, '#e8eef2');
  draw(img);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) if ((x + 0.5 - 128) ** 2 + (y + 0.5 - 128) ** 2 > 124 * 124) img.data.set([0, 0, 0, 0], (y * 256 + x) * 4);
  return img;
}

mkdirSync(join(ROOT, 'icons/achievements'), { recursive: true });
write(join(ROOT, 'icons/icon-192.png'), appIcon(192));
write(join(ROOT, 'icons/icon-512.png'), appIcon(512));
write(join(ROOT, 'icons/maskable-512.png'), appIcon(512, 64));
write(join(ROOT, 'icons/apple-touch-icon.png'), appIcon(180));
write(join(ROOT, 'icons/favicon-32.png'), appIcon(32));
for (const [id, [col, draw]] of Object.entries(BADGES)) write(join(ROOT, `icons/achievements/${id}.png`), badge(col, draw));

// The store's preview video (Playwright's recorder, against a local server of the game), about
// 40 s at 1280 x 720, VP8, no sound:
//   docker run --rm --network host -v $PWD:/w -w /w mcr.microsoft.com/playwright:v1.49.1-noble \
//     sh -c 'npm i --no-save playwright@1.49.1 >/dev/null && BASE=http://127.0.0.1:8937/control-tower/ node tools/store/video.mjs store/'
// The title over Bologna; a pushback and a taxi at Bologna, followed by the camera, at speed; a
// landing at Charles de Gaulle; Frankfurt before dawn with the panel; the end of a shift.
import { renameSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8937/control-tower/';
const OUT = process.argv[2] || 'store/';
const tmp = `${OUT}.video-tmp`;
rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
await page.goto(BASE);
await page.waitForFunction(() => window.__ct && window.__ct.G, null, { timeout: 30000 });
await page.waitForTimeout(4500);
const start = async (day, seed, run, view) => {
  await page.evaluate(async ([d, s]) => { await window.__ct.openDay(d, { seed: s }); }, [day, seed]);
  await page.waitForTimeout(1200);
  await page.click('#btn-start');
  await page.evaluate(([n, v]) => { const ct = window.__ct; ct.setSpeed(0); ct.setAuto(true); ct.run(n); ct.setView(v); }, [run, view]);
};
const follow = async (cond, z, secs, speed) => {
  await page.evaluate(([c, zz]) => {
    const ct = window.__ct; const f = new Function('a', `return (${c});`);
    let a = null;
    // Run on (off camera) until an aircraft does what is wanted.
    for (let i = 0; i < 900 && !a; i++) { a = ct.S.st.ac.find((x) => { try { return f(x); } catch { return false; } }) || null; if (!a) ct.run(2); }
    if (a) { ct.select(a.id); window.__follow = a.id; }
    ct.S.view.cam.z = zz * ct.S.view.dpr; ct.S.view.dirty = true;
  }, [cond, z]);
  await page.evaluate((s) => window.__ct.setSpeed(s), speed);
  for (let i = 0; i < secs * 4; i++) {
    await page.evaluate(() => { const ct = window.__ct; if (window.__follow) { const a = ct.S.st.ac.find((x) => x.id === window.__follow); const p = a && ct.S.view.poseOf(a, ct.S.st, 1); if (p) ct.S.view.centreOn(p.x, p.y); } });
    await page.waitForTimeout(250);
  }
  await page.evaluate(() => { window.__ct.setSpeed(0); window.__follow = null; });
};
await start('bologna-punta', 'video', 1250, 'airport');
await follow("a.state==='push'", 2.6, 9, 5);
await follow("a.state==='taxi' && a.v > 2", 1.6, 8, 15);
await start('parigi-onda', 'video', 1800, 'airport');
await follow("a.state==='final' && a.clr[a.rwy] && a.air.d < 2600", 1.3, 9, 5);
await start('francoforte-onda', 'video', 600, 'split');
await page.evaluate(() => { window.__ct.fitViews(); window.__ct.setSpeed(60); });
await page.waitForTimeout(6000);
await page.evaluate(() => { window.__ct.setSpeed(0); window.__ct.endNow(); });
await page.waitForTimeout(3500);
await ctx.close();
await b.close();
const f = readdirSync(tmp).find((x) => x.endsWith('.webm'));
renameSync(`${tmp}/${f}`, `${OUT}preview.webm`);
rmSync(tmp, { recursive: true, force: true });
console.log('preview.webm written');

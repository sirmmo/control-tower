// The store's art and screenshots (Playwright, against a local server of the game):
//   docker run --rm --network host -v $PWD:/w -w /w mcr.microsoft.com/playwright:v1.49.1-noble \
//     sh -c 'npm i --no-save playwright@1.49.1 >/dev/null && BASE=http://127.0.0.1:8937/control-tower/ node tools/store/art.mjs store/'
// cover.png (1920 x 1080), itch-cover.png (630 x 500), itch-banner.png (1920 x 600) and
// itch-banner-960.png: Charles de Gaulle's Terminal 2 at dusk in the living view, aircraft at their
// stands and on the taxiways, the title over it. screenshot-1..5: the title; Bologna's morning with the living
// view, the panel and the strips; Fiumicino's apron close up with an aircraft's card; Frankfurt
// before dawn, a widebody rolling; three phone screens.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8937/control-tower/';
const OUT = process.argv[2] || 'store/';
const b = await chromium.launch();

async function game(viewport, extra = {}, query = '') {
  const ctx = await b.newContext({ viewport, ...extra });
  const page = await ctx.newPage();
  await page.goto(`${BASE}?noattract${query}`);
  await page.waitForFunction(() => window.__ct && window.__ct.G, null, { timeout: 30000 });
  return page;
}
async function shift(page, day, seed, run, view = 'airport') {
  await page.evaluate((v) => localStorage.setItem('ct:settings', JSON.stringify({ lang: 'it', positions: 'all', speed: 0, announcer: true, radio: true, view: v })), view);
  await page.evaluate(async ([d, s]) => { await window.__ct.openDay(d, { seed: s }); }, [day, seed]);
  await page.click('#btn-start');
  await page.waitForTimeout(600);
  await page.evaluate(([n, v]) => { const ct = window.__ct; ct.setSpeed(0); ct.setAuto(true); ct.run(n); ct.setView(v); }, [run, view]);
  await page.waitForTimeout(400);
}
// Frame the view on a point (world metres), at a zoom in CSS pixels a metre.
const look = (page, x, y, z) => page.evaluate(([xx, yy, zz]) => { const S = window.__ct.S; S.view.centreOn(xx, yy); S.view.cam.z = zz * S.view.dpr; S.view.dirty = true; S.moved = true; }, [x, y, z]);
const standAt = (page, ref) => page.evaluate((r) => { const s = window.__ct.S.net.standByRef.get(r); return [s.x, s.y]; }, ref);
const quiet = (page) => page.evaluate(() => { for (const el of ['#toast', '#subtitle', '#radio']) { const t = document.querySelector(el); t.hidden = true; } });

// Art: the living view alone, the title on it.
for (const [file, w, h, z, size] of [['cover.png', 1920, 1080, 1.0, 150], ['itch-cover.png', 630, 500, 0.6, 62], ['itch-banner.png', 1920, 600, 0.9, 116], ['itch-banner-960.png', 960, 300, 0.45, 58]]) {
  const page = await game({ width: w, height: h }, {}, '&light=0.42');
  await shift(page, 'parigi-onda', 'cover', 2100, 'airport');
  const [x, y] = await standAt(page, 'K21');
  await page.evaluate(([fs]) => {
    for (const el of ['#topbar', '#side', '.zoom', '#hint', '#toast', '#subtitle', '#radio']) document.querySelector(el)?.setAttribute('hidden', '');
    document.querySelector('.game-body').style.gridTemplateColumns = '1fr';
    const t = document.createElement('div');
    t.innerHTML = '<span style="color:#f1ead6">CONTROL</span> <span style="color:#ffb52e">TOWER</span>';
    Object.assign(t.style, { position: 'absolute', left: '0', right: '0', top: '7%', textAlign: 'center', font: `700 ${fs}px "Barlow Condensed", sans-serif`, letterSpacing: '0.05em', textShadow: '0 4px 0 #000, 0 0 30px rgba(0,0,0,.8)', pointerEvents: 'none' });
    document.querySelector('#stage').append(t);
    window.__ct.S.view.resize();
  }, [size]);
  await look(page, x - 120, y + 60, z);
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}${file}` });
  await page.context().close();
}

// Screenshots, 1920 x 1080 (1280 x 720 at 1.5x).
let page = await game({ width: 1280, height: 720 }, { deviceScaleFactor: 1.5 }, '');
await page.evaluate(() => window.__ct.show('title'));
await page.goto(`${BASE}`); await page.waitForTimeout(5000);
await page.screenshot({ path: `${OUT}screenshot-1-title.png` });
await page.context().close();
page = await game({ width: 1280, height: 720 }, { deviceScaleFactor: 1.5 });
await shift(page, 'bologna-punta', 'shot', 1500, 'split');
await page.evaluate(() => { const ct = window.__ct; const a = ct.S.st.ac.find((x) => x.state === 'taxi') || ct.S.st.ac.find((x) => x.state === 'ready'); if (a) ct.select(a.id); });
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}screenshot-2-bologna.png` });
await page.context().close();
page = await game({ width: 1280, height: 720 }, { deviceScaleFactor: 1.5 });
await shift(page, 'fiumicino-onda', 'shot', 1500, 'airport');
await page.evaluate(() => { const ct = window.__ct; const a = ct.S.st.ac.find((x) => x.state === 'taxi' && x.v > 3) || ct.S.st.ac.find((x) => x.state === 'push'); if (a) { ct.select(a.id); ct.centreOnAircraft(a.id); ct.S.view.cam.z = 2.2 * ct.S.view.dpr; ct.S.view.dirty = true; } });
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}screenshot-3-fiumicino.png` });
await page.context().close();
page = await game({ width: 1280, height: 720 }, { deviceScaleFactor: 1.5 });
await shift(page, 'francoforte-onda', 'night', 400, 'split');
await page.evaluate(async () => { const ct = window.__ct; for (let i = 0; i < 600; i++) { const a = ct.S.st.ac.find((x) => x.state === 'roll' && x.v > 25); if (a) { ct.select(a.id); ct.centreOnAircraft(a.id); ct.S.view.cam.z = 1.1 * ct.S.view.dpr; ct.S.view.dirty = true; ct.setTab('dep'); return; } ct.run(2); } });
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}screenshot-4-frankfurt.png` });
await page.context().close();
// Three phones.
const shots = [];
for (const [day, run, view, sel] of [['bologna-punta', 1500, 'airport', 'taxi'], ['paris-cdg', 0, 'panel', 'taxi'], ['bruxelles-onda', 1200, 'airport', 'strips']]) {
  const d = day === 'paris-cdg' ? 'parigi-onda' : day;
  const p = await game({ width: 390, height: 844 }, { deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await shift(p, d, 'phone', run || 1300, view);
  await p.evaluate(([s]) => { const ct = window.__ct; const a = ct.S.st.ac.find((x) => x.state === s && x.v > 2) || ct.S.st.ac.find((x) => x.state === 'final'); if (a && s !== 'strips') { ct.select(a.id); ct.centreOnAircraft(a.id); if (ct.S.mode !== 'panel') { ct.S.view.cam.z = 1.5 * ct.S.view.dpr; ct.S.view.dirty = true; } } }, [sel]);
  await p.waitForTimeout(600);
  shots.push(await p.screenshot());
  await p.context().close();
}
const page2 = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await page2.setContent(`<body style="margin:0;background:#0e1620;display:flex;gap:60px;justify-content:center;align-items:center;height:1080px">${shots.map((s) => `<img src="data:image/png;base64,${s.toString('base64')}" style="height:1000px;border-radius:24px;box-shadow:0 10px 40px #000">`).join('')}</body>`);
await page2.waitForTimeout(500);
await page2.screenshot({ path: `${OUT}screenshot-5-phone.png` });
await b.close();
console.log('store art written');

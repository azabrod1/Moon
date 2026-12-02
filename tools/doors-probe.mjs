// Doors probe: one menu or panel at a time (CLAUDE.md). Opens one door, then
// presses another at its real screen point — a mouse click on a desktop
// window, a tap at 390×844 on a touch canvas, and the T, M and O keys on the
// desktop — and reads back what is open.
//
//   node tools/doors-probe.mjs --url=http://localhost:5174
//   node tools/doors-probe.mjs --scenario=landed --size=phone
//   node tools/doors-probe.mjs --webkit           # Playwright WebKit, Safari's engine
//   node tools/doors-probe.mjs --assert           # exit 1 on a failure
//
// Scenarios:
//   cruise   in flight, with the corner chart on: every ordered pair of doors
//            among ☰, Tools, Teleport, Pilot, the date (the Time panel), Stats
//            and the corner chart (the map), plus T, M and O on the desktop.
//            After the second press at most one surface is open, but for the
//            pairs ALLOWED below.
//   landed   on the Moon with the Observatory panel open. ☰ and Tools cover
//            the panel rather than close it: it renders hidden while either
//            is up, and shows again after ☰ is pressed shut, after a tap
//            outside Tools and after Esc on Tools. The telescope chip (and O
//            on the desktop) pressed with ☰ or Tools up folds the popover and
//            shows the panel, whether it was open underneath or closed. ☰
//            yields to the date and to Stats; Stats tucks the panel; M closes
//            it. The panel stands with the Time panel beside it and with the
//            deck T opens over it, by design (ALLOWED below). On a phone the
//            panel is a bottom sheet that stands in for the bottom bar, so the
//            steps through the bar's doors are skipped there.
//
// Every surface is read by its open class, except the Observatory panel, which
// is read as the browser renders it (checkVisibility): a covered panel keeps
// its class. A door the probe cannot see, or one covered at its centre by
// something else, is reported with what was on top; the press goes where a
// user's would.
//
// PASS: every assertion holds. GPU flags as every battery; takes
// /tmp/moon-browser.lock. Captures (every pair that breaks the rule, and every
// landed step) and results.json land in <out>/<label>/.
import { chromium, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { takeBrowserLock } from './browserLock.mjs';

const arg = (k, d) => { const m = process.argv.find((a) => a.startsWith(`--${k}=`)); return m ? m.slice(k.length + 3) : d; };
const URL = arg('url', 'http://localhost:5174');
const LABEL = arg('label', 'doors');
const OUT = `${arg('out', '/tmp/moon-shots')}/${LABEL}`;
const SCENARIOS = new Set(arg('scenario', 'cruise,landed').split(','));
const SIZE_NAMES = arg('size', 'desktop,phone').split(',');
const WEBKIT = process.argv.includes('--webkit');
const ASSERT = process.argv.includes('--assert');
const SOFTWARE = process.argv.includes('--software');
const GPU_ARGS = SOFTWARE
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
mkdirSync(OUT, { recursive: true });

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
const MENU = '#planetarium-btn-menu';
const TOOLS = '#planetarium-btn-tools';
const CHIP = '#planetarium-btn-observatory';
const DOORS = {
  menu: MENU, tools: TOOLS, travel: '#planetarium-btn-travel', pilot: '#planetarium-btn-autopilot',
  time: '#time-clock', stats: '#bar-stats-toggle', map: '#mini-chart',
};
const KEYS = { keyT: 'KeyT', keyM: 'KeyM', keyO: 'KeyO' };
/** Surfaces that stand together by design: the Observatory panel with the
 *  Time panel (the clock beside the sky it drives) and with the deck T
 *  opens over it (the panel stays under it, as when the deck opens from the
 *  panel's own link); and the map with the Time panel or Stats, which open
 *  into the map panel's corner while the map panel steps aside
 *  (PlanetariumMode standMapPanelDown). */
const ALLOWED = [['obs', 'time'], ['obs', 'deck'], ['map', 'time'], ['map', 'stats']];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
const failures = [];
const check = (ok, what, detail) => {
  console.log(`${ok ? '  ok ' : ' FAIL'} ${what}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  if (!ok) failures.push(what);
};
const results = { url: URL, engine: WEBKIT ? 'webkit' : 'chromium', runs: [] };

/** What is open, read in the page. */
const readState = (page) => page.evaluate(() => {
  const cls = (id) => !!document.getElementById(id)?.classList.contains('visible');
  const obsEl = document.getElementById('observatory-panel');
  const rendered = (el) => {
    if (!el) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && !!el.offsetParent;
  };
  return {
    menu: cls('planetarium-menu-panel'), tools: cls('tools-menu'), picker: cls('tools-inside-picker'),
    deck: cls('deck'), time: cls('time-panel'), stats: cls('stats-popover'), help: cls('planetarium-help'),
    map: document.body.classList.contains('system-map-active'),
    obs: rendered(obsEl), obsOpen: !!obsEl?.classList.contains('visible'),
    landed: window.__moon.probeLanded()?.landedOn?.name ?? null,
  };
});
const SURFACES = ['menu', 'tools', 'picker', 'deck', 'time', 'stats', 'help', 'map', 'obs'];
const openOf = (s) => SURFACES.filter((k) => s[k]);
const oneDoor = (open) => open.length <= 1
  || (open.length === 2 && ALLOWED.some(([a, b]) => open.includes(a) && open.includes(b)));

for (const sizeName of SIZE_NAMES) {
  const size = SIZES[sizeName];
  if (!size) throw new Error(`unknown --size ${sizeName}`);
  const phone = sizeName === 'phone';
  const tag = `${WEBKIT ? 'webkit' : 'chromium'}-${sizeName}`;
  const run = { size: sizeName, pairs: [], landed: [], console: [] };
  results.runs.push(run);

  const release = await takeBrowserLock(`doors-${tag}`);
  const browser = WEBKIT
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ headless: true, args: GPU_ARGS, executablePath: process.env.PW_CHROMIUM || undefined });
  try {
    const context = await browser.newContext({ ...size });
    await context.addInitScript(() => {
      // Once per tab: a scenario's own reload keeps what it wrote.
      if (sessionStorage.getItem('doors-probe-cleared')) return;
      try {
        localStorage.clear(); indexedDB.deleteDatabase('orbital-sim-storage');
        localStorage.setItem('planetarium-help-seen', '1'); localStorage.setItem('planetarium-surface-hint-seen', '1');
        sessionStorage.setItem('doors-probe-cleared', '1');
      } catch {}
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { console.log('[pageerror]', e.message); failures.push(`${tag} pageerror: ${e.message}`); });
    page.on('console', (m) => { if (m.type() === 'error') run.console.push(m.text().slice(0, 300)); });

    /** Press a door at its real screen point; a key name presses the key. */
    const press = async (target, settle = 500) => {
      if (target.startsWith('Key')) { await page.keyboard.press(target); await sleep(settle); return { pressed: true }; }
      const at = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { err: 'missing' };
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || cs.display === 'none' || cs.visibility === 'hidden') return { err: 'not shown' };
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const top = document.elementFromPoint(x, y);
        const name = (t) => (t ? (t.id ? `#${t.id}` : `${t.tagName.toLowerCase()}.${[...t.classList].join('.')}`) : null);
        return { x, y, covered: !!top && top !== el && !el.contains(top) ? name(top) : null };
      }, target);
      if (at.err) return { pressed: false, err: at.err };
      if (phone) await page.touchscreen.tap(at.x, at.y); else await page.mouse.click(at.x, at.y);
      await sleep(settle);
      return { pressed: true, covered: at.covered };
    };
    const shot = (name) => page.screenshot({ path: `${OUT}/${tag}-${name}.png` });
    const boot = async () => {
      await page.goto(`${URL}/?auto=planetarium`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__moon?.ready?.(), null, { timeout: 180_000 });
      await page.waitForFunction(() => {
        const s = document.getElementById('loading-screen');
        return !s || s.classList.contains('hidden') || getComputedStyle(s).display === 'none';
      }, null, { timeout: 180_000 });
      await sleep(1500);
      // The corner chart is the map's door; it starts off on a fresh profile.
      await page.evaluate(() => window.__moon.setMiniChart(true));
      await page.evaluate(() => window.__moon.waitForDraw(3));
    };
    /** Close whatever is open, the way a user would: ☰ by its button, the map
     *  by its close, the rest by Esc — one at a time, never an Esc with nothing
     *  transient open (landed, that Esc would close the panel or take off).
     *  Landed, the panel is then put in the state the step asks for. */
    const reset = async ({ obs } = {}) => {
      for (let i = 0; i < 5; i++) {
        const s = await readState(page);
        if (s.menu) { await press(MENU, 300); continue; }
        if (s.map) { await page.evaluate(() => window.__moon.closeMap()); await sleep(1300); continue; }
        if (s.picker || s.tools || s.deck || s.time || s.stats || s.help) { await page.keyboard.press('Escape'); await sleep(350); continue; }
        break;
      }
      if (obs === undefined) return;
      const s = await readState(page);
      if (!s.landed) throw new Error('reset: the ship is no longer landed');
      if (s.obsOpen !== obs) { await press(CHIP, 700); }
    };

    await boot();
    log(tag, 'booted');

    // ── cruise ──────────────────────────────────────────────────────────────
    if (SCENARIOS.has('cruise')) {
      console.log(`[cruise ${tag}]`);
      const seconds = phone ? DOORS : { ...DOORS, ...KEYS };
      for (const [a, selA] of Object.entries(DOORS)) {
        for (const [b, selB] of Object.entries(seconds)) {
          if (a === b) continue;
          await reset();
          const pa = await press(selA, 450);
          const afterA = openOf(await readState(page));
          const pb = await press(selB, 650);
          const open = openOf(await readState(page));
          const row = { a, b, pressedA: pa, pressedB: pb, afterA, open, ok: oneDoor(open) };
          run.pairs.push(row);
          if (!row.ok) await shot(`pair-${a}-then-${b}`);
        }
        log(tag, 'pairs from', a, 'done');
      }
      await reset();
      const broken = run.pairs.filter((p) => !p.ok);
      check(broken.length === 0, `${tag} cruise: one surface open after each of ${run.pairs.length} pairs`,
        broken.map((p) => `${p.a}→${p.b}: ${p.open.join('+')}`));
      const unpressed = run.pairs.filter((p) => !p.pressedA.pressed);
      check(unpressed.length === 0, `${tag} cruise: every first door was there to press`, unpressed.map((p) => `${p.a}: ${p.pressedA.err}`));
    }

    // ── landed ──────────────────────────────────────────────────────────────
    if (SCENARIOS.has('landed')) {
      console.log(`[landed ${tag}]`);
      await reset();
      await page.evaluate(() => window.__moon.land('Moon'));
      await page.waitForFunction(() => window.__moon.probeLanded()?.landedOn, null, { timeout: 90_000 });
      await sleep(5000);
      await page.evaluate(() => window.__moon.waitForDraw(3));
      const step = async (name, presses, expect, then) => {
        // On a phone the open panel is a bottom sheet that stands in for the
        // bottom bar (index.html, body.observatory-sheet-open), so the bar's
        // doors are not there to press beside it.
        if (phone && expect.bar) { console.log(`  -- ${tag} landed ${name}: skipped, the sheet replaces the bottom bar on a phone`); return; }
        await reset({ obs: expect.from ?? true });
        const before = openOf(await readState(page));
        const pressed = [];
        for (const p of presses) pressed.push({ door: p, ...(await press(p, 700)) });
        const s = await readState(page);
        const open = openOf(s);
        await shot(`landed-${name}`);
        const row = { name, presses, before, pressed, open, obsOpen: s.obsOpen, landed: s.landed };
        run.landed.push(row);
        log(tag, 'landed', name, '→', open.join('+') || '(none)');
        const covered = pressed.filter((p) => p.covered || !p.pressed);
        check(expect.test(s, open), `${tag} landed ${name}: ${expect.what}`, { open, obsOpen: s.obsOpen, landed: s.landed, ...(covered.length ? { covered } : {}) });
        if (then) await then(s);
      };
      const coveredUnder = (popover) => ({
        what: `${popover} is up and the panel renders hidden under it, still open`,
        test: (s, open) => s[popover] && s.obsOpen && !s.obs && open.length === 1,
      });
      const panelBack = (what) => ({ what, test: (s, open) => s.obs && open.length === 1 && open[0] === 'obs' && s.landed === 'Moon' });

      // ☰ over the panel, then ☰ again.
      await step('obs-then-menu', [MENU], coveredUnder('menu'), async () => {
        await press(MENU, 600);
        const s = await readState(page);
        check(s.obs && openOf(s).join() === 'obs', `${tag} landed: ☰ pressed shut gives the panel back`, { open: openOf(s) });
        await shot('landed-obs-then-menu-closed');
      });
      // Tools over the panel, then a tap outside the popover.
      await step('obs-then-tools', [TOOLS], coveredUnder('tools'), async () => {
        const outside = await page.evaluate(() => {
          const menu = document.getElementById('tools-menu').getBoundingClientRect();
          const card = document.querySelector('#tools-menu .tools-card').getBoundingClientRect();
          // Below the card, in the middle of the screen: the popover's own catcher.
          for (const [x, y] of [[menu.width / 2, card.bottom + 60], [menu.width / 2, menu.height * 0.6], [20, menu.height / 2]]) {
            if (document.elementFromPoint(x, y)?.id === 'tools-menu') return { x, y };
          }
          return null;
        });
        if (outside) {
          if (phone) await page.touchscreen.tap(outside.x, outside.y); else await page.mouse.click(outside.x, outside.y);
          await sleep(600);
        }
        const s = await readState(page);
        check(!!outside && s.obs && openOf(s).join() === 'obs', `${tag} landed: a tap outside Tools gives the panel back`, { outside, open: openOf(s) });
      });
      // Tools over the panel, then Esc.
      await step('obs-then-tools-esc', [TOOLS], coveredUnder('tools'), async () => {
        await page.keyboard.press('Escape');
        await sleep(500);
        const s = await readState(page);
        check(s.obs && openOf(s).join() === 'obs' && s.landed === 'Moon', `${tag} landed: Esc on Tools gives the panel back`, { open: openOf(s), landed: s.landed });
      });
      // The chip, and O, under ☰ or Tools: the popover folds, the panel shows.
      await step('obs-menu-chip', [MENU, CHIP], panelBack('the chip under ☰ closes ☰ and shows the open panel'));
      await step('obs-tools-chip', [TOOLS, CHIP], panelBack('the chip under Tools closes Tools and shows the open panel'));
      await step('menu-chip', [MENU, CHIP], { ...panelBack('the chip under ☰ closes ☰ and opens the closed panel'), from: false });
      if (!phone) {
        await step('obs-menu-keyO', [MENU, 'KeyO'], panelBack('O under ☰ closes ☰ and shows the open panel'));
        await step('obs-tools-keyO', [TOOLS, 'KeyO'], panelBack('O under Tools closes Tools and shows the open panel'));
        await step('menu-keyO', [MENU, 'KeyO'], { ...panelBack('O under ☰ closes ☰ and opens the closed panel'), from: false });
      }
      // ☰ yields to the bar's two doors.
      await step('obs-menu-date', [MENU, '#time-clock'], {
        bar: true,
        what: 'the date under ☰ closes ☰ and opens the Time panel beside the panel',
        test: (s, open) => !s.menu && s.time && s.obs && open.length === 2,
      });
      await step('obs-menu-stats', [MENU, '#bar-stats-toggle'], {
        bar: true,
        what: 'Stats under ☰ closes ☰ and tucks the panel away',
        test: (s, open) => !s.menu && s.stats && !s.obsOpen && open.length === 1,
      });
      // The panel's own pairings.
      await step('obs-then-date', ['#time-clock'], { bar: true, what: 'the date opens the Time panel beside the panel', test: (s, open) => s.time && s.obs && oneDoor(open) });
      await step('obs-then-stats', ['#bar-stats-toggle'], { bar: true, what: 'Stats tucks the panel away', test: (s, open) => s.stats && !s.obsOpen && open.length === 1 });
      if (!phone) {
        await step('obs-then-keyT', ['KeyT'], { what: 'T opens the deck over the panel', test: (s, open) => s.deck && oneDoor(open) });
        await step('obs-then-keyM', ['KeyM'], { what: 'M opens the map and closes the panel', test: (s, open) => s.map && open.length === 1 });
      }
      await reset({ obs: true });
    }
  } finally {
    await browser.close();
    release();
  }
}

writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
console.log(`results: ${OUT}/results.json`);
console.log(failures.length ? `\nFAIL (${failures.length}): ${failures.join('; ')}` : '\nPASS');
if (ASSERT) process.exit(failures.length ? 1 : 0);

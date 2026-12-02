// Save probe: does a save write the journey the user left — never a scene
// something else staged over it, and with the clock and the ship the way the
// user left them rather than the way a menu holds them?
//
//   node tools/save-probe.mjs --url=http://localhost:5174
//   node tools/save-probe.mjs --scenario=mission,menu,preferences,resume
//
// Scenarios:
//   mission   a historic mission (Voyager 1, from the Tools popover) stages its
//             own scene, 1977 and the launch; the ☰ Save made during it writes
//             the journey the mission took over — its clock within a minute of
//             a save made just before the mission, its position within 0.01 AU
//             — not the mission's scene; and Exit still puts that journey back.
//   menu      opening ☰ pauses a running clock and stops a moving ship while
//             it is up; Save from inside it stores the clock running and the
//             ship moving, as the user left them. The control: a clock the
//             user paused (Space) before opening ☰ is stored paused. The date
//             pressed with ☰ up closes ☰ and opens the Time panel, whose Play
//             then runs that paused clock. The help sheet holds both the same
//             way, and a save made under it (the page-hide save, fired by
//             hand) stores them running too.
//   preferences
//             the ☰ toggles live on keys of their own, never in the journey:
//             flipping Show ship off and Orbit lines on writes two keys and
//             the next save carries neither field; ☰ → New Journey asks
//             twice (landed, one press arms the row and keeps the landing and
//             its save; the second resets the journey and closes ☰) and keeps
//             both toggles; a reload that lands on "Welcome back" → New Journey
//             keeps them too; and a journey written by an older build, with
//             the toggles inside it, is read once and copied onto the keys.
//   resume    "Welcome back" holds the journey still until it is answered: a
//             reload of a journey left moving with its clock running, with
//             the prompt left up for 40 s, keeps the stored position and clock
//             where the reload found them, through a save fired by hand (the
//             page-hide save) and the 30 s autosave, and both still store the
//             ship moving and the clock running. Resume then moves the ship
//             and runs the clock; New Journey, after another reload, stores
//             the new journey's start, moving.
//
// The save is read back from localStorage (PlanetariumStore's key). Boots
// with storage cleared and the first-run help marked seen, so no modal holds
// the clock. PASS: every assertion holds. GPU flags as every battery; takes
// /tmp/moon-browser.lock.
import { chromium } from 'playwright';
import { takeBrowserLock } from './browserLock.mjs';

const arg = (k, d) => { const m = process.argv.find((a) => a.startsWith(`--${k}=`)); return m ? m.slice(k.length + 3) : d; };
const URL = arg('url', 'http://localhost:5174');
const SCENARIOS = new Set(arg('scenario', 'mission,menu,preferences,resume').split(','));
const SOFTWARE = process.argv.includes('--software');
const GPU_ARGS = SOFTWARE
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
const SAVE_KEY = 'orbital-sim-planetarium-state';
const DAY_MS = 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (ok, what, detail) => {
  console.log(`${ok ? '  ok ' : ' FAIL'} ${what}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  if (!ok) failures.push(what);
};
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 19) : String(ms));
const auApart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

const release = await takeBrowserLock('save');
const browser = await chromium.launch({ headless: true, args: GPU_ARGS, executablePath: process.env.PW_CHROMIUM || undefined });
try {
  const boot = async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    await context.addInitScript(() => {
      // Once per context: a reload inside a scenario must keep what it saved.
      if (sessionStorage.getItem('save-probe-cleared')) return;
      try {
        localStorage.clear(); indexedDB.deleteDatabase('orbital-sim-storage');
        localStorage.setItem('planetarium-help-seen', '1'); localStorage.setItem('planetarium-surface-hint-seen', '1');
        sessionStorage.setItem('save-probe-cleared', '1');
      } catch {}
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { console.log('[pageerror]', e.message); failures.push(`pageerror: ${e.message}`); });
    await page.goto(`${URL}/?auto=planetarium`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__moon?.ready?.(), null, { timeout: 180_000 });
    await page.waitForFunction(() => {
      const s = document.getElementById('loading-screen');
      return !s || s.classList.contains('hidden') || getComputedStyle(s).display === 'none';
    }, null, { timeout: 180_000 });
    await sleep(1500);
    return { context, page };
  };
  const menuOpen = (page) => page.evaluate(() => document.getElementById('planetarium-menu-panel').classList.contains('visible'));
  /** ☰, Save, read the save back, and ☰ again to close. */
  const saveFromMenu = async (page) => {
    await page.evaluate((key) => localStorage.removeItem(key), SAVE_KEY);
    if (!(await menuOpen(page))) await page.click('#planetarium-btn-menu');
    await sleep(300);
    await page.click('#planetarium-btn-save');
    await page.waitForFunction((key) => localStorage.getItem(key) !== null, SAVE_KEY, { timeout: 10_000 });
    const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), SAVE_KEY);
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    return saved;
  };

  // ── mission ─────────────────────────────────────────────────────────────
  if (SCENARIOS.has('mission')) {
    console.log('[mission]');
    const { context, page } = await boot();
    const before = await saveFromMenu(page);
    await page.click('#planetarium-btn-tools');
    await sleep(300);
    await page.click('.tools-parent');
    await sleep(200);
    await page.click('.tools-subitem >> nth=0');
    // The mission owns the scene once its controls lock and its clock reads its own year.
    await page.waitForFunction(() => document.getElementById('planetarium-btn-map')?.disabled === true
      && window.__moon.getTimeMs() < Date.UTC(1990, 0, 1), null, { timeout: 120_000 });
    await sleep(2000);
    const missionNow = await page.evaluate(() => window.__moon.getTimeMs());
    const during = await saveFromMenu(page);
    const stillMission = await page.evaluate(() => document.getElementById('planetarium-btn-map')?.disabled === true);
    const detail = {
      beforeTime: iso(before.astroTimeUtcMs), missionTime: iso(missionNow), savedTime: iso(during.astroTimeUtcMs),
      savedAuFromBefore: auApart(during.positionAU, before.positionAU),
    };
    check(stillMission, 'mission: the save was made with the mission still running', { stillMission });
    check(Math.abs(during.astroTimeUtcMs - before.astroTimeUtcMs) < 60_000 && Math.abs(during.astroTimeUtcMs - missionNow) > 365 * DAY_MS,
      'mission: a save during the mission keeps the journey\'s clock, not the mission\'s', detail);
    check(detail.savedAuFromBefore < 0.01, 'mission: and the journey\'s position', detail);
    // Exit puts the journey back, as it did before saves served the stash.
    await page.click('#historic-exit');
    await page.waitForFunction(() => document.getElementById('planetarium-btn-map')?.disabled === false, null, { timeout: 60_000 });
    await sleep(1500);
    const afterExit = await page.evaluate(() => window.__moon.getTimeMs());
    check(Math.abs(afterExit - before.astroTimeUtcMs) < 10 * 60_000, 'mission: Exit restores the journey\'s clock', { afterExit: iso(afterExit), before: iso(before.astroTimeUtcMs) });
    await context.close();
  }

  // ── menu ────────────────────────────────────────────────────────────────
  if (SCENARIOS.has('menu')) {
    console.log('[menu]');
    const { context, page } = await boot();
    const t0 = await page.evaluate(() => window.__moon.getTimeMs());
    await sleep(1200);
    const t1 = await page.evaluate(() => window.__moon.getTimeMs());
    check(t1 > t0, 'menu: the clock is running before ☰ opens', { t0: iso(t0), t1: iso(t1) });
    const saved = await saveFromMenu(page);
    check(saved.astroTimePaused === false, 'menu: Save from ☰ stores the clock running, as the user left it', { astroTimePaused: saved.astroTimePaused });
    check(saved.moving === true, 'menu: and the ship moving', { moving: saved.moving });
    const t2 = await page.evaluate(() => window.__moon.getTimeMs());
    await sleep(1200);
    const t3 = await page.evaluate(() => window.__moon.getTimeMs());
    check(t3 > t2, 'menu: closing ☰ resumes the clock', { t2: iso(t2), t3: iso(t3) });
    // The control: the user's own pause is kept.
    await page.keyboard.press('Space');
    await sleep(400);
    const paused = await saveFromMenu(page);
    check(paused.astroTimePaused === true, 'menu: a clock the user paused first is stored paused', { astroTimePaused: paused.astroTimePaused });
    // ☰ yields to the date: the Time panel opens with ☰ closed and its
    // controls live. Run from the user's own pause, so only Play can move the
    // clock (closing ☰ would resume a clock that ☰ had paused).
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    await page.click('#time-clock');
    await sleep(400);
    const yielded = await page.evaluate(() => ({
      menu: document.getElementById('planetarium-menu-panel').classList.contains('visible'),
      time: document.getElementById('time-panel').classList.contains('visible'),
    }));
    check(!yielded.menu && yielded.time, 'menu: the date pressed under ☰ closes ☰ and opens the Time panel', yielded);
    await page.click('#planetarium-time-play');
    const t4 = await page.evaluate(() => window.__moon.getTimeMs());
    await sleep(1200);
    const t5 = await page.evaluate(() => window.__moon.getTimeMs());
    check(t5 > t4, 'menu: and Play there runs the clock', { t4: iso(t4), t5: iso(t5) });
    // Left as found: paused by the user, the Time panel closed, and no button
    // holding focus (a Space on a focused button presses it instead of
    // toggling the clock). The wait outlasts the pause guard, which refuses a
    // resume for 350 ms after a pause (a double-click's second half).
    await page.click('#planetarium-time-pause');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement?.blur?.());
    await sleep(800);
    // The help sheet: running again, then ☰ → Help, and the page-hide save.
    await page.keyboard.press('Space');
    await sleep(400);
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    await page.click('#planetarium-btn-help');
    await sleep(500);
    const help = await page.evaluate((key) => {
      localStorage.removeItem(key);
      const open = document.getElementById('planetarium-help')?.classList.contains('visible') ?? null;
      window.dispatchEvent(new Event('pagehide'));
      return { open, saved: JSON.parse(localStorage.getItem(key) ?? 'null') };
    }, SAVE_KEY);
    check(help.open === true && help.saved?.astroTimePaused === false && help.saved?.moving === true,
      'menu: a save under the help sheet stores the clock running and the ship moving',
      { helpOpen: help.open, astroTimePaused: help.saved?.astroTimePaused, moving: help.saved?.moving });
    await context.close();
  }

  // ── preferences ─────────────────────────────────────────────────────────
  if (SCENARIOS.has('preferences')) {
    console.log('[preferences]');
    const SHIP_KEY = 'planetarium-show-ship';
    const ORBITS_KEY = 'planetarium-orbit-lines';
    const labels = (page) => page.evaluate(() => ({
      ship: document.getElementById('settings-ship-label')?.textContent,
      orbits: document.getElementById('settings-orbits-label')?.textContent,
    }));
    const keys = (page) => page.evaluate(([a, b]) => ({ ship: localStorage.getItem(a), orbits: localStorage.getItem(b) }), [SHIP_KEY, ORBITS_KEY]);
    const { context, page } = await boot();
    const fresh = await labels(page);
    check(fresh.ship === 'On' && fresh.orbits === 'Off', 'preferences: the toggles start at their defaults', fresh);
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    await page.click('#settings-ship-toggle');
    await page.click('#settings-orbits-toggle');
    await sleep(200);
    const flipped = await labels(page);
    const written = await keys(page);
    check(flipped.ship === 'Off' && flipped.orbits === 'On', 'preferences: the flips show on the rows', flipped);
    check(written.ship === 'false' && written.orbits === 'true', 'preferences: each flip lands on its own key', written);
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    const saved = await saveFromMenu(page);
    check(!('showShip' in saved) && !('showOrbitLines' in saved), 'preferences: the journey save carries no copy of the toggles', { fields: Object.keys(saved).filter((k) => /^show|Pref$|systemSlowdown/.test(k)) });
    // ☰ → New Journey asks twice. Landed first, so the reset has a landing
    // to throw away: one press arms the row and throws nothing away; the
    // second resets the journey, closes ☰, and keeps the toggles.
    await page.evaluate(() => window.__moon.land('Moon'));
    await page.waitForFunction(() => window.__moon.probeLanded()?.landedOn, null, { timeout: 90_000 });
    await sleep(3000);
    await saveFromMenu(page);
    const journey = (p) => p.evaluate((key) => {
      const raw = localStorage.getItem(key);
      const row = document.getElementById('planetarium-btn-new');
      return {
        saved: raw ? JSON.parse(raw) : null,
        landed: window.__moon.probeLanded()?.landedOn?.name ?? null,
        menu: document.getElementById('planetarium-menu-panel').classList.contains('visible'),
        row: row.textContent, armed: row.classList.contains('armed'),
      };
    }, SAVE_KEY);
    await page.click('#planetarium-btn-menu');
    await sleep(300);
    await page.click('#planetarium-btn-new');
    await sleep(800);
    const once = await journey(page);
    check(once.menu && once.armed && once.row === 'Tap again to start over', 'preferences: one press on ☰ → New Journey arms the row and leaves ☰ up', { menu: once.menu, armed: once.armed, row: once.row });
    check(once.landed === 'Moon' && once.saved?.landedOn?.name === 'Moon', 'preferences: and throws nothing away (the landing and its save stand)', { landed: once.landed, savedLanding: once.saved?.landedOn ?? null });
    await page.click('#planetarium-btn-new');
    await sleep(800);
    const twice = await journey(page);
    const fresh0 = { x: 0.28, y: 0.015, z: 0.04 };
    check(!twice.menu && twice.landed === null && (twice.saved === null || (!twice.saved.landedOn && auApart(twice.saved.positionAU, fresh0) < 0.01)),
      'preferences: the second press starts a new journey and closes ☰', { menu: twice.menu, landed: twice.landed, saved: twice.saved && { landedOn: twice.saved.landedOn ?? null, positionAU: twice.saved.positionAU } });
    check(!twice.armed && twice.row === 'New Journey', 'preferences: and the row reads New Journey again', { row: twice.row });
    const afterNew = await labels(page);
    const keysAfterNew = await keys(page);
    check(afterNew.ship === 'Off' && afterNew.orbits === 'On', 'preferences: ☰ → New Journey keeps the toggles', afterNew);
    check(keysAfterNew.ship === 'false' && keysAfterNew.orbits === 'true', 'preferences: and their keys', keysAfterNew);
    if (await menuOpen(page)) { await page.click('#planetarium-btn-menu'); await sleep(300); }
    // A reload lands on "Welcome back"; its New Journey button used to be
    // where the toggles died. The same tab, on purpose: the init script
    // clears storage once per tab, and a fresh tab would wipe the keys.
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.goto(`${URL}/?auto=planetarium`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('planetarium-resume-prompt')?.classList.contains('visible'), null, { timeout: 180_000 });
    await page.click('#resume-btn-new');
    await page.waitForFunction(() => window.__moon?.ready?.(), null, { timeout: 180_000 });
    await page.waitForFunction(() => {
      const s = document.getElementById('loading-screen');
      return !s || s.classList.contains('hidden') || getComputedStyle(s).display === 'none';
    }, null, { timeout: 180_000 });
    await sleep(1500);
    const afterReload = await labels(page);
    check(afterReload.ship === 'Off' && afterReload.orbits === 'On', 'preferences: "Welcome back" → New Journey keeps the toggles', afterReload);
    await context.close();

    // A journey from before the keys existed: its copies are read once and
    // copied onto the keys, and the next save drops them.
    const legacyContext = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    await legacyContext.addInitScript(([key]) => {
      try {
        localStorage.clear(); indexedDB.deleteDatabase('orbital-sim-storage');
        localStorage.setItem('planetarium-help-seen', '1'); localStorage.setItem('planetarium-surface-hint-seen', '1');
        localStorage.setItem(key, JSON.stringify({
          positionAU: { x: 0.28, y: 0.015, z: 0.04 }, headingRad: 0, speed: 1, visitedPlanets: [], distanceTraveled: 0,
          timeElapsed: 0, timestamp: Date.now(), autopilot: false, astroTimeUtcMs: Date.now(),
          showShip: false, showOrbitLines: true, labelDistancesMode: 'always', headingBasis: 'ecliptic',
        }));
      } catch {}
    }, [SAVE_KEY]);
    const legacyPage = await legacyContext.newPage();
    legacyPage.on('pageerror', (e) => { console.log('[pageerror]', e.message); failures.push(`pageerror: ${e.message}`); });
    await legacyPage.goto(`${URL}/?auto=planetarium`, { waitUntil: 'domcontentloaded' });
    await legacyPage.waitForFunction(() => document.getElementById('planetarium-resume-prompt')?.classList.contains('visible'), null, { timeout: 180_000 });
    await legacyPage.click('#resume-btn-continue');
    await legacyPage.waitForFunction(() => window.__moon?.ready?.(), null, { timeout: 180_000 });
    await sleep(1500);
    const migrated = await keys(legacyPage);
    const legacyLabels = await labels(legacyPage);
    check(migrated.ship === 'false' && migrated.orbits === 'true', 'preferences: an older journey\'s toggles are copied onto the keys', migrated);
    check(legacyLabels.ship === 'Off' && legacyLabels.orbits === 'On', 'preferences: and applied', legacyLabels);
    const resaved = await saveFromMenu(legacyPage);
    check(!('showShip' in resaved) && !('labelDistancesMode' in resaved), 'preferences: the next save no longer carries them', { fields: Object.keys(resaved).filter((k) => /^show|Pref$|Mode$|systemSlowdown/.test(k)) });
    await legacyContext.close();
  }

  // ── resume ──────────────────────────────────────────────────────────────
  if (SCENARIOS.has('resume')) {
    console.log('[resume]');
    const { context, page } = await boot();
    /** The page-hide save, fired by hand and read back. */
    const pagehideSave = () => page.evaluate((key) => {
      localStorage.removeItem(key);
      window.dispatchEvent(new Event('pagehide'));
      return JSON.parse(localStorage.getItem(key) ?? 'null');
    }, SAVE_KEY);
    const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), SAVE_KEY);
    /** A reload in the same tab (the init script clears storage once per tab)
     *  up to "Welcome back". */
    const reloadToPrompt = async () => {
      await page.goto(`${URL}/?auto=planetarium`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.getElementById('planetarium-resume-prompt')?.classList.contains('visible'), null, { timeout: 180_000 });
      await sleep(300);
    };
    const left = await pagehideSave();
    check(left?.moving === true && left?.astroTimePaused === false, 'resume: the journey left behind is moving, its clock running',
      { moving: left?.moving, astroTimePaused: left?.astroTimePaused });
    await reloadToPrompt();
    const atPrompt = await stored();
    check(atPrompt !== null && auApart(atPrompt.positionAU, left.positionAU) < 0.01, 'resume: the reload restored that journey',
      { auFromLeft: atPrompt && auApart(atPrompt.positionAU, left.positionAU) });
    await sleep(20_000);
    console.log('  … 20 s with the prompt up');
    const byHand = await pagehideSave();
    const handDetail = {
      auMoved: byHand && auApart(byHand.positionAU, atPrompt.positionAU),
      clockMovedMs: byHand && byHand.astroTimeUtcMs - atPrompt.astroTimeUtcMs,
      moving: byHand?.moving, astroTimePaused: byHand?.astroTimePaused,
    };
    check(byHand !== null && handDetail.auMoved < 1e-6 && Math.abs(handDetail.clockMovedMs) < 1000,
      'resume: a save fired by hand 20 s into the prompt stores the journey where the reload found it', handDetail);
    check(byHand?.moving === true && byHand?.astroTimePaused === false, 'resume: and stores the ship moving, the clock running', handDetail);
    // Cleared, so what is read next can only be the autosave's.
    await page.evaluate((key) => localStorage.removeItem(key), SAVE_KEY);
    await sleep(22_000);
    const autosaved = await stored();
    const autoDetail = {
      written: autosaved !== null,
      auMoved: autosaved && auApart(autosaved.positionAU, atPrompt.positionAU),
      clockMovedMs: autosaved && autosaved.astroTimeUtcMs - atPrompt.astroTimeUtcMs,
      moving: autosaved?.moving, astroTimePaused: autosaved?.astroTimePaused,
      promptUp: await page.evaluate(() => document.getElementById('planetarium-resume-prompt')?.classList.contains('visible')),
    };
    check(autoDetail.promptUp && autosaved !== null && autoDetail.auMoved < 1e-6 && Math.abs(autoDetail.clockMovedMs) < 1000,
      'resume: the autosave 42 s into the prompt stores the journey where the reload found it', autoDetail);
    check(autosaved?.moving === true && autosaved?.astroTimePaused === false, 'resume: and stores the ship moving, the clock running', autoDetail);
    await page.click('#resume-btn-continue');
    await sleep(1500);
    const r1 = await pagehideSave();
    await sleep(2000);
    const r2 = await pagehideSave();
    const resumed = {
      auMoved: r1 && r2 && auApart(r2.positionAU, r1.positionAU),
      clockMovedMs: r1 && r2 && r2.astroTimeUtcMs - r1.astroTimeUtcMs,
      moving: r2?.moving, astroTimePaused: r2?.astroTimePaused,
    };
    check(resumed.auMoved > 1e-4 && resumed.clockMovedMs > 1000 && resumed.moving === true && resumed.astroTimePaused === false,
      'resume: Resume moves the ship and runs the clock again', resumed);
    await reloadToPrompt();
    await page.click('#resume-btn-new');
    await sleep(1500);
    const fresh = await pagehideSave();
    const fresh0 = { x: 0.28, y: 0.015, z: 0.04 };
    const freshDetail = {
      auFromStart: fresh && auApart(fresh.positionAU, fresh0), moving: fresh?.moving, astroTimePaused: fresh?.astroTimePaused,
      visited: fresh?.visitedPlanets,
    };
    check(fresh !== null && freshDetail.auFromStart < 0.01 && fresh.moving === true && fresh.astroTimePaused === false,
      'resume: New Journey stores the new journey\'s start, moving with its clock running', freshDetail);
    await context.close();
  }
} finally {
  await browser.close();
  release();
}

console.log(failures.length ? `\nFAIL (${failures.length}): ${failures.join('; ')}` : '\nPASS');
process.exit(failures.length ? 1 : 0);

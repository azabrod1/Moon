// Asserting regression battery for teleport arrivals (the drive-by): drives
// the REAL map-Travel funnel per target, records the authored pose from
// __moon.arrivalPose() and a 100 ms trace of distance + speed + governor
// owner, then asserts the arrival contract:
//   drop at the authored standoff (planets ~8.8 radii, on the lit half:
//   at most 90° off the sunward radial), a pass at the
//   authored impact parameter — 1.8 rendered radii, or the hull clearance
//   floor or one camera boom where either is wider, which is the moonlet
//   case — never a graze, never inside the camera's own trail, no foreign
//   body BINDING the speed cap on the approach (the Deimos signature), a
//   completed departure, and for planets no long crawl after the pass (at
//   most 6 s below 0.8 of the target's own pacing in the 15 s after
//   perigee). No arrival parks: the smallest moons in the catalogue fly the
//   same pass as the Moon.
// The clock is PINNED per scenario: incidental-moon encounters are epoch
// lottery, so a drifting epoch would make failures unreproducible.
//
// Usage: node tools/flyby-probe.mjs [comma-separated target keys]
//   MOON_URL=http://localhost:5173/ overrides the dev server.
// Exit code 0 = every assertion on every target passed. Takes
// /tmp/moon-browser.lock (tools/browserLock.mjs).
import { chromium } from 'playwright';
import { takeBrowserLock } from './browserLock.mjs';

const URL_BASE = process.env.MOON_URL || 'http://localhost:5173/';
// Fixed epoch for every run (2026-08-22T00:00Z) + a second Mars epoch 10
// days on, hunting the moon-lane lottery deterministically.
const EPOCH_MS = Date.UTC(2026, 7, 22);

const ALL = [
  { key: 'mars', name: 'Mars', ms: 45_000 },
  { key: 'mars-epoch2', name: 'Mars', ms: 45_000, epochMs: EPOCH_MS + 10 * 86400e3 },
  { key: 'mercury', name: 'Mercury', ms: 40_000 },
  { key: 'venus', name: 'Venus', ms: 45_000 },
  { key: 'jupiter', name: 'Jupiter', ms: 60_000 },
  { key: 'saturn', name: 'Saturn', ms: 60_000 },
  { key: 'uranus', name: 'Uranus', ms: 60_000 },
  // Uranus at its ~2030 solstice: the ring pole rides the sun line — the
  // pole-on geometry the candidate fan must rotate away from.
  { key: 'uranus-2030', name: 'Uranus', ms: 60_000, epochMs: Date.UTC(2030, 9, 1) },
  { key: 'neptune', name: 'Neptune', ms: 60_000 },
  // Two epochs where no lane in the fan is clean: the inner moons sit where
  // every pass goes. The best whole-run lane here was a night-side crescent
  // whose approach a moon braked (Galatea at Neptune), so these pin the lit
  // drop and the unbraked approach together.
  { key: 'neptune-2026-12', name: 'Neptune', ms: 60_000, epochMs: Date.UTC(2026, 11, 1, 12) },
  { key: 'uranus-2027-08', name: 'Uranus', ms: 60_000, epochMs: Date.UTC(2027, 7, 1) },
  // Three epochs where no lane is clean and ranking the unbraked lanes by
  // their whole-run score shipped a lit approach that crawls away after the
  // pass: 7 to 13 s below 0.8 of the pacing, past Juliet and Puck to Miranda
  // at Uranus and past Thalassa to Proteus at Neptune. These pin the exit.
  { key: 'uranus-2028-01', name: 'Uranus', ms: 60_000, epochMs: Date.parse('2028-01-12T22:08:09.772Z') },
  { key: 'uranus-2029-06', name: 'Uranus', ms: 60_000, epochMs: Date.parse('2029-06-17T04:02:30.840Z') },
  { key: 'neptune-2027-09', name: 'Neptune', ms: 60_000, epochMs: Date.parse('2027-09-08T21:55:20.015Z') },
  // A fourth epoch of the same kind. Under an approach gate of 0.80,
  // uranus-2028-01 and neptune-2027-09 ship the same lane under either
  // ranking, so they no longer tell the two apart; this one does. Ranked by
  // whole-run score it would ship a lane 60° off the Sun that crawls about
  // 14 s after the pass (modelled); the shortest braked exit ships a lane
  // 20° off that crawls about 2 s (flown at 1.4 s).
  { key: 'uranus-2028-04', name: 'Uranus', ms: 60_000, epochMs: Date.parse('2028-04-26T14:14:04.518Z') },
  // The arrival rule's approach gate is this probe's own limit, 0.8 of the
  // target's law, with no headroom. Here no lane is clean and the shipped
  // lane's approach is modelled at 0.804, half lit at 90° off the Sun; with
  // uranus-2030 (0.802) and neptune-2026-12 (0.813) it checks that the
  // planner's approach measure reads no higher than the flown glide where
  // the gate meets the limit. Under a gate of 0.85 this date ships a lane
  // that crawls about 6 s after the pass, at the exit bound below (flown
  // once at 6.8 s), so it also fails if the gate goes back up.
  { key: 'uranus-2031-12', name: 'Uranus', ms: 60_000, epochMs: Date.parse('2031-12-13T16:03:25.367Z') },
  { key: 'pluto', name: 'Pluto', ms: 45_000 },
  { key: 'io', name: 'Io', ms: 30_000, parent: 'Jupiter' },
  { key: 'ganymede', name: 'Ganymede', ms: 30_000, parent: 'Jupiter' },
  // The two smallest passes in the battery — the ex-park class. Both fly
  // the camera-boom floor: a miss of one trail length, which at Styx is
  // nearly four collision shells, so neither touches its shell. The window
  // is the moonlet glide's own timeline; Styx keeps the long one because
  // its standoff sits on the arrival floor and its sling is the slowest in
  // the catalogue.
  { key: 'deimos', name: 'Deimos', ms: 30_000, parent: 'Mars' },
  { key: 'styx', name: 'Styx', ms: 60_000, parent: 'Pluto' },
];
const only = process.argv[2] ? process.argv[2].split(',') : null;
const TARGETS = only ? ALL.filter((t) => only.includes(t.key)) : ALL;

const IMPACT_RADII = 1.8;
// The exit contract, planets only: from perigee to EXIT_WINDOW_S after it,
// the ship may spend at most EXIT_CRAWL_MAX_S below EXIT_BRAKED_SHARE of the
// target's own pacing. A Uranus pass crawling past its moonlets for 10 s
// while the camera looks back at a crescent is what this catches; a moon's
// pass is left out, because after perigee its parent owns the cap by right.
const EXIT_WINDOW_S = 15;
const EXIT_CRAWL_MAX_S = 6;
const EXIT_BRAKED_SHARE = 0.8;
const failures = [];
const note = (target, ok, label, detail) => {
  const line = `${ok ? '  ok ' : 'FAIL '} ${target.padEnd(12)} ${label}${detail ? `  (${detail})` : ''}`;
  console.log(line);
  if (!ok) failures.push(line);
};

const v3 = (a) => ({ x: a[0], y: a[1], z: a[2] });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a) => Math.hypot(a.x, a.y, a.z);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const kmS = (text) => {
  const m = /([\d,]+) km\/s/.exec(text ?? '');
  return m ? Number(m[1].replaceAll(',', '')) : null;
};

const release = await takeBrowserLock('flyby');
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});

for (const [index, T] of TARGETS.entries()) {
  console.log(`[flyby] ${T.key} (${index + 1}/${TARGETS.length})`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
      indexedDB.deleteDatabase('orbital-sim-storage');
      // A fresh profile opens on the first-visit welcome card, which refuses
      // the map (isHelpOpen) without being the help card dismissed below.
      localStorage.setItem('planetarium-help-seen', '1');
    } catch { /* fresh-profile best effort */ }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL_BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => !!(window.__moon && window.__moon.ready() === true),
    undefined,
    { timeout: 120_000 },
  );
  console.log(`[flyby] ${T.key} booted`);

  // First-run help card silently blocks openMap().
  for (let i = 0; i < 3; i++) {
    const open = await page.evaluate(
      () => !!document.querySelector('#planetarium-help.visible'),
    );
    if (!open) break;
    const btn = await page.$('#planetarium-help .planetarium-help-card button');
    if (btn) await btn.click().catch(() => {});
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
  }

  await page.evaluate((ms) => window.__moon.setTimeMs(ms), T.epochMs ?? EPOCH_MS);
  await page.waitForTimeout(800);

  const opened = await page.evaluate(() => window.__moon.openMap());
  await page.waitForTimeout(1500);
  const picked = await page.evaluate((n) => window.__moon.mapPick(n), T.name);
  await page.waitForTimeout(600);
  // The pacing a planet pass would fly with no other body near, for the exit
  // contract: min(commanded, governedSpeedCap(height, R, approach cosine)),
  // the app's own governor law, with the approach cosine read off the flown
  // direction and the commanded speed the throttle's own system blend
  // (systemSpeedFactor) at a fresh profile's dials (cruise 1.0 c, system
  // 0.083 c). The HUD speed held against it is what the user flew.
  if (!T.parent) {
    await page.evaluate(async () => {
      window.__arr = await import('/src/planetarium/arrivalLogic.ts');
      window.__thr = await import('/src/planetarium/throttlePolicy.ts');
      window.__pd = await import('/src/planetarium/planets/planetData.ts');
    });
  }
  const committed = await page.evaluate(({ n, planet }) => {
    window.__trace = [];
    const t0 = performance.now();
    const KM = 149597870.7;
    const P = planet ? window.__pd.PLANETARIUM_BODIES.find((b) => b.name === n) : null;
    let prevRel = null;
    window.__traceTimer = setInterval(() => {
      const p = window.__moon.probe(n);
      const o = window.__moon.governorOwner();
      let paceKmS = null;
      if (P && p && p.bodyAbs && p.playerAbs) {
        const rel = [p.playerAbs.x - p.bodyAbs.x, p.playerAbs.y - p.bodyAbs.y, p.playerAbs.z - p.bodyAbs.z];
        const dist = Math.hypot(...rel);
        if (prevRel) {
          const d = [rel[0] - prevRel[0], rel[1] - prevRel[1], rel[2] - prevRel[2]];
          const dl = Math.hypot(...d);
          if (dl > 0) {
            const cos = -(rel[0] * d[0] + rel[1] * d[1] + rel[2] * d[2]) / (dist * dl);
            const A = window.__arr;
            const c = window.__pd.LIGHT_SPEED_AU_PER_S;
            const f = window.__thr.systemSpeedFactor(p.playerAbs.x, p.playerAbs.y, p.playerAbs.z,
              [{ name: n, systemRadiusAU: P.systemRadiusAU }], new Map([[n, p.bodyAbs]])).factor;
            const commanded = c * 0.083 + (c - c * 0.083) * f;
            const cap = A.governedSpeedCap(dist - p.radiusAU, p.radiusAU, cos,
              A.BODY_APPROACH_K_PER_S, A.BODY_APPROACH_V_MIN_AU_S);
            paceKmS = Math.min(commanded, cap) * KM;
          }
        }
        prevRel = rel;
      }
      window.__trace.push({
        t: (performance.now() - t0) / 1000,
        dist: p && p.distToBodyAU,
        moving: p && p.moving,
        owner: o && o.name,
        binding: !!(o && o.binding),
        paceKmS,
        speedKmS: (() => {
          const m = /([\d,]+) km\/s/.exec(
            (document.getElementById('stat-speed') || {}).textContent ?? '',
          );
          return m ? Number(m[1].replaceAll(',', '')) : null;
        })(),
      });
    }, 100);
    return window.__moon.mapCommit('travel');
  }, { n: T.name, planet: !T.parent });

  // Waited out in slices so a long battery keeps printing while it flies.
  for (let flown = 0; flown < T.ms; flown += 30_000) {
    await page.waitForTimeout(Math.min(30_000, T.ms - flown));
    if (flown + 30_000 < T.ms) console.log(`[flyby] ${T.key} flying, ${(flown + 30_000) / 1000} of ${T.ms / 1000} s`);
  }
  const trace = await page.evaluate(() => {
    clearInterval(window.__traceTimer);
    return window.__trace;
  });
  const pose = await page.evaluate(() => window.__moon.arrivalPose());
  await context.close();

  note(T.key, opened && picked && committed, 'funnel opened/picked/committed',
    `${opened}/${picked}/${committed}`);
  note(T.key, errors.length === 0, 'no page errors', errors.join('; ').slice(0, 120));
  if (!pose) {
    note(T.key, false, 'authored pose recorded');
    continue;
  }
  note(T.key, pose.body === T.name, 'pose is for this target', pose.body);

  const pos = v3(pose.position);
  const aim = v3(pose.aimPoint);
  const body = v3(pose.bodyPosition);
  const R = pose.renderedRAU;
  const sep = len(sub(pos, body));
  note(T.key, Math.abs(sep - pose.standoffAU) < 1e-9 * Math.max(sep, 1e-9),
    'drop sits exactly at the authored standoff');

  const samples = trace.filter((s) => Number.isFinite(s.dist));
  const perigee = samples.reduce((m, s) => Math.min(m, s.dist), Infinity);
  const perigeeIdx = samples.findIndex((s) => s.dist === perigee);

  if (!T.parent) {
    const ratio = pose.standoffAU / R;
    note(T.key, ratio > 8.5 && ratio < 9.2, 'planet standoff ~8.8 radii', ratio.toFixed(3));
    // The drop's phase (Sun–planet–drop; the pose is heliocentric, so the Sun
    // is the origin) never passes a right angle: the destination arrives at
    // least half lit, never as a black disc. The slack is float noise on a
    // drop that sits exactly at 90°.
    const toDrop = sub(pos, body);
    const cosPhase = -dot(toDrop, body) / (len(toDrop) * len(body));
    const phaseDeg = Math.acos(Math.max(-1, Math.min(1, cosPhase))) * 180 / Math.PI;
    note(T.key, phaseDeg <= 90 + 1e-6, 'planet drop at most 90° off-sun (lit half)',
      `${phaseDeg.toFixed(1)}°`);
  }
  // Authored b comes straight off the pose record (the aim point includes
  // the one-shot lead, so re-deriving from the jump-time center is off by
  // exactly the lead); the ray check below still guards gross aim breakage.
  // The law is max(1.8 rendered radii, the hull clearance floor, one camera
  // boom): neither floor shrinks with the mesh, so at moonlet scale a floor
  // is the wider term and the pass flies it instead. The boom floor is what
  // keeps the pass in front of the ship — a closer miss would cross inside
  // the camera's own trail.
  const bAU = pose.bAU ?? IMPACT_RADII * R;
  // The band's top allows the swing factor: b is the OFFSET that produces
  // the required miss, so it exceeds the floor by 1/cos(off-axis) — 12% at
  // Styx, the widest swing in the catalogue, and ~0 for every planet.
  const bLaw = Math.max(IMPACT_RADII * R, 1.15 * pose.shellAU, pose.camDistAU);
  note(T.key, bAU > 0.98 * bLaw && bAU < 1.15 * bLaw,
    'authored b is max(1.8 radii, clearance floor, one camera boom)',
    `${(bAU / bLaw).toFixed(4)} of law, ${(bAU / R).toFixed(2)} R, ${(bAU / pose.camDistAU).toFixed(2)} booms`);
  note(T.key, bAU >= pose.camDistAU,
    'the pass never crosses inside the camera trail',
    `${(bAU / pose.camDistAU).toFixed(3)} booms`);
  // Measured against the LED centre, not the jump-time one: the aim is
  // composed around where the body will be at closest approach, and at
  // moonlet scale that lead is several times the impact parameter itself
  // (Deimos and Styx read 1.74x against the jump-time centre while their
  // FLOWN perigees sit on the authored b).
  const aimCentre = v3(pose.aimCenter);
  const u = sub(aim, pos);
  const uLen = len(u);
  const un = { x: u.x / uLen, y: u.y / uLen, z: u.z / uLen };
  const rel = sub(aimCentre, pos);
  const along = Math.max(dot(rel, un), 0);
  const missAU = len(sub(rel, { x: un.x * along, y: un.y * along, z: un.z * along }));
  // b is the aim OFFSET; the MISS it produces is b shaved by the swing —
  // and by whatever part of the one-shot lead lies along the same
  // perpendicular. What the law floors is the miss, so that is what is
  // asserted: the ray clears the required miss, and can never exceed the
  // offset that produced it. At planet scale the two are the same number to
  // a third of a percent; at a floored moonlet pass the swing reaches 26°
  // and the miss runs ~11% under b. The 2% slack under the floor is the
  // lead's perpendicular component, which the aim composes around the led
  // centre while measuring the offset from the jump-time one — 1.6 km on
  // Styx's 220.
  const missFloor = Math.max(1.15 * pose.shellAU, pose.camDistAU);
  note(T.key, missAU >= missFloor * 0.98 && missAU <= bAU * 1.001,
    'aim ray clears the required miss, never exceeding the authored b',
    `${(missAU / missFloor).toFixed(3)} of floor, ${(missAU / bAU).toFixed(4)} of b`);

  // The flown pass is measured against the ray's own miss for the same
  // reason: that, not the offset, is the geometry the ship was aimed at.
  const measured = perigee / missAU;
  note(T.key, measured > 0.85 && measured < 1.25, 'measured perigee near authored',
    measured.toFixed(4));
  note(T.key, perigee >= 1.2 * R, 'never a graze', `${(perigee / R).toFixed(3)} R`);

  // The dance test, the product contract itself: on the glide (inside 0.8
  // standoffs, above the sling zone where the cap legitimately opens), speed
  // never RISES more than 5% sample-to-sample. A foreign body may shadow the
  // cap — that reads as a slightly conservative glide — but only while it
  // stays within 0.80 of the target's own law; below that it surges on
  // release (measured: 0.83 shadows seamlessly, 0.54 dances).
  // The sling is cut off in TIME, not in radii: the cap opens as the
  // approach stops being a closing course, which happens a few tenths of a
  // second before perigee whatever the pass is worth in rendered radii. A
  // floored moonlet turns at nine radii, where the old `2.5 R` bound would
  // have counted its whole sling as glide; a second of exclusion is scale
  // free, and the dance this test was written for ran for many seconds
  // mid-approach, nowhere near it.
  const KM_PER_AU = 1.496e8;
  const slingFromS = samples[perigeeIdx].t - 1;
  const glide = samples.filter((s, i) =>
    i <= perigeeIdx && s.t <= slingFromS &&
    s.dist < pose.standoffAU * 0.8 && s.dist > R * 2.5 &&
    Number.isFinite(s.speedKmS));
  let rises = 0;
  for (let i = 1; i < glide.length; i++) {
    if (glide[i].speedKmS > glide[i - 1].speedKmS * 1.05) rises++;
  }
  note(T.key, rises === 0, 'no speed surges on the glide (the dance test)',
    rises ? `${rises} rises` : '');

  const okOwners = new Set([T.name, T.parent].filter(Boolean));
  const deepForeign = glide.filter((s) => {
    if (!s.binding || !s.owner || okOwners.has(s.owner)) return false;
    const targetLawKmS = 0.25 * Math.max(s.dist - R, 0) * KM_PER_AU;
    return targetLawKmS > 0 && s.speedKmS < targetLawKmS * 0.8;
  });
  note(T.key, deepForeign.length === 0,
    'no foreign body suppresses the glide below 0.8 of the target law',
    deepForeign.length
      ? `${deepForeign.length} samples, first ${deepForeign[0].owner} @ t=${deepForeign[0].t.toFixed(1)}s`
      : '');

  // Departure: the pass completes and the ship genuinely leaves.
  const last = samples[samples.length - 1];
  note(T.key, perigeeIdx < samples.length - 5 && last.dist > perigee * 2,
    'pass completes and departs', `final ${(last.dist / R).toFixed(1)} R`);

  // The exit: no long crawl after the pass. Seconds are summed between
  // samples, as flown.
  if (!T.parent) {
    const tPeri = samples[perigeeIdx].t;
    const win = samples.filter((s, i) => i >= perigeeIdx && s.t <= tPeri + EXIT_WINDOW_S &&
      Number.isFinite(s.speedKmS) && Number.isFinite(s.paceKmS) && s.paceKmS > 0);
    let crawlS = 0;
    let minRatio = 1;
    const owners = {};
    for (let i = 1; i < win.length; i++) {
      const s = win[i];
      minRatio = Math.min(minRatio, s.speedKmS / s.paceKmS);
      if (s.speedKmS < EXIT_BRAKED_SHARE * s.paceKmS) {
        const dt = s.t - win[i - 1].t;
        crawlS += dt;
        if (s.binding && s.owner && s.owner !== T.name) owners[s.owner] = (owners[s.owner] ?? 0) + dt;
      }
    }
    const covered = last.t >= tPeri + EXIT_WINDOW_S && win.length > EXIT_WINDOW_S * 5;
    const who = Object.entries(owners).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ');
    note(T.key, covered && crawlS <= EXIT_CRAWL_MAX_S,
      `at most ${EXIT_CRAWL_MAX_S} s below ${EXIT_BRAKED_SHARE} of pace in the ${EXIT_WINDOW_S} s after perigee`,
      covered
        ? `${crawlS.toFixed(1)} s, min ${minRatio.toFixed(2)}${who ? `; ${who}` : ''}`
        : `trace covers ${(last.t - tPeri).toFixed(1)} s after perigee, ${win.length} paced samples`);
  }
}

await browser.close();
release();
console.log(failures.length ? `\n${failures.length} FAILURES` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);

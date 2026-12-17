import { describe, expect, it } from 'vitest';
import { MOON_SHAPES, moonShapeAreaRadius, moonShapeFor, moonShapeRadius, type MoonShape } from './moonShape';
import { moonShapeLimbAngle, moonShapeSunCover } from './moonShapeCover';
import { circleOcclusionFraction } from '../sunAppearance';

const DEG = Math.PI / 180;
const BALL: MoonShape = { key: 'ball', y2: 1, z2: 1, lumps: [], craters: [] };

type V = [number, number, number];
const norm = (v: V): V => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A camera `distance` tips from the centre toward `from`, and the unit
 *  directions across its line of sight: u turned `turnDeg` about that line
 *  from the first square direction, and w square to both. */
function view(from: V, distance: number, turnDeg = 0): { c: V; u: V; w: V; v: V } {
  const back = norm(from);
  const c: V = [back[0] * distance, back[1] * distance, back[2] * distance];
  const v: V = [-back[0], -back[1], -back[2]];
  const helper: V = Math.abs(v[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = norm(cross(v, helper));
  const e2 = cross(v, e1);
  const a = turnDeg * DEG;
  const u: V = [e1[0] * Math.cos(a) + e2[0] * Math.sin(a), e1[1] * Math.cos(a) + e2[1] * Math.sin(a), e1[2] * Math.cos(a) + e2[2] * Math.sin(a)];
  return { c, u, w: cross(v, u), v };
}

/** Does the line from c along unit dir meet the shape? Marched finely
 *  through the ball the shape lies inside, testing each point against f. */
function lineMeetsShape(shape: MoonShape, c: V, dir: V, steps = 4000): boolean {
  const b = dot(c, dir);
  const disc = b * b - (dot(c, c) - 1);
  if (disc < 0) return false;
  const t0 = -b - Math.sqrt(disc), t1 = -b + Math.sqrt(disc);
  if (t1 < 0) return false;
  for (let k = 0; k <= steps; k++) {
    const t = t0 + ((t1 - t0) * k) / steps;
    const p: V = [c[0] + t * dir[0], c[1] + t * dir[1], c[2] + t * dir[2]];
    const r = Math.hypot(...p);
    if (r === 0 || r <= moonShapeRadius(shape, p[0] / r, p[1] / r, p[2] / r)) return true;
  }
  return false;
}

/** Does the line meet the plain ellipsoid of the shape (no relief)? Exact. */
function lineMeetsEllipsoid(shape: MoonShape, c: V, dir: V): boolean {
  const m = (p: V, q: V) => p[0] * q[0] + shape.y2 * p[1] * q[1] + shape.z2 * p[2] * q[2];
  const a = m(dir, dir), b = m(dir, c), k = m(c, c) - 1;
  return b * b - a * k >= 0 && b < 0;
}

/** The sky angle to the limb toward u found by bisection on whether the
 *  line at that angle meets the body. */
function bruteLimb(meets: (dir: V) => boolean, v: V, u: V, iterations = 40): number {
  let lo = 0, hi = Math.PI / 2;
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    const dir: V = [v[0] * Math.cos(mid) + u[0] * Math.sin(mid), v[1] * Math.cos(mid) + u[1] * Math.sin(mid), v[2] * Math.cos(mid) + u[2] * Math.sin(mid)];
    if (meets(dir)) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function shapeOf(name: string, mode: 'smooth' | 'full'): MoonShape {
  const shape = moonShapeFor(name, mode);
  if (!shape) throw new Error(name);
  return shape;
}

// Side-on to the long axis (the tips on the limb), end-on (the waist all
// round) and two in between, each from a few tips away and from far.
const VIEWS: V[] = [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0.8, 0.001, -0.6], [0.5, 0.6, 0.62]];

describe('the limb of a moon that is not round', () => {
  it('is the ball\'s own for a round body: asin of one over the distance', () => {
    for (const distance of [1.05, 2, 5, 40, 1e4]) {
      for (const turn of [0, 70, 200]) {
        const { c, u } = view([0.3, -0.5, 0.8], distance, turn);
        expect(moonShapeLimbAngle(BALL, ...c, ...u)).toBeCloseTo(Math.asin(1 / distance), 12);
      }
    }
  });

  it('touches the measured ellipsoid exactly, from far off and from close in', () => {
    for (const name of Object.keys(MOON_SHAPES)) {
      const smooth = shapeOf(name, 'smooth');
      for (const from of VIEWS) {
        for (const distance of [1.6, 5, 1e3]) {
          for (const turn of [0, 45, 90, 160, 290]) {
            const { c, u, v } = view(from, distance, turn);
            const exact = bruteLimb((dir) => lineMeetsEllipsoid(smooth, c, dir), v, u);
            expect(Math.abs(moonShapeLimbAngle(smooth, ...c, ...u) - exact)).toBeLessThan(1e-9);
          }
        }
      }
    }
  });

  it('far off is the projected ellipse: a long tip side-on at one tip, the waist end-on at the short axes', () => {
    const shape = shapeOf('Prometheus', 'smooth');
    const far = 1e5;
    // Seen along +Z (side-on): +X is the long tip, +Y the polar axis.
    expect(moonShapeLimbAngle(shape, 0, 0, far, 1, 0, 0) * far).toBeCloseTo(1, 6);
    expect(moonShapeLimbAngle(shape, 0, 0, far, 0, 1, 0) * far).toBeCloseTo(1 / Math.sqrt(shape.y2), 6);
    // Seen along +X (end-on): the two short axes.
    expect(moonShapeLimbAngle(shape, far, 0, 0, 0, 0, 1) * far).toBeCloseTo(1 / Math.sqrt(shape.z2), 6);
  });

  it('follows the drawn shape, lumps and Stickney included', () => {
    // Against lines marched through the shape itself, every row from five
    // tips away, all round. The slice search finds the same limb to within a
    // few parts in a hundred thousand of its angle (the march's own grain);
    // reading the plain ellipsoid instead is off by up to 7%, and reading
    // its relief where the ellipsoid is touched by up to 9% (Stickney on the
    // limb: the outline bridges a hollow).
    let worst = 0;
    for (const name of Object.keys(MOON_SHAPES)) {
      const full = shapeOf(name, 'full');
      for (const from of VIEWS) {
        for (const turn of [0, 45, 90, 135, 180, 225, 270, 315]) {
          const { c, u, v } = view(from, 5, turn);
          const drawn = bruteLimb((dir) => lineMeetsShape(full, c, dir), v, u, 30);
          const limb = moonShapeLimbAngle(full, ...c, ...u);
          worst = Math.max(worst, Math.abs(limb - drawn) / drawn);
        }
      }
    }
    expect(worst).toBeLessThan(3e-4);
    // The marches take two to three seconds on a fast laptop and about twice
    // that on the deploy runner, past the runner's 5 s default for one test.
  }, 60_000);

  it('is the plain ellipsoid\'s at the long tips, where the relief fades to nothing', () => {
    const full = shapeOf('Prometheus', 'full');
    const smooth = shapeOf('Prometheus', 'smooth');
    // Side-on, toward +X: the line touches at the tip itself.
    expect(moonShapeLimbAngle(full, 0, 0, 5, 1, 0, 0)).toBeCloseTo(moonShapeLimbAngle(smooth, 0, 0, 5, 1, 0, 0), 12);
  });
});

describe('the Sun covered by a moon that is not round', () => {
  it('is the circle-circle overlap for a round body, Sun small or large, centre on or off the disc', () => {
    for (const distance of [5, 300]) {
      const { c, u, w } = view([0.2, 0.9, -0.4], distance);
      const moon = Math.asin(1 / distance);
      for (const sunOverMoon of [0.002, 0.3, 1, 1.7, 4]) {
        const sun = moon * sunOverMoon;
        for (let k = 0; k <= 40; k++) {
          const separation = ((moon + sun) * 1.1 * k) / 40;
          const want = circleOcclusionFraction(sun, moon, separation);
          expect(Math.abs(moonShapeSunCover(BALL, ...c, ...u, ...w, sun, separation) - want)).toBeLessThan(2e-3);
        }
      }
    }
  });

  it('hides a small Sun as its centre crosses the drawn limb: half at the limb, whole inside, none outside', () => {
    for (const name of ['Prometheus', 'Calypso', 'Phobos']) {
      const full = shapeOf(name, 'full');
      for (const turn of [0, 30, 90, 140]) {
        const { c, u, w } = view([0, 0.2, 1], 5, turn);
        const limb = moonShapeLimbAngle(full, ...c, ...u);
        const sun = 0.00049; // the Sun from Saturn, about a fortieth of a degree across
        expect(moonShapeSunCover(full, ...c, ...u, ...w, sun, limb)).toBeCloseTo(0.5, 2);
        expect(moonShapeSunCover(full, ...c, ...u, ...w, sun, limb - 3 * sun)).toBe(1);
        expect(moonShapeSunCover(full, ...c, ...u, ...w, sun, limb + 3 * sun)).toBe(0);
      }
    }
  });

  it('crossing a Sun larger than itself, takes the share of its own outline\'s area', () => {
    // Phobos end-on, as from Mars: far off, its outline is the ellipse of its
    // two short axes, whose area the area radius already gives.
    const smooth = shapeOf('Phobos', 'smooth');
    const distance = 600;
    const { c, u, w } = view([1, 0, 0], distance, 37);
    const areaRadius = moonShapeAreaRadius(smooth, 1, 0, 0) / distance;
    const sun = 1.7 * areaRadius;
    const share = (areaRadius / sun) ** 2;
    for (const separation of [0, 0.15 * sun, 0.3 * sun]) {
      expect(moonShapeSunCover(smooth, ...c, ...u, ...w, sun, separation)).toBeCloseTo(share, 3);
    }
  });

  it('is continuous as the Sun\'s centre passes onto the moon\'s', () => {
    const full = shapeOf('Prometheus', 'full');
    const { c, u, w } = view([1, 0.1, 0.2], 400, 10);
    const sun = 1.2 * moonShapeLimbAngle(full, ...c, ...u);
    const below = moonShapeSunCover(full, ...c, ...u, ...w, sun, sun * (1 - 1e-6));
    const above = moonShapeSunCover(full, ...c, ...u, ...w, sun, sun * (1 + 1e-6));
    expect(Math.abs(below - above)).toBeLessThan(2e-3);
  });
});

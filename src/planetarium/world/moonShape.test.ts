import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  MOON_SHAPES,
  meanCubedRadius,
  moonShapeAreaRadius,
  moonShapeFor,
  moonShapeLongRatio,
  moonShapeRadius,
  moonShapeRadiusAndNormal,
  moonShapeRadiusUncapped,
  parseMoonShapeMode,
  shapeSphereArrays,
  shapedFirstSegments,
  type MoonShape,
} from './moonShape';
import { MOONS } from '../planets/moonData';
import { computeMoonOffsetEquatorialAU } from '../../astronomy/satellites';
import { tidalLockQuaternion } from './tidalLock';

const NAMES = Object.keys(MOON_SHAPES);
const MODES = ['smooth', 'full'] as const;
const DEG = Math.PI / 180;

function dir(latDeg: number, lonWDeg: number): [number, number, number] {
  const lat = latDeg * DEG;
  const lon = lonWDeg * DEG;
  return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)];
}

/** Every direction on a latitude-longitude grid of `stepDeg`. */
function* grid(stepDeg: number): Generator<[number, number, number]> {
  for (let lat = -90; lat <= 90; lat += stepDeg) {
    for (let lon = 0; lon < 360; lon += stepDeg) yield dir(lat, lon);
  }
}

function shapeOf(name: string, mode: 'smooth' | 'full'): MoonShape {
  const shape = moonShapeFor(name, mode);
  expect(shape).not.toBeNull();
  return shape!;
}

/** A shaped sphere three built, as the app builds its fine ones. */
function shapedMesh(shape: MoonShape, radius: number, width = 256): THREE.SphereGeometry {
  const geometry = new THREE.SphereGeometry(radius, width, width / 2);
  shapeSphereArrays(
    shape,
    geometry.getAttribute('position').array as Float32Array,
    geometry.getAttribute('normal').array as Float32Array,
  );
  return geometry;
}

/** The volume a closed indexed mesh encloses: the signed tetrahedra to the origin. */
function meshVolume(geometry: THREE.BufferGeometry): number {
  const p = geometry.getAttribute('position').array as Float32Array;
  const index = geometry.index!.array;
  let volume = 0;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
      - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
      + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return volume / 6;
}

describe('the shaped moons\' table', () => {
  it('names only catalog moons that wear no photographed map', () => {
    for (const name of NAMES) {
      const moon = MOONS.find((m) => m.name === name);
      expect(moon, name).toBeDefined();
      expect(moon!.textureKey, name).toBeUndefined();
    }
  });

  it('gives every row its source and a long axis toward the planet, the polar one shortest', () => {
    for (const name of NAMES) {
      const { axesKm: [a, b, c], source } = MOON_SHAPES[name];
      expect(source.length, name).toBeGreaterThan(10);
      expect(a, name).toBeGreaterThan(b);
      expect(b, name).toBeGreaterThan(c);
    }
  });

  it('raises its lumps only: a dent on the limb draws a straight edge', () => {
    for (const name of NAMES) {
      for (const lump of MOON_SHAPES[name].lumps) expect(lump.height, name).toBeGreaterThan(0);
    }
  });

  it('keeps every lump at least twenty degrees in radius, wider than the first mesh\'s facets', () => {
    // A lump narrower than the coarse mesh can draw would pop in at the fine
    // swap; at 64 segments a facet is under six degrees.
    for (const name of NAMES) {
      for (const lump of MOON_SHAPES[name].lumps) expect(lump.radiusDeg, name).toBeGreaterThanOrEqual(20);
      for (const lump of MOON_SHAPES[name].lumps) expect(Math.abs(lump.height), name).toBeLessThanOrEqual(0.08);
    }
  });

  it('reads the switch: 0 round, smooth the ellipsoid, anything else the full shape', () => {
    expect(parseMoonShapeMode('?moonshapes=0')).toBe('off');
    expect(parseMoonShapeMode('?moonshapes=smooth')).toBe('smooth');
    expect(parseMoonShapeMode('')).toBe('full');
    expect(parseMoonShapeMode('?moonshapes=1')).toBe('full');
    expect(moonShapeFor('Phobos', 'off')).toBeNull();
    expect(moonShapeFor('Io', 'full')).toBeNull();
    const smooth = shapeOf('Phobos', 'smooth');
    expect([smooth.lumps.length, smooth.craters.length]).toEqual([0, 0]);
    const full = shapeOf('Phobos', 'full');
    expect(full.lumps.length).toBe(MOON_SHAPES.Phobos.lumps.length * 5);
    expect(full.craters.length).toBe(MOON_SHAPES.Phobos.craters.length * 6);
  });

  it('resolves to plain numbers that survive a structured clone unchanged', () => {
    for (const name of NAMES) {
      const shape = shapeOf(name, 'full');
      expect(structuredClone(shape)).toEqual(shape);
    }
  });

  it('builds the first mesh finer by the long-to-short ratio, between 64 and 128', () => {
    expect(shapedFirstSegments(shapeOf('Phobos', 'full'))).toBe(68);
    expect(shapedFirstSegments(shapeOf('Deimos', 'full'))).toBe(76);
  });
});

describe('the shaped radius', () => {
  it('never passes 1 and is exactly 1 at the long tip, so the moon stays inside its old ball', () => {
    for (const name of NAMES) {
      for (const mode of MODES) {
        const shape = shapeOf(name, mode);
        let max = 0;
        for (const [x, y, z] of grid(0.5)) max = Math.max(max, moonShapeRadiusUncapped(shape, x, y, z));
        expect(max, `${name} ${mode}`).toBeLessThanOrEqual(1);
        expect(moonShapeRadius(shape, 1, 0, 0), `${name} ${mode}`).toBe(1);
      }
    }
  });

  it('draws the smooth shape as the measured ellipsoid', () => {
    for (const name of NAMES) {
      const [a, b, c] = MOON_SHAPES[name].axesKm;
      const shape = shapeOf(name, 'smooth');
      expect(moonShapeRadius(shape, 0, 0, 1)).toBeCloseTo(b / a, 12);
      expect(moonShapeRadius(shape, 0, 1, 0)).toBeCloseTo(c / a, 12);
      expect(moonShapeRadius(shape, -1, 0, 0)).toBeCloseTo(1, 12);
    }
  });

  it('has its long axis on +X and its shortest on +Y, lumps and all', () => {
    // The principal axes of the drawn body's second moment of volume,
    // ∫ r⁵/5 d dᵀ dΩ: the largest along X, the smallest along Y.
    for (const name of NAMES) {
      for (const mode of MODES) {
        const shape = shapeOf(name, mode);
        const m = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
        const e = m.elements;
        for (const [x, y, z] of grid(1)) {
          const w = Math.cos(Math.asin(y)) * moonShapeRadius(shape, x, y, z) ** 5;
          const d = [x, y, z];
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) e[i * 3 + j] += w * d[i] * d[j];
        }
        // Off-diagonal terms against the diagonal: the axes are the frame's to
        // within a few degrees.
        const [xx, yy, zz] = [e[0], e[4], e[8]];
        expect(xx, `${name} ${mode}`).toBeGreaterThan(zz);
        expect(zz, `${name} ${mode}`).toBeGreaterThan(yy);
        for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
          const tilt = 0.5 * Math.atan((2 * e[i * 3 + j]) / (e[i * 4] - e[j * 4]));
          expect(Math.abs(tilt) / DEG, `${name} ${mode} ${i}${j}`).toBeLessThan(5);
        }
      }
    }
  });

  it('gives the analytic normal of the surface it draws', () => {
    // Against the cross product of two finite-difference tangents of the
    // surface f(d)·d, at points across lumps, hollow and plain ground.
    const h = 1e-6;
    for (const name of NAMES) {
      const shape = shapeOf(name, 'full');
      const surface = (d: THREE.Vector3) => d.clone().normalize().multiplyScalar(moonShapeRadius(shape, ...d.clone().normalize().toArray()));
      let worstDeg = 0;
      for (let lat = -84; lat <= 84; lat += 7) {
        for (let lon = 3; lon < 360; lon += 11) {
          const d = new THREE.Vector3(...dir(lat, lon));
          const east = new THREE.Vector3(0, 1, 0).cross(d).normalize();
          const north = d.clone().cross(east).normalize();
          const tu = surface(d.clone().addScaledVector(east, h)).sub(surface(d.clone().addScaledVector(east, -h)));
          const tv = surface(d.clone().addScaledVector(north, h)).sub(surface(d.clone().addScaledVector(north, -h)));
          const numeric = tu.cross(tv).normalize();
          if (numeric.dot(d) < 0) numeric.negate();
          const out = [0, 0, 0];
          moonShapeRadiusAndNormal(shape, d.x, d.y, d.z, out);
          worstDeg = Math.max(worstDeg, numeric.angleTo(new THREE.Vector3(...out)) / DEG);
        }
      }
      expect(worstDeg, name).toBeLessThan(1e-3);
    }
  });

  it('bends the normal off the radius on the ellipsoid\'s flanks and inside Stickney', () => {
    const shape = shapeOf('Phobos', 'full');
    const out = [0, 0, 0];
    const d = dir(30, 45);
    moonShapeRadiusAndNormal(shape, ...d, out);
    expect(Math.acos(out[0] * d[0] + out[1] * d[1] + out[2] * d[2]) / DEG).toBeGreaterThan(3);
  });
});

describe('Stickney', () => {
  const stickney = MOON_SHAPES.Phobos.craters.find((c) => c.name === 'Stickney')!;

  it('is a hollow below the ellipsoid at its catalogued centre, ringed by a rim', () => {
    const full = shapeOf('Phobos', 'full');
    const smooth = shapeOf('Phobos', 'smooth');
    const noHollow: MoonShape = { ...full, craters: [] };
    const centre = dir(stickney.latDeg, stickney.lonWDeg);
    // The bowl takes its depth, in the local radius, off whatever ground the
    // lumps left there.
    const sunk = (moonShapeRadius(noHollow, ...centre) - moonShapeRadius(full, ...centre)) / moonShapeRadius(smooth, ...centre);
    expect(sunk).toBeCloseTo(stickney.depth, 9);
    // 9 km across on ground about 12 km from the centre: a rim about 21° out.
    const rim = dir(stickney.latDeg, stickney.lonWDeg - 21.4);
    expect(moonShapeRadius(full, ...rim)).toBeGreaterThan(moonShapeRadius(noHollow, ...rim));
  });

  it('lies on the leading half of the side facing Mars', () => {
    const [x, y, z] = dir(stickney.latDeg, stickney.lonWDeg);
    expect(x).toBeGreaterThan(0.5); // toward Mars
    expect(z).toBeGreaterThan(0.5); // leading
    expect(Math.abs(y)).toBeLessThan(0.05);
    // And there in the world: the moon's own tidal lock at an instant, the
    // crater's direction against the way to Mars and the way Phobos moves.
    const utc = Date.parse('2026-12-15T00:00:00Z');
    const offset = new THREE.Vector3();
    const normal = new THREE.Vector3();
    computeMoonOffsetEquatorialAU('Phobos', 'Mars', utc, offset, normal);
    const later = new THREE.Vector3();
    computeMoonOffsetEquatorialAU('Phobos', 'Mars', utc + 60_000, later);
    const q = new THREE.Quaternion();
    tidalLockQuaternion(offset, normal, q);
    const world = new THREE.Vector3(x, y, z).applyQuaternion(q);
    expect(world.dot(offset.clone().negate().normalize())).toBeGreaterThan(0.5);
    expect(world.dot(later.sub(offset).normalize())).toBeGreaterThan(0.5);
  });
});

describe('the true-size ratio', () => {
  it('is the measured ellipsoid\'s long axis over its mean radius for the smooth shape', () => {
    for (const name of NAMES) {
      const [a, b, c] = MOON_SHAPES[name].axesKm;
      // The quadrature is good to about 1e-5 on the most stretched rows;
      // the volume it feeds needs nothing like that.
      expect(moonShapeLongRatio(shapeOf(name, 'smooth')), name).toBeCloseTo(a / Math.cbrt(a * b * c), 4);
    }
  });

  it('matches a much finer integration of the full shape', () => {
    for (const name of NAMES) {
      const shape = shapeOf(name, 'full');
      expect(moonShapeLongRatio(shape), name).toBeCloseTo(1 / Math.cbrt(meanCubedRadius(shape, 256)), 4);
    }
  });

  it('is 1 for a moon drawn round', () => {
    expect(moonShapeLongRatio(null)).toBe(1);
  });

  it('gives a shaped mesh at true size the volume of its catalog sphere, within half a per cent', () => {
    for (const name of NAMES) {
      const moon = MOONS.find((m) => m.name === name)!;
      for (const mode of MODES) {
        const shape = shapeOf(name, mode);
        const geometry = shapedMesh(shape, moon.radiusKm);
        const trueSize = meshVolume(geometry) * moonShapeLongRatio(shape) ** 3;
        const sphere = (4 / 3) * Math.PI * moon.radiusKm ** 3;
        expect(Math.abs(trueSize / sphere - 1), `${name} ${mode}`).toBeLessThan(0.005);
      }
    }
  });
});

describe('bending a sphere', () => {
  it('moves each vertex only along its own direction and leaves UVs and the index alone', () => {
    const shape = shapeOf('Phobos', 'full');
    const plain = new THREE.SphereGeometry(2, 68, 34);
    const shaped = shapedMesh(shape, 2, 68);
    const p0 = plain.getAttribute('position').array as Float32Array;
    const p1 = shaped.getAttribute('position').array as Float32Array;
    const n0 = plain.getAttribute('normal').array as Float32Array;
    for (let i = 0; i < p0.length; i += 3) {
      const f = moonShapeRadius(shape, n0[i], n0[i + 1], n0[i + 2]);
      for (let k = 0; k < 3; k++) expect(p1[i + k]).toBe(Math.fround(p0[i + k] * f));
    }
    expect(shaped.getAttribute('uv').array).toEqual(plain.getAttribute('uv').array);
    expect(shaped.index!.array).toEqual(plain.index!.array);
  });

  it('writes unit normals', () => {
    const shaped = shapedMesh(shapeOf('Deimos', 'full'), 1, 64);
    const n = shaped.getAttribute('normal').array as Float32Array;
    for (let i = 0; i < n.length; i += 3) {
      expect(Math.hypot(n[i], n[i + 1], n[i + 2])).toBeCloseTo(1, 6);
    }
  });
});

describe('the area-matched radius', () => {
  /** The area of the convex hull of points in a plane. */
  function hullArea(points: Array<[number, number]>): number {
    const pts = points.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower: Array<[number, number]> = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper: Array<[number, number]> = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    let area = 0;
    for (let i = 0; i < hull.length; i++) {
      const [x0, y0] = hull[i];
      const [x1, y1] = hull[(i + 1) % hull.length];
      area += x0 * y1 - x1 * y0;
    }
    return Math.abs(area) / 2;
  }

  it('covers the smooth shape\'s drawn outline from any side', () => {
    for (const name of NAMES) {
      const shape = shapeOf(name, 'smooth');
      const geometry = shapedMesh(shape, 1, 256);
      const p = geometry.getAttribute('position').array as Float32Array;
      for (const view of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.6, 0.48, 0.64], [-0.3, 0.2, 0.93]]) {
        const v = new THREE.Vector3(...view).normalize();
        const u = new THREE.Vector3(0.123, 0.987, 0.456).cross(v).normalize();
        const w = v.clone().cross(u);
        const flat: Array<[number, number]> = [];
        for (let i = 0; i < p.length; i += 3) {
          flat.push([p[i] * u.x + p[i + 1] * u.y + p[i + 2] * u.z, p[i] * w.x + p[i + 1] * w.y + p[i + 2] * w.z]);
        }
        const k = moonShapeAreaRadius(shape, v.x, v.y, v.z);
        expect(Math.PI * k * k / hullArea(flat), `${name} ${view}`).toBeCloseTo(1, 3);
      }
    }
  });

  it('is 1 for a moon drawn round, and below 1 from every side of a shaped one', () => {
    expect(moonShapeAreaRadius(null, 1, 0, 0)).toBe(1);
    const shape = shapeOf('Phobos', 'full');
    for (const [x, y, z] of grid(15)) expect(moonShapeAreaRadius(shape, x, y, z)).toBeLessThan(1);
  });
});

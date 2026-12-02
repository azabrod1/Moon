/**
 * The sub-unity giant's cap mesh (CompareScene.loomCapGeometry), checked against
 * every camera the compare controls allow while a sub-unity pose is framed:
 * distance 1.7 (VC_FRAMING.minDistance) to SUB_UNITY_MAX_DISTANCE from the
 * frameSubUnity target, any direction, looking at the target through the 40°
 * camera (near 0.5, far 300).
 *
 * Two promises:
 *  - No hole. Seen from any such camera outside the giant, every visible point
 *    of the giant lies on the cap. Visibility is the tangent-plane test (a point
 *    shows only from above its tangent plane), worked out here per camera, not
 *    taken from the helper's own formula.
 *  - A smooth limb. For cameras that keep at least the framing's 0.4 clearance
 *    from the giant (frameSubUnity's rf + 0.4; closer than that the limb sweeps
 *    past the lens and no tessellation holds), the farthest a facet sags inside
 *    the sphere, seen at the limb's own depth, stays under half a device pixel
 *    on a 390×844 phone at 3× and a 1440×900 desktop at 2×.
 *
 * Poses are a fixed grid plus, along each grid direction, the exact distances
 * where the clearance is 0.4 (where the limb is nearest and the error largest),
 * so nothing here is random.
 */
import { describe, it, expect } from 'vitest';
import {
  loomCapAngle,
  loomCapGeometry,
  subUnityCenterY,
  SUB_UNITY_LOOM_RF,
  SUB_UNITY_MAX_DISTANCE,
  VC_FRAMING,
} from './CompareScene';

const NEAR = 0.5;
const FAR = 300;
const P11 = 1 / Math.tan((20 * Math.PI) / 180);
const VIEWS = [
  { name: 'phone', aspect: 390 / 844, bufferH: 844 * 3 },
  { name: 'desktop', aspect: 1440 / 900, bufferH: 900 * 2 },
];
const CLEARANCE = 0.4;
const MAX_PX = 0.5;
// Ratios across the picker's range: a hair over 1, the fit-both limit, Earth
// with Jupiters (~11) and the last full sphere (16), the Moon with Jupiters
// (~40), Earth with Suns (~109), the Moon with Suns (~400), 1000 (where
// showSubUnity's n floor of 1e-9 holds the drawn radius today) and Styx with
// Suns at its true ratio (~1.4e5).
const RFS = [1.05, 2.5, 11, 16, 40, 109, 400, 1000, 1.4e5];

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.sqrt(dot(a, a));
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3) => scale(a, 1 / len(a));

/** frameSubUnity's orbit target for a filler of studio radius rf (vessel R = 1). */
function targetFor(rf: number): V3 {
  const cy = subUnityCenterY(rf);
  return rf <= SUB_UNITY_LOOM_RF ? [0, (cy + rf - 1) / 2, 0] : [0, 0.35, 0];
}

/** Every camera position the grid visits for this rf. */
function poses(rf: number): V3[] {
  const target = targetFor(rf);
  const centre: V3 = [0, subUnityCenterY(rf), 0];
  const out: V3[] = [];
  const distances = [1.7, 2, 2.5, 3, 4, 5, 6.5, 8, 10, 13, 16, 19.3, 23, 26.5, SUB_UNITY_MAX_DISTANCE];
  for (let el = -90; el <= 90; el += 10) {
    for (let az = 0; az < 360; az += 45) {
      const e = (el * Math.PI) / 180;
      const a = (az * Math.PI) / 180;
      const dir: V3 = [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
      const at = (d: number): V3 => [target[0] + dir[0] * d, target[1] + dir[1] * d, target[2] + dir[2] * d];
      for (const d of distances) out.push(at(d));
      // Where this ray's clearance from the giant is exactly CLEARANCE.
      const tc = sub(target, centre);
      const b = dot(dir, tc);
      const c = dot(tc, tc) - (rf + CLEARANCE) ** 2;
      const disc = b * b - c;
      if (disc >= 0) {
        for (const d of [-b - Math.sqrt(disc), -b + Math.sqrt(disc)]) {
          if (d >= VC_FRAMING.minDistance && d <= SUB_UNITY_MAX_DISTANCE) out.push(at(d));
        }
      }
    }
  }
  return out;
}

/** The farthest polar angle (from the bottom pole) the camera at p can see on
 *  the giant, or null when p is inside it. Tangent-plane visibility: the seen
 *  region is the cap of half-angle acos(rf/s) round the direction to p. */
function farthestSeen(rf: number, p: V3): number | null {
  const v = sub(p, [0, subUnityCenterY(rf), 0]);
  const s = len(v);
  if (s <= rf) return null;
  const fromPole = Math.acos(Math.max(-1, Math.min(1, -v[1] / s)));
  return Math.min(Math.PI, fromPole + Math.acos(rf / s));
}

/** The worst limb error, in device pixels, for a cap of `thetaLength` with
 *  `rings` × `segments` facets, over every pose keeping CLEARANCE. */
function worstLimbPx(rf: number, thetaLength: number, rings: number, segments: number): number {
  const centre: V3 = [0, subUnityCenterY(rf), 0];
  const target = targetFor(rf);
  const dTheta = thetaLength / rings;
  const dPhi = (2 * Math.PI) / segments;
  let worst = 0;
  for (const p of poses(rf)) {
    const v = sub(p, centre);
    const s = len(v);
    if (s < rf + CLEARANCE - 1e-9) continue;
    const forward = unit(sub(target, p));
    const side = cross(forward, [0, 1, 0]);
    const right = len(side) < 1e-9 ? ([1, 0, 0] as V3) : unit(side); // straight up or down: any roll
    const up = cross(right, forward);
    // The limb: the circle of tangency round the direction n at half-angle a.
    const n = unit(v);
    const a = Math.acos(rf / s);
    const t1 = unit(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const t2 = cross(n, t1);
    for (let k = 0; k < 360; k++) {
      const b = (k / 360) * 2 * Math.PI;
      const dir: V3 = [0, 1, 2].map((j) => n[j] * Math.cos(a) + Math.sin(a) * (t1[j] * Math.cos(b) + t2[j] * Math.sin(b))) as V3;
      const x: V3 = [centre[0] + dir[0] * rf, centre[1] + dir[1] * rf, centre[2] + dir[2] * rf];
      const r = sub(x, p);
      const z = dot(r, forward);
      if (z < NEAR || z > FAR) continue;
      const sx = dot(r, right) / z;
      const sy = dot(r, up) / z;
      const polar = Math.acos(Math.max(-1, Math.min(1, -dir[1])));
      // A facet's corners sit on the sphere; its middle sags rf·(1 − cos ρ)
      // inside it, ρ half the facet's diagonal. At the limb that sag is
      // square to the line of sight, so it shows whole.
      const rho = 0.5 * Math.hypot(dTheta, Math.sin(polar) * dPhi);
      const sag = rf * (1 - Math.cos(rho));
      for (const view of VIEWS) {
        if (Math.abs(sy) * P11 > 1 || (Math.abs(sx) * P11) / view.aspect > 1) continue; // off screen
        worst = Math.max(worst, (sag * (view.bufferH / 2) * P11) / z);
      }
    }
  }
  return worst;
}

/** Whether any pose sees past a cap of this polar angle. */
function anyHole(rf: number, thetaLength: number): boolean {
  if (thetaLength >= Math.PI - 1e-12) return false;
  return poses(rf).some((p) => {
    const seen = farthestSeen(rf, p);
    return seen !== null && seen > thetaLength + 1e-9;
  });
}

describe('loomCapGeometry', () => {
  for (const rf of RFS) {
    describe(`rf ${rf}`, () => {
      const geo = loomCapGeometry(rf);
      const { thetaStart, thetaLength, heightSegments, widthSegments } = geo.parameters;

      it('ends at the bottom pole and covers all any camera sees', () => {
        expect(thetaStart + thetaLength).toBeCloseTo(Math.PI, 12);
        expect(thetaLength).toBeCloseTo(loomCapAngle(rf), 12);
        expect(anyHole(rf, thetaLength)).toBe(false);
      });

      it('keeps the limb within half a device pixel of the true circle', () => {
        const px = worstLimbPx(rf, thetaLength, heightSegments, widthSegments);
        expect(px).toBeLessThan(MAX_PX);
      });

      it('lays its uv on the whole sphere', () => {
        const pos = geo.getAttribute('position');
        const uv = geo.getAttribute('uv');
        for (let i = 0; i < pos.count; i += 97) {
          const y = Math.max(-1, Math.min(1, pos.getY(i)));
          // three's sphere puts polar angle θ (from +Y) at y = cos θ, and v = 1 − θ/π.
          expect(uv.getY(i)).toBeCloseTo(1 - Math.acos(y) / Math.PI, 3);
        }
        // The pole row reads v = 0, as on a whole sphere.
        expect(uv.getY(pos.count - 1)).toBeCloseTo(0, 6);
      });
      geo.dispose();
    });
  }

  it('a full sphere where the camera can go over the top', () => {
    // Earth with Jupiters: SUB_UNITY_MAX_DISTANCE + 2 ≥ 2·rf.
    expect(loomCapAngle(11)).toBe(Math.PI);
    expect(loomCapAngle(16)).toBe(Math.PI);
  });

  it('the checks above can fail', () => {
    // The cap is no wider than it needs: one a tenth narrower leaves a hole
    // some camera sees (the reach's 2-unit margin is about 3 % of the angle).
    for (const rf of [40, 109, 400, 1.4e5]) expect(anyHole(rf, 0.9 * loomCapAngle(rf))).toBe(true);
    // The shared 48 × 32 boulder sphere faceted the limb by many pixels.
    expect(worstLimbPx(109, Math.PI, 32, 48)).toBeGreaterThan(10 * MAX_PX);
  });

  it('sizes each cap only as finely as it needs', () => {
    const verts = (rf: number) => {
      const g = loomCapGeometry(rf);
      const n = g.getAttribute('position').count;
      g.dispose();
      return n;
    };
    // The finest (the full sphere just before it becomes a cap) stays bounded.
    expect(verts(16)).toBeLessThanOrEqual(289 * 513);
    expect(verts(1.4e5)).toBeLessThan(verts(400));
    expect(verts(400)).toBeLessThan(verts(40));
  });
});

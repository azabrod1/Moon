/**
 * How much of the Sun a moon that is not round (world/moonShape) covers, seen
 * from a point: the Sun's disc against the moon's drawn outline, not against
 * a disc of the outline's area, which hid the Sun late across a long end and
 * early across the waist.
 *
 * The outline is read in sky angle around the moon's centre. Along the arc of
 * sky from the centre toward any direction u, the camera sees only the points
 * of the moon in the plane through itself, the centre and u, so the limb
 * there is the farthest of those as the camera sees them: the moon's slice in
 * that plane, lumps and hollows included. The slice is searched around the
 * point where a line from the camera touches the plain measured ellipsoid,
 * which is solved exactly, at any range (from a few radii the far-field
 * ellipse would put a long tip a fifth of a degree out, and more nearer in).
 *
 * The cover is the area the Sun's disc shares with that outline, summed
 * around the moon's centre, over the Sun's area. A Sun far smaller than the
 * moon goes out as its centre crosses the limb; a moon smaller than the Sun,
 * crossing it, takes the share of its own outline's area. The angles are
 * treated as flat around the moon's centre, which moves the answer by the
 * square of the angles involved, well under a hundredth of the Sun's own
 * width wherever the Sun is near the limb.
 *
 * All directions and positions are in the moon's mesh frame, in units of its
 * long tip (the radius of the ball it is drawn inside). A camera inside the
 * ellipsoid sees it cover everything.
 */

import { moonShapeRadius, type MoonShape } from './moonShape';

/**
 * tan of the angle from the line to the centre to the line touching the
 * ellipsoid, toward u, for a camera at distance `d` (tip units), from the
 * ellipsoid's quadratic form read along the line to the centre (vv), along u
 * (uu) and across (uv). Negative when the camera is inside; Infinity when the
 * touching line is behind the camera's side plane.
 */
function tangentTan(d: number, vv: number, uu: number, uv: number, det: number): number {
  const outside = d * d * vv - 1;
  if (!(outside > 0)) return -1;
  const denominator = d * d * det - uu;
  if (!(denominator > 0)) return Infinity;
  return (uv + Math.sqrt(det * outside)) / denominator;
}

/** Half the span of the slice searched for the limb, either side of where
 *  the plain ellipsoid is touched, and the steps across it: wide enough for
 *  a lump's flank or a hollow's rim to make the limb (every lump is at least
 *  twenty degrees across, Stickney's rim about twenty-two from its centre),
 *  fine enough that the parabola through the best three finds the top. */
const LIMB_SEARCH_HALF_SPAN = 0.56;
const LIMB_SEARCH_STEPS = 7;

/**
 * The sky angle from the moon's centre to its drawn limb toward unit
 * direction (ux, uy, uz), square to the line of sight, for a camera at
 * (cx, cy, cz): radians. π/2 where that limb is not in front of the camera,
 * π for a camera inside.
 *
 * Only the points of the moon in the plane through the camera, its centre
 * and u are seen along that arc of sky, so the limb is the farthest of them
 * as the camera sees it: the moon's slice in that plane, searched around the
 * point where the plain ellipsoid is touched (solved exactly), with the top
 * refined through the best three samples.
 */
export function moonShapeLimbAngle(
  shape: MoonShape,
  cx: number, cy: number, cz: number,
  ux: number, uy: number, uz: number,
): number {
  const d = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (!(d > 0)) return Math.PI;
  // a: from the centre toward the camera.
  const ax = cx / d, ay = cy / d, az = cz / d;
  const y2 = shape.y2, z2 = shape.z2;
  const vv = ax * ax + y2 * ay * ay + z2 * az * az;
  const uu = ux * ux + y2 * uy * uy + z2 * uz * uz;
  const uv = -(ux * ax + y2 * uy * ay + z2 * uz * az);
  const det = uu * vv - uv * uv;
  const tan = tangentTan(d, vv, uu, uv, det);
  if (tan < 0) return Math.PI;
  if (tan === Infinity) return Math.PI / 2;
  // Where the line touches the ellipsoid: the nearest approach of
  // camera + t(−a + tan·u) in the ellipsoid's own measure. Its bearing in the
  // slice, from a toward u, is where the search starts.
  const t = (d * (vv + tan * uv)) / (vv + 2 * tan * uv + tan * tan * uu);
  const alongA = d - t;
  const alongU = t * tan;
  const start = Math.atan2(alongU, alongA);
  const step = LIMB_SEARCH_HALF_SPAN / LIMB_SEARCH_STEPS;
  let best = -Infinity;
  let bestK = 0;
  let before = -Infinity;
  let after = -Infinity;
  let previous = -Infinity;
  for (let k = -LIMB_SEARCH_STEPS; k <= LIMB_SEARCH_STEPS; k++) {
    const sight = sliceSight(shape, ax, ay, az, ux, uy, uz, d, start + k * step);
    if (sight > best) {
      best = sight;
      bestK = k;
      before = previous;
      after = -Infinity;
    } else if (k === bestK + 1) {
      after = sight;
    }
    previous = sight;
  }
  // The top of the parabola through the best sample and its neighbours.
  if (before > -Infinity && after > -Infinity) {
    const curve = before - 2 * best + after;
    if (curve < 0) {
      const offset = (0.5 * (before - after)) / curve;
      if (Math.abs(offset) < 1) {
        best = Math.max(best, sliceSight(shape, ax, ay, az, ux, uy, uz, d, start + (bestK + offset) * step));
      }
    }
  }
  return Math.min(Math.PI / 2, Math.atan(best));
}

/** tan of the sky angle, from the line to the centre toward u, at which the
 *  camera (distance d along a) sees the moon's surface in the direction at
 *  bearing φ from a toward u. */
function sliceSight(
  shape: MoonShape,
  ax: number, ay: number, az: number,
  ux: number, uy: number, uz: number,
  d: number, bearing: number,
): number {
  if (bearing <= 0) return 0;
  const cos = Math.cos(bearing);
  const sin = Math.sin(bearing);
  const r = moonShapeRadius(shape, cos * ax + sin * ux, cos * ay + sin * uy, cos * az + sin * uz);
  const toward = d - r * cos;
  const across = r * sin;
  return toward > 0 ? across / toward : Infinity;
}

/** Points around the moon's centre the cover is summed over. */
const COVER_SAMPLES = 32;
/** Below this half-width of the Sun's span around the moon's centre
 *  (radians), the limb across the span is the parabola through its middle
 *  and both ends: the limb turns by a hair over so small an arc, and three
 *  searches cost what thirty-two would not. */
const COVER_NARROW_SPAN = 0.05;

/**
 * The fraction of the Sun's disc the moon's drawn outline covers: 0 to 1. The
 * Sun has angular radius `sunRadius` and its centre lies `separation` from the
 * moon's centre (radians), toward unit direction u across the line of sight;
 * w is the unit direction across both. Camera at (cx, cy, cz).
 */
export function moonShapeSunCover(
  shape: MoonShape,
  cx: number, cy: number, cz: number,
  ux: number, uy: number, uz: number,
  wx: number, wy: number, wz: number,
  sunRadius: number,
  separation: number,
): number {
  if (!(sunRadius > 0)) return 0;
  const s = sunRadius;
  const delta = Math.max(0, separation);
  let area = 0;
  let whole = true;
  if (delta > s) {
    // The moon's centre is off the Sun's disc: only directions within
    // asin(s/δ) of the Sun's cross it. Each such direction meets the disc
    // from ρ− to ρ+; the moon's outline holds what lies inside its limb.
    // Stepped evenly in ψ, where sin θ = (s/δ) sin ψ, so the steps bunch
    // where the disc's edge turns and both ends of the sum are smooth.
    const span = Math.asin(Math.min(1, s / delta));
    let middle = 0, low = 0, high = 0;
    const narrow = span < COVER_NARROW_SPAN;
    if (narrow) {
      middle = moonShapeLimbAngle(shape, cx, cy, cz, ux, uy, uz);
      low = limbAcross(shape, cx, cy, cz, ux, uy, uz, wx, wy, wz, -Math.sin(span), Math.cos(span));
      high = limbAcross(shape, cx, cy, cz, ux, uy, uz, wx, wy, wz, Math.sin(span), Math.cos(span));
    }
    const step = Math.PI / COVER_SAMPLES;
    for (let k = 0; k < COVER_SAMPLES; k++) {
      const psi = -Math.PI / 2 + (k + 0.5) * step;
      const sinTheta = (s / delta) * Math.sin(psi);
      const cosTheta = Math.sqrt(Math.max(0, 1 - sinTheta * sinTheta));
      const cosPsi = Math.cos(psi);
      const inner = delta * cosTheta - s * cosPsi;
      const outer = delta * cosTheta + s * cosPsi;
      let limb: number;
      if (narrow) {
        const x = Math.asin(sinTheta) / span;
        limb = middle + 0.5 * x * (high - low) + 0.5 * x * x * (high + low - 2 * middle);
      } else {
        limb = limbAcross(shape, cx, cy, cz, ux, uy, uz, wx, wy, wz, sinTheta, cosTheta);
      }
      if (limb < outer) whole = false;
      if (!(limb > inner)) continue;
      const reach = Math.min(outer, limb);
      area += 0.5 * (reach * reach - inner * inner) * ((s / delta) * cosPsi / cosTheta) * step;
    }
  } else {
    // The moon's centre is on the Sun's disc: every direction crosses it,
    // from the centre out to ρ+.
    const samples = 2 * COVER_SAMPLES;
    const step = (2 * Math.PI) / samples;
    for (let k = 0; k < samples; k++) {
      const theta = -Math.PI + (k + 0.5) * step;
      const cosTheta = Math.cos(theta);
      const sinTheta = Math.sin(theta);
      const outer = delta * cosTheta + Math.sqrt(Math.max(0, s * s - delta * delta * sinTheta * sinTheta));
      const limb = limbAcross(shape, cx, cy, cz, ux, uy, uz, wx, wy, wz, sinTheta, cosTheta);
      if (limb < outer) whole = false;
      const reach = Math.min(outer, limb);
      area += 0.5 * reach * reach * step;
    }
  }
  if (whole) return 1;
  return Math.min(1, Math.max(0, area / (Math.PI * s * s)));
}

/** The limb toward the direction turned from u toward w by the angle whose
 *  sine and cosine are given. */
function limbAcross(
  shape: MoonShape,
  cx: number, cy: number, cz: number,
  ux: number, uy: number, uz: number,
  wx: number, wy: number, wz: number,
  sin: number, cos: number,
): number {
  return moonShapeLimbAngle(shape, cx, cy, cz, cos * ux + sin * wx, cos * uy + sin * wy, cos * uz + sin * wz);
}

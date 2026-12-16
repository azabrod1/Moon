/**
 * The shapes of the small moons that are not round, and the arithmetic that
 * bends a moon's sphere into one.
 *
 * A row gives a moon's three measured semi-axes, from a published fit: a
 * toward its planet, b along its orbit, c polar. Every row is a synchronous
 * moon, so its mesh already wears that frame (world/tidalLock): +X toward the
 * planet, +Y the orbit normal, +Z the way it is going. The long axis goes on
 * +X, the polar one on +Y. The row keeps proportions only; the catalog radius
 * (planets/moonData) stays the moon's size.
 *
 * The drawn surface is a radius for every direction from the centre:
 * `f(d)` times the sphere's own radius, where d is a unit direction in the
 * mesh frame. f is the ellipsoid of the measured axes, scaled so its long tip
 * is 1, times a relief term. The relief is invented: a few broad lumps, each
 * at least twenty degrees across, and, where a row names one, a broad hollow
 * for a real crater at its catalogued place and size with an invented depth.
 * It is there so the moon reads as a lump of rock and not as a glass egg; it
 * is not anybody's survey. What a row cannot show: the real outline, small
 * craters on the limb, overhangs.
 *
 * Two rules every row has to keep, pinned by the tests:
 * - f is at most 1 everywhere and exactly 1 at the long tip. The drawn moon
 *   therefore sits inside the ball the app drew for it before it had a shape,
 *   which everything that keeps clear of a moon (collisions, the speed
 *   governor, arrivals, labels, camera limits) still reads. The lumps fade
 *   toward the long tips by (1 − x²), x the direction's share of the long
 *   axis, so the tips are the measured ellipsoid's own; with that fade the
 *   bound holds wherever the lumps there sum to less than a/b − 1 of the
 *   radius (0.15 for Phobos, 0.37 for Deimos). A hollow only lowers the
 *   ground; its rim is checked by the same sweep.
 * - f is smooth: every lump and hollow meets the ground around it with no
 *   crease (quintic and cubic edges), so the analytic normal has no kink for
 *   the lighting to draw as a line.
 *
 * The geometry step (`shapeSphereArrays`) runs on a sphere three has already
 * built: each vertex moves along its own direction, so its UVs, the index and
 * the texture registration stay as they were, and its normal is replaced by
 * the surface's analytic one. It uses only + − × ÷ and square roots on the
 * numbers it is handed, so a fine sphere built in the worker
 * (world/fineSphereWorker) has the same bytes as one built here on any
 * engine. A `MoonShape` is plain numbers resolved on the main thread, the
 * trigonometry already done, so the worker never needs the page's URL or a
 * sine.
 *
 * True size. The app draws small moons larger than life in flight (the
 * moonRenderSize curve); only Look up draws them at their real size. There
 * the shaped moon must hold its catalog radius's volume, so the long tip sits
 * at radius × `moonShapeLongRatio`: the ratio of the long tip to the radius
 * of the sphere holding the shape's own volume, worked out from f itself.
 *
 * `?moonshapes=0` draws every moon round again, `?moonshapes=smooth` draws the
 * measured ellipsoids without the invented relief, for judging the two by eye.
 * Read once, lazily, so the module stays DOM-free at load for the worker.
 */

/** One invented lump, fading to nothing at `radiusDeg` from its centre. Rows
 *  use raised lumps only: a dent on the limb cancels the ellipsoid's own curve
 *  and draws a straight edge, which reads as a cut facet rather than rock. */
export interface MoonShapeLump {
  latDeg: number;
  /** West longitude, from the sub-planet point (0) toward the leading side (90). */
  lonWDeg: number;
  radiusDeg: number;
  /** Fraction of the local radius at the centre, before the fade toward the
   *  long tips. */
  height: number;
}

/** A real crater, at its catalogued centre and width, drawn as a broad bowl
 *  with a low rim. The depth and the rim are chosen by eye, not measured. */
export interface MoonShapeCrater {
  name: string;
  latDeg: number;
  /** West longitude, from the sub-planet point. */
  lonWDeg: number;
  diameterKm: number;
  /** Bowl depth at the centre, as a fraction of the local radius. */
  depth: number;
  /** Rim height, as a fraction of the local radius. */
  rim: number;
}

export interface MoonShapeRow {
  /** Semi-axes in km: [a toward the planet, b along the orbit, c polar]. */
  axesKm: readonly [number, number, number];
  /** Where the axes come from. */
  source: string;
  lumps: readonly MoonShapeLump[];
  craters: readonly MoonShapeCrater[];
}

/**
 * The moons drawn with a shape. A row is added only with its published axes
 * and the moon's catalog entry must carry no photographed map: a map would be
 * stretched over a shape it was not measured on. One source per planet: Mars's
 * moons from Ernst et al. 2023, Jupiter's from Thomas et al. 1998, Saturn's
 * from Thomas et al. 2013.
 *
 * What the rows leave out, on purpose:
 * - Pan and Atlas carry equatorial ridges that make them look like flying
 *   saucers; they are drawn as plain flattened ellipsoids of the published
 *   axes, which include the ridge, so they read as lenses.
 * - Hyperion does not keep one face to Saturn; it tumbles. The app has no
 *   spin for it, so it is drawn locked like the rest, long end toward Saturn.
 * - The catalog keeps one radius per moon, and a shaped moon holds that
 *   radius's volume at true size. Calypso's catalog radius (10.7 km) is from
 *   an older fit than its axes (whose mean is 9.6 km), so at true size it is
 *   drawn about 11% larger than measured; its proportions are the measured ones.
 *
 * Phobos's 0° longitude is its sub-Mars point and longitudes run west, as in
 * the USGS Gazetteer of Planetary Nomenclature, whose centre and width for
 * Stickney are used here. The Gazetteer's latitude and longitude are taken as
 * the direction from the centre; read instead as the normal of the measured
 * ellipsoid, the crater would sit about 8° nearer the sub-Mars point.
 */
export const MOON_SHAPES: Readonly<Record<string, MoonShapeRow>> = {
  Phobos: {
    axesKm: [12.95, 11.3, 9.16],
    source: 'Ernst et al. 2023, Earth, Planets and Space 75:103',
    lumps: [
      { latDeg: 10, lonWDeg: 105, radiusDeg: 80, height: 0.06 },
      { latDeg: -30, lonWDeg: 255, radiusDeg: 75, height: 0.05 },
      { latDeg: 55, lonWDeg: 300, radiusDeg: 55, height: 0.04 },
      { latDeg: -50, lonWDeg: 215, radiusDeg: 40, height: 0.035 },
      { latDeg: 40, lonWDeg: 200, radiusDeg: 40, height: 0.03 },
    ],
    craters: [
      { name: 'Stickney', latDeg: 1, lonWDeg: 49, diameterKm: 9, depth: 0.15, rim: 0.02 },
    ],
  },
  Deimos: {
    axesKm: [8.04, 5.89, 5.11],
    source: 'Ernst et al. 2023, Earth, Planets and Space 75:103',
    lumps: [
      { latDeg: 15, lonWDeg: 100, radiusDeg: 80, height: 0.05 },
      { latDeg: -35, lonWDeg: 240, radiusDeg: 70, height: 0.05 },
      { latDeg: 45, lonWDeg: 250, radiusDeg: 50, height: 0.03 },
      { latDeg: -20, lonWDeg: 60, radiusDeg: 45, height: 0.03 },
    ],
    craters: [],
  },
  Metis: {
    axesKm: [30, 20, 17],
    source: 'Thomas et al. 1998, as tabulated in Burns et al. 2004, Jupiter (Cambridge), ch. 11, Table 2',
    lumps: [
      { latDeg: 15, lonWDeg: 100, radiusDeg: 75, height: 0.06 },
      { latDeg: -30, lonWDeg: 250, radiusDeg: 70, height: 0.05 },
      { latDeg: 50, lonWDeg: 290, radiusDeg: 50, height: 0.04 },
      { latDeg: -50, lonWDeg: 170, radiusDeg: 40, height: 0.035 },
    ],
    craters: [],
  },
  Amalthea: {
    axesKm: [125, 73, 64],
    source: 'Thomas et al. 1998, as tabulated in Burns et al. 2004, Jupiter (Cambridge), ch. 11, Table 2',
    lumps: [
      { latDeg: 5, lonWDeg: 95, radiusDeg: 80, height: 0.06 },
      { latDeg: -25, lonWDeg: 260, radiusDeg: 70, height: 0.05 },
      { latDeg: 40, lonWDeg: 200, radiusDeg: 45, height: 0.04 },
      { latDeg: -55, lonWDeg: 40, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Thebe: {
    axesKm: [58, 49, 42],
    source: 'Thomas et al. 1998, as tabulated in Burns et al. 2004, Jupiter (Cambridge), ch. 11, Table 2',
    lumps: [
      { latDeg: 20, lonWDeg: 110, radiusDeg: 70, height: 0.05 },
      { latDeg: -35, lonWDeg: 240, radiusDeg: 65, height: 0.05 },
      { latDeg: 45, lonWDeg: 320, radiusDeg: 45, height: 0.035 },
      { latDeg: -40, lonWDeg: 150, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Pan: {
    axesKm: [17.2, 15.4, 10.4],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 10, lonWDeg: 90, radiusDeg: 70, height: 0.035 },
      { latDeg: -10, lonWDeg: 270, radiusDeg: 70, height: 0.035 },
      { latDeg: 40, lonWDeg: 180, radiusDeg: 40, height: 0.025 },
      { latDeg: -40, lonWDeg: 20, radiusDeg: 40, height: 0.025 },
    ],
    craters: [],
  },
  Atlas: {
    axesKm: [20.5, 17.8, 9.4],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 5, lonWDeg: 100, radiusDeg: 75, height: 0.04 },
      { latDeg: -5, lonWDeg: 260, radiusDeg: 75, height: 0.04 },
      { latDeg: 35, lonWDeg: 200, radiusDeg: 40, height: 0.025 },
      { latDeg: -35, lonWDeg: 330, radiusDeg: 40, height: 0.025 },
    ],
    craters: [],
  },
  Prometheus: {
    axesKm: [68.2, 41.6, 28.2],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 10, lonWDeg: 105, radiusDeg: 80, height: 0.06 },
      { latDeg: -30, lonWDeg: 250, radiusDeg: 70, height: 0.05 },
      { latDeg: 45, lonWDeg: 320, radiusDeg: 50, height: 0.04 },
      { latDeg: -45, lonWDeg: 190, radiusDeg: 40, height: 0.035 },
    ],
    craters: [],
  },
  Pandora: {
    axesKm: [52.2, 40.8, 31.5],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 20, lonWDeg: 85, radiusDeg: 75, height: 0.055 },
      { latDeg: -25, lonWDeg: 265, radiusDeg: 70, height: 0.05 },
      { latDeg: 50, lonWDeg: 210, radiusDeg: 45, height: 0.035 },
      { latDeg: -45, lonWDeg: 320, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Epimetheus: {
    axesKm: [64.9, 57.3, 53],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 15, lonWDeg: 95, radiusDeg: 70, height: 0.04 },
      { latDeg: 20, lonWDeg: 265, radiusDeg: 65, height: 0.04 },
      { latDeg: -45, lonWDeg: 190, radiusDeg: 45, height: 0.03 },
      { latDeg: -50, lonWDeg: 20, radiusDeg: 40, height: 0.025 },
    ],
    craters: [],
  },
  Janus: {
    axesKm: [101.7, 93, 76.3],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 10, lonWDeg: 110, radiusDeg: 70, height: 0.035 },
      { latDeg: -25, lonWDeg: 250, radiusDeg: 65, height: 0.035 },
      { latDeg: 50, lonWDeg: 300, radiusDeg: 45, height: 0.025 },
      { latDeg: -45, lonWDeg: 170, radiusDeg: 40, height: 0.025 },
    ],
    craters: [],
  },
  Telesto: {
    axesKm: [16.3, 11.8, 9.8],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 15, lonWDeg: 90, radiusDeg: 75, height: 0.05 },
      { latDeg: -30, lonWDeg: 250, radiusDeg: 70, height: 0.05 },
      { latDeg: 45, lonWDeg: 180, radiusDeg: 45, height: 0.035 },
      { latDeg: -40, lonWDeg: 330, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Calypso: {
    axesKm: [15.3, 9.3, 6.3],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 10, lonWDeg: 100, radiusDeg: 75, height: 0.05 },
      { latDeg: -20, lonWDeg: 260, radiusDeg: 70, height: 0.045 },
      { latDeg: 40, lonWDeg: 200, radiusDeg: 45, height: 0.03 },
      { latDeg: -45, lonWDeg: 30, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Helene: {
    axesKm: [22.5, 19.6, 13.3],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 20, lonWDeg: 95, radiusDeg: 70, height: 0.045 },
      { latDeg: -30, lonWDeg: 255, radiusDeg: 70, height: 0.04 },
      { latDeg: 45, lonWDeg: 330, radiusDeg: 45, height: 0.03 },
      { latDeg: -45, lonWDeg: 160, radiusDeg: 40, height: 0.03 },
    ],
    craters: [],
  },
  Hyperion: {
    axesKm: [180.1, 133, 102.7],
    source: 'Thomas et al. 2013, Icarus 226:999, Table 1',
    lumps: [
      { latDeg: 10, lonWDeg: 100, radiusDeg: 80, height: 0.06 },
      { latDeg: -30, lonWDeg: 240, radiusDeg: 70, height: 0.055 },
      { latDeg: 50, lonWDeg: 320, radiusDeg: 50, height: 0.045 },
      { latDeg: -45, lonWDeg: 170, radiusDeg: 45, height: 0.04 },
    ],
    craters: [],
  },
};

/**
 * A row resolved for drawing: plain numbers only, so it crosses to the worker
 * by structured clone and the worker does no trigonometry of its own.
 */
export interface MoonShape {
  /** The moon and the switch it was resolved under, e.g. "Phobos:full". */
  key: string;
  /** (a / c)² and (a / b)²: the ellipsoid's polar (mesh Y) and along-orbit
   *  (mesh Z) terms, with the long axis (mesh X) at 1. */
  y2: number;
  z2: number;
  /** Lumps as runs of five: unit centre x, y, z, cos of the radius, height. */
  lumps: number[];
  /** Hollows as runs of six: unit centre x, y, z, cos of the radius, depth, rim. */
  craters: number[];
}

export type MoonShapeMode = 'off' | 'smooth' | 'full';

/** `?moonshapes=0` → round, `?moonshapes=smooth` → the measured ellipsoid,
 *  anything else → the full shape. */
export function parseMoonShapeMode(search: string): MoonShapeMode {
  const value = new URLSearchParams(search).get('moonshapes');
  if (value === '0') return 'off';
  if (value === 'smooth') return 'smooth';
  return 'full';
}

let sessionMode: MoonShapeMode | null = null;
/** The session's switch, read from the URL the first time it is asked. */
export function moonShapeMode(): MoonShapeMode {
  if (sessionMode === null) {
    sessionMode = parseMoonShapeMode(typeof location !== 'undefined' ? location.search : '');
  }
  return sessionMode;
}

const DEG = Math.PI / 180;

/** Unit direction in the mesh frame for a latitude and a west longitude. */
function meshDirection(latDeg: number, lonWDeg: number): [number, number, number] {
  const lat = latDeg * DEG;
  const lon = lonWDeg * DEG;
  return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)];
}

/** The ellipsoid's radius toward a unit direction, the long tip at 1. */
function ellipsoidRadius(shape: Pick<MoonShape, 'y2' | 'z2'>, x: number, y: number, z: number): number {
  return 1 / Math.sqrt(x * x + shape.y2 * y * y + shape.z2 * z * z);
}

/** Where a hollow's rim hump reaches, either side of the rim, in the hollow's
 *  own measure q (0 at the centre, 1 on the rim, about the angle squared):
 *  from a third of the way in to 1.4 times the radius out, so the rim is as
 *  broad as the lumps and the first mesh draws it without a corner on the
 *  limb. */
const RIM_HALF_WIDTH = 0.9;

/**
 * The moon's shape, or null for a moon drawn round: under `?moonshapes=0`, or
 * for a moon with no row.
 */
export function moonShapeFor(name: string, mode: MoonShapeMode = moonShapeMode()): MoonShape | null {
  const row = MOON_SHAPES[name];
  if (!row || mode === 'off') return null;
  const [a, b, c] = row.axesKm;
  const shape: MoonShape = { key: `${name}:${mode}`, y2: (a / c) ** 2, z2: (a / b) ** 2, lumps: [], craters: [] };
  if (mode === 'smooth') return shape;
  for (const lump of row.lumps) {
    shape.lumps.push(...meshDirection(lump.latDeg, lump.lonWDeg), Math.cos(lump.radiusDeg * DEG), lump.height);
  }
  for (const crater of row.craters) {
    const [x, y, z] = meshDirection(crater.latDeg, crater.lonWDeg);
    // The width is ground distance: an angle at the ellipsoid's own radius there.
    const localKm = a * ellipsoidRadius(shape, x, y, z);
    const radiusRad = crater.diameterKm / 2 / localKm;
    shape.craters.push(x, y, z, Math.cos(radiusRad), crater.depth, crater.rim);
  }
  return shape;
}

/** Quintic edge: 0 at 0, 1 at 1, flat to the second derivative at both. */
function quintic(t: number): number {
  return t * t * t * (t * (6 * t - 15) + 10);
}
function quinticSlope(t: number): number {
  const u = t * (1 - t);
  return 30 * u * u;
}

/**
 * The relief term and its gradient at a unit direction: 1 plus every lump
 * faded toward the long tips, minus every hollow. Writes the gradient (of the
 * term as written, in x, y, z) into `grad` when one is given.
 */
function relief(shape: MoonShape, x: number, y: number, z: number, grad: number[] | null): number {
  // The lumps, summed, then faded toward the long tips by (1 - x²).
  let sum = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  const lumps = shape.lumps;
  for (let i = 0; i < lumps.length; i += 5) {
    const cx = lumps[i], cy = lumps[i + 1], cz = lumps[i + 2], cosR = lumps[i + 3], height = lumps[i + 4];
    const s = x * cx + y * cy + z * cz;
    if (s <= cosR) continue;
    const span = 1 - cosR;
    const t = (s - cosR) / span;
    sum += height * quintic(t);
    if (grad) {
      const k = (height * quinticSlope(t)) / span;
      sx += k * cx;
      sy += k * cy;
      sz += k * cz;
    }
  }
  const fade = 1 - x * x;
  let value = 1 + fade * sum;
  let gx = fade * sx - 2 * x * sum;
  let gy = fade * sy;
  let gz = fade * sz;
  const craters = shape.craters;
  for (let i = 0; i < craters.length; i += 6) {
    const cx = craters[i], cy = craters[i + 1], cz = craters[i + 2], cosR = craters[i + 3];
    const depth = craters[i + 4], rim = craters[i + 5];
    const s = x * cx + y * cy + z * cz;
    const span = 1 - cosR;
    const q = (1 - s) / span;
    // dq/d(direction) = -centre / span.
    let dq = 0;
    if (q < 1) {
      const w = 1 - q;
      value -= depth * w * w * w;
      dq += 3 * depth * w * w;
    }
    const u = (q - 1) / RIM_HALF_WIDTH;
    if (u > -1 && u < 1) {
      const v = 1 - u * u;
      value += rim * v * v * v;
      dq += (rim * 3 * v * v * -2 * u) / RIM_HALF_WIDTH;
    }
    if (grad && dq !== 0) {
      const k = -dq / span;
      gx += k * cx;
      gy += k * cy;
      gz += k * cz;
    }
  }
  if (grad) {
    grad[0] = gx;
    grad[1] = gy;
    grad[2] = gz;
  }
  return value;
}

/** The shaped radius before the cap at 1. A row is valid only where this never
 *  passes 1 (the tests sweep it), so the cap below is a guard that never acts
 *  and the analytic normal is the drawn surface's. */
export function moonShapeRadiusUncapped(shape: MoonShape, x: number, y: number, z: number): number {
  return ellipsoidRadius(shape, x, y, z) * relief(shape, x, y, z, null);
}

/** f: the shaped radius toward a unit direction in the mesh frame, at most 1. */
export function moonShapeRadius(shape: MoonShape, x: number, y: number, z: number): number {
  return Math.min(1, moonShapeRadiusUncapped(shape, x, y, z));
}

const reliefGrad = [0, 0, 0];

/**
 * f and the surface's outward unit normal at a unit direction. For a surface
 * drawn at f(d)·d the normal is f·d minus f's gradient along the sphere,
 * normalised.
 */
export function moonShapeRadiusAndNormal(
  shape: MoonShape, x: number, y: number, z: number, outNormal: number[],
): number {
  const e = ellipsoidRadius(shape, x, y, z);
  const r = relief(shape, x, y, z, reliefGrad);
  const f = e * r;
  // ∇e = -e³ (x, y2·y, z2·z); ∇f = r ∇e + e ∇r.
  const e3r = -e * e * e * r;
  let gx = e3r * x + e * reliefGrad[0];
  let gy = e3r * shape.y2 * y + e * reliefGrad[1];
  let gz = e3r * shape.z2 * z + e * reliefGrad[2];
  // Along the sphere only.
  const radial = gx * x + gy * y + gz * z;
  gx -= radial * x;
  gy -= radial * y;
  gz -= radial * z;
  const nx = f * x - gx;
  const ny = f * y - gy;
  const nz = f * z - gz;
  const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
  outNormal[0] = nx * inv;
  outNormal[1] = ny * inv;
  outNormal[2] = nz * inv;
  return Math.min(1, f);
}

const vertexNormal = [0, 0, 0];

/**
 * Bend a sphere three built into the shape, in place: each position moves
 * along its own direction to f times where it was, and each normal becomes
 * the shaped surface's. The direction is read off the sphere's own unit
 * normal. UVs and the index are not touched.
 */
export function shapeSphereArrays(shape: MoonShape, position: Float32Array, normal: Float32Array): void {
  for (let i = 0; i < position.length; i += 3) {
    const x = normal[i], y = normal[i + 1], z = normal[i + 2];
    const f = moonShapeRadiusAndNormal(shape, x, y, z, vertexNormal);
    position[i] *= f;
    position[i + 1] *= f;
    position[i + 2] *= f;
    normal[i] = vertexNormal[0];
    normal[i + 1] = vertexNormal[1];
    normal[i + 2] = vertexNormal[2];
  }
}

/**
 * The mean of f³ over the sphere, by the midpoint rule on the six faces of a
 * cube projected onto it, `n` cells a side. Three times it is the shape's
 * volume over 4π, for a long tip at 1.
 */
export function meanCubedRadius(shape: MoonShape, n: number): number {
  let sum = 0;
  let weight = 0;
  for (let face = 0; face < 6; face++) {
    for (let i = 0; i < n; i++) {
      const u = -1 + (2 * i + 1) / n;
      for (let j = 0; j < n; j++) {
        const v = -1 + (2 * j + 1) / n;
        const q = 1 + u * u + v * v;
        const inv = 1 / Math.sqrt(q);
        // The solid angle of the cell, up to the constant cell area.
        const w = inv / q;
        let x: number, y: number, z: number;
        switch (face) {
          case 0: x = inv; y = u * inv; z = v * inv; break;
          case 1: x = -inv; y = u * inv; z = v * inv; break;
          case 2: y = inv; x = u * inv; z = v * inv; break;
          case 3: y = -inv; x = u * inv; z = v * inv; break;
          case 4: z = inv; x = u * inv; y = v * inv; break;
          default: z = -inv; x = u * inv; y = v * inv; break;
        }
        const f = moonShapeRadius(shape, x, y, z);
        sum += f * f * f * w;
        weight += w;
      }
    }
  }
  return sum / weight;
}

/** Cells a cube face is cut into for the ratio: about fourteen thousand
 *  directions, under a millisecond, and the ratio good to about 1e-5 even
 *  on the most stretched rows. */
const RATIO_CELLS = 48;
const ratioByKey = new Map<string, number>();

/**
 * The long tip over the radius of the sphere that holds the shape's volume:
 * how far past its catalog radius a shaped moon's tip reaches when drawn at
 * true size. 1 for a moon drawn round. Worked out once per shape, the first
 * time it is asked (never at module load).
 */
export function moonShapeLongRatio(shape: MoonShape | null): number {
  if (!shape) return 1;
  let ratio = ratioByKey.get(shape.key);
  if (ratio === undefined) {
    ratio = 1 / Math.cbrt(meanCubedRadius(shape, RATIO_CELLS));
    ratioByKey.set(shape.key, ratio);
  }
  return ratio;
}

/**
 * The radius of a disc with the area the shape covers seen from direction
 * (vx, vy, vz) in the mesh frame (unit), over its long tip. Read off the
 * measured ellipsoid — exact for the smooth shape, within the relief's few
 * per cent for the full one. 1 for a moon drawn round. An ellipsoid with
 * semi-axes A seen along v covers π·√((A_y·A_z·v_x)² + (A_x·A_z·v_y)² +
 * (A_x·A_y·v_z)²).
 */
export function moonShapeAreaRadius(shape: MoonShape | null, vx: number, vy: number, vz: number): number {
  if (!shape) return 1;
  const ay = 1 / Math.sqrt(shape.y2);
  const az = 1 / Math.sqrt(shape.z2);
  const px = ay * az * vx;
  const py = az * vy;
  const pz = ay * vz;
  return Math.sqrt(Math.sqrt(px * px + py * py + pz * pz));
}

/**
 * Longitude segments for a shaped moon's first mesh: the 48 a round moon gets,
 * times its long-to-short ratio, so its tips are drawn no coarser than a round
 * moon's limb and the fine-sphere swap's screen threshold still holds; between
 * 64 and 128, even.
 */
export function shapedFirstSegments(shape: MoonShape): number {
  const longToShort = Math.sqrt(Math.max(shape.y2, shape.z2));
  return Math.min(128, Math.max(64, 2 * Math.ceil(24 * longToShort)));
}

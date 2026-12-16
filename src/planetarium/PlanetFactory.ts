/**
 * Async mesh construction for all Planetarium bodies: planet spheres with
 * per-body texture + atmosphere glow, Earth-specific night-lights/clouds,
 * Saturn rings, major moons, and the Planetarium's Sun (bigger, animated
 * corona, optional bloom). Falls back to procedurally generated canvas
 * textures on load failure so the app never blocks on a missing file.
 *
 * With the meshes, the material factories they are built from and the
 * silhouette upgrade that swaps a body onto a fine sphere once its polygon
 * chords would show, the fine sphere's arrays built a piece a frame as the
 * body nears. The few small moons that are not round (world/moonShape) are
 * created as plain spheres and bent into their shapes at their paint
 * (`shapeMoonGeometry`) and in every fine sphere built for them.
 *
 * The maps those meshes wear come from two other modules. Their globe texture
 * ladder — the 2K/4K/8K rungs, the byte ledger and admission gate, the
 * release state machine, the restore queue — is world/textureLadder, which
 * also holds the file catalog this module's boot fetches read; what any of it
 * costs the device is world/textureBytes. Nothing here decides what a body
 * may hold, only what it is made of.
 */
import * as THREE from 'three';
import { PLANETS, type PlanetData, SUN_DATA } from './planets/planetData';
import { SUN_RADIUS_AU } from '../astronomy/constants';
import { bodyShape } from '../astronomy/bodyShape';
import type { SpheroidShape } from '../astronomy/spheroid';
import { createPlanetRings, createRingStarStamp, RING_CONFIGS, type RingShadingFx } from './planets/rings';
import {
  atmosphereVertexShader,
  atmosphereFragmentShader,
  atmosphereFragmentShaderOblate,
} from '../shared/shaders/atmosphere';
import {
  sunGlareFragmentShader,
  sunGlareVertexShader,
  sunLensGhostFragmentShader,
  sunLensGhostVertexShader,
  sunPhotosphereFragmentShader,
  sunPhotosphereVertexShader,
  sunProminenceFragmentShader,
  sunProminenceVertexShader,
  SUN_ATMOSPHERE_TINT_RGB,
  SUN_GLARE_EXTENT_SOLAR_RADII,
  SUN_VEIL_STRENGTH,
} from '../shared/shaders/sun';
import { debugWarn } from '../shared/debug';
import { CLOUD_NORMAL_SCALE, cloudShellScale } from './world/cloudDeck';
import { enableCloudField } from './world/cloudFieldSlots';
import { CLOUD_DECK_DEPTH_BIAS_UNITS } from './world/shellDepthBias';
import { applyTextureDefaults, resolveTextureUrl, type TextureTier, type MapKind } from './world/texturePolicy';
import { globeColorWrap, globeColorWrapFor, isPhotoTexture, setColorMapIsPhoto } from './world/mapSmooth';
import {
  augmentSurfaceMaterial, nightLiftUniform, rebindSeaWindMap, seatSurfaceAirRadius, setGroundUnderCloudDeck,
  setPlanetariumCloudDeck, setSurfaceCraterShare, setSurfaceGroundField, setSurfaceMapSmooth, setSurfaceWaterGloss,
  surfaceDrawsDetailField, surfaceReliefKind, type SurfaceArchetype, type SurfaceReliefKind,
  type SurfaceShadingFx,
} from './world/surfaceShading';
import { SURFACE_GROUND_MODE, type GroundFieldMode } from './world/surfaceDetailNoise';
import { applySeaWindSampling, installSeaWindMap } from './world/seaWind';
import { surfaceLookOf } from './world/surfaceLook';
import { createAtmosphereShellMaterial } from './world/atmosphereShell';
import { ATMOSPHERE_TABLE_SIZES_FULL, type AtmosphereTableSizes } from './world/atmosphereModel';
import { queueTextureWarm } from './world/textureWarmer';
import { createEarthNightShellMaterial } from './world/earthNightMaterial';
import { layGroundIndex } from './world/groundCull';
import { buildFineSphereArrays, sphereFromArrays } from './world/fineSphereArrays';
import { moonShapeFor, moonShapeLongRatio, shapedFirstSegments, type MoonShape } from './world/moonShape';
import { buildFineSphereOffThread, fineSphereWorkerReady, fineSphereWorkerVerdict } from './world/fineSpheres';
import { smoothTraceEvent } from './smoothnessTrace';
import { createLensShaderUniforms } from '../shared/three/lensShader';
import { SITE_GROUND_RENDER_ORDER } from './world/siteGround';
import { fetchTextureDurably, type DurableTextureFetch } from './world/textureRetry';
import {
  applyColorTierTexture, applyNormalTierTexture, earnedUpgradeTier, initialColorTierRank,
  makeNormalUpgrade, makeTextureUpgrade, PLANET_TEXTURE_FILES, resolveUpgradeTier, sharpestReachableMapWidth, TIER_RANK,
  upgradeComplete, type NormalUpgrade, type TextureUpgrade,
} from './world/textureLadder';

/**
 * Decode a freshly loaded image off the render thread, then queue its GPU
 * upload for the budgeted warm pump — so the first frame that draws the map
 * pays neither a synchronous JPEG/PNG decode nor a 4K-scale upload. Planet-
 * level maps only: moon photos/paints must NOT be warmed (they'd upload tens
 * of MB of hidden moons at boot; cold arrivals upload under the arrival veil
 * instead). Fire-and-forget — if decode is unavailable or rejects, the pump
 * (or the first draw) pays the decode exactly as before.
 */
function decodeThenQueueWarm(tex: THREE.Texture): void {
  const img = tex.image as { decode?: () => Promise<void> } | undefined;
  if (!(img && typeof img.decode === 'function')) {
    queueTextureWarm(tex);
    return;
  }
  // Cancellation-aware: if the texture is disposed while its decode is still
  // pending (a rapid volume-compare pair swap disposes the texture it just
  // loaded), the deferred enqueue must be dropped. queueTextureWarm registers
  // its own dispose listener, but by then the dispose event has already fired,
  // so the dead texture would sit in the warm pump and get uploaded to GPU
  // storage that nothing ever frees. Track the disposal across the decode window
  // and skip the enqueue; live textures queue exactly as before.
  let disposed = false;
  const onDispose = () => { disposed = true; };
  tex.addEventListener('dispose', onDispose);
  const finish = () => {
    tex.removeEventListener('dispose', onDispose);
    if (!disposed) queueTextureWarm(tex);
  };
  img.decode().then(finish, finish);
}

/**
 * Run `apply` once the texture's image has been decoded off the render thread.
 * For a map that lands mid-session the body is already on screen, so the swap
 * must not put a synchronous JPEG/PNG decode on the frame that first draws it.
 * Falls straight through where `decode` is unavailable.
 *
 * Disposal-aware across the decode window, exactly as decodeThenQueueWarm is:
 * the apply callbacks hand textures to materials and to the warm pump, and a
 * texture disposed while its decode was pending would be pinned into GPU
 * storage nothing ever frees.
 */
function afterDecode(tex: THREE.Texture, apply: () => void): void {
  const img = tex.image as { decode?: () => Promise<void> } | undefined;
  if (!(img && typeof img.decode === 'function')) {
    apply();
    return;
  }
  let disposed = false;
  const onDispose = () => { disposed = true; };
  tex.addEventListener('dispose', onDispose);
  const finish = () => {
    tex.removeEventListener('dispose', onDispose);
    if (!disposed) apply();
  };
  img.decode().then(finish, finish);
}

/**
 * Moon photo/normal uploads are warmed only for systems the player is landed
 * in. Those moons are about to be drawn, so the upload is inevitable and
 * warming moves it off the gesture frame at no extra VRAM — while warming
 * every system's photos would push tens of MB of hidden moons to the GPU
 * (the big base maps are 4096×2048). Frustum culling is why the landed case
 * matters: a landed camera frames the parent, so an off-screen moon's first
 * draw — and its whole upload bill — otherwise waits for exactly the gesture
 * that points the camera at it (vantage swap, Look up).
 */
let warmEligibleMoonParents: ReadonlySet<string> = new Set();

export function setWarmEligibleMoonParents(parents: ReadonlySet<string>): void {
  warmEligibleMoonParents = parents;
}

// Planets with a real measured elevation-derived normal map (linear data map):
// they drop the colour-as-bump fallback in favour of the true relief. Exported
// because the Look-inside studio dresses its skin from the same list: the tool
// must not show a different planet from the one outside it.
export const PLANET_NORMAL_KEYS: Record<string, string> = {
  Mars: 'marsNormal',
};

// Fallback colors if textures fail
const FALLBACK_COLORS: Record<string, string> = {
  mercury: '#7a7168',
  venus: '#c4b08a',
  earthDay: '#2a4a88',
  earthNight: '#050510',
  earthClouds: '#ffffff',
  earthBump: '#444444',
  mars: '#9a4a2a',
  jupiter: '#a89060',
  saturn: '#bfb08a',
  uranus: '#6aa0b8',
  neptune: '#2a4ab8',
  pluto: '#9a8e7a',
};

// Atmosphere configs per planet. Drives the single-scatter shell: a Rayleigh
// day-limb tint that warms toward `sunsetColor` at the terminator, plus a Mie
// forward-scatter halo (`mieColor`, asymmetry `mieG`). `intensity` is overall
// brightness, `scale` the shell radius relative to the planet. `haloStrength`
// scales the fringe where it shows past the limb over black space: thin-shell
// worlds over a surface keep it higher so the fringe reads at all (Earth 0.75,
// Mars 0.5), while cloud-deck Venus and the all-atmosphere giants keep it low so
// their limb can't ring against black.
export interface AtmosphereConfig {
  dayColor: [number, number, number];
  sunsetColor: [number, number, number];
  mieColor: [number, number, number];
  rayleighStrength: number;
  mieStrength: number;
  mieG: number;
  power: number;
  intensity: number;
  haloStrength: number;
  scale: number;
}

/** The Sun's light (colour, intensity, decay) lives in planetarium/sunLight,
 *  beside the baseline every scene-unit threshold rides on; re-exported here
 *  for the readers that always took it from the factory. */
export { SUN_LIGHT_COLOR, SUN_LIGHT_DECAY, SUN_LIGHT_INTENSITY } from './sunLight';
import { SUN_LIGHT_COLOR, SUN_LIGHT_DECAY, SUN_LIGHT_INTENSITY } from './sunLight';
import { applyAlbedoGrade, restoreAlbedoGrade } from './world/albedoGrade';

// Exported so the volume-compare mode's ghost shell reads the same tuning —
// a hand-kept copy would drift the moment these numbers get touched.
export const ATMOSPHERES: Record<string, AtmosphereConfig> = {
  // Venus reads as a cloud deck, not a surface under thin air: front-lit it
  // shows limb darkening and a crisp edge (no ring in flyby photos); its one
  // dramatic geometry is the back-lit ring of light, carried here by the Mie
  // term. Shell drawn at 2.5% of the radius, a little above the real haze top.
  Venus: {
    dayColor: [0.95, 0.85, 0.55], sunsetColor: [1.0, 0.7, 0.4], mieColor: [1.0, 0.93, 0.78],
    rayleighStrength: 0.3, mieStrength: 2.2, mieG: 0.78, power: 1.2, intensity: 0.5, haloStrength: 0.3, scale: 1.025,
  },
  Earth: {
    dayColor: [0.3, 0.55, 1.0], sunsetColor: [1.0, 0.45, 0.22], mieColor: [1.0, 0.96, 0.9],
    rayleighStrength: 1.1, mieStrength: 0.5, mieG: 0.83, power: 1.15, intensity: 0.6, haloStrength: 0.75, scale: 1.02,
  },
  Mars: {
    dayColor: [0.78, 0.6, 0.5], sunsetColor: [0.6, 0.55, 0.65], mieColor: [0.85, 0.72, 0.6],
    rayleighStrength: 0.3, mieStrength: 0.5, mieG: 0.7, power: 1.5, intensity: 0.4, haloStrength: 0.5, scale: 1.014,
  },
  Jupiter: {
    dayColor: [0.8, 0.7, 0.52], sunsetColor: [0.85, 0.6, 0.4], mieColor: [0.9, 0.83, 0.68],
    rayleighStrength: 0.55, mieStrength: 0.5, mieG: 0.65, power: 1.6, intensity: 0.3, haloStrength: 0.12, scale: 1.015,
  },
  Saturn: {
    dayColor: [0.82, 0.74, 0.54], sunsetColor: [0.85, 0.62, 0.42], mieColor: [0.92, 0.85, 0.68],
    rayleighStrength: 0.5, mieStrength: 0.45, mieG: 0.65, power: 1.6, intensity: 0.28, haloStrength: 0.12, scale: 1.015,
  },
  // Uranus and Neptune intentionally have no atmosphere shell. They are all
  // atmosphere — no surface for a thin scattering layer to sit above — and at
  // 19–30 AU the sunlight is far too weak to throw a visible limb glow. The
  // gas-giant limb darkening on the body itself carries the soft edge.
};

/** Atmosphere shell scale by planet, for consumers that must treat the shell
 *  as the planet's outermost surface: the shells render BackSide at full
 *  alpha on close approach, so a ship or camera parked against the SOLID
 *  radius would sit inside the glow (Jupiter's shell alone is ~1,072 km
 *  thick). Derived from the one ATMOSPHERES config — never restate a scale. */
export const ATMOSPHERE_SHELL_SCALES: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(ATMOSPHERES).map(([name, config]) => [name, config.scale]),
);

/**
 * Hand-off for a texture that arrives after `loadTexture` already resolved its
 * procedural fallback. By then the promise is spent, and the material that
 * wants the map does not exist until the awaiting caller resumes — so a late
 * arrival can land BEFORE anyone is listening. The slot holds it and replays it
 * the instant the swap registers; neither order drops the texture, which is
 * what used to leave a body wearing procedural speckle for the whole session.
 * Typed structurally so the hand-off ordering is testable without a GL texture.
 */
export interface LateTextureSlot<T extends { dispose(): void } = THREE.Texture> {
  /** A real texture landed after the promise settled. */
  deliver(tex: T): void;
  /** Register the swap onto the live material; a held arrival replays at once. */
  connect(apply: (tex: T) => void): void;
}

export function createLateTextureSlot<T extends { dispose(): void } = THREE.Texture>(): LateTextureSlot<T> {
  let swap: ((tex: T) => void) | null = null;
  let held: T | null = null;
  return {
    deliver(tex) {
      if (swap) {
        swap(tex);
        return;
      }
      // Only one fetch is ever in flight per slot (a retry starts only after
      // the previous attempt failed), so this cannot normally fire — but a
      // superseded hold must be freed rather than silently dropped.
      held?.dispose();
      held = tex;
    },
    connect(apply) {
      swap = apply;
      const pending = held;
      held = null;
      if (pending) apply(pending);
    },
  };
}

/**
 * The failure count the procedural fallback resolves ON, letting the world
 * build without waiting further. The first failure is absorbed — one blip
 * retries fast enough (half a second) that the real map still arrives for
 * construction with no visible swap; the second means the connection is
 * actually down, and nothing is gained by holding the whole scene for it.
 * The fetch itself is never abandoned: it keeps climbing its ladder and hands
 * the map to the late slot whenever it lands.
 */
export const FALLBACK_AFTER_FAILURES = 2;

export interface LoadTextureOptions {
  /** How long before the procedural fallback resolves. The fetch keeps going. */
  timeoutMs?: number;
  /** Where a texture that arrives after the fallback resolved should land. */
  late?: LateTextureSlot;
  /** Fallback constructor seam. The default builds the procedural canvas,
   *  which needs a 2D context — tests running without a DOM inject a plain
   *  texture here so the timeout/late/retry machinery itself stays testable. */
  makeFallback?: () => THREE.Texture;
  /** Wrap the real map periodic in longitude (world/mapSmooth
   *  globeColorWrap), on the texture as it arrives and before anything uploads
   *  it: a globe whose body smooths its magnified map. The fallback stays
   *  clamped; it is not drawn through the filter. */
  periodicLongitude?: boolean;
}

/**
 * Load one planet-level texture by key, resolving a grey procedural fallback on
 * timeout or a second failure so a caller never blocks on a missing file.
 * Returns a FRESH texture on every call — the caller owns it and must dispose it
 * itself (the volume-compare mode loads container/filler maps this way and
 * disposes them on each pair change).
 *
 * Neither a slow file nor a failing one is abandoned at the timeout: three's
 * loader cannot be aborted and the map is still the right one, so the fetch
 * keeps retrying and hands the result to `options.late` once the caller's
 * material exists. Callers that pass no slot have nowhere to put a late
 * arrival, so there the fetch stops once the fallback has resolved.
 */
export function loadTexture(
  key: string,
  tier: TextureTier = '2k',
  kind: MapKind = 'color',
  options: LoadTextureOptions = {},
): Promise<THREE.Texture> {
  const {
    timeoutMs = 8000, late, makeFallback = () => createFallbackTexture(key, kind), periodicLongitude = false,
  } = options;
  const file = PLANET_TEXTURE_FILES[key];
  if (!file) return Promise.resolve(makeFallback());
  const url = resolveTextureUrl(file, tier);

  return new Promise((resolve) => {
    let settled = false;
    let durable: DurableTextureFetch | null = null;
    let cancelWanted = false;
    // Once the fallback has resolved and there is no late seam to deliver
    // through, another attempt could only fetch a map nobody can use.
    const stopFetching = () => {
      cancelWanted = true;
      durable?.cancel();
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      debugWarn('Planet texture timeout', { key, url });
      resolve(makeFallback());
      if (!late) stopFetching();
    }, timeoutMs);

    durable = fetchTextureDurably({
      url,
      context: { map: 'planet texture', key },
      onLoad: (tex) => {
        clearTimeout(timer);
        applyTextureDefaults(tex, kind);
        globeColorWrap(tex, periodicLongitude);
        if (!settled) {
          settled = true;
          // loadTexture serves planet-level maps only (bases + Earth details),
          // which are unconditionally on screen — always safe to warm.
          decodeThenQueueWarm(tex);
          resolve(tex);
          return;
        }
        if (late) late.deliver(tex);
        else tex.dispose();
      },
      onFailure: (_err, attemptsFailed) => {
        if (settled) {
          if (!late) stopFetching();
          return;
        }
        if (attemptsFailed < FALLBACK_AFTER_FAILURES) return;
        // Give the caller the procedural map so the scene can be built; the
        // real one lands on the late slot whenever the network comes back.
        settled = true;
        clearTimeout(timer);
        debugWarn('Planet texture fallback activated', { key, url, attempt: attemptsFailed });
        resolve(makeFallback());
        if (!late) stopFetching();
      },
    });
    if (cancelWanted) durable.cancel(); // a failure that arrived synchronously
  });
}

/**
 * Silhouette detail upgrade, the geometry sibling of the colour ladders in
 * world/textureLadder: a body's sphere is rebuilt at a fine segment count
 * once it grows large enough on screen for its polygon chords to show.
 *
 * A sphere of N longitude segments cuts its own silhouette into flat chords
 * whose sagitta — how far each chord sits inside the true circle — is
 * (1 − cos(π/N)) × the on-screen radius. At 64 segments that is 0.0012r, which
 * reaches a quarter-pixel around 400px of radius and a visible three-quarter
 * pixel around 625px: past there the disc reads faintly scalloped, which is
 * what an "oval" close-up actually is. At 256 segments the same figure is
 * 7.5e-5r — still under half a pixel with the body at 5000px of radius, i.e.
 * below what antialiasing already smooths away at any framing the app offers.
 *
 * Building the fine spheres is the dearest piece of main-thread work an
 * approach pays. On an M5 Max under Chrome a 256 × 128 sphere is 1–3 ms of
 * arrays (7–13 ms for the session's first, on code not yet optimised) and a
 * streamed-ground layout (world/groundCull) 3–5 ms, and Earth has three
 * spheres and two layouts: done on the frame the swap fires, that was a
 * 20–35 ms frame, a missed refresh at 120 Hz on every session's first
 * approach.
 * So the arrays are built AHEAD of the swap and held beside the coarse sphere
 * the mesh keeps drawing, from when the body is near (`wantsGeometryPrebuild`,
 * asked by the mode's per-frame LOD pass, which makes one `prebuildGeometryStep`
 * a frame). Where a worker is available (world/fineSpheres) a step sends one
 * sphere to it, laid out in the same request, and the main thread only wraps
 * the arrays that come back. Elsewhere, or once the worker has failed, a step
 * builds one sphere or one layout here. Nothing pre-built is drawn or uploaded
 * before the swap, so it changes no pixel. The swap stays the one synchronous
 * moment it always was, and it is the only place `applied` turns true: it
 * finishes whatever the pre-build has not reached, on the spot (all of it, for
 * an arrival under the veil or a trigger that outran the approach, and any
 * sphere still out at the worker, whose reply is then dropped), then hands
 * every mesh its fine sphere in one pass. The pre-build only moves work
 * earlier; it never decides when a body is fine.
 *
 * A moon that is not round (world/moonShape) carries its shape on its entry,
 * and every one of those builders bends the sphere into it: the worker's
 * reply, the main-thread piece and the swap's on-the-spot build all go
 * through fineSphereArrays' one function. So the fine sphere that replaces
 * a shaped moon's first mesh is the same shape, finer, and never a ball.
 * Its pre-build also starts sooner: with the worker, as soon as the moon is
 * shown (`wantsGeometryPrebuild`), so a teleport's swap on its cut frame finds
 * it built.
 */
export interface GeometryUpgrade {
  /** Every mesh whose silhouette is this body's silhouette, each with the
   *  radius its sphere was built at — the globe, plus any shell drawn just
   *  above it that draws a hard edge of its own. */
  spheres: readonly UpgradeSphere[];
  /** One-way: the fine spheres are swapped in once and kept for the session. */
  applied: boolean;
  /** Fine spheres built ahead of the swap, by index into `spheres`: arrays
   *  only, never drawn, never uploaded. Emptied by the swap. */
  prebuilt: Array<PrebuiltSphere | undefined>;
  /** Spheres out at the worker, by index into `spheres`, with the leaf each
   *  was asked for: at most one request per sphere, cleared when its reply
   *  lands. A reply is taken only while its entry is still the one it was
   *  sent with; the swap and a main-thread build clear entries. */
  inflight: Array<{ leaf: number | undefined } | undefined>;
  /** Frames in a row the mode's per-frame pass has found the body not shown
   *  (`geometryPrebuildShown`), up to the give-back's count; 0 while shown. */
  hiddenPasses: number;
}

interface UpgradeSphere {
  mesh: THREE.Mesh;
  radiusAU: number;
  /** The moon's shape, when it is not drawn round: every fine sphere built for
   *  this mesh is bent into it. */
  shape?: MoonShape | null;
  /** Set on a sphere streamed sector tiles are drawn over (`markStreamedGround`):
   *  the leaf, in cells, its fine sphere's index is laid out in so the streamer
   *  can leave out the ground a tile covers (world/groundCull). */
  groundLeaf?: number;
}

interface PrebuiltSphere {
  geometry: THREE.SphereGeometry;
  /** The leaf its index has been laid out in; undefined while it has the
   *  plain index three built. */
  leaf?: number;
}

// Screen diameter past which the coarsest silhouette in use starts to show its
// chords. Set by the coarsest, not the average: a body built at more segments
// crosses it having shown nothing, and pays one rebuild it did not strictly
// need — cheaper than carrying a second threshold per segment tier.
const GEOMETRY_UPGRADE_AT_PX = 1250;
export const GEOMETRY_UPGRADE_SEGMENTS = 256;

/**
 * When the fine spheres start being built ahead of the swap: the camera within
 * this many of the body's rendered radii in the cruise view's 60° field, and
 * proportionally farther in a narrower one — the Observatory's telescope makes
 * a body as large in the frame from farther off, and reaches the swap's own
 * trigger from there too. The swap fires at the first sector admission or at
 * 1250px of disc, which on a flown approach to Earth is around 3.5 radii; ten
 * radii leaves seconds of frames for the five pieces, and a body that comes
 * within ten radii and turns away holds a few megabytes of arrays it may not
 * use — no more than the fine spheres it would hold for the session once
 * swapped. Distance, not the LOD pass's own screen estimate: that estimate is
 * a bound for skipping work, and it reads unbounded for any body far off-axis
 * while the lens is ramped down near a planet, which would build fine spheres
 * for half the system.
 */
export const GEOMETRY_PREBUILD_WITHIN_RADII = 10;
const GEOMETRY_PREBUILD_FOV_DEG = 60;

export function makeGeometryUpgrade(
  spheres: readonly UpgradeSphere[],
): GeometryUpgrade {
  return { spheres, applied: false, prebuilt: [], inflight: [], hiddenPasses: 0 };
}

/**
 * Build this mesh's fine sphere with the streamed-ground index (world/groundCull),
 * so the sector streamer can leave out of its draw the ground a finer tile
 * covers. Only for a mesh sectors are registered over, and only before the
 * upgrade: the index is laid out once, where the geometry is built, never
 * swapped under one that has drawn. A body already upgraded keeps the plain
 * index, which the streamer reads as nothing to cut. A fine sphere already
 * pre-built without the layout gets it in a later piece, or at the swap.
 */
export function markStreamedGround(up: GeometryUpgrade, mesh: THREE.Mesh, leafSegments: number): void {
  if (up.applied) return;
  const sphere = up.spheres.find((s) => s.mesh === mesh);
  if (sphere) sphere.groundLeaf = leafSegments;
}

/** Has this body grown large enough for its chords to show, with the fine
 *  spheres not yet built? */
export function needsGeometryUpgrade(up: GeometryUpgrade, diameterPx: number): boolean {
  return !up.applied && diameterPx > GEOMETRY_UPGRADE_AT_PX;
}

/** The fine sphere every mesh of a body is swapped onto, at that mesh's own
 *  radius, bent into the moon's shape when it has one. A round body's is
 *  three's sphere, built as it always was. */
function buildFineSphere(radiusAU: number, shape?: MoonShape | null): THREE.SphereGeometry {
  if (!shape) return new THREE.SphereGeometry(radiusAU, GEOMETRY_UPGRADE_SEGMENTS, GEOMETRY_UPGRADE_SEGMENTS / 2);
  const { geometry } = sphereFromArrays(buildFineSphereArrays(
    radiusAU, GEOMETRY_UPGRADE_SEGMENTS, GEOMETRY_UPGRADE_SEGMENTS / 2, undefined, shape,
  ));
  return markShaped(geometry, shape);
}

/** Record on a geometry the shape it was bent into, so the paint step can
 *  tell a shaped mesh from the plain sphere a moon is created with. */
function markShaped<G extends THREE.BufferGeometry>(geometry: G, shape: MoonShape | null | undefined): G {
  if (shape) geometry.userData.moonShape = shape.key;
  return geometry;
}

/**
 * The next piece of fine-sphere work the body still lacks, encoded as
 * 2 × sphere index (build the sphere) or 2 × index + 1 (lay out its ground
 * index), or -1 when every sphere is built as the swap would build it. A
 * sphere laid out for a leaf its mesh no longer asks for is built again: a
 * laid-out index cannot be laid out twice, and the swap has to hand over
 * exactly what building on the spot would have.
 */
function nextGeometryPiece(up: GeometryUpgrade): number {
  for (let i = 0; i < up.spheres.length; i++) {
    const wanted = up.spheres[i].groundLeaf;
    const built = up.prebuilt[i];
    if (!built || (built.leaf !== undefined && built.leaf !== wanted)) return 2 * i;
    if (built.leaf !== wanted) return 2 * i + 1;
  }
  return -1;
}

function runGeometryPiece(up: GeometryUpgrade, piece: number): void {
  const i = piece >> 1;
  const sphere = up.spheres[i];
  if ((piece & 1) === 0) {
    // Built here, so any request for it still out is no longer wanted.
    up.inflight[i] = undefined;
    up.prebuilt[i] = { geometry: buildFineSphere(sphere.radiusAU, sphere.shape) };
    return;
  }
  const built = up.prebuilt[i]!;
  layGroundIndex(built.geometry, sphere.groundLeaf!);
  built.leaf = sphere.groundLeaf;
}

/** A body's name for the frame trace, off its first mesh ("Earth surface"). */
function upgradeLabel(up: GeometryUpgrade): string {
  return up.spheres[0]?.mesh.name || 'body';
}

/** Is the body near enough that its swap is coming, with fine-sphere work
 *  still to do and the swap not yet made? `distanceRadii` is the camera's
 *  distance from the body's centre in its rendered radii, `displayFovDeg` the
 *  field the frame displays. */
export function wantsGeometryPrebuild(
  up: GeometryUpgrade,
  distanceRadii: number,
  displayFovDeg: number,
): boolean {
  if (up.applied) return false;
  if (shapedOffThread(up)) return nextGeometryPiece(up) !== -1;
  const magnification = Math.max(1, GEOMETRY_PREBUILD_FOV_DEG / displayFovDeg);
  return distanceRadii <= GEOMETRY_PREBUILD_WITHIN_RADII * magnification && nextGeometryPiece(up) !== -1;
}

/**
 * A moon that is not round, with its fine sphere built in the worker. Its
 * sphere is bent as well as built, the dearest piece there is on this thread
 * (several milliseconds, twice a plain sphere's), and the ten-radii start
 * does not cover it: a teleport to a moon swaps its fine sphere in on the cut
 * frame (the arrival's warm-up), long before any ten radii, and that swap
 * built it on the spot. In the worker the sphere costs this thread only the
 * wrap, so it is asked for as soon as the moon is shown, and given back when
 * the moon stops being shown (`geometryPrebuildShown`), or as it lands if it
 * was still out then, so the arrays held are the shown system's alone: about
 * 1.8 MB a moon. A moon flickering in and out of view at a system's edge has
 * one request out at a time, and keeps its sphere through a single hidden
 * frame. On the main thread, it waits for the ten radii like any body.
 */
function shapedOffThread(up: GeometryUpgrade): boolean {
  return fineSphereWorkerVerdict() === true && up.spheres.some((sphere) => !!sphere.shape);
}

/**
 * Hidden passes in a row before a shaped moon's early sphere is given back.
 * A moon at the edge of its system's range can drop out of view for single
 * frames, and the worker answers within a frame: given back on the first
 * hidden frame, its sphere was built again on every frame it was shown
 * (sixty times in a hundred and twenty frames of flicker).
 */
const GIVE_BACK_AFTER_HIDDEN_PASSES = 2;

/**
 * Tell a body, from the mode's per-frame pass, whether it is shown. A shaped
 * moon's fine sphere built ahead of a swap that has not come is given back on
 * its second hidden frame in a row: arrays only, never drawn or uploaded. A
 * request still out stays out, so the moon never has two: its reply is given
 * back as it lands if the moon is given back by then, and taken if the moon
 * is shown, instead of asking the worker a second time. Round bodies keep
 * what they pre-built, as they always have.
 */
export function geometryPrebuildShown(up: GeometryUpgrade, shown: boolean): void {
  if (shown) {
    up.hiddenPasses = 0;
    return;
  }
  if (up.applied || !up.spheres.some((sphere) => !!sphere.shape)) return;
  if (up.hiddenPasses < GIVE_BACK_AFTER_HIDDEN_PASSES) up.hiddenPasses++;
  if (up.hiddenPasses >= GIVE_BACK_AFTER_HIDDEN_PASSES) up.prebuilt.length = 0;
}

/**
 * Send the next sphere the body lacks to the worker, laid out for the leaf its
 * mesh asks for, and say whether one was sent. A sphere already out, or built
 * as the swap would build it, is not sent again; one built for a leaf its mesh
 * no longer asks for is sent again whole.
 *
 * The reply lands between frames. It is taken only if nothing has replaced it
 * in the meantime: the swap, a main-thread build after the worker failed, or
 * a change of leaf (in which case the sphere is sent again). Taking it is the
 * one main-thread cost of the sphere: wrapping arrays it already owns.
 */
function sendNextSphere(up: GeometryUpgrade): boolean {
  for (let i = 0; i < up.spheres.length; i++) {
    if (up.inflight[i]) continue;
    const sphere = up.spheres[i];
    const leaf = sphere.groundLeaf;
    const built = up.prebuilt[i];
    if (built && built.leaf === leaf) continue;
    const job = { leaf };
    up.inflight[i] = job;
    const shape = sphere.shape ?? undefined;
    void buildFineSphereOffThread({
      radius: sphere.radiusAU,
      width: GEOMETRY_UPGRADE_SEGMENTS,
      height: GEOMETRY_UPGRADE_SEGMENTS / 2,
      leaf,
      ...(shape ? { shape } : {}),
    }).then((arrays) => {
      if (up.inflight[i] !== job) {
        if (import.meta.env.DEV && arrays) smoothTraceEvent('warm', `${upgradeLabel(up)} fine sphere ${i} reply dropped (replaced)`);
        return;
      }
      up.inflight[i] = undefined;
      // A failure has turned the worker off; the next step builds this sphere
      // on the main thread. A leaf that changed while it was out sends it again.
      if (!arrays || up.applied || sphere.groundLeaf !== leaf || (sphere.shape ?? undefined) !== shape) {
        if (import.meta.env.DEV && arrays) smoothTraceEvent('warm', `${upgradeLabel(up)} fine sphere ${i} reply dropped (stale)`);
        return;
      }
      // A shaped moon already given back gives its sphere back as it lands
      // (geometryPrebuildShown); shown again, it asks again.
      if (shape && up.hiddenPasses >= GIVE_BACK_AFTER_HIDDEN_PASSES) {
        if (import.meta.env.DEV) smoothTraceEvent('warm', `${upgradeLabel(up)} fine sphere ${i} reply dropped (not shown)`);
        return;
      }
      const startMs = import.meta.env.DEV ? performance.now() : 0;
      up.prebuilt[i] = { geometry: markShaped(sphereFromArrays(arrays).geometry, shape), leaf };
      if (import.meta.env.DEV) {
        smoothTraceEvent('warm', `${upgradeLabel(up)} fine sphere ${i} from the worker`, performance.now() - startMs);
      }
    });
    if (import.meta.env.DEV) smoothTraceEvent('warm', `${upgradeLabel(up)} fine sphere ${i} sent to the worker`);
    return true;
  }
  return false;
}

/**
 * Take ONE step of the body's fine spheres ahead of the swap, and say whether
 * there was one: send one sphere to the worker, or, without one, build one
 * sphere's arrays or one ground-index layout here. While the worker's probe
 * is out, nothing: a swap in that window builds on the spot. The meshes keep
 * drawing their coarse spheres, and `applied` stays false: only the swap
 * changes what is drawn.
 */
export function prebuildGeometryStep(up: GeometryUpgrade): boolean {
  if (up.applied) return false;
  const offThread = fineSphereWorkerReady();
  if (offThread === null) return false;
  if (offThread) return sendNextSphere(up);
  const piece = nextGeometryPiece(up);
  if (piece === -1) return false;
  const startMs = import.meta.env.DEV ? performance.now() : 0;
  runGeometryPiece(up, piece);
  if (import.meta.env.DEV) {
    smoothTraceEvent(
      'warm',
      `${upgradeLabel(up)} fine sphere ${piece >> 1} ${piece & 1 ? 'layout' : 'arrays'}`,
      performance.now() - startMs,
    );
  }
  return true;
}

/**
 * Swap a body's spheres onto the fine segment count. Built for the swap rather
 * than at creation because most bodies never come close enough to need one,
 * and 65k triangles per body at boot would be paid by every body in the
 * system.
 *
 * Whatever the pre-build has not reached is built here, on the spot, before
 * any mesh is touched; then every mesh takes its fine sphere in one pass. The
 * swap is safe to make on a body already on screen and already textured.
 * Assigning `geometry` touches nothing about the object's transform, so the
 * render-curve inflation carried on mesh.scale and the body's rotation phase
 * both survive it; SphereGeometry lays out the same equirectangular UVs at any
 * segment count, so whatever colour map has already won stays registered
 * exactly as it was; and the mesh is never without geometry between the two
 * statements, so no frame can draw a half-built body.
 */
export function upgradeGeometryOnApproach(up: GeometryUpgrade, diameterPx: number): boolean {
  if (!needsGeometryUpgrade(up, diameterPx)) return false;
  const startMs = import.meta.env.DEV ? performance.now() : 0;
  let builtHere = 0;
  // Anything still out at the worker is built here instead, and its reply,
  // whenever it lands, finds its entry gone and is dropped.
  up.inflight.length = 0;
  for (let piece = nextGeometryPiece(up); piece !== -1; piece = nextGeometryPiece(up)) {
    runGeometryPiece(up, piece);
    builtHere++;
  }
  up.applied = true;
  for (let i = 0; i < up.spheres.length; i++) {
    const { mesh } = up.spheres[i];
    const previous = mesh.geometry;
    mesh.geometry = up.prebuilt[i]!.geometry;
    previous.dispose();
  }
  up.prebuilt.length = 0;
  if (import.meta.env.DEV) {
    smoothTraceEvent(
      'warm',
      `${upgradeLabel(up)} fine spheres swapped (${builtHere} pieces built at the swap)`,
      performance.now() - startMs,
    );
  }
  return true;
}

/**
 * The longitude segment count a body's sphere is built at RIGHT NOW, whether or
 * not `upgradeGeometryOnApproach` has rebuilt it. Read off the geometry rather
 * than tracked beside it, so nothing can hold a count the mesh has moved past.
 * Zero for a mesh that is not a sphere, which has no chord to measure — the
 * atmosphere shell reads this to classify ground against the polygon it can
 * actually see rather than the sphere the tables describe.
 */
export function sphereWidthSegments(mesh: THREE.Mesh): number {
  const parameters = (mesh.geometry as Partial<THREE.SphereGeometry>).parameters;
  return typeof parameters?.widthSegments === 'number' ? parameters.widthSegments : 0;
}

/**
 * Whether a body's per-frame LOD measurement could possibly act, given a
 * conservative OVERestimate of its screen diameter. This is the skip gate in
 * front of the full 32-ray footprint: it asks the very predicates the loop
 * would feed (`needsGeometryUpgrade`, `earnedUpgradeTier`, the procedural
 * re-render threshold), so a threshold the overestimate does not cross is one
 * the real — smaller — footprint cannot cross either. Feeding it anything
 * other than a true overestimate breaks that guarantee and can strand a body
 * on its boot map. `proceduralThresholdPx` is null when the procedural
 * re-render path is not in play for this body this frame.
 */
export function lodMeasurementRelevant(
  geo: GeometryUpgrade,
  ups: readonly TextureUpgrade[],
  estimatedDiameterPx: number,
  canvasHeight: number,
  proceduralThresholdPx: number | null,
): boolean {
  if (needsGeometryUpgrade(geo, estimatedDiameterPx)) return true;
  if (proceduralThresholdPx !== null && estimatedDiameterPx > proceduralThresholdPx) return true;
  const fraction = estimatedDiameterPx / Math.max(canvasHeight, 1);
  for (const up of ups) {
    if (upgradeComplete(up)) continue;
    // Both earned and resolve grow with the fraction, so a tier the
    // OVERestimate cannot resolve into a fetchable step is one the real
    // footprint cannot either — e.g. a Moon already on 4K stops pulling
    // measurements until the estimate reaches into the 8K band.
    const earned = earnedUpgradeTier(up, fraction);
    if (earned !== null && resolveUpgradeTier(up, earned) !== null) return true;
  }
  return false;
}

function createFallbackTexture(key: string, kind: MapKind = 'color'): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  if (kind === 'data' || kind === 'mask' || kind === 'normal') {
    // A failed data map (roughness / bump) should read neutral, not as colour
    // noise: flat mid-grey in linear space, which as a tangent normal is x = y
    // = 0 — flat ground. Stood up under the kind it stands in for, so a
    // one-channel slot gets a one-channel stand-in, a normal slot a two-channel
    // one, and the shader finds the same grey either way.
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 256, 128);
    const tex = new THREE.CanvasTexture(canvas);
    applyTextureDefaults(tex, kind);
    tex.userData.proceduralFallback = true;
    return tex;
  }

  const baseColor = FALLBACK_COLORS[key] || '#888888';
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 256, 128);

  const imageData = ctx.getImageData(0, 0, 256, 128);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 30;
    data[i] = Math.max(0, Math.min(255, data[i] + noise));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + noise));
  }

  // For gas giants, add horizontal bands
  if (key === 'jupiter' || key === 'saturn') {
    for (let y = 0; y < 128; y++) {
      const bandIntensity = Math.sin(y * 0.35) * 25 + Math.sin(y * 0.8) * 10;
      for (let x = 0; x < 256; x++) {
        const idx = (y * 256 + x) * 4;
        data[idx] = Math.max(0, Math.min(255, data[idx] + bandIntensity));
        data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + bandIntensity * 0.8));
        data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + bandIntensity * 0.5));
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  applyTextureDefaults(tex, 'color');
  // Marks the floor: a material built on this map must rank as replaceable, so
  // the real texture still wins when it arrives after the load timeout.
  tex.userData.proceduralFallback = true;
  return tex;
}

/** Which model paints the shell. 'analytic' is the authored single-scatter
 *  fringe — the floor, on every device and every frame until a body's tables
 *  are baked and validated; 'lut' reads the precomputed scattering tables.
 *  Never inferred from state: a caller that has no tables (the volume-compare
 *  ghost, whose shell is a studio prop at container scale) says so. */
export type AtmosphereTier = 'analytic' | 'lut';

/**
 * The atmosphere shell material — the ONE place a shell's uniform block is
 * assembled, shared with the volume-compare ghost so a uniform added to
 * shared/shaders/atmosphere.ts is wired here and nowhere else. Callers own
 * geometry, scale and render order.
 */
export function createAtmosphereMaterial(
  config: AtmosphereConfig,
  planetRadius: number,
  tier: AtmosphereTier,
  opts?: {
    initialAlpha?: number;
    initialSunDir?: THREE.Vector3;
    /** LUT tier only: the body whose parameters and tables the shell carries,
     *  the table profile its addressing compiles against, and the shading
     *  uniforms whose eclipse casters it traces. */
    lut?: {
      body: string;
      sizes?: AtmosphereTableSizes;
      fx?: SurfaceShadingFx;
      sunTan?: number;
    };
    /** Analytic tier: the body is flattened along this pole (scene space),
     *  and its shell is squashed with it; the shell then wears the variant
     *  that measures in the frame where both are spheres. */
    oblate?: SpheroidShape;
  },
): THREE.ShaderMaterial {
  if (tier === 'lut') {
    return createAtmosphereShellMaterial({
      planetRadius,
      body: opts?.lut?.body ?? 'Earth',
      sizes: opts?.lut?.sizes ?? ATMOSPHERE_TABLE_SIZES_FULL,
      fx: opts?.lut?.fx,
      sunTan: opts?.lut?.sunTan,
      initialAlpha: opts?.initialAlpha,
      initialSunDir: opts?.initialSunDir,
    });
  }
  const oblate = opts?.oblate && opts.oblate.flattening > 0 ? opts.oblate : null;
  return new THREE.ShaderMaterial({
    vertexShader: atmosphereVertexShader,
    fragmentShader: oblate ? atmosphereFragmentShaderOblate : atmosphereFragmentShader,
    uniforms: {
      ...(oblate
        ? {
            uPoleWorld: { value: new THREE.Vector3(oblate.poleX, oblate.poleY, oblate.poleZ) },
            uPoleStretch: { value: 1 / (1 - oblate.flattening) - 1 },
          }
        : {}),
      uSunDirWorld: { value: opts?.initialSunDir?.clone() ?? new THREE.Vector3(0, 0, 1) },
      alphaScale: { value: opts?.initialAlpha ?? 0.0 },
      uDayColor: { value: new THREE.Vector3(...config.dayColor) },
      uSunsetColor: { value: new THREE.Vector3(...config.sunsetColor) },
      uMieColor: { value: new THREE.Vector3(...config.mieColor) },
      uRayleighStrength: { value: config.rayleighStrength },
      uMieStrength: { value: config.mieStrength },
      uMieG: { value: config.mieG },
      uPower: { value: config.power },
      uIntensity: { value: config.intensity },
      uHaloStrength: { value: config.haloStrength },
      uPlanetRadius: { value: planetRadius },
    },
    transparent: true,
    side: THREE.BackSide,
    depthWrite: false,
    // Additive on the colour as three's AdditiveBlending has it, nothing on
    // the alpha: the ground under the shell carries the sea's flag for the
    // bloom in the scene target's alpha (world/surfaceShading
    // SEA_BLOOM_FLAG_GLSL), which an added alpha of 1 would erase across the
    // disc. The same contract as the table tier's shell (world/atmosphereShell).
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
}

/** Draw order for the atmosphere shell, above the companion shells that share
 *  its centre. All three sit at the same distance, so the transparent sort ties
 *  on depth and falls back to construction order, which put the air UNDER the
 *  cloud deck: wherever the deck's sphere overhangs the globe's silhouette it
 *  multiplied the airlight behind it by its own 0.35 alpha, notching the
 *  innermost band of the limb — the brightest part of it.
 *
 *  It sits on the shared MESH, so it applies to whichever material the shell is
 *  wearing. That is deliberate: the notch was a bug on the analytic tier too,
 *  and a per-tier order would leave the artefact on exactly the hardware that
 *  cannot have the other one. So the no-float fallback is what it always was
 *  except for the notch, which is gone on purpose — the one pixel-level
 *  difference this change makes to a device with no float targets. */
export const ATMOSPHERE_SHELL_RENDER_ORDER = 1;

function createAtmosphereGlow(radiusAU: number, config: AtmosphereConfig, shape: SpheroidShape): THREE.Mesh {
  const geo = new THREE.SphereGeometry(radiusAU * config.scale, 64, 32);
  // alphaScale starts at 0: faded out until the per-frame distance feed runs
  // (no first-frame flash); uSunDirWorld is fed per frame the same way.
  const mesh = new THREE.Mesh(geo, createAtmosphereMaterial(config, radiusAU, 'analytic', { oblate: shape }));
  mesh.renderOrder = ATMOSPHERE_SHELL_RENDER_ORDER;
  // Squashed with the globe it wraps (the group's local Y is the pole).
  if (shape.flattening > 0) mesh.scale.set(1, 1 - shape.flattening, 1);
  return mesh;
}

// Earth's companion shells sit just above the globe: the night lights hug the
// surface, the cloud deck stands at a cloud top. Both are drawn at the same
// segment count as the globe, so all three silhouettes coarsen and refine
// together.
export const EARTH_NIGHT_SHELL_SCALE = 1.001;
export const EARTH_CLOUD_SHELL_SCALE = cloudShellScale(
  PLANETS.find((p) => p.name === 'Earth')!.radiusKm,
);

export interface PlanetMesh {
  group: THREE.Group;
  mesh: THREE.Mesh;
  data: PlanetData;
  rings?: THREE.Mesh;
  ringFx?: RingShadingFx; // per-frame sun-direction feed for the ring shadow/translucency
  atmosphere?: THREE.Mesh;
  nightMesh?: THREE.Mesh;
  nightMaterial?: THREE.ShaderMaterial; // For Earth night lights
  /** Unscaled radius the night shell is built at — what anything that has to
   *  sit ON the shell (its streamed sector tiles) builds its geometry at, so
   *  the shell's height above the globe is stated once. */
  nightRadiusAU?: number;
  cloudsMesh?: THREE.Mesh;
  fx?: SurfaceShadingFx;
  /** Colour-map ladders streamed in on close approach — one per upgradable
   *  material, so Earth's globe and its cloud shell each carry their own.
   *  Empty for a body with no higher tier on disk. */
  textureUpgrades: TextureUpgrade[];
  /** Close-approach relief tier, for the surfaces whose derived normal map
   *  ships one (Earth's cloud deck). Undefined where no tier exists on disk or
   *  the device cannot hold it. */
  normalUpgrade?: NormalUpgrade;
  /** Silhouette detail, rebuilt on close approach — the globe and every shell
   *  that draws an edge at the body's own radius. */
  geometryUpgrade: GeometryUpgrade;
  /** Live heliocentric position (AU), stashed by the mode's rebuild pass.
   *  Typed here (not on userData) so the dozen per-frame readers share one
   *  nullability story instead of each restating the shape through a cast.
   *  Absent until the first rebuild. */
  worldPosAU?: { x: number; y: number; z: number };
  /** Per-frame world velocity (AU/s on the capped frame dt) for the
   *  governor's moving-body credit; zeroed across clock discontinuities.
   *  Absent until the first velocity pass. */
  worldVelAUPerS?: { x: number; y: number; z: number };
}

// Icy / high-albedo moons get the icy night-fill (and, later, a specular ice
// response); dark or rocky bodies (our Moon, Io, Phobos, Deimos, Hyperion,
// Phoebe) fall through to the airless floor.
const ICY_MOONS = new Set([
  'Europa', 'Ganymede', 'Callisto', 'Titan', 'Mimas', 'Enceladus', 'Tethys',
  'Dione', 'Rhea', 'Iapetus', 'Miranda', 'Ariel', 'Umbriel', 'Titania',
  'Oberon', 'Triton', 'Charon',
]);

/**
 * How much of the close-range field's CRATERING a body wears, 0 to 1. Bodies
 * not named here wear all of it.
 *
 * The archetypes cannot answer this: they split ice from rock, and the least
 * and the most cratered solid surfaces we know — Europa and Callisto — are both
 * ice. Nor can the catalog, which carries radius, orbit and colour. What
 * decides it is resurfacing, which is a fact about a body and is written here
 * as one.
 *
 * Zero is not "no field": the grain stays, and the craters are drawn small
 * enough to read as ground rather than as impacts (world/surfaceShading states
 * how). One number cannot say that Enceladus is cratered in the north and
 * smooth in the south, or that Ganymede is half dark cratered terrain and half
 * bright grooved; each is set where a visitor arrives.
 */
const SYNTH_CRATER_SHARE: Record<string, number> = {
  Europa: 0,      // youngest solid surface known — some dozens of craters total
  Io: 0,          // resurfaced by its own volcanoes; no impact crater has ever been seen
  Titan: 0.1,     // dunes, lakes and haze; a handful of craters survive the weather
  Triton: 0.15,   // cantaloupe terrain and nitrogen plumes
  Enceladus: 0.3, // cratered north, smooth south — set for the south, which is what a visitor flies to
  Ariel: 0.5,     // resurfaced valleys between the cratered ground
  Ganymede: 0.6,  // dark cratered terrain against bright grooved
  Miranda: 0.6,   // coronae cut across an older cratered surface
};

/** The share for a body, defaulting to all of it — except on the surface
 *  classes the close-range term is authored off for, where nothing is drawn
 *  whatever this says. */
export function synthCraterShare(name: string, archetype: SurfaceArchetype): number {
  const named = SYNTH_CRATER_SHARE[name];
  if (named !== undefined) return named;
  return archetype === 'gas' || archetype === 'earth' || archetype === 'cloud' ? 0 : 1;
}

/**
 * Bodies the ground-field rule below would name that keep the full field.
 *
 * Ganymede: at about 20 screen pixels per map texel its photograph is too soft
 * to stand on its own, and with the invented craters gone it read as fog
 * (judged by eye). The full field's craters are what its close view is made of.
 */
const FULL_FIELD_KEEPERS = new Set(['Ganymede']);

/**
 * Whether a body wears the close-range GROUND field — the grain with a few
 * thinned craters (world/surfaceDetailNoise) — instead of the full field.
 *
 * What was seen, body by body up close: on a 4K or 8K photograph the full
 * field's craters sat over the photograph's own as a second set; on a 2K
 * photograph the close view is blur either way, and the full field's craters
 * are the only texture it has, so those bodies keep them. So, all of:
 * - the colour map is a photograph (`textureKey` names a file);
 * - the sharpest map THIS device can reach for it (`sharpestWidth`: its
 *   ladder handle's ceiling — the table's top, cut by the device's texture
 *   size and by the rungs this session has files for — or its boot map where
 *   that is wider; textureLadder's sharpestReachableMapWidth) is at least 4K
 *   wide. A device that can only reach a softer map draws it blurred, and
 *   that blur wants the full field's craters as much as a 2K moon's does;
 * - the relief is not measured: a body whose relief counts as measured (an
 *   elevation map, or a photograph read as bump) never draws the field's
 *   craters as relief, and is left exactly as it is, grain included;
 * - the surface class draws the field;
 * - it is not one of FULL_FIELD_KEEPERS.
 * On a desktop that is Io, Europa, Callisto, Enceladus, Tethys, Dione, Mimas,
 * Rhea, Iapetus and Charon.
 *
 * `?groundfield=0` puts every body back on the full field; DEV `?groundall=1`
 * drops the resolution rule and the keepers, for judging the rest by eye.
 *
 * A body's crater share is untouched: on the ground field it only draws the
 * ground finer and fainter, which on the resurfaced moons (Io, Europa,
 * Enceladus) was judged unchanged from the full field.
 */
export function wearsGroundField(
  name: string,
  textureKey: string | undefined,
  archetype: SurfaceArchetype,
  relief: SurfaceReliefKind,
  sharpestWidth: number,
  mode: GroundFieldMode = SURFACE_GROUND_MODE,
): boolean {
  if (mode === 'off' || !textureKey || !PLANET_TEXTURE_FILES[textureKey]) return false;
  if (relief === 'measured' || !surfaceDrawsDetailField(archetype)) return false;
  if (mode === 'all') return true;
  return sharpestWidth >= 4096 && !FULL_FIELD_KEEPERS.has(name);
}

/**
 * Which bodies draw their colour map through the smooth magnification filter
 * this boot:
 * - 'shipped': the bodies smoothsMagnifiedMap names;
 * - 'off': none — `?mapsmooth=0`, in any build, the maps plain bilinear up
 *   close the way they were;
 * - a set of names: DEV `?mapsmooth=Mercury,Pluto`, the rule limited to the
 *   bodies named (case aside), for judging them one at a time.
 */
export type MapSmoothMode = 'shipped' | 'off' | ReadonlySet<string>;

export function parseMapSmoothMode(search: string, dev: boolean = import.meta.env.DEV): MapSmoothMode {
  const raw = new URLSearchParams(search).get('mapsmooth');
  if (raw === null || raw === '' || raw === '1') return 'shipped';
  if (raw === '0') return 'off';
  if (!dev) return 'shipped';
  return new Set(raw.split(',').map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0));
}

/** This boot's mode. */
export const MAP_SMOOTH_MODE: MapSmoothMode =
  typeof location === 'undefined' ? 'shipped' : parseMapSmoothMode(location.search);

/** The surface classes that are ground: what is drawn is a solid surface's
 *  photograph, not a cloud top (the gas giants and Venus), Earth's globe (its
 *  sea and its streamed tiles have their own rules) or the cloud deck. */
const MAP_SMOOTH_ARCHETYPES: ReadonlySet<SurfaceArchetype> = new Set(['airless', 'rocky', 'icy']);

/**
 * Whether a body draws its colour map through the smooth magnification filter
 * wherever the map is magnified (world/surfaceShading SURFACE_MAP_FRAGMENT).
 *
 * Up close a photograph is stretched past a texel a pixel, and bilinear draws
 * every texel of a busy map as a square with a hard edge: Mercury and Pluto at
 * their 8K looked like a grid at the near end of the usual distance. The
 * filter smooths that away wherever the map is magnified and costs nothing
 * where it is not. So, all of:
 * - the colour map is a photograph (`textureKey` names a file). A painted
 *   moon's canvas is soft noise with no texel grid worth hiding, and the
 *   close-range field takes it over anyway;
 * - the surface class is ground (MAP_SMOOTH_ARCHETYPES).
 * A streamed tile takes its globe's answer (world/sectorMaterial). The answer
 * is the rule; the filter is live only while a photograph is the map bound
 * (world/mapSmooth), and the rule also makes the globe's colour map periodic
 * in longitude so the filter's taps read across the seam.
 *
 * In flight only. Look inside and Compare build their own photographed
 * materials and leave them on plain bilinear, which is acceptable because
 * both frame a body whole: Look inside's closest zoom holds a disc a screen
 * or two across and Compare's less, so even a 2K map is stretched there to a
 * few pixels a texel at most, short of the close range where flight puts tens
 * of pixels on a texel and the squares this filter hides read as a grid.
 */
export function smoothsMagnifiedMap(
  name: string,
  textureKey: string | undefined,
  archetype: SurfaceArchetype,
  mode: MapSmoothMode = MAP_SMOOTH_MODE,
): boolean {
  if (mode === 'off' || !textureKey || !PLANET_TEXTURE_FILES[textureKey]) return false;
  if (!MAP_SMOOTH_ARCHETYPES.has(archetype)) return false;
  return mode === 'shipped' || mode.has(name.toLowerCase());
}

// planetArchetype/moonArchetype are exported for the volume-compare fillers,
// so a body's night-fill + limb character match everywhere it renders.
export function planetArchetype(planet: PlanetData): SurfaceArchetype {
  if (planet.name === 'Earth') return 'earth';
  if (planet.isGasGiant) return 'gas';
  if (planet.name === 'Mercury' || planet.name === 'Pluto') return 'airless';
  // Venus's visible "surface" is an optically thick cloud deck — it limb-
  // darkens like a giant, not like bare rock.
  if (planet.name === 'Venus') return 'gas';
  return 'rocky'; // Mars
}

export function moonArchetype(moon: MoonData): SurfaceArchetype {
  return ICY_MOONS.has(moon.name) ? 'icy' : 'airless';
}

/**
 * Register the late-arrival swap for a detail map (night lights, clouds, bump,
 * roughness) — the maps that hang off their own slot rather than the ranked
 * colour map. Decode first (the body is on screen by the time one of these
 * lands), then assign before freeing the fallback it replaces, so no frame
 * samples a disposed texture.
 */
export function connectLateDetailMap(
  slot: LateTextureSlot,
  material: THREE.Material,
  read: () => THREE.Texture | null,
  write: (tex: THREE.Texture) => void,
): void {
  slot.connect((tex) => afterDecode(tex, () => {
    const prev = read();
    write(tex);
    material.needsUpdate = true;
    if (prev && prev !== tex) prev.dispose();
    queueTextureWarm(tex);
  }));
}

/**
 * Register the late arrival for a detail map that is ALSO a ranked colour map
 * — the cloud deck, which hangs off a slot like the other three but carries
 * its own upgrade handle on the same material.
 *
 * It cannot take the direct-assign path above: a boot-tier fetch that
 * recovered late would overwrite (and free) a higher tier the approach had
 * already installed, and the handle — still reporting that tier applied —
 * would never fetch it again, leaving the deck downgraded for the session.
 * Routing through the rank guard makes the recovered arrival lose instead.
 */
export function connectLateColorMap(
  slot: LateTextureSlot,
  material: THREE.Material,
  rank: number,
): void {
  slot.connect((tex) => afterDecode(tex, () => {
    // The guard owns the whole swap: assign before dispose, and disposing the
    // arrival itself when it lost the race.
    if (applyColorTierTexture(material, tex, rank)) queueTextureWarm(tex);
  }));
}

/** The Earth-specific slot set, one per detail map. */
export interface EarthLateSlots {
  night: LateTextureSlot;
  clouds: LateTextureSlot;
  bump: LateTextureSlot;
  roughness: LateTextureSlot;
  seaWind: LateTextureSlot;
}

/**
 * The sea's wind map landed (world/seaWind.ts): the mid-grey stand-in a
 * timeout leaves is no map and is let go; a real one is given the sea's sampling and
 * installed — unless a DEV `?seawindmap=` override stands, in which case it
 * is let go too — and the seas already drawn read it from the next frame.
 */
export function installSeaWindArrival(tex: THREE.Texture): void {
  if (tex.userData?.proceduralFallback === true) {
    tex.dispose();
    return;
  }
  if (installSeaWindMap(applySeaWindSampling(tex), 'shipped')) {
    rebindSeaWindMap();
    queueTextureWarm(tex);
  } else {
    tex.dispose();
  }
}

/**
 * Wire every Earth detail slot onto its material. One function so the
 * complete set is pinnable as a unit — a slot left unconnected would hold its
 * late arrival forever, leaving Earth on flat city lights, a blank cloud deck,
 * or a noise-free ocean for the session while leaking the real texture.
 */
export function wireEarthLateDetail(
  slots: EarthLateSlots,
  nightMat: THREE.ShaderMaterial,
  cloudMat: THREE.MeshStandardMaterial,
  earthMat: THREE.MeshStandardMaterial,
): void {
  // The night lights are a colour map on a shader shell: it keeps the texture
  // in a uniform rather than in `map`, so this is where that uniform is named
  // and the boot map's rank stamped — the late arrival below and the tier
  // ladder then swap it through the one rank guard, and a boot map that
  // recovered late loses to a tier the approach already installed rather than
  // overwriting (and freeing) it. The cloud deck is the same shape, in `map`.
  nightMat.userData.colorMapUniform = 'nightTexture';
  nightMat.userData.colorTierRank = initialColorTierRank(
    nightMat.uniforms.nightTexture.value as THREE.Texture | null,
  );
  connectLateColorMap(slots.night, nightMat, TIER_RANK['2k']);
  connectLateColorMap(slots.clouds, cloudMat, TIER_RANK['2k']);
  connectLateDetailMap(slots.bump, earthMat, () => earthMat.bumpMap, (tex) => { earthMat.bumpMap = tex; });
  connectLateDetailMap(
    slots.roughness, earthMat,
    () => earthMat.roughnessMap,
    (tex) => { earthMat.roughnessMap = tex; setSurfaceWaterGloss(earthMat, isWaterMask(tex)); },
  );
  // The sea's wind map is not on the material: it is installed on the shared
  // uniform every sea reads, so a late one takes the install path rather
  // than a slot on earthMat.
  slots.seaWind.connect((tex) => afterDecode(tex, () => installSeaWindArrival(tex)));
}

/** Whether a roughness texture is the graded water mask the ocean's gloss remap
 *  reads, rather than the flat stand-in a failed fetch leaves behind. */
function isWaterMask(tex: THREE.Texture | null | undefined): boolean {
  return !!tex && tex.userData?.proceduralFallback !== true;
}

export async function createPlanetMesh(planet: PlanetData): Promise<PlanetMesh> {
  const group = new THREE.Group();
  group.name = planet.name;

  // One late-delivery slot per map. A texture that misses loadTexture's timeout
  // still belongs on this body, but by the time it lands the promise is spent
  // and the material does not exist yet — the slots carry it across to the
  // materials built below, in whichever order the two happen.
  const surfaceLate = createLateTextureSlot();
  const earthLate = planet.name === 'Earth'
    ? {
        night: createLateTextureSlot(),
        clouds: createLateTextureSlot(),
        bump: createLateTextureSlot(),
        roughness: createLateTextureSlot(),
        seaWind: createLateTextureSlot(),
      }
    : null;

  // Asked before the load, because the answer decides how the map wraps and the
  // wrap must be on the texture before its first upload (world/mapSmooth).
  const mapSmoothRule = smoothsMagnifiedMap(planet.name, planet.textureKey, planetArchetype(planet));
  const surfaceTexturePromise = loadTexture(
    planet.textureKey, '2k', 'color', { late: surfaceLate, periodicLongitude: mapSmoothRule },
  );
  const earthDetailTexturePromise = earthLate
    ? Promise.all([
        loadTexture('earthNight', '2k', 'color', { late: earthLate.night }),
        loadTexture('earthClouds', '2k', 'color', { late: earthLate.clouds }),
        // Height map: linear, not sRGB, and grey — one channel, read as red
        // three times by three's bump chunk. Kind is what types each late swap
        // too, and what decides the storage (world/texturePolicy).
        loadTexture('earthBump', '2k', 'mask', { late: earthLate.bump }),
        // Ocean-glint roughness: linear, and grey the same way.
        loadTexture('earthRoughness', '2k', 'mask', { late: earthLate.roughness }),
        // The sea's wind, the map the glint's lobe is read from
        // (world/seaWind.ts): linear and four channels — the speed in red,
        // the wind's axis in green and blue — so 'data', never the
        // one-channel 'mask', which would drop the axis.
        loadTexture('earthSeaWind', '2k', 'data', { late: earthLate.seaWind }),
      ])
    : null;
  const texture = await surfaceTexturePromise;

  // Boot detail, sized to keep first load cheap across a whole system. A body
  // the player actually closes on rebuilds finer through its geometryUpgrade.
  const segments = planet.radiusKm > 50000 ? 128 : planet.radiusKm > 5000 ? 96 : 64;

  const geo = new THREE.SphereGeometry(planet.radiusAU, segments, segments / 2);

  // Use texture as both color map and bump map for surface detail
  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    // Gas giants drop the colour-as-bump hack — embossing cloud bands as relief
    // just reads as fake crinkle; their banding lives entirely in the albedo.
    //
    // On every other rocky planet this line is also what decides the CLOSE-RANGE
    // look: a photograph read as a height field is relief taken off a
    // measurement, so the close-range detail term treats it as measured and
    // never draws its own craters over it. Mercury and Pluto are therefore
    // grained and never embossed, which is the ruling that stands — an invented
    // crater field over a photograph carries shadows that do not move with the
    // Sun, and that is what reads as fake.
    bumpMap: planet.isGasGiant ? null : texture,
    bumpScale: planet.radiusAU * 0.01, // subtle bump
    roughness: planet.name === 'Mercury' || planet.name === 'Mars' ? 0.95 : 0.8,
    metalness: 0.05,
  });
  // Rank the map construction actually got, so every later arrival (the late
  // stream below, the 4K upgrade on approach) can tell a real map from the
  // procedural fallback instead of reading both as the floor.
  mat.userData.colorTierRank = initialColorTierRank(texture);
  // Saturn's dense rings shadow its globe; hand the surface shader the annulus
  // so it can trace the cast shadow. Other giants' rings are too faint to bother.
  const ringCfg = RING_CONFIGS[planet.name];
  const ringShadow = ringCfg?.style === 'saturn'
    ? { inner: planet.radiusAU * ringCfg.innerFactor, outer: planet.radiusAU * ringCfg.outerFactor }
    : undefined;
  const sunTan = SUN_RADIUS_AU / planet.semiMajorAxisAU; // solar angular radius at the planet
  const fx = augmentSurfaceMaterial(
    mat, planetArchetype(planet), ringShadow, sunTan, undefined, undefined, planet.name,
  );
  // The reader's Night sides lift reaches the planetarium's own bodies through
  // this one shared object, and nothing else can point at it. Before any
  // compile, because the slot is bound at compile time; the cloud deck and the
  // streamed sectors share this fx, so they follow the globe.
  fx.uNightLift = nightLiftUniform;
  // The radius the cloud deck's detail bump multiplies by, seated now: the
  // air's own binding restates it once the tables land, and a device whose
  // bake is unavailable never gets there (seatSurfaceAirRadius says what the
  // default of 1 did to the clouds).
  seatSurfaceAirRadius(fx.air, planet.radiusAU);
  setSurfaceCraterShare(mat, synthCraterShare(planet.name, planetArchetype(planet)));
  // Higher colour tiers on close approach, for the keys that have them (see
  // TEXTURE_UPGRADE_TIERS). The boot map above is the floor; updateBodyLOD
  // walks the ladder from there.
  const textureUpgrades: TextureUpgrade[] = [];
  const surfaceUpgrade = makeTextureUpgrade(planet.textureKey, mat);
  if (surfaceUpgrade) textureUpgrades.push(surfaceUpgrade);

  // Real elevation-derived normal map where one exists (Mars: the HRSC–MOLA
  // blended DEM, tools/gen-relief.mjs): it replaces the colour-as-bump
  // fallback. No procedural stand-in — the surface stays flat until the real
  // relief lands, however long the fetch takes.
  const planetNormalKey = PLANET_NORMAL_KEYS[planet.name];
  let surfaceNormalUpgrade: NormalUpgrade | undefined;
  if (planetNormalKey) {
    mat.bumpMap = null;
    // Marked at REQUEST time, not on arrival: between the two this surface has
    // no relief bound at all, and anything that decides what to draw from what
    // is bound would fill the gap with an invented surface and then step off it
    // the frame the measured one lands.
    mat.userData.hasRealNormal = true;
    // The depth is authored once, up front, and no arrival touches it: the
    // boot map and the 4K rung are the same slopes at two sharpnesses, so a
    // scale reset on either landing would be a pop. The number is the body's
    // look (world/surfaceLook.ts: Mars ships at 0.5, half the baked
    // exaggeration, because the measured slopes at full strength read as
    // harsh facets on crater rims up close — judged against the Viking map,
    // which carried its own shading; `?marsrelief=` is the candidate's link).
    const reliefDepth = surfaceLookOf(planet.name)?.relief ?? 0.5;
    mat.normalScale.set(reliefDepth, reliefDepth);
    // The close-approach rung, where the key ships one (NORMAL_UPGRADE_TIERS);
    // the mode's LOD pass fetches it once the disc has earned the first rung.
    surfaceNormalUpgrade = makeNormalUpgrade(planetNormalKey, mat);
    const normalUrl = resolveTextureUrl(PLANET_TEXTURE_FILES[planetNormalKey], '2k');
    fetchTextureDurably({
      url: normalUrl,
      context: { map: 'planet normal', name: planet.name },
      onLoad: (nrm) => {
        applyTextureDefaults(nrm, 'normal');
        // Decode off-thread first: a normal map landing mid-session must not
        // put a synchronous PNG decode on the frame that adopts it.
        afterDecode(nrm, () => {
          // Rank-guarded, like the Moon's: the boot map is durable and can
          // land minutes late on a bad link, after the rung has already won.
          if (applyNormalTierTexture(mat, nrm, TIER_RANK['2k'])) {
            queueTextureWarm(nrm); // planet-level (always on screen) — safe to warm
          }
        });
      },
    });
  }

  // Which close-range field the globe reads, asked where its relief and its
  // ladder's ceiling are both settled: after the measured normal's flag above
  // and the colour ladder's handle. No planet wears the ground field under
  // today's rule — Mercury, Mars and Pluto carry relief that counts as
  // measured (a photograph read as bump, or Mars's elevation map), and the
  // gas giants, Venus's cloud deck and Earth are surface classes that draw no
  // field at all — but the question is asked here all the same, so the rule
  // lives in one place.
  if (wearsGroundField(
    planet.name, planet.textureKey, planetArchetype(planet), surfaceReliefKind(mat),
    sharpestReachableMapWidth(planet.textureKey, surfaceUpgrade),
  )) {
    setSurfaceGroundField(mat, true);
  }
  setSurfaceMapSmooth(mat, mapSmoothRule);
  // Live only while a photograph is bound: a boot fetch that timed out or
  // failed handed construction the procedural stand-in, and the late arrival
  // (below, through the ladder's swap) turns the filter on with the real map.
  setColorMapIsPhoto(mat, isPhotoTexture(texture));

  // A base map that missed the load timeout lands here rather than on the
  // floor. Rank 2 = the 2K tier, so an on-approach 4K that already won is not
  // downgraded; the same seam re-points the colour-as-bump alias and frees the
  // fallback it replaces.
  surfaceLate.connect((tex) => afterDecode(tex, () => {
    if (applyColorTierTexture(mat, tex, 2)) queueTextureWarm(tex);
  }));

  const mesh = new THREE.Mesh(geo, mat);
  group.add(mesh);
  mesh.name = `${planet.name} surface`;
  // A flattened body (astronomy/bodyShape) draws its sphere squashed along
  // the pole: the group's local Y. The scale is the mesh's, never the
  // group's, which is the render scale every frame resets (and the rings'
  // frame). The surface shader's cast-shadow traces start from the same
  // squashed ground (uBodyScale). Normals follow through the normal matrix.
  // Texture rows land at the latitude of the unsquashed sphere's, a fraction
  // of the flattening off the geographic one.
  const shape = bodyShape(planet.name);
  if (shape.flattening > 0) {
    mesh.scale.set(1, 1 - shape.flattening, 1);
    fx.uBodyScale.value.set(1, 1 - shape.flattening, 1);
  }

  // Atmosphere glow for planets with atmospheres
  let atmosphere: THREE.Mesh | undefined;
  const atmosConfig = ATMOSPHERES[planet.name];
  if (atmosConfig) {
    atmosphere = createAtmosphereGlow(planet.radiusAU, atmosConfig, shape);
    atmosphere.name = `${planet.name}Atmosphere`;
    group.add(atmosphere);
  }

  // Earth-specific enhancements: night lights + clouds
  let nightMaterial: THREE.ShaderMaterial | undefined;
  let nightMesh: THREE.Mesh | undefined;
  let cloudsMesh: THREE.Mesh | undefined;
  let cloudsNormalUpgrade: NormalUpgrade | undefined;

  if (earthLate && earthDetailTexturePromise) {
    const [nightTex, cloudTex, bumpTex, roughTex, seaWindTex] = await earthDetailTexturePromise;

    const nightGeo = new THREE.SphereGeometry(planet.radiusAU * EARTH_NIGHT_SHELL_SCALE, segments, segments / 2);
    // Bound locally as well as returned: the late-detail wiring below needs the
    // material itself, and the returned handle is optional. Built through the
    // same factory the night SECTORS use, so a tile drawn over the shell is the
    // shell's own program on a sharper map rather than a second version of it —
    // and so the body's air, handed in here, reaches every mesh that draws
    // lights rather than the shell alone.
    const nightMat = createEarthNightShellMaterial(nightTex, fx.air);
    nightMaterial = nightMat;
    nightMesh = new THREE.Mesh(nightGeo, nightMat);
    group.add(nightMesh);
    nightMesh.name = `${planet.name} night`;

    const cloudGeo = new THREE.SphereGeometry(planet.radiusAU * EARTH_CLOUD_SHELL_SCALE, segments, segments / 2);
    const cloudMat = new THREE.MeshStandardMaterial({
      map: cloudTex,
      transparent: true,
      // The deck's alpha is the coverage its own map states, read in the
      // surface augmentation (world/cloudDeck) — clear sky ends up with no
      // deck on it at all. A fraction here would scale that curve down again
      // and put the flat veil back, one factor further along.
      opacity: 1,
      depthWrite: false,
      roughness: 1.0,
      // The relief's depth, authored here rather than where the map lands, so
      // the boot relief and the rung that sharpens it arrive at one depth. A
      // whole-globe deck's height field is a brightness proxy, not measured
      // elevation: at 1 the cloud banks emboss into ridges under a low sun.
      normalScale: new THREE.Vector2(CLOUD_NORMAL_SCALE, CLOUD_NORMAL_SCALE),
      // Lifted clear of the globe's own depth: 10 km of clearance is under one
      // depth step at cruise range, where the near plane is pinned to the ship
      // (world/shellDepthBias states the whole ladder). Without it the globe
      // beats the deck on scattered fragments and punches bare ocean through
      // solid cloud.
      polygonOffset: true,
      polygonOffsetFactor: 0,
      polygonOffsetUnits: -CLOUD_DECK_DEPTH_BIAS_UNITS,
    });
    // Ranked like the globe's map: the deck takes tier arrivals from two
    // directions — its upgrade handle and its late slot — and both have to be
    // able to tell the map construction got from the procedural fallback.
    cloudMat.userData.colorTierRank = initialColorTierRank(cloudTex);
    // The deck shades like the surface under it: the globe's own eclipse
    // casters (which it has never had — a moon's umbra crossed the ground and
    // left the clouds above it in full sun) and the air in front of it.
    //
    // The alpha blend is what makes `x T + S` come out right on two layers, and
    // it only works because this material is NOT premultiplied: the composite is
    // a(T_c C + S_c) + (1-a)(T_g G + S_g), which counts the in-scatter exactly
    // once — the short path on the fraction of the pixel that stops at the deck,
    // the full path on the fraction that reaches the ground. Convert it to
    // premultiplied alpha and the airlight is silently scaled by the cloud
    // fraction. The frame spin is fed per frame beside the mesh's own drift, so
    // the eclipse spot on the deck stays over the one on the ground.
    augmentSurfaceMaterial(cloudMat, 'cloud', ringShadow, sunTan, fx);
    // The 1.2 km cloud field (world/cloudField), in a session that has it
    // (world/cloudFieldSlots, settled before the solar system is built): a
    // define on this deck's program, set before it first compiles.
    enableCloudField(cloudMat);
    cloudsMesh = new THREE.Mesh(cloudGeo, cloudMat);
    group.add(cloudsMesh);
    cloudsMesh.name = `${planet.name} clouds`;
    // The ground under the deck can take its shadows (on unless
    // `?cloudshadows=0`, the CLOUD_SHADOW switch in world/surfaceShading): the
    // globe here, and every sector later cut from it through the fx they
    // share.
    setGroundUnderCloudDeck(mat);
    // ...and the deck itself can be lit as a cloud (on unless
    // `?cloudlight=0`, the CLOUD_LIGHT switch): this deck, never a tool's.
    setPlanetariumCloudDeck(cloudMat);
    // The cloud deck is its own colour map on its own shell, so it carries its
    // own handle: the globe and the clouds sharpen independently.
    const cloudsUpgrade = makeTextureUpgrade('earthClouds', cloudMat);
    if (cloudsUpgrade) textureUpgrades.push(cloudsUpgrade);
    // Cloud relief: a height field derived from the deck's own map, so what
    // lights as a bank of cloud is exactly what draws as one. Durable rather
    // than through a late slot, and with no procedural stand-in — the 'data'
    // fallback is flat mid-grey, which as a tangent normal is the zero vector
    // and normalizes to nothing. The deck stays flat until the real map lands.
    cloudsNormalUpgrade = makeNormalUpgrade('earthCloudsNormal', cloudMat);
    fetchTextureDurably({
      url: resolveTextureUrl(PLANET_TEXTURE_FILES.earthCloudsNormal, '2k'),
      context: { map: 'cloud relief', name: planet.name },
      onLoad: (nrm) => {
        applyTextureDefaults(nrm, 'normal');
        afterDecode(nrm, () => {
          // Through the rank guard, not straight onto the material: a boot map
          // that recovered late would otherwise overwrite (and free) the rung
          // an approach had already installed, and the handle — still
          // reporting it applied — would never fetch it again.
          if (applyNormalTierTexture(cloudMat, nrm, TIER_RANK['2k'])) queueTextureWarm(nrm);
        });
      },
    });

    const earthMat = mesh.material as THREE.MeshStandardMaterial;
    earthMat.bumpMap = bumpTex;
    earthMat.bumpScale = planet.radiusAU * 0.02;
    // Ocean glint: the map drives roughness (ocean glossy, land/ice matte), so a
    // solar specular reads as the sun glint on the seas. Water is a dielectric —
    // keep metalness 0; the gloss alone makes the highlight, and the shading
    // seam draws it as seawater rather than three's 4 % dielectric. The width
    // open water is drawn at is the wind's over it (world/seaWind.ts), read
    // through the shading seam — but only once the map really is a water mask.
    earthMat.roughnessMap = roughTex;
    earthMat.roughness = 1.0;
    earthMat.metalness = 0.0;
    setSurfaceWaterGloss(earthMat, isWaterMask(roughTex));
    earthMat.needsUpdate = true;
    // The wind map, once the sea is confirmed: the map the glint's lobe is
    // read from (world/seaWind.ts), on the shared uniform rather than the
    // material, so the streamed sectors read the same sea.
    installSeaWindArrival(seaWindTex);

    // Detail maps that missed their timeout replace the fallback in place —
    // otherwise Earth keeps flat grey city lights, a blank cloud deck, or a
    // noise-free ocean for the session. This also declares where the night
    // shell keeps its colour map, which the handle below then sharpens.
    wireEarthLateDetail(earthLate, nightMat, cloudMat, earthMat);
    // The night lights climb their own ladder on their own shell, like the
    // cloud deck: 500 m Black Marble where the boot map is 20 km per pixel.
    const nightUpgrade = makeTextureUpgrade('earthNight', nightMat);
    if (nightUpgrade) textureUpgrades.push(nightUpgrade);
  }

  let rings: THREE.Mesh | undefined;
  let ringFx: RingShadingFx | undefined;
  if (ringCfg) {
    const built = createPlanetRings(planet.radiusAU, ringCfg, sunTan, bodyShape(planet.name).flattening);
    rings = built.mesh;
    ringFx = built.fx;
    group.add(rings);
    // Stars skip the dense part of the ring (planets/rings.ts createRingStarStamp).
    const stamp = createRingStarStamp(
      rings.geometry, (rings.material as THREE.MeshStandardMaterial).map, ringCfg.style,
    );
    if (stamp) rings.add(stamp);
  }

  // Every mesh that draws a hard edge at the body's own radius refines
  // together — up close the cloud deck, not the globe, IS Earth's silhouette.
  // The atmosphere shell is left out: it renders soft additive alpha with no
  // edge for a chord to break, so its own segment count never shows.
  const geometryUpgrade = makeGeometryUpgrade([
    { mesh, radiusAU: planet.radiusAU },
    ...(nightMesh ? [{ mesh: nightMesh, radiusAU: planet.radiusAU * EARTH_NIGHT_SHELL_SCALE }] : []),
    ...(cloudsMesh ? [{ mesh: cloudsMesh, radiusAU: planet.radiusAU * EARTH_CLOUD_SHELL_SCALE }] : []),
  ]);

  return {
    group, mesh, data: planet, rings, ringFx, atmosphere, nightMesh, nightMaterial,
    nightRadiusAU: nightMesh ? planet.radiusAU * EARTH_NIGHT_SHELL_SCALE : undefined,
    cloudsMesh, fx, textureUpgrades,
    // One relief rung per body: Earth's is its cloud deck's, Mars's is its
    // surface's. No body has both.
    normalUpgrade: cloudsNormalUpgrade ?? surfaceNormalUpgrade,
    geometryUpgrade,
  };
}

export function createPlanetariumSun(useBloom = true): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Sun';

  // HDR white-light photosphere. The shader's object-space granulation is
  // seamless at the poles and longitude wrap; exposure decides how much of
  // that detail survives when the camera points at the star.
  // 128×64 segments: the cruise governor parks the camera at 1.2 photosphere
  // radii, where a 64-segment silhouette shows visible polygon chords. The Sun
  // carries no geometry upgrade beyond that — its limb is never a hard edge to
  // break into chords, being drawn under an additive corona and glare stack
  // that washes the photosphere boundary out at exactly the framings where a
  // planet's chords would start to read.
  const geo = new THREE.SphereGeometry(SUN_DATA.radiusAU, 128, 64);
  const sunMat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      uAtmosphereMix: { value: 0 },
      uAtmosphereColor: { value: new THREE.Color(...SUN_ATMOSPHERE_TINT_RGB) },
      // Submersion fade for the interior fog (1 outside; the controller drives
      // it from depth below the photosphere).
      uInteriorFade: { value: 1 },
      // Proximity whiteout (0 far, 1 = full-frame saturated white); the
      // controller drives it from distance outside and submersion inside.
      uWhiteout: { value: 0 },
    },
    vertexShader: sunPhotosphereVertexShader,
    fragmentShader: sunPhotosphereFragmentShader,
  });

  const mesh = new THREE.Mesh(geo, sunMat);
  mesh.name = 'SunCore';
  group.add(mesh);

  // Interior fog shell: the same sphere drawn back-face-only, visible only
  // while the camera is below the photosphere (the controller toggles it).
  // A separate mesh — not DoubleSide on the main material — because at 1 AU
  // the whole Sun spans less than one depth-buffer step, so exterior back
  // fragments could patchily win over the granulation; this shell simply never
  // rasterizes outside. Sharing the uniforms object keeps its time/fade in
  // sync with the main material for free. Its depth write is what keeps the
  // starfield from showing through a star's core.
  const interiorMat = new THREE.ShaderMaterial({
    uniforms: sunMat.uniforms,
    defines: { SUN_INTERIOR: 1 },
    vertexShader: sunPhotosphereVertexShader,
    fragmentShader: sunPhotosphereFragmentShader,
    side: THREE.BackSide,
  });
  const interior = new THREE.Mesh(geo, interiorMat);
  interior.name = 'Sun interior';
  interior.visible = false;
  group.add(interior);

  const prominenceMat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      uCloseVisibility: { value: 0 },
    },
    vertexShader: sunProminenceVertexShader,
    fragmentShader: sunProminenceFragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const prominences = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_DATA.radiusAU * 1.065, 96, 48),
    prominenceMat,
  );
  prominences.name = 'Sun chromosphere';
  prominences.renderOrder = 7;
  group.add(prominences);

  // One analytic point-spread profile replaces two baked canvas gradients.
  // Its quad covers the source pixels the controller hands it; the controller
  // supplies the visible photosphere fraction so occultations affect glare
  // and exposure together.
  const glareExtent = SUN_GLARE_EXTENT_SOLAR_RADII;
  const glareMat = new THREE.ShaderMaterial({
    uniforms: {
      uExtent: { value: glareExtent },
      uVisibleFraction: { value: 1 },
      // Independent foreground transmission for the player ship. Celestial
      // visibility keeps owning eclipse/corona state; this factor only removes
      // direct camera-optics light whose source rays the nearby hull blocks.
      uShipSunVisibility: { value: 1 },
      uGlareStrength: { value: useBloom ? 1.05 : 1.35 },
      uPointLike: { value: 0 },
      uEclipseLike: { value: 0 },
      uOccluderRadii: { value: 1 },
      uOccluderShade: { value: 0 },
      uOccluderOffsetSr: { value: new THREE.Vector2() },
      // Exposed-crescent centroid (on the sky frame, in the glare's
      // solar-radius unit) and authored diamond-ring strength; both 0 unless an
      // occluder is on the disc, so an un-occluded Sun draws with neither term.
      uGlareCentroidSr: { value: new THREE.Vector2() },
      uDiamondOccluderSr: { value: new THREE.Vector2() },
      uBeadCarveDepth: { value: 0 },
      uDiamondRing: { value: 0 },
      // Screen angle of the Sun's rotation axis and how much the corona's
      // shape should lean on it; driven per frame from the IAU pole.
      uSunPoleScreenAngle: { value: 0 },
      uSunPoleAnisotropy: { value: 0 },
      // Contact chromosphere on each limb, on their own wall-time envelopes.
      uChromoAnti: { value: 0 },
      uChromoToward: { value: 0 },
      uExposureScale: { value: 1 },
      uEmergenceFlash: { value: 0 },
      uAtmosphereMix: { value: 0 },
      uAtmosphereColor: { value: new THREE.Color(...SUN_ATMOSPHERE_TINT_RGB) },
      uViewportHeight: { value: Math.max(window.innerHeight, 1) },
      ...createLensShaderUniforms(),
      // The glare's two frames (sunGlareFragmentShader), driven per frame by
      // the controller. The sky frame: the Sun's camera-space direction, the
      // tangent basis its gnomonic coordinates are measured on, and tan of its
      // solar-radius unit. The image-plane frame: the Sun's and the light
      // centre's positions in CSS px of the displayed frame, the drawn
      // support's half-size about the Sun, solar radii per output px, how far
      // the glint floor owns the physical PSF, and the source-NDC rectangle
      // the quad covers.
      uSunDir: { value: new THREE.Vector3(0, 0, -1) },
      uSunTangentU: { value: new THREE.Vector3(1, 0, 0) },
      uSunTangentV: { value: new THREE.Vector3(0, 1, 0) },
      uSunTanRad: { value: 1 },
      uSunOutPx: { value: new THREE.Vector2() },
      uLightOutPx: { value: new THREE.Vector2() },
      uDrawnHalfPx: { value: 0 },
      uSrPerPx: { value: 1 },
      uFloorMix: { value: 0 },
      uQuadRect: { value: new THREE.Vector4(-1, -1, 1, 1) },
      // Wide veiling-glare wash. uVeilStrength is its peak HDR contribution at
      // frame centre; uVeilWarmth mixes a whisper of warmth into the outer fade.
      // uVeilAmt (occlusion x distance-falloff x huge-disc cutoff) is driven
      // per frame, and the support the wash needs goes into uDrawnHalfPx.
      uVeilStrength: { value: SUN_VEIL_STRENGTH },
      uVeilWarmth: { value: 0.12 },
      uVeilAmt: { value: 0 },
      // Veil diffraction-arm decay lengths (CSS px) and coefficient, driven
      // per frame. The controller hands a coefficient of zero (the cross is a
      // camera's signature; the Sun here is an eye's) and sizes the support
      // to the same decay lengths.
      uArmDecayPx: { value: 0 },
      uArmDecayYPx: { value: 0 },
      uArmCoeff: { value: 0 },
    },
    vertexShader: sunGlareVertexShader,
    fragmentShader: sunGlareFragmentShader,
    transparent: true,
    depthWrite: false,
    // Screen-space camera glare, not a scene object: it must not be z-cut by
    // an occluding limb. Occultation energy arrives through uVisibleFraction,
    // which the controller derives from the same bodies the depth test saw.
    depthTest: false,
    blending: THREE.AdditiveBlending,
    premultipliedAlpha: true,
    side: THREE.DoubleSide,
  });
  // A unit quad the vertex shader places in clip space at the source
  // rectangle the controller hands it (uQuadRect); the mesh's own transform
  // never reaches the GPU, so its bounds mean nothing to culling.
  const glare = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glareMat);
  glare.name = 'Sun glare';
  // After every scene layer, the ground under a site included: the glare is
  // the eye's, so a Sun on the horizon veils the ground below it too.
  glare.renderOrder = SITE_GROUND_RENDER_ORDER + 1;
  glare.frustumCulled = false;
  // The glint floor: the glare's minimum half-size in output px, so an
  // outer-system Sun whose disc is a few pixels or less keeps an optical
  // point. The
  // values are the 18 and 22 source px the floor was tuned at, in the output
  // px the 16:9 centre magnification (1.4266) made of them, so the reference
  // look is what every frame shape now draws. Read by the controller, which
  // scales it with distance and floors the glare's solar-radius unit to it.
  glareMat.userData.glintFloorPx = useBloom ? 25.7 : 31.4;
  group.add(glare);

  // Three tiny clip-space quads make one restrained optical ghost train. They
  // share a draw call and never touch a full-screen buffer; the controller
  // supplies the Sun's NDC position and fades them outside camera-like scales.
  const ghostPositions: number[] = [];
  const ghostFactors: number[] = [];
  const ghostSizes: number[] = [];
  const ghostTints: number[] = [];
  const corners = [
    -1, -1, 1, -1, 1, 1,
    -1, -1, 1, 1, -1, 1,
  ];
  const ghosts = [
    { factor: -0.28, sizePx: 24, tint: 0 },
    { factor: -0.62, sizePx: 16, tint: 1 },
    { factor: 0.22, sizePx: 11, tint: 2 },
  ];
  for (const ghost of ghosts) {
    for (let i = 0; i < corners.length; i += 2) {
      ghostPositions.push(corners[i], corners[i + 1], 0);
      ghostFactors.push(ghost.factor);
      ghostSizes.push(ghost.sizePx);
      ghostTints.push(ghost.tint);
    }
  }
  const ghostGeo = new THREE.BufferGeometry();
  ghostGeo.setAttribute('position', new THREE.Float32BufferAttribute(ghostPositions, 3));
  ghostGeo.setAttribute('aGhostFactor', new THREE.Float32BufferAttribute(ghostFactors, 1));
  ghostGeo.setAttribute('aGhostSizePx', new THREE.Float32BufferAttribute(ghostSizes, 1));
  ghostGeo.setAttribute('aGhostTint', new THREE.Float32BufferAttribute(ghostTints, 1));
  const ghostMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunNdc: { value: new THREE.Vector2() },
      uViewportPx: { value: new THREE.Vector2(Math.max(window.innerWidth, 1), Math.max(window.innerHeight, 1)) },
      uGhostStrength: { value: 0 },
      uExposureScale: { value: 1 },
      uEmergenceFlash: { value: 0 },
      uAtmosphereMix: { value: 0 },
      uAtmosphereColor: { value: new THREE.Color(...SUN_ATMOSPHERE_TINT_RGB) },
      ...createLensShaderUniforms(),
    },
    vertexShader: sunLensGhostVertexShader,
    fragmentShader: sunLensGhostFragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    premultipliedAlpha: true,
  });
  const lensGhosts = new THREE.Mesh(ghostGeo, ghostMat);
  lensGhosts.name = 'Sun lens ghosts';
  lensGhosts.renderOrder = SITE_GROUND_RENDER_ORDER + 2;
  lensGhosts.frustumCulled = false;
  group.add(lensGhosts);

  const light = new THREE.PointLight(SUN_LIGHT_COLOR, SUN_LIGHT_INTENSITY, 0, SUN_LIGHT_DECAY);
  group.add(light);

  group.userData.sunMaterial = sunMat;
  group.userData.sunInteriorMesh = interior;
  group.userData.sunProminenceMaterial = prominenceMat;
  group.userData.sunGlareMaterial = glareMat;
  group.userData.sunGlareMesh = glare;
  group.userData.sunLensGhostMaterial = ghostMat;
  return group;
}

// Sun halo tiers: per-sprite scale (× photosphere radius) and opacity. With
// bloom the pass supplies the near-Sun spread, so the sprites stay tight and
// lean; without it they hold more of the glow themselves. The tier is baked
// from the hardware bloom capability at construction and re-applied when a dev
// bloom toggle flips at runtime, so a toggled state matches the real build.
const SUN_GLOW_TIERS = {
  bloom: { innerScale: 2.6, innerOpacity: 0.7, outerScale: 4.5, outerOpacity: 0.30 },
  noBloom: { innerScale: 3.8, innerOpacity: 0.8, outerScale: 6.5, outerOpacity: 0.42 },
} as const;

/**
 * Apply a Sun halo tier to a group built by createPlanetariumSun, using the
 * inner/outer glow sprite refs stashed in its userData.
 */
export function applySunGlowTier(sunGroup: THREE.Group, useBloom: boolean): void {
  const inner = sunGroup.userData.sunGlowInner as THREE.Sprite | undefined;
  const outer = sunGroup.userData.sunGlowOuter as THREE.Sprite | undefined;
  const tier = useBloom ? SUN_GLOW_TIERS.bloom : SUN_GLOW_TIERS.noBloom;
  if (inner) {
    inner.scale.setScalar(SUN_DATA.radiusAU * tier.innerScale * 2);
    (inner.material as THREE.SpriteMaterial).opacity = tier.innerOpacity;
  }
  if (outer) {
    outer.scale.setScalar(SUN_DATA.radiusAU * tier.outerScale * 2);
    (outer.material as THREE.SpriteMaterial).opacity = tier.outerOpacity;
  }
}

// ---- Moon meshes ----

import { type MoonData, getMoonsByPlanet } from './planets/moonData';
import {
  archetypeCode,
  classifyMoonArchetype,
  craterHeight,
  craterOuterTexels,
  craterRay,
  craterReach,
  CRATER_WARP,
  createTerrainRowSampler,
  generateCraters,
  hashString,
  moonSurfaceLook,
  moonTextureSize,
  poleFade,
  seededRng,
  terrainGrain,
} from './world/proceduralMoon';

export interface MoonMesh {
  mesh: THREE.Mesh;
  data: MoonData;
  /** Procedural surface textures generated yet? Painted lazily (MoonPainter);
   *  a moon is never made visible before this is true. */
  painted: boolean;
  fx?: SurfaceShadingFx;
  /** Colour-map ladder streamed in on close approach — one entry for a
   *  photo-textured moon with higher tiers on disk, empty for every other. */
  textureUpgrades: TextureUpgrade[];
  /** Close-approach relief tier, for the moons whose measured normal map
   *  ships one (the Moon). Undefined when no tier exists on disk or the
   *  device can't hold it. */
  normalUpgrade?: NormalUpgrade;
  /** Silhouette detail, rebuilt on close approach. Every moon carries one:
   *  the Observatory frames even a tiny moon to a fixed screen fraction, so
   *  size at boot says nothing about the silhouette it will be asked to
   *  draw. */
  geometryUpgrade: GeometryUpgrade;
  /** The moon's shape when it is not drawn round (world/moonShape), else
   *  null. Attached at creation, where nothing is built from it: the first
   *  shaped mesh is built at the paint (`shapeMoonGeometry`), and every fine
   *  sphere through the geometryUpgrade, whose entry carries the same shape. */
  shape: MoonShape | null;
  /** Per-frame moon-dot cache (updateMoonPositions → updateMoonDotsForCamera):
   *  the sun-visible fraction from this frame's eclipse shading, and the dot's
   *  final screen alpha / size that the label pass reads for its sub-pixel
   *  gating and offset. Transient — meaningful only for a shown moon. */
  dotSunVisibleFraction?: number;
  dotScreenAlpha?: number;
  /** The same dot alpha and point size computed with illumination forced full
   *  (phase and eclipse shading both 1). Every other fade — parent-dominance
   *  gate, system edge, disc handoff, light-grasp knee — composes into them
   *  identically, so they differ from the real pair by illumination alone: the
   *  label pass names a moon by what it would show fully lit, yet a name still
   *  dies where the system stops being shown.
   *
   *  The label contest bids alpha × size, and that bid must not move with the
   *  terminator, or the contest simply hands the flicker to whichever neighbour
   *  loses the slot. So BOTH factors of a dark moon's bid come from the lit
   *  twin. The alpha alone is not enough: an unlit dot's apparent magnitude is
   *  +Infinity, which clamps the star mapping's point size to its floor, so a
   *  dark moon bidding its real size still sinks by several times.
   *
   *  Zeroed with dotScreenAlpha whenever the dot is hidden. */
  dotLitScreenAlpha?: number;
  dotLitScreenSizePx?: number;
  dotScreenSizePx?: number;
  /** Per-frame effective-radius screen projection, shared by the dot,
   *  occlusion-disc, label and pick passes (same centre, same rendered-size
   *  radius, same camera — whichever runs first this frame measures, the rest
   *  reuse). `frame` is PlanetariumMode's frameStamp; the centre fields
   *  (x/y/ndcZ) are radius-independent by the projection's pinned invariant.
   *  Allocated once per moon, transient like the dot cache above. */
  effProj?: {
    frame: number; x: number; y: number; ndcZ: number;
    radiusPx: number; footprintX: number; footprintY: number;
  };
  /** Whether the label pass actually drew this moon's name last frame. The pick
   *  list is built before the labels are placed, so it reads a one-frame-old
   *  answer — imperceptible at label timescales, and it keeps the rule exact: a
   *  moon dark enough to have no dot is aimable only where you can read it. */
  labelDisplayed?: boolean;
  /** Sticky `.unlit` style bit across frames (the hysteresis band lives in
   *  MOON_LABEL_PLACEMENT_PARAMS), so the dark style cannot pulse with a dot
   *  flickering across a single threshold. */
  labelUnlit?: boolean;
  /** Applied-shading limiter state (world/shadeSmoothing): the smoothed
   *  sun-visible fraction actually shown, its wall-clock stamp, and whether the
   *  blood-moon tint is held while the smoothed value is still under the red
   *  floor. Transient presentation state — the astronomy stays raw. */
  shadeSmoothed?: number;
  shadeStampMs?: number;
  shadeUmbraSticky?: boolean;
}

/**
 * Generate a moon's procedural colour + bump textures synchronously, without
 * building any mesh or material — the exact palette/noise/crater pipeline the
 * lazy painter uses. Exported so the volume-compare mode can grab a procedural
 * moon's colour map directly; constructing a moon mesh for its material instead
 * would race ~60 async photo loads against disposed materials. The caller owns
 * both returned textures and disposes them itself.
 */
export function createMoonTextures(
  color: number,
  name: string,
  radiusKm: number,
  options: { photoBacked?: boolean } = {},
): { colorTex: THREE.Texture; bumpTex: THREE.Texture } {
  const { width: textureWidth, height: textureHeight } = moonTextureSize(radiusKm);
  const seed = hashString(name);
  const rng = seededRng(seed);

  // Palette + crater field (shared with the GPU texturer via proceduralMoon, so
  // both paths paint the same moon).
  const flags = classifyMoonArchetype(color);
  const look = moonSurfaceLook(color, flags);
  const craters = generateCraters(rng, textureWidth, textureHeight, archetypeCode(flags));
  // A moon already wearing a photographed map takes only fine surface texture
  // into its bump: invented landforms embossed under a real mosaic read as
  // craters that are not there, worst of all at a low sun.
  const photoBacked = options.photoBacked === true;

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = textureWidth;
  colorCanvas.height = textureHeight;
  const ctx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = textureWidth;
  bumpCanvas.height = textureHeight;
  const bCtx = bumpCanvas.getContext('2d')!;

  const colorData = ctx.createImageData(textureWidth, textureHeight);
  const bumpData = bCtx.createImageData(textureWidth, textureHeight);
  const colorPixels = colorData.data;
  const bumpPixels = bumpData.data;

  // The palette as byte spans: the field mixes low -> high, so a crater's
  // relief converts to a colour delta by the same span and can be added to the
  // finished bytes in the second pass instead of re-running the mix.
  const lowR = look.low[0] * 255;
  const lowG = look.low[1] * 255;
  const lowB = look.low[2] * 255;
  const spanR = look.high[0] * 255 - lowR;
  const spanG = look.high[1] * 255 - lowG;
  const spanB = look.high[2] * 255 - lowB;

  // The image buffers are Uint8ClampedArray, so writes clamp to 0–255 and round
  // on assignment. The sampler hoists the lattice hashes out of the pixel loop,
  // leaving one hash per texel (the grain) and arithmetic.
  const sampler = createTerrainRowSampler(textureWidth, seed);
  // Kept for the crater pass: the same field warps every crater's outline, so
  // rims come out irregular instead of stamped.
  const fieldBuf = new Float32Array(textureWidth * textureHeight);
  for (let y = 0; y < textureHeight; y++) {
    const ny = y / textureHeight;
    const rowBase = y * textureWidth;
    const fade = poleFade(ny);
    sampler.beginRow(ny);
    for (let x = 0; x < textureWidth; x++) {
      const idx = (rowBase + x) * 4;
      const shade = sampler.sample(x);
      const grain = (terrainGrain(x, y, seed) - 0.5) * look.grain;
      const field = 0.5 + (shade - 0.5 + grain) * fade;
      fieldBuf[rowBase + x] = field;

      colorPixels[idx] = lowR + spanR * field;
      colorPixels[idx + 1] = lowG + spanG * field;
      colorPixels[idx + 2] = lowB + spanB * field;
      colorPixels[idx + 3] = 255;

      const height = (photoBacked
        ? 0.5 + ((sampler.fine() - 0.5) * 0.6 + grain) * fade
        : field) * 255;
      bumpPixels[idx] = height;
      bumpPixels[idx + 1] = height;
      bumpPixels[idx + 2] = height;
      bumpPixels[idx + 3] = 255;
    }
  }

  // Craters, over the finished surface. Distance is measured along the SURFACE
  // — a texel's x step shrinks with cos(latitude) — so a crater stays round
  // instead of smearing into a band the nearer it is drawn to a pole, and the
  // row's x span widens to match. Rows past a pole are dropped rather than
  // clamped: a crater must not pile up along the last row.
  for (const c of craters) {
    const reach = craterReach(c.rays);
    const outer = craterOuterTexels(c.cr, c.rays);
    const dyMax = Math.ceil(outer);
    for (let dy = -dyMax; dy <= dyMax; dy++) {
      const py = c.cy + dy;
      if (py < 0 || py >= textureHeight) continue;
      const cosLat = Math.max(Math.sin((py / textureHeight) * Math.PI), 1e-3);
      // Column count, capped at the whole row: near a pole a crater's x extent
      // exceeds the map's width, and each texel must be touched exactly once.
      const span = Math.min(2 * Math.ceil(outer / cosLat) + 1, textureWidth);
      const half = span >> 1;
      const rowBase = py * textureWidth;
      for (let k = 0; k < span; k++) {
        const dx = k - half;
        const sx = dx * cosLat;
        const px = ((c.cx + dx) % textureWidth + textureWidth) % textureWidth;
        const warp = 1 + CRATER_WARP * (fieldBuf[rowBase + px] - 0.5);
        const t = (Math.sqrt(sx * sx + dy * dy) / c.cr) * warp;
        if (t >= reach) continue;
        const relief = craterHeight(c, t);
        const ray = c.rays > 0 && t >= 1 ? craterRay(c, t, Math.atan2(dy, sx)) : 0;
        const dColor = look.craterColor * relief + look.ray * ray;
        const idx = (rowBase + px) * 4;
        colorPixels[idx] = colorPixels[idx] + spanR * dColor;
        colorPixels[idx + 1] = colorPixels[idx + 1] + spanG * dColor;
        colorPixels[idx + 2] = colorPixels[idx + 2] + spanB * dColor;
        if (photoBacked) continue;
        const dBump = look.craterRelief * relief * 255;
        bumpPixels[idx] = bumpPixels[idx] + dBump;
        bumpPixels[idx + 1] = bumpPixels[idx];
        bumpPixels[idx + 2] = bumpPixels[idx];
      }
    }
  }

  ctx.putImageData(colorData, 0, 0);
  bCtx.putImageData(bumpData, 0, 0);

  const colorTex = new THREE.CanvasTexture(colorCanvas);
  applyTextureDefaults(colorTex, 'color');
  const bumpTex = new THREE.CanvasTexture(bumpCanvas);
  applyTextureDefaults(bumpTex, 'data');
  // Invented relief, and it says so: the close-range detail term draws its own
  // surface only where nothing measured is bound, and reads this mark to tell a
  // painted crater field from a body's real one.
  bumpTex.userData.proceduralRelief = true;
  return { colorTex, bumpTex };
}

/**
 * Generate and attach a moon's procedural surface textures. Idempotent — the
 * lazy painter and the visibility gate both call this and may reach the same
 * moon more than once. If the real photo already streamed in (photoLoaded),
 * only the bump is applied; the procedural colour is the floor that shows
 * until/unless a photo wins, so a moon whose JPG fails stays textured, not grey.
 */
export function paintMoonTextures(moon: MoonMesh): void {
  if (moon.painted) return;
  const mat = moon.mesh.material as THREE.MeshStandardMaterial;
  const { colorTex, bumpTex } = createMoonTextures(
    moon.data.color, moon.data.name, moon.data.radiusKm,
    { photoBacked: mat.userData.photoLoaded === true },
  );
  // A real measured normal map (e.g. the Moon's LOLA relief) supersedes the
  // procedural bump — don't stack both.
  if (mat.userData.hasRealNormal) {
    bumpTex.dispose();
  } else {
    mat.bumpMap = bumpTex;
    mat.bumpScale = Math.max(moon.data.radiusAU * 0.15, 0.0000005);
  }
  if (mat.userData.photoLoaded) {
    colorTex.dispose();
  } else {
    mat.map = colorTex;
    // The placeholder tint goes; the body's albedo grade (its own colour
    // over a map authored brighter than its albedo) stays.
    restoreAlbedoGrade(mat);
    // Painted noise, not a photograph: no smooth filter until the photo wins.
    setColorMapIsPhoto(mat, false);
  }
  mat.needsUpdate = true;
  moon.painted = true;
}

/**
 * A shaped moon's first mesh (world/moonShape), built at the paint in place of
 * the plain sphere the moon was created with, and before the paint itself, so
 * the moon is never shown round and then bent. Every moon's mesh is made at
 * boot; building the shape there would be paid by every system at once, and
 * at the paint it is paid in the background drain or under the arrival veil,
 * like the texture.
 *
 * Idempotent, and it never replaces anything finer: it does nothing for a
 * moon drawn round, for one already wearing its shape, or for one whose fine
 * sphere has been swapped in (the swap built that sphere shaped, and is
 * one-way). A repaint after a lost context runs this again and leaves the
 * geometry alone.
 *
 * Built at `shapedFirstSegments`, finer than a round moon's 48, so the tips
 * show no more facets than a round moon's limb. Should the build throw, the
 * moon is drawn round for the session (its shape dropped from every builder)
 * rather than left unpainted and hidden. Returns whether it built a mesh.
 */
export function shapeMoonGeometry(moon: MoonMesh): boolean {
  const shape = moon.shape;
  if (!shape || moon.geometryUpgrade.applied) return false;
  const mesh = moon.mesh;
  if (mesh.geometry.userData.moonShape === shape.key) return false;
  let geometry: THREE.SphereGeometry;
  try {
    const segments = shapedFirstSegments(shape);
    geometry = sphereFromArrays(buildFineSphereArrays(
      moon.data.radiusAU, segments, segments / 2, undefined, shape,
    )).geometry;
  } catch (err) {
    debugWarn(`${moon.data.name} drawn round: its shape failed to build`, { err: String(err) });
    moon.shape = null;
    for (const sphere of moon.geometryUpgrade.spheres) sphere.shape = null;
    moon.geometryUpgrade.prebuilt.length = 0;
    moon.geometryUpgrade.inflight.length = 0;
    return false;
  }
  const previous = mesh.geometry;
  mesh.geometry = markShaped(geometry, shape);
  previous.dispose();
  // The true-size ratio is worked out from the shape the first time it is
  // asked, about a millisecond on code not yet optimised. Asked here, it is
  // paid with the shape, before the moon can be shown, rather than on the
  // first frame that sizes it.
  moonShapeLongRatio(shape);
  return true;
}

// Moons with a real measured elevation-derived normal map (linear data map,
// keyed into PLANET_TEXTURE_FILES). Only Earth's Moon today (LOLA via gen-maps);
// others fall back to the procedural bump. Exported beside PLANET_NORMAL_KEYS,
// for the Look-inside studio's skin.
export const MOON_NORMAL_KEYS: Record<string, string> = {
  Moon: 'moonNormal',
};


/**
 * Create moon meshes for a planet. Moons orbit at their real orbital radius
 * (in AU). The surface texture is NOT generated here — it's painted lazily
 * (paintMoonTextures / MoonPainter) so first load isn't blocked on ~65 canvas
 * generations; meshes start with a flat placeholder material.
 */
export function createMoonMeshes(planetName: string): MoonMesh[] {
  const moons = getMoonsByPlanet(planetName);
  const result: MoonMesh[] = [];

  for (const moonData of moons) {
    // Observatory frames every moon to a fixed screen fraction regardless of
    // size, so even tiny moons need a smooth limb up close — the old 16/24
    // segment tiers faceted visibly. Floor at 48 (cheap: ~2k tris); big moons 64.
    // Boot detail only: a moon the player observes rebuilds finer through its
    // geometryUpgrade, whatever bucket its radius put it in here.
    const segments = moonData.radiusKm > 1000 ? 64 : 48;
    const geo = new THREE.SphereGeometry(moonData.radiusAU, segments, segments / 2);

    // Flat placeholder. A moon is never made visible before it's painted (the
    // gate in updateMoonPositions), so this colour is a safety floor, not a
    // state the player normally sees.
    const archetype = moonArchetype(moonData);
    const mat = new THREE.MeshStandardMaterial({
      color: moonData.color,
      // Both are matte, and ice only a little less so than rock. An icy moon is
      // not a mirror: what covers Callisto, Ganymede, Rhea and the rest is a
      // cratered, dust-gardened regolith, and no airless body in the system
      // shows a specular glint — the one real specular reflection ever observed
      // out there is off Titan's lakes. Drawn as a low-roughness dielectric the
      // mirror point runs 71 times the diffuse at 70 degrees of incidence and
      // 578 times at 80, which clips to white and blooms: a searchlight on the
      // ground wherever the Sun happens to reflect. At 0.85 that peak is nine
      // times the diffuse at 80 degrees — a sheen on the terminator, which is
      // as far as ice should go. Neither is metallic.
      roughness: archetype === 'icy' ? 0.85 : 0.9,
      metalness: 0,
    });
    const fx = augmentSurfaceMaterial(
      mat, archetype, undefined, 0, undefined, undefined, moonData.name,
    );
    // The body's albedo grade is recorded now and applied once the real map
    // replaces the placeholder tint (restoreAlbedoGrade at the paint).
    applyAlbedoGrade(mat, moonData.name, false);
    // The Night sides lift, as on the planets: the shared object, before the
    // first compile.
    fx.uNightLift = nightLiftUniform;
    setSurfaceCraterShare(mat, synthCraterShare(moonData.name, archetype));

    // Real elevation-derived normal map (linear), where one exists. The flag
    // goes up with the request, not with the arrival, so the lazy painter never
    // spends a bump on a moon that has measured relief coming; the moon reads
    // smooth until that relief lands (a local file, so normally the same beat
    // it is painted — an outage is what stretches it).
    const normalKey = MOON_NORMAL_KEYS[moonData.name];
    if (normalKey) {
      mat.userData.hasRealNormal = true;
      const normalUrl = resolveTextureUrl(PLANET_TEXTURE_FILES[normalKey], '2k');
      fetchTextureDurably({
        url: normalUrl,
        context: { map: 'moon normal', name: moonData.name },
        onLoad: (tex) => {
          applyTextureDefaults(tex, 'normal');
          // Decode off-thread before assigning (the moon simply keeps drawing
          // smooth until the normal is cheap to draw); warm the upload only
          // when the player is landed in this system. Rank-guarded: on a bad
          // link this durable boot fetch can land AFTER the close-approach
          // relief tier, and must not downgrade it.
          afterDecode(tex, () => {
            if (applyNormalTierTexture(mat, tex, TIER_RANK['2k']) && warmEligibleMoonParents.has(planetName)) {
              queueTextureWarm(tex);
            }
          });
        },
      });
    }

    // The colour ladder's handle, built before the question below because its
    // ceiling — part of the sharpest map this device can reach for the body —
    // is part of the answer, as is the measured-relief flag above.
    const photoUpgrade = makeTextureUpgrade(moonData.textureKey, mat);
    if (wearsGroundField(
      moonData.name, moonData.textureKey, archetype, surfaceReliefKind(mat),
      moonData.textureKey ? sharpestReachableMapWidth(moonData.textureKey, photoUpgrade) : 0,
    )) {
      setSurfaceGroundField(mat, true);
    }
    // The rule only: a moon starts on a flat placeholder and is painted before
    // its photograph lands, and the filter comes on with the photograph
    // (the ladder's swap, world/mapSmooth).
    setSurfaceMapSmooth(mat, smoothsMagnifiedMap(moonData.name, moonData.textureKey, archetype));

    // Photo-textured moons (Moon, Io, …) stream their real image; on arrival it
    // replaces the procedural colour through the same rank swap the 4K upgrade
    // uses, whether that arrival is at boot or minutes later. Until then the
    // painted texture is what shows — a failed fetch never puts grey on a moon.
    // photoLoaded tells the painter not to clobber a photo that already won.
    const photoFile = moonData.textureKey ? PLANET_TEXTURE_FILES[moonData.textureKey] : undefined;
    const photoUrl = photoFile ? resolveTextureUrl(photoFile, '2k') : undefined;
    if (photoUrl) {
      fetchTextureDurably({
        url: photoUrl,
        context: { map: 'moon photo', name: moonData.name },
        onLoad: (tex) => {
          applyTextureDefaults(tex, 'color');
          // Before anything uploads it (world/mapSmooth globeColorWrap).
          globeColorWrapFor(tex, mat);
          // Decode off-thread before the rank swap — the procedural colour
          // stays until the photo is cheap to draw, so the swap can't freeze
          // a frame on a synchronous JPEG decode.
          afterDecode(tex, () => {
            mat.userData.photoLoaded = true;
            // Boot-tier rank: a later tier upgrade supersedes this, and a tier
            // that already won can't be downgraded by a late-arriving boot map.
            if (applyColorTierTexture(mat, tex, TIER_RANK['2k']) && warmEligibleMoonParents.has(planetName)) {
              queueTextureWarm(tex);
            }
          });
        },
      });
    }

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = moonData.name;
    mesh.visible = false; // hidden until painted and the player is close

    // A moon that is not round keeps its shape beside its mesh; nothing is
    // built from it until the paint (shapeMoonGeometry).
    const shape = moonShapeFor(moonData.name);
    result.push({
      mesh,
      data: moonData,
      painted: false,
      fx,
      textureUpgrades: photoUpgrade ? [photoUpgrade] : [],
      normalUpgrade: makeNormalUpgrade(normalKey, mat),
      geometryUpgrade: makeGeometryUpgrade([{ mesh, radiusAU: moonData.radiusAU, shape }]),
      shape,
    });
  }

  return result;
}

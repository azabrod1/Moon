/**
 * Pure math for cruise approaches and arrivals near bodies — moons, planets,
 * and the Sun. The planet throttle knows nothing smaller than a system —
 * deep inside one it still allows the in-system speed setting (~25,000 km/s
 * by default), which crosses a body standoff in about a second. These
 * functions give every body its own approach AND departure dynamics — both
 * tied to distance, so arrivals glide and departures pull away instead of
 * detonating off a time ramp — and every teleportable body its arrival
 * pose: one arrival law for planets and moons (authored past-the-limb pass,
 * lane-scored drop so no bystander body ever owns the arrival's speed cap,
 * one-shot aim lead so the pass geometry survives the target's own orbital
 * motion) in two pose builders that share their standoff, their scoring and
 * their aim helpers but not their candidate search — the planet path fans
 * azimuth and elevation around the sun line, never past a right angle off
 * it, filters the fan against the rings, and where no lane is clean ships
 * one whose approach no moon brakes, the most lit of those that crawl least
 * once the pass is over; the moon path tries the sun side and falls back to
 * the outward radial. Unifying the two searches would reorder the
 * candidates, which is a different pose, so the law is what is shared and
 * the search is not. Plus the legacy "postcard" framing kept verbatim for
 * authored scenes (tutorial, historic journeys, the dev screenshot bridge).
 * Alongside them, the shell-contact park and the moving-body speed credit
 * make flying into a body's keep-out shell a stop rather than a reversal or
 * a trap: the heading is never touched, a ship thrusting into the shell
 * holds station on it, and only an unresisting hull is walked off by the
 * shell's own advance. And the post-pass hold keeps a completed fly-by's
 * destination framed on the way out instead of ending the trip on the sky
 * past it.
 * PlanetariumMode feeds live positions and applies the results.
 */
import * as THREE from 'three';
import { smoothstepUnclamped } from '../shared/math/smoothstep';
import { KM_PER_AU } from '../astronomy/constants';
import { DEG2RAD } from '../shared/math/angles';
import { SHIP_CLEARANCE_AU, CRUISE_CAM_DIST_AU } from './cruiseView';
import { FLIGHT_UP_SCENE } from './flightFrame';

/** Approach dynamics, every body class: distance to the surface e-folds every
 *  1/K seconds, so Ganymede, Deimos, and Jupiter all get the same subjective
 *  ease-in regardless of scale — 4 s reads as a brisk glide. The collision
 *  sweep, not this cap, is what prevents impact. (A per-class dial stays a
 *  one-line change if flying QA ever wants a gentler planet feel.) */
export const BODY_APPROACH_K_PER_S = 1 / 4;

/** The Sun has no collision shell, so the governed glide is the only brake
 *  before the corona; govern against an effective surface above the
 *  photosphere so the glide asymptotes short of it. */
export const SUN_APPROACH_SURFACE_RADII = 1.2;

/** The governor never caps below ~2 km/s — you can always creep closer; the
 *  collision bubble, not the governor, is what holds you off the mesh. */
export const BODY_APPROACH_V_MIN_AU_S = 2 / KM_PER_AU;

/** Departure near zone: for its first moments a departure is capped by the
 *  SAME K × height glide as an approach — right beside a body, leaving is as
 *  unhurried as arriving — but with this head start added to the height, so
 *  the shell itself reads as a visible creep (~0.05 shell radii per second)
 *  instead of the near-freeze the approach floor would pin a parked
 *  nose-out ship at.
 *
 *  The departure law's datum is the COLLISION SHELL (rendered radius + hull
 *  clearance) — the surface the resolvers actually park the ship on — and
 *  the head start and knee scale on that shell radius. Rendered radii would
 *  break the smallest bodies: the fixed clearance dwarfs a moonlet's mesh,
 *  so a ship parked at one would measure several "radii" up, start past the
 *  knee, and detonate off the shell in a fraction of a second. */
export const DEPARTURE_HEADSTART_RADII = 0.2;

/** Knee of the departure law, measured on the head-started shell height.
 *  Inside it the departure cap is the plain glide — the really-slow zone,
 *  crossed in ~3 s of flight. Past it the cap opens as the SQUARE of the
 *  ratio (a cubic law overall), so it outruns any dialed speed within
 *  ~1/(2K) ≈ 2 s more: a departure is genuinely governed only for its first
 *  few seconds — slow beside the body, picking up through the knee, and
 *  entirely free once the ship has clearly left. Everything is in shell
 *  radii, so a moonlet departure and a Jupiter departure share one
 *  subjective timeline. */
export const DEPARTURE_KNEE_RADII = 0.38;

/** The approach-cosine smoothstep the two laws blend over — and the same
 *  weight the moving-body credit tapers on, so "how much is this course a
 *  closing course" has exactly one definition. */
function approachBlendWeight(cosApproach: number): number {
  const t = THREE.MathUtils.clamp(cosApproach / 0.3, 0, 1);
  return smoothstepUnclamped(t);
}

/**
 * Proximity speed cap near one body. Closing, speed is limited to
 * K × (distance to the rendered surface), floored at vMin — the glide.
 * Receding, it is limited to K × (height + head start), opening as the
 * square past the knee — the departure law: as slow as an arrival right
 * beside the body, then free within a few seconds of flight. (A pure-time
 * opening reads as nothing-nothing-BANG; a flat distance law holds a
 * committed departure against empty sky for tens of seconds.)
 *
 * The two laws blend HARMONICALLY over the approach-cosine smoothstep band
 * [0, 0.3]: `1 / (w/vIn + (1−w)/vOut)`. As vOut → ∞ this reduces exactly to
 * the historical `vIn / w` band fade, so the proven inbound behavior is the
 * special case — an arithmetic blend here would hand a near-tangent closing
 * course a large share of an opened departure cap and grind it into the
 * resolver.
 *
 * `surfaceDistAU` is the RAW `dist − surfaceRadius`, negative while a swept
 * endpoint sits momentarily inside the surface. Both laws clamp: at or
 * inside the collision shell the departure cap holds the shell's own creep
 * (floored at vMin, like the approach) and the approach cap its floor —
 * neither ever goes negative, and swinging the nose out is never slower
 * than swinging it in.
 */
export function governedSpeedCap(
  surfaceDistAU: number,
  surfaceRadiusAU: number,
  cosApproach: number,
  kPerS: number,
  vMinAUPerS: number,
): number {
  const shellRadiusAU = surfaceRadiusAU + SHIP_CLEARANCE_AU;
  const paddedHeightAU =
    Math.max(surfaceDistAU - SHIP_CLEARANCE_AU, 0) + DEPARTURE_HEADSTART_RADII * shellRadiusAU;
  const kneeAU = DEPARTURE_KNEE_RADII * shellRadiusAU;
  const opening = paddedHeightAU > kneeAU ? (paddedHeightAU / kneeAU) ** 2 : 1;
  const vOut = Math.max(kPerS * paddedHeightAU * opening, vMinAUPerS);
  const w = approachBlendWeight(cosApproach);
  if (w <= 0) return vOut;
  const vIn = Math.max(Math.max(surfaceDistAU, 0) * kPerS, vMinAUPerS);
  if (w >= 1) return vIn;
  return 1 / (w / vIn + (1 - w) / vOut);
}

/** Pace of the cap's loosening transition (a target-residual ease, so the
 *  normalized progress is body-independent: 50% in ~0.24 s, 95% in ~1.05 s
 *  whether the target is a moonlet's departure law or Jupiter's). */
export const CAP_TRANSITION_TAU_S = 0.35;

/**
 * Time-eased speed cap: `geomCap` is the instantaneous geometric cap from
 * `governedSpeedCap` (min over bodies), `prevCap` the cap applied last
 * frame. Tightening (and first contact) applies instantly — decelerating
 * late is the safety half. Loosening eases the RESIDUAL toward the target
 * (`prev + (geom − prev) × (1 − e^(−dt/τ))`): body-scale independent —
 * a multiplicative e-fold from a shell pin needs ~2.4 s beside Jupiter with
 * 1.5 s of it invisible — and exactly frame-rate independent for a given
 * elapsed time. Once the transition catches the departure law, the cap simply
 * tracks it — distance-tied — until it outruns the dialed speed and
 * the departure runs free.
 */
export function rampedSpeedCap(
  geomCap: number,
  prevCap: number,
  dtS: number,
  tauS: number,
): number {
  if (geomCap <= prevCap) return geomCap;
  // A bodiless frame (pre-load) has nothing to govern — and Infinity must
  // not reach the residual arithmetic, where a zero dt would make it NaN.
  if (!Number.isFinite(geomCap)) return geomCap;
  return prevCap + (geomCap - prevCap) * (1 - Math.exp(-dtS / tauS));
}

/** The override auto-clears only after the cap has read unbound continuously
 *  this long with an escape hatch active — one grazing frame at the engage
 *  boundary (gyro jitter, the cos-0.3 band) can't clear a latched override. */
export const BODY_CAP_CLEAR_HOLD_S = 0.75;

/** Engaged means the geometric cap sits meaningfully below the commanded
 *  speed — a hair under, not equal, so cap≈commanded float noise at the
 *  engage boundary doesn't flap the latch. */
const CAP_BIND_FRACTION = 0.999;

/**
 * Per-frame governor state. `candidate` is the eased cap the governor would
 * apply — integrated EVERY frame, bypassed or not, so easing state never
 * resets to Infinity mid-escape and a bypass that ends mid-flyby resumes the
 * transition where it truly is. `applied` is what the ship actually gets
 * (Infinity while a bypass hatch is open). `engaged` is the latch: the
 * INSTANTANEOUS geometric cap binds against the commanded (uncapped,
 * throttle-dialed) speed — never the applied speed, which already contains
 * the cap and reads 0 parked. With the finite departure law, `engaged` stays
 * true through a departure until the law crosses the commanded speed — for
 * a governed departure a few seconds of flight, for a full-override sprint
 * a dozen radii of distance — so the auto-clear completes once the ship has
 * genuinely left rather than moments past the limb, and a ship parked
 * nose-away beside a body stays latched until it actually leaves (the pill
 * tap always clears by hand). `unboundS` is how long the latch has read
 * unbound while a bypass was active — the auto-clear waits out
 * BODY_CAP_CLEAR_HOLD_S on it.
 */
export interface BodyCapState {
  candidate: number;
  applied: number;
  engaged: boolean;
  unboundS: number;
}

/** Fresh state for flight discontinuities (jump, takeoff, restore,
 *  activation): no cap, no latch, no partial clear-hold carried across. */
export function initialBodyCapState(): BodyCapState {
  return {
    candidate: Infinity,
    applied: Infinity,
    engaged: false,
    unboundS: 0,
  };
}

/**
 * Advance the governor state one frame. `geomCap` is this frame's
 * instantaneous cap (min over all governed bodies); `commandedAUPerS` is the
 * speed the dialed throttle would fly uncapped, `bypass` whether an escape
 * hatch (throttle override, system slowdown off) is open.
 */
export function advanceBodyCap(
  prev: BodyCapState,
  geomCap: number,
  commandedAUPerS: number,
  bypass: boolean,
  dtS: number,
  /** Written into instead of a fresh record when given; may be `prev`
   *  itself — every field of `prev` is read before any is written. */
  out?: BodyCapState,
): BodyCapState {
  const candidate = rampedSpeedCap(geomCap, prev.candidate, dtS, CAP_TRANSITION_TAU_S);
  const engaged = geomCap < commandedAUPerS * CAP_BIND_FRACTION;
  // The hold only means something while a hatch is open and the cap is
  // unbound; any other frame resets it, so a partial hold can't survive
  // re-engagement or complete long after the hatch opened.
  const unboundS = bypass && !engaged ? prev.unboundS + dtS : 0;
  const next = out ?? { candidate, applied: candidate, engaged, unboundS };
  next.candidate = candidate;
  next.applied = bypass ? Infinity : candidate;
  next.engaged = engaged;
  next.unboundS = unboundS;
  return next;
}

/** Arrival standoff targets this apparent disc diameter from the CAMERA
 *  (which trails the ship): a clear disc with sky around it, then the
 *  governed drift-in grows it toward closest approach — the approach is
 *  the show, not the parking spot. */
export const MOON_ARRIVAL_APPARENT_DIAMETER_DEG = 5;

/** Flyby impact parameter in rendered radii: full thrust straight ahead
 *  passes the moon's center at this distance — under a radius of sky above
 *  the limb. The two floors below still outrank this on the smallest
 *  meshes. Tighter reads closer but kills the pass: the proximity governor
 *  meters speed by height above the collision shell, and a perigee that
 *  falls inside the departure knee turns the flyby into a hover
 *  beside the body (1.35 parked outright; 1.6 hung ~12 s at perigee and
 *  crept out with no sling). 1.8 is the closest pass that keeps its pace. */
export const ARRIVAL_IMPACT_RADII = 1.8;

/** Ceiling on how far the aim may swing off the moon: tiny meshes parked
 *  under their separation caps would otherwise push the disc out of frame.
 *  A ceiling, not a law — the miss floors outrank it where a pass would
 *  otherwise cross the hull pad or the camera's trail. */
export const ARRIVAL_MAX_OFFAXIS_DEG = 12;

/**
 * How strongly a moon teleport's camera should keep looking at the moon.
 * The flyby path still aims past the limb; only the camera is decoupled from
 * that heading so a close, off-axis sphere does not anamorphically stretch.
 * Track fully through closest approach, then ease back to the ship between
 * one and two arrival-camera distances on the receding leg.
 */
export function arrivalCameraLookWeight(
  cameraDistanceAU: number,
  arrivalCameraDistanceAU: number,
  receding: boolean,
): number {
  if (!receding) return 1;
  if (!(arrivalCameraDistanceAU > 0)) return 0;
  const t = THREE.MathUtils.clamp(
    (cameraDistanceAU - arrivalCameraDistanceAU) / arrivalCameraDistanceAU,
    0,
    1,
  );
  const eased = smoothstepUnclamped(t);
  return 1 - eased;
}

/** Seconds over which manual steering hands the arrival look back to the
 *  ship. On the touch flight zone a stationary first tap is already full
 *  steering input, and cancelling the look in one frame swung the camera
 *  from the moon to the ship as an instant snap — up to the whole off-axis
 *  allowance — on the first touch after a teleport. */
export const ARRIVAL_LOOK_RELEASE_S = 0.35;

/**
 * Fade multiplier for a released arrival look: 1 at the moment steering
 * begins, easing to 0 once ARRIVAL_LOOK_RELEASE_S has elapsed. Multiplies
 * arrivalCameraLookWeight, so a release during the receding leg only
 * ever shortens the ease that was already running.
 */
export function arrivalLookReleaseFade(releaseElapsedS: number): number {
  if (!(releaseElapsedS > 0)) return 1;
  const t = THREE.MathUtils.clamp(releaseElapsedS / ARRIVAL_LOOK_RELEASE_S, 0, 1);
  return 1 - smoothstepUnclamped(t);
}

/** Engage band for the flyby tracking look, in fractions of the arrival
 *  camera distance. The look is EXACTLY zero at the arrival standoff and
 *  through the first stretch of the glide — a teleport's first input must
 *  find zero deflection (an always-on look put ~20° between the arrival and
 *  settled poses, and every first input paid it as a visible adjust) — and
 *  reaches full tracking well before the near-miss geometry carries the
 *  moon out of the fixed chase frame (~3 rendered radii on close passes). */
export const ARRIVAL_ENGAGE_START_RATIO = 0.5;
export const ARRIVAL_ENGAGE_FULL_RATIO = 0.2;

/**
 * How far a hands-off flyby has developed, 0→1: zero at (and anywhere
 * beyond) ARRIVAL_ENGAGE_START_RATIO × the arrival camera distance,
 * easing to 1 at ARRIVAL_ENGAGE_FULL_RATIO ×. Multiplies
 * arrivalCameraLookWeight, so the tracking shot fades in as the flyby
 * closes and back out as it recedes — and a look released by input while
 * still un-engaged carries no deflection at all.
 */
export function arrivalTrackEngage(
  cameraDistanceAU: number,
  arrivalCameraDistanceAU: number,
): number {
  if (!(arrivalCameraDistanceAU > 0)) return 0;
  return 1 - THREE.MathUtils.smoothstep(
    cameraDistanceAU,
    ARRIVAL_ENGAGE_FULL_RATIO * arrivalCameraDistanceAU,
    ARRIVAL_ENGAGE_START_RATIO * arrivalCameraDistanceAU,
  );
}

/** Post-pass hold bookkeeping: what the hands-off flyby earned on the way
 *  in, and whether the shot has latched into the hold on the way out. Plain
 *  data owned by the aim state; advanced only by advanceFlybyHold. */
export interface FlybyHoldState {
  /** Highest tracking gate the pass reached before it started receding.
   *  Zero means the shot never opened — there is nothing to hold. */
  engagePeak: number;
  /** Latched on the first receding frame of a developed pass, and never
   *  unlatched: only the release fade (an input) ends a held shot. */
  holding: boolean;
}

export function initialFlybyHoldState(): FlybyHoldState {
  return { engagePeak: 0, holding: false };
}

/**
 * Advance the post-pass hold one frame and return the tracking gate to use.
 *
 * A travel's job is not over at closest approach: the receding leg is where
 * the destination is biggest and best lit, and letting the engage gate close
 * again there ends every trip on an empty star field with the body behind
 * the camera. So once a hands-off pass is past closest approach the gate
 * stops moving — it holds at whatever it opened to, and the caller suspends
 * the recede ease alongside it — until an input starts the release fade.
 *
 * The hold needs BOTH a real closest approach (`approached`, not the
 * distance backstop that a warp step can trip on its own) and a shot that
 * actually opened (`engagePeak > 0`): a zero-weight hold would deflect
 * nothing while keeping a look alive that can never end.
 */
export function advanceFlybyHold(
  hold: FlybyHoldState,
  engage: number,
  approached: boolean,
  receding: boolean,
): number {
  if (hold.holding) return hold.engagePeak;
  if (engage > hold.engagePeak) hold.engagePeak = engage;
  hold.holding = approached && receding && hold.engagePeak > 0;
  return hold.holding ? hold.engagePeak : engage;
}

/** Standoff floor (~500 km) so the smallest arrivals never park
 *  uncomfortably tight. The old ~7,500 km value was tuned when the smallest
 *  rendered moon was a ~3,000 km marble; against curve-rendered specks it
 *  parked every jump staring at a sub-degree dot. 500 km keeps ≥ ~2.5° of
 *  disc on the smallest meshes (~20 km) and goes inert above ~40 km
 *  rendered, where the apparent-size term takes over. */
export const MOON_ARRIVAL_STANDOFF_FLOOR_AU = 3.3e-6;

/** Planet-jump standoff floor (~3,000 km). Inert for the current catalog —
 *  every planet's 8-radii arm exceeds it (Pluto's is 6.4e-5 AU) — it only
 *  guards a degenerate zero-radius body. The old 0.001 AU floor bound for
 *  ALL terrestrials and Pluto, parking Mercury at a ~2° postcard; historic
 *  journeys still pass that legacy value so authored milestone scenes keep
 *  their ship positions. */
export const PLANET_ARRIVAL_STANDOFF_FLOOR_AU = 2e-5;

/** Standoff never exceeds this fraction of the live moon–parent separation,
 *  so the parent can't dominate the view; for the closest moons (Phobos,
 *  Cordelia) this is what actually binds. Unchanged from the original. */
export const MOON_ARRIVAL_SEPARATION_CAP = 0.45;

/** How far out a moon's "Land on…" prompt reaches when its rendered sphere
 *  is too small to reach on its own: ~45,000 km, so a moon a long way from
 *  its planet can be landed on from where it first reads as a body. */
export const MOON_LAND_RANGE_FLOOR_AU = 0.0003;

/** The share of the live moon–parent separation that floor may claim. Past
 *  half way to its planet the ship is beside the planet, not the moon: the
 *  bare floor reached right across the Mars system, so a teleport to Mars
 *  (parked ~30,000 km out) was always offered Phobos (9,400 km from Mars),
 *  and a teleport to Pluto its moons. Set above MOON_ARRIVAL_SEPARATION_CAP,
 *  so a teleport to any moon still parks inside its own prompt's reach. */
export const MOON_LAND_RANGE_SEPARATION_FRAC = 0.5;

/** Distance from a moon's centre within which its Land prompt is offered:
 *  three rendered radii, or the floor, held to MOON_LAND_RANGE_SEPARATION_FRAC
 *  of the live separation from its planet. A moon farther than ~90,000 km
 *  from its planet keeps the plain floor; only the close-in moons (Mars's,
 *  Pluto's, the inner moonlets of Uranus and Neptune) are held in. */
export function moonLandRangeAU(renderedRadiusAU: number, separationAU: number): number {
  const floor = separationAU > 0
    ? Math.min(MOON_LAND_RANGE_FLOOR_AU, separationAU * MOON_LAND_RANGE_SEPARATION_FRAC)
    : MOON_LAND_RANGE_FLOOR_AU;
  return Math.max(renderedRadiusAU * 3, floor);
}

/**
 * The legacy centered planet framing — the postcard: drop on the sunward
 * radial at 8 radii (floored by the collision envelope + legacy floor),
 * aimed dead at the center. User teleports fly the authored flyby instead;
 * this pose is kept verbatim for the callers whose compositions are authored
 * around it — historic-journey milestones, the tutorial's freeze-frames, and
 * the dev screenshot bridge — so those scenes stay byte-stable. The
 * multiplier scales the ENTIRE floored arm (historic milestones rely on
 * that, including sub-1 multipliers against their legacy 0.001 floor).
 */
export function planetPostcardPose(
  planetPos: THREE.Vector3,
  radiusAU: number,
  collisionRadiusAU: number,
  distanceMultiplier: number,
  floorAU: number,
): { position: THREE.Vector3; lookTarget: THREE.Vector3 } {
  const viewDist = Math.max(
    radiusAU * 8,
    collisionRadiusAU + radiusAU * 2,
    floorAU,
  ) * distanceMultiplier;
  const offsetDir = planetPos.clone().multiplyScalar(-1);
  if (offsetDir.lengthSq() < 1e-8) {
    offsetDir.set(-1, 0.25, 0);
  }
  offsetDir.normalize();
  return {
    position: planetPos.clone().addScaledVector(offsetDir, viewDist),
    lookTarget: planetPos.clone(),
  };
}

/** A body that could contest the approach lane: a satellite of the target
 *  planet (or a sibling of the target moon), at its jump-time analytic
 *  position. Velocity is heliocentric AU per SIMULATED second — the lane
 *  scorer propagates it at the live clock rate. `governedRadiusAU` is the
 *  radius the governor will see: the RENDERED size, not the physical one. */
export interface LaneBody {
  pos: THREE.Vector3;
  velAUPerS: THREE.Vector3;
  governedRadiusAU: number;
}

export interface ArrivalInputs {
  /** Target and parent world positions (AU, heliocentric), and their live
   *  separation. For a planet target the parent is the Sun at the origin
   *  and `orbitR` its heliocentric distance. */
  targetPos: THREE.Vector3;
  parentPos: THREE.Vector3;
  orbitR: number;
  /** Mesh radius as drawn: true radius, or the moonRenderSize curve's
   *  inflated size for moons below the render anchor. */
  renderedR: number;
  /** Hard parent collision radius (no rings). Unused for planet targets. */
  parentCollision: number;
  /** Ring-aware arrival clearance around the parent. Unused for planets. */
  parentClearance: number;
  /** Chase-camera trail distance behind the ship. */
  camDist: number;
  /** Ship hull clearance (SHIP_CLEARANCE_AU). */
  shipClearance: number;
  /** Body class. Default 'moon' — every shipped call site. 'planet' swaps
   *  the standoff law (pass-geometry minimum, no apparent-size term, no
   *  separation cap) and stages the drop through the lane-scored candidate
   *  fan with the flyover/ring composition. */
  kind?: 'moon' | 'planet';
  /** Target's heliocentric velocity, AU per SIMULATED second — the one-shot
   *  aim lead. Omit (or zero) for the un-led legacy aim. */
  targetVelAUPerS?: THREE.Vector3;
  /** Live clock rate (simulated seconds per real second). Default 1. */
  timeRate?: number;
  /** Dialed in-system speed cap, AU per REAL second — paces the lane
   *  simulation and the lead-time estimate where the governor's law exceeds
   *  it (the giants' coast regime). Default Infinity (pure glide). */
  commandedAUPerS?: number;
  /** Ring geometry of the TARGET (ringed planets): unit plane normal in
   *  J2000 and the annulus bounds. The pass must not cross the sheet. */
  ringNormal?: THREE.Vector3;
  ringInnerAU?: number;
  ringOuterAU?: number;
  /** Bodies that could contest the approach lane (planet: its catalog
   *  moons; moon: its siblings). Omit to skip lane scoring. */
  laneBodies?: LaneBody[];
}

export interface ArrivalPose {
  position: THREE.Vector3;
  /** Heading target, offset from the body's center by the impact parameter
   *  so forward flight is a pass past the limb. */
  aimPoint: THREE.Vector3;
  /** The authored impact parameter (AU) behind the aim — the probe battery
   *  asserts measured perigees against this. */
  impactParameterAU: number;
  /** The point the aim was composed around: the target's center advanced by
   *  the one-shot lead, so `|aimPoint − aimCenter| === impactParameterAU`.
   *  The jump-time center is the WRONG datum to re-derive the miss from —
   *  at moonlet scale the lead dwarfs the impact parameter — so the battery
   *  measures the authored ray against this instead. */
  aimCenter: THREE.Vector3;
}

/** Collision bubble around a moon mesh: rendered radius plus the full hull
 *  clearance pad. The pad is deliberately NOT reduced for small meshes — the
 *  curve renders the smallest moons well under the hull's own extent, and a
 *  shrunken pad would let the hull visibly enter the mesh before pushback.
 *  Standoffs stay outside the bubble by construction: the pose floors the
 *  distance at 1.5× this radius, and the tightest catalog separation cap is
 *  far larger (pinned by the catalog sweep). */
export function moonCollisionRadius(renderedR: number, shipClearance: number): number {
  return renderedR + shipClearance;
}

/** Unit outward pushback direction for a swept shell contact. */
export interface SweepContact {
  ox: number;
  oy: number;
  oz: number;
}

// --- Shell-contact response: the positional slide ---------------------------
//
// A shell contact never touches the pilot's heading. The ship is held at the
// shell by position alone, and the two cases split on whether the ship is
// thrusting into the shell:
//  - Thrusting in — a pilot who flew to the body and held the stick: the
//    ship holds station on the shell, on EVERY face of the body, moving or
//    not. It has flown to the body and stopped there, parked facing it,
//    where the land affordance lives.
//  - Not thrusting in — a hull drifting, or steering tangent or away:
//    nothing holds it against a face advancing into it, so the advance walks
//    it sideways around the limb and lets go.
// Two responses came before this one: a 180° nose snap (whipped the chase
// camera, and on a moving body's leading face aimed the ship along the
// bulldozer blade), then an eased tangential re-aim — gentler, but any
// self-turning nose moves the camera the pilot did not move, which read as
// the app wrestling the stick.

/** Tangential walk per unit of the SHELL'S OWN advance into a hull that is
 *  NOT thrusting into it. A ship pressing the shell earns no motion at all,
 *  on any face: every body in the scene moves, so crediting a body's own
 *  advance as a shove while the pilot presses would drag the ship the pilot
 *  parked — a leading face closes at orbital speed (~30 km/s at 1x) against
 *  a press governed to 2 km/s, and at this gain that walks the parked ship
 *  a quarter of the way round the limb in twenty seconds, until the body
 *  itself leaves the view. Only the world acting on an unresisting hull
 *  walks it, and there the gain is what keeps a drifting ship from being
 *  bulldozed forever: the same advance rounds it off the limb in well under
 *  a minute at 1x, seconds at warp. */
export const SHELL_SLIDE_GAIN = 16;

/** Ceiling on the walk, as a fraction of the shell radius per SECOND — keeps
 *  a warp-deep plunge from teleporting a hull around the limb. Per second and
 *  not per frame: below the cap the walk is already proportional to the
 *  frame's own advance, so a per-frame ceiling would run the same warp rescue
 *  at twice the speed on a 120 Hz display. */
export const SHELL_SLIDE_MAX_RATE_PER_S = 1.2;

/** Stable unit perpendicular to `n`: cross with the axis `n` leans on least.
 *  Depends on `n` alone, so repeated contacts on a slowly rotating normal
 *  keep choosing a continuous veer direction. */
export function stablePerpendicular(nx: number, ny: number, nz: number, out: THREE.Vector3): THREE.Vector3 {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ax <= ay && ax <= az) out.set(0, -nz, ny);
  else if (ay <= az) out.set(nz, 0, -nx);
  else out.set(-ny, nx, 0);
  return out.normalize();
}

/**
 * Park a resolved shell contact, by position alone. `attempted` is where the
 * frame wanted the ship (pre-resolve); the park lands on the shell along the
 * contact normal. A ship whose own step pushes into the shell stops there
 * and nothing more — it holds station on the body's shell, on every face,
 * and the body keeps the place on screen the pilot flew it to. Only a hull
 * that is NOT pushing in is walked: the shell's own advance into it
 * (whatever penetration the hull's step did not cause) buys
 * SHELL_SLIDE_GAIN × that much sideways travel, capped at
 * SHELL_SLIDE_MAX_RATE_PER_S of the shell per second of `dtS`, so a moving
 * body's face carries a drifting ship around and off the limb instead of
 * bulldozing it forever. The walk direction is the attempted motion's own tangential part
 * when it has one (the slide continues the way the ship was already going),
 * else the normal's stable perpendicular (a dead-center shove picks the same
 * side every frame). Writes and returns `out`; never reads or implies a
 * heading.
 */
export function resolveShellContactPark(
  attemptedX: number, attemptedY: number, attemptedZ: number,
  prevX: number, prevY: number, prevZ: number,
  cx: number, cy: number, cz: number,
  shellR: number,
  hit: SweepContact,
  dtS: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const dEnd = Math.hypot(attemptedX - cx, attemptedY - cy, attemptedZ - cz);
  const penetration = Math.max(0, shellR - dEnd);
  out.set(cx + hit.ox * shellR, cy + hit.oy * shellR, cz + hit.oz * shellR);
  if (penetration <= 0) return out;
  // Attempted motion split at the contact normal: the inward radial part is
  // the ship's own push into the shell, and the tangential part names the
  // walk direction if there is a walk.
  let tx = attemptedX - prevX;
  let ty = attemptedY - prevY;
  let tz = attemptedZ - prevZ;
  const along = tx * hit.ox + ty * hit.oy + tz * hit.oz;
  tx -= along * hit.ox;
  ty -= along * hit.oy;
  tz -= along * hit.oz;
  const tLen = Math.hypot(tx, ty, tz);
  const blockedRadial = Math.max(0, -along);
  // A ship pushing into the shell rides it: the park alone holds it there,
  // and the body stays where the pilot put it on screen. The threshold is
  // relative to the penetration so that a purely tangential step's float
  // noise is not read as a push.
  if (blockedRadial > penetration * 1e-3) return out;
  // What is left is the shell's own advance into an unresisting hull.
  const shellPress = Math.max(0, penetration - blockedRadial);
  const slide = Math.min(shellPress * SHELL_SLIDE_GAIN,
    shellR * SHELL_SLIDE_MAX_RATE_PER_S * Math.max(0, dtS));
  if (slide <= 0) return out;
  // The tangential of a near-radial press is numerical noise, not a
  // direction — below a hair of real sideways motion, veer on the stable
  // perpendicular instead so consecutive frames walk one way.
  if (tLen > slide * 0.01 && tLen > 1e-15) {
    out.x += (tx / tLen) * slide;
    out.y += (ty / tLen) * slide;
    out.z += (tz / tLen) * slide;
  } else {
    const perp = stablePerpendicular(hit.ox, hit.oy, hit.oz, shellSlideScratch);
    out.x += perp.x * slide;
    out.y += perp.y * slide;
    out.z += perp.z * slide;
  }
  // Back onto the shell: the slide was applied in the tangent plane, so the
  // walked point sits a hair high; re-projecting keeps the park exact.
  const d = Math.hypot(out.x - cx, out.y - cy, out.z - cz);
  out.x = cx + ((out.x - cx) / d) * shellR;
  out.y = cy + ((out.y - cy) / d) * shellR;
  out.z = cz + ((out.z - cz) / d) * shellR;
  return out;
}

const shellSlideScratch = new THREE.Vector3();

/**
 * Engine-speed allowance near a MOVING body: the governed law plus a credit
 * for the body's own motion, so both laws hold in the BODY's rest frame. A
 * moon sweeping into a parked ship used to outrun the world-frame leave
 * creep and bulldoze it across the sky forever; and a ship chasing a
 * planet's trailing face used to stall ~30 km/s short of it forever (the
 * world-frame glide can never out-close a body fleeing at orbital speed) —
 * with the credits the ship can always hold station against a shell, walk
 * off it, and glide onto a receding one.
 *
 * The credit blends on the SAME approach weight the laws blend on, and each
 * side gets the component that is genuinely free in the body frame:
 *
 * - Leave side (weight → 0): the body's velocity along the NOSE (v·f̂) —
 *   holding station against a shoving shell means flying the shove's own
 *   speed along your heading. (Escape from a pressed shell is positional —
 *   the resolver's slide — so this credit only has to let a pilot hold
 *   station or fly off, never to out-run the shove.)
 * - Approach side (weight → 1): the body's RECESSION along the sightline
 *   (v·r̂, r̂ toward the body) — every km/s it flees along your line of
 *   sight is a km/s that never closes the gap. Deliberately NOT v·f̂: a
 *   body CROSSING the sightline has v·f̂ > 0 while contributing nothing to
 *   the closing rate, and crediting it would sell closing speed the glide
 *   never granted — at warp, enough to slam the shell at full throttle.
 *
 * Motion against the credited direction earns nothing on either side.
 */
export function movingBodySpeedCap(
  surfaceDistAU: number,
  surfaceRadiusAU: number,
  cosApproach: number,
  bodyVelAlongNoseAUPerS: number,
  bodyVelAlongSightAUPerS: number,
  kPerS: number,
  vMinAUPerS: number,
): number {
  const w = approachBlendWeight(cosApproach);
  const credit =
    w * Math.max(0, bodyVelAlongSightAUPerS)
    + (1 - w) * Math.max(0, bodyVelAlongNoseAUPerS);
  return governedSpeedCap(surfaceDistAU, surfaceRadiusAU, cosApproach, kPerS, vMinAUPerS) + credit;
}

/**
 * Sweep the frame segment p0→p1 against a sphere: the shared collision test
 * for moons AND planets. Checking only the endpoint tunnels — at override
 * speeds a frame step (~4,800 km at 60 fps, ~30,000 km on a 100 ms hitch)
 * out-strides a terrestrial planet's shell diameter, and it tunnels exactly
 * at moon scale even at governed speeds. Returns the unit outward pushback
 * direction from the sphere center, or null when nothing needs resolving
 * (the common case — no allocation there).
 *
 * A segment whose DEEPEST point is its own start is a departure, not an
 * impact: the ship was already at the shell (or the moving shell advanced
 * onto it since last frame) and every point it flew is shallower. Such a
 * frame resolves by its ENDPOINT — clear of the sphere: no contact at all
 * (the overlap self-resolved; snapping it back to the start's radial would
 * cancel the very progress the escape made, which is how a planet's leading
 * face used to pin a fleeing ship against the shell forever); still inside:
 * push out along the endpoint's own radial, keeping the frame's slide and
 * clamping only its height at the shell. Any sweep that deepens past its
 * start keeps the closest-approach contact — that is the anti-tunneling
 * half, and an arrival park unchanged.
 *
 * A dead-center pass has no radial direction; push back along the incoming
 * segment, and a zero-length segment dead on the center falls back to +X.
 */
export function sweepSegmentSphere(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  cx: number, cy: number, cz: number,
  radius: number,
): SweepContact | null {
  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const dz = p1z - p0z;
  const tox = cx - p0x;
  const toy = cy - p0y;
  const toz = cz - p0z;
  const segLenSq = dx * dx + dy * dy + dz * dz;
  const t = segLenSq > 0
    ? Math.min(1, Math.max(0, (tox * dx + toy * dy + toz * dz) / segLenSq))
    : 0;
  let ox = p0x + dx * t - cx;
  let oy = p0y + dy * t - cy;
  let oz = p0z + dz * t - cz;
  let d = Math.sqrt(ox * ox + oy * oy + oz * oz);
  if (d >= radius) return null;
  if (t === 0) {
    // Deepest at the start: a departing (or swallowed-in-place) frame.
    // Resolve by the endpoint — out clean, or held at the shell on its own
    // radial — never by dragging the ship back to where the frame began.
    ox = p1x - cx;
    oy = p1y - cy;
    oz = p1z - cz;
    d = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (d >= radius) return null;
  }
  if (d < 1e-9) {
    ox = -dx;
    oy = -dy;
    oz = -dz;
    d = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (d < 1e-9) {
      ox = 1;
      oy = 0;
      oz = 0;
      d = 1;
    }
  }
  return { ox: ox / d, oy: oy / d, oz: oz / d };
}

/** True when the forward ray from `origin` through `through` passes within
 *  `radius` of `point` ahead of the ship (behind the ship can't be hit). */
function rayPassesNear(
  origin: THREE.Vector3,
  through: THREE.Vector3,
  point: THREE.Vector3,
  radius: number,
): boolean {
  const dir = through.clone().sub(origin).normalize();
  const toPoint = point.clone().sub(origin);
  const along = toPoint.dot(dir);
  if (along <= 0) return false;
  return toPoint.addScaledVector(dir, -along).length() < radius;
}

/**
 * Standoff distance from the target's center.
 *
 * Moons: the mesh subtends MOON_ARRIVAL_APPARENT_DIAMETER_DEG from the
 * camera (camDist behind the ship), floored by the legacy standoff and the
 * collision bubble (×1.5) and capped at a fraction of the moon–parent
 * separation. Planets: the pass-geometry minimum (~8.8 radii — the
 * structural successor to the legacy 8) with the same bubble floor and the
 * legacy planet floor; no apparent-size term (planets deliberately arrive
 * looming ~13°) and no separation cap.
 *
 * Every body of BOTH kinds also stands at least the pass-geometry minimum
 * out, so the off-axis ceiling never shaves the authored impact parameter
 * into the measured hover band. For every catalog moon this term is inert
 * (the apparent-size law stands farther out — pinned by the sweep test).
 *
 * `arrivalPose` places the ship exactly this far out, so
 * |pose.position − targetPos| == this value by construction; the moon
 * autopilot glide rests the cruise here too.
 */
export function arrivalStandoffAU(inp: ArrivalInputs): number {
  const collisionR = moonCollisionRadius(inp.renderedR, inp.shipClearance);
  const passMin = passGeometryMinAU(inp.renderedR);
  if (inp.kind === 'planet') {
    return Math.max(
      passMin,
      PLANET_ARRIVAL_STANDOFF_FLOOR_AU,
      collisionR * 1.5,
    );
  }
  const half = (MOON_ARRIVAL_APPARENT_DIAMETER_DEG / 2) * DEG2RAD;
  return Math.min(
    Math.max(
      inp.renderedR / Math.sin(half) - inp.camDist,
      MOON_ARRIVAL_STANDOFF_FLOOR_AU,
      collisionR * 1.5,
      passMin,
    ),
    inp.orbitR * MOON_ARRIVAL_SEPARATION_CAP,
  );
}

/** Autopilot closing-speed cap: the same K×distance glide the governor uses,
 *  but measured PAST the arrival standoff instead of the surface, so the
 *  cruise eases to rest at the postcard distance rather than grinding into the
 *  collision shell. Continuous, and exactly zero at or inside the standoff. */
export function autopilotGlideCap(distToMoonCenterAU: number, standoffAU: number): number {
  return BODY_APPROACH_K_PER_S * Math.max(distToMoonCenterAU - standoffAU, 0);
}

/** How strongly the autopilot heading swings from the moon's center toward the
 *  flyby aim point as the ship closes: 0 while more than three standoffs out (a
 *  straight run in), ramping smoothly to 1 at the standoff so the parked
 *  heading is pre-aimed past the limb. Monotone in closing distance. */
export function autopilotAimBlend(distToMoonCenterAU: number, standoffAU: number): number {
  if (!(standoffAU > 0)) return 0;
  return 1 - THREE.MathUtils.smoothstep(distToMoonCenterAU, standoffAU, 3 * standoffAU);
}

/** Arrival test for an autopilot moon glide: the ship has eased to rest at the
 *  standoff. The small margin latches despite the K×distance ease-in never
 *  quite reaching zero closing distance. */
export function autopilotArrived(distToMoonCenterAU: number, standoffAU: number): boolean {
  return distToMoonCenterAU <= 1.05 * standoffAU;
}

/**
 * Arrival pose for a moon-precise jump: where the ship appears, and where
 * it points.
 *
 * Standoff (arrivalStandoffAU): the mesh subtends
 * MOON_ARRIVAL_APPARENT_DIAMETER_DEG from the camera (camDist behind the
 * ship), clamped by the legacy floor, the collision bubble, and the separation
 * cap. Position: sun side preferred so
 * the lit face greets you — unless that parks inside the parent's clearance
 * bubble or with the parent occluding the sightline (an inner moon near
 * superior conjunction); fallback is outward along the parent→moon radial,
 * which always clears the parent, its rings, and the line of sight.
 *
 * Aim: offset by an impact parameter so full thrust sweeps past the limb.
 * Two floors outrank composition, and at moonlet scale one of them is what
 * actually authors the miss: the hull clearance pad (without it the
 * smallest curve-rendered moons keep almost no miss margin) and one camera
 * boom (a closer pass would cross inside the camera's own trail instead of
 * in front of the ship). Side selection selects the perp
 * toward the parent so the moon slides to the opposite third and the two
 * flank the frame; the forward ray is checked against the parent's HARD
 * collision sphere only (ring moons orbit entirely inside the ring-aware
 * clearance, where no aim could pass such a test and none needs to — the
 * ship has no ring collisions and skimming them is the best view in the
 * app). The flip is best-effort: on the outward-radial fallback the parent
 * sits dead ahead past the moon, where BOTH sides of a close flyby can
 * point inside it (Pan) — the flyby still misses the moon, and the planet
 * pushback is the backstop for what lies beyond.
 */
export function arrivalPose(inp: ArrivalInputs): ArrivalPose {
  if (inp.kind === 'planet') return planetFlybyPose(inp);
  const { targetPos, parentPos } = inp;
  const dist = arrivalStandoffAU(inp);

  const sunDir = targetPos.clone().multiplyScalar(-1).normalize();
  let position = targetPos.clone().addScaledVector(sunDir, dist);
  const occluded =
    new THREE.Line3(position, targetPos)
      .closestPointToPoint(parentPos, true, new THREE.Vector3())
      .distanceTo(parentPos) < inp.parentCollision;
  let sunSideLegal = true;
  if (position.distanceTo(parentPos) < inp.parentClearance || occluded) {
    sunSideLegal = false;
    position = outwardRadialPosition(inp, dist);
  }

  let aimPoint = moonFlybyAim(inp, position);
  // Lane check (sibling moons): if the sun-side lane reads another body's
  // brakes, the outward radial — the pose's own shipped fallback — may be
  // clean; take whichever lane is better only when the preferred side is
  // genuinely contested. Without lane data this is exactly the old pose.
  if (sunSideLegal && inp.laneBodies?.length) {
    const primaryLane = poseLaneScore(inp, position, aimPoint);
    if (primaryLane < LANE_CLEAN_RATIO) {
      const alt = outwardRadialPosition(inp, dist);
      const altAim = moonFlybyAim(inp, alt);
      if (poseLaneScore(inp, alt, altAim) > primaryLane) {
        position = alt;
        aimPoint = altAim;
      }
    }
  }
  return flybyPose(inp, position, aimPoint);
}

/** A lane reading at or above this keeps the arrival's pacing effectively
 *  the target's own law (a ≤5% dip is imperceptible; the measured Deimos
 *  incident read 0.24). */
export const LANE_CLEAN_RATIO = 0.95;

/** How far past closest approach (in target radii, on the surface datum)
 *  the lane simulation follows the receding leg — a body parked on the exit
 *  lane governs the departure. */
const LANE_EXIT_DIST_RADII = 4;

/** The ring sheet must never cross the frame closer than this many target
 *  radii of plane altitude at the pass — below it the flat texture reads
 *  edge-on through the camera. */
const RING_MIN_PASS_ALTITUDE_RADII = 0.5;

/** A dirty lane may ship only if its approach glide keeps at least this
 *  share of the target's own law: the lowest ratio of the ship's speed to
 *  K × the height above the target, on the approach window, at steps where
 *  a lane body's cap binds below the dial. That is flyby-probe's own measure
 *  of a braked approach, and the probe fails a flight whose glide a foreign
 *  body holds below 0.8 of that law (a cap shadowing the glide at 0.83 reads
 *  as a slightly cautious arrival; at 0.54 the speed surges on every
 *  handover). The gate sits ON that limit, with no headroom: picks are
 *  modelled at 0.802 (Uranus on 2030-10-01), 0.804 (Uranus on 2031-12-13)
 *  and 0.813 (Neptune on 2026-12-01). A gate equal to the limit is safe only
 *  while this run (0.2 s steps, no cap easing, the dial held at its drop
 *  value) reads no higher than the flown glide the probe samples every
 *  100 ms; the probe flies those three dates to keep it so (flown, they
 *  read 0.86, 0.85 and 0.94).
 *
 *  The owner chose 0.80 over 0.85 on 2026-12-15 after both were flown. A
 *  higher gate shuts out lanes whose approach reads between the two, and
 *  where those were the short crawls it ships one that crawls long after
 *  the pass, sometimes where the whole-run ranking already flew a lit,
 *  unbraked arrival: about 1 Uranus trip in 75 gains 3 s or more of crawl
 *  that way at 0.80, against 1 in 22 at 0.85. The cost is a less sunny
 *  arrival on some dates: Neptune on 2026-12-01 arrives half lit, 90° off
 *  the Sun, where 0.85 shipped a lane 31.6° off. */
export const LANE_APPROACH_GATE = 0.80;

/** The approach window that measure reads, in the probe's own terms: the
 *  closing leg from 0.8 of the drop distance in to 2.5 target radii from the
 *  centre. The inner bound keeps the sling round perigee, where the target's
 *  own cap legitimately opens, out of the measure; the probe's one-second
 *  cut before perigee falls inside it for every planet pass. */
const APPROACH_WINDOW_INNER_RADII = 2.5;
const APPROACH_WINDOW_OUTER_SHARE = 0.8;

/** Below this share of the target's own pacing the ship counts as braked:
 *  flyby-probe's contract (a moon holding the ship under 0.8 surges it on
 *  release). */
const LANE_BRAKED_SHARE = 0.8;

/** How far past perigee the braked exit follows a pass, in target radii
 *  above the surface. The lane score stops at LANE_EXIT_DIST_RADII, 5 radii
 *  from the centre, right where the outer moonlets orbit (Proteus 4.75
 *  radii from Neptune's centre, Miranda 5.1 from Uranus's): a ship one of
 *  them slows is still crawling when the lane score stops reading, and a
 *  slowed ship meets the next moon later. 10 radii clears them. */
export const BRAKED_EXIT_DIST_RADII = 10;

/** Where no lane is clean, every candidate whose braked exit is within this
 *  many seconds of the shortest counts as short, and the most lit of them
 *  ships. Without the band a lit lane loses to one far round the planet to
 *  save a fifth of a second of crawl: at Uranus on 2030-08-21 at 17:58:36
 *  UTC the shortest exit sat 63.1° off the sunward radial, 0.2 s ahead of a
 *  lane at 20°. */
export const LANE_EXIT_BAND_S = 0.5;

/** A planet drop never sits more than this far off the sunward radial, so
 *  the destination arrives at least half lit. A drop past it comes in over
 *  the night side: the user flies the whole approach toward a black disc
 *  with labels. */
export const PLANET_DROP_MAX_OFF_SUN_DEG = 90;

/** Candidate drop directions for a planet flyby, as rotations off the
 *  sunward radial: azimuth steps in the scene-horizontal basis, elevation
 *  steps out of it. Ordered by total off-sun angle at build time, so the
 *  first clean candidate is always the most lit-face-faithful one. */
const PLANET_DROP_AZ_DEG = [0, 20, -20, 40, -40, 60, -60];
const PLANET_DROP_EL_DEG = [0, 25, -25];

/** The wide net, tried only when every narrow candidate reads a dirty lane:
 *  a satellite system face-on to the sun line (Uranus near solstice) wraps
 *  ALL near-sun approaches in its moonlet shells, so the lane must leave the
 *  disc axis entirely. Measured: Miranda + Bianca held a sun-line Uranus
 *  approach to 0.54 of its own law with two handover surges. The net leaves
 *  the axis by elevation and azimuth but stays inside
 *  PLANET_DROP_MAX_OFF_SUN_DEG: at these elevations every azimuth past 90°
 *  is cut, so a half-lit arrival is as far round as it goes. The list keeps
 *  the full circle so that the cap, not the list, states the rule. */
const PLANET_DROP_WIDE_AZ_DEG = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180];
const PLANET_DROP_WIDE_EL_DEG = [40, -40, 60, -60];

function outwardRadialPosition(inp: ArrivalInputs, dist: number): THREE.Vector3 {
  const outward =
    inp.orbitR > 1e-9
      ? inp.targetPos.clone().sub(inp.parentPos).divideScalar(inp.orbitR)
      : new THREE.Vector3(1, 0, 0);
  return inp.targetPos.clone().addScaledVector(outward, dist);
}

/** The authored impact parameter as an aim offset from the (led) center:
 *  shared by both body classes. Two floors outrank BOTH composition terms,
 *  because at close parks (the standoff floor on the smallest meshes) the
 *  swing ceiling can fall under the miss the pass needs, and geometry wins
 *  over framing there:
 *
 *  - the hull clearance miss, so the ray never enters the collision shell;
 *  - one camera boom, so the pass happens in FRONT of the ship and never
 *    inside the camera's own trail. The chase camera rides one boom behind
 *    the ship, so a body authored to pass closer than that flies between
 *    the camera and the ship — or through the camera's own viewpoint —
 *    instead of past the bow. Below ~250 km of rendered radius that is
 *    every pass the clearance floor alone would author.
 *
 *  Where a floor binds, the aim may swing past ARRIVAL_MAX_OFFAXIS_DEG
 *  (≤ ~27° in the catalog, at the tightest parks — Styx and Kerberos;
 *  pinned by the ladder test). A ray aimed b off-center passes the
 *  center at b·cos(offAxis), so an exact miss of m needs
 *  b = m·d/√(d²−m²). The standoff keeps d well above m in the whole
 *  catalog, but that is a property of the catalog, not of the construction:
 *  a park pulled inside the miss would make the root imaginary, so that case
 *  aims straight at the body, which is what a park that close already looks
 *  like. */
function impactParameterAU(inp: ArrivalInputs, dist: number): number {
  const collisionR = moonCollisionRadius(inp.renderedR, inp.shipClearance);
  const missM = Math.max(collisionR * 1.15, CRUISE_CAM_DIST_AU);
  if (dist <= missM) return 0;
  const clearB = (missM * dist) / Math.sqrt(dist * dist - missM * missM);
  return Math.max(
    Math.min(
      inp.renderedR * ARRIVAL_IMPACT_RADII,
      dist * Math.sin(ARRIVAL_MAX_OFFAXIS_DEG * DEG2RAD),
    ),
    clearB,
  );
}

/** Where the target's center will be at closest approach: the one-shot aim
 *  lead. Without it the pass geometry is drift-luck — Mercury moves ~10% of
 *  its own impact parameter during an approach (into the measured hover
 *  band), and Mars's orbital motion is what turned the old dead-center aim
 *  into a 130 km graze. Zero/absent velocity reproduces the un-led aim.
 *
 *  The glide the estimate integrates ends at the authored pass altitude, so
 *  it reads the impact parameter rather than a fixed multiple of the mesh:
 *  where a floor outranks the 1.8-radii composition the ship levels off far
 *  higher than 0.8 rendered radii, and an estimate that still integrated
 *  down to 0.8 runs several seconds long — at moonlet scale that is a lead
 *  wide enough to throw the flown perigee off the authored miss by a
 *  quarter. Where the composition binds, b − R IS 0.8 R and nothing moves. */
function ledTargetPos(inp: ArrivalInputs, position: THREE.Vector3): THREE.Vector3 {
  const vel = inp.targetVelAUPerS;
  if (!vel || vel.lengthSq() === 0) return inp.targetPos.clone();
  const dist = position.distanceTo(inp.targetPos);
  const surfaceDist0 = dist - inp.renderedR;
  const passHeight = Math.max(
    impactParameterAU(inp, dist) - inp.renderedR,
    inp.renderedR * 0.25,
  );
  const passS = estimatePassDurationS(
    surfaceDist0, passHeight, inp.commandedAUPerS ?? Infinity,
  );
  return inp.targetPos.clone()
    .addScaledVector(vel, passS * (inp.timeRate ?? 1));
}

/** The tail every drive-by pose ends with, planet or moon: the drop, the aim,
 *  and the two figures derived from them — the impact parameter the pass is
 *  authored around and the led centre the aim was taken against. Both builders
 *  finish here so a change to what a pose carries cannot land in one search
 *  and not the other. */
function flybyPose(
  inp: ArrivalInputs,
  position: THREE.Vector3,
  aimPoint: THREE.Vector3,
): ArrivalPose {
  return {
    position,
    aimPoint,
    impactParameterAU: impactParameterAU(inp, position.distanceTo(inp.targetPos)),
    aimCenter: ledTargetPos(inp, position),
  };
}

/** The moons' flyby aim for a given drop: perp toward the parent so the moon
 *  slides to the opposite third and the two flank the frame; the forward ray
 *  is checked against the parent's HARD collision sphere only (ring moons
 *  orbit entirely inside the ring-aware clearance, where no aim could pass
 *  such a test and none needs to — the ship has no ring collisions and
 *  skimming them is the best view in the app). The flip is best-effort: on
 *  the outward-radial fallback the parent sits dead ahead past the moon,
 *  where BOTH sides of a close flyby can point inside it (Pan) — the flyby
 *  still misses the moon, and the planet pushback is the backstop. */
function moonFlybyAim(inp: ArrivalInputs, position: THREE.Vector3): THREE.Vector3 {
  const { targetPos, parentPos } = inp;
  const dist = position.distanceTo(targetPos);
  const b = impactParameterAU(inp, dist);
  const led = ledTargetPos(inp, position);

  const viewDir = targetPos.clone().sub(position).normalize();
  const toParent = parentPos.clone().sub(position);
  let perp = toParent.clone().addScaledVector(viewDir, -toParent.dot(viewDir));
  if (perp.lengthSq() < 1e-18) perp = new THREE.Vector3().crossVectors(viewDir, new THREE.Vector3(0, 1, 0));
  if (perp.lengthSq() < 1e-18) perp = new THREE.Vector3().crossVectors(viewDir, new THREE.Vector3(1, 0, 0));
  perp.normalize();

  let aimPoint = led.clone().addScaledVector(perp, b);
  if (rayPassesNear(position, aimPoint, parentPos, inp.parentCollision * 1.1)) {
    perp.multiplyScalar(-1);
    aimPoint = led.clone().addScaledVector(perp, b);
  }
  return aimPoint;
}

function poseLaneScore(
  inp: ArrivalInputs,
  position: THREE.Vector3,
  aimPoint: THREE.Vector3,
): number {
  return scoreApproachLane(
    position,
    aimPoint,
    inp.targetPos,
    inp.renderedR,
    inp.laneBodies ?? [],
    inp.commandedAUPerS ?? Infinity,
    inp.timeRate ?? 1,
    LANE_EXIT_DIST_RADII * inp.renderedR,
  );
}

function poseLaneDetail(
  inp: ArrivalInputs,
  position: THREE.Vector3,
  aimPoint: THREE.Vector3,
): LaneDetail {
  return scoreApproachLaneDetail(
    position,
    aimPoint,
    inp.targetPos,
    inp.renderedR,
    inp.laneBodies ?? [],
    inp.commandedAUPerS ?? Infinity,
    inp.timeRate ?? 1,
    LANE_EXIT_DIST_RADII * inp.renderedR,
  );
}

/** True when the aim ray keeps the authored clearance from the target's
 *  ring sheet: its closest approach to the center holds at least
 *  RING_MIN_PASS_ALTITUDE_RADII of plane altitude, and its ring-plane
 *  crossing (if any falls inside the pass corridor) lands outside the
 *  annulus — never a punch through the visible sheet. */
function rayClearsRingSheet(
  position: THREE.Vector3,
  aimPoint: THREE.Vector3,
  targetPos: THREE.Vector3,
  normal: THREE.Vector3,
  renderedR: number,
  ringInnerAU: number,
  ringOuterAU: number,
): boolean {
  const u = aimPoint.clone().sub(position);
  if (u.lengthSq() < 1e-24) return false;
  u.normalize();
  const rel = position.clone().sub(targetPos);

  // Plane altitude at the pass (closest approach to the center).
  const tClosest = -rel.dot(u);
  const atPass = rel.clone().addScaledVector(u, Math.max(tClosest, 0));
  if (Math.abs(atPass.dot(normal)) < RING_MIN_PASS_ALTITUDE_RADII * renderedR) {
    return false;
  }

  // Sheet crossing inside the pass corridor.
  const denom = u.dot(normal);
  if (Math.abs(denom) < 1e-12) {
    // Ray parallel to the sheet: clear only if it flies above/below it.
    return Math.abs(rel.dot(normal)) >= RING_MIN_PASS_ALTITUDE_RADII * renderedR;
  }
  const tCross = -rel.dot(normal) / denom;
  if (tCross < 0 || tCross > position.distanceTo(targetPos) * 2.5) return true;
  const crossRadius = rel.clone().addScaledVector(u, tCross).length();
  return crossRadius < ringInnerAU * 0.95 || crossRadius > ringOuterAU * 1.05;
}

/** A planet-fan candidate that survived the ring filter with a dirty lane. */
interface DirtyLane {
  position: THREE.Vector3;
  aimPoint: THREE.Vector3;
  /** Off-sun angle of the drop, radians. */
  cost: number;
  lane: number;
  approach: number;
}

/** Off-sun angles closer than this are equal: mirror-image candidates
 *  (±azimuth) share one up to rounding, and fan order decides between them. */
const DROP_COST_TIE_RAD = 1e-12;

/**
 * The planet fan's fallback when no lane is clean, over the dirty survivors
 * of both nets in fan order (narrow net first, each net by off-sun angle).
 *
 * Candidates whose approach no moon brakes (approach ≥ LANE_APPROACH_GATE)
 * outrank the rest. Among them, each pass is flown braked to
 * BRAKED_EXIT_DIST_RADII (brakedExitSeconds), and the most lit candidate
 * whose crawl is within LANE_EXIT_BAND_S of the shortest ships; equal
 * off-sun angles keep fan order. A run that never got out ranks last, and
 * if none did, they tie and the most lit ships. The whole-run lane score
 * cannot rank these: it is the single worst moment of a run cut at
 * LANE_EXIT_DIST_RADII and flown at the unbraked pace, so it neither sees a
 * moon past that horizon nor how long a slowed ship lingers. Ranked on it,
 * a Uranus arrival on 2028-04-26 at 14:14:04 UTC would ship a lane 60° off
 * the Sun that crawls for about 14 s after the pass, where a lane 20° off
 * crawls for about 2 s.
 *
 * If no candidate passes the gate, the best whole-run lane ships, ties
 * keeping fan order: within a net the more lit, and the narrow net ahead of
 * the wide one.
 */
function pickDirtyLane(inp: ArrivalInputs, dirty: readonly DirtyLane[]): DirtyLane | null {
  if (dirty.length === 0) return null;
  const gated = dirty.filter((c) => c.approach >= LANE_APPROACH_GATE);
  if (gated.length === 0) {
    return dirty.reduce((best, c) => (c.lane > best.lane ? c : best));
  }
  const exits = gated.map((c) => brakedExitSeconds(
    c.position,
    c.aimPoint,
    inp.targetPos,
    inp.renderedR,
    inp.laneBodies ?? [],
    inp.commandedAUPerS ?? Infinity,
    inp.timeRate ?? 1,
    BRAKED_EXIT_DIST_RADII * inp.renderedR,
  ));
  // Exits are whole steps of the simulation; the slack only absorbs the
  // rounding in summing them. An all-Infinity set passes the test whole.
  const shortest = Math.min(...exits);
  let pick: DirtyLane | null = null;
  for (let i = 0; i < gated.length; i++) {
    if (exits[i] > shortest + LANE_EXIT_BAND_S + 1e-9) continue;
    if (!pick || gated[i].cost < pick.cost - DROP_COST_TIE_RAD) pick = gated[i];
  }
  return pick;
}

/**
 * The planets' drive-by: candidate drop directions fan off the sunward
 * radial (lit face first), each staged with the flyover composition —
 * scene-up perp, so the terrain slides UNDER the frame, deterministic at
 * every epoch; ringed planets swing the perp to the ring-plane normal so a
 * hands-off pass looks down on the ring system opening below (sign chosen
 * once, toward scene-up). A candidate is rejected outright if its aim ray
 * would cross the ring sheet inside the annulus or fly it edge-on (Uranus
 * near solstice: the sun line approaches the ring pole, no over-the-rings
 * pass exists from there, and the fan's elevation steps rotate the approach
 * off the sun line instead). No candidate sits past
 * PLANET_DROP_MAX_OFF_SUN_DEG, in either net. Among survivors the first
 * lane-clean candidate (score ≥ LANE_CLEAN_RATIO against the target's
 * satellites) wins. A satellite system packed inside the pass (Neptune's
 * and Uranus's inner moons sit where every perigee goes) leaves no lane
 * clean, and then pickDirtyLane decides, over both nets: an approach no moon
 * brakes first, because the approach is the part the user watches; then,
 * among those, the most lit of the passes that crawl least once the
 * approach is over. If the ring filter rejects the whole fan (unreachable
 * for the catalog's tilts), the candidate with the most ring-plane altitude
 * ships, and with no candidate at all the plain sunward flyover ships
 * rather than failing the jump.
 */
function planetFlybyPose(inp: ArrivalInputs): ArrivalPose {
  const { targetPos, renderedR } = inp;
  const dist = arrivalStandoffAU(inp);
  const sunDir = targetPos.clone().multiplyScalar(-1);
  if (sunDir.lengthSq() < 1e-8) sunDir.set(-1, 0.25, 0);
  sunDir.normalize();

  // Orthobasis around the sun line for the candidate fan.
  const e1 = new THREE.Vector3().crossVectors(FLIGHT_UP_SCENE, sunDir);
  if (e1.lengthSq() < 1e-12) e1.crossVectors(new THREE.Vector3(1, 0, 0), sunDir);
  e1.normalize();
  const e2 = new THREE.Vector3().crossVectors(sunDir, e1).normalize();

  const buildCandidates = (azList: readonly number[], elList: readonly number[]) => {
    const out: { dir: THREE.Vector3; cost: number }[] = [];
    for (const azDeg of azList) {
      for (const elDeg of elList) {
        const az = azDeg * DEG2RAD;
        const el = elDeg * DEG2RAD;
        const dir = sunDir.clone().multiplyScalar(Math.cos(az) * Math.cos(el))
          .addScaledVector(e1, Math.sin(az) * Math.cos(el))
          .addScaledVector(e2, Math.sin(el))
          .normalize();
        const cost = Math.acos(THREE.MathUtils.clamp(dir.dot(sunDir), -1, 1));
        if (cost > PLANET_DROP_MAX_OFF_SUN_DEG * DEG2RAD + 1e-9) continue;
        out.push({ dir, cost });
      }
    }
    out.sort((a, c) => a.cost - c.cost);
    return out;
  };

  // Every dirty survivor of both nets, in fan order, for pickDirtyLane.
  const dirty: DirtyLane[] = [];
  // Fail-closed datum for the (unreachable-in-catalog) case where the ring
  // filter rejects the WHOLE fan: the least-bad candidate is the one whose
  // pass keeps the most ring-plane altitude — never the unvalidated
  // sunward ray, which can be exactly the annulus punch-through the filter
  // exists to forbid.
  let bestRejected: ArrivalPose | null = null;
  let bestRejectedAltitude = -1;
  const tryCandidates = (
    list: readonly { dir: THREE.Vector3; cost: number }[],
  ): ArrivalPose | null => {
    for (const cand of list) {
      const position = targetPos.clone().addScaledVector(cand.dir, dist);
      const aimPoint = planetFlybyAim(inp, position);
      if (inp.ringNormal && !rayClearsRingSheet(
        position, aimPoint, targetPos, inp.ringNormal, renderedR,
        inp.ringInnerAU ?? 0, inp.ringOuterAU ?? 0,
      )) {
        const altitude = ringPassAltitudeAU(position, aimPoint, targetPos, inp.ringNormal);
        if (altitude > bestRejectedAltitude) {
          bestRejectedAltitude = altitude;
          bestRejected = flybyPose(inp, position, aimPoint);
        }
        continue;
      }
      const { lane, approach } = inp.laneBodies?.length
        ? poseLaneDetail(inp, position, aimPoint)
        : { lane: 1, approach: 1 };
      if (lane >= LANE_CLEAN_RATIO) return flybyPose(inp, position, aimPoint);
      dirty.push({ position, aimPoint, cost: cand.cost, lane, approach });
    }
    return null;
  };

  const narrowClean = tryCandidates(buildCandidates(PLANET_DROP_AZ_DEG, PLANET_DROP_EL_DEG));
  if (narrowClean) return narrowClean;
  // Every lit-face-faithful lane is dirty: cast the wide net before settling
  // — leaving the satellite disc's axis costs arrival phase but removes the
  // handover dance outright wherever a clean corridor exists on the lit half.
  const wideClean = tryCandidates(
    buildCandidates(PLANET_DROP_WIDE_AZ_DEG, PLANET_DROP_WIDE_EL_DEG),
  );
  if (wideClean) return wideClean;
  const fallback = pickDirtyLane(inp, dirty);
  if (fallback) return flybyPose(inp, fallback.position, fallback.aimPoint);
  if (bestRejected) return bestRejected;
  const position = targetPos.clone().addScaledVector(sunDir, dist);
  return flybyPose(inp, position, planetFlybyAim(inp, position));
}

/** Ring-plane altitude of the aim ray's closest approach to the center. */
function ringPassAltitudeAU(
  position: THREE.Vector3,
  aimPoint: THREE.Vector3,
  targetPos: THREE.Vector3,
  normal: THREE.Vector3,
): number {
  const u = aimPoint.clone().sub(position);
  if (u.lengthSq() < 1e-24) return 0;
  u.normalize();
  const rel = position.clone().sub(targetPos);
  const atPass = rel.clone().addScaledVector(u, Math.max(-rel.dot(u), 0));
  return Math.abs(atPass.dot(normal));
}

/** The flyover aim for one planet drop: scene-up perp (ringless) or the
 *  ring-normal perp, offset by the shared impact parameter from the led
 *  center. The perp's SIGN is chosen so its projection carries non-negative
 *  screen-up — aim above the target, planet slides UNDER the frame. Passing
 *  over vs under the ring plane is compositionally symmetric, but an aim
 *  BELOW the target parks the arrival with the planet clipped off the top
 *  of the frame for the whole first stretch (caught on a live Uranus
 *  epoch whose projected ring normal pointed down-screen). Deterministic:
 *  pure function of the jump geometry. */
function planetFlybyAim(inp: ArrivalInputs, position: THREE.Vector3): THREE.Vector3 {
  const viewDir = inp.targetPos.clone().sub(position).normalize();
  const dist = position.distanceTo(inp.targetPos);
  const b = impactParameterAU(inp, dist);
  const led = ledTargetPos(inp, position);

  const screenUp = FLIGHT_UP_SCENE.clone()
    .addScaledVector(viewDir, -FLIGHT_UP_SCENE.dot(viewDir));
  let perp: THREE.Vector3;
  if (inp.ringNormal) {
    perp = inp.ringNormal.clone()
      .addScaledVector(viewDir, -inp.ringNormal.dot(viewDir));
    if (perp.lengthSq() < 1e-12) perp = screenUp.clone();
    else if (perp.dot(screenUp) < 0) perp.multiplyScalar(-1);
  } else {
    perp = screenUp.clone();
  }
  if (perp.lengthSq() < 1e-12) {
    perp = new THREE.Vector3().crossVectors(viewDir, new THREE.Vector3(1, 0, 0));
  }
  perp.normalize();
  return led.addScaledVector(perp, b);
}

/** Headroom on the pass-geometry standoff so the aim's off-axis clamp never
 *  sits at float equality with the authored impact parameter. */
const PASS_GEOMETRY_HEADROOM = 1.02;

/** The distance at which the composition ceiling (ARRIVAL_MAX_OFFAXIS_DEG)
 *  still permits the full authored pass: closer, the aim clamp starts
 *  shaving the impact parameter toward the measured hover band. Planets
 *  derive their whole standoff from this (~8.8 radii — the successor to the
 *  legacy 8, now structural); for every catalog moon the apparent-size law
 *  already stands farther out, pinned by the sweep test. */
export function passGeometryMinAU(renderedR: number): number {
  return PASS_GEOMETRY_HEADROOM *
    (ARRIVAL_IMPACT_RADII * renderedR) / Math.sin(ARRIVAL_MAX_OFFAXIS_DEG * DEG2RAD);
}

/**
 * Estimated real seconds from the drop to closest approach: the governed
 * glide's e-fold from the arrival surface distance down to the pass height,
 * preceded by a dialed-speed coast where the far-field law exceeds the
 * commanded cap (the giants — their law at the standoff can be 5× the
 * dialed 25,000 km/s). Feeds the one-shot aim lead; a coarse estimate is
 * fine (the lead is a correction term, and mis-estimating it by 20% moves
 * the pass by a fraction of the drift it removes).
 */
export function estimatePassDurationS(
  surfaceDist0AU: number,
  passHeightAU: number,
  commandedAUPerS: number,
): number {
  const s0 = Math.max(surfaceDist0AU, 1e-12);
  const sPass = Math.min(Math.max(passHeightAU, 1e-12), s0);
  const k = BODY_APPROACH_K_PER_S;
  // Coast ends where the glide law undercuts the dial — but never short of
  // the pass height itself: a dial slower than K x passHeight coasts the
  // whole way in, and the glide term must not resurrect distance already
  // covered.
  const sCoastEnd = Number.isFinite(commandedAUPerS) && commandedAUPerS > 0
    ? Math.min(Math.max(commandedAUPerS / k, sPass), s0)
    : s0;
  const coastS = sCoastEnd < s0 ? (s0 - sCoastEnd) / commandedAUPerS : 0;
  const glideS = (1 / k) * Math.log(Math.max(sCoastEnd / sPass, 1));
  return coastS + glideS;
}

/**
 * Lane score for one candidate approach: how much of the target's own
 * arrival pacing survives the presence of other governed bodies. Simulates
 * the pass along the straight drop→aim ray under min(commanded, target law)
 * pacing, propagates every lane body linearly at the live clock rate, and
 * takes the worst ratio of
 *   min(commanded, targetCap, laneBodyCap) / min(commanded, targetCap)
 * over the whole run — 1.0 means the target's law is the min from frame one
 * (the arrival never reads another body's brakes), the measured Deimos
 * incident scores ~0.24. Within each step the closest approach to a moving
 * body is solved on the RELATIVE segment, so a fast inner moon can't slip
 * between samples. The run continues past closest approach to `exitDistAU`
 * on the receding leg (a body parked on the exit lane governs the departure
 * — the ship is closing on it even while it recedes from the target).
 */
export function scoreApproachLane(
  dropPos: THREE.Vector3,
  aimPoint: THREE.Vector3,
  targetPos: THREE.Vector3,
  targetSurfaceRadiusAU: number,
  laneBodies: readonly LaneBody[],
  commandedAUPerS: number,
  timeRate: number,
  exitDistAU: number,
): number {
  return scoreApproachLaneDetail(
    dropPos, aimPoint, targetPos, targetSurfaceRadiusAU,
    laneBodies, commandedAUPerS, timeRate, exitDistAU,
  ).lane;
}

/** Time step of the lane simulations. */
const LANE_SIM_STEP_S = 0.2;

/** Step budget of a lane simulation, derived from the pass itself: twice the
 *  estimated glide down to perigee plus a minute of slack, plus `exitLegS`
 *  for a run followed further out than the lane score's, at least 2 minutes
 *  and at most 20 of flight. A slow dial's pass outruns the cap, and a run
 *  that truncates is scored fail-closed by its caller. */
function laneSimMaxSteps(
  surfaceDist0AU: number,
  targetSurfaceRadiusAU: number,
  commandedAUPerS: number,
  exitLegS: number,
): number {
  const estimateS = estimatePassDurationS(
    surfaceDist0AU, targetSurfaceRadiusAU * 0.5, commandedAUPerS,
  );
  return Math.min(
    Math.max(Math.ceil((estimateS * 2 + exitLegS + 60) / LANE_SIM_STEP_S), 600),
    6000,
  );
}

/** One lane simulation, read two ways. */
export interface LaneDetail {
  /** The whole-run lane score: what scoreApproachLane returns. */
  lane: number;
  /** The approach glide alone, on flyby-probe's own measure: the lowest
   *  speed / (K × height above the target) while a lane body's cap binds
   *  (below the target's pacing, which never exceeds the dial), over the
   *  approach window (still closing, between 0.8 of the drop distance and
   *  2.5 target radii from the centre). 1 when no lane body binds there.
   *  Unlike the lane, it ignores perigee and the exit leg, and it compares
   *  against the target's own law rather than the dialed pacing: the test
   *  LANE_APPROACH_GATE applies. Unlike the lane it is NOT fail-closed: a
   *  run that truncates (a slow dial) reads only the steps it simulated, so
   *  a window it never reached reads 1. */
  approach: number;
}

/** scoreApproachLane plus the approach measure, from the same run. */
export function scoreApproachLaneDetail(
  dropPos: THREE.Vector3,
  aimPoint: THREE.Vector3,
  targetPos: THREE.Vector3,
  targetSurfaceRadiusAU: number,
  laneBodies: readonly LaneBody[],
  commandedAUPerS: number,
  timeRate: number,
  exitDistAU: number,
): LaneDetail {
  if (laneBodies.length === 0) return { lane: 1, approach: 1 };
  const dir = aimPoint.clone().sub(dropPos);
  if (dir.lengthSq() < 1e-24) return { lane: 1, approach: 1 };
  dir.normalize();
  // Zero is a real dial position, not "unlimited": only an absent/invalid
  // input (NaN, negative, Infinity) falls back to the pure glide.
  const commanded = Number.isFinite(commandedAUPerS) && commandedAUPerS >= 0
    ? Math.max(commandedAUPerS, 1e-12)
    : Infinity;
  const k = BODY_APPROACH_K_PER_S;

  // Horizon derived from the pass itself so a slow dial can't outlive a
  // fixed cap; a run that would still truncate is scored FAIL-CLOSED (a
  // truncated simulation proves nothing clean).
  const DT_S = LANE_SIM_STEP_S;
  const dropDist = dropPos.distanceTo(targetPos);
  const surfaceDist0 = dropDist - targetSurfaceRadiusAU;
  const maxSteps = laneSimMaxSteps(surfaceDist0, targetSurfaceRadiusAU, commandedAUPerS, 0);

  const ship = dropPos.clone();
  const prevShip = new THREE.Vector3();
  const toTarget = new THREE.Vector3();
  const bodyPos = new THREE.Vector3();
  const relStart = new THREE.Vector3();
  const relStep = new THREE.Vector3();
  let worst = 1;
  let approach = 1;
  const windowInnerAU = APPROACH_WINDOW_INNER_RADII * targetSurfaceRadiusAU;
  const windowOuterAU = APPROACH_WINDOW_OUTER_SHARE * dropDist;
  let receding = false;
  let elapsed = 0;
  let completed = false;

  for (let step = 0; step < maxSteps; step++) {
    toTarget.copy(targetPos).sub(ship);
    const centerDist = toTarget.length();
    const surfaceDist = centerDist - targetSurfaceRadiusAU;
    const cosTarget = centerDist > 1e-12
      ? toTarget.dot(dir) / centerDist
      : 1;
    const targetCap = governedSpeedCap(
      surfaceDist, targetSurfaceRadiusAU, cosTarget,
      k, BODY_APPROACH_V_MIN_AU_S,
    );
    const pace = Math.min(commanded, targetCap);
    prevShip.copy(ship);
    ship.addScaledVector(dir, pace * DT_S);

    let minBodyCap = Infinity;
    for (const body of laneBodies) {
      // Everything in one synchronized window [elapsed, elapsed + DT]: the
      // body starts the step where the ship does, and the closest approach
      // is solved on the RELATIVE segment, so a fast inner moon can't slip
      // between samples. (Body velocities are TARGET-RELATIVE — the frozen
      // target is the frame; handing bodies the shared heliocentric
      // translation would read as fictitious lane drift.)
      bodyPos.copy(body.pos).addScaledVector(body.velAUPerS, elapsed * timeRate);
      relStart.copy(bodyPos).sub(prevShip);
      relStep.copy(body.velAUPerS).multiplyScalar(DT_S * timeRate)
        .addScaledVector(dir, -pace * DT_S);
      const stepLenSq = relStep.lengthSq();
      const tClosest = stepLenSq > 1e-30
        ? THREE.MathUtils.clamp(-relStart.dot(relStep) / stepLenSq, 0, 1)
        : 0;
      // The ship→body offset at the same in-step moment as the closest
      // approach — the relative segment IS that offset over the window, so
      // both the distance and the approach cosine read one synchronized
      // instant.
      relStart.addScaledVector(relStep, tClosest);
      const closest = relStart.length();
      const bodySurface = closest - body.governedRadiusAU;
      const cosBody = closest > 1e-12
        ? THREE.MathUtils.clamp(relStart.dot(dir) / closest, -1, 1)
        : 1;
      const bodyCap = governedSpeedCap(
        bodySurface, body.governedRadiusAU, cosBody,
        k, BODY_APPROACH_V_MIN_AU_S,
      );
      if (bodyCap < minBodyCap) minBodyCap = bodyCap;
      const withBody = Math.min(pace, bodyCap);
      if (pace > 1e-15) {
        const ratio = withBody / pace;
        if (ratio < worst) worst = ratio;
      }
    }
    // The approach measure: on the closing leg's window, a lane body's cap
    // below the pacing IS the ship's speed, read against the target's own
    // glide law.
    if (!receding && centerDist > windowInnerAU && centerDist < windowOuterAU &&
        minBodyCap < pace) {
      const law = k * Math.max(surfaceDist, 0);
      if (law > 0) {
        const ratio = minBodyCap / law;
        if (ratio < approach) approach = ratio;
      }
    }
    elapsed += DT_S;

    const nowDist = targetPos.distanceTo(ship);
    if (nowDist > centerDist) receding = true;
    if (receding && nowDist - targetSurfaceRadiusAU > exitDistAU) {
      completed = true;
      break;
    }
  }
  return {
    lane: completed ? worst : Math.min(worst, LANE_CLEAN_RATIO - 0.01),
    approach,
  };
}

/**
 * Braked exit for one candidate approach: the seconds the ship spends below
 * LANE_BRAKED_SHARE of the target's own pacing, min(commanded, target cap),
 * everywhere the approach measure does not look: from the drop to the
 * approach window, then from the window's inner edge round perigee and out
 * to `exitDistAU` above the surface on the receding leg. Inside the window
 * the approach gate rules; this measure ranks what the gate leaves open.
 *
 * Unlike the lane score, the ship here flies the braked speed itself,
 * min(target pacing, every lane body's cap), so a moon that holds it back
 * holds it back for as long as it really would, and a ship one moon slowed
 * meets the next one later. Lane bodies move linearly at the live clock
 * rate, as in the lane score. Within each step a body's closest approach is
 * solved on the relative segment, swept at the speed the ship flew on the
 * step before (the speed this step flies is what the sweep decides). It
 * skips the app's easing of a loosening cap (CAP_TRANSITION_TAU_S) and
 * keeps the lane score's coarse step, for cost: ranked on an eased 0.05 s
 * run instead, the planet fan's fallback ships the same lane in more than
 * nine epochs in ten.
 *
 * Returns Infinity for a run that has not reached `exitDistAU` within its
 * step budget: fail-closed, so a truncated run ranks behind every run that
 * finished. A dial too slow to carry the ship that far within the budget
 * gets the same answer at once, without flying the run.
 */
export function brakedExitSeconds(
  dropPos: THREE.Vector3,
  aimPoint: THREE.Vector3,
  targetPos: THREE.Vector3,
  targetSurfaceRadiusAU: number,
  laneBodies: readonly LaneBody[],
  commandedAUPerS: number,
  timeRate: number,
  exitDistAU: number,
): number {
  if (laneBodies.length === 0) return 0;
  const dir = aimPoint.clone().sub(dropPos);
  if (dir.lengthSq() < 1e-24) return 0;
  dir.normalize();
  const commanded = Number.isFinite(commandedAUPerS) && commandedAUPerS >= 0
    ? Math.max(commandedAUPerS, 1e-12)
    : Infinity;
  const k = BODY_APPROACH_K_PER_S;
  const R = targetSurfaceRadiusAU;
  const DT_S = LANE_SIM_STEP_S;

  const dropDist = dropPos.distanceTo(targetPos);
  // The budget adds the exit leg past perigee at the dial, since this run
  // goes further out than the lane score's.
  const maxSteps = laneSimMaxSteps(dropDist - R, R, commandedAUPerS, (exitDistAU + R) / commanded);
  // The ship never flies faster than the dial, so if the dial over the whole
  // budget cannot cover the line from the drop out to `exitDistAU`, the run
  // would truncate: answer now rather than fly it. A system dial at zero
  // leaves a standoff deep in its system (Mars, Earth, Pluto) no speed at
  // all, and flying those runs to the budget cost a jump 50 ms.
  const dropToTarget = targetPos.clone().sub(dropPos);
  const alongToPerigee = dropToTarget.dot(dir);
  const perigeeDistSq = Math.max(dropToTarget.lengthSq() - alongToPerigee * alongToPerigee, 0);
  const exitCenterDist = R + exitDistAU;
  const pathToExitAU = alongToPerigee +
    Math.sqrt(Math.max(exitCenterDist * exitCenterDist - perigeeDistSq, 0));
  if (commanded * maxSteps * DT_S < pathToExitAU * (1 - 1e-6)) return Infinity;
  const windowInnerAU = APPROACH_WINDOW_INNER_RADII * R;
  const windowOuterAU = APPROACH_WINDOW_OUTER_SHARE * dropDist;

  const ship = dropPos.clone();
  const toTarget = new THREE.Vector3();
  const bodyPos = new THREE.Vector3();
  const rel = new THREE.Vector3();
  const relStep = new THREE.Vector3();
  let receding = false;
  let elapsed = 0;
  let lastSpeed = -1;
  let slowSteps = 0;

  for (let step = 0; step < maxSteps; step++) {
    toTarget.copy(targetPos).sub(ship);
    const centerDist = toTarget.length();
    const cosTarget = centerDist > 1e-12 ? toTarget.dot(dir) / centerDist : 1;
    const pace = Math.min(
      commanded,
      governedSpeedCap(centerDist - R, R, cosTarget, k, BODY_APPROACH_V_MIN_AU_S),
    );
    const sweepSpeed = lastSpeed < 0 ? pace : lastSpeed;
    let speed = pace;
    for (const body of laneBodies) {
      bodyPos.copy(body.pos).addScaledVector(body.velAUPerS, elapsed * timeRate);
      rel.copy(bodyPos).sub(ship);
      relStep.copy(body.velAUPerS).multiplyScalar(DT_S * timeRate)
        .addScaledVector(dir, -sweepSpeed * DT_S);
      const stepLenSq = relStep.lengthSq();
      const tClosest = stepLenSq > 1e-30
        ? THREE.MathUtils.clamp(-rel.dot(relStep) / stepLenSq, 0, 1)
        : 0;
      rel.addScaledVector(relStep, tClosest);
      const closest = rel.length();
      const cosBody = closest > 1e-12
        ? THREE.MathUtils.clamp(rel.dot(dir) / closest, -1, 1)
        : 1;
      const bodyCap = governedSpeedCap(
        closest - body.governedRadiusAU, body.governedRadiusAU, cosBody,
        k, BODY_APPROACH_V_MIN_AU_S,
      );
      if (bodyCap < speed) speed = bodyCap;
    }
    const inWindow = !receding && centerDist > windowInnerAU && centerDist < windowOuterAU;
    if (!inWindow && pace > 1e-15 && speed / pace < LANE_BRAKED_SHARE) slowSteps++;

    ship.addScaledVector(dir, speed * DT_S);
    lastSpeed = speed;
    elapsed += DT_S;
    const nowDist = targetPos.distanceTo(ship);
    if (nowDist > centerDist) receding = true;
    if (receding && nowDist - R > exitDistAU) return slowSteps * DT_S;
  }
  return Infinity;
}

/** Standoff for a Sun teleport, in photosphere radii: 8 puts a ~14° disc in
 *  front of the chase camera — the visual weight a planet jump's 8-radii
 *  standoff gives — while sitting far outside the 1.2-radius governor shell,
 *  so the arrival glides instead of binding. */
export const SUN_ARRIVAL_RADII = 8;

/**
 * Pose for a Sun teleport: park on the player's OWN radial at the standoff,
 * looking at the heliocenter (the Sun is the world frame's origin). Keeping
 * the radial means the jump never swings the player around the Sun — the sky
 * they left stays behind them. A player exactly at the origin (unreachable in
 * practice) falls back to a fixed direction instead of normalizing zero.
 */
export function sunArrivalPose(
  playerPos: THREE.Vector3,
  sunRadiusAU: number,
): { position: THREE.Vector3; lookTarget: THREE.Vector3 } {
  const dist = sunRadiusAU * SUN_ARRIVAL_RADII;
  const dir = playerPos.lengthSq() > 1e-12
    ? playerPos.clone().normalize()
    : new THREE.Vector3(-1, 0.25, 0).normalize();
  return { position: dir.multiplyScalar(dist), lookTarget: new THREE.Vector3(0, 0, 0) };
}

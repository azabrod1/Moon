// Covers PlanetFactory AND world/textureLadder: the ladder was carved out of
// the factory, and its tests stayed here because the file-scoped THREE mock
// below and the fixtures around it are shared by both halves. Splitting them
// is a move of its own, not a side effect of this one.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectLateDetailMap,
  createLateTextureSlot,
  createMoonMeshes,
  createPlanetMesh,
  FALLBACK_AFTER_FAILURES,
  loadTexture,
  lodMeasurementRelevant,
  makeGeometryUpgrade,
  markStreamedGround,
  needsGeometryUpgrade,
  prebuildGeometryStep,
  geometryPrebuildShown,
  shapeMoonGeometry,
  sphereWidthSegments,
  synthCraterShare,
  upgradeGeometryOnApproach,
  wearsGroundField,
  smoothsMagnifiedMap,
  parseMapSmoothMode,
  planetArchetype,
  moonArchetype,
  wantsGeometryPrebuild,
  wireEarthLateDetail,
  EARTH_CLOUD_SHELL_SCALE,
  EARTH_NIGHT_SHELL_SCALE,
  GEOMETRY_PREBUILD_WITHIN_RADII,
  type GeometryUpgrade,
  type MoonMesh } from './PlanetFactory';
import { groundIndexOf, layGroundIndex, type GroundIndex } from './world/groundCull';
import { buildFineSphereArrays } from './world/fineSphereArrays';
import { MOON_SHAPES, moonShapeFor, moonShapeRadius, shapedFirstSegments, type MoonShape } from './world/moonShape';
import { fineSphereWorkerReady, setFineSphereRoundTrip, type FineSphereReply, type FineSphereRequest } from './world/fineSpheres';
import {
  applyColorTierTexture,
  applyNormalTierTexture,
  armArrivalWarmGoal,
  arrivalUpgradeTier,
  arrivalWarmGoalsExpired,
  bindKtx2TierLoader,
  canAttempt,
  cancelTextureUpgrade,
  cancelNormalUpgrade,
  disarmArrivalWarmGoal,
  pumpArrivalWarmGoal,
  resolveTierFile,
  makeNormalUpgrade,
  normalUpgradePending,
  upgradeNormalOnApproach,
  earnedUpgradeTier,
  firstUpgradeTier,
  initialColorTierRank,
  appliedTierGpuBytes,
  appliedNormalHeldBytes,
  appliedTierHeldBytes,
  bindTierAdmission,
  bootMapGpuBytes,
  cancelTierRelease,
  expireTierRelease,
  ladderMapReferenceWidth,
  reachableTopTier,
  releaseBandFraction,
  releaseColorTier,
  releaseDue,
  releaseDwellMs,
  releaseExpired,
  releaseCandidate,
  releaseOffer,
  RestoreQueue,
  SwapSlot,
  RELEASE_ABANDON_MARGIN,
  abandonDiscretionaryRelease,
  abandonReleaseWithoutReason,
  handBackFor,
  releaseTargetTier,
  releaseUpgradeSource,
  startTierRelease,
  buildRestoreQueue,
  takeRestoreRefetch,
  tierUploadBytes,
  trackReleaseBand,
  RELEASE_ATTEMPT_TIMEOUT_MS,
  RELEASE_BAND_DIVISOR,
  RELEASE_REEARN_GRACE_MS,
  RESTORE_STANDIN_WIDTH,
  type TierAdmission,
  makeTextureUpgrade,
  sharpestReachableMapWidth,
  materialColorMap,
  materialColorWidth,
  needsUpgradeCover,
  resolveUpgradeTier,
  setUpgradeTextureLoader,
  shouldApplyColorTier,
  TEXTURE_UPGRADE_TIERS,
  TIER_RANK,
  upgradeComplete,
  upgradeTextureOnApproach,
  UPGRADE_TRIGGER_FRACTION,
  upgradeTriggerFraction,
  type TextureUpgrade,
} from './world/textureLadder';
import { equirectMapGpuBytes, retainedSourceBytes, textureGpuBytes } from './world/textureBytes';
import { retryDelayMs, urlSpread } from './world/textureRetryPolicy';
import { TIER_MAP_WIDTH, type TextureTier } from './world/texturePolicy';
import { ladderCeilingBytes, planRelease, sectorBudgetBytes, UNMEASURED_DESKTOP_PROFILE, UNMEASURED_TOUCH_PROFILE, type ReleaseCandidate } from './world/gpuEnvelope';
import { cloudFieldPoolBytes } from './world/cloudField';
import { GROUND_LEAF_SEGMENTS, SECTOR_NIGHT_SETS, SECTOR_SETS, sectorSetGpuBytes } from './world/sectorStreamer';
import {
  AIR_LOOKUP_RADIUS,
  applyNightLift,
  augmentSurfaceMaterial,
  bindSurfaceAir,
  createSurfaceAirFx,
  NIGHT_LIFT_STRENGTH,
  nightLiftUniform,
  seaWindOn,
  setSurfaceMapSmooth,
  surfaceGroundField,
  surfaceMapSmooth,
  surfaceMapSmoothRule,
  surfaceShadingArgsOf,
  type SurfaceArchetype,
} from './world/surfaceShading';
import { surfaceDetailTexture, surfaceGroundTexture } from './world/surfaceDetailNoise';
import { PLANETS, PLUTO } from './planets/planetData';
import { MOONS } from './planets/moonData';
import { seaWindTexture } from './world/seaWind';
import {
  createEarthNightSectorMaterial,
  createEarthNightShellMaterial,
} from './world/earthNightMaterial';
import { ATMOSPHERE_TABLE_SIZES_FULL, atmosphereParams } from './world/atmosphereModel';
import { bindTextureWarmer, pumpTextureWarmQueue, queueTextureWarm, resetTextureWarmer } from './world/textureWarmer';
import {
  climbedToFourK,
  disposeTrackedMaterials,
  ladderHandle,
  mapTexture,
  onStandin,
  recordWarmUploads,
  rungTexture,
  settleRungUpload,
  startAttempt,
  trackMaterial,
  watchDispose,
  withMaxTextureSize,
  type StandardUpgrade,
} from './testing/upgradeHarness';

/** What takeRestoreRefetch took: the handle, and the reason it was taken for. */
const took = (r: ReturnType<typeof takeRestoreRefetch>) => r && { up: r.entry.up, reason: r.reason };

beforeEach(() => {
  withMaxTextureSize(8192);
  // The ladder assigns a rung from the warm queue's callback, so every suite
  // that expects a map to land needs a pump that can drain.
  recordWarmUploads();
});

afterEach(() => {
  disposeTrackedMaterials();
  withMaxTextureSize(4096); // the pre-capture default
  resetTextureWarmer();
});

describe('upgrade ladders', () => {
  it('gives the Moon and the cloud deck an 8K goal', () => {
    expect(ladderHandle('moon').tiers).toEqual(['4k', '8k']);
    expect(ladderHandle('moon').effectiveMaxTier).toBe('8k');
    expect(ladderHandle('earthClouds').tiers).toEqual(['4k', '8k']);
    expect(ladderHandle('earthClouds').effectiveMaxTier).toBe('8k');
  });

  it('caps the cloud deck at 4K on a touch device, and caps nothing else', () => {
    // The one cap that is not about memory: a full-screen transparent shell
    // at 8K is shaded per pixel over the whole globe, on the devices with the
    // least fill rate to spend. The Moon's 8K is a memory question, and the
    // envelope answers it wherever it is asked.
    withMaxTextureSize(16384, true);
    expect(ladderHandle('earthClouds').effectiveMaxTier).toBe('4k');
    expect(resolveUpgradeTier(ladderHandle('earthClouds'), '8k')).toBe('4k');
    expect(ladderHandle('moon').effectiveMaxTier).toBe('8k');
    // Desktop keeps both goals.
    withMaxTextureSize(16384, false);
    expect(ladderHandle('moon').effectiveMaxTier).toBe('8k');
    expect(ladderHandle('earthClouds').effectiveMaxTier).toBe('8k');
  });

  it('builds no ladder for a key with nothing higher on disk', () => {
    // Earth's day map ships one resolution only: nothing may ever request a
    // 4k/ or 8k/ URL for it.
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    expect(makeTextureUpgrade('earthDay', mat)).toBeUndefined();
    expect(makeTextureUpgrade('uranus', mat)).toBeUndefined();
    expect(makeTextureUpgrade('neptune', mat)).toBeUndefined();
    expect(makeTextureUpgrade(undefined, mat)).toBeUndefined();
  });

  it('ships one 4K step for Venus and Saturn (their SSS sources passed the same-product gate)', () => {
    for (const key of ['venus', 'saturn']) {
      const mat = new THREE.MeshStandardMaterial();
      trackMaterial(mat);
      expect(makeTextureUpgrade(key, mat)?.tiers, key).toEqual(['4k']);
    }
  });

  it('ships a 4K and an 8K rung for Mercury, both cut from the MESSENGER mosaic', () => {
    // Both are containers, so they exist only for a session with a
    // transcoder; without one Mercury has no rung at all, since the SSS 4K
    // webp the old rung was transcoded from was a different product.
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    expect(makeTextureUpgrade('mercury', mat)).toBeUndefined();
    bindKtx2TierLoader(() => {}, true);
    try {
      expect(makeTextureUpgrade('mercury', mat)?.tiers).toEqual(['4k', '8k']);
    } finally {
      bindKtx2TierLoader(null);
    }
  });

  it('settles at the ceiling a 4096-cap device can hold, without re-arming', () => {
    withMaxTextureSize(4096);
    const up = ladderHandle('moon');
    expect(up.effectiveMaxTier).toBe('4k');
    expect(resolveUpgradeTier(up, '8k')).toBe('4k');
    up.appliedTier = '4k';
    // Goal reached as far as this device is concerned — no further fetch, so
    // the trigger can't spin on a tier the GPU could never hold.
    expect(resolveUpgradeTier(up, '8k')).toBeNull();
    expect(canAttempt(up, 0)).toBe(false);
  });

  it('makes no handle at all below 4096', () => {
    withMaxTextureSize(2048);
    const up = ladderHandle('moon');
    expect(firstUpgradeTier(up)).toBeNull();
    expect(canAttempt(up, 0)).toBe(false);
    expect(needsUpgradeCover(up)).toBe(false);
  });

  it('resolves the device ceiling once, at creation', () => {
    const up = ladderHandle('moon');
    expect(up.effectiveMaxTier).toBe('8k');
    // Caps are captured before any handle exists; re-reading them later would
    // make a handle's ceiling drift under it. Every reader must go through the
    // stored ceiling, not the live cap.
    withMaxTextureSize(2048);
    expect(up.effectiveMaxTier).toBe('8k');
    expect(firstUpgradeTier(up)).toBe('4k');
    expect(canAttempt(up, 0)).toBe(true);
  });
});

describe('screen-fraction band policy', () => {
  it('climbs one rung at a time from the boot map, even when the top is earned', () => {
    const up = ladderHandle('moon');
    const earned = earnedUpgradeTier(up, 0.35);
    expect(earned).toBe('8k');
    // The first rung is a quarter of the bytes, so the body sharpens seconds
    // sooner; a flyby that leaves before it applies never pays for the top
    // tier; and a phone whose 8K decode dies still holds the 4K it climbed
    // through. The top tier follows the moment the rung has applied.
    expect(resolveUpgradeTier(up, earned!)).toBe('4k');
    up.appliedTier = '4k';
    expect(resolveUpgradeTier(up, earned!)).toBe('8k');
  });

  it('stages the ladder when the approach crosses the lower fraction first', () => {
    const up = ladderHandle('moon');
    expect(earnedUpgradeTier(up, 0.2)).toBe('4k');
    up.appliedTier = '4k';
    expect(earnedUpgradeTier(up, 0.35)).toBe('8k');
    expect(resolveUpgradeTier(up, '8k')).toBe('8k');
  });

  it('earns nothing for a body still small on screen', () => {
    expect(earnedUpgradeTier(ladderHandle('moon'), 0.1)).toBeNull();
  });

  it('gives a single-step ladder its one tier', () => {
    expect(earnedUpgradeTier(ladderHandle('mars'), 0.9)).toBe('4k');
  });

  it('holds the cloud deck at 4K until Earth is close, past the telescope gate', () => {
    // The deck's 8K is for the close approach, where the 16K ground sectors
    // arrive; the Moon's 0.22 gate would fetch it for every boot-view Earth.
    const up = ladderHandle('earthClouds');
    expect(upgradeTriggerFraction('earthClouds', '8k')).toBeGreaterThan(UPGRADE_TRIGGER_FRACTION['8k']!);
    expect(upgradeTriggerFraction('earthClouds', '4k')).toBe(UPGRADE_TRIGGER_FRACTION['4k']);
    expect(upgradeTriggerFraction('moon', '8k')).toBe(UPGRADE_TRIGGER_FRACTION['8k']);
    expect(earnedUpgradeTier(up, 0.3)).toBe('4k');
    expect(earnedUpgradeTier(up, 0.9)).toBe('8k');
    // The measurement skip agrees: a 4K deck at 0.3 pulls no projection.
    up.appliedTier = '4k';
    const geo = { applied: true } as unknown as Parameters<typeof lodMeasurementRelevant>[0];
    expect(lodMeasurementRelevant(geo, [up], 0.3 * 1000, 1000, null)).toBe(false);
    expect(lodMeasurementRelevant(geo, [up], 0.9 * 1000, 1000, null)).toBe(true);
  });

  it('reaches 8K at the telescope framing the tier exists for', () => {
    // Standing on Earth, the Observatory telescope's default framing puts the
    // Moon at 0.25 of the viewport height. The gate has to sit under that.
    expect(UPGRADE_TRIGGER_FRACTION['8k']).toBeLessThan(0.25);
    expect(earnedUpgradeTier(ladderHandle('moon'), 0.25)).toBe('8k');
  });

  it('needs the fraction strictly past a gate, not merely at it', () => {
    const up = ladderHandle('moon');
    expect(earnedUpgradeTier(up, UPGRADE_TRIGGER_FRACTION['8k']!)).toBe('4k');
    expect(earnedUpgradeTier(up, UPGRADE_TRIGGER_FRACTION['4k']!)).toBeNull();
  });
});

describe('upgrade attempts', () => {
  it('refuses a second fetch while one is in flight', () => {
    const up = ladderHandle('moon');
    startAttempt(up, '4k', 1_000);
    expect(canAttempt(up, 1_500)).toBe(false);
  });

  it('supersedes a fetch at exactly the hung-attempt age, not a moment before', () => {
    const up = ladderHandle('moon');
    startAttempt(up, '4k', 0);
    expect(canAttempt(up, 59_999)).toBe(false);
    expect(canAttempt(up, 60_000)).toBe(true);
  });

  it('keeps a released fetch running so it can still apply', () => {
    const up = ladderHandle('moon');
    const gen = startAttempt(up, '4k', 0);
    cancelTextureUpgrade(up, 'keep', 1_000);
    // Same attempt, same generation: the completion is not stale, so the map
    // applies on a later quiet frame instead of being thrown away.
    expect(up.attempt?.generation).toBe(gen);
    expect(up.retryAtMs).toBeUndefined();
  });

  it('discards an abandoned fetch and retries at exactly the cooldown instant', () => {
    const up = ladderHandle('moon');
    const gen = startAttempt(up, '4k', 0);
    cancelTextureUpgrade(up, 'discard', 1_000);
    // The completion no longer matches the handle, so it disposes itself.
    expect(up.attempt?.generation).not.toBe(gen);
    expect(up.retryAtMs).toBe(9_000);
    expect(canAttempt(up, 8_999)).toBe(false);
    expect(canAttempt(up, 9_000)).toBe(true);
  });
});

describe('arrival cover policy', () => {
  it('covers a body that has not got its first step yet', () => {
    const idle = ladderHandle('moon');
    expect(needsUpgradeCover(idle)).toBe(true);
    const loading = ladderHandle('moon');
    startAttempt(loading, '4k', 0);
    expect(needsUpgradeCover(loading)).toBe(true);
  });

  it('does not cover a fetch that jumped straight to the ceiling', () => {
    // The on-screen trigger can start an 8K fetch on a body still showing its
    // boot map; no landing waits behind a download that size.
    const up = ladderHandle('moon');
    startAttempt(up, '8k', 0);
    expect(needsUpgradeCover(up)).toBe(false);
  });

  it('does not cover a body already on a photo tier reaching for its goal', () => {
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    expect(needsUpgradeCover(up)).toBe(false);
    expect(canAttempt(up, 0)).toBe(true); // the 8K goal still rides the on-screen trigger
  });

  it('leaves a higher step\'s cooldown for the arrival to respect', () => {
    // An arrival clears retryAtMs only where it is covering the work. A failed
    // 8K keeps its cooldown across landings; only a failed first step is
    // retried under the cover.
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    up.retryAtMs = 9_000;
    expect(needsUpgradeCover(up)).toBe(false);
    expect(canAttempt(up, 8_999)).toBe(false);
  });
});

describe('what a fetch puts on the material', () => {
  type Pending = { url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void };
  let pending: Pending[] = [];
  let restore: ((load: never) => void) | null = null;

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** A texture whose decode this test releases by hand, so the window between
   *  arrival and apply — the one cancellation has to survive — is steerable. */
  function arriving(): { tex: THREE.Texture; finishDecode: () => void } {
    const tex = new THREE.Texture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    tex.image = { decode: () => gate };
    return { tex, finishDecode: release };
  }

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.(undefined as never);
    restore = null;
  });

  it('keeps the old map until the new one is uploaded, then applies it', async () => {
    // A map big enough to be uploaded in bands has its GL storage allocated
    // on the frame the pump starts it and its pixels written over the frames
    // after, so a material carrying it any earlier draws unwritten storage —
    // magenta or black over the whole body, mid-approach, on a globe the
    // player is looking at. The upload is queued first and the map lands from
    // the warm callback.
    const uploaded = recordWarmUploads();
    const up = ladderHandle('moon');
    const boot = mapTexture(2048);
    up.material.map = boot;
    up.material.userData.colorTierRank = TIER_RANK['4k'];
    up.appliedTier = '4k'; // past the first rung, the earned top is fetched directly
    upgradeTextureOnApproach(up, '8k', 1_000);
    expect(pending).toHaveLength(1);
    expect(pending[0].url).toMatch(/textures\/8k\/moon\.webp$/);

    const arrival = arriving();
    pending[0].onLoad(arrival.tex);
    arrival.finishDecode();
    await flush();

    // Decoded, admitted, queued — and not on the material.
    expect(materialColorMap(up.material)).toBe(boot);
    expect(up.appliedTier).toBe('4k');
    expect(uploaded).toEqual([]);

    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    expect(uploaded).toEqual([arrival.tex]);
    expect(materialColorMap(up.material)).toBe(arrival.tex);
    expect(up.appliedTier).toBe('8k');
    expect(up.attempt).toBeUndefined();
  });

  it('applies a map whose upload failed, so a body is never left on the old one', async () => {
    // Fail open, exactly as the warm queue always has: an upload that threw
    // leaves three to pay it on the render path, which is a stall and never a
    // half-filled map — a slice that cannot proceed hands the map back whole.
    bindTextureWarmer(() => { throw new Error('context lost'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      up.appliedTier = '4k';
      upgradeTextureOnApproach(up, '8k', 1_000);
      const arrival = arriving();
      pending[0].onLoad(arrival.tex);
      arrival.finishDecode();
      await settleRungUpload();
      pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
      expect(materialColorMap(up.material)).toBe(arrival.tex);
      expect(up.appliedTier).toBe('8k');
    } finally {
      warn.mockRestore();
    }
  });

  it('charges the climbing map while it waits for its upload', async () => {
    // The swap's transient inverted: the new map is resident while the body
    // still draws the old one, so the envelope has to count it for as long as
    // that lasts or a second rung is admitted against memory already spent.
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    up.material.map = mapTexture(4096);
    up.material.userData.colorTierRank = TIER_RANK['4k'];
    const held = appliedTierHeldBytes(up);
    upgradeTextureOnApproach(up, '8k', 1_000);
    const arrival = arriving();
    arrival.tex.image = { width: 8192, height: 4096, decode: (arrival.tex.image as { decode: () => Promise<void> }).decode };
    pending[0].onLoad(arrival.tex);
    arrival.finishDecode();
    await flush();

    const climbing = textureGpuBytes(arrival.tex, TIER_MAP_WIDTH['8k']);
    expect(up.pendingUpgradeBytes).toBe(climbing);
    expect(appliedTierHeldBytes(up)).toBe(held + climbing);

    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    // Out again with the old map, which the swap disposed.
    expect(up.pendingUpgradeBytes).toBeUndefined();
    expect(appliedTierHeldBytes(up)).toBe(climbing);
  });

  it('drops a fetch abandoned before its image arrived', async () => {
    const up = ladderHandle('moon');
    upgradeTextureOnApproach(up, '4k', 0);
    cancelTextureUpgrade(up, 'discard', 0);

    const arrival = arriving();
    const disposed = watchDispose(arrival.tex);
    pending[0].onLoad(arrival.tex);
    await settleRungUpload();

    expect(disposed()).toBe(true);
    expect(materialColorMap(up.material)).toBeNull();
    expect(up.appliedTier).toBeNull();
  });

  it('drops a fetch abandoned while its image was decoding', async () => {
    const up = ladderHandle('moon');
    upgradeTextureOnApproach(up, '4k', 0);

    const arrival = arriving();
    const disposed = watchDispose(arrival.tex);
    pending[0].onLoad(arrival.tex); // past the first check, now decoding
    cancelTextureUpgrade(up, 'discard', 0);
    arrival.finishDecode();
    await settleRungUpload();

    expect(disposed()).toBe(true);
    expect(materialColorMap(up.material)).toBeNull();
    expect(up.appliedTier).toBeNull();
  });

  it('lets a released fetch apply after the cover has gone', async () => {
    const up = ladderHandle('moon');
    upgradeTextureOnApproach(up, '4k', 0);
    cancelTextureUpgrade(up, 'keep', 0);

    const arrival = arriving();
    pending[0].onLoad(arrival.tex);
    arrival.finishDecode();
    await settleRungUpload();

    expect(materialColorMap(up.material)).toBe(arrival.tex);
    expect(up.appliedTier).toBe('4k');
  });

  it('cannot let a superseded fetch overwrite the one that replaced it', async () => {
    const up = ladderHandle('moon');
    upgradeTextureOnApproach(up, '4k', 0);
    upgradeTextureOnApproach(up, '8k', 61_000); // the first one hung; supersede it
    expect(pending).toHaveLength(2);

    const stale = arriving();
    const staleDisposed = watchDispose(stale.tex);
    pending[0].onLoad(stale.tex);
    await settleRungUpload();
    expect(staleDisposed()).toBe(true);
    expect(materialColorMap(up.material)).toBeNull();

    const fresh = arriving();
    pending[1].onLoad(fresh.tex);
    fresh.finishDecode();
    await settleRungUpload();
    expect(materialColorMap(up.material)).toBe(fresh.tex);
    // The superseding attempt re-resolved from the boot floor: the first rung.
    expect(up.appliedTier).toBe('4k');
  });

  it('walks the ladder through a first-rung failure to the top', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      // Close approach earns 8K, but from the boot map the climb starts at
      // the first rung — and that fetch dies (a 404, a dropped connection).
      upgradeTextureOnApproach(up, '8k', 0);
      expect(pending[0].url).toMatch(/4k\/moon/);
      pending[0].onError(new Error('network dropped'));
      expect(up.lastFailure).toEqual({ tier: '4k', streak: 1 });

      // Next attempt (cooldown passed, body still huge): the rung is retried,
      // succeeds, and clears its failure record.
      upgradeTextureOnApproach(up, '8k', 60_000);
      expect(pending[1].url).toMatch(/4k\/moon/);
      const arrival = arriving();
      pending[1].onLoad(arrival.tex);
      arrival.finishDecode();
      await settleRungUpload();
      expect(up.appliedTier).toBe('4k');
      expect(up.lastFailure).toBeUndefined();

      // With the rung applied, the earned top is fetched directly — so a
      // failing top tier can only ever strand the ladder one rung short,
      // never on the boot map.
      upgradeTextureOnApproach(up, '8k', 120_000);
      expect(pending[2].url).toMatch(/8k\/moon/);
      const eight = arriving();
      pending[2].onLoad(eight.tex);
      eight.finishDecode();
      await settleRungUpload();
      expect(up.appliedTier).toBe('8k');
    } finally {
      warn.mockRestore();
    }
  });

  it('backs off a repeatedly failing tier exponentially, capped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      up.appliedTier = '4k'; // no rung left below the goal
      const delays: number[] = [];
      for (let i = 0; i < 7; i++) {
        up.retryAtMs = undefined;
        upgradeTextureOnApproach(up, '8k', i * 1_000_000);
        const before = performance.now();
        pending[pending.length - 1].onError(new Error('still failing'));
        delays.push((up.retryAtMs ?? 0) - before);
      }
      // 8s, 16s, 32s, 64s, 128s, then held at the cap.
      const tolerant = delays.map((d) => Math.round(d / 1000));
      expect(tolerant).toEqual([8, 16, 32, 64, 128, 128, 128]);
      expect(up.lastFailure).toEqual({ tier: '8k', streak: 7 });
    } finally {
      warn.mockRestore();
    }
  });

  it('streams the Moon relief tier once the disc has earned the first rung', async () => {
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const nu = makeNormalUpgrade('moonNormal', mat);
    expect(nu).toBeDefined();
    expect(makeNormalUpgrade('marsNormal', mat)).toBeDefined(); // Mars ships a 4K rung too
    expect(makeNormalUpgrade('earthCloudsNormal', mat)).toBeUndefined(); // no tier on disk
    expect(makeNormalUpgrade(undefined, mat)).toBeUndefined();

    // Below the first colour rung's fraction the relief stays boot-tier.
    upgradeNormalOnApproach(nu, UPGRADE_TRIGGER_FRACTION['4k']!, 0);
    expect(pending).toHaveLength(0);
    expect(normalUpgradePending(nu)).toBe(true);

    upgradeNormalOnApproach(nu, 0.3, 0);
    expect(pending).toHaveLength(1);
    expect(pending[0].url).toMatch(/textures\/4k\/moon-normal\.webp$/);
    // In flight: the trigger must not double-fetch.
    upgradeNormalOnApproach(nu, 0.3, 1);
    expect(pending).toHaveLength(1);

    const arrival = arriving();
    pending[0].onLoad(arrival.tex);
    arrival.finishDecode();
    await settleRungUpload();
    expect(mat.normalMap).toBe(arrival.tex);
    expect(normalUpgradePending(nu)).toBe(false); // done — the LOD loop stops measuring for it
    upgradeNormalOnApproach(nu, 0.9, 2);
    expect(pending).toHaveLength(1);
  });

  it('keeps the boot relief until the rung is uploaded, and charges it meanwhile', async () => {
    // The same order as the colour ladder: a map is on the material only once
    // drawing it is free. The relief file on disk is just under the size the
    // slicer takes, so the order is what keeps that a question of file size.
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const boot = mapTexture(1440);
    mat.normalMap = boot;
    mat.userData.normalTierRank = 2;
    const nu = makeNormalUpgrade('moonNormal', mat)!;
    upgradeNormalOnApproach(nu, 0.3, 0);
    const arrival = arriving();
    arrival.tex.image = {
      width: 2880, height: 1440,
      decode: (arrival.tex.image as { decode: () => Promise<void> }).decode,
    };
    pending[0].onLoad(arrival.tex);
    arrival.finishDecode();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mat.normalMap).toBe(boot);
    expect(nu.pendingBytes).toBe(textureGpuBytes(arrival.tex, TIER_MAP_WIDTH['4k']));
    expect(appliedNormalHeldBytes(nu)).toBe(nu.pendingBytes);

    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    expect(mat.normalMap).toBe(arrival.tex);
    expect(nu.pendingBytes).toBeUndefined();
    expect(appliedNormalHeldBytes(nu)).toBe(textureGpuBytes(arrival.tex, TIER_MAP_WIDTH['4k']));
  });

  it('never lets a late boot relief downgrade the streamed tier', () => {
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const four = new THREE.Texture();
    const boot = new THREE.Texture();
    const bootDisposed = watchDispose(boot);
    expect(applyNormalTierTexture(mat, four, TIER_RANK['4k'])).toBe(true);
    // The durable boot fetch lands minutes later on a bad link: rank-guarded out.
    expect(applyNormalTierTexture(mat, boot, TIER_RANK['2k'])).toBe(false);
    expect(mat.normalMap).toBe(four);
    expect(bootDisposed()).toBe(true);
  });

  it('cools down a failed relief fetch, then lets the trigger ask again', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const mat = new THREE.MeshStandardMaterial();
      trackMaterial(mat);
      const nu = makeNormalUpgrade('moonNormal', mat)!;
      upgradeNormalOnApproach(nu, 0.3, 0);
      const before = performance.now();
      pending[0].onError(new Error('404'));
      expect(normalUpgradePending(nu)).toBe(true);
      expect(nu.retryAtMs).toBeGreaterThanOrEqual(before + 8_000);
      // Still cooling: no fetch. Past the cooldown: one more attempt.
      upgradeNormalOnApproach(nu, 0.3, nu.retryAtMs! - 1);
      expect(pending).toHaveLength(1);
      upgradeNormalOnApproach(nu, 0.3, nu.retryAtMs!);
      expect(pending).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('doubles the relief cooldown per consecutive failure, then clears it on success', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const mat = new THREE.MeshStandardMaterial();
      trackMaterial(mat);
      const nu = makeNormalUpgrade('moonNormal', mat)!;
      // A moon that fills the view re-asks as soon as each cooldown expires;
      // without the backoff that is one 8.8 MB re-download every 8 s.
      const waits: number[] = [];
      for (let i = 0; i < 4; i++) {
        const at = nu.retryAtMs ?? 0;
        upgradeNormalOnApproach(nu, 0.3, at);
        expect(pending).toHaveLength(i + 1);
        const before = performance.now();
        pending[i].onError(new Error('decode failed'));
        waits.push(nu.retryAtMs! - before);
      }
      expect(waits.map((w) => Math.round(w / 1000))).toEqual([8, 16, 32, 64]);
      // A landed relief clears the streak, so a later failure starts over.
      upgradeNormalOnApproach(nu, 0.3, nu.retryAtMs!);
      const arrival = arriving();
      pending[4].onLoad(arrival.tex);
      arrival.finishDecode();
      await flush();
      expect(nu.failureStreak).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('abandons a hung relief fetch at the attempt timeout, then tries again', async () => {
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const nu = makeNormalUpgrade('moonNormal', mat)!;
    upgradeNormalOnApproach(nu, 0.3, 0);
    expect(pending).toHaveLength(1);
    // A request that never calls back holds the handle only until the shared
    // attempt timeout; the next trigger past it starts a fresh fetch.
    upgradeNormalOnApproach(nu, 0.3, 59_999);
    expect(pending).toHaveLength(1);
    upgradeNormalOnApproach(nu, 0.3, 60_000);
    expect(pending).toHaveLength(2);
    // The abandoned attempt's eventual completion disposes itself.
    const stale = arriving();
    const staleDisposed = watchDispose(stale.tex);
    pending[0].onLoad(stale.tex);
    await settleRungUpload();
    expect(mat.normalMap).toBeNull();
    expect(staleDisposed()).toBe(true);
    // The live attempt still lands normally.
    const live = arriving();
    pending[1].onLoad(live.tex);
    live.finishDecode();
    await settleRungUpload();
    expect(mat.normalMap).toBe(live.tex);
    expect(normalUpgradePending(nu)).toBe(false);
  });

  it('drops a relief completion that lands after cancellation', async () => {
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const nu = makeNormalUpgrade('moonNormal', mat)!;
    upgradeNormalOnApproach(nu, 0.3, 0);
    expect(pending).toHaveLength(1);
    // Mode disposal abandons the attempt; the late callback must not write to
    // the torn-down material or queue an upload into the reset warmer.
    cancelNormalUpgrade(nu);
    const arrival = arriving();
    const disposed = watchDispose(arrival.tex);
    pending[0].onLoad(arrival.tex);
    await settleRungUpload();
    expect(mat.normalMap).toBeNull();
    expect(disposed()).toBe(true);
  });

  it('denies the relief tier to a device that cannot hold it', () => {
    withMaxTextureSize(2048);
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    expect(makeNormalUpgrade('moonNormal', mat)).toBeUndefined();
  });

  it('stamps a failed fetch\'s cooldown from the moment it failed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      upgradeTextureOnApproach(up, '4k', 0); // a start stamp far from the real clock
      const before = performance.now();
      pending[0].onError(new Error('404'));
      const after = performance.now();
      expect(up.attempt).toBeUndefined();
      // Wall clock at failure, not the attempt's start stamp: a cooldown
      // measured from the start would already be in the past.
      expect(up.retryAtMs).toBeGreaterThanOrEqual(before + 8_000);
      expect(up.retryAtMs).toBeLessThanOrEqual(after + 8_000);
    } finally {
      warn.mockRestore();
    }
  });
});

// Ranks: procedural floor 0, 2K 2, 4K 4.
describe('colour-tier ranking', () => {
  it('lets a real map replace the procedural floor', () => {
    expect(shouldApplyColorTier(0, 2)).toBe(true);
    expect(shouldApplyColorTier(0, 4)).toBe(true);
  });

  it('refuses a late 2K arrival over a 4K that already won', () => {
    expect(shouldApplyColorTier(4, 2)).toBe(false);
  });

  it('refuses a second map of the tier already applied', () => {
    expect(shouldApplyColorTier(2, 2)).toBe(false);
    expect(shouldApplyColorTier(4, 4)).toBe(false);
  });

  it('still lets the 4K upgrade land on a real 2K', () => {
    expect(shouldApplyColorTier(2, 4)).toBe(true);
  });

  it('ranks a construction texture by whether it is the fallback', () => {
    expect(initialColorTierRank({ userData: { proceduralFallback: true } })).toBe(0);
    expect(initialColorTierRank({ userData: {} })).toBe(2);
    expect(initialColorTierRank({})).toBe(2);
  });

  it('reads the width a material draws from its applied tier, not its trimmed image', () => {
    const mat = new THREE.MeshStandardMaterial();
    const tex = new THREE.Texture();
    tex.image = { width: 1024, height: 512 }; // the stand-in left after the upload
    mat.map = tex;
    mat.userData.colorTierRank = TIER_RANK['8k'];
    expect(materialColorWidth(mat)).toBe(8192);
    mat.userData.colorTierRank = TIER_RANK['4k'];
    expect(materialColorWidth(mat)).toBe(4096);
    // No tier applied (the procedural floor, a hand-built material): its image.
    mat.userData.colorTierRank = 0;
    expect(materialColorWidth(mat)).toBe(1024);
    expect(materialColorWidth(new THREE.MeshStandardMaterial())).toBe(0);
  });

  it('keeps a real construction map safe from a late duplicate', () => {
    const real = initialColorTierRank({ userData: {} });
    expect(shouldApplyColorTier(real, 2)).toBe(false);
    const fallback = initialColorTierRank({ userData: { proceduralFallback: true } });
    expect(shouldApplyColorTier(fallback, 2)).toBe(true);
  });
});

describe('late texture delivery', () => {
  class FakeTexture {
    disposed = false;
    dispose(): void { this.disposed = true; }
  }

  it('hands a late texture straight to a registered swap', () => {
    const slot = createLateTextureSlot<FakeTexture>();
    const got: FakeTexture[] = [];
    slot.connect((tex) => got.push(tex));
    const late = new FakeTexture();
    slot.deliver(late);
    expect(got).toEqual([late]);
    expect(late.disposed).toBe(false);
  });

  // The material does not exist until the awaiting caller resumes, so an
  // arrival can precede the registration — it must not be dropped.
  it('replays a texture that arrived before the material existed', () => {
    const slot = createLateTextureSlot<FakeTexture>();
    const late = new FakeTexture();
    slot.deliver(late);
    const got: FakeTexture[] = [];
    slot.connect((tex) => got.push(tex));
    expect(got).toEqual([late]);
  });

  it('replays a held texture exactly once', () => {
    const slot = createLateTextureSlot<FakeTexture>();
    slot.deliver(new FakeTexture());
    let calls = 0;
    slot.connect(() => { calls += 1; });
    expect(calls).toBe(1);
    slot.connect(() => { calls += 1; });
    expect(calls).toBe(1);
  });

  it('frees a hold that a second arrival supersedes', () => {
    const slot = createLateTextureSlot<FakeTexture>();
    const first = new FakeTexture();
    const second = new FakeTexture();
    slot.deliver(first);
    slot.deliver(second);
    expect(first.disposed).toBe(true);
    const got: FakeTexture[] = [];
    slot.connect((tex) => got.push(tex));
    expect(got).toEqual([second]);
    expect(second.disposed).toBe(false);
  });

  it('does nothing when no texture ever arrives', () => {
    const slot = createLateTextureSlot<FakeTexture>();
    let calls = 0;
    slot.connect(() => { calls += 1; });
    expect(calls).toBe(0);
  });
});

// ── The production seams themselves ──────────────────────────────────────────
// The suites above pin the pure decisions; these drive the seams the decisions
// wire into, so removing a delivery, a disposal, or a swap in the production
// code fails a test rather than only changing runtime behavior. The loader is
// faked (network) and the fallback constructor injected (its canvas needs a
// DOM); everything else — loadTexture, applyColorTierTexture,
// connectLateDetailMap — is the real code.

const loaderState = vi.hoisted(() => ({
  loads: [] as Array<{
    url: string;
    onLoad: (tex: unknown) => void;
    onError: (err: unknown) => void;
  }>,
}));

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>();
  class FakeTextureLoader {
    load(
      url: string,
      onLoad: (tex: unknown) => void,
      _onProgress: unknown,
      onError: (err: unknown) => void,
    ) {
      loaderState.loads.push({ url, onLoad, onError });
    }
  }
  return { ...three, TextureLoader: FakeTextureLoader };
});

/** A texture whose image carries no decode(), so the decode guards fall
 *  straight through synchronously in node. */
function fakeTexture(label: string): THREE.Texture {
  const tex = new THREE.Texture();
  tex.image = { width: 2048, height: 1024, label };
  return tex;
}

function fallbackTexture(): THREE.Texture {
  const tex = new THREE.Texture();
  tex.image = { width: 256, height: 128 };
  tex.userData.proceduralFallback = true;
  return tex;
}

function disposeSpy(tex: THREE.Texture): { disposed: boolean } {
  const flag = { disposed: false };
  tex.addEventListener('dispose', () => {
    flag.disposed = true;
  });
  return flag;
}

describe('loadTexture end-to-end (faked loader + injected fallback)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    loaderState.loads.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves the real texture when it beats the timeout, and never falls back', async () => {
    const promise = loadTexture('jupiter', '2k', 'color', { makeFallback: fallbackTexture });
    const real = fakeTexture('real');
    loaderState.loads[0].onLoad(real);
    await expect(promise).resolves.toBe(real);
    // The cleared timer must not fire a late fallback resolution.
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it('resolves the fallback at the timeout, then delivers the late texture to the slot', async () => {
    const delivered: THREE.Texture[] = [];
    const late = { deliver: (t: THREE.Texture) => delivered.push(t), connect: () => {} };
    const promise = loadTexture('jupiter', '2k', 'color', { late, makeFallback: fallbackTexture });
    await vi.advanceTimersByTimeAsync(8_000);
    const settled = await promise;
    expect(settled.userData.proceduralFallback).toBe(true);
    const real = fakeTexture('late');
    loaderState.loads[0].onLoad(real);
    expect(delivered).toEqual([real]);
  });

  it('disposes a late texture when the caller passed no slot', async () => {
    const promise = loadTexture('jupiter', '2k', 'color', { makeFallback: fallbackTexture });
    await vi.advanceTimersByTimeAsync(8_000);
    await promise;
    const real = fakeTexture('late');
    const spy = disposeSpy(real);
    loaderState.loads[0].onLoad(real);
    expect(spy.disposed).toBe(true);
  });

  /** Advance to the retry the last failure scheduled, asserting it did not go
   *  out early. `failures` is how many have happened so far. */
  async function advanceToRetry(failures: number): Promise<void> {
    const delay = retryDelayMs(failures, urlSpread(loaderState.loads[0].url));
    const before = loaderState.loads.length;
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(loaderState.loads).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(loaderState.loads).toHaveLength(before + 1);
  }

  it('retries a failed fetch on the planned backoff and resolves the recovered texture', async () => {
    const promise = loadTexture('saturn', '2k', 'color', { makeFallback: fallbackTexture });
    loaderState.loads[0].onError(new Error('net down'));
    expect(loaderState.loads).toHaveLength(1);
    await advanceToRetry(1);
    const real = fakeTexture('recovered');
    loaderState.loads[1].onLoad(real);
    await expect(promise).resolves.toBe(real);
  });

  // The scene cannot wait out a real outage, so the procedural map resolves —
  // but the fetch behind it is never abandoned.
  it('settles for the fallback once the connection is plainly down, and keeps fetching', async () => {
    const late = createLateTextureSlot();
    const promise = loadTexture('saturn', '2k', 'color', { late, makeFallback: fallbackTexture });
    loaderState.loads[0].onError(new Error('one'));
    await advanceToRetry(1);
    loaderState.loads[1].onError(new Error('two'));
    const settled = await promise;
    expect(settled.userData.proceduralFallback).toBe(true);
    expect(FALLBACK_AFTER_FAILURES).toBe(2);
    await advanceToRetry(2);
    expect(loaderState.loads).toHaveLength(3);
  });

  it('adopts a texture that lands long after the fallback, through the late slot', async () => {
    const delivered: THREE.Texture[] = [];
    const late = { deliver: (t: THREE.Texture) => delivered.push(t), connect: () => {} };
    const promise = loadTexture('saturn', '2k', 'color', { late, makeFallback: fallbackTexture });
    for (let failure = 1; failure <= 12; failure++) {
      loaderState.loads[failure - 1].onError(new Error(`outage ${failure}`));
      await advanceToRetry(failure);
    }
    expect((await promise).userData.proceduralFallback).toBe(true);
    // Two full minutes of failures in, the ladder is still asking — and the
    // arrival goes to the same seam a 4K upgrade swaps through.
    const real = fakeTexture('recovered');
    loaderState.loads[12].onLoad(real);
    expect(delivered).toEqual([real]);
  });


  it('stops retrying after the fallback resolved when no late slot exists', async () => {
    const promise = loadTexture('saturn', '2k', 'color', { makeFallback: fallbackTexture });
    await vi.advanceTimersByTimeAsync(8_000);
    await promise;
    loaderState.loads[0].onError(new Error('late failure'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loaderState.loads).toHaveLength(1);
  });

  // The other way the fallback resolves. A caller with nowhere to put a late
  // arrival must stop the ladder here too, or a body nobody can hand a map to
  // keeps polling for the session.
  it('stops retrying when the second failure resolved the fallback and no slot exists', async () => {
    const promise = loadTexture('saturn', '2k', 'color', { makeFallback: fallbackTexture });
    loaderState.loads[0].onError(new Error('one'));
    await advanceToRetry(1);
    loaderState.loads[1].onError(new Error('two'));
    expect((await promise).userData.proceduralFallback).toBe(true);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(loaderState.loads).toHaveLength(2);
  });
});

// ── The decode window ────────────────────────────────────────────────────────
// A texture that lands mid-session is decoded off-thread before it is assigned,
// and the material it was meant for can be torn down (or lose a rank race)
// while that decode is pending. Driven through the real moon-normal seam rather
// than the private helper, so the guard is pinned where it actually runs.

/** A texture whose decode the test settles by hand. */
function decodableTexture(label: string) {
  let fulfil!: () => void;
  let reject!: (err: unknown) => void;
  const decoded = new Promise<void>((res, rej) => { fulfil = res; reject = rej; });
  const tex = new THREE.Texture();
  tex.image = { width: 2048, height: 1024, label, decode: () => decoded };
  return {
    tex,
    /** Settle the decode and let the seam's `.then` callbacks run. */
    async settle(outcome: 'decoded' | 'failed') {
      if (outcome === 'decoded') fulfil();
      else reject(new Error('image decode failed'));
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

/** Listeners three is still holding on the texture — a guard that forgets to
 *  detach shows up here rather than as a slow leak. */
function disposeListenerCount(tex: THREE.Texture): number {
  const dispatcher = tex as unknown as { _listeners?: Record<string, unknown[] | undefined> };
  return dispatcher._listeners?.dispose?.length ?? 0;
}

describe('decode-window disposal', () => {
  beforeEach(() => {
    loaderState.loads.length = 0;
  });

  /** Earth's Moon is the one body with a measured normal map. */
  function moonNormalFetch() {
    const moons = createMoonMeshes('Earth');
    const mesh = moons.find((m) => m.data.name === 'Moon')!;
    const load = loaderState.loads.find((l) => l.url.includes('normal'))!;
    return { material: mesh.mesh.material as THREE.MeshStandardMaterial, load };
  }

  it('assigns a normal map that decodes cleanly', async () => {
    const { material, load } = moonNormalFetch();
    const arriving = decodableTexture('lola');
    load.onLoad(arriving.tex);
    expect(material.normalMap).toBeNull(); // not before the decode
    await arriving.settle('decoded');
    expect(material.normalMap).toBe(arriving.tex);
    expect(disposeListenerCount(arriving.tex)).toBe(0);
  });

  it('drops a texture disposed while its decode was still pending', async () => {
    const { material, load } = moonNormalFetch();
    const arriving = decodableTexture('lola');
    load.onLoad(arriving.tex);
    arriving.tex.dispose(); // the material lost the race, or was torn down
    await arriving.settle('decoded');
    expect(material.normalMap).toBeNull();
    expect(disposeListenerCount(arriving.tex)).toBe(0);
  });

  // A decode can fail on a corrupt image. The texture is still the one the
  // caller asked for, so it is adopted — three uploads it the old way.
  it('still adopts a texture whose decode rejected', async () => {
    const { material, load } = moonNormalFetch();
    const arriving = decodableTexture('lola');
    load.onLoad(arriving.tex);
    await arriving.settle('failed');
    expect(material.normalMap).toBe(arriving.tex);
    expect(disposeListenerCount(arriving.tex)).toBe(0);
  });

  it('drops a disposed texture on the rejected path too', async () => {
    const { material, load } = moonNormalFetch();
    const arriving = decodableTexture('lola');
    load.onLoad(arriving.tex);
    arriving.tex.dispose();
    await arriving.settle('failed');
    expect(material.normalMap).toBeNull();
    expect(disposeListenerCount(arriving.tex)).toBe(0);
  });
});

describe('applyColorTierTexture ownership', () => {
  it('swaps a fallback for the real map, moves the bump alias, and frees the fallback', () => {
    const fallback = fallbackTexture();
    const spy = disposeSpy(fallback);
    const mat = new THREE.MeshStandardMaterial({ map: fallback });
    mat.bumpMap = fallback; // the colour-as-bump alias on rocky bodies
    mat.userData.colorTierRank = initialColorTierRank(fallback);
    const real = fakeTexture('real2k');
    expect(applyColorTierTexture(mat, real, 2)).toBe(true);
    expect(mat.map).toBe(real);
    expect(mat.bumpMap).toBe(real);
    expect(mat.userData.colorTierRank).toBe(2);
    expect(spy.disposed).toBe(true);
  });

  it('refuses a late 2K over a 4K that already won, and disposes the loser', () => {
    const four = fakeTexture('won4k');
    const mat = new THREE.MeshStandardMaterial({ map: four });
    mat.userData.colorTierRank = 4;
    const late = fakeTexture('late2k');
    const spy = disposeSpy(late);
    expect(applyColorTierTexture(mat, late, 2)).toBe(false);
    expect(mat.map).toBe(four);
    expect(spy.disposed).toBe(true);
  });
});

describe('connectLateDetailMap', () => {
  it('assigns the arrival before freeing what it replaces, and flags the material', () => {
    const prev = fallbackTexture();
    const order: string[] = [];
    prev.addEventListener('dispose', () => order.push('disposed-prev'));
    const mat = new THREE.MeshStandardMaterial({ bumpMap: prev });
    mat.needsUpdate = false;
    const slot = createLateTextureSlot();
    connectLateDetailMap(
      slot,
      mat,
      () => mat.bumpMap,
      (tex) => {
        order.push('assigned');
        mat.bumpMap = tex;
      },
    );
    const real = fakeTexture('bump');
    slot.deliver(real);
    expect(order).toEqual(['assigned', 'disposed-prev']);
    expect(mat.bumpMap).toBe(real);
  });

  it('feeds a shader uniform the same way the night-lights material is wired', () => {
    const prev = fallbackTexture();
    const spy = disposeSpy(prev);
    const shader = new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: prev } } });
    const slot = createLateTextureSlot();
    connectLateDetailMap(
      slot,
      shader,
      () => shader.uniforms.nightTexture.value as THREE.Texture | null,
      (tex) => {
        shader.uniforms.nightTexture.value = tex;
      },
    );
    const real = fakeTexture('night');
    slot.deliver(real);
    expect(shader.uniforms.nightTexture.value).toBe(real);
    expect(spy.disposed).toBe(true);
  });
});

describe('wireEarthLateDetail', () => {
  function slots() {
    return {
      night: createLateTextureSlot(),
      clouds: createLateTextureSlot(),
      bump: createLateTextureSlot(),
      roughness: createLateTextureSlot(),
      seaWind: createLateTextureSlot(),
    };
  }

  it('connects all four detail slots to their own channels', () => {
    const s = slots();
    const nightPrev = fallbackTexture();
    const nightMat = new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: nightPrev } } });
    const cloudMat = new THREE.MeshStandardMaterial({ map: fallbackTexture() });
    const earthMat = new THREE.MeshStandardMaterial();
    earthMat.bumpMap = fallbackTexture();
    earthMat.roughnessMap = fallbackTexture();
    wireEarthLateDetail(s, nightMat, cloudMat, earthMat);
    const night = fakeTexture('night');
    const clouds = fakeTexture('clouds');
    const bump = fakeTexture('bump');
    const rough = fakeTexture('rough');
    s.night.deliver(night);
    s.clouds.deliver(clouds);
    s.bump.deliver(bump);
    s.roughness.deliver(rough);
    expect(nightMat.uniforms.nightTexture.value).toBe(night);
    expect(cloudMat.map).toBe(clouds);
    expect(earthMat.bumpMap).toBe(bump);
    expect(earthMat.roughnessMap).toBe(rough);
  });

  it('frees each fallback its arrival replaces — an unconnected slot would hold and leak instead', () => {
    const s = slots();
    const prevs = [fallbackTexture(), fallbackTexture(), fallbackTexture(), fallbackTexture()];
    const spies = prevs.map(disposeSpy);
    const nightMat = new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: prevs[0] } } });
    const cloudMat = new THREE.MeshStandardMaterial({ map: prevs[1] });
    const earthMat = new THREE.MeshStandardMaterial();
    earthMat.bumpMap = prevs[2];
    earthMat.roughnessMap = prevs[3];
    wireEarthLateDetail(s, nightMat, cloudMat, earthMat);
    s.night.deliver(fakeTexture('n'));
    s.clouds.deliver(fakeTexture('c'));
    s.bump.deliver(fakeTexture('b'));
    s.roughness.deliver(fakeTexture('r'));
    expect(spies.map((f) => f.disposed)).toEqual([true, true, true, true]);
  });

  it('installs the sea\'s wind map as it lands, wrapped for the sea, and the sea reads it from then on — a fallback is freed, never installed', () => {
    const s = slots();
    wireEarthLateDetail(s, new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: null } } }),
      new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial());
    expect(seaWindTexture()).toBeNull();
    // A loader that timed out hands the slot its mid-grey stand-in: 8 m/s
    // everywhere is not a sea, so it is freed.
    const standIn = fallbackTexture();
    const standInSpy = disposeSpy(standIn);
    s.seaWind.deliver(standIn);
    expect(standInSpy.disposed).toBe(true);
    expect(seaWindTexture()).toBeNull();
    expect(seaWindOn()).toBe(false);
    // The map lands: installed, wrapped round the date line and clamped at
    // the poles (the loader's default is ClampToEdge, which would smear the
    // last column of sea across the seam), and the sea is on.
    const wind = fakeTexture('wind');
    s.seaWind.deliver(wind);
    expect(seaWindTexture()).toBe(wind);
    expect(wind.wrapS).toBe(THREE.RepeatWrapping);
    expect(wind.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(wind.generateMipmaps).toBe(true);
    expect(seaWindOn()).toBe(true);
  });

  it('keeps the cloud deck on the higher tier when its boot-tier fetch recovers late', () => {
    // The deck is the one late slot that is also a ranked colour map, so it
    // takes arrivals from two directions. In this order — boot fetch times
    // out, the approach installs 4K, the boot fetch finally recovers — a
    // direct assign would free the 4K and leave the deck downgraded for the
    // session, because the upgrade handle still reports 4K applied and never
    // fetches it again.
    const s = slots();
    const fallback = fallbackTexture();
    const cloudMat = new THREE.MeshStandardMaterial({ map: fallback });
    trackMaterial(cloudMat);
    cloudMat.userData.colorTierRank = initialColorTierRank(fallback);
    wireEarthLateDetail(
      s,
      new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: null } } }),
      cloudMat,
      new THREE.MeshStandardMaterial(),
    );

    const sharp = fakeTexture('clouds-4k');
    expect(applyColorTierTexture(cloudMat, sharp, TIER_RANK['4k'])).toBe(true);

    const recovered = fakeTexture('clouds-2k');
    const recoveredSpy = disposeSpy(recovered);
    s.clouds.deliver(recovered);

    expect(cloudMat.map).toBe(sharp);
    // The loser is freed rather than left resident with nothing pointing at it.
    expect(recoveredSpy.disposed).toBe(true);
  });

  it('still adopts a recovered boot-tier deck when nothing better has landed', () => {
    const s = slots();
    const fallback = fallbackTexture();
    const cloudMat = new THREE.MeshStandardMaterial({ map: fallback });
    trackMaterial(cloudMat);
    cloudMat.userData.colorTierRank = initialColorTierRank(fallback);
    wireEarthLateDetail(
      s,
      new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: null } } }),
      cloudMat,
      new THREE.MeshStandardMaterial(),
    );
    const recovered = fakeTexture('clouds-2k');
    s.clouds.deliver(recovered);
    expect(cloudMat.map).toBe(recovered);
  });
});

describe('silhouette detail', () => {
  function sphere(radiusAU: number, segments: number): THREE.Mesh {
    return new THREE.Mesh(new THREE.SphereGeometry(radiusAU, segments, segments / 2));
  }
  const widthSegments = (mesh: THREE.Mesh) =>
    (mesh.geometry as THREE.SphereGeometry).parameters.widthSegments;

  it('leaves a body alone until its chords could show', () => {
    const mesh = sphere(1, 64);
    const before = mesh.geometry;
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    expect(needsGeometryUpgrade(up, 900)).toBe(false);
    expect(upgradeGeometryOnApproach(up, 900)).toBe(false);
    expect(mesh.geometry).toBe(before);
    expect(up.applied).toBe(false);
  });

  it('needs the footprint strictly past the threshold, not merely at it', () => {
    const mesh = sphere(1, 64);
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    expect(upgradeGeometryOnApproach(up, 1250)).toBe(false);
    expect(upgradeGeometryOnApproach(up, 1251)).toBe(true);
  });

  it('rebuilds every sphere at its own radius and disposes what it replaced', () => {
    // Earth's shape: globe plus the two shells that draw an edge at the body's
    // own radius, each of which has to keep its offset.
    const globe = sphere(1, 64);
    const night = sphere(1.001, 64);
    const clouds = sphere(1.01, 64);
    const dropped = [globe, night, clouds].map((m) => watchDispose(m.geometry));
    const up = makeGeometryUpgrade([
      { mesh: globe, radiusAU: 1 },
      { mesh: night, radiusAU: 1.001 },
      { mesh: clouds, radiusAU: 1.01 },
    ]);

    expect(upgradeGeometryOnApproach(up, 4000)).toBe(true);
    for (const mesh of [globe, night, clouds]) expect(widthSegments(mesh)).toBe(256);
    expect((globe.geometry as THREE.SphereGeometry).parameters.radius).toBe(1);
    expect((night.geometry as THREE.SphereGeometry).parameters.radius).toBe(1.001);
    expect((clouds.geometry as THREE.SphereGeometry).parameters.radius).toBe(1.01);
    expect(dropped.map((d) => d())).toEqual([true, true, true]);
  });

  it('rebuilds once and then stops asking', () => {
    const mesh = sphere(1, 48);
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    expect(upgradeGeometryOnApproach(up, 4000)).toBe(true);
    const fine = mesh.geometry;
    const disposedAfter = watchDispose(fine);

    expect(needsGeometryUpgrade(up, 9000)).toBe(false);
    expect(upgradeGeometryOnApproach(up, 9000)).toBe(false);
    expect(mesh.geometry).toBe(fine); // the same buffers, not an identical rebuild
    expect(disposedAfter()).toBe(false);
  });

  it('keeps the transform the render curve writes', () => {
    // Mesh scale carries the moon render-curve inflation and the rotation
    // carries the real phase; a geometry swap must not touch either.
    const mesh = sphere(1, 48);
    mesh.scale.setScalar(3.5);
    mesh.rotation.set(0.1, 0.2, 0.3);
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    upgradeGeometryOnApproach(up, 4000);
    expect(mesh.scale.x).toBe(3.5);
    expect(mesh.scale.y).toBe(3.5);
    expect(mesh.scale.z).toBe(3.5);
    expect([mesh.rotation.x, mesh.rotation.y, mesh.rotation.z]).toEqual([0.1, 0.2, 0.3]);
  });

  it('builds the fine sphere full and 2:1, with untouched angular extents', () => {
    // A partial phi/theta range or a squashed height count would keep the
    // texture registered wrong or the pole caps coarse while every other
    // assertion here still passes.
    const mesh = sphere(1, 64);
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    upgradeGeometryOnApproach(up, 4000);
    const p = (mesh.geometry as THREE.SphereGeometry).parameters;
    expect(p.widthSegments).toBe(256);
    expect(p.heightSegments).toBe(128);
    expect(p.phiStart).toBe(0);
    expect(p.phiLength).toBe(Math.PI * 2);
    expect(p.thetaStart).toBe(0);
    expect(p.thetaLength).toBe(Math.PI);
  });

  it('disposes a replaced geometry exactly once', () => {
    const mesh = sphere(1, 64);
    let disposals = 0;
    mesh.geometry.addEventListener('dispose', () => disposals++);
    const up = makeGeometryUpgrade([{ mesh, radiusAU: 1 }]);
    upgradeGeometryOnApproach(up, 4000);
    upgradeGeometryOnApproach(up, 4000);
    expect(disposals).toBe(1);
  });
});

describe('fine spheres built ahead of the swap', () => {
  // Earth's three spheres at the radii the app builds them at: the globe, the
  // night-lights shell and the cloud deck. The globe and the night shell are
  // streamed ground (their sectors register over them); the deck is not.
  const earthRadius = PLANETS.find((p) => p.name === 'Earth')!.radiusAU;
  const EARTH_SPHERES: Array<{ name: string; radiusAU: number; streamed: boolean }> = [
    { name: 'globe', radiusAU: earthRadius, streamed: true },
    { name: 'night shell', radiusAU: earthRadius * EARTH_NIGHT_SHELL_SCALE, streamed: true },
    { name: 'cloud deck', radiusAU: earthRadius * EARTH_CLOUD_SHELL_SCALE, streamed: false },
  ];
  /** Earth's upgrade as registerSectorBodies leaves it: coarse spheres, the
   *  two streamed ones marked with the streamer's leaf. */
  function earthUpgrade(): { up: GeometryUpgrade; meshes: THREE.Mesh[] } {
    const meshes = EARTH_SPHERES.map(({ radiusAU }) => new THREE.Mesh(new THREE.SphereGeometry(radiusAU, 96, 48)));
    const up = makeGeometryUpgrade(EARTH_SPHERES.map(({ radiusAU }, i) => ({ mesh: meshes[i], radiusAU })));
    EARTH_SPHERES.forEach(({ streamed }, i) => {
      if (streamed) markStreamedGround(up, meshes[i], GROUND_LEAF_SEGMENTS);
    });
    return { up, meshes };
  }
  const bytesOf = (array: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) =>
    Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  /** Two geometries are the same upload: every attribute, the index (its type
   *  as well as its bytes), the draw range and the sphere parameters. */
  function sameGeometry(a: THREE.BufferGeometry, b: THREE.BufferGeometry): string[] {
    const differs: string[] = [];
    for (const name of ['position', 'normal', 'uv']) {
      const x = a.getAttribute(name).array as Float32Array;
      const y = b.getAttribute(name).array as Float32Array;
      if (x.constructor !== y.constructor || !bytesOf(x).equals(bytesOf(y))) differs.push(name);
    }
    const ia = a.index!.array as Uint16Array;
    const ib = b.index!.array as Uint16Array;
    if (ia.constructor !== ib.constructor || !bytesOf(ia).equals(bytesOf(ib))) differs.push('index');
    if (a.drawRange.start !== b.drawRange.start || a.drawRange.count !== b.drawRange.count) differs.push('drawRange');
    if (JSON.stringify((a as THREE.SphereGeometry).parameters) !== JSON.stringify((b as THREE.SphereGeometry).parameters)) {
      differs.push('parameters');
    }
    return differs;
  }
  /** Two ground layouts are the same cut: the full count, the leaf grid, every
   *  leaf's start, and the cover state a fresh layout begins with. */
  function sameLayout(a: GroundIndex | undefined, b: GroundIndex | undefined): string[] {
    if (!a || !b) return [`layout ${a ? 'present' : 'absent'} / ${b ? 'present' : 'absent'}`];
    const differs: string[] = [];
    if (a.full !== b.full) differs.push('full');
    if (a.cols !== b.cols || a.rows !== b.rows) differs.push('grid');
    if (!bytesOf(a.start).equals(bytesOf(b.start))) differs.push('start');
    if (!bytesOf(a.next).equals(bytesOf(b.next))) differs.push('next');
    if (!bytesOf(a.held).equals(bytesOf(b.held))) differs.push('held');
    if (a.heldCount !== b.heldCount) differs.push('heldCount');
    return differs;
  }
  function prebuildAll(up: GeometryUpgrade): number {
    let pieces = 0;
    while (prebuildGeometryStep(up)) pieces++;
    return pieces;
  }

  it('pre-builds each of Earth\'s spheres byte for byte as a fresh 256 × 128 sphere', () => {
    for (const { name, radiusAU } of EARTH_SPHERES) {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radiusAU, 96, 48));
      const up = makeGeometryUpgrade([{ mesh, radiusAU }]);
      expect(prebuildAll(up)).toBe(1);
      const fresh = new THREE.SphereGeometry(radiusAU, 256, 128);
      expect({ name, differs: sameGeometry(up.prebuilt[0]!.geometry, fresh) }).toEqual({ name, differs: [] });
    }
  });

  it('swaps in exactly what the synchronous build makes, layouts included', () => {
    const ahead = earthUpgrade();
    expect(prebuildAll(ahead.up)).toBe(5);
    expect(upgradeGeometryOnApproach(ahead.up, Infinity)).toBe(true);
    const onTheSpot = earthUpgrade();
    expect(upgradeGeometryOnApproach(onTheSpot.up, Infinity)).toBe(true);
    EARTH_SPHERES.forEach(({ name, radiusAU, streamed }, i) => {
      const a = ahead.meshes[i].geometry;
      const b = onTheSpot.meshes[i].geometry;
      expect({ name, differs: sameGeometry(a, b) }).toEqual({ name, differs: [] });
      if (streamed) {
        expect({ name, differs: sameLayout(groundIndexOf(a), groundIndexOf(b)) }).toEqual({ name, differs: [] });
        // And the synchronous path is the plain recipe: a fresh sphere, laid
        // out where it is built.
        const fresh = new THREE.SphereGeometry(radiusAU, 256, 128);
        const freshLayout = layGroundIndex(fresh, GROUND_LEAF_SEGMENTS);
        expect({ name, differs: sameGeometry(a, fresh) }).toEqual({ name, differs: [] });
        expect({ name, differs: sameLayout(groundIndexOf(a), freshLayout) }).toEqual({ name, differs: [] });
      } else {
        expect(groundIndexOf(a)).toBeUndefined();
      }
    });
  });

  it('builds one piece per call: a sphere, then its layout, sphere by sphere', () => {
    const { up } = earthUpgrade();
    const seen: string[] = [];
    while (prebuildGeometryStep(up)) {
      seen.push(EARTH_SPHERES.map((_, i) => {
        const p = up.prebuilt[i];
        return p ? (p.leaf !== undefined ? 'L' : 'S') : '-';
      }).join(''));
    }
    // Globe arrays, globe layout, night arrays, night layout, deck arrays.
    expect(seen).toEqual(['S--', 'L--', 'LS-', 'LL-', 'LLS']);
    expect(prebuildGeometryStep(up)).toBe(false);
  });

  it('draws nothing pre-built: applied stays false and every mesh keeps its coarse sphere until the swap', () => {
    const { up, meshes } = earthUpgrade();
    const coarse = meshes.map((m) => m.geometry);
    const disposed = coarse.map((g) => watchDispose(g));
    prebuildAll(up);
    expect(up.applied).toBe(false);
    meshes.forEach((m, i) => expect(m.geometry).toBe(coarse[i]));
    expect(meshes.map((m) => sphereWidthSegments(m))).toEqual([96, 96, 96]);
    expect(disposed.map((d) => d())).toEqual([false, false, false]);

    expect(upgradeGeometryOnApproach(up, Infinity)).toBe(true);
    expect(up.applied).toBe(true);
    expect(meshes.map((m) => sphereWidthSegments(m))).toEqual([256, 256, 256]);
    expect(disposed.map((d) => d())).toEqual([true, true, true]);
    expect(up.prebuilt).toEqual([]);
  });

  it('a swap that outruns the pre-build builds the rest on the spot, to the same bytes', () => {
    const partial = earthUpgrade();
    prebuildGeometryStep(partial.up); // the globe's arrays only
    prebuildGeometryStep(partial.up); // and its layout
    const globeAhead = partial.up.prebuilt[0]!.geometry;
    expect(upgradeGeometryOnApproach(partial.up, Infinity)).toBe(true);
    expect(partial.meshes[0].geometry).toBe(globeAhead); // the pre-built one, not a rebuild
    const onTheSpot = earthUpgrade();
    upgradeGeometryOnApproach(onTheSpot.up, Infinity);
    EARTH_SPHERES.forEach(({ name }, i) => {
      expect({ name, differs: sameGeometry(partial.meshes[i].geometry, onTheSpot.meshes[i].geometry) })
        .toEqual({ name, differs: [] });
      expect({ name, differs: sameLayout(groundIndexOf(partial.meshes[i].geometry), groundIndexOf(onTheSpot.meshes[i].geometry)) })
        .toEqual({ name, differs: EARTH_SPHERES[i].streamed ? [] : ['layout absent / absent'] });
    });
  });

  it('lays out a sphere that was pre-built before its ground was marked', () => {
    const meshes = EARTH_SPHERES.map(({ radiusAU }) => new THREE.Mesh(new THREE.SphereGeometry(radiusAU, 96, 48)));
    const up = makeGeometryUpgrade(EARTH_SPHERES.map(({ radiusAU }, i) => ({ mesh: meshes[i], radiusAU })));
    expect(prebuildAll(up)).toBe(3); // three spheres, nothing marked yet
    markStreamedGround(up, meshes[0], GROUND_LEAF_SEGMENTS);
    expect(prebuildGeometryStep(up)).toBe(true); // the globe's layout, late
    expect(up.prebuilt[0]!.leaf).toBe(GROUND_LEAF_SEGMENTS);
    expect(prebuildGeometryStep(up)).toBe(false);
    upgradeGeometryOnApproach(up, Infinity);
    const fresh = new THREE.SphereGeometry(EARTH_SPHERES[0].radiusAU, 256, 128);
    expect(sameLayout(groundIndexOf(meshes[0].geometry), layGroundIndex(fresh, GROUND_LEAF_SEGMENTS))).toEqual([]);
  });

  it('the swap still waits for its own trigger, and fires only once', () => {
    const { up, meshes } = earthUpgrade();
    prebuildAll(up);
    expect(upgradeGeometryOnApproach(up, 900)).toBe(false); // below the trigger
    expect(up.applied).toBe(false);
    expect(upgradeGeometryOnApproach(up, 4000)).toBe(true);
    const fine = meshes.map((m) => m.geometry);
    expect(upgradeGeometryOnApproach(up, 9000)).toBe(false);
    expect(prebuildGeometryStep(up)).toBe(false); // nothing to build for a fine body
    meshes.forEach((m, i) => expect(m.geometry).toBe(fine[i]));
  });

  it('wants the pre-build within ten radii of the cruise view, farther in a narrower field, and not once there is nothing left', () => {
    const { up } = earthUpgrade();
    expect(wantsGeometryPrebuild(up, GEOMETRY_PREBUILD_WITHIN_RADII, 60)).toBe(true);
    expect(wantsGeometryPrebuild(up, 3.5, 60)).toBe(true);
    expect(wantsGeometryPrebuild(up, GEOMETRY_PREBUILD_WITHIN_RADII + 0.5, 60)).toBe(false);
    // A wider field never pushes the start inside ten radii.
    expect(wantsGeometryPrebuild(up, GEOMETRY_PREBUILD_WITHIN_RADII, 90)).toBe(true);
    // The telescope at a tenth of the field: the same disc in the frame at ten times the distance.
    expect(wantsGeometryPrebuild(up, 99, 6)).toBe(true);
    expect(wantsGeometryPrebuild(up, 101, 6)).toBe(false);
    // Far off in the cruise view, whatever the LOD pass's own estimate would read.
    expect(wantsGeometryPrebuild(up, 221, 60)).toBe(false);
    prebuildAll(up);
    expect(wantsGeometryPrebuild(up, 3.5, 60)).toBe(false);
    const swapped = earthUpgrade();
    upgradeGeometryOnApproach(swapped.up, Infinity);
    expect(wantsGeometryPrebuild(swapped.up, 3.5, 60)).toBe(false);
  });

  describe('off the main thread', () => {
    // A worker stand-in: requests wait in a queue until the test answers them,
    // and an answer is the worker's own build (fineSphereArrays), run here.
    // The first request is always the probe, which every test answers first.
    let queue: Array<{ request: FineSphereRequest; resolve: (reply: FineSphereReply) => void }>;
    const settled = () => new Promise((r) => setTimeout(r, 0));
    const build = (request: FineSphereRequest): FineSphereReply => ({
      ok: true,
      arrays: buildFineSphereArrays(request.radius, request.width, request.height, request.leaf),
      buildMs: 0,
    });
    async function answerAll(answer: (request: FineSphereRequest) => FineSphereReply = build): Promise<number> {
      let n = 0;
      while (queue.length) {
        const { request, resolve } = queue.shift()!;
        resolve(answer(request));
        n++;
        await settled();
      }
      return n;
    }
    /** Start the probe through a first step, and answer it as the worker would. */
    async function probed(up: GeometryUpgrade): Promise<void> {
      expect(prebuildGeometryStep(up)).toBe(false); // the probe is out: nothing yet
      expect(queue.length).toBe(1);
      await answerAll();
    }
    function sendAll(up: GeometryUpgrade): number {
      let sent = 0;
      while (prebuildGeometryStep(up)) sent++;
      return sent;
    }
    beforeEach(() => {
      queue = [];
      setFineSphereRoundTrip((request) => new Promise((resolve) => queue.push({ request, resolve })));
    });
    afterEach(() => setFineSphereRoundTrip(null));

    it('takes Earth\'s three spheres from the worker byte for byte, layouts included, and swaps them in', async () => {
      const ahead = earthUpgrade();
      await probed(ahead.up);
      expect(sendAll(ahead.up)).toBe(3); // one request per sphere, layout in the same request
      expect(sendAll(ahead.up)).toBe(0); // nothing sent twice while out
      expect(ahead.up.prebuilt.filter(Boolean)).toHaveLength(0);
      expect(await answerAll()).toBe(3);
      expect(ahead.up.applied).toBe(false);
      expect(prebuildGeometryStep(ahead.up)).toBe(false); // nothing left to build
      ahead.meshes.forEach((m) => expect(sphereWidthSegments(m)).toBe(96)); // nothing drawn early
      EARTH_SPHERES.forEach(({ name, radiusAU, streamed }, i) => {
        const g = ahead.up.prebuilt[i]!.geometry;
        expect(g).toBeInstanceOf(THREE.SphereGeometry);
        const fresh = new THREE.SphereGeometry(radiusAU, 256, 128);
        if (streamed) {
          const freshLayout = layGroundIndex(fresh, GROUND_LEAF_SEGMENTS);
          expect({ name, differs: sameLayout(groundIndexOf(g), freshLayout) }).toEqual({ name, differs: [] });
        } else {
          expect(groundIndexOf(g)).toBeUndefined();
        }
        expect({ name, differs: sameGeometry(g, fresh) }).toEqual({ name, differs: [] });
      });
      expect(upgradeGeometryOnApproach(ahead.up, Infinity)).toBe(true);
      const onTheSpot = earthUpgrade();
      upgradeGeometryOnApproach(onTheSpot.up, Infinity);
      EARTH_SPHERES.forEach(({ name }, i) => {
        const a = ahead.meshes[i].geometry;
        const b = onTheSpot.meshes[i].geometry;
        expect({ name, differs: sameGeometry(a, b) }).toEqual({ name, differs: [] });
        expect({ name, differs: sameLayout(groundIndexOf(a), groundIndexOf(b)) })
          .toEqual({ name, differs: EARTH_SPHERES[i].streamed ? [] : ['layout absent / absent'] });
      });
      expect(ahead.meshes.map((m) => sphereWidthSegments(m))).toEqual([256, 256, 256]);
      expect(ahead.up.prebuilt).toEqual([]);
    });

    it('a swap before the replies builds on the spot, and the late replies are dropped', async () => {
      const { up, meshes } = earthUpgrade();
      await probed(up);
      sendAll(up);
      expect(upgradeGeometryOnApproach(up, Infinity)).toBe(true);
      const fine = meshes.map((m) => m.geometry);
      await answerAll();
      meshes.forEach((m, i) => expect(m.geometry).toBe(fine[i]));
      expect(up.prebuilt).toEqual([]);
      const fresh = new THREE.SphereGeometry(EARTH_SPHERES[0].radiusAU, 256, 128);
      expect(sameLayout(groundIndexOf(meshes[0].geometry), layGroundIndex(fresh, GROUND_LEAF_SEGMENTS))).toEqual([]);
    });

    it('a failed request turns the worker off and the rest is built here, to the same bytes', async () => {
      const { up, meshes } = earthUpgrade();
      await probed(up);
      sendAll(up);
      await answerAll((request) => (request.radius === EARTH_SPHERES[0].radiusAU ? build(request) : { ok: false, error: 'boom' }));
      expect(up.inflight.filter(Boolean)).toHaveLength(0);
      expect(up.prebuilt[0]!.leaf).toBe(GROUND_LEAF_SEGMENTS); // the globe came back before the failure
      // From here on, one piece a frame on this thread, and no request sent.
      const pieces = prebuildAll(up);
      expect(pieces).toBe(3); // night arrays and layout, deck arrays
      expect(queue).toHaveLength(0);
      upgradeGeometryOnApproach(up, Infinity);
      const onTheSpot = earthUpgrade();
      upgradeGeometryOnApproach(onTheSpot.up, Infinity);
      EARTH_SPHERES.forEach(({ name }, i) => {
        expect({ name, differs: sameGeometry(meshes[i].geometry, onTheSpot.meshes[i].geometry) }).toEqual({ name, differs: [] });
      });
    });

    it('a probe that comes back with other bytes keeps every sphere on the main thread', async () => {
      const { up } = earthUpgrade();
      expect(prebuildGeometryStep(up)).toBe(false);
      await answerAll((request) => {
        const reply = build(request) as Extract<FineSphereReply, { ok: true }>;
        reply.arrays.position[0] += 1e-3;
        return reply;
      });
      expect(prebuildAll(up)).toBe(5); // the main-thread pieces, as before
      expect(queue).toHaveLength(0);
    });

    it('a sphere whose leaf changes while it is out is asked for again with the new one', async () => {
      const meshes = EARTH_SPHERES.map(({ radiusAU }) => new THREE.Mesh(new THREE.SphereGeometry(radiusAU, 96, 48)));
      const up = makeGeometryUpgrade([{ mesh: meshes[0], radiusAU: EARTH_SPHERES[0].radiusAU }]);
      await probed(up);
      expect(prebuildGeometryStep(up)).toBe(true); // sent with no leaf
      markStreamedGround(up, meshes[0], GROUND_LEAF_SEGMENTS);
      await answerAll();
      expect(up.prebuilt[0]).toBeUndefined(); // the reply was for a sphere no longer wanted
      expect(prebuildGeometryStep(up)).toBe(true);
      expect(queue[0].request.leaf).toBe(GROUND_LEAF_SEGMENTS);
      await answerAll();
      expect(up.prebuilt[0]!.leaf).toBe(GROUND_LEAF_SEGMENTS);
      expect(prebuildGeometryStep(up)).toBe(false);
    });
  });
});

describe('a moon that is not round', () => {
  const bytesOf = (array: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) =>
    Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  /** Which of position, normal, uv, index and parameters differ in bytes. */
  function differs(a: THREE.BufferGeometry, b: THREE.BufferGeometry): string[] {
    const out: string[] = [];
    for (const name of ['position', 'normal', 'uv']) {
      const x = a.getAttribute(name).array as Float32Array;
      const y = b.getAttribute(name).array as Float32Array;
      if (x.constructor !== y.constructor || !bytesOf(x).equals(bytesOf(y))) out.push(name);
    }
    const ia = a.index!.array as Uint16Array;
    const ib = b.index!.array as Uint16Array;
    if (ia.constructor !== ib.constructor || !bytesOf(ia).equals(bytesOf(ib))) out.push('index');
    if (JSON.stringify((a as THREE.SphereGeometry).parameters) !== JSON.stringify((b as THREE.SphereGeometry).parameters)) {
      out.push('parameters');
    }
    return out;
  }
  /** Mars's moons as the app creates them, Phobos and Deimos shaped. */
  function marsMoons() {
    const moons = createMoonMeshes('Mars');
    return { phobos: moons.find((m) => m.data.name === 'Phobos')!, deimos: moons.find((m) => m.data.name === 'Deimos')! };
  }
  /** Every vertex sits at f(direction) times the radius, the direction being
   *  three's own sphere's. */
  function isShaped(geometry: THREE.BufferGeometry, shape: MoonShape, radius: number, width: number): boolean {
    const plain = new THREE.SphereGeometry(radius, width, width / 2);
    const p = geometry.getAttribute('position').array as Float32Array;
    const p0 = plain.getAttribute('position').array as Float32Array;
    const n0 = plain.getAttribute('normal').array as Float32Array;
    for (let i = 0; i < p.length; i += 3) {
      const f = moonShapeRadius(shape, n0[i], n0[i + 1], n0[i + 2]);
      for (let k = 0; k < 3; k++) if (p[i + k] !== Math.fround(p0[i + k] * f)) return false;
    }
    return differs(geometry, plain).every((d) => d === 'position' || d === 'normal');
  }

  it('creates every moon at boot as today\'s plain sphere, shaped or not', () => {
    for (const planet of PLANETS) {
      for (const moon of createMoonMeshes(planet.name)) {
        const segments = moon.data.radiusKm > 1000 ? 64 : 48;
        const today = new THREE.SphereGeometry(moon.data.radiusAU, segments, segments / 2);
        expect({ name: moon.data.name, differs: differs(moon.mesh.geometry, today) })
          .toEqual({ name: moon.data.name, differs: [] });
        expect(moon.shape === null, moon.data.name).toBe(!(moon.data.name in MOON_SHAPES));
      }
    }
  });

  it('gives a round moon no shape step and the same fine sphere as before', () => {
    const io = createMoonMeshes('Jupiter').find((m) => m.data.name === 'Io')!;
    const before = io.mesh.geometry;
    expect(shapeMoonGeometry(io)).toBe(false);
    expect(io.mesh.geometry).toBe(before);
    expect(upgradeGeometryOnApproach(io.geometryUpgrade, Infinity)).toBe(true);
    const today = new THREE.SphereGeometry(io.data.radiusAU, 256, 128);
    expect(differs(io.mesh.geometry, today)).toEqual([]);
    expect(io.mesh.geometry.userData.moonShape).toBeUndefined();
  });

  it('builds the shaped first mesh at the paint step, once', () => {
    const { phobos } = marsMoons();
    const plain = phobos.mesh.geometry;
    const plainDisposed = watchDispose(plain);
    expect(shapeMoonGeometry(phobos)).toBe(true);
    const first = phobos.mesh.geometry;
    expect(plainDisposed()).toBe(true);
    expect(sphereWidthSegments(phobos.mesh)).toBe(shapedFirstSegments(phobos.shape!));
    expect(isShaped(first, phobos.shape!, phobos.data.radiusAU, 68)).toBe(true);
    expect(first.userData.moonShape).toBe('Phobos:full');
    // Again, as the gate and a repaint would: nothing.
    const firstDisposed = watchDispose(first);
    expect(shapeMoonGeometry(phobos)).toBe(false);
    expect(phobos.mesh.geometry).toBe(first);
    expect(firstDisposed()).toBe(false);
  });

  it('never replaces a fine sphere: a repaint after a lost context leaves it alone', () => {
    const { phobos } = marsMoons();
    shapeMoonGeometry(phobos);
    expect(upgradeGeometryOnApproach(phobos.geometryUpgrade, Infinity)).toBe(true);
    const fine = phobos.mesh.geometry;
    const fineDisposed = watchDispose(fine);
    expect(isShaped(fine, phobos.shape!, phobos.data.radiusAU, 256)).toBe(true);
    // What invalidateRtPaintedMoons does, then the repaint's shape step.
    phobos.painted = false;
    expect(shapeMoonGeometry(phobos)).toBe(false);
    expect(phobos.mesh.geometry).toBe(fine);
    expect(fineDisposed()).toBe(false);
    expect(sphereWidthSegments(phobos.mesh)).toBe(256);
  });

  it('leaves a moon swapped before its first paint on its shaped fine sphere', () => {
    // An arrival that forced the swap before the paint: the swap built the
    // fine sphere shaped, and the paint step has nothing to do.
    const { deimos } = marsMoons();
    expect(upgradeGeometryOnApproach(deimos.geometryUpgrade, Infinity)).toBe(true);
    const fine = deimos.mesh.geometry;
    expect(isShaped(fine, deimos.shape!, deimos.data.radiusAU, 256)).toBe(true);
    expect(shapeMoonGeometry(deimos)).toBe(false);
    expect(deimos.mesh.geometry).toBe(fine);
  });

  it('builds the same shaped fine sphere on the spot, as a main-thread piece and from the worker', async () => {
    const onTheSpot = marsMoons().phobos;
    shapeMoonGeometry(onTheSpot);
    upgradeGeometryOnApproach(onTheSpot.geometryUpgrade, Infinity);

    const piece = marsMoons().phobos;
    shapeMoonGeometry(piece);
    // No worker in node: the pre-build runs here, one piece.
    expect(prebuildGeometryStep(piece.geometryUpgrade)).toBe(true);
    expect(prebuildGeometryStep(piece.geometryUpgrade)).toBe(false);
    upgradeGeometryOnApproach(piece.geometryUpgrade, Infinity);

    // The worker's path: the request crosses by structured clone, as a
    // postMessage does, and is built by the worker's own function.
    const asked: FineSphereRequest[] = [];
    setFineSphereRoundTrip(async (request) => {
      const sent = structuredClone(request);
      asked.push(sent);
      return {
        ok: true,
        arrays: buildFineSphereArrays(sent.radius, sent.width, sent.height, sent.leaf, sent.shape),
        buildMs: 0,
      } satisfies FineSphereReply;
    });
    try {
      const worker = marsMoons().phobos;
      shapeMoonGeometry(worker);
      expect(prebuildGeometryStep(worker.geometryUpgrade)).toBe(false); // the probe goes out
      await new Promise((r) => setTimeout(r, 0));
      expect(prebuildGeometryStep(worker.geometryUpgrade)).toBe(true); // the sphere goes out
      await new Promise((r) => setTimeout(r, 0));
      expect(asked[1].shape).toEqual(worker.shape);
      expect(worker.geometryUpgrade.prebuilt[0]!.geometry.userData.moonShape).toBe('Phobos:full');
      upgradeGeometryOnApproach(worker.geometryUpgrade, Infinity);

      for (const [name, moon] of [['piece', piece], ['worker', worker]] as const) {
        expect({ name, differs: differs(moon.mesh.geometry, onTheSpot.mesh.geometry) }).toEqual({ name, differs: [] });
        expect(moon.mesh.geometry.userData.moonShape, name).toBe('Phobos:full');
      }
      expect(isShaped(onTheSpot.mesh.geometry, onTheSpot.shape!, onTheSpot.data.radiusAU, 256)).toBe(true);
    } finally {
      setFineSphereRoundTrip(null);
    }
  });

  describe('built ahead in the worker', () => {
    // The worker stand-in answers on request, as the off-thread tests above do.
    let queue: Array<{ request: FineSphereRequest; resolve: (reply: FineSphereReply) => void }>;
    const settled = () => new Promise((r) => setTimeout(r, 0));
    async function answerAll(): Promise<void> {
      while (queue.length) {
        const { request, resolve } = queue.shift()!;
        resolve({ ok: true, arrays: buildFineSphereArrays(request.radius, request.width, request.height, request.leaf, request.shape), buildMs: 0 });
        await settled();
      }
    }
    beforeEach(() => {
      queue = [];
      setFineSphereRoundTrip((request) => new Promise((resolve) => queue.push({ request, resolve })));
    });
    afterEach(() => setFineSphereRoundTrip(null));

    it('asks for a shaped moon\'s fine sphere as soon as it is shown, at any distance; a round one still waits for ten radii', async () => {
      const { phobos } = marsMoons();
      const io = createMoonMeshes('Jupiter').find((m) => m.data.name === 'Io')!;
      expect(prebuildGeometryStep(phobos.geometryUpgrade)).toBe(false); // the probe goes out
      await answerAll();
      expect(wantsGeometryPrebuild(phobos.geometryUpgrade, 1e6, 60)).toBe(true);
      expect(wantsGeometryPrebuild(io.geometryUpgrade, 1e6, 60)).toBe(false);
      expect(wantsGeometryPrebuild(io.geometryUpgrade, GEOMETRY_PREBUILD_WITHIN_RADII, 60)).toBe(true);
      expect(prebuildGeometryStep(phobos.geometryUpgrade)).toBe(true);
      await answerAll();
      expect(wantsGeometryPrebuild(phobos.geometryUpgrade, 1e6, 60)).toBe(false); // built
      // The swap then has nothing left to build.
      const built = phobos.geometryUpgrade.prebuilt[0]!.geometry;
      expect(upgradeGeometryOnApproach(phobos.geometryUpgrade, Infinity)).toBe(true);
      expect(phobos.mesh.geometry).toBe(built);
    });

    it('waits for ten radii like any body when the fine spheres are built on this thread', () => {
      setFineSphereRoundTrip(null); // no Worker in node: the verdict is the main thread
      const { phobos } = marsMoons();
      expect(fineSphereWorkerReady()).toBe(false);
      expect(wantsGeometryPrebuild(phobos.geometryUpgrade, 1e6, 60)).toBe(false);
      expect(wantsGeometryPrebuild(phobos.geometryUpgrade, GEOMETRY_PREBUILD_WITHIN_RADII, 60)).toBe(true);
    });

    /** One frame of the mode's per-frame pass for a moon shown or not: it
     *  is told which, and a shown moon takes a pre-build step if it wants. */
    function showFrame(moon: MoonMesh, shown: boolean): void {
      geometryPrebuildShown(moon.geometryUpgrade, shown);
      if (shown && wantsGeometryPrebuild(moon.geometryUpgrade, 1e6, 60)) prebuildGeometryStep(moon.geometryUpgrade);
    }
    async function probed(moon: MoonMesh): Promise<void> {
      prebuildGeometryStep(moon.geometryUpgrade);
      await answerAll(); // the probe
    }
    /** Count the sphere requests (not the probe) per moon, and the most a
     *  moon ever has out at once. */
    function counting(): { sent: Map<string, number>; mostOut: () => number } {
      const sent = new Map<string, number>();
      const out = new Map<string, number>();
      let most = 0;
      setFineSphereRoundTrip((request) => {
        const key = request.shape?.key;
        if (!key) return new Promise((resolve) => queue.push({ request, resolve })); // the probe
        sent.set(key, (sent.get(key) ?? 0) + 1);
        out.set(key, (out.get(key) ?? 0) + 1);
        most = Math.max(most, out.get(key)!);
        return new Promise((resolve) => queue.push({ request, resolve: (reply) => { out.set(key, out.get(key)! - 1); resolve(reply); } }));
      });
      return { sent, mostOut: () => most };
    }

    it('gives a shaped moon\'s early sphere back on its second hidden frame in a row', async () => {
      const { phobos } = marsMoons();
      await probed(phobos);
      showFrame(phobos, true);
      await answerAll();
      expect(phobos.geometryUpgrade.prebuilt[0]).toBeDefined();
      showFrame(phobos, false);
      expect(phobos.geometryUpgrade.prebuilt[0]).toBeDefined(); // one hidden frame: kept
      showFrame(phobos, false);
      expect(phobos.geometryUpgrade.prebuilt).toEqual([]);
    });

    it('never has two requests out: shown again with one out, it takes that reply instead of asking again', async () => {
      const { deimos } = marsMoons();
      await probed(deimos);
      showFrame(deimos, true);
      expect(queue).toHaveLength(1);
      for (let k = 0; k < 3; k++) showFrame(deimos, false); // given back
      showFrame(deimos, true);
      for (let k = 0; k < 3; k++) showFrame(deimos, false);
      showFrame(deimos, true);
      expect(queue).toHaveLength(1); // still the one request
      await answerAll();
      expect(deimos.geometryUpgrade.prebuilt[0]).toBeDefined();
      expect(wantsGeometryPrebuild(deimos.geometryUpgrade, 1e6, 60)).toBe(false);
      // The swap finds it built.
      const built = deimos.geometryUpgrade.prebuilt[0]!.geometry;
      upgradeGeometryOnApproach(deimos.geometryUpgrade, Infinity);
      expect(deimos.mesh.geometry).toBe(built);
    });

    it('gives a reply back as it lands when the moon has been given back, and asks once more when it is shown again', async () => {
      const { deimos } = marsMoons();
      await probed(deimos);
      showFrame(deimos, true);
      showFrame(deimos, false);
      showFrame(deimos, false);
      await answerAll();
      expect(deimos.geometryUpgrade.prebuilt).toEqual([]);
      expect(deimos.geometryUpgrade.inflight).toEqual([undefined]);
      showFrame(deimos, true);
      expect(queue).toHaveLength(1);
    });

    it('takes a reply that lands on a single hidden frame, then gives it back the frame after if the moon stays hidden', async () => {
      const { deimos } = marsMoons();
      await probed(deimos);
      showFrame(deimos, true);
      showFrame(deimos, false);
      await answerAll();
      expect(deimos.geometryUpgrade.prebuilt[0]).toBeDefined();
      showFrame(deimos, false);
      expect(deimos.geometryUpgrade.prebuilt).toEqual([]);
    });

    it('flickering in and out of view frame by frame, asks once; flickering slower, once a cycle', async () => {
      const { phobos, deimos } = marsMoons();
      const { sent, mostOut } = counting();
      await probed(phobos);
      // The worker answers before the next frame, as it does in a browser.
      for (let frame = 0; frame < 120; frame++) {
        showFrame(phobos, frame % 2 === 0);
        await answerAll();
      }
      expect(sent.get('Phobos:full')).toBe(1);
      expect(phobos.geometryUpgrade.prebuilt[0]).toBeDefined();
      // Two frames shown, two hidden: given back and asked for again each time.
      for (let frame = 0; frame < 120; frame++) {
        showFrame(deimos, frame % 4 < 2);
        await answerAll();
      }
      expect(sent.get('Deimos:full')).toBe(30);
      expect(mostOut()).toBe(1);
      // Gone: nothing held.
      for (const moon of [phobos, deimos]) { showFrame(moon, false); showFrame(moon, false); }
      expect(phobos.geometryUpgrade.prebuilt).toEqual([]);
      expect(deimos.geometryUpgrade.prebuilt).toEqual([]);
    });

    it('one request out at a time however slowly the worker answers', async () => {
      const { phobos } = marsMoons();
      const { mostOut } = counting();
      await probed(phobos);
      for (let frame = 0; frame < 120; frame++) {
        showFrame(phobos, frame % 3 !== 2);
        if (frame % 7 === 6) await answerAll();
      }
      expect(mostOut()).toBe(1);
    });

    it('leaves a round body\'s pre-built sphere alone', async () => {
      const io = createMoonMeshes('Jupiter').find((m) => m.data.name === 'Io')!;
      prebuildGeometryStep(io.geometryUpgrade);
      await answerAll(); // the probe
      prebuildGeometryStep(io.geometryUpgrade);
      await answerAll();
      const built = io.geometryUpgrade.prebuilt[0];
      expect(built).toBeDefined();
      geometryPrebuildShown(io.geometryUpgrade, false);
      geometryPrebuildShown(io.geometryUpgrade, false);
      expect(io.geometryUpgrade.prebuilt[0]).toBe(built);
    });
  });

  it('draws a moon round for the session when its shape fails to build', () => {
    const { phobos } = marsMoons();
    const plain = phobos.mesh.geometry;
    const broken = { ...phobos.shape! } as MoonShape;
    Object.defineProperty(broken, 'lumps', { get() { throw new Error('boom'); } });
    phobos.shape = broken;
    phobos.geometryUpgrade.spheres.forEach((sphere) => { (sphere as { shape?: MoonShape | null }).shape = broken; });
    expect(shapeMoonGeometry(phobos)).toBe(false);
    expect(phobos.shape).toBeNull();
    expect(phobos.mesh.geometry).toBe(plain);
    upgradeGeometryOnApproach(phobos.geometryUpgrade, Infinity);
    expect(differs(phobos.mesh.geometry, new THREE.SphereGeometry(phobos.data.radiusAU, 256, 128))).toEqual([]);
  });

  it('resolves the shape for the switch the page was opened with', () => {
    expect(moonShapeFor('Phobos')?.key).toBe('Phobos:full');
  });
});

describe('upgradeComplete', () => {
  const atTier = (appliedTier: TextureTier | null, effectiveMaxTier: TextureTier) =>
    ({ appliedTier, effectiveMaxTier }) as TextureUpgrade;

  it('is the settled state the per-frame loop skips on', () => {
    expect(upgradeComplete(atTier(null, '8k'))).toBe(false); // still on the boot map
    expect(upgradeComplete(atTier('4k', '8k'))).toBe(false); // mid-ladder
    expect(upgradeComplete(atTier('8k', '8k'))).toBe(true); // goal reached
    expect(upgradeComplete(atTier('4k', '4k'))).toBe(true); // device ceiling reached
  });
});

describe('colour tier precedence', () => {
  it('keeps the highest tier whichever order the maps arrive in', () => {
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    const big = new THREE.Texture();
    expect(applyColorTierTexture(mat, big, TIER_RANK['8k'])).toBe(true);
    expect(mat.map).toBe(big);

    const late = new THREE.Texture();
    const lateDisposed = watchDispose(late);
    expect(applyColorTierTexture(mat, late, TIER_RANK['4k'])).toBe(false);
    expect(mat.map).toBe(big);
    expect(lateDisposed()).toBe(true);
  });

  it('moves a colour-as-bump alias onto the upgraded map', () => {
    // Pluto (and every non-gas body without a normal map) aliases one texture
    // as both colour and bump; the alias must never point at freed memory.
    const base = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ map: base, bumpMap: base });
    trackMaterial(mat);
    const baseDisposed = watchDispose(base);
    const sharp = new THREE.Texture();
    expect(applyColorTierTexture(mat, sharp, TIER_RANK['4k'])).toBe(true);
    expect(mat.map).toBe(sharp);
    expect(mat.bumpMap).toBe(sharp);
    expect(baseDisposed()).toBe(true);
  });

  it('drops a superseded map that was still waiting in the warm queue', () => {
    const uploaded: THREE.Texture[] = [];
    bindTextureWarmer((tex) => uploaded.push(tex));
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);

    const mid = new THREE.Texture();
    applyColorTierTexture(mat, mid, TIER_RANK['4k']);
    queueTextureWarm(mid);

    const big = new THREE.Texture();
    applyColorTierTexture(mat, big, TIER_RANK['8k']); // disposes mid
    queueTextureWarm(big);

    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    // Uploading the disposed map would allocate GPU storage nothing frees.
    expect(uploaded).toEqual([big]);
  });
});

describe('lodMeasurementRelevant', () => {
  const H = 844;
  const geoApplied = () => ({ ...makeGeometryUpgrade([]), applied: true });

  it('pulls the measurement when the overestimate crosses the geometry threshold', () => {
    const geo = makeGeometryUpgrade([]);
    expect(lodMeasurementRelevant(geo, [], 1251, H, null)).toBe(true);
    expect(lodMeasurementRelevant(geo, [], 1249, H, null)).toBe(false);
    expect(lodMeasurementRelevant(geoApplied(), [], 1e6, H, null)).toBe(false);
  });

  it('pulls the measurement when an unfinished ladder could earn a tier', () => {
    withMaxTextureSize(16384);
    const up = ladderHandle('moon'); // ['4k', '8k']
    expect(lodMeasurementRelevant(geoApplied(), [up], 0.16 * H, H, null)).toBe(true);
    expect(lodMeasurementRelevant(geoApplied(), [up], 0.14 * H, H, null)).toBe(false);
    up.appliedTier = '8k'; // ladder complete: nothing to earn at any size
    expect(lodMeasurementRelevant(geoApplied(), [up], 1e6, H, null)).toBe(false);
  });

  it('keeps measuring a partially-climbed ladder, but not a band it already climbed', () => {
    withMaxTextureSize(16384);
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    expect(lodMeasurementRelevant(geoApplied(), [up], 0.23 * H, H, null)).toBe(true);
    // Inside the 4K band with 4K already applied nothing is fetchable: the
    // earned tier must also RESOLVE to a remaining step to pull a measurement.
    expect(lodMeasurementRelevant(geoApplied(), [up], 0.16 * H, H, null)).toBe(false);
    expect(lodMeasurementRelevant(geoApplied(), [up], 0.14 * H, H, null)).toBe(false);
  });

  it('pulls the measurement for an eligible procedural moon above its disc threshold', () => {
    expect(lodMeasurementRelevant(geoApplied(), [], 81, H, 80)).toBe(true);
    expect(lodMeasurementRelevant(geoApplied(), [], 79, H, 80)).toBe(false);
    expect(lodMeasurementRelevant(geoApplied(), [], 500, H, null)).toBe(false);
  });

  it('an Infinity estimate (near/straddling pose) always measures while work remains', () => {
    withMaxTextureSize(16384);
    const up = ladderHandle('moon');
    expect(lodMeasurementRelevant(geoApplied(), [up], Infinity, H, null)).toBe(true);
    expect(lodMeasurementRelevant(makeGeometryUpgrade([]), [], Infinity, H, null)).toBe(true);
  });
});

describe('the ladder\'s live weight', () => {
  const mib = (bytes: number) => bytes / (1024 * 1024);

  it('prices a rung before it is fetched, from the tier name and the file it resolves to', () => {
    // What the admission gate is handed, and the only figure it can have
    // before a byte arrives: the tier's nominal width, at a byte a texel where
    // the rung ships as a container this session can transcode.
    bindKtx2TierLoader(null);
    expect(mib(tierUploadBytes('moon', '4k'))).toBeCloseTo(42.7, 1);
    expect(mib(tierUploadBytes('moon', '8k'))).toBeCloseTo(170.7, 1);
    bindKtx2TierLoader(() => {}, true);
    try {
      expect(mib(tierUploadBytes('moon', '8k'))).toBeCloseTo(42.7, 1);
      // A rung with no container of its own stays four bytes a texel whatever
      // the session can read.
      expect(mib(tierUploadBytes('venus', '4k'))).toBeCloseTo(42.7, 1);
    } finally {
      bindKtx2TierLoader(null);
    }
  });

  it('weighs a handle by the tier it has applied, and nothing while it is on its boot map', () => {
    const material = new THREE.MeshStandardMaterial();
    const up = makeTextureUpgrade('moon', material)!;
    expect(appliedTierGpuBytes(up)).toBe(0); // still on the map it booted with
    up.appliedTier = '4k';
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(42.7, 1);
    up.appliedTier = '8k';
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(170.7, 1);
    // …at a quarter of that once the 8K arrives GPU-compressed.
    material.map = new THREE.Texture();
    (material.map as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(42.7, 1);
  });
});

describe('Earth\'s night lights on the colour ladder', () => {
  // The night map is a colour map on a shader shell rather than in `map`, so
  // it is the one place the ladder has to find a material's map somewhere
  // else. Everything below is the same machinery the globe and the cloud deck
  // use — that is the point of it.
  function nightMaterial(boot: THREE.Texture | null): THREE.ShaderMaterial {
    const mat = new THREE.ShaderMaterial({ uniforms: { nightTexture: { value: boot } } });
    wireEarthLateDetail(
      {
        night: createLateTextureSlot(), clouds: createLateTextureSlot(), bump: createLateTextureSlot(),
        roughness: createLateTextureSlot(), seaWind: createLateTextureSlot(),
      },
      mat, new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial(),
    );
    return mat;
  }

  it('reads and writes the map through the uniform the material names', () => {
    const boot = fakeTexture('boot');
    const mat = nightMaterial(boot);
    expect(materialColorMap(mat)).toBe(boot);
    const sharper = fakeTexture('4k');
    expect(applyColorTierTexture(mat, sharper, TIER_RANK['4k'])).toBe(true);
    expect(mat.uniforms.nightTexture.value).toBe(sharper);
    expect(materialColorMap(mat)).toBe(sharper);
    // …and a standard material is still read out of `map`.
    const std = new THREE.MeshStandardMaterial({ map: boot });
    expect(materialColorMap(std)).toBe(boot);
  });

  it('refuses a lower tier once a higher one is on the shell', () => {
    const mat = nightMaterial(fakeTexture('boot'));
    const sharper = fakeTexture('8k');
    applyColorTierTexture(mat, sharper, TIER_RANK['8k']);
    const late = fakeTexture('2k late');
    const spy = disposeSpy(late);
    expect(applyColorTierTexture(mat, late, TIER_RANK['2k'])).toBe(false);
    expect(mat.uniforms.nightTexture.value).toBe(sharper);
    expect(spy.disposed).toBe(true);
  });

  it('stops at 4K on every profile — there is no 8K night map to fetch', () => {
    withMaxTextureSize(16384);
    expect(makeTextureUpgrade('earthNight', nightMaterial(null))!.tiers).toEqual(['4k']);
    expect(makeTextureUpgrade('earthNight', nightMaterial(null))!.effectiveMaxTier).toBe('4k');
    withMaxTextureSize(16384, true);
    expect(makeTextureUpgrade('earthNight', nightMaterial(null))!.effectiveMaxTier).toBe('4k');
  });

  it('weighs against the sector envelope like any other colour map', () => {
    withMaxTextureSize(16384);
    const mat = nightMaterial(fakeTexture('boot'));
    const up = makeTextureUpgrade('earthNight', mat)!;
    expect(appliedTierGpuBytes(up)).toBe(0); // still on the boot map
    up.appliedTier = '4k';
    mat.uniforms.nightTexture.value = mapTexture(4096);
    expect(appliedTierGpuBytes(up) / (1024 * 1024)).toBeCloseTo(42.7, 1);
  });
});

describe('the ladder against the sector memory envelope', () => {
  const mib = (bytes: number) => bytes / (1024 * 1024);
  afterEach(() => bindKtx2TierLoader(null));

  /** Every body with a ladder on the top tier this profile allows, all at
   *  once: the heaviest the ladder can be once every optional map has been
   *  earned. `transcoder` is whether this session can read a compressed
   *  container — with none, the rungs that ship only as one are not part of
   *  the ladder at all and the two with a webp twin cost four times as much.
   *  `appliedTierGpuBytes` reads the texture, so the maps here are what the
   *  rungs really put on the GPU. */
  type Held = Array<{ up: TextureUpgrade; material: THREE.MeshStandardMaterial }>;
  /** The handles behind that, each with its material. `bandFor` gives each
   *  key's screen fraction for its release band (0, far away, by default),
   *  tracked at time 0. */
  function heaviestLadder(touch: boolean, transcoder: boolean, bandFor: (key: string) => number = () => 0): Held {
    bindKtx2TierLoader(transcoder ? () => {} : null, transcoder);
    withMaxTextureSize(16384, touch);
    const held: Held = [];
    for (const key of Object.keys(TEXTURE_UPGRADE_TIERS)) {
      const material = trackMaterial(new THREE.MeshStandardMaterial());
      const up = makeTextureUpgrade(key, material);
      if (!up) continue; // every rung of this key ships only as a container
      up.appliedTier = up.effectiveMaxTier;
      material.map = rungTexture(key, up.appliedTier);
      trackReleaseBand(up, bandFor(key), 0);
      held.push({ up, material });
    }
    return held;
  }
  const bytesOf = (held: Held) => held.reduce((sum, h) => sum + appliedTierGpuBytes(h.up), 0);
  function ladderWorstCaseBytes(touch: boolean, transcoder: boolean): number {
    return bytesOf(heaviestLadder(touch, transcoder));
  }

  /** The tiles' shortfall planning one release at a time over `held` on the
   *  desktop row, pool held, every swap landing at once, until `done` or
   *  nothing may go. Returns what it took, as "key tier". Every release must
   *  drop to a container: never a webp, never the boot map. */
  function releaseUntil(held: Held, done: () => boolean): string[] {
    const profile = UNMEASURED_DESKTOP_PROFILE;
    const pool = cloudFieldPoolBytes(profile.cloudFieldLayers);
    const nowMs = 60_000; // past every dwell, compressed or not
    const taken: string[] = [];
    while (!done()) {
      const candidates = held.flatMap((h, i) => {
        const low = releaseOffer(h.up, nowMs, false);
        return low ? [releaseCandidate(h.up, low, String(i), i)] : [];
      });
      const victim = planRelease(candidates, {
        ladderBytes: bytesOf(held), envelopeBytes: profile.envelopeBytes - pool, containersOnly: true,
      });
      if (!victim) break;
      const { up, material } = held[Number(victim.id)];
      const low = releaseTargetTier(up)!;
      expect(`${up.key} -> ${resolveTierFile(up.key, low)}`).toMatch(/\.ktx2$/);
      taken.push(`${up.key} ${up.appliedTier}`);
      up.appliedTier = low; // the swap lands
      material.map = rungTexture(up.key, low);
    }
    return taken;
  }

  it('sums the heaviest a desktop ladder can be, and what that leaves the tiles', () => {
    // What a desktop session could hold if it toured everything and gave
    // nothing back: four 4K containers at 10.7 MiB (the photo moons whose
    // ladder stops at 4K: Mimas, Rhea, Iapetus and Charon), three 4K webp
    // rungs at 42.7 (Venus, Saturn, and Mars, whose Tianwen-1 map is too rich
    // in texture for a container to clear the wire cap its Viking map
    // cleared), and fourteen 8K containers at 42.7 — the Moon, the cloud
    // deck, Earth's globe and its night lights, Mercury, Jupiter, and the
    // eight bodies with an 8K photo rung. Jupiter's 4K webp is climbed past,
    // so it is not in the sum. The 4K containers the boot warm uses are not
    // in this sum: the Moon, the deck and the night lights all reach 8K on a
    // desktop, so the rung their container serves has been climbed past by
    // the time the ladder is at its heaviest. They buy a frame, not memory,
    // here; Mercury's and the 8K photo moons' 4K containers are climbed past
    // the same way.
    const real = ladderWorstCaseBytes(false, true);
    expect(mib(real)).toBeCloseTo(
      4 * mib(equirectMapGpuBytes(4096, true))
      + 3 * mib(equirectMapGpuBytes(4096))
      + 14 * mib(equirectMapGpuBytes(8192, true)),
      1,
    );
    expect(mib(real)).toBeCloseTo(768.0, 1);
    // The cloud field's pool comes off the top of the envelope before either
    // spender: twelve 10.67 MiB pages on this row, held for the session.
    const pool = cloudFieldPoolBytes(UNMEASURED_DESKTOP_PROFILE.cloudFieldLayers);
    expect(mib(pool)).toBeCloseTo(12 * 10.67, 0);
    const budget = sectorBudgetBytes(UNMEASURED_DESKTOP_PROFILE, real,
      UNMEASURED_DESKTOP_PROFILE.sectorFloorBytes, pool);
    expect(mib(budget)).toBeCloseTo(1024 - mib(pool) - mib(real), 1);
    // Twenty-one bodies with a ladder no longer leave the tiles their working
    // set if every one of them is held at its top at once: under six Earth
    // sets of the sixteen the streamer may keep (and it was already ten,
    // short of sixteen, before these three moons took their 8K rungs, once
    // the pool is counted). What answers it is the tiles' shortfall, which
    // hands far containers back until the working set fits or nothing is
    // left that may go (the test below); this sum is what it starts from.
    const set = sectorSetGpuBytes(SECTOR_SETS.Earth);
    expect(Math.floor(budget / set)).toBe(5);
    expect(UNMEASURED_DESKTOP_PROFILE.ceilingBytes / set)
      .toBeGreaterThanOrEqual(UNMEASURED_DESKTOP_PROFILE.residentCap);

    // And with no transcoder at all: the rungs that keep a webp twin cost
    // 170.7 MiB each at 8K, and every container-only rung is not fetched at
    // all — Earth's globe stays on the 4096 map it boots with, and each photo
    // moon stays on its boot map — rather than the ladder charging 171 MiB
    // apiece for maps that do not exist in that form. Five 4K maps, Earth's
    // 4K night shell and two 8K ones, which still sits under the ladder's own
    // ceiling (the envelope less the tiles' floor), so nothing refuses it.
    const worst = ladderWorstCaseBytes(false, false);
    // One 4K webp fewer than before: Mercury's rungs are containers now.
    expect(mib(worst)).toBeCloseTo(554.7, 1);
    // ...with the cloud field's pool held out of the envelope too, as a session
    // that asked for the field holds it.
    expect(worst).toBeLessThanOrEqual(
      ladderCeilingBytes(UNMEASURED_DESKTOP_PROFILE, UNMEASURED_DESKTOP_PROFILE.sectorFloorBytes, pool),
    );
    // Without a transcoder Mercury has no rung at all (both of its rungs are
    // containers), which is one 4K webp fewer than this ladder used to hold.
    expect(mib(UNMEASURED_DESKTOP_PROFILE.envelopeBytes - worst)).toBeCloseTo(469.3, 1);
    // Less the pool, that leaves fifteen whole sets: one short of the working
    // set, on the one ladder the tiles' shortfall has nothing to take from —
    // with no transcoder there is no container to drop to, and the webp
    // rungs are not the tiles' to give back.
    const worstBudget = sectorBudgetBytes(UNMEASURED_DESKTOP_PROFILE, worst,
      UNMEASURED_DESKTOP_PROFILE.sectorFloorBytes, pool);
    expect(mib(worstBudget)).toBeCloseTo(1024 - mib(pool) - mib(worst), 1);
    expect(Math.floor(worstBudget / set)).toBe(UNMEASURED_DESKTOP_PROFILE.residentCap - 1);
  });

  it('gives out-of-band containers back until the tiles hold their working set', () => {
    // The heaviest desktop ladder above, every body far away and past its
    // dwell, the pool held.
    const profile = UNMEASURED_DESKTOP_PROFILE;
    const pool = cloudFieldPoolBytes(profile.cloudFieldLayers);
    const set = sectorSetGpuBytes(SECTOR_SETS.Earth);
    const held = heaviestLadder(false, true);
    const sets = () => sectorBudgetBytes(profile, bytesOf(held), profile.sectorFloorBytes, pool) / set;
    const start = bytesOf(held);
    expect(sets()).toBeLessThan(profile.residentCap);
    const taken = releaseUntil(held, () => sets() >= profile.residentCap);
    expect(sets()).toBeGreaterThanOrEqual(profile.residentCap);
    // Each of these is an 8K container giving way to its 4K one, 32 MiB
    // apiece, and it takes as many as the shortfall needs and no more.
    const step = equirectMapGpuBytes(8192, true) - equirectMapGpuBytes(4096, true);
    const owed = start + pool + profile.residentCap * set - profile.envelopeBytes;
    expect(taken.length).toBe(Math.ceil(owed / step));
    for (const t of taken) expect(t).toMatch(/ 8k$/);
  });

  it('gives back only what is far when Earth\'s own tiles are the ones asking', () => {
    // The same heaviest ladder, but as it is when Earth's tiles are short:
    // Earth is close, so its globe, cloud deck and night lights are inside
    // their bands and offer nothing. What may go is every other 8K container
    // above a 4K one — the Moon, Mercury, Callisto, Pluto and the three
    // Saturnians — 32 MiB apiece.
    const profile = UNMEASURED_DESKTOP_PROFILE;
    const pool = cloudFieldPoolBytes(profile.cloudFieldLayers);
    const set = sectorSetGpuBytes(SECTOR_SETS.Earth);
    const earth = new Set(['earthDay', 'earthClouds', 'earthNight']);
    const held = heaviestLadder(false, true, (key) => (earth.has(key) ? 1 : 0));
    const budget = () => sectorBudgetBytes(profile, bytesOf(held), profile.sectorFloorBytes, pool);
    const start = bytesOf(held);
    const taken = releaseUntil(held, () => budget() / set >= profile.residentCap);
    expect(taken.map((t) => t.split(' ')[0]).sort())
      .toEqual(['callisto', 'dione', 'enceladus', 'mercury', 'moon', 'pluto', 'tethys']);
    // All seven are needed, and they leave the tiles exactly their working
    // set, with what is left of the envelope after the pool and the ladder:
    const step = equirectMapGpuBytes(8192, true) - equirectMapGpuBytes(4096, true);
    expect(budget()).toBe(Math.min(profile.ceilingBytes, profile.envelopeBytes - pool - (start - 7 * step)));
    expect(Math.floor(budget() / set)).toBe(profile.residentCap);
    // ...with 3.5 MiB to spare. That spare is the colour ladder's alone: the
    // ledger the tiles are measured against (liveGlobalMapBytes) also holds
    // the atmosphere tables, Earth's haze cache and the relief rungs, and any
    // one of those, held on top, takes the sixteenth set away.
    expect(mib(budget() - profile.residentCap * set)).toBeCloseTo(
      1024 - mib(pool) - (mib(start) - 7 * mib(step)) - 16 * mib(set), 1,
    );
    expect(mib(budget() - profile.residentCap * set)).toBeLessThan(4);
  });

  it('gives back only what is far when Mercury\'s own tiles are the ones asking', () => {
    // Mercury is close: its own 8K container is inside its band and is never
    // offered, so its tiles can only be paid for by the far bodies. A Mercury
    // tile is its colour tile alone (it reads its colour as height), 21.33
    // MiB, against the 23.0 of an Earth set with its two crops.
    const profile = UNMEASURED_DESKTOP_PROFILE;
    const pool = cloudFieldPoolBytes(profile.cloudFieldLayers);
    const set = sectorSetGpuBytes(SECTOR_SETS.Mercury);
    expect(mib(set)).toBeCloseTo(21.33, 2);
    const held = heaviestLadder(false, true, (key) => (key === 'mercury' ? 1 : 0));
    const budget = () => sectorBudgetBytes(profile, bytesOf(held), profile.sectorFloorBytes, pool);
    const start = bytesOf(held);
    expect(Math.floor(budget() / set)).toBeLessThan(profile.residentCap);
    const taken = releaseUntil(held, () => budget() / set >= profile.residentCap);
    // Never Mercury's own 8K, which its tiles would then sit over at a
    // quarter of the resolution the globe had a moment before.
    expect(taken.some((t) => t.startsWith('mercury '))).toBe(false);
    for (const t of taken) expect(t).toMatch(/ 8k$/);
    // As many 32 MiB hand-backs as the shortfall needs and no more.
    const step = equirectMapGpuBytes(8192, true) - equirectMapGpuBytes(4096, true);
    const owed = start + pool + profile.residentCap * set - profile.envelopeBytes;
    expect(taken.length).toBe(Math.ceil(owed / step));
    // Seven, the farthest first: three Saturnians and Callisto, Earth's night
    // lights and cloud deck (Earth is far now), and the Moon.
    expect(taken.map((t) => t.split(' ')[0]).sort())
      .toEqual(['callisto', 'dione', 'earthClouds', 'earthNight', 'enceladus', 'moon', 'tethys']);
    expect(Math.floor(budget() / set)).toBe(profile.residentCap);
    // What is left over once sixteen Mercury tiles are held — 10.7 MiB, the
    // spare the atmosphere tables, the relief rungs and the haze cache all
    // come out of. More than Earth's 3.5, since a Mercury tile has no crops.
    const spare = budget() - profile.residentCap * set;
    expect(spare).toBe(profile.envelopeBytes - pool - (start - taken.length * step) - profile.residentCap * set);
    expect(mib(spare)).toBeCloseTo(10.67, 1);
  });

  it('offers the tiles nothing where a container would land as RGBA', () => {
    // A transcoder with no compressed format to target hands three RGBA: the
    // 4K below an 8K container is 42.7 MiB there, a transient of two sets,
    // and no release is the tiles' to ask for.
    bindKtx2TierLoader(() => {}, false);
    withMaxTextureSize(16384);
    const candidates = [];
    for (const [key, tiers] of Object.entries(TEXTURE_UPGRADE_TIERS)) {
      if (!tiers.includes('8k')) continue;
      const up = makeTextureUpgrade(key, trackMaterial(new THREE.MeshStandardMaterial()));
      if (!up || !up.tiers.includes('8k')) continue;
      up.appliedTier = '8k';
      (up.material as THREE.MeshStandardMaterial).map = mapTexture(8192);
      trackReleaseBand(up, 0, 0);
      const low = releaseOffer(up, 60_000, false);
      if (low) {
        const candidate = releaseCandidate(up, low, key, 1);
        expect(candidate.lowIsContainer, key).toBe(false);
        candidates.push(candidate);
      }
    }
    expect(candidates.length).toBeGreaterThan(0);
    const roomy = { ladderBytes: 0, envelopeBytes: Number.POSITIVE_INFINITY };
    expect(planRelease(candidates, { ...roomy, containersOnly: true })).toBeNull();
    // The ladder's own pressure still has them all to choose from.
    expect(planRelease(candidates, roomy)).not.toBeNull();
  });

  it('never takes an in-band or protected rung for the tiles', () => {
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    const at8k = (key: string) => {
      const up = ladderHandle(key);
      up.appliedTier = '8k';
      up.material.map = rungTexture(key, '8k');
      return up;
    };
    const far = at8k('dione'); // out of band and past its dwell: the one to go
    const inBand = at8k('tethys'); // still the size its band holds it at
    const guarded = at8k('enceladus'); // the body the player is landed on
    const boot = at8k('jupiter'); // drops past its 4K webp to the boot map
    for (const up of [far, guarded, boot]) trackReleaseBand(up, 0, 0);
    trackReleaseBand(inBand, 1, 0);
    const nowMs = 60_000;
    const offered: Array<[StandardUpgrade, number, boolean]> = [
      [far, 1, false], [inBand, 4, false], [guarded, 3, true], [boot, 2, false],
    ];
    const candidates = offered.flatMap(([up, distance, isGuarded]) => {
      const low = releaseOffer(up, nowMs, isGuarded);
      return low ? [releaseCandidate(up, low, up.key, distance)] : [];
    });
    // Neither the body in its band nor the protected one is offered at all.
    expect(candidates.map((c) => c.id)).toEqual(['dione', 'jupiter']);
    const roomy = { ladderBytes: 0, envelopeBytes: Number.POSITIVE_INFINITY };
    // The tiles may take only the rung that drops to a container, though
    // Jupiter is farther...
    expect(planRelease(candidates, { ...roomy, containersOnly: true })?.id).toBe('dione');
    // ...and nothing once that one has gone,
    expect(planRelease(candidates.filter((c) => c.id !== 'dione'), { ...roomy, containersOnly: true }))
      .toBeNull();
    // while the ladder's own pressure takes the farthest, as it always has.
    expect(planRelease(candidates, roomy)?.id).toBe('jupiter');
  });

  it('a release costs the tiles one set at most, and frees one per release at a byte a texel or per two at half', () => {
    // A swap down holds both maps from the low one's decode until it lands,
    // and the tiles are trimmed for that transient before it is spent
    // (sectorStreamer.test.ts, "trims the tiles for both maps before the low
    // one is assigned"). Not gated: for every rung the tiles' shortfall may
    // take, the transient is a 4K container, no bigger than any one set a
    // body streams, so it costs the tiles one set at most. What landing frees
    // depends on what the transcoder targets. At a byte a texel (ASTC, BC7)
    // an 8K gives back 32 MiB, more than the biggest set; at half a byte
    // (ETC2, BC1) it gives back 16, less than one Earth set, and it takes two
    // releases to free one.
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    const container = (width: number, bytesPerTexel: number): THREE.CompressedTexture => {
      const mipmaps: Array<{ width: number; height: number; data: Uint8Array }> = [];
      for (let w = width, h = width / 2; w >= 4; w >>= 1, h >>= 1) {
        mipmaps.push({ width: w, height: h, data: new Uint8Array(w * h * bytesPerTexel) });
      }
      return new THREE.CompressedTexture(mipmaps as unknown as ImageData[], width, width / 2);
    };
    const sets = [...Object.values(SECTOR_SETS), ...Object.values(SECTOR_NIGHT_SETS)]
      .map((spec) => sectorSetGpuBytes(spec));
    const smallest = Math.min(...sets);
    const largest = Math.max(...sets);
    const earthSet = sectorSetGpuBytes(SECTOR_SETS.Earth);
    for (const bytesPerTexel of [1, 0.5]) {
      const takeable: string[] = [];
      for (const [key, tiers] of Object.entries(TEXTURE_UPGRADE_TIERS)) {
        if (!tiers.includes('8k')) continue;
        const up = ladderHandle(key);
        up.appliedTier = '8k';
        up.material.map = container(8192, bytesPerTexel);
        trackReleaseBand(up, 0, 0);
        const low = releaseOffer(up, 60_000, false);
        if (!low || !releaseCandidate(up, low, key, 0).lowIsContainer) continue;
        takeable.push(key);
        const transient = textureGpuBytes(container(4096, bytesPerTexel), 4096);
        const freed = appliedTierGpuBytes(up) - transient;
        expect(transient, key).toBeLessThanOrEqual(smallest);
        expect(mib(freed), key).toBeCloseTo(32 * bytesPerTexel, 1);
        if (bytesPerTexel === 1) {
          expect(freed, key).toBeGreaterThanOrEqual(largest);
        } else {
          expect(freed, key).toBeLessThan(earthSet);
          expect(2 * freed, key).toBeGreaterThanOrEqual(largest);
        }
      }
      // The 8K containers above a 4K one: the Moon, the deck, the night
      // lights, Mercury, Callisto, Pluto and the three Saturnians. Earth's
      // globe, Jupiter and the three Galileans that boot at 4096 drop to a
      // webp.
      expect(takeable.sort()).toEqual(['callisto', 'dione', 'earthClouds', 'earthNight', 'enceladus',
        'mercury', 'moon', 'pluto', 'tethys']);
    }
  });

  it('prices a drop to the boot map at its real size, so an 8K above a 4096 boot map is never given back for nothing', () => {
    // Earth's globe and Io, Europa and Ganymede boot on a 4096 webp, 42.7 MiB
    // with its mips where a 2048 one is 10.7. The one rung above is an 8K
    // container: 42.7 MiB at a byte a texel (ASTC, BC7), as much as the boot
    // map, and 21.3 at half (ETC2, BC1), less than it. Either way the drop
    // frees nothing, and the ladder's own pressure must not pick it.
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    const container = (width: number, bytesPerTexel: number): THREE.CompressedTexture => {
      const mipmaps: Array<{ width: number; height: number; data: Uint8Array }> = [];
      for (let w = width, h = width / 2; w >= 4; w >>= 1, h >>= 1) {
        mipmaps.push({ width: w, height: h, data: new Uint8Array(w * h * bytesPerTexel) });
      }
      return new THREE.CompressedTexture(mipmaps as unknown as ImageData[], width, width / 2);
    };
    const at8k = (key: string, map: THREE.Texture) => {
      const up = ladderHandle(key);
      up.appliedTier = '8k';
      up.material.map = map;
      trackReleaseBand(up, 0, 0);
      return up;
    };
    const roomy = { ladderBytes: 0, envelopeBytes: Number.POSITIVE_INFINITY };
    for (const key of ['earthDay', 'io', 'europa', 'ganymede']) {
      expect(bootMapGpuBytes(key), key).toBe(equirectMapGpuBytes(4096));
      expect(mib(bootMapGpuBytes(key)), key).toBeCloseTo(42.67, 2);
      for (const bytesPerTexel of [1, 0.5]) {
        const up = at8k(key, container(8192, bytesPerTexel));
        const low = releaseOffer(up, 60_000, false);
        expect(low, key).toBe('2k'); // no rung between: the boot map
        const c = releaseCandidate(up, low!, key, 1);
        expect(mib(c.heldBytes), key).toBeCloseTo(42.67 * bytesPerTexel, 2);
        expect(c.lowBytes, key).toBe(bootMapGpuBytes(key));
        expect(c.heldBytes, key).toBeLessThanOrEqual(c.lowBytes);
        expect(c.lowIsContainer, key).toBe(false);
        // Not chosen, by the ladder's pressure or the tiles', even beside a
        // nearer rung that does free something.
        const dione = releaseCandidate(at8k('dione', container(8192, bytesPerTexel)), '4k', 'dione', 0);
        expect(planRelease([c], roomy), key).toBeNull();
        expect(planRelease([c, dione], roomy)?.id, key).toBe('dione');
        expect(planRelease([c], { ...roomy, containersOnly: true }), key).toBeNull();
      }
      // Held as RGBA (no compressed format to target) the 8K is 170.7 MiB,
      // and giving it back to the boot map frees the 128 MiB it really does.
      bindKtx2TierLoader(() => {}, false);
      const rgba = at8k(key, mapTexture(8192));
      const c = releaseCandidate(rgba, releaseOffer(rgba, 60_000, false)!, key, 1);
      expect(mib(c.heldBytes - c.lowBytes), key).toBeCloseTo(128, 1);
      expect(planRelease([c], roomy)?.id, key).toBe(key);
      bindKtx2TierLoader(() => {}, true);
    }

    // A body that boots on a 2048 map is priced exactly as before: Dione's 8K
    // drops to its 4K container, and Jupiter's past its 4K webp to a 10.7 MiB
    // boot map, and both are given back.
    expect(bootMapGpuBytes('dione')).toBe(tierUploadBytes('dione', '2k'));
    expect(mib(bootMapGpuBytes('dione'))).toBeCloseTo(10.67, 2);
    const dione = at8k('dione', container(8192, 1));
    expect(releaseOffer(dione, 60_000, false)).toBe('4k');
    const fromDione = releaseCandidate(dione, '4k', 'dione', 1);
    expect(fromDione.lowBytes).toBe(equirectMapGpuBytes(4096, true));
    expect(fromDione.lowIsContainer).toBe(true);
    expect(planRelease([fromDione], { ...roomy, containersOnly: true })?.id).toBe('dione');
    const jupiter = at8k('jupiter', container(8192, 1));
    expect(releaseOffer(jupiter, 60_000, false)).toBe('2k');
    const fromJupiter = releaseCandidate(jupiter, '2k', 'jupiter', 1);
    expect(fromJupiter.lowBytes).toBe(tierUploadBytes('jupiter', '2k'));
    expect(fromJupiter.lowBytes).toBe(equirectMapGpuBytes(2048));
    expect(planRelease([fromJupiter], roomy)?.id).toBe('jupiter');
  });

  it('never lets a phone reach its heaviest: the rung that would is refused', () => {
    // Every ladder at its top at once, on a device whose transcoder is
    // unavailable — what the ladder USED to be able to hold, since nothing
    // ever asked whether the next map fit.
    const worst = ladderWorstCaseBytes(true, false);
    expect(mib(worst)).toBeCloseTo(426.7, 1);
    expect(mib(worst)).toBeGreaterThan(mib(UNMEASURED_TOUCH_PROFILE.envelopeBytes));
    // Nor with one, and it is HEAVIER with one — a transcoder is what makes
    // the container-only rungs exist at all, so it hands this phone fourteen
    // more bodies to climb (twelve photo moons, Mercury and Earth's globe) while taking
    // three quarters off each rung it already had. Neither figure is a thing
    // that happens; both are past a 320 MiB envelope, which is the point: the
    // arithmetic settles a phone's ladder either way.
    // Mercury's 8K container is 32 MiB more than the 4K one it climbs past,
    // and Mars's 4K rung is a webp again (42.7 MiB where its container was
    // 10.7), another 32. Enceladus, Dione and Tethys climb past their 4K
    // containers to 8K ones the same way: 32 MiB each, 96 in all.
    expect(mib(ladderWorstCaseBytes(true, true))).toBeCloseTo(
      640.0 + 3 * (mib(equirectMapGpuBytes(8192, true)) - mib(equirectMapGpuBytes(4096, true))),
      1,
    );
    expect(mib(ladderWorstCaseBytes(true, true))).toBeCloseTo(736.0, 1);
    expect(ladderWorstCaseBytes(true, true)).toBeGreaterThan(UNMEASURED_TOUCH_PROFILE.envelopeBytes);
    // It is now unreachable. The rung that would cross the envelope less the
    // tiles' floor is refused before it is fetched, so the ladder settles
    // under that line and the tiles keep their floor whatever the session
    // has toured. The line moved up 2.7 MiB when the height and water crops
    // went to one byte a texel: a sector set holds less, so its floor reserves
    // less and the maps are left more.
    const ceiling = ladderCeilingBytes(UNMEASURED_TOUCH_PROFILE, UNMEASURED_TOUCH_PROFILE.sectorFloorBytes,
      cloudFieldPoolBytes(UNMEASURED_TOUCH_PROFILE.cloudFieldLayers));
    expect(mib(ceiling)).toBeCloseTo(276.4, 1);
    expect(UNMEASURED_TOUCH_PROFILE.envelopeBytes - ceiling)
      .toBeGreaterThanOrEqual(2 * sectorSetGpuBytes(SECTOR_SETS.Earth));
    // Six 4K maps fit under it; the seventh does not.
    const map4k = equirectMapGpuBytes(4096);
    expect(6 * map4k).toBeLessThanOrEqual(ceiling);
    expect(7 * map4k).toBeGreaterThan(ceiling);
  });

  it('charges a GPU-compressed rung the blocks its container really carries', () => {
    withMaxTextureSize(16384);
    const material = new THREE.MeshStandardMaterial();
    trackMaterial(material);
    const up = makeTextureUpgrade('moon', material)!;
    up.appliedTier = '8k';
    // A transcoded 8K with a full mip chain at 4 bits a texel.
    const mipmaps: Array<{ width: number; height: number; data: Uint8Array }> = [];
    for (let w = 8192, h = 4096; w >= 4; w >>= 1, h >>= 1) {
      mipmaps.push({ width: w, height: h, data: new Uint8Array((w * h) / 2) });
    }
    material.map = new THREE.CompressedTexture(mipmaps, 8192, 4096);
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(21.3, 1);
    // …and the nominal figure only stands in for a texture with no image.
    material.map = new THREE.Texture();
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(170.7, 1);
  });
});

describe('arrival warm goals', () => {
  let pending: Array<{ url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void }>;
  let restore: (() => void) | null = null;

  /** Complete a pending fetch with an instantly-decoding texture. */
  async function land(entry: { onLoad: (tex: THREE.Texture) => void }): Promise<THREE.Texture> {
    const tex = new THREE.Texture();
    tex.image = { decode: () => Promise.resolve() };
    entry.onLoad(tex);
    await settleRungUpload();
    return tex;
  }

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('arms to the top tier an approach can earn', () => {
    const up = ladderHandle('moon');
    expect(armArrivalWarmGoal(up)).toBe(true);
    expect(up.warmGoal).toBe('8k');
  });

  it('refuses to arm when the device holds no step', () => {
    withMaxTextureSize(2048);
    const up = ladderHandle('moon');
    expect(armArrivalWarmGoal(up)).toBe(false);
    expect(up.warmGoal).toBeUndefined();
    expect(pumpArrivalWarmGoal(up, 0)).toBe(false);
    expect(pending).toHaveLength(0);
  });

  it('climbs the whole ladder rung by rung from a single arm', async () => {
    const up = ladderHandle('moon');
    armArrivalWarmGoal(up);
    expect(pumpArrivalWarmGoal(up, 0)).toBe(true);
    expect(pending).toHaveLength(1);
    expect(pending[0].url).toMatch(/textures\/4k\/moon\.webp$/);
    // In flight: further pumps start nothing.
    expect(pumpArrivalWarmGoal(up, 16)).toBe(true);
    expect(pending).toHaveLength(1);

    await land(pending[0]);
    expect(up.appliedTier).toBe('4k');
    expect(pumpArrivalWarmGoal(up, 32)).toBe(true);
    expect(pending).toHaveLength(2);
    expect(pending[1].url).toMatch(/textures\/8k\/moon\.webp$/);

    await land(pending[1]);
    expect(up.appliedTier).toBe('8k');
    // Goal reached: the pump disarms and reports itself prunable.
    expect(pumpArrivalWarmGoal(up, 48)).toBe(false);
    expect(up.warmGoal).toBeUndefined();
  });

  it('settles at the device ceiling', async () => {
    withMaxTextureSize(4096);
    const up = ladderHandle('moon');
    expect(armArrivalWarmGoal(up)).toBe(true);
    pumpArrivalWarmGoal(up, 0);
    expect(pending).toHaveLength(1);
    await land(pending[0]);
    expect(up.appliedTier).toBe('4k');
    // 8K is out of this device's reach — the goal is done, not stuck.
    expect(pumpArrivalWarmGoal(up, 16)).toBe(false);
    expect(pending).toHaveLength(1);
  });

  it('hands a failed tier back to the on-screen trigger instead of retrying', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      armArrivalWarmGoal(up);
      pumpArrivalWarmGoal(up, 0);
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      // Disarmed: no background retry loop, even long past the cooldown.
      expect(pumpArrivalWarmGoal(up, 10_000_000)).toBe(false);
      expect(pending).toHaveLength(1);
      expect(up.warmGoal).toBeUndefined();
      // The demand-driven trigger path is untouched and retries as always.
      upgradeTextureOnApproach(up, '4k', 10_000_000);
      expect(pending).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('never warm-fetches a tier that already failed before arming', () => {
    const up = ladderHandle('moon');
    up.lastFailure = { tier: '4k', streak: 1 };
    expect(armArrivalWarmGoal(up)).toBe(true);
    // Cooldown long over — the warm-up still declines; only the on-screen
    // trigger may retry a tier with a failure on record.
    expect(pumpArrivalWarmGoal(up, 10_000_000)).toBe(false);
    expect(pending).toHaveLength(0);
    expect(up.warmGoal).toBeUndefined();
  });

  it('disarm stops the climb between rungs', async () => {
    const up = ladderHandle('moon');
    armArrivalWarmGoal(up);
    pumpArrivalWarmGoal(up, 0);
    await land(pending[0]);
    expect(up.appliedTier).toBe('4k');
    disarmArrivalWarmGoal(up);
    expect(pumpArrivalWarmGoal(up, 16)).toBe(false);
    expect(pending).toHaveLength(1); // the 8K fetch never starts
  });
});

describe('the compressed tier override', () => {
  let pending: Array<{ url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void }>;
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    bindKtx2TierLoader(null);
    restore?.();
    restore = null;
  });

  it('is inert while no KTX2 loader is bound: the classic map is fetched', () => {
    expect(resolveTierFile('moon', '8k')).toBe('moon.webp');
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    upgradeTextureOnApproach(up, '8k', 0);
    expect(pending).toHaveLength(1);
    expect(pending[0].url).toMatch(/textures\/8k\/moon\.webp$/);
  });

  it('routes every rung with a container through the bound loader', async () => {
    const ktx2Calls: Array<{ url: string; onLoad: (tex: THREE.Texture) => void }> = [];
    bindKtx2TierLoader((url, onLoad) => ktx2Calls.push({ url, onLoad }));
    expect(resolveTierFile('moon', '8k')).toBe('moon.ktx2');
    // Mars's 4K rung is webp only: its container failed the wire rule.
    expect(resolveTierFile('mars', '4k')).toBe('mars.v3.webp');
    // The same key can have a container at both tiers, each under its own
    // tier's folder — the Moon's 4K rung is the boot warm's own upload.
    expect(resolveTierFile('moon', '4k')).toBe('moon.ktx2');
    expect(resolveTierFile('earthClouds', '4k')).toBe('earth-clouds.v2.ktx2');
    // A rung whose container was too big to ship keeps fetching its webp.
    expect(resolveTierFile('saturn', '4k')).toBe('saturn.webp');
    // The boot map is never a rung, so nothing overrides it: a body's first
    // paint is the flat webp every device carries.
    expect(resolveTierFile('moon', '2k')).toBe('moon.webp');

    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    upgradeTextureOnApproach(up, '8k', 0);
    expect(pending).toHaveLength(0); // never the image path
    expect(ktx2Calls).toHaveLength(1);
    expect(ktx2Calls[0].url).toMatch(/textures\/8k\/moon\.ktx2$/);

    // A compressed arrival applies through the same rank machinery. Its
    // loader-set colour space must survive applyTextureDefaults untouched.
    const uploaded: THREE.Texture[] = [];
    bindTextureWarmer((t) => uploaded.push(t));
    const tex = new THREE.CompressedTexture([], 8192, 4096);
    tex.colorSpace = THREE.SRGBColorSpace;
    ktx2Calls[0].onLoad(tex);
    await settleRungUpload();
    expect(up.appliedTier).toBe('8k');
    expect(materialColorMap(up.material)).toBe(tex);
    expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(tex.userData.mutableStorage).toBeUndefined(); // compressed keeps texStorage2D
    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    expect(uploaded).toEqual([tex]);
  });
});

describe('the release band', () => {
  it('sits strictly below the trigger that earned the rung, for every ladder', () => {
    // The band is anchored to the TRIGGER, never to the fraction a body
    // happened to measure when it earned the tier: every committed arrival
    // earns at fraction 1, so a band a third of THAT would sit above the
    // trigger and flap forever at the framing the tier exists for.
    for (const [key, tiers] of Object.entries(TEXTURE_UPGRADE_TIERS)) {
      for (const tier of tiers) {
        const trigger = upgradeTriggerFraction(key, tier)!;
        expect(releaseBandFraction(key, tier), `${key} ${tier}`).toBe(trigger / RELEASE_BAND_DIVISOR);
        expect(releaseBandFraction(key, tier), `${key} ${tier}`).toBeLessThan(trigger);
      }
    }
  });

  it('holds a rung earned by an arrival at the framing that arrival lands on', () => {
    const up = ladderHandle('moon');
    // The teleport arms at fraction 1 and both rungs apply under the veil.
    armArrivalWarmGoal(up);
    up.appliedTier = '8k';
    // The player pulls back to a quarter of the viewport — still earning the
    // 8K (its trigger is 0.22), and nowhere near giving it back.
    trackReleaseBand(up, 0.25, 1_000);
    expect(up.belowBandSinceMs).toBeUndefined();
    expect(releaseDue(up, 60_000)).toBe(false);
  });

  it('tracks the clock continuously and resets on every crossing back up', () => {
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    const band = releaseBandFraction('moon', '4k');
    trackReleaseBand(up, band - 0.001, 1_000);
    expect(up.belowBandSinceMs).toBe(1_000);
    trackReleaseBand(up, band - 0.001, 5_000);
    expect(up.belowBandSinceMs).toBe(1_000); // still the same stay
    trackReleaseBand(up, band + 0.001, 6_000);
    expect(up.belowBandSinceMs).toBeUndefined();
    trackReleaseBand(up, 0, 7_000);
    expect(up.belowBandSinceMs).toBe(7_000);
  });

  it('waits out eight seconds for a 4K rung, at any frame rate', () => {
    expect(releaseDwellMs('4k', false)).toBe(8_000);
    for (const hz of [30, 60]) {
      const up = ladderHandle('mars');
      up.appliedTier = '4k';
      const step = 1_000 / hz;
      let due: number | null = null;
      for (let t = 0; t <= 20_000; t += step) {
        trackReleaseBand(up, 0, t);
        if (due === null && releaseDue(up, t)) due = t;
      }
      expect(due, `${hz} Hz`).not.toBeNull();
      expect(due!, `${hz} Hz`).toBeGreaterThanOrEqual(8_000);
      expect(due!, `${hz} Hz`).toBeLessThan(8_000 + step + 1);
    }
  });

  it('waits thirty for an 8K one, and eight when it arrived compressed', () => {
    expect(releaseDwellMs('8k', false)).toBe(30_000);
    expect(releaseDwellMs('8k', true)).toBe(8_000);
    const up = ladderHandle('moon');
    up.appliedTier = '8k';
    const step = 1_000 / 60;
    for (let t = 0; t <= 40_000; t += step) trackReleaseBand(up, 0, t);
    expect(releaseDue(up, 29_000)).toBe(false);
    expect(releaseDue(up, 30_001)).toBe(true);
    // The compressed rung re-uploads in milliseconds, so it is as cheap to
    // take back as a 4K.
    const compressed = new THREE.Texture();
    (compressed as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
    up.material.map = compressed;
    expect(releaseDue(up, 8_001)).toBe(true);
  });

  it('never counts a dwell for a body that has hovered around the band', () => {
    const up = ladderHandle('mars');
    up.appliedTier = '4k';
    const band = releaseBandFraction('mars', '4k');
    const step = 1_000 / 30;
    // Half a minute of alternating just under and just over the band.
    for (let t = 0; t <= 30_000; t += step) {
      trackReleaseBand(up, Math.floor(t / 1_000) % 2 === 0 ? band - 0.001 : band + 0.001, t);
      expect(releaseDue(up, t), `t=${t}`).toBe(false);
    }
  });

  it('has nothing to give while the body is on its boot map', () => {
    const up = ladderHandle('mars');
    trackReleaseBand(up, 0, 1_000);
    expect(up.belowBandSinceMs).toBeUndefined();
    expect(releaseDue(up, 60_000)).toBe(false);
    expect(releaseTargetTier(up)).toBeNull();
  });

  it('names the tier below: one rung down, or the boot map', () => {
    const up = ladderHandle('moon');
    up.appliedTier = '8k';
    expect(releaseTargetTier(up)).toBe('4k');
    up.appliedTier = '4k';
    expect(releaseTargetTier(up)).toBe('2k'); // the map every device boots with
  });

  it('skips a rung below that would free nothing: Jupiter\'s 4K webp under its 8K container', () => {
    withMaxTextureSize(16384);
    const mib = (bytes: number) => bytes / (1024 * 1024);
    const held = (bytesPerTexel: number) => {
      const mipmaps: Array<{ width: number; height: number; data: Uint8Array }> = [];
      for (let w = 8192, h = 4096; w >= 4; w >>= 1, h >>= 1) {
        mipmaps.push({ width: w, height: h, data: new Uint8Array(w * h * bytesPerTexel) });
      }
      return new THREE.CompressedTexture(mipmaps as unknown as ImageData[], 8192, 4096);
    };
    try {
      // Transcoded to ASTC or BC7, a byte a texel: the 4K webp (42.7 MiB)
      // holds as much as the container (42.7), so the release goes to the
      // boot map.
      bindKtx2TierLoader(() => {}, true);
      const astc = ladderHandle('jupiter');
      astc.appliedTier = '8k';
      astc.material.map = held(1);
      expect(releaseTargetTier(astc)).toBe('2k');
      // Transcoded to ETC2 or BC1, half a byte a texel: the webp would hold
      // twice the container (21.3), so planRelease could never take a step to
      // it, and the 8K would never be given back.
      const etc2 = ladderHandle('jupiter');
      etc2.appliedTier = '8k';
      etc2.material.map = held(0.5);
      expect(mib(appliedTierGpuBytes(etc2))).toBeCloseTo(21.3, 1);
      expect(releaseTargetTier(etc2)).toBe('2k');
      // Held as RGBA (a transcoder with no compressed format to target): the
      // 8K costs 170.7, the 4K a quarter of it, and the step is the usual one.
      bindKtx2TierLoader(() => {}, false);
      const rgba = ladderHandle('jupiter');
      rgba.appliedTier = '8k';
      rgba.material.map = mapTexture(8192);
      expect(releaseTargetTier(rgba)).toBe('4k');
      // Every ladder whose rungs share a format keeps its one-rung step.
      bindKtx2TierLoader(() => {}, true);
      for (const key of ['moon', 'earthClouds', 'earthNight', 'mercury', 'callisto', 'pluto',
        'enceladus', 'dione', 'tethys']) {
        const up = ladderHandle(key);
        up.appliedTier = '8k';
        up.material.map = rungTexture(key, '8k');
        expect(releaseTargetTier(up), key).toBe('4k');
      }
    } finally {
      bindKtx2TierLoader(null);
    }
  });
});

describe('what a release puts on the material', () => {
  type Pending = { url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void };
  let pending: Pending[] = [];
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  /** A climbed rung with the flag a streamed photo sets, which a swap down
   *  must leave alone: the body still has a real map, just a smaller one. */
  function onFourK(key = 'moon'): StandardUpgrade {
    const up = climbedToFourK(key);
    up.material.userData.photoLoaded = true;
    return up;
  }

  it('fetches the map below and swaps it in once it has decoded', async () => {
    const up = onFourK();
    up.appliedTier = '8k';
    up.material.userData.colorTierRank = TIER_RANK['8k'];
    expect(startTierRelease(up, 1_000)).toBe(true);
    expect(pending).toHaveLength(1);
    expect(pending[0].url).toMatch(/textures\/4k\/moon\.webp$/);
    // The body draws its 8K map the whole time the fetch is in the air.
    expect(up.appliedTier).toBe('8k');
    expect(up.material.userData.colorTierRank).toBe(TIER_RANK['8k']);

    const low = mapTexture(4096);
    pending[0].onLoad(low);
    await settleRungUpload();
    expect(up.material.map).toBe(low);
    expect(up.appliedTier).toBe('4k');
    expect(up.material.userData.colorTierRank).toBe(TIER_RANK['4k']);
    expect(up.release).toBeUndefined();
  });

  it('drops to the boot map when the rung it gives back is the first', async () => {
    const up = onFourK('mars');
    expect(startTierRelease(up, 1_000)).toBe(true);
    expect(pending[0].url).toMatch(/textures\/mars\.v3\.webp$/);
    pending[0].onLoad(new THREE.Texture());
    await settleRungUpload();
    // The boot map is not a member of the ladder, so the handle is back where
    // it started and the climb begins from the bottom rung again.
    expect(up.appliedTier).toBeNull();
    expect(up.material.userData.colorTierRank).toBe(2);
    expect(resolveUpgradeTier(up, '4k')).toBe('4k');
  });

  it('keeps the high map until the low one is on the material', async () => {
    const up = onFourK();
    const high = up.material.map!;
    const wasDisposed = watchDispose(high);
    let mapAtDispose: THREE.Texture | null | undefined;
    high.addEventListener('dispose', () => { mapAtDispose = up.material.map; });
    startTierRelease(up, 1_000);
    expect(wasDisposed()).toBe(false); // still drawing the high one, mid-fetch
    const low = new THREE.Texture();
    pending[0].onLoad(low);
    await settleRungUpload();
    expect(up.material.map).toBe(low);
    // Assigned before disposed, exactly like the way up: no frame samples a
    // freed texture, and none draws a body with no map.
    expect(mapAtDispose).toBe(low);
    expect(wasDisposed()).toBe(true);
  });

  it('keeps the high map until the low one is uploaded, not merely decoded', async () => {
    // A swap down is meant to be invisible except as a softening, so the map
    // it swaps in has to be complete: a big map's GL storage is allocated on
    // one frame and filled over the next several, and a body drawing it
    // meanwhile shows unwritten storage instead of a globe.
    const up = onFourK();
    up.appliedTier = '8k';
    up.material.userData.colorTierRank = TIER_RANK['8k'];
    const high = up.material.map!;
    const settled: boolean[] = [];
    startTierRelease(up, 1_000, { onSettled: (ok) => settled.push(ok) });
    const low = mapTexture(4096);
    pending[0].onLoad(low);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    // Decoded and charged, and the body is still drawing its 8K map.
    expect(up.material.map).toBe(high);
    expect(up.appliedTier).toBe('8k');
    expect(up.pendingReleaseBytes).toBe(textureGpuBytes(low, TIER_MAP_WIDTH['4k']));
    expect(settled).toEqual([]);

    pumpTextureWarmQueue(Number.POSITIVE_INFINITY, 8.33);
    expect(up.material.map).toBe(low);
    expect(up.appliedTier).toBe('4k');
    expect(up.pendingReleaseBytes).toBeUndefined();
    expect(settled).toEqual([true]);
  });

  it('carries the colour-as-bump alias and keeps the body a photographed one', async () => {
    const up = onFourK('mars');
    up.material.bumpMap = up.material.map; // a body that bumps off its colour map
    startTierRelease(up, 1_000);
    const low = new THREE.Texture();
    pending[0].onLoad(low);
    await settleRungUpload();
    expect(up.material.bumpMap).toBe(low); // never left pointing at freed memory
    // The body still has a real photograph on it: the lazy painter must not
    // start painting over the map a release just put there.
    expect(up.material.userData.photoLoaded).toBe(true);
  });

  it('earns nothing for five seconds afterwards', async () => {
    const up = onFourK();
    up.appliedTier = '8k';
    up.warmGoal = '8k'; // the arrival that fetched it is over; the goal is not
    startTierRelease(up, 1_000);
    pending[0].onLoad(new THREE.Texture());
    await settleRungUpload();
    const releasedAt = up.releasedAtMs!;
    expect(canAttempt(up, releasedAt + RELEASE_REEARN_GRACE_MS - 1)).toBe(false);
    expect(canAttempt(up, releasedAt + RELEASE_REEARN_GRACE_MS + 1)).toBe(true);
    // …and the goal that would have climbed straight back up is gone with it.
    expect(up.warmGoal).toBeUndefined();
    expect(resolveUpgradeTier(up, '8k')).toBe('8k'); // still climbable, just not now
  });

  it('takes one swap at a time, and never while a rung is being fetched', () => {
    const up = onFourK();
    expect(startTierRelease(up, 1_000)).toBe(true);
    expect(startTierRelease(up, 1_100)).toBe(false);
    expect(pending).toHaveLength(1);
    cancelTierRelease(up);
    const climbing = onFourK();
    startAttempt(climbing, '8k', 1_000);
    expect(startTierRelease(climbing, 1_000)).toBe(false);
  });

  it('keeps the map it has when the fetch fails, and says so once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = onFourK();
      const high = up.material.map!;
      const settled: boolean[] = [];
      startTierRelease(up, 1_000, { onSettled: (ok) => settled.push(ok) });
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      expect(settled).toEqual([false]);
      expect(up.material.map).toBe(high);
      expect(up.appliedTier).toBe('4k');
      expect(up.release).toBeUndefined();
      expect(up.releasedAtMs).toBeUndefined(); // nothing was given back
    } finally {
      warn.mockRestore();
    }
  });

  it('abandons a swap in the air when its body becomes protected', async () => {
    const up = onFourK();
    const high = up.material.map!;
    trackReleaseBand(up, 0, 0);
    expect(startTierRelease(up, 1_000)).toBe(true);
    // Far and unguarded, the reason it was started still holds.
    expect(abandonReleaseWithoutReason(up, false, 0)).toBe(false);
    expect(up.release).toBeDefined();
    // Then the autopilot picks it, or the ship commits to it.
    expect(abandonReleaseWithoutReason(up, true, 0)).toBe(true);
    expect(up.release).toBeUndefined();
    pending[0].onLoad(new THREE.Texture());
    await settleRungUpload();
    expect(up.material.map).toBe(high);
    expect(up.appliedTier).toBe('4k');
  });

  it('abandons a swap in the air when its body grows back past its band', async () => {
    const up = onFourK();
    const high = up.material.map!;
    trackReleaseBand(up, 0, 0);
    startTierRelease(up, 1_000);
    trackReleaseBand(up, 1, 2_000); // the approach brings it back to fill the view
    expect(abandonReleaseWithoutReason(up, false, 1)).toBe(true);
    pending[0].onLoad(new THREE.Texture());
    await settleRungUpload();
    expect(up.material.map).toBe(high);
    expect(up.appliedTier).toBe('4k');
  });

  it('drops a low map that decoded before its swap was abandoned, unuploaded', async () => {
    const uploaded = recordWarmUploads();
    const up = onFourK();
    trackReleaseBand(up, 0, 0);
    startTierRelease(up, 1_000);
    const low = mapTexture(2048);
    const wasDisposed = watchDispose(low);
    pending[0].onLoad(low); // decoded, and waiting in the warm queue for its upload
    expect(up.pendingReleaseBytes).toBeGreaterThan(0);
    expect(abandonReleaseWithoutReason(up, true, 0)).toBe(true);
    expect(wasDisposed()).toBe(true);
    expect(up.pendingReleaseBytes).toBeUndefined();
    await settleRungUpload();
    expect(uploaded).not.toContain(low);
  });

  it('ends every swap through the slot, which pays each duty however it ends', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let ledger = 0;
      let trouble = 0;
      const slot = new SwapSlot({ onLedgerChange: () => { ledger++; }, onTrouble: () => { trouble++; } });
      const far = () => {
        const up = onFourK();
        trackReleaseBand(up, 0, 0);
        return up;
      };

      // Landed: the slot frees, the tiles' dwell restarts (once per pass),
      // and the failure and timeout counts start over.
      let up = far();
      slot.failures = 2;
      slot.timeouts = 1;
      expect(slot.start(up, 'pressure', 1_000)).toBe(true);
      expect(slot.inFlight).toBe(up);
      expect(slot.start(far(), 'pressure', 1_000)).toBe(false); // one at a time
      pending[0].onLoad(new THREE.Texture());
      await settleRungUpload();
      expect(slot.inFlight).toBeNull();
      expect(slot.takeEnded()).toBe(true);
      expect(slot.takeEnded()).toBe(false);
      expect([slot.failures, slot.timeouts]).toEqual([0, 0]);

      // Failed: the slot frees, the dwell restarts, the failure is counted.
      up = far();
      slot.start(up, 'pressure', 2_000);
      pending[1].onError(new Error('offline'));
      await settleRungUpload();
      expect(slot.inFlight).toBeNull();
      expect(slot.takeEnded()).toBe(true);
      expect([slot.failures, trouble]).toEqual([1, 1]);

      // Abandoned, its body back in view: the slot frees, the dwell restarts,
      // and the ledger's new figure goes out at once.
      up = far();
      slot.start(up, 'tiles', 3_000);
      let before = ledger;
      trackReleaseBand(up, 1, 3_100);
      expect(abandonReleaseWithoutReason(up, false, 1)).toBe(true);
      expect(slot.inFlight).toBeNull();
      expect(slot.takeEnded()).toBe(true);
      expect(ledger).toBe(before + 1);

      // Expired: all of that, and the timeout is counted.
      up = far();
      slot.start(up, 'pressure', 4_000);
      before = ledger;
      expireTierRelease(up, 4_000 + RELEASE_ATTEMPT_TIMEOUT_MS + 1);
      expect(slot.inFlight).toBeNull();
      expect(slot.takeEnded()).toBe(true);
      expect(ledger).toBe(before + 1);
      expect([slot.timeouts, trouble]).toEqual([1, 2]);
    } finally {
      warn.mockRestore();
    }
  });

  it('ends a restore-queue swap by its reason: on the queue, uncounted, and a dwell only for a hand-back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const slot = new SwapSlot({ onLedgerChange: () => {} });
      const a = onStandin('moon');
      const b = onStandin('mars');
      slot.restores.entries.push(a, b);
      bindTierAdmission(() => 'admit');
      // A restore at its own tier fails: to the back of the queue, no failure
      // counted toward the warning, and no dwell restarted.
      expect(slot.startRestore(undefined, 1_000)).toBe(true);
      expect(a.up.release?.reason).toBe('restore');
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      expect(slot.restores.entries).toEqual([b, a]);
      expect(slot.failures).toBe(0);
      expect(slot.takeEnded()).toBe(false);
      // The next one is necessary whatever the view does...
      expect(slot.startRestore(undefined, 1_000)).toBe(true);
      expect(abandonReleaseWithoutReason(b.up, true, 0)).toBe(false);
      // ...but a teleport may cut it short: to the FRONT, since its body is
      // the one the player is heading for.
      cancelTierRelease(b.up);
      expect(slot.inFlight).toBeNull();
      expect(slot.restores.entries).toEqual([b, a]);
      // A hand-back the tiles asked for is a release like any other: its body
      // growing back on screen abandons it, it goes to the front, and the
      // tiles' dwell restarts.
      expect(slot.startRestore((up) => (up === b.up ? 'tiles' : null), 1_000)).toBe(true);
      expect(b.up.release?.reason).toBe('tiles');
      trackReleaseBand(b.up, 1, 1_100);
      expect(abandonReleaseWithoutReason(b.up, false, 1)).toBe(true);
      expect(slot.restores.entries).toEqual([b, a]);
      expect(slot.takeEnded()).toBe(true);
    } finally {
      bindTierAdmission(null);
      warn.mockRestore();
    }
  });

  it('forgets the swap in the air when the restore queue is rebuilt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const slot = new SwapSlot({ onLedgerChange: () => {} });
      const old = onStandin('moon');
      slot.restores.entries.push(old);
      bindTierAdmission(() => 'admit');
      expect(slot.startRestore(undefined, 1_000)).toBe(true);
      // Another lost context: a new queue, and the old swap then fails.
      const fresh = onStandin('mars');
      slot.restores.rebuild([{ up: fresh.up, tex: fresh.tex, distance: 0 }]);
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      expect(slot.restores.entries.map((e) => e.up)).toEqual([fresh.up]);
      expect(slot.inFlight).toBeNull();
    } finally {
      bindTierAdmission(null);
      warn.mockRestore();
    }
  });

  it('puts a failed hand-back back on the restore queue, asked again after the cooldown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const slot = new SwapSlot({ onLedgerChange: () => {} });
      const entry = onStandin('moon');
      slot.restores.entries.push(entry);
      // A rung that can never fit again is handed back rather than restored,
      // and that is necessary whatever the view does.
      bindTierAdmission(() => 'refuse');
      expect(slot.startRestore(undefined, 1_000)).toBe(true);
      expect(entry.up.release?.reason).toBe('neverFits');
      expect(abandonReleaseWithoutReason(entry.up, true, 0)).toBe(false);
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      expect(entry.up.material.map).toBe(entry.tex); // still on the stand-in
      expect(slot.restores.entries).toEqual([entry]);
      // It waits out its own cooldown, then is asked again.
      const retryAtMs = slot.restores.entries[0].retryAtMs!;
      expect(slot.startRestore(undefined, 1_001)).toBe(false);
      expect(slot.restores.length).toBe(1);
      expect(slot.startRestore(undefined, retryAtMs)).toBe(true);
      // An entry whose body has a real map again is answered, not re-queued.
      entry.up.material.map = mapTexture(4096);
      pending[1].onError(new Error('offline'));
      await settleRungUpload();
      expect(slot.restores.length).toBe(0);
    } finally {
      bindTierAdmission(null);
      warn.mockRestore();
    }
  });

  it('stamps a restore entry\'s cooldown on the clock its caller takes entries by', () => {
    const queue = new RestoreQueue();
    const entry = onStandin('moon');
    queue.entries.push(entry);
    bindTierAdmission(() => 'admit');
    try {
      expect(queue.take(undefined, 1_000)?.entry).toBe(entry);
      expect(queue.ended(entry.up, 'failed', 1_000)).toBe(true);
      // Eight seconds on the caller's clock, whatever performance.now() reads.
      expect(queue.entries[0].retryAtMs).toBe(9_000);
      expect(queue.take(undefined, 8_999)).toBeNull();
      expect(queue.take(undefined, 9_000)?.entry).toBe(entry);
    } finally {
      bindTierAdmission(null);
    }
  });

  it('lets a teleport cut short only a swap given back by choice', () => {
    for (const [reason, cut] of [['pressure', true], ['tiles', true], ['restore', false], ['neverFits', false]] as const) {
      const up = onFourK();
      expect(startTierRelease(up, 1_000, { reason }), reason).toBe(true);
      expect(abandonDiscretionaryRelease(up), reason).toBe(cut);
      expect(up.release === undefined, reason).toBe(cut);
    }
  });

  it('abandons a swap for its body only once the body is clearly back past its band', () => {
    const up = onFourK();
    trackReleaseBand(up, 0, 0);
    startTierRelease(up, 1_000);
    const band = releaseBandFraction(up.key, '4k');
    // Just over the band is inside the slack of the overestimate it is read
    // with: a body parked there would start and abandon a release every dwell.
    expect(abandonReleaseWithoutReason(up, false, band * 1.1)).toBe(false);
    expect(up.release).toBeDefined();
    expect(abandonReleaseWithoutReason(up, false, band * RELEASE_ABANDON_MARGIN * 1.01)).toBe(true);
  });

  it('keeps the slot while an abandoned container transfer, which cannot be aborted, is in the air', async () => {
    const transfers: Array<(t: THREE.Texture) => void> = [];
    bindKtx2TierLoader((_url, onLoad) => { transfers.push(onLoad); }, true);
    try {
      withMaxTextureSize(16384);
      const slot = new SwapSlot({ onLedgerChange: () => {} });
      const up = ladderHandle('dione');
      up.appliedTier = '8k';
      up.material.map = rungTexture('dione', '8k');
      trackReleaseBand(up, 0, 0);
      expect(slot.start(up, 'tiles', 1_000)).toBe(true);
      expect(transfers).toHaveLength(1); // the 4K container
      // The player turns to it before the transfer lands.
      expect(abandonReleaseWithoutReason(up, true, 0)).toBe(true);
      expect(slot.inFlight).toBeNull();
      // The transfer and its transcode are still coming: nothing else starts.
      expect(slot.busy(1_000)).toBe(true);
      const other = onFourK();
      trackReleaseBand(other, 0, 0);
      expect(slot.start(other, 'pressure', 1_000)).toBe(false);
      // It lands, is disposed unapplied, and the slot is free.
      const late = new THREE.Texture();
      const wasDisposed = watchDispose(late);
      transfers[0](late);
      expect(wasDisposed()).toBe(true);
      expect(up.material.map).not.toBe(late);
      expect(slot.busy(1_000)).toBe(false);
    } finally {
      bindKtx2TierLoader(null);
    }
  });

  it('frees the slot at once for an abandoned transfer that can be aborted', () => {
    const slot = new SwapSlot({ onLedgerChange: () => {} });
    const up = onFourK();
    trackReleaseBand(up, 0, 0);
    slot.start(up, 'pressure', 1_000); // a webp, through an abortable fetch
    expect(abandonReleaseWithoutReason(up, true, 0)).toBe(true);
    expect(slot.busy(1_000)).toBe(false);
  });

  it('restores a stand-in whatever release cooldown an unrelated swap left on its handle', () => {
    try {
      const entry = onStandin('moon');
      bindTierAdmission(() => 'admit');
      // A planned release of this handle failed or hung: minutes of cooldown,
      // which is the planner's, not the restore's.
      entry.up.releaseRetryAtMs = 300_000;
      expect(took(takeRestoreRefetch([entry], undefined, 1_000))).toEqual({ up: entry.up, reason: 'restore' });
    } finally {
      bindTierAdmission(null);
    }
  });

  it('counts a failed hand-back toward the warning that maps cannot be given back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const slot = new SwapSlot({ onLedgerChange: () => {} });
      const entry = onStandin('moon');
      slot.restores.entries.push(entry);
      bindTierAdmission(() => 'admit');
      expect(slot.startRestore(() => 'tiles', 1_000)).toBe(true);
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      expect(slot.failures).toBe(1);
    } finally {
      bindTierAdmission(null);
      warn.mockRestore();
    }
  });

  it('hands a stand-in back only through the checks a planned release passes, for the reason one is due', () => {
    const container = { id: 'c', distance: 1, heldBytes: 40, lowBytes: 10, lowIsContainer: true };
    const webp = { id: 'w', distance: 2, heldBytes: 40, lowBytes: 10, lowIsContainer: false };
    const freesNothing = { id: 'n', distance: 3, heldBytes: 10, lowBytes: 10, lowIsContainer: true };
    const [a, b, c, d] = [ladderHandle('moon'), ladderHandle('moon'), ladderHandle('moon'), ladderHandle('moon')];
    const candidateOf = new Map<TextureUpgrade, ReleaseCandidate>([[a, container], [b, webp], [c, freesNothing]]);
    const roomy = { ladderBytes: 0, envelopeBytes: 100 };
    // No release due: nothing is handed back.
    expect(handBackFor(null, candidateOf, roomy)).toBeUndefined();
    // The tiles': a container only, and only one that frees something.
    const tiles = handBackFor('tiles', candidateOf, { ...roomy, containersOnly: true })!;
    expect([a, b, c, d].map((up) => tiles(up))).toEqual(['tiles', null, null, null]);
    // The ladder's own: any candidate that frees something...
    const pressure = handBackFor('pressure', candidateOf, roomy)!;
    expect([a, b, c, d].map((up) => pressure(up))).toEqual(['pressure', 'pressure', null, null]);
    // ...and whose transient of both maps fits the envelope.
    expect(handBackFor('pressure', candidateOf, { ladderBytes: 95, envelopeBytes: 100 })!(a)).toBeNull();
  });

  it('waits out a cooldown after a swap that could not be fetched', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = onFourK();
      up.belowBandSinceMs = 0;
      expect(releaseDue(up, 60_000)).toBe(true);
      startTierRelease(up, 60_000);
      pending[0].onError(new Error('offline'));
      await settleRungUpload();
      // The same body is the farthest candidate again on the very next
      // frame; without the cooldown the planner would ask it for the rest of
      // the session.
      expect(releaseDue(up, up.releaseRetryAtMs! - 1)).toBe(false);
      expect(releaseDue(up, up.releaseRetryAtMs! + 1)).toBe(true);
      expect(up.releaseFailures).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('abandons a swap that has been in the air too long', () => {
    const up = onFourK();
    startTierRelease(up, 1_000);
    expect(releaseExpired(up, 1_000 + RELEASE_ATTEMPT_TIMEOUT_MS)).toBe(false);
    expect(releaseExpired(up, 1_001 + RELEASE_ATTEMPT_TIMEOUT_MS)).toBe(true);
    cancelTierRelease(up);
    expect(releaseExpired(up, 60_000)).toBe(false); // nothing in the air
  });

  it('drops a swap that lands after it was abandoned', async () => {
    const up = onFourK();
    const high = up.material.map!;
    startTierRelease(up, 1_000);
    cancelTierRelease(up); // a teleport, a timeout, mode disposal
    const low = new THREE.Texture();
    const wasDisposed = watchDispose(low);
    pending[0].onLoad(low);
    await settleRungUpload();
    expect(up.material.map).toBe(high);
    expect(wasDisposed()).toBe(true);
    expect(up.appliedTier).toBe('4k');
  });

  it('re-fetches the same tier on a restore, and calls it no release', async () => {
    // A rung closes its decoded source once the upload is paid, so a lost GL
    // context has nothing to re-upload from: the map is fetched again at the
    // tier the body already had.
    const up = onFourK();
    expect(startTierRelease(up, 1_000, { reason: 'restore' })).toBe(true);
    expect(pending[0].url).toMatch(/textures\/4k\/moon\.webp$/);
    const again = new THREE.Texture();
    pending[0].onLoad(again);
    await settleRungUpload();
    expect(up.material.map).toBe(again);
    expect(up.appliedTier).toBe('4k'); // unchanged: nothing was given back
    expect(up.releasedAtMs).toBeUndefined();
    expect(canAttempt(up, 1_100)).toBe(true);
  });

  it('puts a lower map on a material only through the deliberate swap', () => {
    // The rank guard exists to stop a late arrival undoing a finer map, so
    // the way down cannot go through it.
    const mat = new THREE.MeshStandardMaterial();
    trackMaterial(mat);
    mat.userData.colorTierRank = TIER_RANK['8k'];
    const low = new THREE.Texture();
    expect(applyColorTierTexture(mat, low, TIER_RANK['4k'])).toBe(false);
    const other = new THREE.Texture();
    releaseColorTier(mat, other, TIER_RANK['4k']);
    expect(mat.map).toBe(other);
    expect(mat.userData.colorTierRank).toBe(TIER_RANK['4k']);
  });
});

describe('what the ladder is allowed to hold', () => {
  type Pending = { url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void };
  let pending: Pending[] = [];
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    bindTierAdmission(null);
    bindKtx2TierLoader(null);
    restore?.();
    restore = null;
  });

  const always = (verdict: TierAdmission) => bindTierAdmission(() => verdict);

  it('does not start a fetch the ledger blocks', () => {
    always('blocked');
    const up = ladderHandle('moon');
    upgradeTextureOnApproach(up, '4k', 1_000);
    expect(pending).toHaveLength(0);
    // A refusal is arithmetic, not a failure: no cooldown, no attempt, and
    // the same question is asked again the next frame.
    expect(up.attempt).toBeUndefined();
    expect(up.retryAtMs).toBeUndefined();
    expect(up.lastFailure).toBeUndefined();
    expect(canAttempt(up, 1_016)).toBe(true);
    bindTierAdmission(null);
    upgradeTextureOnApproach(up, '4k', 1_016);
    expect(pending).toHaveLength(1);
  });

  it('keeps a warm goal that is only blocked, and drops one that can never fit', () => {
    always('blocked');
    const up = ladderHandle('moon');
    expect(armArrivalWarmGoal(up)).toBe(true);
    expect(pumpArrivalWarmGoal(up, 1_000)).toBe(true); // a release may still make room
    expect(up.warmGoal).toBe('8k');
    expect(pending).toHaveLength(0);
    always('refuse');
    expect(pumpArrivalWarmGoal(up, 2_000)).toBe(false);
    expect(up.warmGoal).toBeUndefined();
    // And a goal aimed at a rung nothing could ever fit never arms at all.
    expect(armArrivalWarmGoal(ladderHandle('mars'))).toBe(false);
  });

  it('drops a decoded map that turns out not to fit, and keeps the rung it has', async () => {
    // The estimate that admitted the fetch is nominal; the texture in hand is
    // the real figure, and a 4x transcode fallback is exactly the case.
    let verdict: TierAdmission = 'admit';
    bindTierAdmission(() => verdict);
    const up = ladderHandle('moon');
    const boot = new THREE.Texture();
    up.material.map = boot;
    up.material.userData.colorTierRank = 2;
    upgradeTextureOnApproach(up, '4k', 1_000);
    expect(pending).toHaveLength(1);
    verdict = 'blocked';
    const arrival = mapTexture(4096);
    const wasDisposed = watchDispose(arrival);
    pending[0].onLoad(arrival);
    await settleRungUpload();
    expect(wasDisposed()).toBe(true);
    expect(up.material.map).toBe(boot); // a real map either way
    expect(up.appliedTier).toBeNull();
    expect(up.attempt).toBeUndefined();
  });

  it('charges a compressed container one byte a texel only where the transcoder has a target', () => {
    const mib = (bytes: number) => bytes / (1024 * 1024);
    // No loader bound at all: the classic map is what gets fetched.
    expect(mib(tierUploadBytes('moon', '8k'))).toBeCloseTo(170.7, 1);
    // Bound on a GPU with a compressed format to transcode into.
    bindKtx2TierLoader(() => {}, true);
    expect(mib(tierUploadBytes('moon', '8k'))).toBeCloseTo(42.7, 1);
    // Bound on one without: three transcodes to RGBA32 and hands back four
    // times the size the container's blocks suggest. The filename cannot
    // tell these two apart, which is why the charge does not read it.
    bindKtx2TierLoader(() => {}, false);
    expect(mib(tierUploadBytes('moon', '8k'))).toBeCloseTo(170.7, 1);
    expect(mib(tierUploadBytes('moon', '4k'))).toBeCloseTo(42.7, 1);
  });

  it('measures a decoded candidate, a stashed figure and a nominal tier alike', () => {
    const mib = (bytes: number) => bytes / (1024 * 1024);
    const tex = mapTexture(4096);
    expect(mib(textureGpuBytes(tex))).toBeCloseTo(42.7, 1);
    // A texture whose source was closed after its upload keeps the figure.
    tex.userData.gpuBytes = 123;
    expect(textureGpuBytes(tex)).toBe(123);
    // Nothing readable: the tier's nominal size, or nothing at all.
    expect(mib(textureGpuBytes(new THREE.Texture(), 8192))).toBeCloseTo(170.7, 1);
    expect(textureGpuBytes(null)).toBe(0);
  });

  it('counts the decoded image a rung is still holding in RAM', () => {
    const mib = (bytes: number) => bytes / (1024 * 1024);
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    const bitmap = { width: 4096, height: 2048, close: () => {} };
    up.material.map = new THREE.Texture(bitmap as unknown as HTMLImageElement);
    // 42.7 MiB on the GPU with its mips, and 32 more still in RAM behind it
    // — the same memory on the device where the envelope binds.
    expect(mib(appliedTierGpuBytes(up))).toBeCloseTo(42.7, 1);
    expect(mib(appliedTierHeldBytes(up))).toBeCloseTo(74.7, 1);
    // Once the source is closed and the figure stashed, only the GPU copy is
    // left to count: what is held in its place is a thumbnail to re-upload
    // from after a context loss.
    up.material.map.userData.gpuBytes = equirectMapGpuBytes(4096);
    up.material.map.userData.sourceReleased = true;
    up.material.map.image = { width: 256, height: 128, close: () => {} };
    expect(mib(appliedTierHeldBytes(up))).toBeCloseTo(42.7, 1);
    // And a body still on its boot map weighs nothing at all: the maps every
    // device carries regardless are not the ladder's optional weight.
    up.appliedTier = null;
    expect(appliedTierHeldBytes(up)).toBe(0);
  });

  it('follows a refusal down: the top the tiles are measured against', () => {
    // Sectors measured against an 8K the globe will not hold arrive at twice
    // the magnification they were meant for.
    const up = ladderHandle('moon');
    expect(reachableTopTier(up)).toBe('8k');
    bindTierAdmission((_up, tier) => (tier === '8k' ? 'blocked' : 'admit'));
    expect(reachableTopTier(up)).toBe('4k');
    up.appliedTier = '4k';
    expect(reachableTopTier(up)).toBe('4k');
    // What it already holds is reachable by definition, whatever the ledger
    // would say about fetching it now.
    up.appliedTier = '8k';
    always('blocked');
    expect(reachableTopTier(up)).toBe('8k');
    // A rung whose fetch failed leaves the ladder one short until it lands.
    up.appliedTier = null;
    bindTierAdmission(null);
    up.lastFailure = { tier: '4k', streak: 1 };
    expect(reachableTopTier(up)).toBeNull();
  });
});

describe('the map width the tiles are measured against', () => {
  afterEach(() => bindTierAdmission(null));

  it('never falls below the rung the body is drawing', () => {
    const up = ladderHandle('moon');
    // Nothing applied yet: the finest rung the ladder can reach governs.
    expect(ladderMapReferenceWidth(up)).toBe(TIER_MAP_WIDTH['8k']);
    up.appliedTier = '4k';
    bindTierAdmission((_u, tier) => (tier === '8k' ? 'blocked' : 'admit'));
    expect(ladderMapReferenceWidth(up)).toBe(TIER_MAP_WIDTH['4k']);
    // Released all the way back to the boot map while the ladder is still
    // blocked: nothing above is reachable, and the globe is drawing 2048.
    // The image behind that map is a stand-in kept for a context restore, so
    // reading the map's width off it would measure the tiles against a few
    // hundred texels and admit them at many times the magnification they are
    // sized for.
    up.appliedTier = null;
    bindTierAdmission(() => 'blocked');
    expect(reachableTopTier(up)).toBeNull();
    up.material.map = new THREE.Texture(
      { width: RESTORE_STANDIN_WIDTH, height: RESTORE_STANDIN_WIDTH / 2 } as unknown as HTMLImageElement,
    );
    expect(ladderMapReferenceWidth(up)).toBe(TIER_MAP_WIDTH['2k']);
  });

  it('floors on the map Earth\'s globe really boots with, not on its tier name', () => {
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    const up = ladderHandle('earthDay');
    // The 8K rung is reachable, so the day tiles are measured against it:
    // twice the magnification a 4096 globe asks for, which is the whole
    // point of the globe being sharper.
    expect(ladderMapReferenceWidth(up)).toBe(TIER_MAP_WIDTH['8k']);
    // Refused for want of memory, the globe falls back to the 4096 map it
    // BOOTS with — never to the 2048 the boot tier is named for, which would
    // pull every day tile at half the distance it is sized for.
    bindTierAdmission(() => 'blocked');
    expect(reachableTopTier(up)).toBeNull();
    expect(ladderMapReferenceWidth(up)).toBe(TIER_MAP_WIDTH['4k']);
    bindKtx2TierLoader(null);
  });
});

describe('the rungs that ship only as a compressed container', () => {
  const mib = (bytes: number) => bytes / (1024 * 1024);
  afterEach(() => bindKtx2TierLoader(null));

  it('names the container for every key that has one, and the classic map otherwise', () => {
    expect(resolveTierFile('earthDay', '8k')).toBe('earth-day.v2.webp');
    bindKtx2TierLoader(() => {}, true);
    expect(resolveTierFile('moon', '8k')).toBe('moon.ktx2');
    expect(resolveTierFile('earthClouds', '8k')).toBe('earth-clouds.v2.ktx2');
    expect(resolveTierFile('earthDay', '8k')).toBe('earth-day.v2.ktx2');
    expect(resolveTierFile('earthNight', '8k')).toBe('earth-night.v2.ktx2');
    // The one toured 4K rung whose container is small enough on the wire to
    // ship (Mars's Tianwen-1 map compresses so well as webp that its container
    // is seven times the twin, so it keeps the webp), and the three the boot
    // warm uploads, which are downloaded once a device rather than once a
    // tour and are held to a looser bar for it.
    expect(resolveTierFile('mercury', '4k')).toBe('mercury.v2.ktx2');
    expect(resolveTierFile('mars', '4k')).toBe('mars.v3.webp');
    expect(resolveTierFile('moon', '4k')).toBe('moon.ktx2');
    expect(resolveTierFile('earthClouds', '4k')).toBe('earth-clouds.v2.ktx2');
    expect(resolveTierFile('earthNight', '4k')).toBe('earth-night.v2.ktx2');
    // The photo-moon rungs, which ship as containers alone.
    expect(resolveTierFile('enceladus', '4k')).toBe('enceladus.v2.ktx2');
    expect(resolveTierFile('io', '8k')).toBe('io.v2.ktx2');
    expect(resolveTierFile('pluto', '4k')).toBe('pluto.v2.ktx2');
    // Jupiter's 8K, which like Earth's day map exists only as a container.
    expect(resolveTierFile('jupiter', '8k')).toBe('jupiter.v2.ktx2');
    // And the 4K rungs that keep their webp: no container ships for them at
    // all, so the file is the same one an unbound loader would ask for.
    expect(resolveTierFile('saturn', '4k')).toBe('saturn.webp');
    expect(resolveTierFile('venus', '4k')).toBe('venus.webp');
    expect(resolveTierFile('jupiter', '4k')).toBe('jupiter.v2.webp');
    // Earth's globe has no 4K rung to override: it boots on that map.
    expect(resolveTierFile('earthDay', '4k')).toBe('earth-day.v2.webp');
  });

  it('drops the rung entirely where no classic map ships to fall back to', () => {
    withMaxTextureSize(16384);
    // No loader: the two rungs with a webp twin merely cost four times as
    // much, and the two without are not part of this session's ladder.
    expect(makeTextureUpgrade('moon', new THREE.MeshStandardMaterial())!.tiers).toEqual(['4k', '8k']);
    expect(makeTextureUpgrade('earthClouds', new THREE.MeshStandardMaterial())!.tiers).toEqual(['4k', '8k']);
    expect(makeTextureUpgrade('earthNight', new THREE.MeshStandardMaterial())!.tiers).toEqual(['4k']);
    // Earth's globe has no other rung, so it gets no handle at all and keeps
    // the 4096 map it boots with — not a 404 on an 8K webp that never
    // shipped, and not 171 MiB of the envelope charged for it.
    expect(makeTextureUpgrade('earthDay', new THREE.MeshStandardMaterial())).toBeUndefined();
    // Jupiter keeps its 4K webp and stops there.
    const jupiter = makeTextureUpgrade('jupiter', new THREE.MeshStandardMaterial())!;
    expect(jupiter.tiers).toEqual(['4k']);
    expect(jupiter.effectiveMaxTier).toBe('4k');

    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    expect(makeTextureUpgrade('earthNight', new THREE.MeshStandardMaterial())!.tiers).toEqual(['4k', '8k']);
    expect(makeTextureUpgrade('jupiter', new THREE.MeshStandardMaterial())!.tiers).toEqual(['4k', '8k']);
    const day = makeTextureUpgrade('earthDay', new THREE.MeshStandardMaterial())!;
    expect(day.tiers).toEqual(['8k']);
    expect(day.effectiveMaxTier).toBe('8k');
  });

  it('charges the blocks, never the phantom uncompressed map', () => {
    bindKtx2TierLoader(() => {}, true);
    for (const key of ['moon', 'earthClouds', 'earthDay', 'earthNight', 'jupiter']) {
      expect(mib(tierUploadBytes(key, '8k'))).toBeCloseTo(42.7, 1);
    }
    // And a quarter of a 4K rung's uncompressed 42.7, for every 4K rung that
    // ships as a container — the rest are charged the webp they fetch.
    for (const key of ['mercury', 'moon', 'earthClouds', 'earthNight',
      'enceladus', 'charon', 'callisto', 'pluto']) {
      expect(mib(tierUploadBytes(key, '4k'))).toBeCloseTo(10.7, 1);
    }
    for (const key of ['venus', 'jupiter', 'saturn', 'mars']) {
      expect(mib(tierUploadBytes(key, '4k'))).toBeCloseTo(42.7, 1);
    }
    // With a transcoder but no compressed format to target, three hands back
    // RGBA32 — which for the two container-only rungs is the case the
    // admission test has to refuse rather than a case that never arises.
    bindKtx2TierLoader(() => {}, false);
    expect(mib(tierUploadBytes('earthDay', '8k'))).toBeCloseTo(170.7, 1);
    expect(mib(tierUploadBytes('jupiter', '8k'))).toBeCloseTo(170.7, 1);
  });

  it('keeps Earth\'s globe rung out of an arrival\'s cover and its landing prefetch', () => {
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    // The gate says it: a rung held back past its tier's own trigger is
    // approach work, so no reveal waits on 25 MB of container and no
    // speculative boot warm spends it.
    expect(upgradeTriggerFraction('earthDay', '8k')).toBe(0.5);
    const day = ladderHandle('earthDay');
    expect(firstUpgradeTier(day)).toBe('8k');
    expect(arrivalUpgradeTier(day)).toBeNull();
    expect(needsUpgradeCover(day)).toBe(false);
    // A committed arrival still warms it, behind the veil rather than for it:
    // the warm goal is the top rung a full-screen disc earns.
    expect(armArrivalWarmGoal(day)).toBe(true);
    expect(day.warmGoal).toBe('8k');
    // Every other ladder still enters at its tier's own gate, so the cover
    // and the landing prefetch behave exactly as they did.
    for (const key of ['moon', 'earthClouds', 'earthNight', 'mars']) {
      const up = ladderHandle(key);
      expect(arrivalUpgradeTier(up)).toBe(firstUpgradeTier(up));
      expect(needsUpgradeCover(up)).toBe(true);
    }
  });

  it('earns Jupiter\'s 8K at half the viewport and keeps its 4K the arrival\'s rung', () => {
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    expect(upgradeTriggerFraction('jupiter', '8k')).toBe(0.5);
    expect(upgradeTriggerFraction('jupiter', '4k')).toBe(UPGRADE_TRIGGER_FRACTION['4k']);
    const up = ladderHandle('jupiter');
    expect(up.tiers).toEqual(['4k', '8k']);
    expect(up.effectiveMaxTier).toBe('8k');
    // The veil waits on the 4K, never the container.
    expect(firstUpgradeTier(up)).toBe('4k');
    expect(arrivalUpgradeTier(up)).toBe('4k');
    expect(needsUpgradeCover(up)).toBe(true);
    // A disc the 2K map still serves earns no 8K.
    expect(earnedUpgradeTier(up, 0.3)).toBe('4k');
    expect(earnedUpgradeTier(up, 0.55)).toBe('8k');
  });

  it('gives Enceladus, Dione and Tethys Jupiter\'s gate: the 4K container the arrival\'s rung, the 8K one approach work', () => {
    bindKtx2TierLoader(() => {}, true);
    withMaxTextureSize(16384);
    for (const key of ['enceladus', 'dione', 'tethys']) {
      expect(upgradeTriggerFraction(key, '8k'), key).toBe(0.5);
      expect(upgradeTriggerFraction(key, '4k'), key).toBe(UPGRADE_TRIGGER_FRACTION['4k']);
      expect(resolveTierFile(key, '8k'), key).toBe(`${key}.v2.ktx2`);
      const up = ladderHandle(key);
      expect(up.tiers, key).toEqual(['4k', '8k']);
      expect(up.effectiveMaxTier, key).toBe('8k');
      expect(arrivalUpgradeTier(up), key).toBe('4k');
      expect(earnedUpgradeTier(up, 0.3), key).toBe('4k');
      expect(earnedUpgradeTier(up, 0.55), key).toBe('8k');
    }
    // With no transcoder neither rung exists: both ship as a container alone.
    bindKtx2TierLoader(null);
    expect(makeTextureUpgrade('dione', new THREE.MeshStandardMaterial())).toBeUndefined();
  });

  it('tops Jupiter out at its 4K webp when no KTX2 loader is bound, and asks for no 8K webp', () => {
    withMaxTextureSize(16384);
    const pending: string[] = [];
    const previous = setUpgradeTextureLoader((url) => { pending.push(url); });
    try {
      const up = ladderHandle('jupiter');
      expect(up.effectiveMaxTier).toBe('4k');
      up.appliedTier = '4k';
      expect(resolveUpgradeTier(up, '8k')).toBeNull();
      upgradeTextureOnApproach(up, '8k', 0);
      expect(armArrivalWarmGoal(up)).toBe(false);
      expect(pending).toEqual([]);
    } finally {
      setUpgradeTextureLoader(previous);
    }
  });

  it('keeps Jupiter\'s 4K when its 8K container fails, and the arrival goal stops asking', async () => {
    withMaxTextureSize(16384);
    const webp: Array<{ url: string; onLoad: (tex: THREE.Texture) => void }> = [];
    const ktx2: Array<{ url: string; onError: (err: unknown) => void }> = [];
    const previous = setUpgradeTextureLoader((url, onLoad) => { webp.push({ url, onLoad }); });
    bindKtx2TierLoader((url, _onLoad, onError) => { ktx2.push({ url, onError }); }, true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('jupiter');
      expect(armArrivalWarmGoal(up)).toBe(true);
      expect(up.warmGoal).toBe('8k');
      pumpArrivalWarmGoal(up, 0);
      expect(webp.map((p) => p.url)).toEqual([expect.stringMatching(/textures\/4k\/jupiter\.v2\.webp$/)]);
      const fourK = mapTexture(4096);
      webp[0].onLoad(fourK);
      await settleRungUpload();
      expect(up.appliedTier).toBe('4k');
      pumpArrivalWarmGoal(up, 16);
      expect(ktx2.map((p) => p.url)).toEqual([expect.stringMatching(/textures\/8k\/jupiter\.v2\.ktx2$/)]);
      ktx2[0].onError(new Error('decode failed'));
      await settleRungUpload();
      // The 4K stays on the globe, and the goal is handed back to the
      // on-screen trigger rather than re-fetching the container.
      expect(up.appliedTier).toBe('4k');
      expect(materialColorMap(up.material)).toBe(fourK);
      expect(pumpArrivalWarmGoal(up, 10_000_000)).toBe(false);
      expect(up.warmGoal).toBeUndefined();
      expect(ktx2).toHaveLength(1);
      expect(webp).toHaveLength(1);
    } finally {
      warn.mockRestore();
      setUpgradeTextureLoader(previous);
    }
  });
});

describe('fetching the maps back after a lost context', () => {
  afterEach(() => bindTierAdmission(null));

  it('queues only the rungs a lost context really took, nearest body first', () => {
    const near = onStandin('moon');
    const far = onStandin('mars');
    const bootMap = ladderHandle('venus'); // never climbed: nothing to fetch back
    // A body with a webp rung, so its decoded source can still be in RAM:
    // Mercury's rungs are containers now, and a container's source is bytes.
    const held = onStandin('saturn');
    held.tex.userData.sourceReleased = false; // its decoded source is still in RAM
    const queue = buildRestoreQueue([
      { up: far.up, tex: far.tex, distance: 9 },
      { up: bootMap, tex: null, distance: 1 },
      { up: held.up, tex: held.tex, distance: 2 },
      { up: near.up, tex: near.tex, distance: 3 },
    ]);
    expect(queue).toEqual([{ up: near.up, tex: near.tex }, { up: far.up, tex: far.tex }]);
  });

  it('carries the texture each entry was queued for, not just the handle', () => {
    // The map may be replaced by any other route between the queue and the
    // fetch; the texture is how takeRestoreRefetch tells that it was.
    const one = onStandin('moon');
    expect(buildRestoreQueue([{ up: one.up, tex: one.tex, distance: 0 }])[0].tex).toBe(one.tex);
  });

  it('queues nothing when nothing is on a stand-in', () => {
    expect(buildRestoreQueue([{ up: ladderHandle('moon'), tex: null, distance: 0 }])).toEqual([]);
  });

  it('hands back one rung at a time, nearest first as queued', () => {
    const near = onStandin('moon');
    const far = onStandin('mars');
    const queue = [near, far];
    expect(took(takeRestoreRefetch(queue))).toEqual({ up: near.up, reason: 'restore' });
    expect(queue).toHaveLength(1);
    expect(took(takeRestoreRefetch(queue))).toEqual({ up: far.up, reason: 'restore' });
    expect(queue).toHaveLength(0);
    expect(takeRestoreRefetch(queue)).toBeNull();
  });

  it('leaves nothing stranded when an upgrade in flight fails', () => {
    const busy = onStandin('moon');
    startAttempt(busy.up, '8k');
    const free = onStandin('mars');
    const queue = [busy, free];
    // The busy handle is skipped, not dropped: a fetch in flight is the one
    // moment a context is most likely to be lost.
    expect(took(takeRestoreRefetch(queue))).toEqual({ up: free.up, reason: 'restore' });
    expect(queue).toEqual([busy]);
    expect(takeRestoreRefetch(queue)).toBeNull();
    // The upgrade fails, leaving the stand-in on the material. Nothing else
    // would ever re-drive the re-fetch, so the queue still has to.
    cancelTextureUpgrade(busy.up, 'discard');
    expect(took(takeRestoreRefetch(queue))).toEqual({ up: busy.up, reason: 'restore' });
  });

  it('waits on a squeeze and gives the rung back where it can never fit', () => {
    const blocked = onStandin('moon');
    const queue = [blocked];
    bindTierAdmission(() => 'blocked');
    // A release may still make room: keep asking rather than decoding a map
    // the ledger has just said it cannot hold.
    expect(takeRestoreRefetch(queue)).toBeNull();
    expect(queue).toHaveLength(1);
    bindTierAdmission(() => 'refuse');
    // Nothing can make room for this rung again — so it is handed back
    // instead, which fetches a smaller real map over the stand-in.
    expect(took(takeRestoreRefetch(queue))).toEqual({ up: blocked.up, reason: 'neverFits' });
    expect(queue).toHaveLength(0);
  });

  it('hands a stand-in back instead of fetching it at its own tier when the release pass names it', () => {
    // While the tiles are short, a far rung on a stand-in would be fetched
    // back at its own tier only to be swapped straight down for them: the
    // pass names it, and the restore fetches the smaller map instead. The
    // rest keep their turn.
    const near = onStandin('moon');
    const far = onStandin('earthClouds');
    const queue = [near, far];
    bindTierAdmission(() => 'admit');
    expect(took(takeRestoreRefetch(queue, (up) => (up === far.up ? 'tiles' : null)))).toEqual({ up: near.up, reason: 'restore' });
    expect(took(takeRestoreRefetch(queue, (up) => (up === far.up ? 'tiles' : null)))).toEqual({ up: far.up, reason: 'tiles' });
    expect(queue).toHaveLength(0);
  });

  it('drops an entry whose real map arrived by another route', () => {
    const answered = onStandin('moon');
    answered.up.material.map = new THREE.Texture(); // an upgrade landed
    const queue = [answered];
    expect(takeRestoreRefetch(queue)).toBeNull();
    expect(queue).toHaveLength(0);
  });
});

describe('a swap down that never lands', () => {
  type Pending = {
    url: string;
    onLoad: (tex: THREE.Texture) => void;
    onError: (err: unknown) => void;
    signal?: AbortSignal;
  };
  let pending: Pending[] = [];
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError, _wanted, signal) => {
      pending.push({ url, onLoad, onError, signal });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  /** A climbed rung that has already served its band, so a release is due. */
  function onFourK(): StandardUpgrade {
    const up = climbedToFourK();
    up.belowBandSinceMs = 0;
    return up;
  }

  it('ends the transfer and backs off before the same body is asked again', () => {
    const up = onFourK();
    expect(releaseDue(up, 60_000)).toBe(true);
    startTierRelease(up, 60_000);
    expect(pending).toHaveLength(1);
    expect(pending[0].signal?.aborted).toBe(false);

    const expiredAt = 60_000 + RELEASE_ATTEMPT_TIMEOUT_MS + 1;
    expect(releaseExpired(up, expiredAt)).toBe(true);
    expireTierRelease(up, expiredAt);
    // The only reader the transfer had has stopped waiting for it.
    expect(pending[0].signal?.aborted).toBe(true);
    expect(up.release).toBeUndefined();
    expect(up.releaseTimeouts).toBe(1);
    // The dwell is still served, so without a cooldown the planner starts a
    // fresh fetch for the same body on the very next frame.
    expect(releaseDue(up, expiredAt + 1)).toBe(false);
    expect(releaseDue(up, expiredAt + RELEASE_ATTEMPT_TIMEOUT_MS - 1)).toBe(false);
    expect(releaseDue(up, expiredAt + RELEASE_ATTEMPT_TIMEOUT_MS + 1)).toBe(true);
  });

  it('doubles the wait per timeout, to a five-minute cap', () => {
    const up = onFourK();
    startTierRelease(up, 0);
    expireTierRelease(up, 0);
    expect(up.releaseRetryAtMs).toBe(RELEASE_ATTEMPT_TIMEOUT_MS);
    startTierRelease(up, 1_000);
    expireTierRelease(up, 1_000);
    expect(up.releaseTimeouts).toBe(2);
    expect(up.releaseRetryAtMs).toBe(1_000 + 2 * RELEASE_ATTEMPT_TIMEOUT_MS);
    up.releaseTimeouts = 20; // a link that has been gone all session
    startTierRelease(up, 2_000);
    expireTierRelease(up, 2_000);
    expect(up.releaseRetryAtMs).toBe(2_000 + 300_000);
  });

  it('forgets the timeouts once a swap gets through', async () => {
    const up = onFourK();
    startTierRelease(up, 0);
    expireTierRelease(up, 0);
    startTierRelease(up, 1_000);
    pending[1].onLoad(new THREE.Texture());
    await settleRungUpload();
    expect(up.releaseTimeouts).toBeUndefined();
    expect(up.releaseRetryAtMs).toBeUndefined();
  });
});

describe('the transient a swap down holds', () => {
  type Pending = { url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void };
  let pending: Pending[] = [];
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('is in the ledger from the low map\'s decode until the swap', async () => {
    const up = ladderHandle('moon');
    up.material.map = mapTexture(8192);
    up.material.userData.colorTierRank = TIER_RANK['8k'];
    up.appliedTier = '8k';
    const high = equirectMapGpuBytes(8192);
    const low = equirectMapGpuBytes(4096);
    expect(appliedTierHeldBytes(up)).toBeCloseTo(high, 0);

    const seen: Array<{ bytes: number; drawnWidth: number }> = [];
    startTierRelease(up, 1_000, {
      onLedgerChange: () => {
        // Both maps are on the device here: the high one is still what the
        // body draws, and the low one has decoded. Whoever shares the
        // envelope has to be told before the transient is spent, not after.
        seen.push({ bytes: appliedTierHeldBytes(up), drawnWidth: (up.material.map!.image as { width: number }).width });
      },
    });
    pending[0].onLoad(mapTexture(4096));
    await settleRungUpload();

    expect(seen).toHaveLength(1);
    expect(seen[0].drawnWidth).toBe(8192); // reported before the assignment
    expect(seen[0].bytes).toBeCloseTo(high + low, 0);
    // And out again with the high map, in the same frame.
    expect(up.pendingReleaseBytes).toBeUndefined();
    expect(appliedTierHeldBytes(up)).toBeCloseTo(low, 0);
  });

  it('leaves nothing charged when the swap is abandoned', () => {
    const up = ladderHandle('mars');
    up.material.map = mapTexture(4096);
    up.appliedTier = '4k';
    startTierRelease(up, 1_000);
    up.pendingReleaseBytes = 999;
    cancelTierRelease(up);
    expect(up.pendingReleaseBytes).toBeUndefined();
  });
});

describe('how long a committed arrival keeps its warm goals', () => {
  const GRACE = 10_000;

  it('lets a cold climb run as long as it needs while nothing is squeezing the ladder', () => {
    // The box exists for a goal waiting on memory. With none of that waiting
    // to do, a goal is the ordinary staged climb — which over a slow link
    // outlasts any arrival grace, and whose remaining rungs would otherwise
    // land as upload spikes in front of a moving camera.
    expect(arrivalWarmGoalsExpired(false, { doneAtMs: 0 }, 100 * GRACE, GRACE)).toBe(false);
    expect(arrivalWarmGoalsExpired(false, null, 100 * GRACE, GRACE)).toBe(false);
  });

  it('boxes a goal to its arrival once the ladder is squeezed', () => {
    expect(arrivalWarmGoalsExpired(true, { doneAtMs: null }, 100 * GRACE, GRACE)).toBe(false);
    expect(arrivalWarmGoalsExpired(true, { doneAtMs: 0 }, GRACE - 1, GRACE)).toBe(false);
    expect(arrivalWarmGoalsExpired(true, { doneAtMs: 0 }, GRACE, GRACE)).toBe(true);
    // Nothing is arriving at all: the goals belong to no trip.
    expect(arrivalWarmGoalsExpired(true, null, 0, GRACE)).toBe(true);
  });
});

describe('a slow cold arrival', () => {
  let pending: Array<{ url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void }>;
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('climbs 4K then 8K however long the link takes over it', async () => {
    const up = ladderHandle('moon');
    armArrivalWarmGoal(up);
    expect(pumpArrivalWarmGoal(up, 0)).toBe(true);
    // A minute of link for the first rung — six times the arrival grace.
    pending[0].onLoad(mapTexture(4096));
    await settleRungUpload();
    expect(up.appliedTier).toBe('4k');
    // The goal is untouched: nothing is squeezing the ladder, so nothing
    // hands the last rung back to the on-screen trigger.
    expect(arrivalWarmGoalsExpired(false, { doneAtMs: 0 }, 60_000, 10_000)).toBe(false);
    expect(pumpArrivalWarmGoal(up, 60_000)).toBe(true);
    pending[1].onLoad(mapTexture(8192));
    await settleRungUpload();
    expect(up.appliedTier).toBe('8k');
    expect(pumpArrivalWarmGoal(up, 120_000)).toBe(false); // reached, not abandoned
  });
});

describe('closing a rung\'s decoded source once its upload is paid', () => {
  type FakeBitmap = { width: number; height: number; closed: boolean; close: () => void };
  function fakeBitmap(width: number, height: number): FakeBitmap {
    const bmp: FakeBitmap = { width, height, closed: false, close: () => { bmp.closed = true; } };
    return bmp;
  }
  const host = globalThis as unknown as { createImageBitmap?: unknown };
  const previous = host.createImageBitmap;
  let asked: Array<{ resolve: (b: FakeBitmap) => void; reject: (e: unknown) => void; opts: ImageBitmapOptions }>;

  beforeEach(() => {
    asked = [];
    host.createImageBitmap = (_img: unknown, opts: ImageBitmapOptions) =>
      new Promise<FakeBitmap>((resolve, reject) => { asked.push({ resolve, reject, opts }); });
  });

  afterEach(() => {
    if (previous === undefined) delete host.createImageBitmap;
    else host.createImageBitmap = previous;
  });

  /** A 4K rung as the warm pump leaves it: uploaded, source still in RAM. */
  function warmedRung(): { tex: THREE.Texture; source: FakeBitmap } {
    const source = fakeBitmap(4096, 2048);
    return { tex: new THREE.Texture(source as unknown as HTMLImageElement), source };
  }

  it('leaves a boot-map-class globe behind, not a smear', () => {
    // What a restored context re-uploads while the real map is fetched back:
    // the boot map's width less one 2:1 rung, at 2 MiB a rung.
    expect(RESTORE_STANDIN_WIDTH).toBe(1024);
    expect(RESTORE_STANDIN_WIDTH * (RESTORE_STANDIN_WIDTH / 2) * 4).toBe(2 * 1024 * 1024);
  });

  it('swaps in a stand-in of the stated width and closes the source', async () => {
    const { tex, source } = warmedRung();
    expect(retainedSourceBytes(tex)).toBe(4096 * 2048 * 4);
    releaseUpgradeSource(tex);
    expect(asked[0].opts.resizeWidth).toBe(RESTORE_STANDIN_WIDTH);
    expect(asked[0].opts.resizeHeight).toBe(RESTORE_STANDIN_WIDTH / 2);
    const small = fakeBitmap(RESTORE_STANDIN_WIDTH, RESTORE_STANDIN_WIDTH / 2);
    asked[0].resolve(small);
    await settleRungUpload();
    expect(tex.image).toBe(small);
    expect(source.closed).toBe(true);
    expect(tex.userData.sourceReleased).toBe(true);
    // What it holds on the GPU is unreadable from the stand-in, so the figure
    // is stashed before the swap and survives it.
    expect(tex.userData.gpuBytes).toBe(equirectMapGpuBytes(4096));
    expect(textureGpuBytes(tex)).toBe(equirectMapGpuBytes(4096));
    expect(retainedSourceBytes(tex)).toBe(0);
    tex.dispose();
    expect(small.closed).toBe(true); // the stand-in goes with the texture
  });

  it('keeps counting a source a browser hands back unresized', async () => {
    const { tex, source } = warmedRung();
    releaseUpgradeSource(tex);
    // The options were accepted and the resize ignored: a full-size copy.
    const copy = fakeBitmap(4096, 2048);
    asked[0].resolve(copy);
    await settleRungUpload();
    expect(tex.image).toBe(source);
    expect(source.closed).toBe(false);
    expect(copy.closed).toBe(true); // the copy is what goes, not the source
    expect(tex.userData.sourceReleased).toBeUndefined();
    expect(tex.userData.gpuBytes).toBeUndefined();
    // The claim this makes is an accounting one, so an unchecked resize must
    // not be allowed to report memory that is still held as freed.
    expect(retainedSourceBytes(tex)).toBe(4096 * 2048 * 4);
  });

  it('keeps the source when the resize rejects', async () => {
    const { tex, source } = warmedRung();
    releaseUpgradeSource(tex);
    asked[0].reject(new Error('no'));
    await settleRungUpload();
    expect(tex.image).toBe(source);
    expect(source.closed).toBe(false);
    expect(retainedSourceBytes(tex)).toBe(4096 * 2048 * 4);
  });

  it('closes a stand-in the texture disposed mid-resize will never draw', async () => {
    const { tex, source } = warmedRung();
    releaseUpgradeSource(tex);
    tex.dispose();
    const small = fakeBitmap(RESTORE_STANDIN_WIDTH, RESTORE_STANDIN_WIDTH / 2);
    asked[0].resolve(small);
    await settleRungUpload();
    expect(small.closed).toBe(true);
    expect(tex.image).toBe(source);
    expect(tex.userData.sourceReleased).toBeUndefined();
  });

  it('asks for nothing where there is nothing to gain', () => {
    // Already at the stand-in size, and an image with no bitmap behind it.
    releaseUpgradeSource(new THREE.Texture(
      fakeBitmap(RESTORE_STANDIN_WIDTH, RESTORE_STANDIN_WIDTH / 2) as unknown as HTMLImageElement,
    ));
    releaseUpgradeSource(mapTexture(4096));
    expect(asked).toHaveLength(0);
  });
});

describe('trimming a compressed rung\'s mip chain once its upload is paid', () => {
  type Level = { width: number; height: number; data: Uint8Array };
  const levelsOf = (tex: THREE.Texture) => (tex as THREE.CompressedTexture).mipmaps as unknown as Level[];
  const bytesOf = (levels: readonly Level[]) => levels.reduce((n, l) => n + l.data.byteLength, 0);
  /** An 8K container as the KTX2 loader hands it over: a byte a texel, its
   *  own baked chain. */
  function container(width = 8192): THREE.CompressedTexture {
    const levels: Level[] = [];
    for (let w = width, h = width / 2; w >= 4; w >>= 1, h = Math.max(1, h >> 1)) {
      levels.push({ width: w, height: h, data: new Uint8Array(w * h) });
    }
    return new THREE.CompressedTexture(levels as unknown as ImageData[], width, width / 2);
  }

  let pending: Array<{ url: string; onLoad: (tex: THREE.Texture) => void }>;
  beforeEach(() => {
    pending = [];
    bindKtx2TierLoader((url, onLoad) => { pending.push({ url, onLoad }); }, true);
  });
  afterEach(() => bindKtx2TierLoader(null));

  it('keeps the chain from the stand-in width down, and the GPU figure it had', () => {
    const tex = container();
    const chain = levelsOf(tex);
    const gpu = textureGpuBytes(tex);
    const tail = chain.filter((l) => l.width <= RESTORE_STANDIN_WIDTH);
    releaseUpgradeSource(tex);
    // Trimmed in place: three built the texture around the transcoder's own
    // array, and the two must not disagree about what is left.
    expect(levelsOf(tex)).toBe(chain);
    expect(chain).toEqual(tail);
    expect(chain[0].width).toBe(RESTORE_STANDIN_WIDTH);
    expect(tex.image).toEqual({ width: RESTORE_STANDIN_WIDTH, height: RESTORE_STANDIN_WIDTH / 2 });
    expect(tex.userData.sourceReleased).toBe(true);
    // The GPU still holds the whole 8K chain; the ledger goes on saying so.
    expect(tex.userData.gpuBytes).toBe(gpu);
    expect(textureGpuBytes(tex)).toBe(gpu);
    // What the device still holds in RAM is the tail, read off the levels.
    expect(retainedSourceBytes(tex)).toBe(bytesOf(tail));
    expect(retainedSourceBytes(tex)).toBeLessThan(0.7 * 1024 * 1024);
  });

  it('does not bump the texture\'s version: nothing is re-uploaded', () => {
    const tex = container();
    tex.needsUpdate = true; // as the loader leaves it
    const version = tex.version;
    releaseUpgradeSource(tex);
    expect(tex.version).toBe(version);
  });

  it('leaves alone a chain it cannot trim', () => {
    // Already stand-in sized: nothing to gain.
    const small = container(RESTORE_STANDIN_WIDTH);
    const smallLevels = levelsOf(small).length;
    releaseUpgradeSource(small);
    expect(levelsOf(small)).toHaveLength(smallLevels);
    expect(small.userData.sourceReleased).toBeUndefined();
    // One level, nothing small enough to keep, and no resampling to be had.
    const single = new THREE.CompressedTexture(
      [{ width: 8192, height: 4096, data: new Uint8Array(16) }] as unknown as ImageData[], 8192, 4096,
    );
    releaseUpgradeSource(single);
    expect(levelsOf(single)).toHaveLength(1);
    expect(single.userData.sourceReleased).toBeUndefined();
    expect(single.userData.gpuBytes).toBeUndefined();
    // An array texture lays its levels out per layer.
    const layered = new THREE.CompressedArrayTexture(
      levelsOf(container()) as unknown as ImageData[], 8192, 4096, 2, THREE.RGBA_ASTC_4x4_Format,
    );
    const layeredLevels = layered.mipmaps.length;
    releaseUpgradeSource(layered);
    expect(layered.mipmaps).toHaveLength(layeredLevels);
    expect(layered.userData.sourceReleased).toBeUndefined();
  });

  it('is a no-op the second time', () => {
    const tex = container();
    releaseUpgradeSource(tex);
    const after = [...levelsOf(tex)];
    const gpu = tex.userData.gpuBytes;
    releaseUpgradeSource(tex);
    expect(levelsOf(tex)).toEqual(after);
    expect(tex.userData.gpuBytes).toBe(gpu);
  });

  it('trims a rung the ladder applied once its upload was paid', async () => {
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    up.material.map = mapTexture(4096);
    up.material.userData.colorTierRank = TIER_RANK['4k'];
    upgradeTextureOnApproach(up, '8k', 0);
    expect(pending[0].url).toMatch(/textures\/8k\/moon\.ktx2$/);
    const tex = container();
    const gpu = textureGpuBytes(tex);
    pending[0].onLoad(tex);
    await settleRungUpload();
    expect(materialColorMap(up.material)).toBe(tex);
    expect(up.appliedTier).toBe('8k');
    expect(tex.userData.sourceReleased).toBe(true);
    expect(levelsOf(tex)[0].width).toBe(RESTORE_STANDIN_WIDTH);
    // The ledger: the GPU chain it holds plus the tail still in RAM.
    expect(appliedTierHeldBytes(up)).toBe(gpu + retainedSourceBytes(tex));
  });

  it('trims nothing when the upload was not paid', async () => {
    // An upload that threw leaves three to pay it on the render path, from
    // the chain — so the chain has to still be there when it does.
    bindTextureWarmer(() => { throw new Error('context lost'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const up = ladderHandle('moon');
      up.appliedTier = '4k';
      upgradeTextureOnApproach(up, '8k', 0);
      const tex = container();
      const levels = levelsOf(tex).length;
      pending[0].onLoad(tex);
      await settleRungUpload();
      expect(materialColorMap(up.material)).toBe(tex);
      expect(levelsOf(tex)).toHaveLength(levels);
      expect(levelsOf(tex)[0].width).toBe(8192);
      expect(tex.userData.sourceReleased).toBeUndefined();
      expect(tex.userData.gpuBytes).toBeUndefined();
      // Both copies are held, and the ledger counts the GPU's alone: an
      // untrimmed chain is never counted (textureBytes), so nothing the
      // ladder admits or the tiles may spend moves on a device where the
      // warm pump fails.
      expect(appliedTierHeldBytes(up)).toBe(textureGpuBytes(tex));
    } finally {
      warn.mockRestore();
    }
  });

  it('is fetched back after a lost context, exactly as a webp rung is', async () => {
    const up = ladderHandle('moon');
    up.appliedTier = '4k';
    upgradeTextureOnApproach(up, '8k', 0);
    const tex = container();
    pending[0].onLoad(tex);
    await settleRungUpload();
    const queue = buildRestoreQueue([{ up, tex: materialColorMap(up.material), distance: 0 }]);
    expect(queue).toEqual([{ up, tex }]);
    expect(took(takeRestoreRefetch(queue))).toEqual({ up, reason: 'restore' });
    // The re-fetch asks the same loader for the same container, at the tier
    // the body already had, and swaps the full chain in over the tail.
    expect(startTierRelease(up, 0, { reason: 'restore' })).toBe(true);
    expect(pending).toHaveLength(2);
    expect(pending[1].url).toBe(pending[0].url);
    const back = container();
    pending[1].onLoad(back);
    await settleRungUpload();
    expect(materialColorMap(up.material)).toBe(back);
    expect(up.appliedTier).toBe('8k');
    // Paid again, so trimmed again.
    expect(back.userData.sourceReleased).toBe(true);
  });
});

describe('a colour-rung swap and the body\'s air', () => {
  // The 8K rungs ship as KTX2 containers now, and a swap goes through
  // materialColorMap: `map` is replaced on a standard material and
  // needsUpdate is set, which drops three's compiled program and re-runs
  // onBeforeCompile. Every air uniform has to come back as the SAME object —
  // the tables are bound once per body per frame, into the objects the mode
  // holds, and a deck or a globe left on a copy would go unhazed the moment
  // its map sharpened. The night shell is the same question in the other
  // shape: its map lives in a uniform, so nothing recompiles, and its air
  // must survive that path too.

  /** Run a material's onBeforeCompile against a shader stub and return the
   *  uniforms it bound — what the material would really draw with. */
  function compiledUniforms(mat: THREE.Material): Record<string, { value: unknown }> {
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>\n',
      fragmentShader: '#include <common>\n#include <opaque_fragment>\n',
    };
    (mat.onBeforeCompile as (s: typeof shader) => void)(shader);
    return shader.uniforms;
  }

  /** A rung as the KTX2 loader hands it over. */
  function compressedTexture(label: string): THREE.Texture {
    const tex = fakeTexture(label);
    (tex as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
    tex.mipmaps = [{ data: { byteLength: 8192 * 4096 } }] as unknown as THREE.Texture['mipmaps'];
    return tex;
  }

  function boundTables(): Parameters<typeof bindSurfaceAir>[1] {
    return {
      body: 'Earth',
      params: atmosphereParams('Earth'),
      sizes: ATMOSPHERE_TABLE_SIZES_FULL,
      solarIrradianceScale: 1,
      transmittance: fakeTexture('T'),
      scattering: fakeTexture('S'),
      irradiance: fakeTexture('E'),
      mieColour: fakeTexture('M'),
    };
  }

  it('keeps every air uniform object across earthDay\'s 8K KTX2 rung', () => {
    const mat = new THREE.MeshStandardMaterial({ map: fakeTexture('boot 4k') });
    mat.userData.colorTierRank = TIER_RANK['4k'];
    const fx = augmentSurfaceMaterial(mat, 'earth');
    const tables = boundTables();
    bindSurfaceAir(fx.air, tables, 4.26e-5, 1);
    const before = compiledUniforms(mat);
    const ktx2 = compressedTexture('earth-day 8k ktx2');
    expect(applyColorTierTexture(mat, ktx2, TIER_RANK['8k'])).toBe(true);
    expect(materialColorMap(mat)).toBe(ktx2);
    const after = compiledUniforms(mat);
    for (const key of Object.keys(fx.air)) {
      expect(after[key], key).toBe(fx.air[key]);
      expect(after[key], key).toBe(before[key]);
    }
    // Still switched on and still pointed at the tables that were bound before
    // the swap: nothing here re-binds them, so a copy would read as no air.
    expect(after.uAirDensity.value).toBe(1);
    expect(after.uTransmittance.value).toBe(tables.transmittance);
    // And the surface's own per-archetype uniforms are re-derived, not lost.
    expect(after.uAirLookupRadius.value).toBe(AIR_LOOKUP_RADIUS.earth);
  });

  it('keeps the cloud deck\'s air across earthClouds\' KTX2 rung', () => {
    // The deck is the one archetype whose air segment ends somewhere other
    // than the mesh, so losing its uniforms would show as the deck alone
    // hazing wrongly while the ground beside it was right.
    const mat = new THREE.MeshStandardMaterial({ map: fakeTexture('clouds 2k') });
    mat.userData.colorTierRank = TIER_RANK['2k'];
    const fx = augmentSurfaceMaterial(mat, 'cloud');
    bindSurfaceAir(fx.air, boundTables(), 4.26e-5, 1);
    applyColorTierTexture(mat, compressedTexture('clouds 8k ktx2'), TIER_RANK['8k']);
    const after = compiledUniforms(mat);
    // The deck reads the haze cache's deck layer under the ground layer's
    // names (app/hazeCache.ts); every other slot is the air block's own.
    const deckLayer: Record<string, unknown> = { uHazeSun: fx.air.uHazeSunDeck, uHazeOn: fx.air.uHazeOnDeck };
    for (const key of Object.keys(fx.air)) expect(after[key], key).toBe(deckLayer[key] ?? fx.air[key]);
    expect(after.uAirLookupRadius.value).toBe(AIR_LOOKUP_RADIUS.cloud);
    expect(after.uAirDensity.value).toBe(1);
  });

  it('keeps the night shell\'s air — and its sectors\' — across a rung', () => {
    const air = createSurfaceAirFx();
    const shell = createEarthNightShellMaterial(fakeTexture('night 2k'), air);
    shell.userData.colorMapUniform = 'nightTexture';
    shell.userData.colorTierRank = TIER_RANK['2k'];
    const tile = new THREE.Texture();
    tile.image = { width: 2048, height: 2048 };
    const sector = createEarthNightSectorMaterial(shell, { map: tile }, 0);
    const sharper = fakeTexture('night 4k');
    expect(applyColorTierTexture(shell, sharper, TIER_RANK['4k'])).toBe(true);
    expect(shell.uniforms.nightTexture.value).toBe(sharper);
    // The sector keeps its own tile and the shell's air, both.
    expect(sector.uniforms.nightTexture.value).toBe(tile);
    for (const key of Object.keys(air)) {
      expect(shell.uniforms[key], key).toBe(air[key]);
      expect(sector.uniforms[key], key).toBe(air[key]);
    }
    bindSurfaceAir(air, boundTables(), 4.26e-5, 1);
    expect(shell.uniforms.uAirDensity.value).toBe(1);
    expect(sector.uniforms.uAirDensity.value).toBe(1);
  });
});

describe('which bodies wear the ground field', () => {
  const moons: [string, string, SurfaceArchetype][] = [
    ['Io', 'io', 'airless'], ['Europa', 'europa', 'icy'], ['Ganymede', 'ganymede', 'icy'],
    ['Callisto', 'callisto', 'icy'], ['Enceladus', 'enceladus', 'icy'], ['Tethys', 'tethys', 'icy'],
    ['Dione', 'dione', 'icy'], ['Rhea', 'rhea', 'icy'], ['Mimas', 'mimas', 'icy'],
    ['Iapetus', 'iapetus', 'icy'], ['Charon', 'charon', 'icy'], ['Triton', 'triton', 'icy'],
    ['Titan', 'titan', 'icy'], ['Miranda', 'miranda', 'icy'], ['Ariel', 'ariel', 'icy'],
  ];
  /** A desktop session: a 16K texture size and a container transcoder bound,
   *  so every rung on disk is reachable. */
  function onDesktop<T>(run: () => T): T {
    withMaxTextureSize(16384);
    bindKtx2TierLoader(() => {}, true);
    try {
      return run();
    } finally {
      bindKtx2TierLoader(null);
      withMaxTextureSize(4096);
    }
  }
  /** The width the factory asks with, from the handle built the way it builds it. */
  const widthOf = (key: string) =>
    sharpestReachableMapWidth(key, makeTextureUpgrade(key, trackMaterial(new THREE.MeshStandardMaterial())));
  const wearing = (mode: 'shipped' | 'off' | 'all') =>
    moons.filter(([name, key, archetype]) => wearsGroundField(name, key, archetype, 'none', widthOf(key), mode))
      .map(([name]) => name);

  it('is the moons whose sharpest reachable map is 4K or more and whose relief is invented, Ganymede kept', () => {
    expect(onDesktop(() => wearing('shipped'))).toEqual([
      'Io', 'Europa', 'Callisto', 'Enceladus', 'Tethys', 'Dione', 'Rhea', 'Mimas', 'Iapetus', 'Charon',
    ]);
    // A painted bump is invented relief too.
    expect(wearsGroundField('Dione', 'dione', 'icy', 'painted', 8192, 'shipped')).toBe(true);
  });

  it('asks the device, not the table', () => {
    // A session with no transcoder has no rung for the Saturnians, Callisto or
    // the 4K moons: they draw their 2K boot maps blurred, and keep the full
    // field. Io and Europa boot on a 4096 map, so they still wear the ground.
    expect(wearing('shipped')).toEqual(['Io', 'Europa']);
    // A 4096-cap device reaches Dione's 4K rung and not its 8K one.
    withMaxTextureSize(4096);
    bindKtx2TierLoader(() => {}, true);
    try {
      expect(widthOf('dione')).toBe(4096);
      expect(wearing('shipped')).toContain('Dione');
    } finally {
      bindKtx2TierLoader(null);
    }
    expect(wearsGroundField('Dione', 'dione', 'icy', 'none', 2048, 'shipped')).toBe(false);
  });

  it('puts every body back on the full field under ?groundfield=0', () => {
    expect(onDesktop(() => wearing('off'))).toEqual([]);
  });

  it('takes every photographed moon with invented relief under DEV ?groundall=1', () => {
    expect(onDesktop(() => wearing('all'))).toEqual(moons.map(([name]) => name));
  });

  it('never touches a body whose relief counts as measured, nor one that draws no field', () => {
    for (const mode of ['shipped', 'all'] as const) {
      expect(wearsGroundField('Moon', 'moon', 'airless', 'measured', 8192, mode)).toBe(false);
      expect(wearsGroundField('Mercury', 'mercury', 'airless', 'measured', 8192, mode)).toBe(false);
      expect(wearsGroundField('Pluto', 'pluto', 'airless', 'measured', 8192, mode)).toBe(false);
      expect(wearsGroundField('Mars', 'mars', 'rocky', 'measured', 4096, mode)).toBe(false);
      expect(wearsGroundField('Jupiter', 'jupiter', 'gas', 'none', 8192, mode)).toBe(false);
      expect(wearsGroundField('Earth', 'earthDay', 'earth', 'measured', 8192, mode)).toBe(false);
      // A painted moon has no real craters to clash with.
      expect(wearsGroundField('Phobos', undefined, 'airless', 'none', 2048, mode)).toBe(false);
    }
  });

  it('reaches the moons the factory builds, and binds the ground field on them', () => {
    // Through createMoonMeshes, so the order the factory asks in is what is
    // tested: the ladder's handle and the measured-relief flag both settled
    // before the question.
    const worn = (planet: string) => onDesktop(() => createMoonMeshes(planet))
      .filter((m) => surfaceGroundField(m.mesh.material as THREE.Material))
      .map((m) => m.data.name);
    expect(worn('Jupiter')).toEqual(['Io', 'Europa', 'Callisto']);
    expect([...worn('Saturn')].sort()).toEqual(['Dione', 'Enceladus', 'Iapetus', 'Mimas', 'Rhea', 'Tethys']);
    expect(worn('Uranus')).toEqual([]);
    expect(worn('Neptune')).toEqual([]);
    expect(worn('Pluto')).toEqual(['Charon']);
    const dione = onDesktop(() => createMoonMeshes('Saturn')).find((m) => m.data.name === 'Dione')!;
    expect(surfaceShadingArgsOf(dione.mesh.material as THREE.Material)?.uSynthDetail.value).toBe(surfaceGroundTexture());
  });

  it('leaves Earth\'s Moon on the full field: its measured relief is flagged before the question', () => {
    const moon = onDesktop(() => createMoonMeshes('Earth')).find((m) => m.data.name === 'Moon')!;
    const mat = moon.mesh.material as THREE.Material;
    expect(surfaceGroundField(mat)).toBe(false);
    expect(surfaceShadingArgsOf(mat)?.uSynthDetail.value).toBe(surfaceDetailTexture());
  });
});

describe('which bodies smooth their magnified colour map', () => {
  /** Every body the catalog draws, with the class and the colour map the
   *  factory asks with. */
  const bodies = (): [string, string | undefined, SurfaceArchetype][] => [
    ...[...PLANETS, PLUTO].map((p): [string, string | undefined, SurfaceArchetype] => [p.name, p.textureKey, planetArchetype(p)]),
    ...MOONS.map((m): [string, string | undefined, SurfaceArchetype] => [m.name, m.textureKey, moonArchetype(m)]),
  ];
  const smoothing = (mode: Parameters<typeof smoothsMagnifiedMap>[3]) =>
    bodies().filter(([name, key, archetype]) => smoothsMagnifiedMap(name, key, archetype, mode)).map(([name]) => name);

  it('is every photographed ground, and nothing painted, gaseous or Earth\'s', () => {
    const on = smoothing('shipped');
    expect([...on].sort()).toEqual([
      'Ariel', 'Callisto', 'Charon', 'Dione', 'Enceladus', 'Europa', 'Ganymede', 'Iapetus', 'Io',
      'Mars', 'Mercury', 'Mimas', 'Miranda', 'Moon', 'Pluto', 'Rhea', 'Tethys', 'Titan', 'Triton',
    ]);
    for (const off of ['Earth', 'Venus', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Phobos', 'Deimos']) {
      expect(on).not.toContain(off);
    }
  });

  it('is none under ?mapsmooth=0, and the named bodies alone under DEV ?mapsmooth=<names>', () => {
    expect(parseMapSmoothMode('', true)).toBe('shipped');
    expect(parseMapSmoothMode('?mapsmooth=1', true)).toBe('shipped');
    expect(parseMapSmoothMode('?mapsmooth=0', false)).toBe('off');
    expect(parseMapSmoothMode('?mapsmooth=0', true)).toBe('off');
    // A production build has no names reading: anything but 0 is the rule.
    expect(parseMapSmoothMode('?mapsmooth=Mercury', false)).toBe('shipped');
    const named = parseMapSmoothMode('?mapsmooth=Mercury, pluto,,Phobos', true);
    expect(named).toEqual(new Set(['mercury', 'pluto', 'phobos']));
    expect(smoothing('off')).toEqual([]);
    // The names limit the rule; they do not widen it to a painted moon.
    expect(smoothing(named)).toEqual(['Mercury', 'Pluto']);
  });

  it('reaches the moons the factory builds, as a rule that waits for the photograph', () => {
    const ruled = (planet: string) => createMoonMeshes(planet)
      .filter((m) => surfaceMapSmoothRule(m.mesh.material as THREE.Material))
      .map((m) => m.data.name);
    expect(ruled('Earth')).toEqual(['Moon']);
    expect(ruled('Mars')).toEqual([]);
    expect([...ruled('Jupiter')].sort()).toEqual(['Callisto', 'Europa', 'Ganymede', 'Io']);
    // A moon is built on a flat placeholder: the rule is up, the filter is not.
    for (const m of createMoonMeshes('Jupiter')) expect(surfaceMapSmooth(m.mesh.material as THREE.Material)).toBe(false);
  });

  it('turns on with the moon\'s photograph, which lands periodic in longitude', () => {
    loaderState.loads.length = 0;
    const [moon] = createMoonMeshes('Earth');
    const mat = moon.mesh.material as THREE.MeshStandardMaterial;
    const load = loaderState.loads.find((l) => /textures\/moon\.webp$/.test(l.url));
    expect(load).toBeDefined();
    expect(surfaceMapSmooth(mat)).toBe(false);
    const photo = fakeTexture('moon photo');
    load!.onLoad(photo);
    expect(mat.map).toBe(photo);
    expect(surfaceMapSmooth(mat)).toBe(true);
    expect(photo.wrapS).toBe(THREE.RepeatWrapping);
    expect(photo.wrapT).toBe(THREE.ClampToEdgeWrapping);
  });

  it('smooths only while a photograph is the bound map', () => {
    const mat = new THREE.MeshStandardMaterial();
    augmentSurfaceMaterial(mat, 'airless', undefined, 0, undefined, undefined, 'Mercury');
    setSurfaceMapSmooth(mat, true);
    // The stand-in a failed fetch leaves, through the same swap a real map takes.
    expect(applyColorTierTexture(mat, fallbackTexture(), 1)).toBe(true);
    expect(surfaceMapSmooth(mat)).toBe(false);
    expect(applyColorTierTexture(mat, fakeTexture('real'), 2)).toBe(true);
    expect(surfaceMapSmooth(mat)).toBe(true);
    // A body off the rule never smooths, photograph or not.
    const plain = new THREE.MeshStandardMaterial();
    augmentSurfaceMaterial(plain, 'airless', undefined, 0, undefined, undefined, 'Mercury');
    applyColorTierTexture(plain, fakeTexture('real'), 2);
    expect(surfaceMapSmooth(plain)).toBe(false);
    mat.dispose();
    plain.dispose();
  });
});

describe('a smoothed globe\'s colour map wraps in longitude from its first upload', () => {
  type Pending = { url: string; onLoad: (tex: THREE.Texture) => void; onError: (err: unknown) => void };
  let pending: Pending[] = [];
  let restore: (() => void) | null = null;

  beforeEach(() => {
    pending = [];
    const previous = setUpgradeTextureLoader((url, onLoad, onError) => {
      pending.push({ url, onLoad, onError });
    });
    restore = () => setUpgradeTextureLoader(previous);
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  /** A Moon ladder over an augmented material carrying `rule`. */
  function moonHandle(rule: boolean): StandardUpgrade {
    const up = climbedToFourK('moon');
    augmentSurfaceMaterial(up.material, 'airless', undefined, 0, undefined, undefined, 'Moon');
    setSurfaceMapSmooth(up.material, rule);
    up.material.userData.photoLoaded = true;
    return up;
  }

  /** The wrap each texture had when the warm queue was handed it: three applies
   *  the wrap with the upload, so that is the moment it has to be right. */
  function recordWrapAtUpload(): Array<[number, number]> {
    const seen: Array<[number, number]> = [];
    bindTextureWarmer((t) => { seen.push([t.wrapS, t.wrapT]); });
    return seen;
  }

  it('on every rung the climb fetches, and only for a body under the rule', async () => {
    for (const rule of [true, false]) {
      const seen = recordWrapAtUpload();
      const up = moonHandle(rule);
      upgradeTextureOnApproach(up, '8k', 1_000);
      expect(pending).toHaveLength(1);
      const tex = mapTexture(8192);
      pending.pop()!.onLoad(tex);
      await settleRungUpload();
      expect(up.material.map).toBe(tex);
      expect(seen).toEqual([[rule ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping]]);
      expect(surfaceMapSmooth(up.material)).toBe(rule);
    }
  });

  it('on the map a release swaps in below', async () => {
    const seen = recordWrapAtUpload();
    const up = moonHandle(true);
    up.appliedTier = '8k';
    up.material.userData.colorTierRank = TIER_RANK['8k'];
    expect(startTierRelease(up, 1_000)).toBe(true);
    const low = mapTexture(4096);
    pending.pop()!.onLoad(low);
    await settleRungUpload();
    expect(up.material.map).toBe(low);
    expect(seen).toEqual([[THREE.RepeatWrapping, THREE.ClampToEdgeWrapping]]);
    expect(surfaceMapSmooth(up.material)).toBe(true);
  });

  it('on the colour-as-bump alias, which is the same texture', async () => {
    recordWrapAtUpload();
    const up = moonHandle(true);
    up.material.bumpMap = up.material.map;
    upgradeTextureOnApproach(up, '8k', 1_000);
    const tex = mapTexture(8192);
    pending.pop()!.onLoad(tex);
    await settleRungUpload();
    expect(up.material.bumpMap).toBe(tex);
    expect(up.material.bumpMap!.wrapS).toBe(THREE.RepeatWrapping);
  });

  it('on a planet\'s boot map, whether it arrives in time or late, and never on its stand-in', async () => {
    vi.useFakeTimers();
    try {
      loaderState.loads.length = 0;
      const inTime = loadTexture('mercury', '2k', 'color', { makeFallback: fallbackTexture, periodicLongitude: true });
      const real = fakeTexture('real');
      loaderState.loads[0].onLoad(real);
      await expect(inTime).resolves.toBe(real);
      expect([real.wrapS, real.wrapT]).toEqual([THREE.RepeatWrapping, THREE.ClampToEdgeWrapping]);

      loaderState.loads.length = 0;
      const late = createLateTextureSlot();
      const delivered: THREE.Texture[] = [];
      late.connect((t) => delivered.push(t));
      const slow = loadTexture('mercury', '2k', 'color', { makeFallback: fallbackTexture, periodicLongitude: true, late });
      await vi.advanceTimersByTimeAsync(10_000);
      const stand = await slow;
      expect(stand.userData.proceduralFallback).toBe(true);
      expect(stand.wrapS).toBe(THREE.ClampToEdgeWrapping);
      const arrived = fakeTexture('late');
      loaderState.loads[0].onLoad(arrived);
      expect(delivered).toEqual([arrived]);
      expect(arrived.wrapS).toBe(THREE.RepeatWrapping);

      // Without the option — Compare's and Look inside's loads — nothing changes.
      loaderState.loads.length = 0;
      const plain = loadTexture('mercury', '2k', 'color', { makeFallback: fallbackTexture });
      const plainTex = fakeTexture('plain');
      loaderState.loads[0].onLoad(plainTex);
      await expect(plain).resolves.toBe(plainTex);
      expect([plainTex.wrapS, plainTex.wrapT]).toEqual([THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('how much cratering a body wears', () => {
  it('names the resurfaced bodies and lets every other one wear the lot', () => {
    // The archetypes cannot answer this: Europa and Callisto are both ice, and
    // they are the least and the most cratered solid surfaces known.
    expect(synthCraterShare('Europa', 'icy')).toBe(0);
    expect(synthCraterShare('Io', 'airless')).toBe(0);
    expect(synthCraterShare('Enceladus', 'icy')).toBe(0.3);
    expect(synthCraterShare('Callisto', 'icy')).toBe(1);
    expect(synthCraterShare('Moon', 'airless')).toBe(1);
    expect(synthCraterShare('Hyperion', 'airless')).toBe(1);
  });

  it('is zero where the term draws nothing at all', () => {
    // Not because those surfaces are smooth — because there is no field on
    // them to share out.
    for (const archetype of ['gas', 'earth', 'cloud'] as const) {
      expect(synthCraterShare('Jupiter', archetype)).toBe(0);
    }
    expect(synthCraterShare('Mars', 'rocky')).toBe(1);
  });
});

describe('the Night sides lift', () => {
  // Brightened reaches the planetarium's own bodies and nothing else. The
  // uniform is ONE object that PlanetFactory points its bodies at; every other
  // surface the augment builds (Look inside, How many fit?, the warm-up probes)
  // keeps a zero of its own, so no mode switch and no DEV pin can lift a tool.
  beforeEach(() => {
    loaderState.loads.length = 0;
  });
  afterEach(() => {
    applyNightLift('real');
  });

  function boundUniforms(mat: THREE.Material): Record<string, { value: unknown }> {
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>\n',
      fragmentShader: '#include <common>\n#include <opaque_fragment>\n',
    };
    (mat.onBeforeCompile as (s: typeof shader) => void)(shader);
    return shader.uniforms;
  }

  it('gives a fresh surface a zero of its own, which the setting never moves', () => {
    const fx = augmentSurfaceMaterial(new THREE.MeshStandardMaterial(), 'rocky');
    expect(fx.uNightLift).not.toBe(nightLiftUniform);
    expect(fx.uNightLift.value).toBe(0);
    applyNightLift('brightened');
    expect(nightLiftUniform.value).toBe(NIGHT_LIFT_STRENGTH);
    expect(fx.uNightLift.value).toBe(0);
  });

  it('is zero at Real and the tuned strength at Brightened', () => {
    applyNightLift('brightened');
    expect(nightLiftUniform.value).toBe(NIGHT_LIFT_STRENGTH);
    expect(NIGHT_LIFT_STRENGTH).toBeGreaterThan(0);
    applyNightLift('real');
    expect(nightLiftUniform.value).toBe(0);
  });

  it('reaches every moon through the shared object, bound before the first compile', () => {
    const moons = createMoonMeshes('Jupiter');
    expect(moons.length).toBeGreaterThan(0);
    for (const m of moons) {
      expect(m.fx?.uNightLift, m.data.name).toBe(nightLiftUniform);
      expect(boundUniforms(m.mesh.material as THREE.Material).uNightLift, m.data.name).toBe(nightLiftUniform);
    }
  });

  it('reaches a planet and its cloud deck through the same object', async () => {
    const earth = PLANETS.find((p) => p.name === 'Earth')!;
    const pending = createPlanetMesh(earth);
    // Answer every fetch the factory makes, as it makes them.
    let answered = 0;
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      while (answered < loaderState.loads.length) {
        loaderState.loads[answered].onLoad(fakeTexture(`load ${answered}`));
        answered += 1;
      }
    }
    const planet = await pending;
    expect(planet.fx?.uNightLift).toBe(nightLiftUniform);
    expect(boundUniforms(planet.mesh.material as THREE.Material).uNightLift).toBe(nightLiftUniform);
    expect(planet.cloudsMesh).toBeTruthy();
    expect(boundUniforms(planet.cloudsMesh!.material as THREE.Material).uNightLift).toBe(nightLiftUniform);
  });
});

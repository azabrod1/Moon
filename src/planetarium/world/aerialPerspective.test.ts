import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EARTH_NIGHT_WARM_GLSL, earthNightFragmentShader, earthNightVertexShader,
} from '../../shared/shaders/atmosphere';
import {
  ATMOSPHERE_SPECS,
  ATMOSPHERE_TABLE_SIZES_FULL,
  atmosphereParams,
  profileDensity,
  transmittanceOverSegment,
  type AtmosphereParams,
  type RGB,
} from './atmosphereModel';
import {
  AERIAL_PERSPECTIVE_GLSL,
  ATMOSPHERE_LOOKUP_BODY_GLSL,
  ATMOSPHERE_LOOKUP_GLSL,
  aerialSegmentRay,
  atmosphereTableDefines,
  parseMieExactParam,
  type AtmosphereTables,
} from './atmosphereLut';
import { createAtmosphereShellMaterial } from './atmosphereShell';
import { PLANETS } from '../planets/planetData';
import { MOONS } from '../planets/moonData';
import { KM_PER_AU } from '../../astronomy/constants';
import { CASTER_PERIGEE_MARGIN } from './moonShadowCasters';
import {
  AIR_LOOKUP_RADIUS,
  CLOUD_FIELD_DECLS,
  CLOUD_FIELD_MIX,
  CLOUD_SHADOW_AIR,
  CLOUD_SHADOW_DEPTH,
  CLOUD_SHADOW_GAMMA,
  CLOUD_SHADOW_SKY_FILL,
  CLOUD_LIGHT_SKY,
  CLOUD_LIGHT_WRAP,
  NIGHT_LIGHTS_AIR_LOOKUP_RADIUS,
  SURFACE_HAZE_CLEAR_VIEW,
  HAZE_DIAG_GLSL,
  SURFACE_HAZE_RIM,
  SURFACE_HAZE_LIMB_SEAL,
  augmentSurfaceMaterial,
  bindSurfaceAir,
  clearSurfaceAir,
  createSurfaceAirFx,
  seatSurfaceLook,
  surfaceShadingArgsOf,
  type SurfaceArchetype, OCEAN_BEAM_CAP, OCEAN_BEAM_KNEE, OCEAN_GLINT_CAP,
  SEA_WATER_COLOUR, parseSeaAxisParam,
} from './surfaceShading';
import { DEFAULT_ALBEDO_PIVOT, SURFACE_LOOK, resetSurfaceLookForTests, setSurfaceLookOverride } from './surfaceLook';
import { createEarthNightShellMaterial } from './earthNightMaterial';
import { resolveDefine } from '../testing/glslDefine';
import { CLOUD_FIELD_DIAGNOSTICS } from './cloudField';
import { hazeSurfaceDeclsGlsl, parseHazeCacheParam } from '../../app/hazeCache';

/**
 * Aerial perspective — the air between the camera and everything drawn in front
 * of it. Three rules this file exists to hold:
 *
 *  1. ONE injected text. Every body takes the same augmentation, air or no air,
 *     and switches on a uniform: a per-body variant forks three's program cache,
 *     which keys on the shader source and the defines, and multiplies the
 *     cold-link count on exactly the devices that can least afford it.
 *  2. Multiplicative layers get `color * T + S`; layers that ADD to what is
 *     already on the screen get `* T` alone. The globe under an additive layer
 *     has already added the in-scattered light, and adding it twice doubles the
 *     whole night side's airlight.
 *  3. The eclipse dims the ground and the air in front of it by the SAME
 *     number, computed once.
 */

const src = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

/** Mimics the subset of three's shader object the hook mutates. */
function compile(mat: THREE.Material): {
  uniforms: Record<string, THREE.IUniform>;
  vertexShader: string;
  fragmentShader: string;
} {
  const shader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <normal_fragment_maps>\n#include <opaque_fragment>\n}',
  };
  (mat.onBeforeCompile as (s: typeof shader) => void)(shader);
  return shader;
}

/** Tables with the right shape for the binder — nothing samples them here. */
function fakeTables(body: string): AtmosphereTables {
  return {
    body,
    params: atmosphereParams(body),
    sizes: ATMOSPHERE_TABLE_SIZES_FULL,
    transmittance: new THREE.DataTexture(),
    scattering: new THREE.Data3DTexture(),
    irradiance: new THREE.DataTexture(),
    mieColour: new THREE.Data3DTexture(),
  } as unknown as AtmosphereTables;
}

function augmented(archetype: SurfaceArchetype): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial();
  augmentSurfaceMaterial(mat, archetype);
  return mat;
}

const hash = (glsl: string): string => createHash('sha256').update(glsl).digest('hex');
/** Every pin of an earlier text resolves the body scale's define off: with it
 *  off a program is the one from before the flattened globes. */
const withoutBodyScale = (glsl: string): string => resolveDefine(glsl, 'BODY_SCALE', false);

/** The injected fragment text as a development build compiles it — both
 *  readings of every GPU-efficiency switch (app/perfSwitches.ts) — and as a
 *  production build does, the cheap reading alone; and the night shell's. */
/* Every surface fragment pin below was re-recorded when a photographed
 * ground's colour map took the smooth magnification filter (uMapSmooth,
 * world/surfaceShading): each is the text it names plus that uniform's
 * declaration and its term in the colour fetch's condition; and again when the
 * ground's weight became groundTexelWeight, which a camera roll leaves alone:
 * the function's definition and the fetch choosing it off the deck, the deck's
 * own smoothTexelWeight unchanged. Nothing else moved either time. The vertex
 * text, the night shell's and the LUT shell's did not move. Every surface
 * fragment pin was re-recorded once more when Saturn's cast ring shadow
 * (ringShadowOpacity) took its band positions from the NSSDC radii: every
 * surface text declares that function, so every pin moved, its numbers the
 * only change. */
const DEV_FRAGMENT_HASH = '351aa27aa4838e6dcf3340ca747f19a9451f2c6fa29f48be84b52d43bdf38933';
const PROD_FRAGMENT_HASH = 'cf15ff4627ba07320d84e54d7ce30f09ce97e0b1889bdec7ce7dce5a4a1e3bb0';
/** The same two texts with the body scale's define OFF (world/surfaceShading
 *  BODY_SCALE), resolved as the preprocessor resolves it: the hashes the
 *  shipped texts carried before the flattened globes, unchanged. Every pin
 *  below is of a text with this define resolved off as well. */
const BODY_SCALE_OFF_DEV_FRAGMENT_HASH = '999b75cd814de7ea376b24556104542ab535135d59f4b9b8b696473808c6a42f';
const BODY_SCALE_OFF_PROD_FRAGMENT_HASH = '571d4de8483a25ba63566aace0ac8e2b9af6e52d427c0e91160b0ea7c69ba11f';
/** The same two texts with the haze cache's define OFF (`?hazecache=0`,
 *  app/hazeCache.ts), resolved as the preprocessor resolves it: the hashes the
 *  shipped texts carried before the cache existed, unchanged. Every pin below
 *  is of a text with this define resolved off as well. */
const HAZE_OFF_DEV_FRAGMENT_HASH = '29e4ed0e6a9969f42389fad5ae88caa1305480b92e7c2e0f0b9cec1907c63b73';
const HAZE_OFF_PROD_FRAGMENT_HASH = '8c75d073c6edbe42fc0400f223310122e402c062e6fbbd24bde9dc3b6c8f03be';
/** The same two texts with the lobe along the wind's define OFF
 *  (`?seaaxis=0`, world/surfaceShading SEA_AXIS), resolved as the
 *  preprocessor resolves it: the hashes the shipped texts carried before the
 *  lobe had an axis, unchanged. Every pin below is of a text with the define
 *  resolved off as well, so each holds the text it held before. */
const SEA_AXIS_OFF_DEV_FRAGMENT_HASH = '1f7621857aa3d09b0032546b5ca29229e52daeb5bccd2a3ee5e058a04abd5b2b';
const SEA_AXIS_OFF_PROD_FRAGMENT_HASH = '8323afc1734bfca2d55b7fa928b3bc10572e299b4497864475ce3f6a14f6d170';
const PROD_NIGHT_FRAGMENT_HASH = '0f73b60c2aab6988e89ed8a7f4f513d7c7f0bce8a780393574a1d5978c1fd389';
/** The two texts with the cloud field's define OFF (world/cloudField),
 *  resolved as the preprocessor resolves it: each of the field's two chunks
 *  leaves the one blank line it opens with. */
const FIELD_OFF_DEV_FRAGMENT_HASH = '940b0e5f61fe6bffc8e3e08b26e05cb50dc09ec744dd7d82f494ebc3bb554b72';
const FIELD_OFF_PROD_FRAGMENT_HASH = '1ffaf97c36c39aa4781dc6384f09ca601a10fe229c2f52077d1c9278d1143164';
/** The production text from before the field reached a production build:
 *  the shipped text with the field's two chunks deleted, newlines and all, and
 *  the later single-Mie colour's and lobe along the wind's defines resolved
 *  off. */
const PRE_FIELD_PROD_FRAGMENT_HASH = 'fa49160adf58dd6ff4b67681d822d831bdc6737627179758c2eaaca022b4e485';
/** The same two texts with the cloud shadow's, the cloud light's and the
 *  cloud field's defines all OFF, resolved as the preprocessor resolves them:
 *  the texts from before the switches existed, but for the field's two blank
 *  lines. */
const OFF_DEV_FRAGMENT_HASH = '7239948c233821cd79844e4e6682fe0c321c5975881133a98f7a17988ea94987';
const OFF_PROD_FRAGMENT_HASH = 'f5f8eda457ee499b5aa286a671de7c14451358d233d9bbea6422db5c41c95194';
/** The injected surface text and the LUT shell's with the single-Mie colour's
 *  define OFF (`?mieexact=0`), resolved as the preprocessor resolves it: the
 *  hashes these texts carried before the colour table existed, unchanged. */
const MIE_OFF_DEV_FRAGMENT_HASH = 'adb44868cf052ff62c0d307fd4509e93131d5dff31af162d3954097132b2031e';
const MIE_OFF_PROD_FRAGMENT_HASH = 'ca449c2b6c839f9ec1c8b47686517543475df225c74ba5dd5d20e9b2af331a63';
const MIE_OFF_SHELL_FRAGMENT_HASH = 'e613114e0023b6b45b235dd92c7039cc5ea90113839778b234f4e249acc89b01';
/** A skeleton that also carries the colour map's and the roughness map's
 *  chunks, so the sea's remap (WATER_GLOSS_GLSL, spliced at
 *  <roughnessmap_fragment>) is in the text; `compile` above has neither, so
 *  no hash above holds a line of that block. */
const SEA_SKELETON = '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <roughnessmap_fragment>\n'
  + '#include <normal_fragment_maps>\n#include <opaque_fragment>\n}';
/** The text through SEA_SKELETON with the whitecaps' define OFF, resolved as
 *  the preprocessor resolves it: the hashes the same skeleton gave at
 *  2eac15ab, before the whitecaps existed, but for two re-recordings. Saturn's
 *  ring shadow took the NSSDC radii (every surface pin moved with it), and the
 *  contrast grade moved onto the map's sample, ahead of the material colour:
 *  this skeleton and the pair below are the only pins that carry
 *  <map_fragment>, so only they moved that time. */
const WHITECAPS_OFF_SEA_DEV_FRAGMENT_HASH = '897e0163c2b4647fe2e24cc2170a2de3f86928b66310e708a88d8c57bd7b1927';
const WHITECAPS_OFF_SEA_PROD_FRAGMENT_HASH = 'd4504ce250f69cc3e8067d6374351b3c8733746fbf87c9c9341a34894ab5e47b';
/** The same text with the whitecaps OFF and the lobe along the wind ON: the
 *  base plus the SEA_AXIS read of the wind's axis beside its speed, taken
 *  when the two merged (2026-10-09), so a later edit to the sea chunk is seen
 *  on the default build and not only on the base's. */
const WHITECAPS_OFF_SEA_AXIS_ON_DEV_FRAGMENT_HASH = '9b86384c1bc81be7f092e91e235f1faf1df2f3b2d9ac63ee72417c771ab1150e';
const WHITECAPS_OFF_SEA_AXIS_ON_PROD_FRAGMENT_HASH = 'b71932de69b14bbfe9ed669381385d13caa5f7fd19ebaa15a69315227ef6bc10';
describe('the injected surface shader', () => {
  it('is one text for every body and both tiers', () => {
    // Earth with air, the Moon without, Mars with its own, and the cloud deck.
    const earth = augmented('earth');
    const moon = augmented('airless');
    const mars = augmented('rocky');
    const cloud = augmented('cloud');
    // And the LUT tier: the same materials with tables bound and the air on.
    const lit = new THREE.MeshStandardMaterial();
    const litFx = augmentSurfaceMaterial(lit, 'earth');
    bindSurfaceAir(litFx.air, fakeTables('Earth'), 4.2635e-5, 1.0);
    expect(litFx.air.uAirDensity.value).toBe(1);

    const texts = [earth, moon, mars, cloud, lit].map((m) => {
      const shader = compile(m);
      return hash(shader.vertexShader + shader.fragmentShader);
    });
    expect(new Set(texts).size).toBe(1);
    // The defines are the other half of three's program key. The deck alone
    // carries its archetype as one — it has a program to itself either way,
    // three keying it on transparency — and every other body shares a set.
    for (const m of [moon, mars, lit]) expect(m.defines).toEqual(earth.defines);
    expect(cloud.defines).toEqual({ ...earth.defines, CLOUD_DECK: '' });
    expect(earth.defines).toMatchObject(atmosphereTableDefines(ATMOSPHERE_TABLE_SIZES_FULL));
  });

  it('is the text the goldens were captured through', () => {
    // The pinned radiances beside the captures only move when someone re-runs
    // the capture tool, so on their own they let a shader edit through until
    // then. This fails on the edit itself, and the two together mean the only
    // diff that lands green moves the shader, the captures and the pins — or
    // carries the A/B that shows the captures did not move: re-run the tool on
    // this tree and on the commit before it, on ONE machine, and diff the two
    // runs against each other rather than against the committed set, which was
    // recorded on a different driver and does not reproduce byte for byte
    // anywhere else.
    //
    // Under vitest this is the DEVELOPMENT text: the GPU-efficiency switches
    // (app/perfSwitches.ts) put both readings of each change into the shader
    // here, behind a uniform, so a capture can be taken either way out of one
    // page load. A production build folds each of them to its cheap reading
    // alone, and that text has its own pin: the test below ties the two.
    const shader = compile(augmented('earth'));
    expect(hash(shader.vertexShader))
      .toBe('18425387de32e2d9bdf6acaba871ae7feeaf54374701bc56a12ea0bbce415bee');
    expect(hash(shader.fragmentShader))
      .toBe(import.meta.env.DEV ? DEV_FRAGMENT_HASH : PROD_FRAGMENT_HASH);
  });

  it('is the text it was with the body scale\'s define off, after the preprocessor', () => {
    // BODY_SCALE (world/surfaceShading) starts the cast-shadow traces from the
    // drawn ground of a flattened globe. Every line it adds is a whole line
    // inside its own conditional and every line it replaces stands verbatim in
    // its #else, so with it off every surface compiles the program from before
    // it, character for character: the hashes the shipped texts carried then.
    const shader = compile(augmented('earth'));
    const off = withoutBodyScale(shader.fragmentShader);
    expect(off).not.toMatch(/BODY_SCALE|bodyPos|uBodyScale/);
    expect(hash(off)).toBe(import.meta.env.DEV ? BODY_SCALE_OFF_DEV_FRAGMENT_HASH : BODY_SCALE_OFF_PROD_FRAGMENT_HASH);
    expect(compile(augmented('cloud')).fragmentShader).toBe(shader.fragmentShader);
    expect(shader.vertexShader).not.toContain('BODY_SCALE');
    expect(augmented('earth').defines?.BODY_SCALE).toBe('');
    expect(augmented('cloud').defines?.BODY_SCALE).toBe('');
  });

  it('is the text it was with the haze cache\'s define off, after the preprocessor', () => {
    // HAZE_CACHE (app/hazeCache.ts) is a compile-time define, on unless
    // `?hazecache=0`. Every line it adds is a whole line inside its own
    // conditional and the one line it replaces stands verbatim in its #else,
    // so with it off every surface compiles the program from before the
    // cache, character for character, in either build.
    const shader = compile(augmented('earth'));
    const off = resolveDefine(withoutBodyScale(shader.fragmentShader), 'HAZE_CACHE', false);
    expect(off).not.toMatch(/HAZE_CACHE|uHaze|hazeSunInscatter|hazeReason/);
    expect(hash(off)).toBe(import.meta.env.DEV ? HAZE_OFF_DEV_FRAGMENT_HASH : HAZE_OFF_PROD_FRAGMENT_HASH);
    expect(compile(augmented('cloud')).fragmentShader).toBe(shader.fragmentShader);
    expect(shader.vertexShader).not.toContain('HAZE_CACHE');
    // On by default on every augmented surface, and the switch's reading.
    expect(augmented('earth').defines?.HAZE_CACHE).toBe('');
    expect(augmented('cloud').defines?.HAZE_CACHE).toBe('');
    expect(parseHazeCacheParam('')).toBe(true);
    expect(parseHazeCacheParam('?hazecache=0')).toBe(false);
  });

  it('reads the haze from the cache only where it is trusted, and exactly otherwise', () => {
    const glsl = resolveDefine(compile(augmented('earth')).fragmentShader, 'HAZE_CACHE', true);
    // The aerial block takes all three table quantities through one read and
    // scales them into the scene's light exactly as before.
    expect(glsl).toContain('HazeRead haze = hazeRead(seg, moonNight > 0.0 && uMoonIrradiance.g > 0.0);');
    expect(glsl).toContain('vec3 airT = hazeTransmittance(haze);');
    expect(glsl).toMatch(/vec3 airS = hazeSunInscatter\(haze, seg\)\s*\n\s*\* uAirlightScale \* \(uSolarIrradiance \* sunVisible\);/);
    expect(glsl).toMatch(/airS \+= hazeMoonInscatter\(haze, seg\)\s*\n\s*\* uMoonIrradiance \* moonNight;/);
    // The cached transmittance is the one that dims the glint.
    expect(glsl).toContain('seaGlint = mix(seaGlint, seaGlint * airT, airWeight);');
    const shipped = resolveDefine(glsl, 'HAZE_PROBE', false);
    const read = shipped.slice(shipped.indexOf('HazeRead hazeRead('), shipped.indexOf('\n}\n', shipped.indexOf('HazeRead hazeRead(')));
    // One fetch per quantity, explicit level 0, behind the layer's own switch,
    // each block's read clamped a 256th of a texel inside its drawn cells.
    expect(read).toContain('if (uHazeOn > 0.0) {');
    expect(read).toContain('vec2 cell = clamp(uv * uHazeAtlas.xy, lo, max(uHazeAtlas.xy - 0.5 - 0.00390625, 0.5 * uHazeAtlas.xy));');
    expect(read).toContain('vec2 at = cell * uHazeAtlas.zw;');
    expect(read.match(/textureLod\(uHazeSun, /g)).toHaveLength(3);
    // The Moon's own alpha: below full, every quantity is evaluated exactly.
    expect(read).toContain('if (moonA.a < 0.9990234375) h.a = 0.0;');
    // The exact rules, on the fragment's own segment, the Moon's cut-off where
    // the Moon lights it; the exact transmittance wherever a < 1.
    expect(read).toContain('h.a = hazeExactOnly(seg, moonOn) ? 0.0 : sunA.a;');
    expect(read).toContain('if (h.a < 0.9990234375) h.tExact = aerialTransmittance(uTransmittance, seg);');
    expect(shipped).toContain('return !seg.hitsGround || hazeGrazing(seg) >= uHazeExact.x || hazeMieBand(seg.muS)\n      || (moonOn && hazeMieBand(hazeMoonMuS(seg)));');
    expect(shipped).toContain('return muS >= -uHazeExact.y && muS <= 0.01 + uHazeExact.y;');
    expect(shipped).toContain('return 1.0 - clamp(dot(up, -seg.view), 0.0, 1.0);');
    expect(shipped).toContain('return h.a >= 0.9990234375 ? h.t : h.a > 0.0 ? mix(h.tExact, h.t, h.a) : h.tExact;');
    // Each in-scatter has one exact call site, reading the exact transmittance
    // (the third match is the lookup's own definition).
    expect(shipped.match(/aerialInscatter\(/g)).toHaveLength(3);
    expect(shipped).toContain('vec3 exact = aerialInscatter(uScattering, seg, h.tExact);');
    expect(shipped).toContain('vec3 exact = aerialInscatter(uScattering, aerialForLight(seg, normalize(uMoonDirWorld)), h.tExact);');
    expect(augmented('earth').defines?.HAZE_PROBE).toBeUndefined();
    // The deck reads its own layer under the same names.
    const deck = augmented('cloud');
    const fx = surfaceShadingArgsOf(deck)!.fx;
    const stub = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}', fragmentShader: '#include <common>\nvoid main() {\n#include <opaque_fragment>\n}' };
    (deck.onBeforeCompile as (s: typeof stub) => void)(stub);
    expect(stub.uniforms.uHazeSun).toBe(fx.air.uHazeSunDeck);
    expect(stub.uniforms.uHazeOn).toBe(fx.air.uHazeOnDeck);
    const ground = augmented('earth');
    const gfx = surfaceShadingArgsOf(ground)!.fx;
    const gstub = { ...stub, uniforms: {} as Record<string, THREE.IUniform> };
    (ground.onBeforeCompile as (s: typeof stub) => void)(gstub);
    expect(gstub.uniforms.uHazeSun).toBe(gfx.air.uHazeSun);
    expect(gstub.uniforms.uHazeOn).toBe(gfx.air.uHazeOn);
    // Off in a fresh block, and on the stand-in.
    expect(gfx.air.uHazeOn.value).toBe(0);
    expect(gfx.air.uHazeOnDeck.value).toBe(0);
  });

  it('is the text it was with the lobe along the wind\'s define off, after the preprocessor', () => {
    // SEA_AXIS (world/surfaceShading) is a compile-time define, on unless
    // `?seaaxis=0`. Every line it adds is a whole line inside its own
    // conditional and every line it replaces stands verbatim in its #else, so
    // with it off the ground and the deck compile the programs from before the
    // lobe had an axis, character for character, in either build: these are
    // the two hashes the shipped texts carried then.
    const shader = compile(augmented('earth'));
    const off = resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'SEA_AXIS', false), 'HAZE_CACHE', false);
    expect(off).not.toMatch(/SEA_AXIS|seaAxis|seaBeckmannAxis|uniform mat3 normalMatrix/);
    expect(hash(off)).toBe(import.meta.env.DEV ? SEA_AXIS_OFF_DEV_FRAGMENT_HASH : SEA_AXIS_OFF_PROD_FRAGMENT_HASH);
    expect(compile(augmented('cloud')).fragmentShader).toBe(shader.fragmentShader);
    // The vertex stage never had any of it; its pin above holds it unmoved.
    expect(shader.vertexShader).not.toContain('SEA_AXIS');
    // On by default on every augmented surface, and the switch's reading.
    expect(augmented('earth').defines?.SEA_AXIS).toBe('');
    expect(augmented('cloud').defines?.SEA_AXIS).toBe('');
    expect(parseSeaAxisParam('')).toBe(true);
    expect(parseSeaAxisParam('?seaaxis=0')).toBe(false);
  });

  it('is the text it was with the cloud shadow\'s and the cloud light\'s defines off, after the preprocessor', () => {
    // CLOUD_SHADOW and CLOUD_LIGHT (world/surfaceShading) are compile-time
    // defines, on unless their kill switches turn them off, and every line
    // either adds is a whole line inside its own conditional. So with both off
    // (`?cloudshadows=0`, `?cloudlight=0`) the program the driver compiles is
    // the program from before the switches existed, character for character —
    // the ground's and the deck's alike, since the deck takes the same text —
    // the zero-pixel claim by construction, which the pixel gate then checks.
    const shader = compile(augmented('earth'));
    // The cloud field's define is resolved off too: the deck's alone, off
    // under `?cloudtiles=0` (world/cloudField).
    const off = resolveDefine(resolveDefine(resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'CLOUD_FIELD', false),
      'CLOUD_SHADOW', false), 'CLOUD_LIGHT', false), 'SEA_AXIS', false), 'HAZE_CACHE', false);
    expect(off).not.toMatch(/CLOUD_SHADOW|CLOUD_LIGHT|CLOUD_FIELD/);
    expect(compile(augmented('cloud')).fragmentShader).toBe(shader.fragmentShader);
    expect(hash(off)).toBe(import.meta.env.DEV ? OFF_DEV_FRAGMENT_HASH : OFF_PROD_FRAGMENT_HASH);
    // And the vertex stage never had any of it.
    expect(shader.vertexShader).not.toContain('CLOUD_SHADOW');
  });

  it('is the text it was with the single-Mie colour\'s define off, after the preprocessor', () => {
    // MIE_EXACT (world/atmosphereLut) is a compile-time define, on unless
    // `?mieexact=0`. Every line it adds is a whole line inside its own
    // conditional and every line it replaces stands verbatim in the #else, so
    // with it off the ground, the deck and the LUT shell compile the programs
    // from before the colour table existed, character for character.
    const shader = compile(augmented('earth'));
    const off = resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'MIE_EXACT', false), 'SEA_AXIS', false),
      'HAZE_CACHE', false);
    expect(off).not.toMatch(/MIE_EXACT|uMieColour|getScatteringAndMieColour3D|getMieColour3D/);
    expect(hash(off)).toBe(import.meta.env.DEV ? MIE_OFF_DEV_FRAGMENT_HASH : MIE_OFF_PROD_FRAGMENT_HASH);
    expect(compile(augmented('cloud')).fragmentShader).toBe(shader.fragmentShader);
    expect(shader.vertexShader).not.toContain('MIE_EXACT');
    const shell = createAtmosphereShellMaterial({
      planetRadius: 4.2635e-5, body: 'Earth', sizes: ATMOSPHERE_TABLE_SIZES_FULL,
    });
    const shellOff = resolveDefine(shell.fragmentShader, 'MIE_EXACT', false);
    expect(shellOff).not.toMatch(/MIE_EXACT|uMieColour/);
    expect(hash(shellOff)).toBe(MIE_OFF_SHELL_FRAGMENT_HASH);
    // The define rides with the table sizes, so every program that compiles
    // the lookup takes it, and it is on unless the URL says otherwise.
    expect(atmosphereTableDefines(ATMOSPHERE_TABLE_SIZES_FULL).MIE_EXACT).toBe('');
    expect(shell.defines).toEqual(atmosphereTableDefines(ATMOSPHERE_TABLE_SIZES_FULL));
    expect(parseMieExactParam('')).toBe(true);
    expect(parseMieExactParam('?mieexact=0')).toBe(false);
  });

  it('is the text it was with the whitecaps\' define off, through the sea\'s own chunk, after the preprocessor', () => {
    // WHITECAPS (world/surfaceShading) is a compile-time define, on unless
    // `?whitecaps=0`, and every line it adds is a whole line inside its own
    // conditional in the sea's remap. That block is only in a text compiled
    // with <roughnessmap_fragment>, so the claim is held through the skeleton
    // that has it: with the define off, the ground compiles the program from
    // before the whitecaps existed, character for character.
    const shader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: SEA_SKELETON,
    };
    const mat = augmented('earth');
    (mat.onBeforeCompile as (s: typeof shader) => void)(shader);
    // The lobe along the wind (SEA_AXIS) reads the wind's axis in the same
    // chunk, so the base's text is the one with both off; the default build's
    // sea text, the lobe on and the foam off, is pinned beside it.
    const off = resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'WHITECAPS', false), 'SEA_AXIS', false),
      'HAZE_CACHE', false);
    expect(off).not.toMatch(/WHITECAPS|FOAM_ALBEDO|seaFoam|SEA_AXIS|seaAxisWind/);
    expect(hash(off)).toBe(import.meta.env.DEV ? WHITECAPS_OFF_SEA_DEV_FRAGMENT_HASH : WHITECAPS_OFF_SEA_PROD_FRAGMENT_HASH);
    const axisOn = resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'WHITECAPS', false), 'SEA_AXIS', true),
      'HAZE_CACHE', false);
    expect(axisOn).not.toMatch(/WHITECAPS|FOAM_ALBEDO|seaFoam/);
    expect(axisOn).toContain('vec4 seaWindTexel = textureGrad(uSeaWindMap, seaUv, seaDx, seaDy);');
    expect(hash(axisOn)).toBe(import.meta.env.DEV ? WHITECAPS_OFF_SEA_AXIS_ON_DEV_FRAGMENT_HASH : WHITECAPS_OFF_SEA_AXIS_ON_PROD_FRAGMENT_HASH);
    // With it on, the foam is mixed into the albedo at the reflectance the
    // valued define carries, which three writes in the program's prefix and
    // so is no part of this text.
    const on = resolveDefine(shader.fragmentShader, 'WHITECAPS', true);
    expect(on).toContain('diffuseColor.rgb = mix(diffuseColor.rgb, vec3(FOAM_ALBEDO), seaFoam * seaWater);');
    expect(mat.defines?.WHITECAPS).toBe('');
    expect(mat.defines?.FOAM_ALBEDO).toBe('0.22');
    expect(shader.vertexShader).not.toContain('WHITECAPS');
  });

  it('reads single Mie whole under MIE_EXACT, and subtracts it channel by channel', () => {
    // With the define on, no lookup rebuilds green and blue from rgb: the
    // segment's single Mie is near minus far through the segment's own
    // transmittance in every channel, clamped only after the subtraction, and
    // its gate on the Sun's elevation is the one it always had.
    const on = resolveDefine(compile(augmented('earth')).fragmentShader, 'MIE_EXACT', true);
    expect(on).toContain('uniform sampler3D uMieColour;');
    expect(on.match(/uniform sampler3D uMieColour;/g)).toHaveLength(1);
    expect(on).toContain(
      'vec3 mie = max(vec3(nearEnd.a, nearGB) - transmittance * vec3(farEnd.a, farGB), vec3(0.0));');
    expect(on).toContain('mie *= smoothstep(0.0, 0.01, seg.muS);');
    expect(on).not.toMatch(/getExtrapolatedSingleMieScattering\((?!vec4 scattering)/);
    const shell = resolveDefine(createAtmosphereShellMaterial({
      planetRadius: 4.2635e-5, body: 'Earth', sizes: ATMOSPHERE_TABLE_SIZES_FULL,
    }).fragmentShader, 'MIE_EXACT', true);
    expect(shell).toContain('vec3 mie = max(vec3(scattering.a, mieGB), vec3(0.0));');
    expect(shell).toContain('vec3 lunarMie = max(vec3(lunar.a, lunarMieGB), vec3(0.0));');
    expect(shell).not.toMatch(/getExtrapolatedSingleMieScattering\((?!vec4 scattering)/);
    // Both ends of a segment are read through the one addressing helper, so
    // the red and the green-blue of each end come from the same coordinate.
    expect(AERIAL_PERSPECTIVE_GLSL.match(/getScatteringAndMieColour3D\(/g)).toHaveLength(2);
  });

  it('puts every preprocessor directive at the start of its own line', () => {
    // The preprocessor only sees a directive at the start of a line: a chunk
    // spliced after a neighbour that does not end with a newline would hide
    // its `#ifdef` behind the neighbour's last brace, and the conditional
    // would silently not be one. Every hook three's chunks are replaced at,
    // on the ground and on the deck, in whichever reading this run compiles.
    const skeleton = SEA_SKELETON;
    const deck = augmented('cloud');
    deck.defines = { ...deck.defines, CLOUD_FIELD: '' };
    for (const mat of [augmented('earth'), deck]) {
      const shader = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
        fragmentShader: skeleton,
      };
      (mat.onBeforeCompile as (s: typeof shader) => void)(shader);
      for (const text of [shader.vertexShader, shader.fragmentShader]) {
        const buried = text.split('\n').filter((line) =>
          /#\s*(ifdef|ifndef|if|elif|else|endif|define|undef)\b/.test(line)
          && !/^\s*#/.test(line)
          && !/^\s*\/\//.test(line));
        expect(buried).toEqual([]);
      }
    }
  });

  it('compiles the deck\'s block out of a ground that carries the cloud field', () => {
    // A ground with CLOUD_FIELD (and never CLOUD_DECK) knows it is not the
    // deck: DECK_ON is a constant false there, so the deck's block — its detail
    // tap on uCloudDetail, an active sampler on every ground otherwise — is
    // dead code the compiler drops.
    const text = compile(augmented('earth')).fragmentShader;
    const ground = resolveDefine(text, 'CLOUD_FIELD', true);
    const macros = ground.slice(ground.indexOf('#ifdef CLOUD_DECK'), ground.indexOf('uniform vec3 uNightColor;'));
    expect(macros).toContain('#else\n#define DECK_ON false\n#define DECK_OFF true\n#define GROUND_ON(x) (x)\n#endif');
    expect(macros).not.toContain('uCloudDeck > 0.0');
    // The tap sits under that condition.
    const block = ground.slice(ground.indexOf('if (DECK_ON) {'), ground.indexOf('textureGrad(uCloudDetail'));
    expect(block.length).toBeGreaterThan(0);
    expect(ground.indexOf('if (DECK_ON) {')).toBeLessThan(ground.indexOf('textureGrad(uCloudDetail'));
    // ...while the deck itself, with CLOUD_DECK, still reads it.
    const deck = resolveDefine(text, 'CLOUD_FIELD', true);
    expect(deck).toContain('#ifdef CLOUD_DECK\n#define DECK_ON true');
  });

  it('is the text it was with the cloud field\'s define off, after the preprocessor', () => {
    // CLOUD_FIELD (world/cloudField, the deck's 1.2 km field) is a compile-time
    // define on the planetarium's deck alone, off under `?cloudtiles=0`. Every
    // line it adds is a whole line inside its own conditional, and each of its
    // two chunks opens with its own newline so its directive starts a line
    // wherever it is spliced: with the define off, a program is the program
    // from before the field existed with one blank line where each chunk sits,
    // and nothing else.
    for (const archetype of ['earth', 'cloud'] as SurfaceArchetype[]) {
      const shader = compile(augmented(archetype));
      const off = resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader), 'CLOUD_FIELD', false), 'SEA_AXIS', false),
        'HAZE_CACHE', false);
      expect(off).not.toMatch(/CLOUD_FIELD|cloudField|uCloudPage/);
      expect(hash(off), archetype).toBe(import.meta.env.DEV ? FIELD_OFF_DEV_FRAGMENT_HASH : FIELD_OFF_PROD_FRAGMENT_HASH);
      // The blank lines are all of it: each chunk read as its one newline is
      // the same text...
      expect(resolveDefine(resolveDefine(resolveDefine(withoutBodyScale(shader.fragmentShader).replace(CLOUD_FIELD_DECLS, '\n').replace(CLOUD_FIELD_MIX, '\n'),
        'CLOUD_FIELD', false), 'SEA_AXIS', false), 'HAZE_CACHE', false), archetype).toBe(off);
      // ...and with both chunks gone, newlines and all, the shipped text is
      // the one production compiled before the field reached it — once the
      // single-Mie colour, which came after, is resolved off as well.
      if (!import.meta.env.DEV) {
        const without = resolveDefine(resolveDefine(resolveDefine(resolveDefine(
          withoutBodyScale(shader.fragmentShader).replace(CLOUD_FIELD_DECLS, '').replace(CLOUD_FIELD_MIX, ''),
          'CLOUD_FIELD', false), 'MIE_EXACT', false), 'SEA_AXIS', false), 'HAZE_CACHE', false);
        expect(hash(without), archetype).toBe(PRE_FIELD_PROD_FRAGMENT_HASH);
      }
      expect(shader.vertexShader).not.toContain('CLOUD_FIELD');
    }
    // ...and no material carries the define unless the session has the field.
    expect(augmented('cloud').defines?.CLOUD_FIELD).toBeUndefined();
  });

  it('folds to the production text by deleting the switch guards, and nothing else', () => {
    // A production build carries neither the switch uniforms nor the guard
    // each cheap path sits behind: `import.meta.env.DEV ? both : cheap` folds
    // to the cheap reading. So the shipped text is this text with three
    // declarations and three guard prefixes deleted — and this pins that it
    // is EXACTLY that, by hashing the deletion against the hash the same
    // test records when it runs as a production build:
    //   NODE_ENV=production npx vitest run --mode production src/planetarium/world/aerialPerspective.test.ts
    // A guard written in any other shape, or a cheap path that is not its
    // switch-ON reading, moves one of the two hashes and not the other.
    const shader = compile(augmented('earth'));
    // The cloud field ships as it is drawn; its diagnostics are development
    // text with no production reading, so the shipped text is the text with
    // those four pieces deleted.
    for (const chunk of [CLOUD_FIELD_DECLS, CLOUD_FIELD_MIX]) expect(shader.fragmentShader.split(chunk)).toHaveLength(2);
    if (import.meta.env.DEV) {
      for (const piece of Object.values(CLOUD_FIELD_DIAGNOSTICS)) {
        expect(piece.length).toBeGreaterThan(0);
        expect(shader.fragmentShader.split(piece)).toHaveLength(2);
      }
    } else {
      expect(Object.values(CLOUD_FIELD_DIAGNOSTICS)).toEqual(['', '', '', '']);
    }
    const folded = shader.fragmentShader
      // The haze cache's development probes and readout have no production
      // reading: the shipped text is its read alone.
      .replace(hazeSurfaceDeclsGlsl(true), hazeSurfaceDeclsGlsl(false))
      .replace(HAZE_DIAG_GLSL, '')
      .replace(CLOUD_FIELD_DIAGNOSTICS.uniform, '')
      .replace(CLOUD_FIELD_DIAGNOSTICS.functions, '')
      .replace(CLOUD_FIELD_DIAGNOSTICS.probe, '')
      .replace(CLOUD_FIELD_DIAGNOSTICS.paint, '')
      .replace('uniform float uPerfCloudTaps;\nuniform float uPerfCloudClear;\nuniform float uPerfGlintGate;'
        + '\nuniform float uPerfCloudNoiseFrame;'
        + '\nuniform float uProbeCloudSmooth;\nuniform float uProbeCloudDetail;'
        + '\nuniform float uProbeCloudRelief;\nuniform float uProbeCloudAir;'
        + '\nuniform float uGlintCap;\nuniform float uGlintKeep;'
        + '\nuniform float uBeamKnee;\nuniform float uBeamCap;'
        + '\nuniform vec3 uSeaColour;\nuniform float uSeaSky;', '')
      // The sky reflection's scale is a DEV knob at one, not in the text at all.
      .replace(/ \* uSeaSky/g, '')
      // The water colour the sea is drawn in reads as its constant.
      .replace(/uSeaColour/g, `vec3(${SEA_WATER_COLOUR.map((v) => v.toFixed(5)).join(', ')})`)
      // The cloud shadow's knobs read as the constants they default to, and
      // the penumbra's as no factor at all.
      .replace('uniform float uCloudShadowDepth;\nuniform float uCloudShadowAir;\nuniform float uCloudShadowPenumbra;\n'
        + 'uniform float uCloudShadowGamma;\nuniform float uCloudShadowSkyFill;\n', '')
      // The cloud light's knobs are constants there, and so is the ground's
      // sky fill under a shade, with its knob's zero test gone.
      .replace('\n#ifdef CLOUD_LIGHT\nuniform float uCloudLightWrap;\nuniform float uCloudLightSky;\n#endif\n', '')
      .replace(/uCloudShadowSkyFill > 0\.0 && /g, '')
      .replace(/uCloudShadowSkyFill/g, CLOUD_SHADOW_SKY_FILL.toFixed(4))
      .replace(/uCloudLightWrap/g, CLOUD_LIGHT_WRAP.toFixed(4))
      .replace(/uCloudLightSky/g, CLOUD_LIGHT_SKY.toFixed(4))
      .replace(/uCloudShadowPenumbra \* /g, '')
      .replace(/uCloudShadowDepth/g, CLOUD_SHADOW_DEPTH.toFixed(4))
      .replace(/uCloudShadowAir/g, CLOUD_SHADOW_AIR.toFixed(4))
      .replace(/uCloudShadowGamma/g, CLOUD_SHADOW_GAMMA.toFixed(4))
      .replace(/uPerfCloudTaps < 0\.5 \|\| /g, '')
      .replace(/uPerfCloudClear > 0\.5 && /g, '')
      .replace(/uPerfGlintGate < 0\.5 \|\| /g, '')
      // The detail's old world frame is a control arm with no cheap reading:
      // the production text is the text without it.
      .replace('  if (uPerfCloudNoiseFrame < 0.5) {\n    dir = normalize(vAirFrag);\n    ddx = dFdx(dir);\n'
        + '    ddy = dFdy(dir);\n  }\n', '')
      // The deck's cost probes have no cheap reading at all: the production
      // text is the text without them.
      .replace(/uProbeCloudSmooth < 0\.5 && /g, '')
      .replace('\tif (uProbeCloudRelief < 0.5 || DECK_OFF) {\n', '')
      .replace('\t} // cloud relief probe\n', '')
      .replace('uProbeCloudDetail > 0.5 ? 0.0 : ', '')
      .replace(' && (uProbeCloudAir < 0.5 || DECK_OFF)', '')
      // A DEV deck can be drawn through the ground's program (`cloud-program`
      // off) and keeps three's relief frame there; production's deck always
      // has its own program, so its ground program has no such line.
      .replace('\tif ( DECK_ON ) reliefFrame = tbn;\n', '')
      // The glint's tuning uniforms: the cap reads as the constant it
      // defaults to, and the scale, a DEV A/B knob at one, is
      // not in the text at all.
      .replace(/uGlintCap/g, OCEAN_GLINT_CAP.toFixed(2))
      // The beam's shoulder reads as its two constants.
      .replace(/uBeamKnee/g, OCEAN_BEAM_KNEE.toFixed(2))
      .replace(/uBeamCap/g, OCEAN_BEAM_CAP.toFixed(2))
      .replace(/ \* uGlintKeep/g, '');
    expect(folded).not.toMatch(/uPerf|uProbe|uGlint|uSeaColour|uSeaSky|uCloudShadow(Depth|Air|Penumbra|Gamma)|uCloudLight|uCloudShadowSkyFill|uCloudGroundFill|uCloudFieldDiag|uHazeProbe|uHazeDiag|hazeReason/);
    expect(hash(import.meta.env.DEV ? folded : shader.fragmentShader)).toBe(PROD_FRAGMENT_HASH);
    const night = import.meta.env.DEV
      ? earthNightFragmentShader
        .replace('uniform float uPerfNightEarly;', '')
        .replace(
          'if (uPerfNightEarly > 0.5) { if (nightMix == 0.0) { gl_FragColor = vec4(0.0); return; } }',
          'if (nightMix == 0.0) { gl_FragColor = vec4(0.0); return; }',
        )
      : earthNightFragmentShader;
    expect(night).not.toMatch(/uPerf/);
    expect(hash(night)).toBe(PROD_NIGHT_FRAGMENT_HASH);
  });

  it('reuses the tables\' own lookup GLSL rather than a second transcription', () => {
    const shader = compile(augmented('earth'));
    expect(shader.fragmentShader).toContain(ATMOSPHERE_LOOKUP_BODY_GLSL);
    expect(shader.fragmentShader).toContain(AERIAL_PERSPECTIVE_GLSL);
    // And it takes the body, not the header: three writes its own precision
    // block and <common> defines PI, so the standalone form would redefine both
    // in the middle of a shader.
    expect(ATMOSPHERE_LOOKUP_GLSL).toContain(ATMOSPHERE_LOOKUP_BODY_GLSL);
    expect(ATMOSPHERE_LOOKUP_BODY_GLSL).not.toContain('#define PI');
    expect(ATMOSPHERE_LOOKUP_BODY_GLSL).not.toContain('precision highp');
    expect(shader.fragmentShader).not.toContain('#define PI');
  });

  it('leaves no sampler for the renderer to fill, on a body with no air at all', () => {
    const fx = augmentSurfaceMaterial(new THREE.MeshStandardMaterial(), 'airless');
    expect(fx.air.uAirDensity.value).toBe(0);
    // 1x1 stand-ins, and a Data3DTexture in particular: there is no other 3D
    // texture in the app, so an unbound sampler3D would be the first place a
    // driver had to invent one.
    const scattering = fx.air.uScattering.value as THREE.Data3DTexture;
    expect(scattering).toBeInstanceOf(THREE.Data3DTexture);
    expect(scattering.image.width).toBe(1);
    expect(scattering.image.height).toBe(1);
    expect(scattering.image.depth).toBe(1);
    expect(scattering.magFilter).toBe(THREE.LinearFilter);
    // The single-Mie colour table's sampler takes the same stand-in.
    expect(fx.air.uMieColour.value).toBe(scattering);
    expect(fx.air.uTransmittance.value).toBeInstanceOf(THREE.DataTexture);
    expect(fx.air.uIrradiance.value).toBeInstanceOf(THREE.DataTexture);
    // Every one of them reaches the shader.
    const uniforms = compile(augmented('airless')).uniforms;
    for (const key of Object.keys(fx.air)) expect(uniforms[key], key).toBeDefined();
  });

  it('lets go of a body\'s tables when the tier does', () => {
    const fx = augmentSurfaceMaterial(new THREE.MeshStandardMaterial(), 'earth');
    const tables = fakeTables('Earth');
    bindSurfaceAir(fx.air, tables, 4.2635e-5, 0.97);
    expect(fx.air.uScattering.value).toBe(tables.scattering);
    expect(fx.air.uMieColour.value).toBe(tables.mieColour);
    expect(fx.air.uSolarIrradiance.value).toBeCloseTo(0.97, 12);
    // A lost context frees the tables' textures; a sampler still pointed at one
    // is a bind of a dead name every frame until the re-bake lands.
    clearSurfaceAir(fx.air);
    expect(fx.air.uAirDensity.value).toBe(0);
    expect(fx.air.uScattering.value).not.toBe(tables.scattering);
    expect(fx.air.uMieColour.value).not.toBe(tables.mieColour);
    expect(fx.air.uMieColour.value).toBe(fx.air.uScattering.value);
    expect(fx.air.uTransmittance.value).not.toBe(tables.transmittance);
  });
});

describe('the layer rule', () => {
  // Every layer that draws over a body's surface, and what the air does to it.
  // A multiplicative layer is seen THROUGH the air and has the air's own light
  // in front of it; an additive layer is only seen through it, because whatever
  // it sits on has already added that light.
  const LAYERS: {
    name: string;
    blend: 'multiplicative' | 'additive';
    glsl: () => string;
  }[] = [
    { name: 'globe and its sectors', blend: 'multiplicative', glsl: () => compile(augmented('earth')).fragmentShader },
    { name: 'cloud deck', blend: 'multiplicative', glsl: () => compile(augmented('cloud')).fragmentShader },
    { name: 'night lights', blend: 'additive', glsl: () => earthNightFragmentShader },
  ];

  for (const layer of LAYERS) {
    it(`${layer.name} (${layer.blend}) applies the rule`, () => {
      const glsl = layer.glsl();
      expect(glsl).toContain('aerialTransmittance(uTransmittance');
      if (layer.blend === 'multiplicative') {
        expect(glsl).toContain('aerialInscatter(uScattering');
      } else {
        expect(glsl).not.toContain('aerialInscatter(uScattering');
      }
    });
  }

  it('applies color * T + S exactly once, scaled into the scene\'s own light', () => {
    // The text the driver compiles with the haze cache's define off; the
    // cache's own path is pinned in the test after this one.
    const glsl = resolveDefine(compile(augmented('earth')).fragmentShader, 'HAZE_CACHE', false);
    expect(glsl).toMatch(
      /vec3 airS = aerialInscatter\(uScattering, seg, airT\)\s*\n\s*\* uAirlightScale \* \(uSolarIrradiance \* sunVisible\);/,
    );
    // Applied once, behind the fade that brings the haze in when the tables
    // bind and the body's own grade on a direct view (SURFACE_HAZE_CLEAR_VIEW).
    expect(glsl).toContain('float airWeight = uAirBlend * aerialHazeWeight(seg, uSurfaceHaze);');
    expect(glsl).toContain('outgoingLight = mix(outgoingLight, outgoingLight * airT + airS, airWeight);');
    // Two in-scatter lookups, and they are the two SOURCES — one traversal,
    // the Sun's angles and the Moon's. A third would be a second traversal.
    expect(glsl.match(/aerialInscatter\(uScattering/g)).toHaveLength(2);
    expect(glsl).toContain('aerialForLight(seg, normalize(uMoonDirWorld))');
  });

  it('grades the ground\'s albedo by the body\'s look, and never the deck\'s', () => {
    // The contrast grade (world/surfaceLook.ts) in the one text: a uniform
    // branch that returns the albedo untouched at a gain of 1, the gain in
    // log luminance about the pivot otherwise, and applied to the ground's
    // sample alone — the deck shares the globe's air block.
    // The harness's template carries no map chunk, so this one does: the
    // grade is applied inside three's <map_fragment>.
    const withMap = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <opaque_fragment>\n}',
    };
    const earthMat = augmented('earth');
    (earthMat.onBeforeCompile as (shader: typeof withMap) => void)(withMap);
    const glsl = withMap.fragmentShader;
    expect(glsl).toContain('uniform vec2 uAlbedoContrast;');
    expect(glsl).toContain('if ( uAlbedoContrast.x == 1.0 ) return albedo;');
    expect(glsl).toContain('return albedo * pow( luminance / uAlbedoContrast.y, uAlbedoContrast.x - 1.0 );');
    // On the map's sample, before the material's colour (the albedo grade
    // times a moon's eclipse shade) multiplies it, so a gain under 1 cannot
    // lift an eclipse.
    expect(glsl).toMatch(/if \( DECK_OFF \) sampledDiffuseColor\.rgb = albedoContrast\( sampledDiffuseColor\.rgb \);\s*\n\s*diffuseColor \*= sampledDiffuseColor;/);
    expect(glsl.match(/albedoContrast\(/g)).toHaveLength(2); // the definition and the one call
    // A fresh block is the map as it is. A body the look table names is seated
    // at augment time, and again whenever the mode seats it — which is how a
    // switch moved live reaches the next draw.
    expect((createSurfaceAirFx().uAlbedoContrast.value as THREE.Vector2).toArray()).toEqual([1, DEFAULT_ALBEDO_PIVOT]);
    const mars = new THREE.MeshStandardMaterial();
    const fx = augmentSurfaceMaterial(mars, 'rocky', undefined, 0, undefined, undefined, 'Mars');
    expect((fx.air.uAlbedoContrast.value as THREE.Vector2).toArray()).toEqual([1, DEFAULT_ALBEDO_PIVOT]);
    try {
      setSurfaceLookOverride('Mars', { contrast: 1.5 });
      seatSurfaceLook(fx.air, 'Mars');
      expect((fx.air.uAlbedoContrast.value as THREE.Vector2).toArray()).toEqual([1.5, DEFAULT_ALBEDO_PIVOT]);
      // A body with no look is left at the map, whatever is seated.
      const moon = createSurfaceAirFx();
      seatSurfaceLook(moon, 'Moon');
      expect((moon.uAlbedoContrast.value as THREE.Vector2).x).toBe(1);
    } finally {
      resetSurfaceLookForTests();
    }
  });

  it('seats a moon\'s grade when its surface is built, and a link\'s in place of it', () => {
    // A moon's air block is written once, at the build (PlanetFactory passes
    // the moon's name as the seed); nothing re-seats it per frame, so a link
    // read at boot is what reaches it.
    const titan = () => augmentSurfaceMaterial(new THREE.MeshStandardMaterial(), 'icy', undefined, 0, undefined, undefined, 'Titan');
    expect((titan().air.uAlbedoContrast.value as THREE.Vector2).toArray())
      .toEqual([SURFACE_LOOK.Titan.contrast, SURFACE_LOOK.Titan.contrastPivot]);
    try {
      resetSurfaceLookForTests('?titancontrast=0.7');
      expect((titan().air.uAlbedoContrast.value as THREE.Vector2).toArray())
        .toEqual([0.7, SURFACE_LOOK.Titan.contrastPivot]);
    } finally {
      resetSurfaceLookForTests();
    }
  });

  it('leaves the shell out of it: its radiance IS the whole sky segment', () => {
    // The shell draws only rays that miss every surface, so there is nothing in
    // front of it to attenuate and nothing behind it to add to.
    const shell = createAtmosphereShellMaterial({
      planetRadius: 4.2635e-5, body: 'Earth', sizes: ATMOSPHERE_TABLE_SIZES_FULL,
    });
    expect(shell.fragmentShader).not.toContain('aerialTransmittance(');
    expect(shell.fragmentShader).not.toContain('aerialInscatter(');
    expect(shell.fragmentShader).not.toContain(AERIAL_PERSPECTIVE_GLSL);
  });
});

describe('the grade on a direct view', () => {
  // How much of the haze a surface shows is the body's own pair of numbers:
  // one where the line of sight stands on the ground, one where it grazes it.
  // A grade on the surface alone: the shell never reads it.
  it('is one weight, derived once in the shared text', () => {
    expect(AERIAL_PERSPECTIVE_GLSL.match(/float aerialHazeWeight\(AerialSegment seg, vec3 strength\)/g))
      .toHaveLength(1);
    // Against the radial normal at the segment's END: the ground, the deck and
    // the lights must agree about one column, and only the geometry is common.
    expect(AERIAL_PERSPECTIVE_GLSL).toContain('vec3 up = normalize(seg.origin + seg.view * seg.d);');
    expect(AERIAL_PERSPECTIVE_GLSL).toContain('float graded = mix(strength.x, strength.y, grazing * grazing);');
    // Back up to the whole column in the last stretch before the limb.
    expect(AERIAL_PERSPECTIVE_GLSL).toContain('return mix(graded, 1.0, smoothstep(strength.z, 1.0, grazing));');
  });

  it('reaches every layer over the surface, and the shell not at all', () => {
    const weight = 'float airWeight = uAirBlend * aerialHazeWeight(seg, uSurfaceHaze);';
    for (const archetype of ['earth', 'cloud'] as const) {
      expect(compile(augmented(archetype)).fragmentShader).toContain(weight);
    }
    // The additive lights take the same weight on their transmittance alone.
    expect(earthNightFragmentShader).toContain(weight);
    expect(earthNightFragmentShader)
      .toContain('lit *= mix(vec3(1.0), aerialTransmittance(uTransmittance, seg), airWeight);');
    const shell = createAtmosphereShellMaterial({
      planetRadius: 4.2635e-5, body: 'Earth', sizes: ATMOSPHERE_TABLE_SIZES_FULL,
    });
    expect(shell.fragmentShader).not.toContain('aerialHazeWeight(');
    expect(shell.fragmentShader).not.toContain('uSurfaceHaze');
  });

  it('stands on the shaded point: the segment\'s end is where the angle is taken', () => {
    // The weight reads the radial normal at origin + view * d. That is the
    // point only because the segment keeps its END where the caller put it
    // whatever it does to its start: outside the air the origin moves to the
    // entry point and d shortens by the same length; inside it neither moves.
    const params = atmosphereParams('Earth');
    const end = (seg: ReturnType<typeof aerialSegmentRay>) =>
      seg.origin.map((o, i) => o + seg.view[i] * seg.d);
    const ground: [number, number, number] = [Math.cos(0.3), Math.sin(0.3), 0];
    const fromSpace = aerialSegmentRay(params, [8, 0, 0], ground, [1, 0, 0]);
    expect(fromSpace.valid).toBe(true);
    expect(fromSpace.d).toBeLessThan(8);          // it starts at the entry point...
    end(fromSpace).forEach((v, i) => expect(v).toBeCloseTo(ground[i], 9)); // ...and ends on the ground
    const fromInside = aerialSegmentRay(params, [1.005, 0, 0], ground, [1, 0, 0]);
    expect(fromInside.valid).toBe(true);
    end(fromInside).forEach((v, i) => expect(v).toBeCloseTo(ground[i], 9));
  });

  it('is the body\'s own number once its tables bind, and the physics before', () => {
    // A grade is for a body that has tables to grade: a key that names no
    // atmosphere would read as 1 and nobody would know.
    for (const body of Object.keys(SURFACE_HAZE_CLEAR_VIEW)) {
      expect(ATMOSPHERE_SPECS[body]).toBeDefined();
    }
    // The rim end grades only a body the clear view names.
    expect(Object.keys(SURFACE_HAZE_RIM)).toEqual(Object.keys(SURFACE_HAZE_CLEAR_VIEW));
    const air = createSurfaceAirFx();
    const grade = air.uSurfaceHaze.value as THREE.Vector3;
    const pair = (): number[] => [grade.x, grade.y];
    expect(pair()).toEqual([1, 1]);
    bindSurfaceAir(air, fakeTables('Earth'), 4.2635e-5, 1);
    expect(SURFACE_HAZE_CLEAR_VIEW.Earth).toBeGreaterThan(0);
    // The grazing end stays above the view straight down, and under the physics.
    expect(SURFACE_HAZE_RIM.Earth).toBeGreaterThan(SURFACE_HAZE_CLEAR_VIEW.Earth);
    expect(SURFACE_HAZE_RIM.Earth).toBeLessThanOrEqual(1);
    // The same object the materials hold, written in place.
    expect(air.uSurfaceHaze.value).toBe(grade);
    expect(pair()).toEqual([SURFACE_HAZE_CLEAR_VIEW.Earth, SURFACE_HAZE_RIM.Earth]);
    // The seal starts inside the last stretch before the limb, and only a graded body has one.
    expect(Object.keys(SURFACE_HAZE_LIMB_SEAL)).toEqual(Object.keys(SURFACE_HAZE_RIM));
    expect(grade.z).toBe(SURFACE_HAZE_LIMB_SEAL.Earth);
    expect(grade.z).toBeGreaterThan(0.5);
    expect(grade.z).toBeLessThan(1);
    // Mars keeps its physics: a dusty haze is the look of that planet.
    bindSurfaceAir(air, fakeTables('Mars'), 2.2e-5, 1);
    expect(pair()).toEqual([1, 1]);
    // A body with no grade never reads its seal as anything but a blend from 1 to 1, with two distinct edges.
    expect(grade.z).toBeLessThan(1);
    // Unless its look says otherwise (world/surfaceLook.ts: the `?marshaze=`
    // link, or the DEV pin), which stands between the DEV pin on every body
    // and this file's table.
    try {
      setSurfaceLookOverride('Mars', { haze: 0.5 });
      bindSurfaceAir(air, fakeTables('Mars'), 2.2e-5, 1);
      expect(pair()).toEqual([0.5, 1]);
    } finally {
      resetSurfaceLookForTests();
    }
    bindSurfaceAir(air, fakeTables('Mars'), 2.2e-5, 1);
    expect(pair()).toEqual([1, 1]);
    // A body with no grade never reads its seal as anything but a blend from 1 to 1, with two distinct edges.
    expect(grade.z).toBeLessThan(1);
    // Its own uniform, apart from the loading fade the shell's crossfade reads.
    expect(air.uAirBlend.value).toBe(0);
  });

  it('is one object for the ground, the deck and the lights', () => {
    const air = createSurfaceAirFx();
    const night = createEarthNightShellMaterial(null, air);
    expect(night.uniforms.uSurfaceHaze).toBe(air.uSurfaceHaze);
    expect(night.uniforms.uAirBlend).toBe(air.uAirBlend);
  });
});

describe('the eclipse on the ground and on the air', () => {
  it('dims both by one number, traced once', () => {
    // As the program compiles: the body scale's define on (its #else holds the
    // text from before it, a second spelling of the same one trace).
    const glsl = resolveDefine(compile(augmented('earth')).fragmentShader, 'BODY_SCALE', true);
    // One accumulation over the casters...
    expect(glsl).toContain('sunVisible *= 1.0 - occ * dayFactor;');
    expect(glsl.match(/moonShadowOcclusion\(uMoonShadow\[i\]/g)).toHaveLength(1);
    // ...applied to the light leaving the surface AND to the light the air in
    // front of it sends. Two expressions of one eclipse drift apart, and the way
    // that shows is a spot on the haze beside the spot on the ground.
    expect(glsl).toContain('outgoingLight *= sunVisible;');
    expect(glsl).toContain('uSolarIrradiance * sunVisible');
  });

  it('lets a moon whose umbra only reaches near perigee be a caster at all', () => {
    // A caster's umbra reaches the surface when the moon is wider than the
    // shadow cone has converged over the distance it stands off — radius >
    // distance x the Sun's angular radius there. Earth's Moon fails that at its
    // MEAN distance and passes it well before perigee, which is what a total
    // solar eclipse IS. So the candidate set tests the umbra at a perigee
    // margin below the mean (world/moonShadowCasters.ts, CASTER_PERIGEE_MARGIN)
    // rather than at the mean itself, or the one eclipse anybody would go and
    // look at casts no shadow on the ground and none on the air in front of it.
    const sunAngularRadius = (695_700 / KM_PER_AU) / 1.0149;   // Earth in early August
    const moon = MOONS.find((m) => m.name === 'Moon')!;
    const reachLimitKm = (moon.radiusAU / sunAngularRadius) * KM_PER_AU;
    expect(reachLimitKm).toBeLessThan(384_400);      // not at the mean distance
    expect(reachLimitKm).toBeGreaterThan(356_500);   // comfortably so at perigee
    expect(reachLimitKm).toBeGreaterThan(384_400 * CASTER_PERIGEE_MARGIN); // and inside the margin
    const mode = src('../PlanetariumMode.ts');
    const casterBlock = mode.slice(
      mode.indexOf('casterCache = {'),
      mode.indexOf('this.moonShadowCasterCache.set'),
    );
    expect(casterBlock).not.toBe('');
    expect(casterBlock).toContain('selectMoonShadowCasters(');
    expect(casterBlock).not.toMatch(/\.filter\(/);
    // And the live per-frame check, which is what actually admits one, still
    // measures the distance the moon is at right now.
    expect(mode).toContain('&& umbraReachesSurface(m.data.radiusAU, offset.length(), sunTanAtParent)');
  });

  it('gives the cloud deck the casters it never had, in the body\'s frame', () => {
    const factory = src('../PlanetFactory.ts');
    // The deck shares the globe's fx — the same caster values, not a second set.
    expect(factory).toContain("augmentSurfaceMaterial(cloudMat, 'cloud', ringShadow, sunTan, fx);");
    // Its mesh carries a drift of its own on top of the body's spin, and the
    // shading has to be told, or the spot lands at a longitude of its own.
    expect(src('../PlanetariumMode.ts')).toContain('cloudArgs.uFrameSpin.value = cloudDrift;');
    const glsl = compile(augmented('cloud')).vertexShader;
    expect(glsl).toContain('if (uFrameSpin == 0.0) {');
    expect(glsl).toContain('vObjPos = position;');
  });
});

describe('the cloud deck', () => {
  it('is not premultiplied, and the composite is why', () => {
    // a(T_c C + S_c) + (1-a)(T_g G + S_g): the airlight is counted exactly once
    // per pixel, with the short path on the fraction that stops at the deck and
    // the full path on the fraction that reaches the ground. Premultiply the
    // alpha and the in-scatter is silently scaled by the cloud fraction.
    expect(new THREE.MeshStandardMaterial().premultipliedAlpha).toBe(false);
    const factory = src('../PlanetFactory.ts');
    const cloudBlock = factory.slice(
      factory.indexOf('const cloudMat = new THREE.MeshStandardMaterial({'),
      factory.indexOf('cloudsMesh = new THREE.Mesh(cloudGeo, cloudMat);'),
    );
    expect(cloudBlock).not.toBe('');
    expect(cloudBlock).not.toContain('premultipliedAlpha');
    // ...and its alpha is the coverage its own map states, not a flat fraction:
    // a constant here dims clear sky by it everywhere and caps the thickest
    // cloud at it, which is the wash the deck used to be.
    expect(cloudBlock).toContain('opacity: 1,');
    expect(cloudBlock).not.toMatch(/opacity: 0\.\d/);
    // And the deck carries none of the ground's own night terms: the globe
    // shows through it, so a second starlight floor or limb darkening there
    // would count the same thing twice.
    const surface = src('./surfaceShading.ts');
    expect(surface).toMatch(/cloud:\s*\{ color: 0x000000, strength: 0\.0/);
    expect(surface).toMatch(/cloud:\s*0\.0,/);
  });
});

describe('the segment, against the reference integral', () => {
  // aerialSegment is the third transcription of the entry-point shift and the
  // only one that also carries a LENGTH: the tables hold whole paths from a
  // point to the far boundary, so a segment is a difference of two of them and
  // its length is the only thing that says which difference. A sha of the
  // injected text catches an edit; it does not catch a WRONG edit, and neither
  // does a re-recorded capture. This does: the mirror's coordinates are fed to
  // the module's own reference integral and held against a brute-force
  // integration along the SAME segment in 3D, which shares no geometry code
  // with it at all.
  const params = atmosphereParams('Earth');
  type Point = readonly [number, number, number];

  /** Optical depth along the straight line from `camera` to `point`, summed in
   *  3D and truncated at the modelled top exactly as the model is. Nothing here
   *  knows about entry points, mu, or the folded axis. */
  function opticalDepthAlongLine(camera: Point, point: Point, samples = 200000): RGB {
    const step: Point = [point[0] - camera[0], point[1] - camera[1], point[2] - camera[2]];
    const length = Math.hypot(step[0], step[1], step[2]);
    let rayleigh = 0;
    let mie = 0;
    let ozone = 0;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const radius = Math.hypot(
        camera[0] + step[0] * t, camera[1] + step[1] * t, camera[2] + step[2] * t,
      );
      if (radius > params.topRadius) continue;   // above the model there is no air
      const altitude = radius - params.bottomRadius;
      const weight = i === 0 || i === samples ? 0.5 : 1;
      rayleigh += profileDensity(params.rayleighDensity, altitude) * weight;
      mie += profileDensity(params.mieDensity, altitude) * weight;
      ozone += profileDensity(params.absorptionDensity, altitude) * weight;
    }
    const dx = length / samples;
    return [0, 1, 2].map((c) => dx * (
      params.rayleighScattering[c] * rayleigh
      + params.mieExtinction[c] * mie
      + params.absorptionExtinction[c] * ozone
    )) as unknown as RGB;
  }

  /** What the shader's coordinates say the segment's optical depth is. */
  function opticalDepthFromSegment(
    p: AtmosphereParams, camera: Point, point: Point,
  ): { tau: RGB; transmittance: RGB } {
    const seg = aerialSegmentRay(p, camera, point, [1, 0, 0]);
    expect(seg.valid).toBe(true);
    const transmittance = transmittanceOverSegment(p, seg.r, seg.mu, seg.d);
    return { tau: transmittance.map((t) => -Math.log(t)) as unknown as RGB, transmittance };
  }

  // Straight down at the ISS's altitude, and the same stand point looking along
  // the ground to a point 17.5 degrees away — the two poses the goldens capture
  // and the two regimes the segment has: one airmass and about twenty.
  const CAMERA: Point = [1.05, 0, 0];
  const OBLIQUE = (17.5 * Math.PI) / 180;
  const POSES: { name: string; point: Point }[] = [
    { name: 'nadir', point: [1, 0, 0] },
    { name: 'along the ground, 17.5 degrees away', point: [Math.cos(OBLIQUE), Math.sin(OBLIQUE), 0] },
  ];

  for (const pose of POSES) {
    it(`agrees with a 3D integration of the same line (${pose.name})`, () => {
      const mine = opticalDepthFromSegment(params, CAMERA, pose.point);
      const reference = opticalDepthAlongLine(CAMERA, pose.point);
      for (let c = 0; c < 3; c++) {
        expect(reference[c]).toBeGreaterThan(0.01);   // a pose with no air proves nothing
        expect(
          Math.abs(mine.tau[c] - reference[c]) / reference[c],
          `${pose.name} ${'rgb'[c]}: tau ${mine.tau[c]} vs ${reference[c]}`,
        ).toBeLessThan(0.05);
      }
    });
  }

  it('ends at the fragment, not at the ground under it', () => {
    // The segment is geometric, never a ray-vs-ground solve: a point held above
    // the surface has to come back with the shorter path, or every raised layer
    // is hazed as though it sat on the ground.
    const ground = opticalDepthFromSegment(params, CAMERA, [1, 0, 0]);
    const raised = opticalDepthFromSegment(params, CAMERA, [1.005, 0, 0]);
    for (let c = 0; c < 3; c++) expect(raised.tau[c]).toBeLessThan(ground.tau[c]);
  });

  it('returns nothing for a ray that never reaches the air', () => {
    // Both rejects, and neither may return a NaN: an invalid segment is how a
    // fragment outside the tables' domain gets no air rather than a speckle.
    const missesEntirely = aerialSegmentRay(params, [8, 0, 0], [8, 1, 0], [1, 0, 0]);
    expect(missesEntirely.valid).toBe(false);
    const zeroLength = aerialSegmentRay(params, [1.05, 0, 0], [1.05, 0, 0], [1, 0, 0]);
    expect(zeroLength.valid).toBe(false);
  });
});

describe('where the cloud deck looks its air up', () => {
  const params = atmosphereParams('Earth');
  const CAMERA = [1.05, 0, 0] as const;

  it('is a physical cloud top, not the mesh radius', () => {
    // 10 km up. The mesh is at 1.01 R because up close the deck owns the
    // silhouette, and 1.01 R is 64 km — above the whole air.
    const earthRadiusKm = PLANETS.find((p) => p.name === 'Earth')!.radiusKm;
    expect((AIR_LOOKUP_RADIUS.cloud - 1) * earthRadiusKm).toBeCloseTo(10, 9);
    expect((1.01 - 1) * earthRadiusKm).toBeGreaterThan(60);
    expect(AIR_LOOKUP_RADIUS.cloud).toBeLessThan(params.topRadius);
    expect(AIR_LOOKUP_RADIUS.cloud).toBeGreaterThan(params.bottomRadius);
    // Every other surface ends its segment at its own fragment.
    for (const archetype of ['airless', 'rocky', 'gas', 'icy', 'earth'] as const) {
      expect(AIR_LOOKUP_RADIUS[archetype], archetype).toBe(0);
    }
  });

  it('is the difference between no air at all and the haze band', () => {
    // The mesh radius makes `x T + S` a no-op, and the deck's own 0.35 alpha
    // then takes 35 % of the ground's airlight off every pixel it covers.
    const at = (radius: number, angleDeg: number): RGB => {
      const a = (angleDeg * Math.PI) / 180;
      const seg = aerialSegmentRay(
        params, CAMERA, [radius * Math.cos(a), radius * Math.sin(a), 0], [1, 0, 0],
      );
      expect(seg.valid).toBe(true);
      return transmittanceOverSegment(params, seg.r, seg.mu, seg.d);
    };
    // Straight down: the mesh sees no air; the cloud top sees about a quarter
    // of the ground's column.
    expect(at(1.01, 0)[2]).toBeGreaterThan(0.999);
    expect(at(AIR_LOOKUP_RADIUS.cloud, 0)[2]).toBeLessThan(0.94);
    // And along the ground, which is the band this exists for: the deck at its
    // mesh radius keeps essentially all its contrast where a photograph has
    // none left.
    expect(at(1.01, 17.5)[2]).toBeGreaterThan(0.99);
    expect(at(AIR_LOOKUP_RADIUS.cloud, 17.5)[2]).toBeLessThan(0.1);
  });

  it('substitutes the radius and leaves the direction alone', () => {
    const glsl = compile(augmented('cloud')).fragmentShader;
    expect(glsl).toContain('vec3 airEnd = uAirLookupRadius > 0.0');
    expect(glsl).toContain('? normalize(vAirFrag) * uAirLookupRadius');
    expect(glsl).toContain(': vAirFrag / uPlanetRadius;');
    // One text for every surface: the deck differs by the uniform's value only.
    expect(compile(augmented('earth')).fragmentShader).toBe(glsl);
    const uniforms = compile(augmented('cloud')).uniforms;
    expect(uniforms.uAirLookupRadius.value).toBe(AIR_LOOKUP_RADIUS.cloud);
    expect(compile(augmented('earth')).uniforms.uAirLookupRadius.value).toBe(0);
  });
});

describe('the night-lights shell', () => {
  it('reads the body\'s own air, through the same uniform objects', () => {
    // The shell is built by the factory the night SECTORS come out of, so the
    // air reaches every mesh that draws lights and not the shell alone.
    expect(src('../PlanetFactory.ts')).toContain(
      'createEarthNightShellMaterial(nightTex, fx.air)',
    );
    const nightMat = src('./earthNightMaterial.ts');
    expect(nightMat).toContain('...air,');
    // The standalone lookup form: a ShaderMaterial gets no <common> chunk, so
    // it needs the precision block and PI the surface hook must NOT repeat.
    expect(nightMat).toContain(
      'ATMOSPHERE_LOOKUP_GLSL + AERIAL_PERSPECTIVE_GLSL + earthNightFragmentShader',
    );
    expect(nightMat).toContain('atmosphereTableDefines(atmosphereSessionSizes())');
  });

  it('hands the air the same frame-free geometry the surfaces use', () => {
    for (const glsl of [earthNightVertexShader, compile(augmented('earth')).vertexShader]) {
      expect(glsl).toContain('vAirCam = cameraPosition - modelMatrix[3].xyz;');
      expect(glsl).toContain('vAirFrag = mat3(modelMatrix) * position;');
    }
  });

  it('projects the night tiles in the order three projects the ground under them', () => {
    // The tiles sit on the globe's surface and beat it by a few depth units
    // of polygon offset, so their position has to round exactly as the
    // ground's does: three's project_vertex order, the view transform first
    // and the projection on its result. Multiplying the matrices first rounds
    // differently, and at an oblique view the gap exceeded the offset: the
    // tiles' light failed the depth test in patches that moved from boot to
    // boot with the near plane.
    expect(earthNightVertexShader).toContain('vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);');
    expect(earthNightVertexShader).toContain('gl_Position = projectionMatrix * mvPosition;');
    expect(earthNightVertexShader).not.toContain('projectionMatrix * modelViewMatrix');
    expect(THREE.ShaderChunk.project_vertex).toContain('mvPosition = modelViewMatrix * mvPosition;');
    expect(THREE.ShaderChunk.project_vertex).toContain('gl_Position = projectionMatrix * mvPosition;');
  });

  it('is off, and unchanged, wherever there are no tables', () => {
    expect(earthNightFragmentShader).toContain('if (uAirDensity > 0.0) {');
    // The pre-air line, untouched: with the switch at 0 the fallback device
    // renders what it always did.
    expect(earthNightFragmentShader).toContain(
      `vec3 lit = nightColor.rgb * nightMix * 1.5 * ${EARTH_NIGHT_WARM_GLSL};`,
    );
  });

  it('looks its air up at the ground the lights are painted on', () => {
    // The mesh floats above the globe so it never z-fights it. At Earth's 8 km
    // Rayleigh scale height that clearance is more than half the column by
    // mass, so the segment's far end is substituted back down to the surface —
    // the same uniform the cloud deck moves the other way.
    expect(NIGHT_LIGHTS_AIR_LOOKUP_RADIUS).toBe(1);
    expect(earthNightFragmentShader).toContain(
      'normalize(vAirFrag) * uAirLookupRadius, normalize(sunDirection));',
    );
    expect(earthNightFragmentShader).toContain('uniform float uAirLookupRadius;');
    expect(src('./earthNightMaterial.ts')).toContain(
      'uAirLookupRadius: { value: NIGHT_LIGHTS_AIR_LOOKUP_RADIUS },',
    );
    // And the mesh really is off the ground, or none of this would matter.
    expect(src('../PlanetFactory.ts')).toContain('const EARTH_NIGHT_SHELL_SCALE = 1.001;');
  });

  it('is most of the air, which is why the substitution is worth making', () => {
    const params = atmosphereParams('Earth');
    const at = (radius: number, angleDeg: number): RGB => {
      const a = (angleDeg * Math.PI) / 180;
      const seg = aerialSegmentRay(
        params, [1.05, 0, 0], [radius * Math.cos(a), radius * Math.sin(a), 0], [1, 0, 0],
      );
      expect(seg.valid).toBe(true);
      return transmittanceOverSegment(params, seg.r, seg.mu, seg.d);
    };
    // Straight down the mesh's own radius keeps a fifth of the blue the ground
    // loses; along the ground, which is where a city at the limb is seen, it
    // keeps eight times as much light as the ground under it does.
    expect(at(1.001, 0)[2] / at(NIGHT_LIGHTS_AIR_LOOKUP_RADIUS, 0)[2]).toBeGreaterThan(1.15);
    expect(at(1.001, 17.5)[2] / at(NIGHT_LIGHTS_AIR_LOOKUP_RADIUS, 17.5)[2]).toBeGreaterThan(5);
  });
});

/**
 * Procedural ring systems. A flat disc with a 1024×1 radial gradient texture
 * (u = 0 inner edge … u = 1 outer edge) laid in the planet's equatorial plane,
 * so it inherits the planet group's pole orientation (Uranus's rings stand
 * near-vertical from its 98° tilt for free).
 *
 * Saturn is the showpiece, its band edges placed from the NSSDC's radii in km
 * (SATURN_RING_EDGES_KM). The others are faint and dark in reality — Uranus's
 * narrow charcoal ringlets, Jupiter's single dust ring, Neptune's tenuous
 * sheet — present for realism, not spectacle.
 */
import * as THREE from 'three';
import { applyTextureDefaults } from '../world/texturePolicy';
import { applyOrbitLineStencilStamp } from '../world/orbitLineStencil';

export type RingStyle = 'saturn' | 'uranus' | 'jupiter' | 'neptune';

export interface RingConfig {
  innerFactor: number; // inner radius ÷ planet radius
  outerFactor: number; // outer radius ÷ planet radius
  style: RingStyle;
}

export const RING_CONFIGS: Record<string, RingConfig> = {
  Saturn: { innerFactor: 1.24, outerFactor: 2.27, style: 'saturn' },
  Uranus: { innerFactor: 1.64, outerFactor: 2.01, style: 'uranus' },
  Jupiter: { innerFactor: 1.4, outerFactor: 1.81, style: 'jupiter' },
  Neptune: { innerFactor: 1.7, outerFactor: 2.54, style: 'neptune' },
};

/** Texels across the radial strip: x = 0 is the inner edge, STRIP_WIDTH the outer. */
export const STRIP_WIDTH = 1024;

/**
 * Saturn's ring edges in km from the planet's centre, transcribed from the
 * NSSDC Saturnian Rings Fact Sheet
 * (https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html, updated
 * 19 April 2022). The strip (RING_CONFIGS.Saturn, 1.24 to 2.27 radii) already
 * spans the C ring's inner edge to the A ring's outer edge; these place the
 * bands inside it, and the cast shadow on the globe (surfaceShading's
 * ringShadowOpacity) takes its landmarks from the same numbers.
 *
 * The sheet lists a gap narrower than 1000 km by its inner edge alone, so the
 * Encke Gap's width is ENCKE_GAP_WIDTH_KM below. The Keeler Gap (136,487 km,
 * 35 km wide) is narrower than one texel of the strip (60.6 km) and is not
 * painted.
 */
export const SATURN_RING_EDGES_KM = {
  /** Saturn's equatorial radius: the sheet's own reference, and planetData's. */
  equator: 60_268,
  cInner: 74_658,
  /** The C ring's outer edge, which is the B ring's inner edge. */
  cOuter: 91_975,
  /** The B ring's outer edge, which is the Cassini Division's inner edge. */
  bOuter: 117_507,
  /** The A ring's inner edge, which is the Cassini Division's outer edge. */
  aInner: 122_340,
  enckeInner: 133_410,
  aOuter: 136_780,
} as const;

/** The Encke Gap's width: 133,423 to 133,745 km in the PDS Rings Node's table
 *  (https://pds-rings.seti.org/saturn/saturn_tables.html, after French et al.
 *  2017), laid from the NSSDC inner edge. About five texels of the strip. */
export const ENCKE_GAP_WIDTH_KM = 133_745 - 133_423;

/** A radius in km from Saturn's centre as a position on its strip (t: 0 at
 *  the inner edge, 1 at the outer). */
export function saturnRingT(km: number): number {
  const { innerFactor, outerFactor } = RING_CONFIGS.Saturn;
  return (km / SATURN_RING_EDGES_KM.equator - innerFactor) / (outerFactor - innerFactor);
}

/** Saturn's band edges on the strip, from the table above. */
export const SATURN_RING_BANDS = {
  cOuter: saturnRingT(SATURN_RING_EDGES_KM.cOuter),
  bOuter: saturnRingT(SATURN_RING_EDGES_KM.bOuter),
  aInner: saturnRingT(SATURN_RING_EDGES_KM.aInner),
  enckeInner: saturnRingT(SATURN_RING_EDGES_KM.enckeInner),
  enckeOuter: saturnRingT(SATURN_RING_EDGES_KM.enckeInner + ENCKE_GAP_WIDTH_KM),
} as const;

/** Where the A ring's outer fade starts on the strip. The real edge is sharp
 *  (held by a resonance with Janus and Epimetheus) and the strip ends at it,
 *  so the fade is its last five texels, about 300 km: a soft pixel rather
 *  than a cut, and clear of the Encke Gap. */
export const SATURN_RING_OUTER_FADE_START = 0.995;

/** Where the C ring's inner fade ends on the strip: the C ring is faint and
 *  diffuse at its inner edge, which the D ring continues inside. */
export const SATURN_RING_INNER_FADE_END = 0.05;

/** Each band's opacity on Saturn's strip, 0..1, from the normal optical
 *  depths the NSSDC sheet lists (an opacity of 1 − e^−τ): the B ring at τ 0.4
 *  to 2.5 nearly solid, the A ring at 0.4 to 1.0 about two thirds, the C ring
 *  at 0.05 to 0.35 about a fifth, and the Cassini Division at 0 to 0.1 nearly
 *  clear. The C ring ramps from `cInner` at its inner edge to `cOuter` at the
 *  B ring. The Encke Gap is emptier than the Division. */
export const SATURN_BAND_ALPHA = {
  cInner: 0.15,
  cOuter: 0.25,
  b: 0.92,
  cassini: 0.08,
  a: 0.65,
  encke: 0.06,
} as const;

// Deterministic hash so the ring texture is identical every run.
function seededRand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// Brightest contribution of a set of narrow bands at the given position.
function bandPeak(t: number, bands: Array<[number, number, number]>): number {
  let a = 0;
  for (const [center, halfWidth, strength] of bands) {
    const d = Math.abs(t - center);
    if (d < halfWidth) a = Math.max(a, (1 - d / halfWidth) * strength);
  }
  return a;
}

// Paint one texel of the radial strip (x: 0…STRIP_WIDTH). Returns [r,g,b,a],
// each 0–255. t runs 0 at the inner edge to 1 at the outer edge. Exported so
// the band layout can be measured without a canvas.
export function paintRing(x: number, style: RingStyle): [number, number, number, number] {
  const t = x / STRIP_WIDTH;

  if (style === 'saturn') {
    // The band edges come from SATURN_RING_EDGES_KM, which the cast shadow's
    // ringShadowOpacity() in world/surfaceShading.ts reads too.
    const band = SATURN_RING_BANDS;
    const opacity = SATURN_BAND_ALPHA;
    let alpha: number;
    if (t < band.cOuter) {
      alpha = opacity.cInner + (opacity.cOuter - opacity.cInner) * (t / band.cOuter); // C ring (inner, faint)
    } else if (t < band.bOuter) {
      alpha = opacity.b; // B ring
    } else if (t < band.aInner) {
      alpha = opacity.cassini; // Cassini Division
    } else if (t > band.enckeInner && t < band.enckeOuter) {
      alpha = opacity.encke; // Encke Gap
    } else {
      alpha = opacity.a; // A ring
    }
    if (t < SATURN_RING_INNER_FADE_END) alpha *= t / SATURN_RING_INNER_FADE_END; // inner edge falloff
    if (t > SATURN_RING_OUTER_FADE_START) {
      alpha *= (1 - t) / (1 - SATURN_RING_OUTER_FADE_START); // outer edge falloff
    }

    const brightness = 200 + seededRand(x * 7.3) * 30; // warm ivory/tan
    let r = brightness;
    let g = brightness * 0.92;
    let b = brightness * 0.78;
    if (t < band.bOuter) {
      r *= 1.05; // C and B rings (the B ring brightest)
    } else if (t >= band.aInner) {
      r *= 0.88; // A ring (slightly dimmer, outer)
      g *= 0.85;
      b *= 0.82;
    }
    if (seededRand(x * 13.7) < 0.04) alpha *= 0.15; // fine structure
    return [r, g, b, alpha * 255];
  }

  if (style === 'uranus') {
    // A handful of narrow charcoal ringlets; the ε ring (outermost) is the
    // widest and brightest. Nearly black between them, and faint overall —
    // the Uranian rings are among the darkest surfaces in the solar system.
    const alpha = bandPeak(t, [
      [0.18, 0.012, 0.3],
      [0.34, 0.01, 0.27],
      [0.5, 0.012, 0.3],
      [0.66, 0.014, 0.34],
      [0.81, 0.016, 0.38],
      [0.96, 0.035, 0.56], // ε ring
    ]);
    const v = 60 + seededRand(x * 5.1) * 24; // dusty charcoal, faintly warm
    return [v * 1.04, v * 0.97, v * 0.86, alpha * 255];
  }

  if (style === 'jupiter') {
    // One faint reddish dust ring, brightest at the outer (main) edge with a
    // tenuous halo falling away inward.
    let a = 0.015 + t * 0.03;
    if (t > 0.72) a += ((t - 0.72) / 0.28) * 0.06; // main ring
    if (t < 0.1) a *= t / 0.1;
    if (t > 0.97) a *= (1 - t) / 0.03;
    const v = 120 + seededRand(x * 3.3) * 24; // reddish-brown dust
    return [v, v * 0.74, v * 0.5, a * 255];
  }

  // neptune — tenuous dark sheet with two faint ringlets (Le Verrier, Adams).
  // Real Neptune rings are dark reddish dust; keep them faint, just nudge warm.
  let a = 0.02 + bandPeak(t, [
    [0.42, 0.02, 0.25],
    [0.95, 0.035, 0.44], // Adams ring (outer)
  ]);
  if (t < 0.08) a *= t / 0.08;
  if (t > 0.97) a *= (1 - t) / 0.03;
  const v = 72 + seededRand(x * 4.7) * 22; // dusty grey, faintly warm
  return [v * 0.98, v * 0.9, v * 0.82, a * 255];
}

/** Per-frame uniforms the mode feeds so shadow + translucency track the Sun. */
export interface RingShadingFx {
  uSunDirLocal: { value: THREE.Vector3 };  // sun in the planet's frame, for the cast shadow
  uSunDirWorld: { value: THREE.Vector3 };  // world sun, for the backlit transmission glow
}

// Two analytic terms on the ring material, both in the planet group's local
// frame (the ring rotation is baked into the geometry, so `position` is
// group-local with y ~ 0):
//   1. Planet shadow — darken ring fragments inside the planet's anti-sunward
//      shadow cone (penumbra width from the Sun's angular radius, sunTan).
//   2. Backlit translucency — when the Sun is on the far face from the camera,
//      thin rings transmit a forward-scatter glow while dense rings stay dark.
function augmentRingMaterial(
  mat: THREE.MeshStandardMaterial,
  planetRadiusAU: number,
  sunTan: number,
  flattening: number,
): RingShadingFx {
  const fx: RingShadingFx = {
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
  };
  const uPlanetRadius = { value: planetRadiusAU };
  const uSunTan = { value: sunTan };
  // A flattened planet's pole stretch, a/c − 1 (0 for a sphere): the shadow
  // test runs in the frame stretched along the pole (local y), where the
  // planet is a sphere of its equatorial radius and the ring plane is unmoved.
  const uPolarStretch = { value: flattening > 0 ? 1 / (1 - flattening) - 1 : 0 };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDirLocal = fx.uSunDirLocal;
    shader.uniforms.uSunDirWorld = fx.uSunDirWorld;
    shader.uniforms.uPlanetRadius = uPlanetRadius;
    shader.uniforms.uSunTan = uSunTan;
    shader.uniforms.uPolarStretch = uPolarStretch;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uSunDirWorld;\nvarying vec3 vRingLocal;\nvarying vec3 vSunView;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n'
          + 'vRingLocal = position;\n'
          + 'vSunView = normalize((viewMatrix * vec4(uSunDirWorld, 0.0)).xyz);',
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\n'
          + 'uniform vec3 uSunDirLocal;\n'
          + 'uniform float uPlanetRadius;\n'
          + 'uniform float uSunTan;\n'
          + 'uniform float uPolarStretch;\n'
          + 'varying vec3 vRingLocal;\n'
          + 'varying vec3 vSunView;',
      )
      .replace(
        '#include <opaque_fragment>',
        '{\n'
          + '  vec3 sd = normalize(uSunDirLocal);\n'
          + '  if (uPolarStretch > 0.0) sd = normalize(vec3(sd.x, sd.y * (1.0 + uPolarStretch), sd.z));\n'
          + '  float axial = dot(vRingLocal, -sd);\n'          // distance anti-sunward of the planet
          + '  float shadow = 0.0;\n'
          + '  if (axial > 0.0) {\n'
          + '    float perp = length(vRingLocal + sd * axial);\n'  // distance from the shadow axis
          + '    float umbra = uPlanetRadius - axial * uSunTan;\n'
          + '    float penumbra = uPlanetRadius + axial * uSunTan;\n'
          + '    shadow = 1.0 - smoothstep(umbra, penumbra, perp);\n'
          + '    outgoingLight *= 1.0 - 0.92 * shadow;\n'
          + '  }\n'
          + '  // Backlit: Sun on the far face (DoubleSide flips normal to camera,\n'
          + '  // so dot(normal, sunView) < 0 means back-lit). Thin rings glow — but\n'
          + '  // not where the planet shadow already blocks the sunlight.\n'
          + '  float ndl = dot(normalize(normal), normalize(vSunView));\n'
          + '  if (ndl < 0.0) {\n'
          + '    float transmit = exp(-(diffuseColor.a * 2.5) / max(-ndl, 0.15));\n'
          + '    outgoingLight += diffuseColor.rgb * transmit * (0.5 * (1.0 - 0.92 * shadow));\n'
          + '  }\n'
          + '}\n'
          + '#include <opaque_fragment>',
      );
  };
  mat.needsUpdate = true;
  return fx;
}

/** The strip opacity above which Saturn's ring stamps out the stars: halfway
 *  from the A ring's to the B ring's, so the dense B ring hides what is
 *  behind it while the A ring, the C ring and the gaps let stars through. */
export const SATURN_STAR_STAMP_ALPHA = (SATURN_BAND_ALPHA.a + SATURN_BAND_ALPHA.b) / 2;

/**
 * An invisible copy of a ring that stamps the orbit-line stencil value where
 * the ring is dense (world/orbitLineStencil.ts), so the starfield and the
 * asteroid belt, which skip that value, never draw over it. Saturn's alone:
 * the other systems are faint dust a star should shine through.
 *
 * It writes no colour and no depth, and is opaque so it draws in three's
 * opaque pass, ahead of every transparent object; the ring itself is
 * transparent and draws among them, which is why stars used to land on top
 * of it. It reads the ring's own strip through an alpha test, and hangs under
 * the ring mesh so it shares the ring's frame and visibility. Null for a
 * style with nothing dense enough to hide a star.
 */
export function createRingStarStamp(
  geometry: THREE.BufferGeometry,
  map: THREE.Texture | null,
  style: RingStyle,
): THREE.Mesh | null {
  if (style !== 'saturn' || !map) return null;
  const material = new THREE.MeshBasicMaterial({
    map,
    alphaTest: SATURN_STAR_STAMP_ALPHA,
    colorWrite: false,
    depthWrite: false,
    transparent: false,
    side: THREE.DoubleSide,
  });
  applyOrbitLineStencilStamp(material);
  const stamp = new THREE.Mesh(geometry, material);
  stamp.name = 'RingStarStamp';
  return stamp;
}

export function createPlanetRings(
  planetRadiusAU: number,
  cfg: RingConfig,
  sunTan: number,
  /** The planet's flattening along its pole (astronomy/bodyShape); 0 for a sphere. */
  flattening = 0,
): { mesh: THREE.Mesh; fx: RingShadingFx } {
  const innerRadius = planetRadiusAU * cfg.innerFactor;
  const outerRadius = planetRadiusAU * cfg.outerFactor;

  const segments = 128;
  const geo = new THREE.RingGeometry(innerRadius, outerRadius, segments, 3);

  // RingGeometry's default UVs are cartesian (bad for a radial texture). Remap
  // so u = 0 at the inner edge, u = 1 at the outer edge.
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getY(i); // RingGeometry is in the XY plane before we rotate
    const r = Math.sqrt(x * x + z * z);
    const tt = (r - innerRadius) / (outerRadius - innerRadius);
    uv.setXY(i, tt, uv.getY(i));
  }

  // Bake the equatorial tilt into the geometry so a ring fragment's object
  // position is already group-local (XZ plane, y ~ 0) — the planet-shadow test
  // in augmentRingMaterial reads `position` directly, no mesh rotation to undo.
  geo.rotateX(-Math.PI / 2);

  const canvas = document.createElement('canvas');
  canvas.width = STRIP_WIDTH;
  canvas.height = 1;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.createImageData(STRIP_WIDTH, 1);
  const data = imgData.data;
  for (let x = 0; x < STRIP_WIDTH; x++) {
    const [r, g, b, a] = paintRing(x, cfg.style);
    const idx = x * 4;
    data[idx] = Math.floor(Math.min(255, r));
    data[idx + 1] = Math.floor(Math.min(255, g));
    data[idx + 2] = Math.floor(Math.min(255, b));
    data[idx + 3] = Math.floor(Math.min(255, a));
  }
  ctx.putImageData(imgData, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  applyTextureDefaults(texture, 'color');

  // Warm self-glow for the icy/dusty bright systems; near-black for the dark
  // charcoal ones so they don't read as lit in shadow.
  const warm = cfg.style === 'saturn' || cfg.style === 'jupiter';
  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    transparent: true,
    side: THREE.DoubleSide,
    roughness: 0.6,
    metalness: 0.05,
    emissive: new THREE.Color(warm ? 0x1a1510 : 0x050506),
    depthWrite: false,
  });

  const fx = augmentRingMaterial(mat, planetRadiusAU, sunTan, flattening);

  const mesh = new THREE.Mesh(geo, mat);
  return { mesh, fx };
}

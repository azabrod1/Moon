import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { PLANETS } from './planetData';
import {
  ENCKE_GAP_WIDTH_KM, RING_CONFIGS, SATURN_RING_EDGES_KM, SATURN_STAR_STAMP_ALPHA, STRIP_WIDTH,
  createRingStarStamp, paintRing, saturnRingT, type RingStyle,
} from './rings';
import { ORBIT_LINE_STENCIL_REF, applyOrbitLineStencilGate } from '../world/orbitLineStencil';

// The NSSDC Saturnian Rings Fact Sheet
// (https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html), copied
// by hand from the page rather than from rings.ts, so a slip in either shows.
const NSSDC = {
  equator: 60_268,
  cInner: 74_658,
  cOuterBInner: 91_975,
  bOuter: 117_507,
  aInner: 122_340,
  enckeInner: 133_410,
  aOuter: 136_780,
};
// The PDS Rings Node's Encke Gap (https://pds-rings.seti.org/saturn/saturn_tables.html).
const PDS_ENCKE = { inner: 133_423, outer: 133_745 };

const { innerFactor, outerFactor } = RING_CONFIGS.Saturn;
/** One texel of the strip in km. */
const TEXEL_KM = ((outerFactor - innerFactor) * NSSDC.equator) / STRIP_WIDTH;
/** Where the painter puts texel x, in km from Saturn's centre. */
const kmOf = (x: number): number => (innerFactor + (x / STRIP_WIDTH) * (outerFactor - innerFactor)) * NSSDC.equator;
const texelOf = (km: number): number => Math.round(((km / NSSDC.equator - innerFactor) / (outerFactor - innerFactor)) * STRIP_WIDTH);
const alpha = (x: number): number => paintRing(x, 'saturn')[3] / 255;
/** A band's opacity read away from its edges: the strongest of three texels,
 *  so the painter's fine-structure speckle (which only ever darkens) is not
 *  read as the band. */
const bandAt = (km: number): number => Math.max(alpha(texelOf(km) - 1), alpha(texelOf(km)), alpha(texelOf(km) + 1));

/** Every run of at least three texels under `level`, as [first, last]
 *  texels: a gap. The fine structure darkens single texels, now and then
 *  two side by side; never three. */
function gapsUnder(level: number): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let start = -1;
  for (let x = 0; x <= STRIP_WIDTH; x++) {
    const under = x < STRIP_WIDTH && alpha(x) < level;
    if (under && start < 0) start = x;
    if (!under && start >= 0) {
      if (x - start >= 3) gaps.push([start, x - 1]);
      start = -1;
    }
  }
  return gaps;
}

/** The one gap whose texels hold `km`. */
function gapHolding(km: number, level: number): [number, number] {
  const x = texelOf(km);
  const found = gapsUnder(level).filter(([lo, hi]) => lo <= x && x <= hi);
  expect(found, `no gap at ${km} km`).toHaveLength(1);
  return found[0];
}

describe("Saturn's ring strip", () => {
  const bRing = bandAt(105_000);
  const aRing = bandAt(128_000);
  const gapLevel = aRing * 0.5;

  it('measures from planetData\'s Saturn, and spans the C ring\'s inner edge to the A ring\'s outer edge', () => {
    expect(SATURN_RING_EDGES_KM.equator).toBe(PLANETS.find((p) => p.name === 'Saturn')!.radiusKm);
    expect(saturnRingT(innerFactor * NSSDC.equator)).toBeCloseTo(0, 12);
    expect(saturnRingT(outerFactor * NSSDC.equator)).toBeCloseTo(1, 12);
    expect(Math.abs(kmOf(0) - NSSDC.cInner)).toBeLessThan(2 * TEXEL_KM);
    expect(Math.abs(kmOf(STRIP_WIDTH) - NSSDC.aOuter)).toBeLessThan(TEXEL_KM);
    // The dense B ring is the most opaque band, the A ring less so.
    expect(aRing).toBeLessThan(bRing);
  });

  it('paints the Cassini Division from the B ring\'s outer edge to the A ring\'s inner edge, to a texel', () => {
    const [lo, hi] = gapHolding((NSSDC.bOuter + NSSDC.aInner) / 2, gapLevel);
    expect(Math.abs(kmOf(lo) - NSSDC.bOuter)).toBeLessThanOrEqual(TEXEL_KM);
    expect(Math.abs(kmOf(hi) - NSSDC.aInner)).toBeLessThanOrEqual(TEXEL_KM);
  });

  it('paints the Encke Gap from its inner edge, as wide as the PDS measures it, to a texel', () => {
    const width = PDS_ENCKE.outer - PDS_ENCKE.inner;
    expect(ENCKE_GAP_WIDTH_KM).toBe(width);
    const [lo, hi] = gapHolding(NSSDC.enckeInner + width / 2, gapLevel);
    expect(Math.abs(kmOf(lo) - NSSDC.enckeInner)).toBeLessThanOrEqual(TEXEL_KM);
    expect(Math.abs(kmOf(hi) - (NSSDC.enckeInner + width))).toBeLessThanOrEqual(TEXEL_KM);
  });

  it('has no other gap from the C ring\'s outer edge to the A ring\'s', () => {
    const between = gapsUnder(gapLevel).filter(([lo]) => kmOf(lo) > NSSDC.cOuterBInner && kmOf(lo) < NSSDC.aOuter - 1_000);
    expect(between.map(([lo, hi]) => [Math.round(kmOf(lo)), Math.round(kmOf(hi))])).toHaveLength(2);
  });

  it('steps up from the faint C ring to the B ring at the C ring\'s outer edge, to a texel', () => {
    const cRing = bandAt(NSSDC.cOuterBInner - 3 * TEXEL_KM);
    expect(cRing).toBeLessThan(bRing * 0.75);
    const level = (cRing + bRing) / 2;
    // The first texel where the B ring holds, read as the stronger of it and
    // the next so a darkened texel on the edge does not move the edge.
    let step = texelOf(NSSDC.cInner + 1_000);
    while (Math.max(alpha(step), alpha(step + 1)) < level) step++;
    expect(Math.abs(kmOf(step) - NSSDC.cOuterBInner)).toBeLessThanOrEqual(TEXEL_KM);
  });
});

describe("Saturn's ring star stamp", () => {
  const geometry = new THREE.BufferGeometry();
  const map = new THREE.Texture();
  /** What the alpha test reads: the strip as the canvas stores it, in bytes. */
  const stored = (x: number): number => Math.floor(Math.min(255, paintRing(x, 'saturn')[3])) / 255;

  it("writes the orbit lines' own stencil value in the opaque pass, and nothing else", () => {
    const stamp = createRingStarStamp(geometry, map, 'saturn');
    expect(stamp).not.toBeNull();
    const material = stamp!.material as THREE.MeshBasicMaterial;
    expect(stamp!.geometry).toBe(geometry);
    expect(material.map).toBe(map);
    expect(material.alphaTest).toBe(SATURN_STAR_STAMP_ALPHA);
    // Opaque, so three draws it before every transparent object (the ring and
    // the starfield among them); invisible, and leaving depth to the bodies.
    expect(material.transparent).toBe(false);
    expect(material.colorWrite).toBe(false);
    expect(material.depthWrite).toBe(false);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.stencilWrite).toBe(true);
    expect(material.stencilFunc).toBe(THREE.AlwaysStencilFunc);
    expect(material.stencilRef).toBe(ORBIT_LINE_STENCIL_REF);
    expect(material.stencilZPass).toBe(THREE.ReplaceStencilOp);
    expect(material.stencilWriteMask).toBe(0xff);
    // The value the starfield's and the belt's gate skips.
    const gated = new THREE.ShaderMaterial();
    applyOrbitLineStencilGate(gated);
    expect(gated.stencilFunc).toBe(THREE.NotEqualStencilFunc);
    expect(gated.stencilRef).toBe(material.stencilRef);
  });

  it('hides the stars behind the B ring and lets them through the A ring, the C ring and the gaps', () => {
    const texels = (fromKm: number, toKm: number): number[] => {
      const out: number[] = [];
      for (let x = texelOf(fromKm) + 2; x <= texelOf(toKm) - 2; x++) out.push(stored(x));
      return out;
    };
    const share = (values: number[], pass: (v: number) => boolean): number => values.filter(pass).length / values.length;
    // The B ring stamps but for its fine-structure texels (about 4 %).
    expect(share(texels(NSSDC.cOuterBInner, NSSDC.bOuter), (v) => v >= SATURN_STAR_STAMP_ALPHA)).toBeGreaterThan(0.9);
    for (const [from, to] of [
      [NSSDC.cInner, NSSDC.cOuterBInner], // C ring
      [NSSDC.bOuter, NSSDC.aInner], // Cassini Division
      [NSSDC.aInner, NSSDC.aOuter], // A ring and the Encke Gap
    ]) {
      expect(Math.max(...texels(from, to))).toBeLessThan(SATURN_STAR_STAMP_ALPHA);
    }
  });

  it('is none for the faint systems, and none without a strip to read', () => {
    for (const style of ['uranus', 'jupiter', 'neptune'] as RingStyle[]) {
      expect(createRingStarStamp(geometry, map, style)).toBeNull();
    }
    expect(createRingStarStamp(geometry, null, 'saturn')).toBeNull();
  });
});

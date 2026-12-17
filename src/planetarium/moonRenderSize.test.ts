import { describe, expect, it } from 'vitest';
import { KM_PER_AU } from '../astronomy/constants';
import { MOONS } from './planets/moonData';
import { PLANETARIUM_BODIES } from './planets/planetData';
import {
  MOON_RENDER_ANCHOR_RATIO,
  MOON_RENDER_ANCHOR_RATIO_OBSERVING,
  MOON_RENDER_GAMMA,
  drawnMoonRadiusAU,
  renderedMoonRadiusAU,
} from './moonRenderSize';
import { MOON_SHAPES, moonShapeFor, moonShapeLongRatio } from './world/moonShape';

/** Every (moon, parent) pair in the catalog — the sweep domain for the
 *  property tests, so a catalog addition is covered automatically. */
const PAIRS = MOONS.map((moon) => {
  const parent = PLANETARIUM_BODIES.find((b) => b.name === moon.parentPlanet);
  if (!parent) throw new Error(`no parent body for ${moon.name}`);
  return { moon, parent };
});

/** The properties must hold for any plausible tuning, not just the shipped
 *  one — a γ retune must never be able to break a consumer invariant. */
const GAMMAS = [0.25, MOON_RENDER_GAMMA, 0.6];
const RATIOS = [MOON_RENDER_ANCHOR_RATIO, MOON_RENDER_ANCHOR_RATIO_OBSERVING];

describe('renderedMoonRadiusAU properties (γ-independent)', () => {
  it('never shrinks a moon and never exceeds the anchor', () => {
    for (const gamma of GAMMAS) {
      for (const ratio of RATIOS) {
        for (const { moon, parent } of PAIRS) {
          const anchorAU = parent.radiusAU * ratio;
          const rendered = renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio, gamma);
          expect(rendered).toBeGreaterThanOrEqual(moon.radiusAU);
          expect(rendered).toBeLessThanOrEqual(Math.max(anchorAU, moon.radiusAU));
        }
      }
    }
  });

  it('preserves size ordering within each system (strict for unequal radii)', () => {
    const byParent = new Map<string, number[]>();
    for (const { moon } of PAIRS) {
      const list = byParent.get(moon.parentPlanet) ?? [];
      list.push(moon.radiusAU);
      byParent.set(moon.parentPlanet, list);
    }
    for (const gamma of GAMMAS) {
      for (const ratio of RATIOS) {
        for (const [parentName, radii] of byParent) {
          const parent = PLANETARIUM_BODIES.find((b) => b.name === parentName)!;
          const sorted = [...radii].sort((a, b) => a - b);
          for (let i = 1; i < sorted.length; i++) {
            const lo = renderedMoonRadiusAU(sorted[i - 1], parent.radiusAU, ratio, gamma);
            const hi = renderedMoonRadiusAU(sorted[i], parent.radiusAU, ratio, gamma);
            // Equal true radii (Rosalind/Caliban) must render equal; unequal strictly ordered.
            if (sorted[i] === sorted[i - 1]) expect(hi).toBe(lo);
            else expect(hi).toBeGreaterThan(lo);
          }
        }
      }
    }
  });

  it('meets identity exactly at the anchor and stays identity above it', () => {
    for (const gamma of GAMMAS) {
      for (const ratio of RATIOS) {
        for (const { parent } of PAIRS) {
          const anchorAU = parent.radiusAU * ratio;
          expect(renderedMoonRadiusAU(anchorAU, parent.radiusAU, ratio, gamma)).toBeCloseTo(anchorAU, 12);
          expect(renderedMoonRadiusAU(anchorAU * 1.5, parent.radiusAU, ratio, gamma)).toBe(anchorAU * 1.5);
        }
      }
    }
  });

  it('anchorRatio 0 (surface view) is the identity across the catalog', () => {
    for (const { moon, parent } of PAIRS) {
      expect(renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, 0)).toBe(moon.radiusAU);
    }
  });

  it('bodies already above the anchor render true (Moon, Triton, Charon)', () => {
    for (const name of ['Moon', 'Triton', 'Charon']) {
      const { moon, parent } = PAIRS.find((p) => p.moon.name === name)!;
      expect(renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO)).toBe(
        moon.radiusAU,
      );
    }
  });
});

describe('current tuning (γ = 0.4, anchors 5% / 2.5%)', () => {
  // A deliberate retune of the knobs in moonRenderSize.ts updates exactly the
  // expectations in this block; the property suite above is tuning-independent.
  const renderedKm = (moonName: string, ratio: number) => {
    const { moon, parent } = PAIRS.find((p) => p.moon.name === moonName)!;
    return renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio) * KM_PER_AU;
  };

  it('pins the flythrough curve at Saturn', () => {
    expect(renderedKm('Titan', MOON_RENDER_ANCHOR_RATIO)).toBeCloseTo(2830, 0);
    expect(renderedKm('Calypso', MOON_RENDER_ANCHOR_RATIO)).toBeCloseTo(316, 0);
  });

  it('pins the observing curve letting Titan through at true size', () => {
    expect(renderedKm('Titan', MOON_RENDER_ANCHOR_RATIO_OBSERVING)).toBeCloseTo(2574.7, 1);
  });
});

describe('drawnMoonRadiusAU: a shaped moon inside the same ball', () => {
  it('is the curve bit for bit for a round moon, across the catalog, at every anchor', () => {
    for (const gamma of GAMMAS) {
      for (const ratio of [...RATIOS, 0]) {
        for (const { moon, parent } of PAIRS) {
          expect(Object.is(
            drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio, 1, gamma),
            renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio, gamma),
          )).toBe(true);
          expect(Object.is(
            drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio, moonShapeLongRatio(null), gamma),
            renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, ratio, gamma),
          )).toBe(true);
        }
      }
    }
  });

  // The arrival guard. Arrivals, the speed governor, the landed framing and
  // the land prompt size a moon at the flying anchors without its shape; the
  // mesh and every live reader size it with it. They agree only while the
  // curve is past the shaped moon's true-size tip, so a row (or a retune)
  // that broke that would change arrival inputs silently. Every row, every
  // mode, both anchors, the shipped γ.
  const SHAPED = Object.keys(MOON_SHAPES).flatMap((name) =>
    (['smooth', 'full'] as const).map((mode) => ({ name, mode, ratio: moonShapeLongRatio(moonShapeFor(name, mode)) })));

  it.each(SHAPED.flatMap((row) => RATIOS.map((anchor) => ({ ...row, anchor }))))(
    'leaves $name ($mode) at the curve\'s own radius at anchor $anchor',
    ({ name, ratio, anchor }) => {
      const { moon, parent } = PAIRS.find((p) => p.moon.name === name)!;
      const curve = renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, anchor, MOON_RENDER_GAMMA);
      expect(ratio).toBeGreaterThan(1);
      expect(curve).toBeGreaterThan(moon.radiusAU * ratio);
      expect(Object.is(drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, anchor, ratio), curve)).toBe(true);
    },
  );

  it('draws a shaped moon at true size with its tip at the long ratio', () => {
    for (const { name, ratio } of SHAPED) {
      const { moon, parent } = PAIRS.find((p) => p.moon.name === name)!;
      expect(drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, 0, ratio)).toBe(moon.radiusAU * ratio);
    }
  });

  it('keeps a wide margin: Phobos at the observing anchor is drawn near three times its true tip', () => {
    // The tightest of the shaped moons, at the smaller anchor.
    const { moon, parent } = PAIRS.find((p) => p.moon.name === 'Phobos')!;
    const tipKm = moon.radiusKm * moonShapeLongRatio(moonShapeFor('Phobos', 'smooth'));
    const curveKm = renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO_OBSERVING) * KM_PER_AU;
    expect(tipKm).toBeCloseTo(13.27, 1);
    expect(curveKm).toBeCloseTo(37.9, 1);
    expect(curveKm / tipKm).toBeGreaterThan(2.5);
  });
});

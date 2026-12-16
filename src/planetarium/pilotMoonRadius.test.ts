// The radius the autopilot reads for a moon (PlanetariumMode's
// resolveAutopilotMoonInputs) on the frame it takes off.
//
// The pilot used to read the moon's live mesh scale. That scale is written by
// the frame's moon pass at the anchor the view asks for, and the pilot asks
// before that pass, so on the first frame after a take-off it still holds the
// last landed frame's anchor: true size after Look up (anchor 0), the
// observing anchor after the orbit view of the parent planet. The pilot now
// reads the flying anchor's curve directly. These tests pin the two facts the
// change rests on, for every moon in the catalog and every shaped one: on a
// flying frame the curve IS the mesh's size (so nothing changes there), and
// on the take-off frame the live scale was not.
import { describe, expect, it } from 'vitest';
import { MOONS } from './planets/moonData';
import { PLANETARIUM_BODIES } from './planets/planetData';
import {
  MOON_RENDER_ANCHOR_RATIO,
  MOON_RENDER_ANCHOR_RATIO_OBSERVING,
  drawnMoonRadiusAU,
  renderedMoonRadiusAU,
} from './moonRenderSize';
import { moonShapeFor, moonShapeLongRatio } from './world/moonShape';

const MOONS_AND_PARENTS = MOONS.map((moon) => ({
  name: moon.name,
  moon,
  parent: PLANETARIUM_BODIES.find((b) => b.name === moon.parentPlanet)!,
  ratio: moonShapeLongRatio(moonShapeFor(moon.name, 'full')),
}));

describe('the pilot\'s moon radius', () => {
  it('is the mesh\'s own size on every flying frame, for every moon', () => {
    for (const { name, moon, parent, ratio } of MOONS_AND_PARENTS) {
      // What the moon pass writes into the mesh scale while flying (anchor
      // 0.05, the moon's shape ratio), read back as radius × scale.
      const meshScale = drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO, ratio) / moon.radiusAU;
      const pilot = renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO);
      expect(pilot, name).toBeCloseTo(moon.radiusAU * meshScale, 15);
    }
  });

  it.each(['Phobos', 'Deimos', 'Amalthea', 'Prometheus', 'Hyperion', 'Io'])(
    'is the flying size on the take-off frame, where %s\'s mesh still carries the landed anchor',
    (name) => {
      const { moon, parent, ratio } = MOONS_AND_PARENTS.find((m) => m.name === name)!;
      const pilot = renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO);
      const flying = drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO, ratio);
      expect(Object.is(pilot, flying), name).toBe(true);
      // The live scale on that frame: written last frame in Look up (true size)
      // or in the orbit view of the parent planet (the observing anchor).
      for (const landedAnchor of [0, MOON_RENDER_ANCHOR_RATIO_OBSERVING]) {
        const staleRead = drawnMoonRadiusAU(moon.radiusAU, parent.radiusAU, landedAnchor, ratio);
        expect(staleRead, `${name} at anchor ${landedAnchor}`).toBeLessThan(flying);
      }
    },
  );
});

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computeMoonOffsetEquatorialAU } from '../astronomy/satellites';
import { arrivalStandoffAU } from './arrivalLogic';
import { CRUISE_CAM_DIST_AU, SHIP_CLEARANCE_AU, planetEnvelopeRadiusAU } from './cruiseView';
import { MOON_RENDER_ANCHOR_RATIO, renderedMoonRadiusAU } from './moonRenderSize';
import { ATMOSPHERE_SHELL_SCALES } from './PlanetFactory';
import { MOONS } from './planets/moonData';
import { PLANETARIUM_BODIES } from './planets/planetData';
import { PLANET_VISIT_RADII, planetVisitShellAU } from './planetVisit';

describe('planetVisitShellAU', () => {
  it('reaches ten radii, or just past the collision shell where that is wider', () => {
    expect(planetVisitShellAU(1, 5)).toBe(PLANET_VISIT_RADII);
    expect(planetVisitShellAU(1, 12)).toBeCloseTo(12 * 1.02, 12);
  });
});

/** A planet's visit shell as the mode measures it: planets draw at true
 *  scale, inside their atmosphere shell, plus the hull pad. */
function shellOf(planetName: string): number {
  const planet = PLANETARIUM_BODIES.find((b) => b.name === planetName)!;
  const collision = planetEnvelopeRadiusAU(planet.radiusAU, 1, ATMOSPHERE_SHELL_SCALES[planetName]) + SHIP_CLEARANCE_AU;
  return planetVisitShellAU(planet.radiusAU, collision);
}

/** How near to and far from its planet a jump to `moonName` can land at
 *  `utcMs`: the jump pose stands exactly the arrival standoff from the moon
 *  (arrivalStandoffAU, with the inputs the moon jump gives it), in some
 *  direction, so its distance from the planet lies within the moon's orbital
 *  distance plus or minus that standoff. */
function jumpDistanceRange(moonName: string, utcMs: number): { near: number; far: number } {
  const moon = MOONS.find((m) => m.name === moonName)!;
  const parent = PLANETARIUM_BODIES.find((b) => b.name === moon.parentPlanet)!;
  const offset = computeMoonOffsetEquatorialAU(moon.name, parent.name, utcMs, new THREE.Vector3());
  const parentCollision = planetEnvelopeRadiusAU(parent.radiusAU, 1, ATMOSPHERE_SHELL_SCALES[parent.name]) + SHIP_CLEARANCE_AU;
  const standoff = arrivalStandoffAU({
    kind: 'moon',
    targetPos: offset.clone(),
    parentPos: new THREE.Vector3(),
    orbitR: offset.length(),
    renderedR: renderedMoonRadiusAU(moon.radiusAU, parent.radiusAU, MOON_RENDER_ANCHOR_RATIO),
    parentCollision,
    parentClearance: parentCollision * 1.25,
    camDist: CRUISE_CAM_DIST_AU,
    shipClearance: SHIP_CLEARANCE_AU,
  });
  return { near: offset.length() - standoff, far: offset.length() + standoff };
}

describe('a jump to a moon counts its planet visited only inside the planet\'s visit shell', () => {
  // A year of jump dates, ten days apart, from the QA date.
  const start = Date.parse('2026-12-01T12:00:00Z');
  const dates = Array.from({ length: 37 }, (_, i) => start + i * 10 * 86_400_000);

  it('a jump to Io lands inside Jupiter\'s shell, so Jupiter counts', () => {
    const shell = shellOf('Jupiter');
    for (const t of dates) expect(jumpDistanceRange('Io', t).far).toBeLessThan(shell);
  });

  it('a jump to the Moon lands outside Earth\'s shell, so Earth does not', () => {
    const shell = shellOf('Earth');
    for (const t of dates) expect(jumpDistanceRange('Moon', t).near).toBeGreaterThan(shell);
  });

  it('a jump to Titan lands outside Saturn\'s shell, so Saturn does not', () => {
    const shell = shellOf('Saturn');
    for (const t of dates) expect(jumpDistanceRange('Titan', t).near).toBeGreaterThan(shell);
  });
});

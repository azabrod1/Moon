import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { constellationLabelHidden } from './Constellations';
import type { ForegroundSphere } from './PlanetLabels';

/** A sphere centred at `rel` from the camera, as the label pass measures it. */
const sphere = (rel: [number, number, number], radiusAU: number, name = 'Jupiter'): ForegroundSphere => ({
  x: rel[0], y: rel[1], z: rel[2], radiusAU, distFromCamera: Math.hypot(...rel), name,
});

describe('constellationLabelHidden', () => {
  // The camera off the scene origin, as the chase camera always sits: the
  // anchor is scene space and the spheres are camera-relative, so a mix-up
  // of the two frames would miss the body below.
  const cam = new THREE.Vector3(0, 3, 0);
  const anchor = (dir: [number, number, number]) => new THREE.Vector3(...dir).normalize().multiplyScalar(85).add(cam);

  it('hides a name whose anchor is behind a nearer body', () => {
    expect(constellationLabelHidden(anchor([0, 0, -1]), cam, [sphere([0, 0, -5], 1)])).toBe(true);
  });

  it('shows a name whose sight line passes beside the body', () => {
    expect(constellationLabelHidden(anchor([0.3, 0, -1]), cam, [sphere([0, 0, -5], 1)])).toBe(false);
  });

  it('measures the sight line from the camera, not from the scene origin', () => {
    // Taken from the scene origin, this anchor's sight line passes 2° above
    // the small body; from the camera it runs straight through it.
    const pos = new THREE.Vector3(0, 3, -85);
    expect(constellationLabelHidden(pos, cam, [sphere([0, 0, -5], 0.05)])).toBe(true);
    expect(constellationLabelHidden(pos, new THREE.Vector3(), [sphere([0, 0, -5], 0.05)])).toBe(false);
  });

  it('a body behind the camera hides nothing', () => {
    expect(constellationLabelHidden(anchor([0, 0, -1]), cam, [sphere([0, 0, 5], 1)])).toBe(false);
  });

  it('any one of several spheres is enough', () => {
    const spheres = [sphere([4, 0, -5], 1, 'Sun'), sphere([0, 0, -5], 1), sphere([0, 0, 2], 0.5, 'ship')];
    expect(constellationLabelHidden(anchor([0, 0, -1]), cam, spheres)).toBe(true);
    expect(constellationLabelHidden(anchor([0, 1, -0.2]), cam, spheres)).toBe(false);
  });

  it('a name under the site horizon is hidden whatever the spheres say', () => {
    const below = (dir: THREE.Vector3) => dir.y < 0;
    expect(constellationLabelHidden(new THREE.Vector3(0, -40, -70), cam, [], below)).toBe(true);
    expect(constellationLabelHidden(new THREE.Vector3(0, 40, -70), cam, [], below)).toBe(false);
  });

  it('with no spheres collected, only the horizon hides', () => {
    expect(constellationLabelHidden(anchor([0, 0, -1]), cam, [])).toBe(false);
  });
});

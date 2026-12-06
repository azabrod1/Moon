/**
 * The sub-unity giant's cap mesh (loomCapGeometry, up to about 8 MB) is freed
 * when the tool sets up an ordinary pair, and kept for a sub-unity one (which
 * reuses it for the same ratio). Built on a real CompareScene: the renderer is
 * only asked for its pixel ratio, the starfield reads the shipped catalog off
 * disk, and the scene's two 1-pixel canvas textures get a stub 2D context,
 * since these tests run without a DOM.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { loadBrightStarCatalogFromDisk } from '../planetarium/data/brightStarsTestCatalog';
import { CompareScene } from './CompareScene';
import { buildComparison } from './compareLogic';

loadBrightStarCatalogFromDisk();
const ctx2d = new Proxy({}, {
  get: (_t, k) => (k === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}),
  set: () => true,
});
(globalThis as { document?: unknown }).document = {
  createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => ctx2d }),
};

/** The scene's private loom state and pour setup, for this test only. */
interface LoomInternals {
  loomGeo: THREE.SphereGeometry | null;
  showSubUnity(comparison: ReturnType<typeof buildComparison>): void;
  configurePour(comparison: ReturnType<typeof buildComparison>, filler: string): void;
}

function sceneWithLoom(): { scene: LoomInternals; cap: THREE.SphereGeometry } {
  const scene = new CompareScene(
    new THREE.Scene(),
    { getPixelRatio: () => 1 } as unknown as THREE.WebGLRenderer,
  ) as unknown as LoomInternals;
  scene.showSubUnity(buildComparison('Earth', 'Jupiter'));
  return { scene, cap: scene.loomGeo! };
}

describe('the sub-unity cap mesh is freed when an ordinary pair is set up', () => {
  it('an ordinary pair disposes it', () => {
    const { scene, cap } = sceneWithLoom();
    expect(cap).not.toBeNull();
    let disposed = false;
    cap.addEventListener('dispose', () => { disposed = true; });
    scene.configurePour(buildComparison('Jupiter', 'Earth'), 'Earth');
    expect(scene.loomGeo).toBeNull();
    expect(disposed).toBe(true);
  });

  it('a sub-unity pair keeps it, and the same pair shows it again without a rebuild', () => {
    const { scene, cap } = sceneWithLoom();
    const pair = buildComparison('Earth', 'Jupiter');
    scene.configurePour(pair, 'Jupiter');
    expect(scene.loomGeo).toBe(cap);
    scene.showSubUnity(pair);
    expect(scene.loomGeo).toBe(cap);
  });
});

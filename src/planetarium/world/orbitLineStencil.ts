/**
 * The stencil contract between the orbit lines and the décor point fields.
 *
 * Orbit-line cores draw first (renderOrder -1) and stamp the stencil buffer;
 * the starfield and the asteroid belt draw later and skip stamped pixels, so
 * a star or belt dot can never composite over a ribbon and bead it into a
 * dotted string. Alpha blending cannot express this (a dot behind a line at
 * opacity a shows through at 1-a; a belt dot is usually NEARER than an outer
 * ring, so depth can never reject it), and depth-writing the lines both chops
 * coincident rings into patches and ties out at the tiny landed/close-pass
 * near planes. Bodies (planets, moon dots, the ship) deliberately do not
 * test: something real passing in front of a chart line should cross it.
 *
 * Saturn's dense ring stamps the same value (planets/rings.ts,
 * createRingStarStamp). The ring is transparent with no depth write, and
 * three draws transparent objects far to near, so the ring drew before the
 * starfield and every star drew over it at full brightness. Its stamp is an
 * invisible copy of the ring that writes the stencil only, in the opaque
 * pass, so it lands before any transparent object, and only where the ring
 * is denser than its A ring: stars still show through the A ring and the
 * gaps. A belt dot nearer than the ring is skipped there too, as it is behind
 * a line; the ring is a few pixels across from the belt.
 *
 * Both planetarium render paths carry a stencil buffer for this: the
 * renderer itself (the no-float direct path) and the composer's render
 * target (main.ts).
 */
import * as THREE from 'three';

/** Stencil value the orbit-line cores stamp; décor point fields skip it. */
export const ORBIT_LINE_STENCIL_REF = 1;

/**
 * Make a décor material test-only against the orbit-line stamp. stencilWrite
 * is three's master switch for the stencil TEST too (WebGLState.setMaterial);
 * the zeroed write mask keeps the material from stamping anything itself.
 */
export function applyOrbitLineStencilGate(material: THREE.Material): void {
  material.stencilWrite = true;
  material.stencilWriteMask = 0x00;
  material.stencilFunc = THREE.NotEqualStencilFunc;
  material.stencilRef = ORBIT_LINE_STENCIL_REF;
}

/**
 * Make a material stamp the orbit-line value wherever it draws and passes the
 * depth test: the orbit-line cores' own operations, and Saturn's ring stamp.
 */
export function applyOrbitLineStencilStamp(material: THREE.Material): void {
  material.stencilWrite = true;
  material.stencilRef = ORBIT_LINE_STENCIL_REF;
  material.stencilZPass = THREE.ReplaceStencilOp;
}

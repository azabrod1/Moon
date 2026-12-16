/**
 * The spheroid each catalog body is drawn as (spheroid.ts): its flattening
 * along its IAU pole, in the scene frame — the same pole the drawn globe is
 * built on (planetary.ts' pole basis). A body without a flattening, or not in
 * the planet catalog (moons), is a sphere. The shadow engine, the shadow
 * visuals and the renderer all ask here, so the body they draw, the shadow it
 * casts and the shadow it catches agree.
 *
 * Except for the few small moons drawn as the lumps they are
 * (planetarium/world/moonShape): the renderer bends their spheres, while the
 * shadow arithmetic (a moon in its planet's shadow, a moon's shadow on its
 * planet) keeps the sphere of their catalog radius. For moons a few tens of
 * kilometres long that moves a contact by seconds and leaves the depth of a
 * dip a little off, which nobody can see. The Sun such a moon hides from the
 * camera follows its drawn outline (planetarium/world/moonShapeCover).
 *
 * Look inside asks too (interior/InteriorScene): a giant is cut open as the
 * spheroid the planetarium draws, its layers flattened with it. Volume compare
 * deliberately does not (volumeCompare/CompareScene): it compares volumes, and
 * draws every body as the sphere of its volumetric-mean radius, the shape
 * that holds exactly the body's volume and the one its solver is built on.
 */
import { PLANETARIUM_BODIES } from '../planetarium/planets/planetData';
import { raDecToVector } from './planetary';
import { SPHERE_SHAPE, type SpheroidShape } from './spheroid';

const shapes = new Map<string, SpheroidShape>();

export function bodyShape(name: string): SpheroidShape {
  let shape = shapes.get(name);
  if (shape) return shape;
  const body = PLANETARIUM_BODIES.find((candidate) => candidate.name === name);
  if (body?.flattening) {
    const pole = raDecToVector(body.poleRaDeg, body.poleDecDeg).normalize();
    shape = Object.freeze({ flattening: body.flattening, poleX: pole.x, poleY: pole.y, poleZ: pole.z });
  } else {
    shape = SPHERE_SHAPE;
  }
  shapes.set(name, shape);
  return shape;
}

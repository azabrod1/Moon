/**
 * When the ship has visited a planet: once it is inside the planet's visit
 * shell, ten planet radii from its centre, or just past its collision shell
 * where that is wider. The first time it is, the planet joins the journey's
 * visited list (the save keeps it, and Welcome back counts it as "N planets
 * visited") and flight raises "Arrived at …!".
 *
 * A jump to a moon counts its planet only when the jump lands inside that
 * planet's shell, and then silently: Io, Europa, Phobos and Rhea orbit inside
 * ten radii, and the planet's note would replace "Jumped to" the frame after
 * the jump. A moon farther out (the Moon, Titan, Callisto, Triton and the
 * irregular moons) leaves its planet unvisited, so "Arrived at …!" still
 * shows when the ship first comes within the shell.
 */

/** The visit shell's reach in planet radii, before the collision floor. */
export const PLANET_VISIT_RADII = 10;

/**
 * The visit shell's radius (AU) for a planet of `radiusAU` whose collision
 * shell (the drawn envelope plus the hull pad) is `collisionRadiusAU`.
 */
export function planetVisitShellAU(radiusAU: number, collisionRadiusAU: number): number {
  return Math.max(radiusAU * PLANET_VISIT_RADII, collisionRadiusAU * 1.02);
}

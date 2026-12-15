/**
 * When the ship has visited a planet, and whether flight says so.
 *
 * A planet is visited once the ship is inside its visit shell: ten planet
 * radii from its centre, or just past its collision shell where that is
 * wider. The first time, the planet joins the journey's visited list (the
 * save keeps it, and Welcome back counts it as "N planets visited").
 *
 * The one rule for the note: crossing into the shell raises "Arrived at
 * …!", unless a moon jump's own arrival fly-by carried the ship there, in
 * which case the planet is recorded silently. That is while the jump's
 * arrival look is still running, untouched, for one of that planet's moons
 * (cruiseAim.moonArrivalLookLive). The toast after a jump to a moon names
 * the moon: Io lands inside Jupiter's shell and is recorded the frame after
 * the jump; Europa can land just outside it, and the hands-off fly-by drifts
 * in seconds later. Once the player steers, throttles or grabs the camera,
 * or the look ends on its own, the next crossing raises the note as usual,
 * and a jump to a moon far outside (the Moon, Titan) leaves the planet
 * unvisited until the ship gets there.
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

/** What this frame does about one planet: nothing, record it silently, or
 *  record it and raise "Arrived at …!". */
export type PlanetVisitOutcome = 'none' | 'silent' | 'note';

/**
 * The visit rule for one planet this frame. `moonArrivalLive` is whether a
 * moon jump's arrival look is still running, untouched, for a moon of this
 * planet.
 */
export function planetVisitOutcome(
  alreadyVisited: boolean,
  insideShell: boolean,
  moonArrivalLive: boolean,
): PlanetVisitOutcome {
  if (alreadyVisited || !insideShell) return 'none';
  return moonArrivalLive ? 'silent' : 'note';
}

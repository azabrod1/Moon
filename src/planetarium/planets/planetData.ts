/**
 * Canonical planet + moon reference data for the Planetarium: physical and
 * display properties only. Orbital elements live in astronomy/standish.ts
 * (keyed by these names); semiMajorAxisAU here is a static catalog value for
 * UI heuristics (ring radii, fades, crossing toasts), not the position source.
 * PLANETARIUM_BODIES is the ordered list driving scene construction.
 */

export interface PlanetData {
  name: string;
  symbol: string;
  semiMajorAxisAU: number;
  radiusAU: number;       // equatorial radius in AU
  radiusKm: number;
  /** (equatorial − polar)/equatorial along the spin pole; absent is a sphere
   *  (astronomy/bodyShape.ts). */
  flattening?: number;
  axialTiltDeg: number;
  orbitalVelocityKmS: number;
  color: number;           // hex UI tint (deck rows, labels, orbit lines)
  markerColor: number;     // far-marker beacon tint: the planet's real visual
                           // hue (Mars butterscotch, Earth pale blue), kept
                           // separate from the UI tint — the additive marker
                           // sprite renders saturated colors as neon, so its
                           // palette is pale and photo-informed
  textureKey: string;      // key into texture map
  isGasGiant: boolean;     // Jupiter/Saturn/Uranus/Neptune — drives gas-giant-only shading
  surfaceGravityG: number; // relative to Earth
  rotationPeriodHours: number;
  moons: number;
  description: string;
  atmosphere?: string;     // dominant constituents, as a card reads them out
                           // ("N₂ / O₂", "CO₂ (thin)"). Optional because the
                           // moons' catalog only names the three that have one;
                           // every planet carries it, Mercury as 'None'.
  poleRaDeg: number;          // IAU north pole right ascension (at J2000.0)
  poleDecDeg: number;         // IAU north pole declination (at J2000.0)
  primeMeridianDegAtJ2000: number;   // IAU prime meridian angle at J2000.0
  primeMeridianRateDegPerDay: number; // rotation rate in degrees/day
  /** IAU terms in one precession angle N = argumentDegAtJ2000 +
   *  argumentRateDegPerCentury · T (Neptune): α += raSinDeg · sin N,
   *  δ += decCosDeg · cos N, W += meridianSinDeg · sin N. The pole and prime
   *  meridian above already hold them at J2000, so a reader that wants a fixed
   *  pole has the J2000 one; computeBodyOrientationQuaternion adds the change
   *  since. */
  rotationPrecession?: {
    argumentDegAtJ2000: number;
    argumentRateDegPerCentury: number;
    raSinDeg: number;
    decCosDeg: number;
    meridianSinDeg: number;
  };
  systemRadiusAU: number;             // radius at which speed throttle begins
}

import { KM_PER_AU, SUN_RADIUS_KM } from '../../astronomy/constants';

function kmToAU(km: number): number {
  return km / KM_PER_AU;
}

export const SUN_DATA = {
  name: 'Sun',
  radiusAU: kmToAU(SUN_RADIUS_KM),     // ~0.00465 AU
  radiusKm: SUN_RADIUS_KM,
  color: 0xfff5e0,
};

/** IAU north pole of the Sun's rotation, J2000. The corona is not isotropic —
 *  streamers lie along the equator and plumes over the poles — so the drawn
 *  shape needs the star's real axis, not a fixed screen angle. Build the
 *  direction through raDecToVector; it is the one place the frame's chirality
 *  is defined. */
export const SUN_POLE_RA_DEG = 286.13;
export const SUN_POLE_DEC_DEG = 63.87;

export const PLANETS: PlanetData[] = [
  {
    name: 'Mercury',
    symbol: '\u263F',
    markerColor: 0xb0a596,  // dusty warm grey
    semiMajorAxisAU: 0.387,
    radiusAU: kmToAU(2_440),
    radiusKm: 2_440,
    axialTiltDeg: 0.034,
    orbitalVelocityKmS: 47.87,
    color: 0x7a7168,
    textureKey: 'mercury',
    isGasGiant: false,
    surfaceGravityG: 0.38,
    rotationPeriodHours: 1407.6,
    moons: 0,
    description: 'Smallest planet, heavily cratered',
    atmosphere: 'None',
    // IAU 2015 (Archinal et al. 2018; NAIF pck00011), without the pole's
    // −0.0328 T and −0.0049 T drifts or the 0.01° librations in W.
    poleRaDeg: 281.0103,
    poleDecDeg: 61.4155,
    primeMeridianDegAtJ2000: 329.5988,
    primeMeridianRateDegPerDay: 6.1385108,
    systemRadiusAU: 0.01,
  },
  {
    name: 'Venus',
    symbol: '\u2640',
    markerColor: 0xf1e3c2,  // brilliant warm cream
    semiMajorAxisAU: 0.723,
    radiusAU: kmToAU(6_052),
    radiusKm: 6_052,
    axialTiltDeg: 177.36,
    orbitalVelocityKmS: 35.02,
    color: 0xc4b08a,
    textureKey: 'venus',
    isGasGiant: false,
    surfaceGravityG: 0.90,
    rotationPeriodHours: 5832.5,
    moons: 0,
    description: 'Thick sulfuric acid clouds, hellish surface',
    atmosphere: 'CO₂ (thick)',
    poleRaDeg: 272.76,
    poleDecDeg: 67.16,
    primeMeridianDegAtJ2000: 160.20,
    primeMeridianRateDegPerDay: -1.4813688,
    systemRadiusAU: 0.01,
  },
  {
    name: 'Earth',
    symbol: '\u2295',
    markerColor: 0x549bdf,  // ocean blue — enough to read as Earth, not a star
    semiMajorAxisAU: 1.000,
    radiusAU: kmToAU(6_378),
    radiusKm: 6_378,
    axialTiltDeg: 23.44,
    orbitalVelocityKmS: 29.78,
    color: 0x3a6ec0,
    textureKey: 'earthDay',
    isGasGiant: false,
    surfaceGravityG: 1.00,
    rotationPeriodHours: 23.93,
    moons: 1,
    description: 'Our home world',
    atmosphere: 'N₂ / O₂',
    poleRaDeg: 0,
    poleDecDeg: 90,
    primeMeridianDegAtJ2000: 190.147,
    primeMeridianRateDegPerDay: 360.9856235,
    systemRadiusAU: 0.01,
  },
  {
    name: 'Mars',
    symbol: '\u2642',
    markerColor: 0xd6825a,  // rust-butterscotch, the hue Mars actually shows
    semiMajorAxisAU: 1.524,
    radiusAU: kmToAU(3_396),
    radiusKm: 3_396,
    axialTiltDeg: 25.19,
    orbitalVelocityKmS: 24.08,
    color: 0x9a4a2a,
    textureKey: 'mars',
    isGasGiant: false,
    surfaceGravityG: 0.38,
    rotationPeriodHours: 24.62,
    moons: 2,
    description: 'The Red Planet, with polar ice caps',
    atmosphere: 'CO₂ (thin)',
    // IAU 2015 (Archinal et al. 2018; NAIF pck00011): the constant terms and
    // the 71,000-year terms, whose argument (79.398797°, 166.325722°,
    // 95.391654° + 0.5042615° per century) leaves them constant over the
    // window; without these the pole sat 1.6° off. Left out: the pole's
    // −0.109 T and −0.058 T drifts and the sub-0.0003° short terms.
    poleRaDeg: 317.269202 + 0.419057 * Math.sin((79.398797 * Math.PI) / 180),
    poleDecDeg: 54.432516 + 1.591274 * Math.cos((166.325722 * Math.PI) / 180),
    primeMeridianDegAtJ2000: 176.049863 + 0.584542 * Math.sin((95.391654 * Math.PI) / 180),
    primeMeridianRateDegPerDay: 350.891982443297,
    systemRadiusAU: 0.01,
  },
  {
    name: 'Jupiter',
    symbol: '\u2643',
    markerColor: 0xd9c19b,  // banded cream-tan
    semiMajorAxisAU: 5.203,
    radiusAU: kmToAU(71_492),
    radiusKm: 71_492,
    flattening: 1 - 66_854 / 71_492,   // polar 66,854 km (IAU WGCCRE, 1 bar)
    axialTiltDeg: 3.13,
    orbitalVelocityKmS: 13.07,
    color: 0xa89060,
    textureKey: 'jupiter',
    isGasGiant: true,
    surfaceGravityG: 2.53,
    rotationPeriodHours: 9.93,
    moons: 95,
    description: 'Gas giant, Great Red Spot, cloud bands',
    atmosphere: 'H₂ / He',
    poleRaDeg: 268.056595,
    poleDecDeg: 64.495303,
    primeMeridianDegAtJ2000: 284.95,
    primeMeridianRateDegPerDay: 870.536,
    systemRadiusAU: 0.032,
  },
  {
    name: 'Saturn',
    symbol: '\u2644',
    markerColor: 0xe3d3a4,  // pale gold
    semiMajorAxisAU: 9.588,
    radiusAU: kmToAU(60_268),
    radiusKm: 60_268,
    flattening: 1 - 54_364 / 60_268,   // polar 54,364 km (IAU WGCCRE, 1 bar)
    axialTiltDeg: 26.73,
    orbitalVelocityKmS: 9.69,
    color: 0xbfb08a,
    textureKey: 'saturn',
    isGasGiant: true,
    surfaceGravityG: 1.07,
    rotationPeriodHours: 10.66,
    moons: 274,
    description: 'Iconic ring system, pale gold gas giant',
    atmosphere: 'H₂ / He',
    poleRaDeg: 40.589,
    poleDecDeg: 83.537,
    primeMeridianDegAtJ2000: 38.90,
    primeMeridianRateDegPerDay: 810.7939024,
    systemRadiusAU: 0.036,
  },
  {
    name: 'Uranus',
    symbol: '\u26E2',
    markerColor: 0x8ccfd7,  // sea-green cyan, its own note between the blues
    semiMajorAxisAU: 19.191,
    radiusAU: kmToAU(25_559),
    radiusKm: 25_559,
    flattening: 1 - 24_973 / 25_559,   // polar 24,973 km (IAU WGCCRE, 1 bar)
    axialTiltDeg: 97.77,
    orbitalVelocityKmS: 6.81,
    color: 0x6aa0b8,
    textureKey: 'uranus',
    isGasGiant: true,
    surfaceGravityG: 0.89,
    rotationPeriodHours: 17.24,
    moons: 27,
    description: 'Ice giant tilted on its side, pale cyan',
    atmosphere: 'H₂ / He / CH₄',
    poleRaDeg: 257.311,
    poleDecDeg: -15.175,
    primeMeridianDegAtJ2000: 203.81,
    primeMeridianRateDegPerDay: -501.1600928,
    systemRadiusAU: 0.01,
  },
  {
    name: 'Neptune',
    symbol: '\u2646',
    markerColor: 0x5f8bda,  // deep azure, the bluest marker — unmistakably a world
    semiMajorAxisAU: 30.061,
    radiusAU: kmToAU(24_764),
    radiusKm: 24_764,
    flattening: 1 - 24_341 / 24_764,   // polar 24,341 km (IAU WGCCRE, 1 bar)
    axialTiltDeg: 29.56,
    orbitalVelocityKmS: 5.43,
    color: 0x2a4ab8,
    textureKey: 'neptune',
    isGasGiant: true,
    surfaceGravityG: 1.14,
    rotationPeriodHours: 16.11,
    moons: 14,
    description: 'Deep blue ice giant, strongest winds',
    atmosphere: 'H₂ / He / CH₄',
    // IAU 2015 (NAIF pck00011): the constant terms with the precession terms
    // (N = 357.85° + 52.316° per century) as they stood at J2000.
    poleRaDeg: 299.36 + 0.7 * Math.sin((357.85 * Math.PI) / 180),
    poleDecDeg: 43.46 - 0.51 * Math.cos((357.85 * Math.PI) / 180),
    primeMeridianDegAtJ2000: 249.978 - 0.48 * Math.sin((357.85 * Math.PI) / 180),
    primeMeridianRateDegPerDay: 541.1397757,
    rotationPrecession: {
      argumentDegAtJ2000: 357.85,
      argumentRateDegPerCentury: 52.316,
      raSinDeg: 0.7,
      decCosDeg: -0.51,
      meridianSinDeg: -0.48,
    },
    systemRadiusAU: 0.01,
  },
];

export const PLUTO: PlanetData = {
  name: 'Pluto',
  symbol: '\u2647',
  markerColor: 0xc9baa5,  // pale warm rock
  semiMajorAxisAU: 39.48,
  radiusAU: kmToAU(1_188),
  radiusKm: 1_188,
  axialTiltDeg: 119.6,
  orbitalVelocityKmS: 4.67,
  color: 0x9a8e7a,
  textureKey: 'pluto',
  isGasGiant: false,
  surfaceGravityG: 0.06,
  rotationPeriodHours: 153.3,
  moons: 5,
  description: 'Dwarf planet at the edge, icy surface',
  atmosphere: 'N₂ (thin)',
  // WGCCRE 2009 right-hand-rule convention (post-2006 dwarf-planet rules):
  // W = 302.695 + 56.3625225·d about this pole — the rate is POSITIVE by
  // construction (RHR derives the pole from the spin, so W can never run
  // backward). The retired pre-2006 convention used the anti-pole (313.02,
  // +9.09) with a negative rate; mixing the two (this pole, negative rate)
  // spins Pluto backward.
  poleRaDeg: 132.993,
  poleDecDeg: -6.163,
  primeMeridianDegAtJ2000: 302.695,
  primeMeridianRateDegPerDay: 56.3625225,
  systemRadiusAU: 0.02,
};

export const PLANETARIUM_BODIES: PlanetData[] = [...PLANETS, PLUTO];

export const ASTEROID_BELT = {
  innerAU: 2.1,
  outerAU: 3.3,
};

/** The speed of light, exact by the SI definition of the metre. */
export const LIGHT_SPEED_KM_PER_S = 299_792.458;
export const LIGHT_SPEED_AU_PER_S = LIGHT_SPEED_KM_PER_S / KM_PER_AU; // ~0.002 AU/s, an AU in ~499 s

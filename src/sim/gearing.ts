// The schematic movement's going train and motion work, as pure kinematics
// (M10a, decisions 43 and 44). It says how many teeth every wheel and pinion
// has, where each arbor stands, how high in the stack each mesh sits, and how
// every arbor turns when the glide wheel does. The simulation never reads it:
// it uses `GEAR_RATIO`, and this module is how the 3D view shows that the same
// ratio comes out of whole numbers of teeth (PHYSICS.md, D14).
//
// Everything here is exact in integers where it can be. Speeds are fractions
// of whole numbers, so "the train multiplies to GEAR_RATIO" is an equality,
// not a tolerance.

import type { ArborId, ArborPlacement, MeshSpec } from './types.ts';
import { TAU, wrapAngleRad } from './units.ts';

/** A speed ratio as a reduced fraction of whole numbers, with the sense of rotation. */
export interface Ratio {
  num: number;
  den: number;
  /** +1 turns the way the barrel does, −1 the other way. */
  sign: 1 | -1;
}

export interface Position {
  xM: number;
  yM: number;
}

/** Everything the 3D view needs to draw one side of one mesh. */
export interface GearGeometry {
  arbor: ArborId;
  teeth: number;
  layer: number;
  /** Where the tooth tips and roots stand, m. Addendum and dedendum are one and 1.25 modules. */
  pitchRadiusM: number;
  outerRadiusM: number;
  rootRadiusM: number;
  /** The angle of tooth 0 when the arbor's angle is 0, rad: what makes the teeth of a pair interleave. */
  phaseRad: number;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

function reduce(num: number, den: number, sign: 1 | -1): Ratio {
  const g = gcd(num, den);
  return { num: num / g, den: den / g, sign };
}

/** Pitch radius of a gear, m: module × teeth ÷ 2. */
export function pitchRadiusM(teeth: number, moduleM: number): number {
  return (moduleM * teeth) / 2;
}

/** Distance between the arbors of a mesh, m: module × (z₁ + z₂) ÷ 2. */
export function centreDistanceM(mesh: MeshSpec, moduleM: number): number {
  return (moduleM * (mesh.driver.teeth + mesh.driven.teeth)) / 2;
}

/**
 * Each arbor's speed as a multiple of the barrel's, exactly. A mesh turns its
 * driven gear the other way, by driver teeth ÷ driven teeth. Meshes are listed
 * driver first, so a driver's speed is always known when its mesh is met.
 */
export function speedRatiosToBarrel(meshes: readonly MeshSpec[]): ReadonlyMap<ArborId, Ratio> {
  const ratios = new Map<ArborId, Ratio>([['barrel', { num: 1, den: 1, sign: 1 }]]);
  for (const mesh of meshes) {
    const driver = ratios.get(mesh.driver.arbor);
    if (!driver) throw new Error(`${mesh.driver.arbor} drives a mesh before anything turns it`);
    if (ratios.has(mesh.driven.arbor)) throw new Error(`${mesh.driven.arbor} is driven twice`);
    ratios.set(
      mesh.driven.arbor,
      reduce(driver.num * mesh.driver.teeth, driver.den * mesh.driven.teeth, driver.sign === 1 ? -1 : 1),
    );
  }
  return ratios;
}

/**
 * How many times the glide wheel turns for each turn of `arbor`, exactly: the
 * arbor's speed ratio to the barrel, inverted and divided by the glide wheel's.
 * For the barrel this is `GEAR_RATIO`.
 */
export function glideTurnsPerTurn(arbor: ArborId, meshes: readonly MeshSpec[]): Ratio {
  const ratios = speedRatiosToBarrel(meshes);
  const own = ratios.get(arbor);
  const glide = ratios.get('glide');
  if (!own || !glide) throw new Error(`no ${own ? 'glide wheel' : arbor} in the train`);
  return reduce(glide.num * own.den, glide.den * own.num, own.sign === glide.sign ? 1 : -1);
}

/**
 * The angle of every arbor, rad, for a glide wheel at `glideAngleRad`. The
 * signs are the directions the arbors turn. A pure function of the glide
 * wheel's angle, so a widget can pass the simulation's angle straight in.
 */
export function arborAnglesRad(glideAngleRad: number, meshes: readonly MeshSpec[]): Record<ArborId, number> {
  const ratios = speedRatiosToBarrel(meshes);
  const glide = ratios.get('glide');
  if (!glide) throw new Error('no glide wheel in the train');
  const out = {} as Record<ArborId, number>;
  for (const [arbor, r] of ratios) {
    // angle_arbor = angle_glide × ratio_arbor ÷ ratio_glide, a quotient of
    // two fractions, so the integers multiply before anything is divided.
    const sign = r.sign === glide.sign ? 1 : -1;
    out[arbor] = (glideAngleRad * sign * (r.num * glide.den)) / (r.den * glide.num);
  }
  return out;
}

/** Where every arbor stands, m, in the plan of the movement seen from the dial. */
export function arborPositions(
  placements: readonly ArborPlacement[],
  meshes: readonly MeshSpec[],
  moduleM: number,
): ReadonlyMap<ArborId, Position> {
  const positions = new Map<ArborId, Position>();
  for (const p of placements) {
    if (p.anchor === null) {
      positions.set(p.arbor, { xM: 0, yM: 0 });
      continue;
    }
    const anchor = positions.get(p.anchor);
    if (!anchor) throw new Error(`${p.arbor} is placed against ${p.anchor}, which is not placed yet`);
    const mesh = meshes.find(
      (m) =>
        (m.driver.arbor === p.arbor && m.driven.arbor === p.anchor) ||
        (m.driven.arbor === p.arbor && m.driver.arbor === p.anchor),
    );
    if (!mesh) throw new Error(`${p.arbor} does not mesh with ${p.anchor}`);
    const d = centreDistanceM(mesh, moduleM);
    positions.set(p.arbor, {
      xM: anchor.xM + d * Math.cos(p.bearingRad),
      yM: anchor.yM + d * Math.sin(p.bearingRad),
    });
  }
  return positions;
}

/**
 * The geometry of both gears of one mesh, with the tooth phases that make
 * them interleave. At arbor angle 0 the driver has a tooth on the line of
 * centres and the driven gear has a gap there. Both then roll on, because the
 * driven angle is −(driver angle) × z₁ ÷ z₂: a driver turn of one tooth pitch
 * turns the driven gear by exactly one of its own.
 */
export function meshGeometry(
  mesh: MeshSpec,
  positions: ReadonlyMap<ArborId, Position>,
  moduleM: number,
): { driver: GearGeometry; driven: GearGeometry } {
  const a = positions.get(mesh.driver.arbor);
  const b = positions.get(mesh.driven.arbor);
  if (!a || !b) throw new Error('a mesh names an arbor that is not placed');
  const bearingRad = Math.atan2(b.yM - a.yM, b.xM - a.xM);
  const gear = (side: MeshSpec['driver'], phaseRad: number): GearGeometry => ({
    arbor: side.arbor,
    teeth: side.teeth,
    layer: mesh.layer,
    pitchRadiusM: pitchRadiusM(side.teeth, moduleM),
    outerRadiusM: pitchRadiusM(side.teeth, moduleM) + moduleM,
    rootRadiusM: pitchRadiusM(side.teeth, moduleM) - 1.25 * moduleM,
    phaseRad,
  });
  const drivenPitchRad = TAU / mesh.driven.teeth;
  return {
    driver: gear(mesh.driver, bearingRad),
    driven: gear(mesh.driven, wrapAngleRad(bearingRad + Math.PI - drivenPitchRad / 2)),
  };
}

/**
 * The two gears' tooth positions along their pitch circles, added and taken
 * modulo one tooth pitch: half a pitch when the teeth interleave (a tooth of
 * one opposite a gap of the other), for any pair of angles that obeys the
 * ratio. A tooth meeting a tooth would read 0. Used by the tests, and by
 * anything that wants to assert that drawn teeth never collide.
 */
export function meshOffsetM(
  pair: { driver: GearGeometry; driven: GearGeometry },
  driverAngleRad: number,
  drivenAngleRad: number,
  bearingRad: number,
): number {
  const { driver, driven } = pair;
  const pitchArcM = (TAU * driver.pitchRadiusM) / driver.teeth;
  // How far each gear's nearest tooth is from the line of centres, as an arc.
  const u1 = wrapAngleRad(bearingRad - driverAngleRad - driver.phaseRad) % (TAU / driver.teeth);
  const u2 = wrapAngleRad(bearingRad + Math.PI - drivenAngleRad - driven.phaseRad) % (TAU / driven.teeth);
  return (driver.pitchRadiusM * u1 + driven.pitchRadiusM * u2) % pitchArcM;
}

/**
 * Everything wrong with a layout, as sentences; empty if it is sound. Three
 * things must hold: the train fits inside the movement; two gears in one
 * plane of the stack either mesh or keep a tooth's height apart; and no
 * arbor's shaft, which runs through every plane from its lowest gear to its
 * highest (to the top of the stack, for one that carries a hand), pierces a
 * gear that is not its own. The hour wheel turns around the centre arbor on
 * purpose, so a gear coaxial with a shaft is exempt.
 */
export function layoutProblems(
  placements: readonly ArborPlacement[],
  meshes: readonly MeshSpec[],
  moduleM: number,
  movementRadiusM: number,
): string[] {
  const positions = arborPositions(placements, meshes, moduleM);
  const gears = meshes.flatMap((mesh) => {
    const pair = meshGeometry(mesh, positions, moduleM);
    return [pair.driver, pair.driven].map((g) => ({ g, mesh }));
  });
  const topLayer = Math.max(...meshes.map((m) => m.layer));
  const problems: string[] = [];
  const at = (arbor: ArborId): Position => {
    const p = positions.get(arbor);
    if (!p) throw new Error(`${arbor} is not placed`);
    return p;
  };
  for (const { g } of gears) {
    const p = at(g.arbor);
    const reachM = Math.hypot(p.xM, p.yM) + g.outerRadiusM;
    if (reachM > movementRadiusM)
      problems.push(`${g.arbor}'s ${g.teeth}-tooth gear reaches ${reachM} m, outside the movement`);
  }
  for (const [i, a] of gears.entries()) {
    for (const b of gears.slice(i + 1)) {
      if (a.g.layer !== b.g.layer) continue;
      const partners = a.mesh === b.mesh;
      const pa = at(a.g.arbor);
      const pb = at(b.g.arbor);
      const distanceM = Math.hypot(pa.xM - pb.xM, pa.yM - pb.yM);
      if (!partners && distanceM < a.g.outerRadiusM + b.g.outerRadiusM + moduleM) {
        problems.push(`${a.g.arbor}'s ${a.g.teeth} and ${b.g.arbor}'s ${b.g.teeth} overlap in layer ${a.g.layer}`);
      }
    }
  }
  for (const placement of placements) {
    const own = gears.filter(({ g }) => g.arbor === placement.arbor).map(({ g }) => g.layer);
    if (own.length === 0) continue;
    const low = Math.min(...own);
    const high = placement.hand ? topLayer : Math.max(...own);
    const shaft = at(placement.arbor);
    for (const { g } of gears) {
      if (g.arbor === placement.arbor || g.layer < low || g.layer > high) continue;
      const p = at(g.arbor);
      const distanceM = Math.hypot(p.xM - shaft.xM, p.yM - shaft.yM);
      if (distanceM < 1e-12) continue;
      if (distanceM < g.outerRadiusM + moduleM) {
        problems.push(
          `${placement.arbor}'s shaft passes through ${g.arbor}'s ${g.teeth}-tooth gear in layer ${g.layer}`,
        );
      }
    }
  }
  return problems;
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  arborAnglesRad,
  arborPositions,
  centreDistanceM,
  glideTurnsPerTurn,
  layoutProblems,
  meshGeometry,
  meshOffsetM,
  pitchRadiusM,
  speedRatiosToBarrel,
} from '../../src/sim/gearing.ts';
import {
  BARREL_TURNS_FULL,
  GEAR_RATIO,
  MOVEMENT_RADIUS_M,
  POWER_RESERVE_S,
  ROTOR_TARGET_OMEGA_RAD_S,
  ROTOR_TARGET_REV_S,
  TRAIN_EFFICIENCY,
  TRAIN_MESHES,
  TRAIN_MODULE_M,
  TRAIN_PLACEMENTS,
} from '../../src/sim/params.ts';
import { createRng } from '../../src/sim/rng.ts';
import type { ArborPlacement, MeshSpec } from '../../src/sim/types.ts';
import { TAU } from '../../src/sim/units.ts';

// M10a: the schematic movement's gearing. Every claim is exact or has its
// tolerance explained: ratios are integers, so they are compared as integers.

const GOING_TRAIN = TRAIN_MESHES.slice(0, 6);
const SECONDS_PER_REVOLUTION = (arbor: Parameters<typeof glideTurnsPerTurn>[0]) => {
  const r = glideTurnsPerTurn(arbor, TRAIN_MESHES);
  // Glide turns per arbor turn, over the glide wheel's turns per second.
  return r.num / r.den / ROTOR_TARGET_REV_S;
};

describe('the going train reproduces GEAR_RATIO', () => {
  it('turns the glide wheel exactly 2,073,600 ÷ 7 times per barrel turn, in integers', () => {
    const r = glideTurnsPerTurn('barrel', TRAIN_MESHES);
    expect(r).toEqual({ num: 2_073_600, den: 7, sign: 1 });
  });

  it('equals GEAR_RATIO to the last bit, since both divide the same two integers', () => {
    const r = glideTurnsPerTurn('barrel', TRAIN_MESHES);
    expect(r.num / r.den).toBe(GEAR_RATIO);
  });

  it('is the product of its six meshes, each a driver ÷ driven tooth count', () => {
    const num = GOING_TRAIN.reduce((n, m) => n * m.driver.teeth, 1);
    const den = GOING_TRAIN.reduce((n, m) => n * m.driven.teeth, 1);
    expect(num / den).toBe(GEAR_RATIO);
  });

  it('spends seven barrel turns on 72 h at 8 rev/s, the assumption D1 starts from', () => {
    const glideTurns = ROTOR_TARGET_REV_S * POWER_RESERVE_S;
    const r = glideTurnsPerTurn('barrel', TRAIN_MESHES);
    // 7 × 2,073,600 ÷ 7: the 7s cancel exactly in floating point.
    expect(BARREL_TURNS_FULL * (r.num / r.den)).toBe(glideTurns);
  });

  it('has six meshes in the going train, so TRAIN_EFFICIENCY is about 0.92 a mesh, inside "about 0.9"', () => {
    expect(GOING_TRAIN).toHaveLength(6);
    const perMesh = TRAIN_EFFICIENCY ** (1 / GOING_TRAIN.length);
    // D1 says "about 0.9" a mesh; 0.85 to 0.95 is the range a reader would
    // still call that. The efficiency itself must not move (it would move
    // every prediction), so this only pins the reconciliation D14 states.
    expect(perMesh).toBeGreaterThan(0.85);
    expect(perMesh).toBeLessThan(0.95);
  });
});

describe('the hands are geared exactly', () => {
  it('turns the seconds arbor once in 60 s at 8 rev/s', () => {
    expect(SECONDS_PER_REVOLUTION('seconds')).toBe(60);
  });

  it('turns the centre arbor once in 3,600 s', () => {
    expect(SECONDS_PER_REVOLUTION('centre')).toBe(3600);
  });

  it('turns the hour arbor once in 12 h', () => {
    expect(SECONDS_PER_REVOLUTION('hour')).toBe(12 * 3600);
  });

  it('puts the hour wheel exactly on the centre arbor, as a coaxial hour hand needs', () => {
    const positions = arborPositions(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M);
    const hour = positions.get('hour')!;
    // Two sums of floating point terms that are equal in exact arithmetic.
    expect(Math.hypot(hour.xM, hour.yM)).toBeLessThan(1e-12);
  });

  it('turns every arbor the other way from the one that drives it, and the hour hand with the minute hand', () => {
    const ratios = speedRatiosToBarrel(TRAIN_MESHES);
    for (const m of TRAIN_MESHES) {
      expect(ratios.get(m.driven.arbor)!.sign).toBe(-ratios.get(m.driver.arbor)!.sign);
    }
    expect(ratios.get('hour')!.sign).toBe(ratios.get('centre')!.sign);
    expect(ratios.get('glide')!.sign).toBe(ratios.get('barrel')!.sign);
  });
});

describe('arbor angles follow the glide wheel', () => {
  it('turns the barrel through 7 turns while the glide wheel turns 8 rev/s for 72 h', () => {
    const glideAngle = ROTOR_TARGET_OMEGA_RAD_S * POWER_RESERVE_S;
    const angles = arborAnglesRad(glideAngle, TRAIN_MESHES);
    // The angle is tens of millions of radians, so a relative 1e-12 is the
    // float's own resolution there.
    expect(angles.barrel / TAU).toBeCloseTo(BARREL_TURNS_FULL, 6);
    expect(angles.barrel).toBeGreaterThan(0);
  });

  it('turns the seconds arbor a full turn in 60 s of glide wheel turning at 8 rev/s', () => {
    const angles = arborAnglesRad(ROTOR_TARGET_OMEGA_RAD_S * 60, TRAIN_MESHES);
    expect(Math.abs(angles.seconds) / TAU).toBeCloseTo(1, 12);
    expect(angles.seconds).toBeLessThan(0);
  });

  it('is zero everywhere with the glide wheel at rest, and reverses with it', () => {
    const at0 = arborAnglesRad(0, TRAIN_MESHES);
    // Negative zero for the arbors that turn the other way: still no angle.
    for (const a of Object.values(at0)) expect(Math.abs(a)).toBe(0);
    const fwd = arborAnglesRad(3.7, TRAIN_MESHES);
    const back = arborAnglesRad(-3.7, TRAIN_MESHES);
    for (const k of Object.keys(fwd) as (keyof typeof fwd)[]) expect(back[k]).toBeCloseTo(-fwd[k], 15);
  });

  it('rejects a train whose driver has not been turned by anything yet', () => {
    const swapped = [TRAIN_MESHES[1]!, TRAIN_MESHES[0]!, ...TRAIN_MESHES.slice(2)];
    expect(() => arborAnglesRad(1, swapped)).toThrow(/before anything turns it/);
  });
});

describe('the layout', () => {
  const positions = arborPositions(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M);

  it('puts each meshing pair at module × (z₁ + z₂) ÷ 2 apart', () => {
    for (const m of TRAIN_MESHES) {
      const a = positions.get(m.driver.arbor)!;
      const b = positions.get(m.driven.arbor)!;
      const expected = (TRAIN_MODULE_M * (m.driver.teeth + m.driven.teeth)) / 2;
      expect(centreDistanceM(m, TRAIN_MODULE_M)).toBe(expected);
      // Positions are sums of a few millimetre terms; 1e-15 m is a billionth of a micron.
      expect(Math.hypot(a.xM - b.xM, a.yM - b.yM)).toBeCloseTo(expected, 15);
    }
  });

  it('is sound: it fits the movement, no two gears in a plane overlap, and no shaft pierces a gear', () => {
    expect(layoutProblems(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M, MOVEMENT_RADIUS_M)).toEqual([]);
  });

  it('keeps a mesh to a plane of its own, so each plane holds one pair', () => {
    const layers = TRAIN_MESHES.map((m) => m.layer);
    expect(new Set(layers).size).toBe(layers.length);
  });

  it('has an arbor for every gear and a placement for every arbor, each named once', () => {
    const arbors = new Set(TRAIN_MESHES.flatMap((m) => [m.driver.arbor, m.driven.arbor]));
    const placed = TRAIN_PLACEMENTS.map((p) => p.arbor);
    expect(new Set(placed).size).toBe(placed.length);
    expect(new Set(placed)).toEqual(arbors);
  });

  it('notices an overlap: moving the third arbor onto the barrel in the same plane is reported', () => {
    // Put two meshes in one plane, with their gears on top of each other.
    const crowded: MeshSpec[] = TRAIN_MESHES.map((m) => ({ ...m, layer: 0 }));
    expect(layoutProblems(TRAIN_PLACEMENTS, crowded, TRAIN_MODULE_M, MOVEMENT_RADIUS_M).join('\n')).toMatch(/overlap/);
  });

  it('notices a train that does not fit the movement', () => {
    expect(layoutProblems(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M, 0.005).join('\n')).toMatch(
      /outside the movement/,
    );
  });

  it('notices a shaft through a wheel: the seconds arbor, carrying its hand, set on top of the barrel', () => {
    const bad: ArborPlacement[] = TRAIN_PLACEMENTS.map((p) =>
      p.arbor === 'seconds' ? { ...p, anchor: 'third', bearingRad: 0 } : p,
    );
    const moved = arborPositions(bad, TRAIN_MESHES, TRAIN_MODULE_M);
    const problems = layoutProblems(
      // Slide the placement until the seconds arbor stands inside the barrel.
      bad.map((p) =>
        p.arbor === 'third' ? { ...p, bearingRad: Math.atan2(moved.get('barrel')!.yM, moved.get('barrel')!.xM) } : p,
      ),
      TRAIN_MESHES,
      TRAIN_MODULE_M,
      MOVEMENT_RADIUS_M,
    );
    expect(problems.length).toBeGreaterThan(0);
  });

  it('refuses a placement against an arbor that is not placed yet, or that it does not mesh with', () => {
    expect(() =>
      arborPositions([{ arbor: 'barrel', anchor: 'centre', bearingRad: 0 }], TRAIN_MESHES, TRAIN_MODULE_M),
    ).toThrow(/not placed yet/);
    expect(() =>
      arborPositions(
        [
          { arbor: 'centre', anchor: null, bearingRad: 0 },
          { arbor: 'glide', anchor: 'centre', bearingRad: 0 },
        ],
        TRAIN_MESHES,
        TRAIN_MODULE_M,
      ),
    ).toThrow(/does not mesh/);
  });
});

describe('the teeth interleave', () => {
  const positions = arborPositions(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M);

  it('has a tooth opposite a gap at every angle that obeys the ratio, in every mesh', () => {
    const rng = createRng(20261220);
    const halfPitchM = (TAU * pitchRadiusM(1, TRAIN_MODULE_M)) / 2 / 2;
    for (const mesh of TRAIN_MESHES) {
      const pair = meshGeometry(mesh, positions, TRAIN_MODULE_M);
      const a = positions.get(mesh.driver.arbor)!;
      const b = positions.get(mesh.driven.arbor)!;
      const bearing = Math.atan2(b.yM - a.yM, b.xM - a.xM);
      const pitchArcM = (TAU * pair.driver.pitchRadiusM) / pair.driver.teeth;
      // Both gears have the same pitch arc, π × module: that is what meshing means.
      expect(pitchArcM).toBeCloseTo(Math.PI * TRAIN_MODULE_M, 15);
      for (let i = 0; i < 50; i++) {
        const driverAngle = (rng() - 0.5) * 2000;
        const drivenAngle = (-driverAngle * mesh.driver.teeth) / mesh.driven.teeth;
        const offset = meshOffsetM(pair, driverAngle, drivenAngle, bearing);
        // Half a pitch arc is 0.236 mm; angles in the thousands of radians
        // cost about 1e-13 of rounding in the wrapped sums, so 1e-9 m (a
        // micron's thousandth) is generous without letting a quarter-pitch
        // error (0.1 mm) through.
        expect(offset).toBeCloseTo(pitchArcM / 2, 9);
      }
      expect(halfPitchM).toBeGreaterThan(0);
    }
  });

  it('would collide if the phases were not set: a driven gear turned by half a pitch reads as tooth on tooth', () => {
    const mesh = TRAIN_MESHES[0]!;
    const pair = meshGeometry(mesh, positions, TRAIN_MODULE_M);
    const a = positions.get(mesh.driver.arbor)!;
    const b = positions.get(mesh.driven.arbor)!;
    const bearing = Math.atan2(b.yM - a.yM, b.xM - a.xM);
    const off = meshOffsetM(pair, 0, TAU / mesh.driven.teeth / 2, bearing);
    // Tooth on tooth: the offset is 0 (or, wrapping, a whole pitch).
    const pitchArcM = Math.PI * TRAIN_MODULE_M;
    expect(Math.min(off, pitchArcM - off)).toBeLessThan(1e-9);
  });

  it('sizes a gear by its teeth: pitch radius, a module of addendum, 1.25 modules of dedendum', () => {
    const pair = meshGeometry(TRAIN_MESHES[0]!, positions, TRAIN_MODULE_M);
    expect(pair.driver.pitchRadiusM).toBeCloseTo(0.0054, 12);
    expect(pair.driver.outerRadiusM).toBeCloseTo(0.0054 + TRAIN_MODULE_M, 12);
    expect(pair.driver.rootRadiusM).toBeCloseTo(0.0054 - 1.25 * TRAIN_MODULE_M, 12);
    expect(pair.driver.layer).toBe(5);
  });
});

describe('PHYSICS.md prints the tables that params.ts defines', () => {
  const physics = readFileSync(join(import.meta.dirname, '..', '..', 'PHYSICS.md'), 'utf8');
  const section = physics.split("### The schematic movement's gearing")[1]?.split('\n### ')[0] ?? '';

  it('lists every mesh with its teeth, its plane, and its centre distance', () => {
    const rows = [...section.matchAll(/^\| (\d) \| (\w+) \| (\d+) \| (\w+) \| (\d+) \| (\d+) \| ([0-9.]+) \|$/gm)].map(
      (m) => ({
        n: Number(m[1]),
        driver: { arbor: m[2], teeth: Number(m[3]) },
        driven: { arbor: m[4], teeth: Number(m[5]) },
        layer: Number(m[6]),
        distanceMm: Number(m[7]),
      }),
    );
    expect(rows.map((r) => ({ driver: r.driver, driven: r.driven, layer: r.layer }))).toEqual(
      TRAIN_MESHES.map((m) => ({ driver: m.driver, driven: m.driven, layer: m.layer })),
    );
    expect(rows.map((r) => r.n)).toEqual(TRAIN_MESHES.map((_, i) => i + 1));
    TRAIN_MESHES.forEach((m, i) => {
      // The table shows three decimals of a millimetre.
      expect(rows[i]!.distanceMm).toBeCloseTo(centreDistanceM(m, TRAIN_MODULE_M) * 1000, 3);
    });
  });

  it('lists every arbor with where it is placed and its bearing in degrees', () => {
    const table = section.split('\n| Arbor |')[1] ?? '';
    const rows = table
      .split('\n')
      .slice(2)
      .filter((l) => l.startsWith('|'))
      .map((l) => l.split('|').map((c) => c.trim()))
      .map((c) => ({
        arbor: c[1],
        anchor: c[2] === 'the origin' ? null : c[2],
        bearingDeg: c[3] === '–' ? 0 : Number(c[3]),
        hand: c[4]!.replace('seconds hand', 'second').replace(' hand', '') || undefined,
      }));
    expect(rows).toHaveLength(TRAIN_PLACEMENTS.length);
    rows.forEach((r, i) => {
      const p = TRAIN_PLACEMENTS[i]!;
      expect(r.arbor).toBe(p.arbor);
      expect(r.anchor).toBe(p.anchor);
      expect(r.hand).toBe(p.hand);
      expect(r.bearingDeg).toBeCloseTo((p.bearingRad * 360) / TAU, 9);
    });
  });
});

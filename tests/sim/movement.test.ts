import { describe, expect, it } from 'vitest';
import { movementLayout } from '../../src/sim/movement.ts';
import { MOVEMENT_RADIUS_M, PLATE_RADIUS_M, TRAIN_MESHES, TRAIN_MODULE_M } from '../../src/sim/params.ts';
import { meshGeometry } from '../../src/sim/gearing.ts';

// The layout is assumptions, so what these tests assert is that the parts fit
// together: the plate holds the movement, the regulator's parts clear one
// another and the train's shafts, and the hands stay over the plate. A part
// moved in params.ts that breaks one of these fails here, not in review.

const layout = movementLayout();
/** Slack that is not a hairline: a tenth of a module, 15 µm. */
const CLEARANCE_M = 0.1 * TRAIN_MODULE_M;

const flat = (a: { xM: number; yM: number }, b: { xM: number; yM: number }) => Math.hypot(a.xM - b.xM, a.yM - b.yM);

describe('the schematic movement’s parts', () => {
  it('stands the plate one plane below the train, and the regulator behind the plate, with air between', () => {
    expect(layout.plate.zTopM).toBeLessThan(layout.gearBottomM(0));
    for (const part of [layout.magnet, layout.coil, layout.ic, layout.crystal]) {
      expect(part.zTopM).toBeLessThan(layout.plate.zBottomM);
    }
  });

  it('keeps the plate’s rim outside the movement, a rim wider than the train', () => {
    expect(PLATE_RADIUS_M).toBeGreaterThan(MOVEMENT_RADIUS_M);
  });

  it('keeps the whole regulator inside the plate, clear of the rim', () => {
    const parts: [string, number, number, number][] = [
      ['magnet', layout.magnet.xM, layout.magnet.yM, layout.magnet.radiusM],
      ['coil', layout.coil.xM, layout.coil.yM, layout.coil.radiusM],
      ['ic', layout.ic.xM, layout.ic.yM, layout.ic.sideM * Math.SQRT1_2],
      ['crystal', layout.crystal.xM, layout.crystal.yM, layout.crystal.lengthM / 2],
    ];
    for (const [name, x, y, reachM] of parts) {
      expect(Math.hypot(x, y) + reachM + layout.plate.strapWidthM, name).toBeLessThanOrEqual(PLATE_RADIUS_M);
    }
  });

  it('keeps the regulator’s parts clear of one another, in the plan', () => {
    const radiusOf = (name: string): number =>
      name === 'ic' ? layout.ic.sideM * Math.SQRT1_2 : name === 'crystal' ? layout.crystal.lengthM / 2 : 0;
    const all: [string, { xM: number; yM: number }, number][] = [
      ['magnet', layout.magnet, layout.magnet.radiusM],
      ['coil', layout.coil, layout.coil.radiusM],
      ['ic', layout.ic, radiusOf('ic')],
      ['crystal', layout.crystal, radiusOf('crystal')],
    ];
    for (const [i, [nameA, a, ra]] of all.entries()) {
      for (const [nameB, b, rb] of all.slice(i + 1)) {
        expect(flat(a, b), `${nameA} and ${nameB}`).toBeGreaterThan(ra + rb + CLEARANCE_M);
      }
    }
  });

  it('puts the magnet under the glide wheel’s arbor, so one shaft joins them', () => {
    const glide = layout.positions.get('glide');
    expect(glide).toBeDefined();
    expect(flat(layout.magnet, glide!)).toBe(0);
  });

  it('leaves the coil a gap from the magnet’s rim', () => {
    expect(flat(layout.coil, layout.magnet) - layout.magnet.radiusM - layout.coil.radiusM).toBeGreaterThan(CLEARANCE_M);
  });

  it('stands the hands one above the next, over the dial ring, over the train', () => {
    const { hour, minute, seconds } = layout.hands;
    expect(layout.dialRing.zBottomM).toBeGreaterThan(layout.trainTopM);
    expect(hour.zBottomM).toBeGreaterThan(layout.dialRing.zTopM);
    expect(minute.zBottomM).toBeGreaterThan(hour.zTopM);
    expect(seconds.zBottomM).toBeGreaterThan(minute.zTopM);
  });

  it('keeps every hand’s tip inside the plate whatever way it points', () => {
    for (const hand of Object.values(layout.hands)) {
      expect(Math.hypot(hand.xM, hand.yM) + hand.lengthM, hand.arbor).toBeLessThan(PLATE_RADIUS_M);
    }
  });

  it('puts the hour hand on the centre arbor’s axis, as D14 shows the hour wheel is', () => {
    expect(layout.hands.hour.xM).toBeCloseTo(0, 12);
    expect(layout.hands.hour.yM).toBeCloseTo(0, 12);
    expect(layout.hands.minute.xM).toBe(0);
  });

  it('keeps the train inside the dial ring’s inner edge', () => {
    for (const mesh of TRAIN_MESHES) {
      const pair = meshGeometry(mesh, layout.positions, TRAIN_MODULE_M);
      for (const g of [pair.driver, pair.driven]) {
        const p = layout.positions.get(g.arbor)!;
        expect(Math.hypot(p.xM, p.yM) + g.outerRadiusM).toBeLessThan(layout.dialRing.innerRadiusM);
      }
    }
  });
});

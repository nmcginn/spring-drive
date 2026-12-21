import { describe, expect, it } from 'vitest';
import { movementLayout } from '../../src/sim/movement.ts';
import { GEAR_THICKNESS_M, TRAIN_MESHES } from '../../src/sim/params.ts';
import {
  DIAL_RING_TIER,
  EXPLODED_TIER_GAP_M,
  EXPLOSION_MAX,
  PLATE_TIER,
  REGULATOR_TIER,
  TIER_COUNT,
  explodedParts,
  explodedSpanM,
  handTier,
  insideFootprint,
  labelledParts,
  layerTier,
  maxOffsetM,
  overlapInPlan,
  partZM,
  shaftRadiusM,
  tierOffsetM,
  type ExplodedPart,
} from '../../src/widgets/movement-3d/explode.ts';

const parts = explodedParts();
const byId = (id: string): ExplodedPart => {
  const p = parts.find((q) => q.id === id);
  if (!p) throw new Error(`no part ${id}`);
  return p;
};

/** Slider positions from 0 to the end, a twentieth apart: fine enough that a tier cannot cross another between two of them. */
const SLIDER = Array.from({ length: 21 }, (_, i) => (i / 20) * EXPLOSION_MAX);

/** Plan sampling step, m: 0.15 mm, a tenth of the narrowest part (the 1.2 mm strap) and a fifth of the thinnest shaft. */
const STEP_M = 0.15e-3;

/** The pairs of parts on different arbors that overlap in plan and in height, at `explosion`. */
function touching(explosion: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i];
      const b = parts[j];
      if (!a || !b) continue;
      // Parts fixed to one arbor are one rigid body: a gear on its own shaft is not a collision.
      if (a.arbor !== null && a.arbor === b.arbor) continue;
      const [a0, a1] = partZM(a, explosion);
      const [b0, b1] = partZM(b, explosion);
      // Touching faces are not overlap: a gear stands on the one below.
      if (a1 <= b0 || b1 <= a0) continue;
      if (overlapInPlan(a, b, STEP_M)) out.push([a.id, b.id].sort().join(' × '));
    }
  }
  return out.sort();
}

describe('where each tier stands', () => {
  it('leaves the movement exactly as it is with the slider at zero', () => {
    for (let t = 0; t < TIER_COUNT; t++) expect(Math.abs(tierOffsetM(t, 0))).toBe(0);
    const layout = movementLayout();
    const [low, high] = explodedSpanM(0);
    expect(low).toBeCloseTo(Math.min(layout.magnet.zBottomM, layout.crystal.zBottomM), 12);
    expect(high).toBeCloseTo(layout.hands.seconds.zTopM, 12);
  });

  it('spaces neighbouring tiers by the gap at the slider’s end, and never closer on the way', () => {
    for (let t = 1; t < TIER_COUNT; t++) {
      expect(tierOffsetM(t, 1) - tierOffsetM(t - 1, 1)).toBeCloseTo(EXPLODED_TIER_GAP_M, 15);
      for (const s of SLIDER) expect(tierOffsetM(t, s)).toBeGreaterThanOrEqual(tierOffsetM(t - 1, s));
    }
  });

  it('keeps the middle of the stack where it was, so the camera need not chase it', () => {
    expect(tierOffsetM((TIER_COUNT - 1) / 2, 1)).toBeCloseTo(0, 15);
    expect(tierOffsetM(0, 1)).toBeCloseTo(-tierOffsetM(TIER_COUNT - 1, 1), 15);
    expect(maxOffsetM(1)).toBeCloseTo(((TIER_COUNT - 1) / 2) * EXPLODED_TIER_GAP_M, 15);
  });

  it('clamps a slider beyond its ends, and reads a value that is not a finite number as zero', () => {
    expect(tierOffsetM(0, 7)).toBe(tierOffsetM(0, EXPLOSION_MAX));
    expect(tierOffsetM(0, -3)).toBeCloseTo(0, 15);
    expect(tierOffsetM(0, Number.NaN)).toBeCloseTo(0, 15);
    expect(tierOffsetM(0, Infinity)).toBeCloseTo(0, 15);
  });

  it('orders the tiers back to front: regulator, plate, the train’s planes, the dial ring, then the hands', () => {
    expect(REGULATOR_TIER).toBeLessThan(PLATE_TIER);
    expect(PLATE_TIER).toBeLessThan(layerTier(0));
    const top = Math.max(...TRAIN_MESHES.map((m) => m.layer));
    expect(layerTier(top)).toBeLessThan(DIAL_RING_TIER);
    expect(DIAL_RING_TIER).toBeLessThan(handTier(1));
    expect(handTier(3)).toBe(TIER_COUNT - 1);
  });

  it('puts every part in a tier that matches where it stands, so that stacking order is kept', () => {
    // A part's tier order must be its height order at rest, or an offset that grows with tier would push a part through a neighbour.
    const centres = parts
      .filter((p) => p.bottomTier === p.topTier)
      .map((p) => ({ tier: p.bottomTier, z: (p.zBottomM + p.zTopM) / 2, id: p.id }));
    for (const a of centres) {
      for (const b of centres) {
        if (a.tier < b.tier) expect(a.z, `${a.id} below ${b.id}`).toBeLessThan(b.z);
      }
    }
  });
});

describe('no part passes through another', () => {
  it('has, at rest, only the contacts the model is built with: meshing teeth, coaxial arbors, the glide shaft in the plate, and the minute hand over the seconds hand’s post', () => {
    const meshing = TRAIN_MESHES.map((m) =>
      [`gear:${m.driver.arbor}@${m.layer}`, `gear:${m.driven.arbor}@${m.layer}`].sort().join(' × '),
    );
    const expected = [
      ...meshing,
      // The glide wheel's shaft runs through the plate, which is its bearing.
      'plate × shaft:glide',
      // The hour wheel turns on a tube round the centre arbor, and the hour hand's post round the minute hand's: coaxial by design.
      'gear:hour@7 × shaft:centre',
      'hour-hand × shaft:centre:hand',
      'shaft:centre × shaft:hour',
      'shaft:centre:hand × shaft:hour:hand',
      // The seconds hand's post rises 6 mm from the centre, inside the 10 mm the minute hand sweeps, so the hand passes through
      // it whenever it points that way. This is the schematic's layout (decision 44), at rest as well as pulled apart.
      'minute-hand × shaft:seconds:hand',
    ].sort();
    expect(touching(0)).toEqual(expected);
  });

  it('never makes a new contact, at any slider position, from the first step to the last', () => {
    const atRest = touching(0);
    for (const s of SLIDER) expect(touching(s), `slider at ${s}`).toEqual(atRest);
  });

  it('never closes a gap that the movement has: a part wholly below another at rest stays at least as far below it', () => {
    for (const a of parts) {
      for (const b of parts) {
        const restGap = partZM(b, 0)[0] - partZM(a, 0)[1];
        if (restGap < 0) continue; // `a` is not wholly below `b` at rest
        for (const s of SLIDER) {
          // A hair for float rounding.
          expect(partZM(b, s)[0] - partZM(a, s)[1], `${a.id} below ${b.id} at ${s}`).toBeGreaterThanOrEqual(
            restGap - 1e-12,
          );
        }
      }
    }
  });

  it('stretches a shaft with the parts it joins, from its lowest tier to its highest, and never shrinks it', () => {
    const glide = byId('shaft:glide');
    expect(glide.bottomTier).toBe(REGULATOR_TIER);
    expect(glide.topTier).toBe(layerTier(0));
    const rest = partZM(glide, 0);
    for (const s of SLIDER) {
      const [low, high] = partZM(glide, s);
      expect(high - low).toBeGreaterThanOrEqual(rest[1] - rest[0] - 1e-12);
    }
    // At the end it spans exactly the tiers it joins: the magnet's tier back to the first plane.
    const [low, high] = partZM(glide, 1);
    expect(low).toBeCloseTo(movementLayout().magnet.zTopM + tierOffsetM(REGULATOR_TIER, 1), 12);
    expect(high).toBeCloseTo(movementLayout().gearBottomM(0) + GEAR_THICKNESS_M + tierOffsetM(layerTier(0), 1), 12);
  });

  it('keeps each shaft joined to the parts at its ends: a gear’s face and the hand’s underside stay on it', () => {
    const layout = movementLayout();
    for (const s of SLIDER) {
      const hand = byId('shaft:seconds:hand');
      expect(partZM(hand, s)[1]).toBeCloseTo(partZM(byId('seconds-hand'), s)[0], 12);
      const post = byId('shaft:hour:hand');
      expect(partZM(post, s)[1]).toBeCloseTo(partZM(byId('hour-hand'), s)[0], 12);
      // The top of the going train's shafts is the top of its highest plane.
      const topGear = byId('gear:hour@7');
      expect(partZM(byId('shaft:seconds'), s)[1]).toBeCloseTo(partZM(topGear, s)[1], 12);
    }
    expect(layout.trainTopM).toBeGreaterThan(0);
  });
});

describe('the parts, and their labels', () => {
  it('names each part once, in its part colour, and the plate and ring in none', () => {
    const labelled = labelledParts(parts);
    const names = labelled.map((p) => p.label);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'Glide wheel magnet',
        'Coil',
        'IC',
        'Quartz crystal',
        'Back plate',
        'Mainspring barrel',
        'Dial ring',
        'Hour hand',
        'Minute hand',
        'Seconds hand',
      ]),
    );
    expect(byId('coil').role).toBe('coil');
    expect(byId('ic').role).toBe('ic');
    expect(byId('crystal').role).toBe('crystal');
    expect(byId('magnet').role).toBe('glideWheel');
    expect(byId('mainspring').role).toBe('mainspring');
    expect(byId('minute-hand').role).toBe('hands');
    expect(byId('plate').role).toBeNull();
    expect(byId('dial-ring').role).toBeNull();
  });

  it('names the larger wheel of each of the train’s planes, so every plane has one label', () => {
    for (const mesh of TRAIN_MESHES) {
      const inPlane = labelledParts(parts).filter(
        (p) => p.role === 'train' && p.bottomTier === layerTier(mesh.layer) && p.id.startsWith('gear:'),
      );
      // The barrel's plane is named by its drum, the mainspring, not by a train label.
      const expected = mesh.driver.arbor === 'barrel' ? 0 : 1;
      expect(inPlane, `plane ${mesh.layer}`).toHaveLength(expected);
    }
    expect(byId('mainspring').bottomTier).toBe(layerTier(5));
  });

  it('anchors each label on its own part, at rest', () => {
    for (const p of labelledParts(parts)) {
      const [x, y, z] = p.anchorM;
      const [low, high] = partZM(p, 0);
      expect(z, p.id).toBeGreaterThanOrEqual(low - 1e-12);
      expect(z, p.id).toBeLessThanOrEqual(high + 1e-12);
      // The point is on one of the part's own shapes (a hand’s anchor is its pivot, inside its swept disc).
      expect(
        p.shapes.some((shape) => insideFootprint(shape, x, y)),
        p.id,
      ).toBe(true);
    }
  });

  it('makes the shaft thinner than any pinion’s root, so it can pass through one', () => {
    expect(shaftRadiusM()).toBeGreaterThan(0);
    for (const p of parts.filter((q) => q.id.startsWith('gear:'))) {
      expect(shaftRadiusM()).toBeLessThan(p.shapes[0] && p.shapes[0].kind === 'disc' ? p.shapes[0].radiusM : 0);
    }
  });
});

describe('footprints', () => {
  it('knows a rotated strap from the plane around it', () => {
    const strap = { kind: 'box', xM: 0, yM: 0, halfXM: 15e-3, halfYM: 0.6e-3, rotationRad: Math.PI / 4 } as const;
    expect(insideFootprint(strap, 10e-3, 10e-3)).toBe(true);
    expect(insideFootprint(strap, 10e-3, -10e-3)).toBe(false);
  });
});

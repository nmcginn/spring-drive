// The exploded view (M10c): how far each part of the movement moves along its
// axis as the reader pulls it apart, and which parts are there to be named.
// Pure, so that the guarantee that matters (no two parts pass through one
// another, at any position of the slider) is a test and not a hope.
//
// The rule is one line. The movement is a stack of *tiers* from the back to
// the dial: the regulator, the back plate, the train's eight planes, the dial
// ring, and the three hands. A tier moves by its rank times a pitch, measured
// from the middle of the stack, and the offsets grow with rank. Two parts in
// different tiers that stood one above the other can therefore only move
// further apart; two in one tier move together and keep their places. An arbor
// is a rod through several tiers, so its shaft is drawn from its lowest part's
// tier to its highest's, and stretches as they part, like a thread through
// beads.
//
// The sizes here are drawing choices, like `movement.ts`'s, and nothing in the
// simulation reads them. They are not in `params.ts` because they are not
// parts of the watch, not even of the schematic: they are how far the
// schematic is pulled apart.

import { meshGeometry } from '../../sim/gearing.ts';
import { movementLayout, type MovementLayout } from '../../sim/movement.ts';
import { GEAR_THICKNESS_M, TRAIN_MESHES, TRAIN_MODULE_M } from '../../sim/params.ts';
import type { ArborId } from '../../sim/types.ts';
import type { Role } from '../shared/colours.ts';

/** Radius of an arbor's shaft, as a share of the narrowest pinion's root radius. */
export const SHAFT_SHARE = 0.4;

/** The hour wheel's tube, as a multiple of a shaft's radius: it turns on a tube round the centre arbor's shaft. */
export const HOUR_TUBE_SCALE = 1.6;

/** How far apart neighbouring tiers stand when the slider is at its end, m. About 4× the stack's own pitch, so that every plane has air above and below it, and the whole is still no taller than it is wide. */
export const EXPLODED_TIER_GAP_M = 2e-3;

/** The slider's range: 0 is the movement as it is, 1 is every tier a full gap from the next. */
export const EXPLOSION_MAX = 1;

/** A shape in the plan, for asking whether two parts could touch. */
export type Footprint =
  | { kind: 'disc'; xM: number; yM: number; radiusM: number }
  | { kind: 'ring'; outerRadiusM: number; innerRadiusM: number }
  /** A rectangle centred at (x, y), `halfXM` and `halfYM` out along its axes, turned `rotationRad` about its centre. */
  | { kind: 'box'; xM: number; yM: number; halfXM: number; halfYM: number; rotationRad: number };

export interface ExplodedPart {
  id: string;
  /** What the reader is told it is, or null for a part with no label of its own (a pinion goes with its wheel's). */
  label: string | null;
  /** The part colour of its label, or null for the plate and dial ring, which belong to no part (decision 40). */
  role: Role | null;
  /** The tiers its bottom and its top belong to. Equal, except for a shaft. */
  bottomTier: number;
  topTier: number;
  zBottomM: number;
  zTopM: number;
  /** The arbor the part is fixed to, if any: parts on one arbor never collide with each other. */
  arbor: ArborId | null;
  shapes: Footprint[];
  /** The point that the label's leader runs to, at the movement as it is. */
  anchorM: readonly [number, number, number];
}

// ---- Tiers ------------------------------------------------------------------

export const REGULATOR_TIER = 0;
export const PLATE_TIER = 1;
const FIRST_LAYER_TIER = 2;

const TOP_LAYER = Math.max(...TRAIN_MESHES.map((m) => m.layer));

/** The tier of the train's plane `layer`. */
export function layerTier(layer: number): number {
  return FIRST_LAYER_TIER + layer;
}
export const DIAL_RING_TIER = layerTier(TOP_LAYER) + 1;
/** The tier of a hand of `rank` 1 (the hour hand), 2 (minute), or 3 (seconds): they stand one above another over the ring. */
export function handTier(rank: 1 | 2 | 3): number {
  return DIAL_RING_TIER + rank;
}
export const TIER_COUNT = handTier(3) + 1;

/**
 * How far tier `tier` stands from where it is at rest, m, for the slider at
 * `explosion` (0 to `EXPLOSION_MAX`). Measured from the middle of the stack,
 * so that the whole stays about where it was and the camera need not chase it.
 */
export function tierOffsetM(tier: number, explosion: number): number {
  const e = Math.min(EXPLOSION_MAX, Math.max(0, Number.isFinite(explosion) ? explosion : 0));
  return (tier - (TIER_COUNT - 1) / 2) * EXPLODED_TIER_GAP_M * e;
}

/** The most any tier moves, m: the end tiers, at the slider's `explosion`. */
export function maxOffsetM(explosion: number): number {
  return Math.max(Math.abs(tierOffsetM(0, explosion)), Math.abs(tierOffsetM(TIER_COUNT - 1, explosion)));
}

/** The span in z that the exploded movement fills, m, for the camera to fit: its parts' lowest bottom to their highest top. */
export function explodedSpanM(explosion: number, parts: readonly ExplodedPart[] = explodedParts()): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  for (const p of parts) {
    low = Math.min(low, partZM(p, explosion)[0]);
    high = Math.max(high, partZM(p, explosion)[1]);
  }
  return [low, high];
}

/** A part's interval in z at `explosion`: each end moves with its own tier, which is how a shaft stretches. */
export function partZM(part: ExplodedPart, explosion: number): [number, number] {
  return [part.zBottomM + tierOffsetM(part.bottomTier, explosion), part.zTopM + tierOffsetM(part.topTier, explosion)];
}

// ---- The parts --------------------------------------------------------------

/** The arbor's radius of shaft, m. */
export function shaftRadiusM(): number {
  const roots = TRAIN_MESHES.flatMap((m) => {
    const pair = meshGeometry(m, movementLayout().positions, TRAIN_MODULE_M);
    return [pair.driver.rootRadiusM, pair.driven.rootRadiusM];
  });
  return Math.min(...roots) * SHAFT_SHARE;
}

const ARBOR_NAMES: Record<ArborId, string> = {
  barrel: 'Barrel',
  centre: 'Centre wheel',
  third: 'Third wheel',
  seconds: 'Seconds wheel',
  fifth: 'Fifth wheel',
  sixth: 'Sixth wheel',
  glide: 'Glide pinion',
  minute: 'Minute wheel',
  hour: 'Hour wheel',
};

/** The arbors that turn a hand, and the hand's rank over the dial ring. */
const HAND_RANK: Partial<Record<ArborId, 1 | 2 | 3>> = { hour: 1, centre: 2, seconds: 3 };

/** The parts of the movement, in their tiers, with their footprints and what they are called. */
export function explodedParts(layout: MovementLayout = movementLayout()): ExplodedPart[] {
  const parts: ExplodedPart[] = [];
  const pos = (arbor: ArborId): { xM: number; yM: number } => {
    const p = layout.positions.get(arbor);
    if (!p) throw new Error(`${arbor} is not placed`);
    return p;
  };

  // The regulator, behind the plate.
  const flat = (
    id: string,
    label: string,
    role: Role,
    slab: { xM: number; yM: number; zBottomM: number; zTopM: number },
    shape: Footprint,
    arbor: ArborId | null = null,
  ): void => {
    parts.push({
      id,
      label,
      role,
      bottomTier: REGULATOR_TIER,
      topTier: REGULATOR_TIER,
      zBottomM: slab.zBottomM,
      zTopM: slab.zTopM,
      arbor,
      shapes: [shape],
      anchorM: [slab.xM, slab.yM, slab.zBottomM],
    });
  };
  flat(
    'magnet',
    'Glide wheel magnet',
    'glideWheel',
    layout.magnet,
    {
      kind: 'disc',
      xM: layout.magnet.xM,
      yM: layout.magnet.yM,
      radiusM: layout.magnet.radiusM,
    },
    'glide',
  );
  flat('coil', 'Coil', 'coil', layout.coil, {
    kind: 'disc',
    xM: layout.coil.xM,
    yM: layout.coil.yM,
    radiusM: layout.coil.radiusM,
  });
  flat('ic', 'IC', 'ic', layout.ic, {
    kind: 'box',
    xM: layout.ic.xM,
    yM: layout.ic.yM,
    halfXM: layout.ic.sideM / 2,
    halfYM: layout.ic.sideM / 2,
    rotationRad: 0,
  });
  flat('crystal', 'Quartz crystal', 'crystal', layout.crystal, {
    kind: 'box',
    xM: layout.crystal.xM,
    yM: layout.crystal.yM,
    halfXM: layout.crystal.diameterM / 2,
    halfYM: layout.crystal.lengthM / 2,
    rotationRad: 0,
  });

  // The back plate: a rim and two straps, each the width of the plate.
  const plate = layout.plate;
  parts.push({
    id: 'plate',
    label: 'Back plate',
    role: null,
    bottomTier: PLATE_TIER,
    topTier: PLATE_TIER,
    zBottomM: plate.zBottomM,
    zTopM: plate.zTopM,
    arbor: null,
    shapes: [
      { kind: 'ring', outerRadiusM: plate.radiusM, innerRadiusM: plate.radiusM - plate.strapWidthM },
      ...[Math.PI / 4, (3 * Math.PI) / 4].map((rotationRad): Footprint => ({
        kind: 'box',
        xM: 0,
        yM: 0,
        halfXM: plate.radiusM,
        halfYM: plate.strapWidthM / 2,
        rotationRad,
      })),
    ],
    anchorM: [plate.radiusM - plate.strapWidthM / 2, 0, plate.zTopM],
  });

  // The train's gears. The larger wheel of each plane is the one that is named.
  const arborZ = new Map<ArborId, { low: number; high: number; lowTier: number; highTier: number }>();
  for (const spec of TRAIN_MESHES) {
    const pair = meshGeometry(spec, layout.positions, TRAIN_MODULE_M);
    const larger = pair.driver.teeth >= pair.driven.teeth ? pair.driver : pair.driven;
    for (const g of [pair.driver, pair.driven]) {
      const bottom = layout.gearBottomM(g.layer);
      const p = pos(g.arbor);
      const named = g === larger && g.arbor !== 'barrel';
      parts.push({
        id: `gear:${g.arbor}@${g.layer}`,
        label: named ? ARBOR_NAMES[g.arbor] : null,
        role: 'train',
        bottomTier: layerTier(g.layer),
        topTier: layerTier(g.layer),
        zBottomM: bottom,
        zTopM: bottom + GEAR_THICKNESS_M,
        arbor: g.arbor,
        shapes: [{ kind: 'disc', xM: p.xM, yM: p.yM, radiusM: g.outerRadiusM }],
        anchorM: [p.xM, p.yM, bottom + GEAR_THICKNESS_M],
      });
      const span = arborZ.get(g.arbor);
      if (!span) {
        arborZ.set(g.arbor, {
          low: bottom,
          high: bottom + GEAR_THICKNESS_M,
          lowTier: layerTier(g.layer),
          highTier: layerTier(g.layer),
        });
      } else {
        if (bottom < span.low) Object.assign(span, { low: bottom, lowTier: layerTier(g.layer) });
        if (bottom + GEAR_THICKNESS_M > span.high)
          Object.assign(span, { high: bottom + GEAR_THICKNESS_M, highTier: layerTier(g.layer) });
      }
    }
    if (spec.driver.arbor === 'barrel') {
      // The drum over the barrel's gear stands for the mainspring inside it.
      const g = pair.driver;
      const p = pos('barrel');
      const bottom = layout.gearBottomM(g.layer) + GEAR_THICKNESS_M;
      parts.push({
        id: 'mainspring',
        label: 'Mainspring barrel',
        role: 'mainspring',
        bottomTier: layerTier(g.layer),
        topTier: layerTier(g.layer),
        zBottomM: bottom,
        zTopM: bottom + GEAR_THICKNESS_M,
        arbor: 'barrel',
        shapes: [{ kind: 'disc', xM: p.xM, yM: p.yM, radiusM: g.rootRadiusM * 0.85 }],
        anchorM: [p.xM, p.yM, bottom + GEAR_THICKNESS_M],
      });
    }
  }

  // The dial ring and the hands over it.
  const ring = layout.dialRing;
  parts.push({
    id: 'dial-ring',
    label: 'Dial ring',
    role: null,
    bottomTier: DIAL_RING_TIER,
    topTier: DIAL_RING_TIER,
    zBottomM: ring.zBottomM,
    zTopM: ring.zTopM,
    arbor: null,
    shapes: [{ kind: 'ring', outerRadiusM: ring.radiusM, innerRadiusM: ring.innerRadiusM }],
    anchorM: [-(ring.radiusM + ring.innerRadiusM) / 2, 0, ring.zTopM],
  });
  const hands: [string, string, 1 | 2 | 3, MovementLayout['hands']['hour']][] = [
    ['hour-hand', 'Hour hand', 1, layout.hands.hour],
    ['minute-hand', 'Minute hand', 2, layout.hands.minute],
    ['seconds-hand', 'Seconds hand', 3, layout.hands.seconds],
  ];
  for (const [id, label, rank, hand] of hands) {
    parts.push({
      id,
      label,
      role: 'hands',
      bottomTier: handTier(rank),
      topTier: handTier(rank),
      zBottomM: hand.zBottomM,
      zTopM: hand.zTopM,
      arbor: hand.arbor,
      // A hand sweeps a disc as it turns, so that is the footprint that has to stay clear.
      shapes: [{ kind: 'disc', xM: hand.xM, yM: hand.yM, radiusM: hand.lengthM }],
      anchorM: [hand.xM, hand.yM, hand.zTopM],
    });
  }

  // The shafts: each arbor's rod, from its lowest part to its highest. An arbor with a hand has a second
  // rod, in the hands' colour, from the top of the train to the hand.
  const radius = shaftRadiusM();
  const trainTier = layerTier(TOP_LAYER);
  for (const [arbor, span] of arborZ) {
    const p = pos(arbor);
    const rank = HAND_RANK[arbor];
    const shape: Footprint = {
      kind: 'disc',
      xM: p.xM,
      yM: p.yM,
      radiusM: radius * (arbor === 'hour' ? HOUR_TUBE_SCALE : 1),
    };
    if (arbor === 'glide') {
      // The glide wheel's shaft runs from its magnet, behind the plate, through the whole train's lowest plane.
      parts.push({
        id: 'shaft:glide',
        label: null,
        role: 'glideWheel',
        bottomTier: REGULATOR_TIER,
        topTier: span.highTier,
        zBottomM: layout.magnet.zTopM,
        zTopM: span.high,
        arbor,
        shapes: [shape],
        anchorM: [p.xM, p.yM, span.high],
      });
      continue;
    }
    const top = rank === undefined ? span.high : layout.trainTopM;
    parts.push({
      id: `shaft:${arbor}`,
      label: null,
      role: 'train',
      bottomTier: span.lowTier,
      topTier: rank === undefined ? span.highTier : trainTier,
      zBottomM: span.low,
      zTopM: top,
      arbor,
      shapes: [shape],
      anchorM: [p.xM, p.yM, top],
    });
    if (rank !== undefined) {
      const hand = Object.values(layout.hands).find((h) => h.arbor === arbor);
      if (!hand) throw new Error(`${arbor} has no hand`);
      parts.push({
        id: `shaft:${arbor}:hand`,
        label: null,
        role: 'hands',
        bottomTier: trainTier,
        topTier: handTier(rank),
        zBottomM: layout.trainTopM,
        zTopM: hand.zBottomM,
        arbor,
        shapes: [shape],
        anchorM: [p.xM, p.yM, hand.zBottomM],
      });
    }
  }
  return parts;
}

/** Only the parts that carry a label, in the order that they should keep when two want the same place. */
export function labelledParts(parts: readonly ExplodedPart[] = explodedParts()): ExplodedPart[] {
  return parts.filter((p) => p.label !== null);
}

// ---- Plan geometry, for the no-collision check ------------------------------

/** Whether the point (x, y) lies inside the shape. */
export function insideFootprint(shape: Footprint, x: number, y: number): boolean {
  switch (shape.kind) {
    case 'disc':
      return Math.hypot(x - shape.xM, y - shape.yM) <= shape.radiusM;
    case 'ring': {
      const r = Math.hypot(x, y);
      return r <= shape.outerRadiusM && r >= shape.innerRadiusM;
    }
    case 'box': {
      const dx = x - shape.xM;
      const dy = y - shape.yM;
      const cos = Math.cos(shape.rotationRad);
      const sin = Math.sin(shape.rotationRad);
      // Into the box's own axes.
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      return Math.abs(u) <= shape.halfXM && Math.abs(v) <= shape.halfYM;
    }
  }
}

/** A box that surely holds the shape: [x0, y0, x1, y1]. */
export function footprintBounds(shape: Footprint): [number, number, number, number] {
  switch (shape.kind) {
    case 'disc':
      return [shape.xM - shape.radiusM, shape.yM - shape.radiusM, shape.xM + shape.radiusM, shape.yM + shape.radiusM];
    case 'ring':
      return [-shape.outerRadiusM, -shape.outerRadiusM, shape.outerRadiusM, shape.outerRadiusM];
    case 'box': {
      const r = Math.hypot(shape.halfXM, shape.halfYM);
      return [shape.xM - r, shape.yM - r, shape.xM + r, shape.yM + r];
    }
  }
}

/**
 * Whether two parts' footprints overlap in the plan, found by sampling points
 * `stepM` apart over where their bounding boxes meet. Exact enough for shapes
 * many steps wide, which every part is.
 */
export function overlapInPlan(a: ExplodedPart, b: ExplodedPart, stepM: number): boolean {
  for (const sa of a.shapes) {
    for (const sb of b.shapes) {
      const [ax0, ay0, ax1, ay1] = footprintBounds(sa);
      const [bx0, by0, bx1, by1] = footprintBounds(sb);
      const x0 = Math.max(ax0, bx0);
      const x1 = Math.min(ax1, bx1);
      const y0 = Math.max(ay0, by0);
      const y1 = Math.min(ay1, by1);
      if (x0 > x1 || y0 > y1) continue;
      for (let x = x0; x <= x1 + 1e-12; x += stepM) {
        for (let y = y0; y <= y1 + 1e-12; y += stepM) {
          if (insideFootprint(sa, x, y) && insideFootprint(sb, x, y)) return true;
        }
      }
    }
  }
  return false;
}

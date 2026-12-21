// Where every part of the schematic movement stands in space, as pure
// geometry (M10b, decision 44): the train's planes from `gearing.ts`, and
// around them the back plate, the regulator behind it, the dial ring, and the
// hands. The 3D view draws exactly this; the tests check that it fits
// together. Nothing in the simulation reads it.
//
// Axes: x and y are the plan, seen from the dial, and z rises from the
// train's lowest plane towards the dial. All lengths are metres.

import { arborPositions, type Position } from './gearing.ts';
import {
  COIL_BEARING_RAD,
  COIL_DISTANCE_M,
  COIL_HEIGHT_M,
  COIL_RADIUS_M,
  CRYSTAL_CENTRE_M,
  CRYSTAL_DIAMETER_M,
  CRYSTAL_LENGTH_M,
  DIAL_RING_WIDTH_M,
  GEAR_THICKNESS_M,
  HAND_RISE_M,
  HAND_WIDTH_M,
  HOUR_HAND_LENGTH_M,
  IC_CENTRE_M,
  IC_SIDE_M,
  IC_THICKNESS_M,
  LAYER_PITCH_M,
  MAGNET_RADIUS_M,
  MAGNET_THICKNESS_M,
  MINUTE_HAND_LENGTH_M,
  PLATE_DEPTH_LAYERS,
  PLATE_RADIUS_M,
  PLATE_STRAP_WIDTH_M,
  PLATE_THICKNESS_M,
  REGULATOR_GAP_M,
  SECONDS_HAND_LENGTH_M,
  TRAIN_MESHES,
  TRAIN_MODULE_M,
  TRAIN_PLACEMENTS,
} from './params.ts';
import type { ArborId } from './types.ts';

/** A flat part: a disc or a block, by where it stands and the interval of z it fills. */
export interface Slab {
  xM: number;
  yM: number;
  zBottomM: number;
  zTopM: number;
}

export interface Disc extends Slab {
  radiusM: number;
}

export interface Hand extends Slab {
  /** The arbor it turns on. */
  arbor: ArborId;
  lengthM: number;
  widthM: number;
}

export interface MovementLayout {
  /** Every arbor's place in the plan. */
  positions: ReadonlyMap<ArborId, Position>;
  /** The lowest z of the gears in plane `layer`. */
  gearBottomM: (layer: number) => number;
  /** The highest z of any gear. */
  trainTopM: number;
  plate: { radiusM: number; zBottomM: number; zTopM: number; strapWidthM: number };
  magnet: Disc;
  coil: Disc;
  ic: Slab & { sideM: number };
  crystal: Slab & { lengthM: number; diameterM: number };
  dialRing: { radiusM: number; innerRadiusM: number; zBottomM: number; zTopM: number };
  hands: { hour: Hand; minute: Hand; seconds: Hand };
}

/** The plane of the stack as a function of its number: where its gears' bottoms stand. */
export function gearBottomM(layer: number): number {
  return layer * LAYER_PITCH_M;
}

export function movementLayout(): MovementLayout {
  const positions = arborPositions(TRAIN_PLACEMENTS, TRAIN_MESHES, TRAIN_MODULE_M);
  const at = (arbor: ArborId): Position => {
    const p = positions.get(arbor);
    if (!p) throw new Error(`${arbor} is not placed`);
    return p;
  };
  const topLayer = Math.max(...TRAIN_MESHES.map((m) => m.layer));
  const trainTopM = gearBottomM(topLayer) + GEAR_THICKNESS_M;

  const plateTopM = -(PLATE_DEPTH_LAYERS * LAYER_PITCH_M) + PLATE_THICKNESS_M;
  const plateBottomM = plateTopM - PLATE_THICKNESS_M;
  // The regulator hangs behind the plate: every part's top stands a gap below its underside.
  const regulatorTopM = plateBottomM - REGULATOR_GAP_M;

  const glide = at('glide');
  const coilCentre = {
    xM: glide.xM + COIL_DISTANCE_M * Math.cos(COIL_BEARING_RAD),
    yM: glide.yM + COIL_DISTANCE_M * Math.sin(COIL_BEARING_RAD),
  };

  const ringBottomM = gearBottomM(topLayer + 1);
  const ringTopM = ringBottomM + GEAR_THICKNESS_M;
  const hand = (arbor: ArborId, rank: number, lengthM: number): Hand => ({
    arbor,
    xM: at(arbor).xM,
    yM: at(arbor).yM,
    zBottomM: ringTopM + rank * HAND_RISE_M,
    zTopM: ringTopM + rank * HAND_RISE_M + GEAR_THICKNESS_M,
    lengthM,
    widthM: HAND_WIDTH_M,
  });

  return {
    positions,
    gearBottomM,
    trainTopM,
    plate: { radiusM: PLATE_RADIUS_M, zBottomM: plateBottomM, zTopM: plateTopM, strapWidthM: PLATE_STRAP_WIDTH_M },
    magnet: {
      xM: glide.xM,
      yM: glide.yM,
      radiusM: MAGNET_RADIUS_M,
      zTopM: regulatorTopM,
      zBottomM: regulatorTopM - MAGNET_THICKNESS_M,
    },
    coil: {
      ...coilCentre,
      radiusM: COIL_RADIUS_M,
      zTopM: regulatorTopM,
      zBottomM: regulatorTopM - COIL_HEIGHT_M,
    },
    ic: {
      xM: IC_CENTRE_M[0],
      yM: IC_CENTRE_M[1],
      sideM: IC_SIDE_M,
      zTopM: regulatorTopM,
      zBottomM: regulatorTopM - IC_THICKNESS_M,
    },
    crystal: {
      xM: CRYSTAL_CENTRE_M[0],
      yM: CRYSTAL_CENTRE_M[1],
      lengthM: CRYSTAL_LENGTH_M,
      diameterM: CRYSTAL_DIAMETER_M,
      zTopM: regulatorTopM,
      zBottomM: regulatorTopM - CRYSTAL_DIAMETER_M,
    },
    dialRing: {
      radiusM: PLATE_RADIUS_M,
      innerRadiusM: PLATE_RADIUS_M - DIAL_RING_WIDTH_M,
      zBottomM: ringBottomM,
      zTopM: ringTopM,
    },
    hands: {
      hour: hand('hour', 1, HOUR_HAND_LENGTH_M),
      minute: hand('centre', 2, MINUTE_HAND_LENGTH_M),
      seconds: hand('seconds', 3, SECONDS_HAND_LENGTH_M),
    },
  };
}

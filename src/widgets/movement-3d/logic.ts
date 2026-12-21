// Everything the movement widget decides, other than drawing: the regulated
// simulation that turns the train, the arbors' angles, which wheels are too
// fast to draw sharp, the camera's pose and how a drag, a key, or a preset
// changes it, and what the readouts say. Pure, so none of it needs WebGL.
//
// The simulation is `src/sim/detailed.ts`, regulated from full wind and
// opening already locked, as the loop widget does (decision 29). The train
// is `gearing.ts`: every arbor's angle is a function of the glide wheel's
// angle alone, so the 3D view cannot show a train that disagrees with the
// simulation's `GEAR_RATIO`. The parts around it are `movement.ts`.

import { MAX_FRAME_DT_S } from '../../runtime/scheduler.ts';
import { createAveragedState, detailedFromAveraged } from '../../sim/averaged.ts';
import { advanceSteps } from '../../sim/detailed.ts';
import { arborAnglesRad, glideTurnsPerTurn } from '../../sim/gearing.ts';
import { movementLayout } from '../../sim/movement.ts';
import { PLATE_RADIUS_M, TRAIN_MESHES } from '../../sim/params.ts';
import type { ArborId, SimControls, SimParams, SimState } from '../../sim/types.ts';
import { TAU, degToRad, radSToRevS, wrapAngleRad } from '../../sim/units.ts';
import { UNIT_SPACE, formatCount, formatPlayback, withUnit } from '../shared/format.ts';
import { blur } from '../shared/motion.ts';
import { EXPLODED_TIER_GAP_M, REGULATOR_TIER, layerTier, maxOffsetM, tierOffsetM } from './explode.ts';
import type { Role } from '../shared/colours.ts';

// ---- The simulation ---------------------------------------------------------

/** The two speeds on offer. Slow motion is 1/64: the glide wheel then turns once in 8 s, slow enough to follow its teeth. */
const TOP_LAYER = Math.max(...TRAIN_MESHES.map((m) => m.layer));

export const PLAYBACK_RATES = { real: 1, slow: 1 / 64 } as const;
export type PlaybackId = keyof typeof PLAYBACK_RATES;

const CONTROLS: SimControls = { brakeEnabled: true };

export interface MovementState {
  sim: SimState;
  /** Page time not yet stepped, s, under one step. */
  carryS: number;
  /** The glide wheel's angle when the widget opened, rad: the hands start at 12:00:00. */
  originAngleRad: number;
  /** How far the glide wheel turned over the last advance, rad: what decides which wheels are drawn blurred. */
  sweepRad: number;
}

export function initialMovementState(params: SimParams): MovementState {
  const sim = detailedFromAveraged(createAveragedState(params, { windFraction: 1 }), params);
  return { sim, carryS: 0, originAngleRad: sim.rotorAngleRad, sweepRad: 0 };
}

/**
 * Advance by `dtS` of page time at `rate`× sim time. The scheduler already
 * clamps a frame to `MAX_FRAME_DT_S`; this clamps again, so no caller can ask
 * for a long run of 4,096 Hz steps in one frame, and a NaN or negative gap
 * steps nothing.
 */
export function advanceMovement(state: MovementState, dtS: number, rate: number, params: SimParams): MovementState {
  const pageS = Number.isFinite(dtS) ? Math.min(MAX_FRAME_DT_S, Math.max(0, dtS)) : dtS > 0 ? MAX_FRAME_DT_S : 0;
  const totalS = pageS * rate + state.carryS;
  const steps = Math.floor(totalS / params.stepS);
  if (steps <= 0) return { ...state, carryS: totalS, sweepRad: 0 };
  const sim = advanceSteps(state.sim, params, CONTROLS, steps);
  return {
    ...state,
    sim,
    carryS: totalS - steps * params.stepS,
    sweepRad: sim.rotorAngleRad - state.sim.rotorAngleRad,
  };
}

/** The glide wheel's angle since the widget opened, rad. */
export function glideAngleRad(state: MovementState): number {
  return state.sim.rotorAngleRad - state.originAngleRad;
}

/** Every arbor's angle, wrapped to (−π, π], so a long run keeps full precision. */
export function arborAngles(state: MovementState): Record<ArborId, number> {
  return wrapAll(arborAnglesRad(glideAngleRad(state), TRAIN_MESHES));
}

function wrapAll(angles: Record<ArborId, number>): Record<ArborId, number> {
  const out = {} as Record<ArborId, number>;
  for (const id of Object.keys(angles) as ArborId[]) out[id] = wrapAngleRad(angles[id]);
  return out;
}

/** How far every arbor turned over the last advance, rad. Linear in the glide wheel's sweep, so no state is needed. */
export function arborSweeps(sweepRad: number): Record<ArborId, number> {
  return arborAnglesRad(sweepRad, TRAIN_MESHES);
}

/**
 * Whether a wheel of `teeth` teeth that turned `sweepRad` in a frame is drawn
 * blurred: its sharp drawing faint and a smear over it, as the 2D widgets draw
 * a wheel too fast to follow (`shared/motion.ts`), because teeth sampled at
 * the frame rate would seem to crawl backwards. The pattern repeats every tooth.
 */
export function isBlurred(sweepRad: number, teeth: number): boolean {
  return blur(sweepRad, TAU / teeth).copies > 1;
}

/** Opacity of the sharp wheel, and of the smear over it, for a wheel blurred or not. */
export function blurOpacities(blurred: boolean): { sharp: number; smear: number } {
  return blurred ? { sharp: 0.3, smear: 0.6 } : { sharp: 1, smear: 0 };
}

// ---- The camera -------------------------------------------------------------

export const FOV_DEG = 35;
export const MAX_ELEVATION_RAD = degToRad(89);
/** Radians of turn per pixel dragged: a canvas width turns the model about 3 rad, half a revolution. */
export const RAD_PER_PX = 0.008;
/** A key press turns by this much about the axis, and tilts by half as much. */
export const KEY_TURN_RAD = degToRad(15);
export const KEY_TILT_RAD = degToRad(7.5);
/** How fast a preset's pose is approached, per second: the camera covers 99 % of the way in about half a second. */
export const POSE_RATE_PER_S = 9;
/** A pose this near its target is the target. */
const POSE_EPSILON = 1e-3;

export interface Pose {
  /** Turn about the vertical through the target, rad. At 0 the camera stands south of the target, so 12 o'clock is up the screen. */
  azimuthRad: number;
  /** Angle above the plan, rad: positive looks at the dial side, negative at the back. */
  elevationRad: number;
  distanceM: number;
  targetM: readonly [number, number, number];
}

export type PresetId = 'whole' | 'train' | 'regulator';

export const PRESETS: readonly { id: PresetId; label: string; ariaLabel: string }[] = [
  { id: 'whole', label: 'Whole movement', ariaLabel: 'Whole movement: view all of it from the dial side, tilted' },
  { id: 'train', label: 'Train', ariaLabel: 'Train: look straight down on the going train and the hands' },
  {
    id: 'regulator',
    label: 'Regulator',
    ariaLabel: 'Regulator: look from the back at the glide wheel, coil, IC, and crystal',
  },
];

/**
 * How far a camera must stand for a sphere of `radiusM` around its target to
 * fit the view, whichever way the canvas is wider. Wide canvases are limited
 * by height, tall ones by width.
 */
export function fitDistanceM(radiusM: number, fovDeg: number, aspect: number): number {
  const halfRad = degToRad(fovDeg) / 2;
  const limiting = Math.min(1, aspect > 0 ? aspect : 1);
  return radiusM / Math.sin(halfRad) / limiting;
}

/**
 * The camera's pose for a preset, on a canvas of width ÷ height `aspect`, with
 * the movement pulled apart by `explosion` (0 to 1). A pulled-apart movement
 * is taller, so the views that show all of it stand back by what it grew, and
 * the regulator view follows the regulator, which moves back with its tier.
 */
export function presetPose(id: PresetId, aspect: number, explosion = 0): Pose {
  const layout = movementLayout();
  const middleZ = (layout.trainTopM + layout.plate.zBottomM) / 2;
  // The sphere round the plate and the furthest a tier stands from the middle. At rest, no
  // farther than the plate's own radius, so the unexploded views are what they were.
  const reachM = (radiusM: number): number => Math.hypot(radiusM, maxOffsetM(explosion));
  switch (id) {
    case 'whole':
      return {
        azimuthRad: degToRad(20),
        elevationRad: degToRad(42),
        distanceM: fitDistanceM(reachM(PLATE_RADIUS_M), FOV_DEG, aspect),
        targetM: [0, 0, middleZ],
      };
    case 'train':
      return {
        azimuthRad: 0,
        elevationRad: MAX_ELEVATION_RAD,
        distanceM: fitDistanceM(reachM(PLATE_RADIUS_M * 1.02), FOV_DEG, aspect),
        targetM: [0, 0, layout.trainTopM + tierOffsetM(layerTier(TOP_LAYER), explosion)],
      };
    case 'regulator': {
      const parts = [layout.magnet, layout.coil, layout.ic, layout.crystal];
      const x = parts.reduce((sum, p) => sum + p.xM, 0) / parts.length;
      const y = parts.reduce((sum, p) => sum + p.yM, 0) / parts.length;
      return {
        azimuthRad: degToRad(-25),
        elevationRad: -degToRad(55),
        distanceM: fitDistanceM(PLATE_RADIUS_M * 0.85, FOV_DEG, aspect),
        targetM: [x, y, layout.magnet.zBottomM + tierOffsetM(REGULATOR_TIER, explosion)],
      };
    }
  }
}

/**
 * The pose with its distance scaled for the movement being pulled apart from
 * `fromExplosion` to `toExplosion`, so that a camera the reader has turned
 * by hand still holds all of it: it stands back by as much as the reach grew.
 * A preset's pose is recomputed instead, by `presetPose`.
 */
export function explodedPose(pose: Pose, fromExplosion: number, toExplosion: number): Pose {
  const reach = (e: number): number => Math.hypot(PLATE_RADIUS_M, maxOffsetM(e));
  return { ...pose, distanceM: (pose.distanceM * reach(toExplosion)) / reach(fromExplosion) };
}

/** An angle's equivalent in [−π, π): the signed way round, for going the short way to a goal. */
export function signedAngleRad(angleRad: number): number {
  return wrapAngleRad(angleRad + Math.PI) - Math.PI;
}

function clampElevation(rad: number): number {
  return Math.min(MAX_ELEVATION_RAD, Math.max(-MAX_ELEVATION_RAD, rad));
}

export type PointerKind = 'mouse' | 'touch' | 'pen';

/**
 * The pose after a drag of (`dxPx`, `dyPx`). Dragging right turns the model
 * as a hand on its near side would carry it. With a mouse or pen, vertical
 * drags tilt too. On touch they do not: the canvas leaves vertical movement
 * to the page, so a swipe scrolls (decision 43), and tilting is for the
 * preset buttons and the arrow keys.
 */
export function dragPose(pose: Pose, dxPx: number, dyPx: number, pointer: PointerKind): Pose {
  const azimuthRad = wrapAngleRad(pose.azimuthRad - dxPx * RAD_PER_PX);
  const elevationRad = pointer === 'touch' ? pose.elevationRad : clampElevation(pose.elevationRad + dyPx * RAD_PER_PX);
  return { ...pose, azimuthRad, elevationRad };
}

/** The pose after an arrow key, or null for any other key (which the browser keeps). */
export function keyPose(pose: Pose, key: string): Pose | null {
  switch (key) {
    case 'ArrowLeft':
      return { ...pose, azimuthRad: wrapAngleRad(pose.azimuthRad + KEY_TURN_RAD) };
    case 'ArrowRight':
      return { ...pose, azimuthRad: wrapAngleRad(pose.azimuthRad - KEY_TURN_RAD) };
    case 'ArrowUp':
      return { ...pose, elevationRad: clampElevation(pose.elevationRad + KEY_TILT_RAD) };
    case 'ArrowDown':
      return { ...pose, elevationRad: clampElevation(pose.elevationRad - KEY_TILT_RAD) };
    default:
      return null;
  }
}

/** Where the camera stands, m, for a pose. */
export function cameraPositionM(pose: Pose): [number, number, number] {
  const flat = Math.cos(pose.elevationRad) * pose.distanceM;
  return [
    pose.targetM[0] + flat * Math.sin(pose.azimuthRad),
    pose.targetM[1] - flat * Math.cos(pose.azimuthRad),
    pose.targetM[2] + Math.sin(pose.elevationRad) * pose.distanceM,
  ];
}

/**
 * Move `pose` towards `goal` for `dtS` of page time: a fixed share of the way
 * each frame (exponential, so it does not depend on the frame rate), the turn
 * by the shorter way round. Arrives exactly once within an epsilon, so the
 * camera comes to rest and the widget can stop redrawing.
 */
export function approachPose(pose: Pose, goal: Pose, dtS: number): { pose: Pose; arrived: boolean } {
  const k = 1 - Math.exp(-POSE_RATE_PER_S * Math.max(0, Number.isFinite(dtS) ? dtS : 0));
  const lerp = (a: number, b: number) => a + (b - a) * k;
  const azimuthRad = wrapAngleRad(pose.azimuthRad + signedAngleRad(goal.azimuthRad - pose.azimuthRad) * k);
  const next: Pose = {
    azimuthRad,
    elevationRad: lerp(pose.elevationRad, goal.elevationRad),
    distanceM: lerp(pose.distanceM, goal.distanceM),
    targetM: [
      lerp(pose.targetM[0], goal.targetM[0]),
      lerp(pose.targetM[1], goal.targetM[1]),
      lerp(pose.targetM[2], goal.targetM[2]),
    ],
  };
  const gap = Math.max(
    Math.abs(signedAngleRad(goal.azimuthRad - next.azimuthRad)),
    Math.abs(goal.elevationRad - next.elevationRad),
    Math.abs(goal.distanceM - next.distanceM) / goal.distanceM,
    ...next.targetM.map((v, i) => Math.abs((goal.targetM[i] ?? 0) - v) / goal.distanceM),
  );
  return gap < POSE_EPSILON ? { pose: goal, arrived: true } : { pose: next, arrived: false };
}

/** The canvas's height for its width: square on a phone, where the view is the screen, and wider on a desktop. */
export function heightForWidth(cssWidth: number): number {
  return Math.round(cssWidth < 520 ? cssWidth * 1.05 : Math.min(520, cssWidth * 0.62));
}

/** The pixel ratio the renderer uses: the device's, but never past 2 (decision 39's budget). */
export function renderPixelRatio(devicePixelRatio: number, maxRatio = 2): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(ratio, maxRatio);
}

// ---- Readouts ---------------------------------------------------------------

export interface ReadoutLine {
  label: string;
  value: string;
  role?: Role;
}

/** Turns of the barrel for one of the glide wheel's, as a ratio of whole numbers. GEAR_RATIO, which gearing.ts proves is the teeth's. */
export function trainRatioText(): string {
  const r = glideTurnsPerTurn('barrel', TRAIN_MESHES);
  return `${formatCount(r.num / r.den)}${UNIT_SPACE}:${UNIT_SPACE}1`;
}

/** How an arbor's speed is said: the unit that keeps it readable, as a watchmaker says it. */
export function arborSpeedText(glideRevS: number, arbor: ArborId): string {
  const r = glideTurnsPerTurn(arbor, TRAIN_MESHES);
  // The arbor turns once to the glide wheel's num ÷ den.
  const revS = (glideRevS * r.den) / r.num;
  // Units change at half a revolution a minute, not at one: the seconds arbor
  // runs at 1 rev/min, and a wheel that wobbles a hair under it (the phase
  // error's ripple) would otherwise flip between "1.00 rev/min" and "60.0 rev/h".
  if (revS >= 1) return withUnit(revS, 2, 'rev/s');
  if (revS * 60 >= 0.5) return withUnit(revS * 60, 2, 'rev/min');
  return withUnit(revS * 3600, 3, 'rev/h');
}

export function viewText(pose: Pose): string {
  const deg = Math.round((wrapAngleRad(pose.azimuthRad) * 180) / Math.PI);
  return withUnit(deg, 0, '°');
}

/** The gap between neighbouring planes at `explosion`, for the slider's spoken value and the readout: the pulled-apart movement's one number. */
export function explosionText(explosion: number): string {
  return withUnit(
    EXPLODED_TIER_GAP_M * 1e3 * Math.min(1, Math.max(0, Number.isFinite(explosion) ? explosion : 0)),
    1,
    'mm',
  );
}

export function readouts(state: MovementState, pose: Pose, playback: PlaybackId, explosion = 0): ReadoutLine[] {
  const glideRevS = radSToRevS(state.sim.rotorOmegaRadS);
  return [
    { label: 'Glide wheel', value: withUnit(glideRevS, 2, 'rev/s'), role: 'glideWheel' },
    { label: 'Barrel', value: arborSpeedText(glideRevS, 'barrel'), role: 'mainspring' },
    { label: 'Seconds arbor', value: arborSpeedText(glideRevS, 'seconds'), role: 'hands' },
    { label: 'Centre arbor', value: arborSpeedText(glideRevS, 'centre'), role: 'hands' },
    { label: 'Train ratio, glide : barrel', value: trainRatioText(), role: 'train' },
    { label: 'Playback', value: formatPlayback(PLAYBACK_RATES[playback]) },
    { label: 'Turned', value: viewText(pose) },
    { label: 'Gap between planes', value: explosionText(explosion) },
  ];
}

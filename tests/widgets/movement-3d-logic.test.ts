import { describe, expect, it } from 'vitest';
import { MAX_FRAME_DT_S } from '../../src/runtime/scheduler.ts';
import { GEAR_RATIO, DEFAULT_PARAMS, TRAIN_MESHES, TRAIN_MODULE_M, PLATE_RADIUS_M } from '../../src/sim/params.ts';
import { meshGeometry } from '../../src/sim/gearing.ts';
import { movementLayout } from '../../src/sim/movement.ts';
import { TAU, degToRad, radSToRevS } from '../../src/sim/units.ts';
import {
  FOV_DEG,
  KEY_TILT_RAD,
  KEY_TURN_RAD,
  MAX_ELEVATION_RAD,
  PLAYBACK_RATES,
  PRESETS,
  RAD_PER_PX,
  advanceMovement,
  approachPose,
  arborAngles,
  arborSpeedText,
  arborSweeps,
  blurOpacities,
  cameraPositionM,
  dragPose,
  explodedPose,
  explosionText,
  fitDistanceM,
  glideAngleRad,
  heightForWidth,
  initialMovementState,
  isBlurred,
  keyPose,
  presetPose,
  readouts,
  renderPixelRatio,
  signedAngleRad,
  trainRatioText,
  viewText,
  type Pose,
} from '../../src/widgets/movement-3d/logic.ts';
import { maxOffsetM, tierOffsetM, REGULATOR_TIER } from '../../src/widgets/movement-3d/explode.ts';
import { gearOutline } from '../../src/widgets/movement-3d/outline.ts';

const params = DEFAULT_PARAMS;
const FRAME_S = 1 / 60;

/** Run `seconds` of page time in 60 Hz frames. */
function run(seconds: number, rate = 1) {
  let state = initialMovementState(params);
  for (let i = 0; i < Math.round(seconds * 60); i++) state = advanceMovement(state, FRAME_S, rate, params);
  return state;
}

describe('the movement’s simulation', () => {
  it('opens regulated at 8 rev/s, with the hands at 12:00:00', () => {
    const state = initialMovementState(params);
    expect(radSToRevS(state.sim.rotorOmegaRadS)).toBeCloseTo(8, 2);
    expect(glideAngleRad(state)).toBe(0);
    for (const angle of Object.values(arborAngles(state))) expect(Math.abs(angle)).toBe(0);
  });

  it('turns the glide wheel 8 turns a second, and the seconds arbor once a minute, as D14 says', () => {
    const state = run(60);
    const glideTurns = glideAngleRad(state) / TAU;
    // Locked, the wheel's average is the reference's 8 rev/s to within the
    // lock criterion (0.1 %, LOCK_SPEED_TOLERANCE), so 480 turns in 60 s
    // are good to half a turn; the phase error's own wander is under 1/100 of one.
    expect(glideTurns).toBeGreaterThan(480 - 0.5);
    expect(glideTurns).toBeLessThan(480 + 0.5);
    // The seconds arbor turns once, the other way from the glide wheel's
    // neighbours (D14): its angle is the glide wheel's ÷ 480 exactly.
    const seconds = glideAngleRad(state) / 480;
    expect(Math.abs(seconds) / TAU).toBeCloseTo(1, 3);
  });

  it('geares every arbor to the glide wheel by the integers D14 reduces, so the barrel turns once in GEAR_RATIO', () => {
    const state = run(1);
    const angles = arborAngles(state);
    const glide = glideAngleRad(state);
    // The wrapped angles are those of the unwrapped ratio: compare modulo a turn.
    const expectedBarrel = glide / GEAR_RATIO;
    const diff = Math.abs(
      Math.atan2(Math.sin(angles.barrel - expectedBarrel), Math.cos(angles.barrel - expectedBarrel)),
    );
    expect(diff).toBeLessThan(1e-9);
  });

  it('turns the hands clockwise seen from the dial: their angles fall as the glide wheel’s rises', () => {
    const state = run(2);
    expect(glideAngleRad(state)).toBeGreaterThan(0);
    const angles = arborAngles(state);
    // arborAngles wraps to [0, 2π), so a small negative angle is just under 2π.
    for (const arbor of ['centre', 'seconds', 'hour'] as const) {
      expect(angles[arbor], arbor).toBeGreaterThan(Math.PI);
    }
  });

  it('runs at a 64th of the speed in slow motion', () => {
    const real = run(2, PLAYBACK_RATES.real);
    const slow = run(2, PLAYBACK_RATES.slow);
    expect(glideAngleRad(slow) / glideAngleRad(real)).toBeCloseTo(1 / 64, 2);
    expect(slow.sim.timeS).toBeCloseTo(2 / 64, 3);
  });

  it('takes a ten-minute frame gap as the scheduler’s clamp, one 0.1 s step', () => {
    const state = initialMovementState(params);
    const after = advanceMovement(state, 600, 1, params);
    expect(after.sim.timeS - state.sim.timeS).toBeCloseTo(MAX_FRAME_DT_S, 3);
  });

  it('steps nothing for a zero, negative, or non-finite gap, and keeps the remainder of a short one', () => {
    const state = initialMovementState(params);
    for (const gap of [0, -1, Number.NaN]) {
      const after = advanceMovement(state, gap, 1, params);
      expect(after.sim.step).toBe(state.sim.step);
      expect(after.sweepRad).toBe(0);
    }
    const part = advanceMovement(state, params.stepS / 2, 1, params);
    expect(part.sim.step).toBe(state.sim.step);
    expect(advanceMovement(part, params.stepS / 2, 1, params).sim.step).toBe(state.sim.step + 1);
  });

  it('is deterministic: two runs of the same frames end in the same state', () => {
    expect(run(1).sim).toEqual(run(1).sim);
  });
});

describe('wheels too fast to draw sharp', () => {
  const sweepAtFrame = (revS: number, rate = 1) => TAU * revS * rate * FRAME_S;
  const glideTeeth = 8;
  const sixthTeeth = 80;

  it('blur the glide wheel and the sixth wheel at real time, where a frame turns them past a tooth', () => {
    const sweeps = arborSweeps(sweepAtFrame(8));
    expect(isBlurred(sweeps.glide, glideTeeth)).toBe(true);
    // 0.8 rev/s: 0.084 rad a frame, past the 0.05 rad where a pattern would seem to crawl.
    expect(isBlurred(Math.abs(sweeps.sixth), sixthTeeth)).toBe(true);
  });

  it('draw every wheel sharp in slow motion, and the slow arbors sharp always', () => {
    const sweeps = arborSweeps(sweepAtFrame(8, PLAYBACK_RATES.slow));
    expect(isBlurred(sweeps.glide, glideTeeth)).toBe(false);
    expect(isBlurred(Math.abs(sweeps.sixth), sixthTeeth)).toBe(false);
    const real = arborSweeps(sweepAtFrame(8));
    expect(isBlurred(Math.abs(real.fifth), 64)).toBe(false);
    expect(isBlurred(Math.abs(real.seconds), 64)).toBe(false);
  });

  it('draw a still frame sharp, whatever the speed', () => {
    expect(isBlurred(0, glideTeeth)).toBe(false);
  });

  it('fade the sharp wheel and show a smear when blurred, and nothing when not', () => {
    expect(blurOpacities(false)).toEqual({ sharp: 1, smear: 0 });
    const b = blurOpacities(true);
    expect(b.sharp).toBeLessThan(1);
    expect(b.smear).toBeGreaterThan(0);
  });
});

describe('the camera', () => {
  const pose: Pose = { azimuthRad: 0, elevationRad: 0, distanceM: 0.05, targetM: [0.001, 0.002, 0.003] };

  it('stands south of the target at azimuth 0 and elevation 0, so 12 o’clock is up the screen', () => {
    const [x, y, z] = cameraPositionM(pose);
    expect(x).toBeCloseTo(0.001, 12);
    expect(y).toBeCloseTo(0.002 - 0.05, 12);
    expect(z).toBeCloseTo(0.003, 12);
  });

  it('stands over the target at the top of its tilt, and under it at the bottom', () => {
    const top = cameraPositionM({ ...pose, elevationRad: MAX_ELEVATION_RAD });
    expect(top[2]).toBeGreaterThan(0.003 + 0.049);
    const bottom = cameraPositionM({ ...pose, elevationRad: -MAX_ELEVATION_RAD });
    expect(bottom[2]).toBeLessThan(0.003 - 0.049);
  });

  it('keeps its distance whatever the pose', () => {
    for (const az of [0, 1, 2.5, 5]) {
      for (const el of [-1.2, 0, 0.7, 1.5]) {
        const p = cameraPositionM({ ...pose, azimuthRad: az, elevationRad: el });
        expect(Math.hypot(p[0] - 0.001, p[1] - 0.002, p[2] - 0.003)).toBeCloseTo(0.05, 12);
      }
    }
  });

  it('turns by a drag of either pointer, and tilts by a mouse’s vertical drag but never a finger’s', () => {
    const right = dragPose(pose, 100, 0, 'mouse');
    // Dragging right carries the near side of the model right: the camera goes the other way round.
    expect(signedAngleRad(right.azimuthRad)).toBeCloseTo(-100 * RAD_PER_PX, 12);
    expect(dragPose(pose, 0, 40, 'mouse').elevationRad).toBeCloseTo(40 * RAD_PER_PX, 12);
    expect(dragPose(pose, 0, 40, 'pen').elevationRad).toBeCloseTo(40 * RAD_PER_PX, 12);
    const finger = dragPose(pose, 30, 400, 'touch');
    expect(finger.elevationRad).toBe(pose.elevationRad);
    expect(signedAngleRad(finger.azimuthRad)).toBeCloseTo(-30 * RAD_PER_PX, 12);
  });

  it('never tilts past 89°, so the camera never reaches the pole where up is undefined', () => {
    expect(dragPose(pose, 0, 1e6, 'mouse').elevationRad).toBe(MAX_ELEVATION_RAD);
    expect(dragPose(pose, 0, -1e6, 'mouse').elevationRad).toBe(-MAX_ELEVATION_RAD);
    let p = pose;
    for (let i = 0; i < 100; i++) p = keyPose(p, 'ArrowUp') ?? p;
    expect(p.elevationRad).toBe(MAX_ELEVATION_RAD);
  });

  it('turns and tilts by the arrow keys, and leaves every other key to the browser', () => {
    expect(signedAngleRad(keyPose(pose, 'ArrowLeft')!.azimuthRad)).toBeCloseTo(KEY_TURN_RAD, 12);
    expect(signedAngleRad(keyPose(pose, 'ArrowRight')!.azimuthRad)).toBeCloseTo(-KEY_TURN_RAD, 12);
    expect(keyPose(pose, 'ArrowUp')!.elevationRad).toBeCloseTo(KEY_TILT_RAD, 12);
    expect(keyPose(pose, 'ArrowDown')!.elevationRad).toBeCloseTo(-KEY_TILT_RAD, 12);
    for (const key of ['Tab', 'Enter', ' ', 'a', 'Escape', 'Home']) expect(keyPose(pose, key), key).toBeNull();
  });

  it('keeps the azimuth within a turn, however far it is dragged', () => {
    const far = dragPose(pose, 1e6, 0, 'mouse');
    expect(far.azimuthRad).toBeGreaterThanOrEqual(0);
    expect(far.azimuthRad).toBeLessThan(TAU);
  });

  it('goes the short way round to a preset', () => {
    expect(signedAngleRad(degToRad(350) - degToRad(10))).toBeCloseTo(degToRad(340) - TAU, 12);
    const from: Pose = { ...pose, azimuthRad: degToRad(350) };
    const goal: Pose = { ...pose, azimuthRad: degToRad(10) };
    const { pose: next } = approachPose(from, goal, 0.05);
    // 20° apart across 0°: the first step moves up through 360°, never down through 180°.
    expect(signedAngleRad(next.azimuthRad)).toBeGreaterThan(signedAngleRad(from.azimuthRad));
    expect(signedAngleRad(next.azimuthRad)).toBeLessThan(degToRad(10));
  });

  it('arrives at a preset, and stops there: exactly the goal, not a pose near it', () => {
    const goal = presetPose('regulator', 1);
    let pose2 = presetPose('whole', 1);
    let arrived = false;
    for (let i = 0; i < 600 && !arrived; i++) ({ pose: pose2, arrived } = approachPose(pose2, goal, FRAME_S));
    expect(arrived).toBe(true);
    expect(pose2).toBe(goal);
  });

  it('approaches at a rate that does not depend on the frame rate', () => {
    const goal = presetPose('train', 1);
    const start = presetPose('whole', 1);
    const once = approachPose(start, goal, 0.1).pose;
    let twice = start;
    for (let i = 0; i < 2; i++) twice = approachPose(twice, goal, 0.05).pose;
    expect(twice.elevationRad).toBeCloseTo(once.elevationRad, 9);
    expect(twice.distanceM).toBeCloseTo(once.distanceM, 12);
  });

  it('stays where it is for a zero, negative, or NaN gap', () => {
    const goal = presetPose('train', 1);
    const start = presetPose('whole', 1);
    for (const dt of [0, -1, Number.NaN]) {
      expect(approachPose(start, goal, dt).pose.elevationRad).toBeCloseTo(start.elevationRad, 12);
    }
  });
});

describe('the presets', () => {
  it('offers the whole movement, the train, and the regulator, each with a name that begins with its label', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(['whole', 'train', 'regulator']);
    for (const p of PRESETS) expect(p.ariaLabel.startsWith(p.label)).toBe(true);
  });

  it('looks at the dial from above for the whole movement, straight down for the train, and from behind for the regulator', () => {
    expect(presetPose('whole', 1).elevationRad).toBeGreaterThan(0);
    expect(presetPose('train', 1).elevationRad).toBe(MAX_ELEVATION_RAD);
    expect(presetPose('regulator', 1).elevationRad).toBeLessThan(0);
  });

  it('aims the regulator view at the regulator, behind the plate, and the others at the train', () => {
    const layout = movementLayout();
    const reg = presetPose('regulator', 1);
    expect(reg.targetM[2]).toBeLessThan(layout.plate.zBottomM);
    expect(presetPose('whole', 1).targetM[2]).toBeGreaterThan(0);
    expect(presetPose('train', 1).targetM[2]).toBeCloseTo(layout.trainTopM, 12);
  });

  it('stands far enough back to fit the plate, on a tall canvas and on a wide one', () => {
    for (const aspect of [0.5, 0.95, 1.6]) {
      const distance = presetPose('whole', aspect).distanceM;
      // The half-angle of the narrower view, which must take in the plate's radius at the target's depth.
      const half = Math.atan(Math.tan(degToRad(FOV_DEG) / 2) * Math.min(1, aspect));
      // Seen at the target's depth, the view is d·tan(half) wide each way from the target.
      expect(distance * Math.tan(half), `aspect ${aspect}`).toBeGreaterThanOrEqual(PLATE_RADIUS_M);
    }
  });

  it('puts a tall canvas’s camera further back than a wide one’s, never nearer', () => {
    expect(fitDistanceM(0.01, FOV_DEG, 0.5)).toBeGreaterThan(fitDistanceM(0.01, FOV_DEG, 1));
    expect(fitDistanceM(0.01, FOV_DEG, 2)).toBe(fitDistanceM(0.01, FOV_DEG, 1));
    // A canvas with no width yet is treated as square rather than as infinitely far.
    expect(fitDistanceM(0.01, FOV_DEG, 0)).toBe(fitDistanceM(0.01, FOV_DEG, 1));
  });
});

describe('the canvas’s size', () => {
  it('is nearly square on a phone, where the view is most of the screen, and capped on a desktop', () => {
    expect(heightForWidth(340)).toBe(357);
    expect(heightForWidth(380)).toBe(399);
    expect(heightForWidth(1000)).toBe(520);
  });

  it('renders at the device’s pixel ratio, never past 2, and at 1 when the ratio is nonsense', () => {
    expect(renderPixelRatio(1)).toBe(1);
    expect(renderPixelRatio(3)).toBe(2);
    expect(renderPixelRatio(1.5)).toBe(1.5);
    expect(renderPixelRatio(0)).toBe(1);
    expect(renderPixelRatio(Number.NaN)).toBe(1);
  });
});

describe('the readouts', () => {
  it('says each arbor’s speed in the unit a watchmaker uses for it', () => {
    expect(arborSpeedText(8, 'glide')).toBe('8.00\u202frev/s');
    expect(arborSpeedText(8, 'sixth')).toBe('48.00\u202frev/min');
    expect(arborSpeedText(8, 'seconds')).toBe('1.00\u202frev/min');
    expect(arborSpeedText(8, 'centre')).toBe('1.000\u202frev/h');
    expect(arborSpeedText(8, 'barrel')).toBe('0.097\u202frev/h');
  });

  it('says the train’s ratio as the model’s GEAR_RATIO, rounded', () => {
    expect(trainRatioText()).toBe(`${Math.round(GEAR_RATIO).toLocaleString('en-US')}\u202f:\u202f1`);
  });

  it('says how far the model is turned, in degrees, within a turn', () => {
    expect(viewText({ azimuthRad: degToRad(20), elevationRad: 0, distanceM: 1, targetM: [0, 0, 0] })).toBe('20\u202f°');
    expect(viewText({ azimuthRad: -degToRad(20), elevationRad: 0, distanceM: 1, targetM: [0, 0, 0] })).toBe(
      '340\u202f°',
    );
  });

  it('puts a unit on every readout, and keys each part’s name to its colour', () => {
    const lines = readouts(initialMovementState(params), presetPose('whole', 1), 'real');
    for (const l of lines) expect(l.value).toMatch(/\u202f\S|×/);
    expect(lines.find((l) => l.label === 'Glide wheel')?.role).toBe('glideWheel');
    expect(lines.find((l) => l.label === 'Barrel')?.role).toBe('mainspring');
  });
});

describe('the gear outlines', () => {
  it('has four corners to a tooth, tooth 0 centred on the phase, and never leaves its root and tip radii', () => {
    const points = gearOutline(10, 0.9, 1.2, 0.3);
    expect(points).toHaveLength(40);
    const radii = points.map((p) => Math.hypot(p.x, p.y));
    expect(Math.min(...radii)).toBeCloseTo(0.9, 12);
    expect(Math.max(...radii)).toBeCloseTo(1.2, 12);
    // The two tip corners of tooth 0 straddle the phase angle.
    const [, a, b] = points;
    expect(Math.atan2(a!.y, a!.x) + Math.atan2(b!.y, b!.x)).toBeCloseTo(0.6, 12);
  });

  it('is counter-clockwise, so extruded faces point out of the plate', () => {
    const points = gearOutline(8, 1, 1.3, 0);
    const area = points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length]!;
      return sum + (p.x * q.y - q.x * p.y) / 2;
    }, 0);
    expect(area).toBeGreaterThan(0);
  });

  it('refuses fewer than three teeth', () => {
    expect(() => gearOutline(2, 1, 1.2, 0)).toThrow();
  });

  it('interleaves with its mate’s teeth in every mesh: a tooth sits in the gap opposite', () => {
    for (const mesh of TRAIN_MESHES) {
      const layout = movementLayout();
      const pair = meshGeometry(mesh, layout.positions, TRAIN_MODULE_M);
      const a = layout.positions.get(pair.driver.arbor)!;
      const b = layout.positions.get(pair.driven.arbor)!;
      const bearing = Math.atan2(b.yM - a.yM, b.xM - a.xM);
      // At angle 0 the driver has a tooth on the line of centres, and the driven gear a gap.
      const toothAt = (teeth: number, phase: number, angle: number): boolean => {
        const pitch = TAU / teeth;
        const k = (((angle - phase) % pitch) + pitch) % pitch;
        return Math.min(k, pitch - k) < pitch * 0.125;
      };
      expect(toothAt(pair.driver.teeth, pair.driver.phaseRad, bearing), `${pair.driver.arbor} tooth`).toBe(true);
      expect(toothAt(pair.driven.teeth, pair.driven.phaseRad, bearing + Math.PI), `${pair.driven.arbor} gap`).toBe(
        false,
      );
    }
  });
});

describe('the camera when the movement is pulled apart', () => {
  it('is the camera it was at rest, for every preset, with the slider at zero', () => {
    for (const { id } of PRESETS) expect(presetPose(id, 1, 0)).toEqual(presetPose(id, 1));
  });

  it('stands back as the movement grows taller, so the whole of it stays inside the view', () => {
    // The sphere round the plate and the furthest tier. Not a tolerance on a fit: the distance is this radius's own.
    const at = (e: number) => fitDistanceM(Math.hypot(PLATE_RADIUS_M, maxOffsetM(e)), FOV_DEG, 1);
    expect(presetPose('whole', 1, 1).distanceM).toBeCloseTo(at(1), 12);
    let last = 0;
    for (const e of [0, 0.25, 0.5, 0.75, 1]) {
      const d = presetPose('whole', 1, e).distanceM;
      expect(d).toBeGreaterThanOrEqual(last);
      last = d;
    }
    expect(presetPose('whole', 1, 1).distanceM).toBeGreaterThan(presetPose('whole', 1, 0).distanceM * 1.3);
  });

  it('keeps the regulator view on the regulator, which moves back with its tier', () => {
    const rest = presetPose('regulator', 1, 0);
    const apart = presetPose('regulator', 1, 1);
    expect(apart.targetM[2] - rest.targetM[2]).toBeCloseTo(tierOffsetM(REGULATOR_TIER, 1), 12);
    expect(apart.targetM[2]).toBeLessThan(rest.targetM[2]);
    expect(apart.azimuthRad).toBe(rest.azimuthRad);
    expect(apart.elevationRad).toBe(rest.elevationRad);
  });

  it('scales a camera the reader has turned by hand by the same reach, and back again exactly', () => {
    const turned = dragPose(presetPose('whole', 1), 120, 40, 'mouse');
    const out = explodedPose(turned, 0, 1);
    expect(out.distanceM).toBeCloseTo(presetPose('whole', 1, 1).distanceM, 12);
    expect(out.azimuthRad).toBe(turned.azimuthRad);
    expect(explodedPose(out, 1, 0).distanceM).toBeCloseTo(turned.distanceM, 12);
  });
});

describe('the pull-apart readout', () => {
  it('says the gap between planes in millimetres, to a tenth, from 0.0 to 2.0', () => {
    expect(explosionText(0)).toBe('0.0\u202fmm');
    expect(explosionText(0.5)).toBe('1.0\u202fmm');
    expect(explosionText(1)).toBe('2.0\u202fmm');
  });

  it('holds a slider outside its range, or not a number, at its ends', () => {
    expect(explosionText(3)).toBe('2.0\u202fmm');
    expect(explosionText(-1)).toBe('0.0\u202fmm');
    expect(explosionText(Number.NaN)).toBe('0.0\u202fmm');
  });

  it('is the last line of the readouts, with a unit', () => {
    const lines = readouts(initialMovementState(params), presetPose('whole', 1), 'real', 0.5);
    expect(lines[lines.length - 1]).toEqual({ label: 'Gap between planes', value: '1.0\u202fmm' });
  });
});

// A gear's outline as a closed polygon in its own plane, pure so the 3D view
// and the plan fallback draw the same teeth, and so tests can check them.

import { TAU } from '../../sim/units.ts';

export interface Point {
  x: number;
  y: number;
}

/**
 * The outline of a gear of `teeth` teeth, counter-clockwise, as four points
 * per tooth: the two corners at the root, then the two at the tip. Tooth 0 is
 * centred on `phaseRad`. A tooth is a trapezoid, a quarter of a pitch wide at
 * the tip and half a pitch at the root, which reads as a gear at 380 px and
 * leaves the gap between teeth wide enough for a mate's tooth to sit in it
 * (`meshGeometry` interleaves them). Involute flanks would not show at this size.
 */
export function gearOutline(teeth: number, rootRadius: number, outerRadius: number, phaseRad: number): Point[] {
  if (!(teeth >= 3)) throw new Error('a gear needs at least three teeth');
  const pitchRad = TAU / teeth;
  const points: Point[] = [];
  for (let i = 0; i < teeth; i++) {
    const centre = phaseRad + i * pitchRad;
    for (const [offset, radius] of [
      [-0.25, rootRadius],
      [-0.125, outerRadius],
      [0.125, outerRadius],
      [0.25, rootRadius],
    ] as const) {
      const a = centre + offset * pitchRad;
      points.push({ x: radius * Math.cos(a), y: radius * Math.sin(a) });
    }
  }
  return points;
}

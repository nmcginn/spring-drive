// The movement as a still plan, drawn on a 2D canvas: what the widget shows
// where WebGL is missing or was lost (a reader on a locked-down browser, or a
// GPU that reset). It is the same movement from the same table, seen from the
// dial and turned with the view, so the train, the regulator, and the hands
// are all there. It is also the draw that Vitest can run without a GPU.

import type { CanvasSize } from '../../runtime/canvas.ts';
import type { Theme } from '../../runtime/palette.ts';
import { meshGeometry } from '../../sim/gearing.ts';
import { movementLayout } from '../../sim/movement.ts';
import { TRAIN_MESHES, TRAIN_MODULE_M } from '../../sim/params.ts';
import type { ArborId } from '../../sim/types.ts';
import { colours, type Role } from '../shared/colours.ts';
import { gearOutline, type Point } from './outline.ts';

/** Share of the canvas's shorter side the plate's diameter fills. */
const FILL = 0.94;

/**
 * Draw the plan, with every arbor turned to `angles`, the whole turned by
 * `azimuthRad` as the 3D view's camera would turn it. Lowest parts first,
 * so a higher one covers a lower, as it does from the dial.
 */
export function drawPlan(
  ctx: CanvasRenderingContext2D,
  size: Pick<CanvasSize, 'cssWidth' | 'cssHeight'>,
  t: Theme,
  angles: Record<ArborId, number>,
  azimuthRad: number,
): void {
  const layout = movementLayout();
  const c = colours(t);
  const scale = (Math.min(size.cssWidth, size.cssHeight) * FILL) / (2 * layout.plate.radiusM);

  ctx.save();
  ctx.translate(size.cssWidth / 2, size.cssHeight / 2);
  // Plan y points up the screen; the camera's azimuth turns the model the other way.
  ctx.scale(scale, -scale);
  ctx.rotate(-azimuthRad);
  ctx.lineWidth = 1 / scale;

  const polygon = (points: Point[], fill: string, stroke: string): void => {
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.stroke();
  };
  const disc = (x: number, y: number, radius: number, fill: string): void => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const box = (x: number, y: number, w: number, h: number, fill: string): void => {
    ctx.fillStyle = fill;
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
  };

  // The plate's rim, and behind it the regulator, which the plate hides from the dial but a plan can show.
  ctx.strokeStyle = t.ui.grid;
  ctx.lineWidth = layout.plate.strapWidthM;
  ctx.beginPath();
  ctx.arc(0, 0, layout.plate.radiusM - layout.plate.strapWidthM / 2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1 / scale;

  disc(layout.magnet.xM, layout.magnet.yM, layout.magnet.radiusM, c.glideWheel);
  // The south half, paler, turning with the wheel.
  ctx.save();
  ctx.translate(layout.magnet.xM, layout.magnet.yM);
  ctx.rotate(angles.glide);
  ctx.beginPath();
  ctx.arc(0, 0, layout.magnet.radiusM, Math.PI / 2 + Math.PI, Math.PI / 2 + 2 * Math.PI);
  ctx.closePath();
  ctx.fillStyle = t.ui.background;
  ctx.globalAlpha = 0.45;
  ctx.fill();
  ctx.restore();
  disc(layout.coil.xM, layout.coil.yM, layout.coil.radiusM, c.coil);
  box(layout.ic.xM, layout.ic.yM, layout.ic.sideM, layout.ic.sideM, c.ic);
  box(layout.crystal.xM, layout.crystal.yM, layout.crystal.diameterM, layout.crystal.lengthM, c.crystal);

  // The train, plane by plane from the back.
  const gears = TRAIN_MESHES.flatMap((mesh) => {
    const pair = meshGeometry(mesh, layout.positions, TRAIN_MODULE_M);
    return [pair.driver, pair.driven];
  }).sort((a, b) => a.layer - b.layer);
  for (const g of gears) {
    const p = layout.positions.get(g.arbor);
    if (!p) continue;
    const angle = angles[g.arbor];
    ctx.save();
    ctx.translate(p.xM, p.yM);
    ctx.rotate(angle);
    const fill: string = g.arbor === 'barrel' ? t.ui.surface : c.train;
    polygon(gearOutline(g.teeth, g.rootRadiusM, g.outerRadiusM, g.phaseRad), fill, t.ui.background);
    if (g.arbor === 'barrel') disc(0, 0, g.rootRadiusM * 0.85, c.mainspring);
    ctx.restore();
  }

  // The glide wheel's magnet is behind the plate and the train, hidden from the
  // dial: outline it over them, dashed, so the plan still shows where it is.
  ctx.save();
  ctx.strokeStyle = c.glideWheel;
  ctx.lineWidth = 2 / scale;
  ctx.setLineDash([6 / scale, 4 / scale]);
  ctx.beginPath();
  ctx.arc(layout.magnet.xM, layout.magnet.yM, layout.magnet.radiusM, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // The dial ring, and the hands over it, each on its own arbor.
  ctx.strokeStyle = t.ui.grid;
  ctx.lineWidth = layout.dialRing.radiusM - layout.dialRing.innerRadiusM;
  ctx.beginPath();
  ctx.arc(0, 0, (layout.dialRing.radiusM + layout.dialRing.innerRadiusM) / 2, 0, Math.PI * 2);
  ctx.stroke();
  const drawHand = (hand: typeof layout.hands.hour, role: Role): void => {
    ctx.save();
    ctx.translate(hand.xM, hand.yM);
    ctx.rotate(angles[hand.arbor]);
    ctx.fillStyle = c[role];
    ctx.fillRect(-hand.widthM / 2, -hand.widthM * 1.5, hand.widthM, hand.lengthM + hand.widthM * 1.5);
    ctx.restore();
  };
  drawHand(layout.hands.hour, 'hands');
  drawHand(layout.hands.minute, 'hands');
  drawHand(layout.hands.seconds, 'hands');
  ctx.restore();
}

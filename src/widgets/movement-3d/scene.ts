// The movement as a three.js scene: every part built in code from the
// layout (`sim/movement.ts`) and the train's teeth (`sim/gearing.ts`), in its
// palette colour, lit softly so that each part stays recognisably its token
// (decision 43). Nothing here decides anything: `logic.ts` says how the arbors
// turn and where the camera stands, and this draws it. This is the only
// module that imports three.js, so the library stays in the widget's own
// chunk, fetched when the slot nears the viewport (decision 46).
//
// Units: the scene is in millimetres, so the near plane and the numbers stay
// well inside float precision; the layout is in metres.

import {
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Material,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  Path,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Theme } from '../../runtime/palette.ts';
import { meshGeometry } from '../../sim/gearing.ts';
import { movementLayout } from '../../sim/movement.ts';
import { GEAR_THICKNESS_M, HAND_WIDTH_M, TRAIN_MESHES, TRAIN_MODULE_M } from '../../sim/params.ts';
import type { ArborId } from '../../sim/types.ts';
import { FOV_DEG, blurOpacities, cameraPositionM, renderPixelRatio, type Pose } from './logic.ts';
import { colours, type Role } from '../shared/colours.ts';
import { gearOutline } from './outline.ts';

const MM = 1e3;
const mm = (m: number): number => m * MM;

/**
 * Soft light: an ambient fill, a directional light from nearly overhead, and
 * its mirror from nearly underneath. Ambient and one directional add up to
 * about 1 on a face turned towards it, so a top or bottom face is its token
 * and a side face a little darker. three.js divides diffuse light by π, so
 * the intensities carry a factor π.
 */
const AMBIENT_SHARE = 0.62;
const DIRECTIONAL_SHARE = 1 - AMBIENT_SHARE;
/** Where the light comes from, as a direction in the plan and above it: slightly off the vertical, so side faces are shaded. */
const LIGHT_DIRECTION: readonly [number, number, number] = [-0.25, -0.35, 1];
/** The share of the page's background the magnet's south half is mixed with: paler than the north, as the 2D widgets draw it. */
const SOUTH_PALE = 0.55;
/** Segments round a cylinder. Enough for a round edge at 380 px, few enough to stay cheap. */
const CYLINDER_SEGMENTS = 32;
/** Radius of an arbor's shaft, as a share of the narrowest pinion's root radius. */
const SHAFT_SHARE = 0.4;
/** The slope at a gear's edge, mm: 30 µm, about a pixel at the train view, so a rim shows without changing the teeth. */
const BEVEL_MM = 0.03;
/** The hour wheel's tube, as a multiple of a shaft's radius. */
const HOUR_TUBE_SCALE = 1.6;

type Tone = Role | 'plate' | 'southPole';

export interface Probe {
  part: Role;
  /** Where the point is on the canvas, in CSS pixels. */
  x: number;
  y: number;
}

export interface MovementScene {
  setSize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void;
  setTheme(t: Theme): void;
  setPose(pose: Pose): void;
  /** Turn every arbor to its angle, and show the blurred wheels as smears. */
  setAngles(angles: Record<ArborId, number>, blurred: ReadonlySet<ArborId>): void;
  render(): void;
  /** Projected points, one per part, on its top face seen from the dial side or its bottom face seen from the back. */
  probes(side: 'dial' | 'back'): Probe[];
  /** Call when the context is lost. */
  onContextLost(callback: () => void): () => void;
  dispose(): void;
}

/**
 * Build the scene on `canvas`, whose WebGL 2 `context` the caller has made. A
 * browser that will not give one is answered by the widget's plan view.
 */
export function createScene(canvas: HTMLCanvasElement, context: WebGL2RenderingContext): MovementScene {
  // The context is made by the caller, who asks first whether there is one:
  // three.js logs an error to the console when it cannot get one.
  const renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV_DEG, 1, 1, 400);
  camera.up.set(0, 0, 1);

  scene.add(new AmbientLight(0xffffff, AMBIENT_SHARE * Math.PI));
  // A second light from behind, the mirror of the first, so the regulator
  // seen from the back is lit as the train is seen from the dial: a face
  // turned away from one light is turned to the other.
  for (const side of [1, -1]) {
    const sun = new DirectionalLight(0xffffff, DIRECTIONAL_SHARE * Math.PI);
    sun.position.set(LIGHT_DIRECTION[0], LIGHT_DIRECTION[1], LIGHT_DIRECTION[2] * side).multiplyScalar(100);
    scene.add(sun);
  }

  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const toned: { material: MeshLambertMaterial; tone: Tone }[] = [];

  const material = (tone: Tone, transparent = false): MeshLambertMaterial => {
    const m = new MeshLambertMaterial({ transparent });
    materials.push(m);
    toned.push({ material: m, tone });
    return m;
  };
  const geometry = <G extends BufferGeometry>(g: G): G => {
    geometries.push(g);
    return g;
  };
  const mesh = (g: BufferGeometry, m: Material): Mesh => new Mesh(geometry(g), m);

  const layout = movementLayout();

  // One group for each arbor, at its place in the plan, turned about its axis.
  const arbors = new Map<ArborId, Group>();
  for (const [arbor, p] of layout.positions) {
    const group = new Group();
    group.position.set(mm(p.xM), mm(p.yM), 0);
    scene.add(group);
    arbors.set(arbor, group);
  }
  const arborGroup = (arbor: ArborId): Group => {
    const g = arbors.get(arbor);
    if (!g) throw new Error(`no group for ${arbor}`);
    return g;
  };

  /** A flat disc of `radius` between two heights, its axis along z. */
  const cylinder = (
    radius: number,
    zBottom: number,
    zTop: number,
    m: Material,
    thetaStart = 0,
    thetaLength = 2 * Math.PI,
  ) => {
    const c = mesh(
      new CylinderGeometry(radius, radius, zTop - zBottom, CYLINDER_SEGMENTS, 1, false, thetaStart, thetaLength),
      m,
    );
    c.rotation.x = Math.PI / 2;
    c.position.z = (zTop + zBottom) / 2;
    return c;
  };

  // The gears, each with a smear disc that shows in its place when it is too fast to follow.
  const sharp = new Map<
    ArborId,
    { material: MeshLambertMaterial; smear: Mesh; smearMaterial: MeshLambertMaterial }[]
  >();
  const shaftSpan = new Map<ArborId, { low: number; high: number }>();
  const rootRadii: number[] = [];
  for (const spec of TRAIN_MESHES) {
    const pair = meshGeometry(spec, layout.positions, TRAIN_MODULE_M);
    for (const g of [pair.driver, pair.driven]) {
      const outline = gearOutline(g.teeth, mm(g.rootRadiusM), mm(g.outerRadiusM), g.phaseRad);
      const shape = new Shape(outline.map((p) => new Vector2(p.x, p.y)));
      // The bevel gives each gear a thin sloped rim that catches the light
      // differently, so the edge of a gear shows where it lies over another of
      // the same colour. The top face is still the token. The outline is
      // pulled in by the bevel's size, so the teeth keep the drawn size.
      const body = geometry(
        new ExtrudeGeometry(shape, {
          depth: mm(GEAR_THICKNESS_M) - 2 * BEVEL_MM,
          bevelEnabled: true,
          bevelThickness: BEVEL_MM,
          bevelSize: BEVEL_MM,
          bevelOffset: -BEVEL_MM,
          bevelSegments: 1,
        }),
      );
      const gm = material('train', true);
      const gear = new Mesh(body, gm);
      const bottom = mm(layout.gearBottomM(g.layer));
      gear.position.z = bottom + BEVEL_MM;
      arborGroup(g.arbor).add(gear);
      const sm = material('train', true);
      sm.opacity = 0;
      const smear = cylinder(mm(g.pitchRadiusM), bottom, bottom + mm(GEAR_THICKNESS_M), sm);
      smear.visible = false;
      arborGroup(g.arbor).add(smear);
      const list = sharp.get(g.arbor) ?? [];
      list.push({ material: gm, smear, smearMaterial: sm });
      sharp.set(g.arbor, list);
      const span = shaftSpan.get(g.arbor) ?? { low: bottom, high: bottom + mm(GEAR_THICKNESS_M) };
      span.low = Math.min(span.low, bottom);
      span.high = Math.max(span.high, bottom + mm(GEAR_THICKNESS_M));
      shaftSpan.set(g.arbor, span);
      rootRadii.push(g.rootRadiusM);
    }
  }
  const shaftRadius = mm(Math.min(...rootRadii)) * SHAFT_SHARE;
  const trainTop = mm(layout.trainTopM);

  // The barrel is a drum over its gear: the mainspring's part, standing for the spring inside.
  const barrelRoot = Math.max(
    ...TRAIN_MESHES.filter((m) => m.driver.arbor === 'barrel').map(
      (m) => meshGeometry(m, layout.positions, TRAIN_MODULE_M).driver.rootRadiusM,
    ),
  );
  const barrelSpan = shaftSpan.get('barrel');
  if (barrelSpan) {
    arborGroup('barrel').add(
      cylinder(mm(barrelRoot) * 0.85, barrelSpan.high, barrelSpan.high + mm(GEAR_THICKNESS_M), material('mainspring')),
    );
  }

  // The arbors' shafts. The ones that carry a hand, and the glide wheel's, are drawn in those parts' colours.
  const hands = layout.hands;
  const handArbors: Record<string, number> = {
    centre: hands.minute.zBottomM,
    seconds: hands.seconds.zBottomM,
    hour: hands.hour.zBottomM,
  };
  const magnet = layout.magnet;
  for (const [arbor, span] of shaftSpan) {
    const group = arborGroup(arbor);
    const handZ = handArbors[arbor];
    const top = handZ === undefined ? span.high : mm(handZ);
    if (arbor === 'glide') {
      group.add(cylinder(shaftRadius, mm(magnet.zTopM), span.high, material('glideWheel')));
    } else {
      // The hour wheel turns on a tube round the centre arbor's shaft, so it is a little wider.
      const radius = arbor === 'hour' ? shaftRadius * HOUR_TUBE_SCALE : shaftRadius;
      group.add(cylinder(radius, span.low, handZ === undefined ? span.high : trainTop, material('train')));
      if (handZ !== undefined) group.add(cylinder(radius, trainTop, top, material('hands')));
    }
  }

  // The glide wheel's magnet, two poles, and its smear.
  const glide = arborGroup('glide');
  const magnetRadius = mm(magnet.radiusM);
  const north = cylinder(
    magnetRadius,
    mm(magnet.zBottomM),
    mm(magnet.zTopM),
    material('glideWheel'),
    Math.PI / 2,
    Math.PI,
  );
  const south = cylinder(
    magnetRadius,
    mm(magnet.zBottomM),
    mm(magnet.zTopM),
    material('southPole'),
    (3 * Math.PI) / 2,
    Math.PI,
  );
  const magnetSmearMaterial = material('glideWheel', true);
  magnetSmearMaterial.opacity = 0;
  const magnetSmear = cylinder(magnetRadius, mm(magnet.zBottomM), mm(magnet.zTopM), magnetSmearMaterial);
  magnetSmear.visible = false;
  // CylinderGeometry's theta runs from +z, and the cylinder is stood on its end by a quarter turn about x, so a half from π/2 to 3π/2 lies towards +y: the north pole, at the wheel's starting angle.
  glide.add(north, south, magnetSmear);

  // The coil, IC, and crystal, on the back of the plate.
  const coil = cylinder(mm(layout.coil.radiusM), mm(layout.coil.zBottomM), mm(layout.coil.zTopM), material('coil'));
  coil.position.x = mm(layout.coil.xM);
  coil.position.y = mm(layout.coil.yM);
  scene.add(coil);
  const ic = mesh(
    new BoxGeometry(mm(layout.ic.sideM), mm(layout.ic.sideM), mm(layout.ic.zTopM - layout.ic.zBottomM)),
    material('ic'),
  );
  ic.position.set(mm(layout.ic.xM), mm(layout.ic.yM), mm((layout.ic.zTopM + layout.ic.zBottomM) / 2));
  scene.add(ic);
  const crystal = mesh(
    new CylinderGeometry(
      mm(layout.crystal.diameterM) / 2,
      mm(layout.crystal.diameterM) / 2,
      mm(layout.crystal.lengthM),
      CYLINDER_SEGMENTS,
    ),
    material('crystal'),
  );
  // CylinderGeometry stands along y already: the can lies along the plan's y axis.
  crystal.position.set(
    mm(layout.crystal.xM),
    mm(layout.crystal.yM),
    mm(layout.crystal.zTopM - layout.crystal.diameterM / 2),
  );
  scene.add(crystal);

  // The back plate: a rim and four straps, so the regulator shows through from the dial side.
  const plate = layout.plate;
  const rim = ring(mm(plate.radiusM), mm(plate.radiusM - plate.strapWidthM), mm(plate.zTopM - plate.zBottomM));
  const rimMesh = mesh(rim, material('plate'));
  rimMesh.position.z = mm(plate.zBottomM);
  scene.add(rimMesh);
  // Each strap spans the plate's diameter, so two make the four spokes.
  for (const angle of [Math.PI / 4, (3 * Math.PI) / 4]) {
    const strap = mesh(
      new BoxGeometry(mm(plate.radiusM) * 2, mm(plate.strapWidthM), mm(plate.zTopM - plate.zBottomM)),
      material('plate'),
    );
    strap.rotation.z = angle;
    strap.position.z = mm((plate.zTopM + plate.zBottomM) / 2);
    scene.add(strap);
  }

  // The dial ring, and the hands over it.
  const dial = layout.dialRing;
  const dialMesh = mesh(
    ring(mm(dial.radiusM), mm(dial.innerRadiusM), mm(dial.zTopM - dial.zBottomM)),
    material('plate'),
  );
  dialMesh.position.z = mm(dial.zBottomM);
  scene.add(dialMesh);
  const addHand = (arbor: ArborId, hand: typeof hands.hour): void => {
    const tail = mm(HAND_WIDTH_M) * 1.5;
    const length = mm(hand.lengthM) + tail;
    const bar = mesh(new BoxGeometry(mm(hand.widthM), length, mm(hand.zTopM - hand.zBottomM)), material('hands'));
    bar.position.set(0, (mm(hand.lengthM) - tail) / 2, mm((hand.zBottomM + hand.zTopM) / 2));
    arborGroup(arbor).add(bar);
  };
  addHand('hour', hands.hour);
  addHand('centre', hands.minute);
  addHand('seconds', hands.seconds);

  // ---- Colours, size, and the frame ----

  const southColour = new Color();
  const backgroundColour = new Color();
  function setTheme(t: Theme): void {
    backgroundColour.set(t.ui.background);
    for (const { material: m, tone } of toned) {
      if (tone === 'plate') m.color.set(t.ui.grid);
      else if (tone === 'southPole')
        m.color.set(southColour.set(colours(t).glideWheel).lerp(backgroundColour, SOUTH_PALE));
      else m.color.set(colours(t)[tone]);
    }
  }

  let cssWidth = 1;
  let cssHeight = 1;
  function setSize(w: number, h: number, devicePixelRatio: number): void {
    cssWidth = Math.max(1, w);
    cssHeight = Math.max(1, h);
    renderer.setPixelRatio(renderPixelRatio(devicePixelRatio));
    renderer.setSize(cssWidth, cssHeight, false);
    camera.aspect = cssWidth / cssHeight;
    camera.updateProjectionMatrix();
  }

  function setPose(pose: Pose): void {
    const [x, y, z] = cameraPositionM(pose);
    camera.position.set(mm(x), mm(y), mm(z));
    camera.lookAt(mm(pose.targetM[0]), mm(pose.targetM[1]), mm(pose.targetM[2]));
    camera.updateMatrixWorld();
  }

  function setAngles(angles: Record<ArborId, number>, blurred: ReadonlySet<ArborId>): void {
    for (const [arbor, group] of arbors) {
      group.rotation.z = angles[arbor];
      const smeared = blurred.has(arbor);
      const { sharp: sharpOpacity, smear: smearOpacity } = blurOpacities(smeared);
      for (const g of sharp.get(arbor) ?? []) {
        g.material.opacity = sharpOpacity;
        g.smear.visible = smeared;
        g.smearMaterial.opacity = smearOpacity;
      }
    }
    const smeared = blurred.has('glide');
    magnetSmear.visible = smeared;
    magnetSmearMaterial.opacity = blurOpacities(smeared).smear;
    north.visible = !smeared;
    south.visible = !smeared;
  }

  function render(): void {
    renderer.render(scene, camera);
  }

  function probes(side: 'dial' | 'back'): Probe[] {
    const at = (part: Role, x: number, y: number, z: number): Probe => {
      const p = new Vector3(mm(x), mm(y), mm(z)).project(camera);
      return { part, x: (p.x * 0.5 + 0.5) * cssWidth, y: (-p.y * 0.5 + 0.5) * cssHeight };
    };
    const barrel = layout.positions.get('barrel');
    const third = layout.positions.get('third');
    const glidePos = layout.positions.get('glide');
    if (!barrel || !third || !glidePos) throw new Error('the train lacks an arbor');
    if (side === 'dial') {
      const drumTop = (barrelSpan ? barrelSpan.high : 0) / MM + GEAR_THICKNESS_M;
      const thirdWheelTop = layout.gearBottomM(3) + GEAR_THICKNESS_M;
      return [
        at('mainspring', barrel.xM, barrel.yM, drumTop),
        // A point on the third wheel clear of every gear above it: 4 mm out from its arbor, away from the centre.
        at('train', third.xM - 4e-3, third.yM, thirdWheelTop),
        at('hands', 0, hands.minute.lengthM / 2, hands.minute.zTopM),
      ];
    }
    return [
      // The north half, on the +y side of the magnet while the wheel stands at its starting angle.
      at('glideWheel', glidePos.xM, glidePos.yM + magnet.radiusM / 2, magnet.zBottomM),
      at('coil', layout.coil.xM, layout.coil.yM, layout.coil.zBottomM),
      at('ic', layout.ic.xM, layout.ic.yM, layout.ic.zBottomM),
      at('crystal', layout.crystal.xM, layout.crystal.yM, layout.crystal.zBottomM),
    ];
  }

  function onContextLost(callback: () => void): () => void {
    const handler = (event: Event): void => {
      event.preventDefault();
      callback();
    };
    canvas.addEventListener('webglcontextlost', handler);
    return () => canvas.removeEventListener('webglcontextlost', handler);
  }

  function dispose(): void {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    renderer.dispose();
    // Release the context now rather than when the garbage collector gets to
    // it: a page has a few dozen at most, and a reader who scrolls back and
    // forth would mount the widget again and again.
    renderer.forceContextLoss();
  }

  return { setSize, setTheme, setPose, setAngles, render, probes, onContextLost, dispose };
}

/** An annulus between two radii, extruded `depth` up from z = 0. */
function ring(outer: number, inner: number, depth: number): ExtrudeGeometry {
  const shape = new Shape();
  shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
  const hole = new Path();
  hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  return new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: CYLINDER_SEGMENTS });
}

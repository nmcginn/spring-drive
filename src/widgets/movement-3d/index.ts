// The movement in three dimensions: the going train, the regulator, and the
// hands, in their part colours, turned by the simulation and by the reader
// (decisions 43 to 46). The glide wheel runs in detailed mode, regulated; every
// other arbor is geared to it by `gearing.ts`, so what turns is what the model
// says. Drag, or use the arrow keys, to turn the model; the presets move the
// camera to the whole movement, the train, or the regulator at the back.
//
// Without WebGL, or after the context is lost, the slot shows a plan of the
// same movement and says why. This module imports three.js only through
// `scene.ts`, and the registry imports this module only when the slot nears
// the viewport, so the library is fetched then and not before.

import { createHiDpiCanvas, type HiDpiCanvas } from '../../runtime/canvas.ts';
import { createButton, createMotionButton, createSlider, createToggle } from '../../runtime/controls.ts';
import { onSchemeChange, theme } from '../../runtime/palette.ts';
import { getScheduler, type Handle, type Scheduler, type WidgetStatus } from '../../runtime/scheduler.ts';
import { DEFAULT_PARAMS } from '../../sim/params.ts';
import type { ArborId, SimParams } from '../../sim/types.ts';
import { rolePart } from '../shared/colours.ts';
import { EXPLOSION_MAX } from './explode.ts';
import { createPartLabels, type PartLabels } from './part-labels.ts';
import { drawPlan } from './plan.ts';
import { createScene, type MovementScene } from './scene.ts';
import {
  PLAYBACK_RATES,
  PRESETS,
  advanceMovement,
  approachPose,
  arborAngles,
  arborSweeps,
  dragPose,
  explodedPose,
  explosionText,
  heightForWidth,
  initialMovementState,
  isBlurred,
  keyPose,
  presetPose,
  readouts,
  type MovementState,
  type PlaybackId,
  type Pose,
  type PresetId,
} from './logic.ts';
import { TRAIN_MESHES } from '../../sim/params.ts';

export interface Options {
  /** Injected by tests. Widgets on the page share the page's scheduler. */
  scheduler?: Scheduler;
  params?: SimParams;
  /** Tests set this to false to see the plan view that a browser without WebGL gets. */
  webgl?: boolean;
}

/** The most teeth any wheel on an arbor has: the pattern that would seem to crawl, if drawn sharp while too fast. */
const MOST_TEETH: ReadonlyMap<ArborId, number> = (() => {
  const teeth = new Map<ArborId, number>();
  for (const mesh of TRAIN_MESHES) {
    for (const side of [mesh.driver, mesh.driven])
      teeth.set(side.arbor, Math.max(teeth.get(side.arbor) ?? 0, side.teeth));
  }
  return teeth;
})();

/** Arbors that carry a hand are never drawn blurred: they turn a revolution an hour at the fastest. */
const SLOW_ARBORS: ReadonlySet<ArborId> = new Set(['centre', 'seconds', 'hour', 'minute']);

export function mount(el: HTMLElement, opts: Options = {}): () => void {
  const params = opts.params ?? DEFAULT_PARAMS;
  const scheduler = opts.scheduler ?? getScheduler();
  let state: MovementState = initialMovementState(params);
  let playback: PlaybackId = 'real';
  let preset: PresetId | null = 'whole';
  let explosion = 0;
  let status: WidgetStatus | undefined;
  let handle: Handle | undefined;
  let ticks = 0;
  let plain: HiDpiCanvas | undefined;
  let scene: MovementScene | undefined;
  let stopContextWatch: (() => void) | undefined;
  let destroyed = false;

  const root = document.createElement('div');
  root.className = 'widget widget-movement-3d';
  root.dataset.ticks = '0';

  // ---- The view ----
  const view = document.createElement('div');
  view.className = 'movement-view';
  const note = document.createElement('p');
  note.className = 'widget-note';
  note.hidden = true;
  note.setAttribute('role', 'status');

  let canvas = document.createElement('canvas');
  const gl = opts.webgl === false ? null : canvas.getContext('webgl2', { antialias: true, alpha: true });
  if (gl) {
    scene = createScene(canvas, gl as WebGL2RenderingContext);
  } else {
    canvas = useFallback(
      'This browser did not give the page WebGL, so the 3D view cannot run. This is a plan of the same movement instead.',
    );
  }
  prepare(canvas);
  view.append(canvas, note);
  let partLabels: PartLabels | undefined = scene ? createPartLabels(view) : undefined;

  let size = measure();
  let pose: Pose = presetPose('whole', size.aspect, explosion);
  let goal: Pose = pose;

  /** The canvas that is on screen, set up as the widget's one turnable, focusable view. */
  function prepare(c: HTMLCanvasElement): void {
    c.classList.add('movement-canvas');
    c.tabIndex = 0;
    c.setAttribute('role', 'group');
    c.setAttribute('aria-roledescription', '3D view');
    c.setAttribute(
      'aria-label',
      'A model of the movement: the going train from the barrel to the glide wheel, the glide wheel with its magnet and the coil, the IC, the crystal, and the hands. Drag or use the arrow keys to turn it.',
    );
  }

  /** Swap to a 2D canvas that draws the plan, saying why. Returns the canvas to use. */
  function useFallback(why: string): HTMLCanvasElement {
    note.textContent = why;
    note.hidden = false;
    plain = createHiDpiCanvas(view, heightForWidth, () => render());
    return plain.canvas;
  }

  // ---- Controls ----
  const controls = document.createElement('div');
  controls.className = 'controls';
  const motionButton = createMotionButton('the movement model', () => handle);
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const p of PRESETS) {
    const button = createButton({ label: p.label, ariaLabel: p.ariaLabel, onPress: () => choose(p.id) });
    presetButtons.set(p.id, button);
    controls.append(button);
  }
  const slow = createToggle({
    label: 'Slow motion',
    ariaLabel: 'Slow motion, 1/64 of real time: turn the movement slowly enough to follow its teeth',
    onChange: (on) => {
      playback = on ? 'slow' : 'real';
      refresh();
    },
  });
  const pull = createSlider({
    label: 'Pull apart',
    ariaLabel: 'Pull apart: separate the movement along its axis, to see the parts that hide each other',
    min: 0,
    max: EXPLOSION_MAX,
    step: 0.01,
    initial: 0,
    valueText: (v) => `gap between planes ${explosionText(v)}`,
    onInput: pulled,
  });
  // A plan has no depth to pull apart.
  if (!scene) pull.element.style.display = 'none';
  controls.prepend(motionButton.element);
  controls.append(slow.element, pull.element);
  syncPresetButtons();

  // ---- Readouts ----
  const readoutList = document.createElement('dl');
  readoutList.className = 'readouts';
  const valueCells = readouts(state, pose, playback, explosion).map(({ label, role }) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    if (role) {
      dt.className = 'part';
      dt.dataset.part = rolePart(role);
    }
    const dd = document.createElement('dd');
    readoutList.append(dt, dd);
    return dd;
  });

  root.append(controls, view, readoutList);
  el.append(root);

  // ---- Size, pose, and the frame ----
  function measure(): { width: number; height: number; aspect: number } {
    const width = Math.max(1, Math.floor(canvas.getBoundingClientRect().width || view.clientWidth || 1));
    const height = heightForWidth(width);
    return { width, height, aspect: width / height };
  }

  function applySize(): void {
    size = measure();
    if (!scene) return;
    canvas.style.height = `${size.height}px`;
    scene.setSize(size.width, size.height, window.devicePixelRatio);
    if (preset && pose === goal) {
      goal = pose = presetPose(preset, size.aspect, explosion);
    }
    scene.setPose(pose);
    scene.setTheme(theme());
  }
  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => {
          applySize();
          render();
        });
  if (scene) {
    observer?.observe(canvas);
    applySize();
    stopContextWatch = scene.onContextLost(() =>
      lose(
        'The 3D view was lost, which a browser does when its graphics driver resets. This is a plan of the same movement instead.',
      ),
    );
  }

  /** Replace the 3D canvas with the plan, after the context is gone. */
  function lose(why: string): void {
    if (!scene || destroyed) return;
    observer?.disconnect();
    stopContextWatch?.();
    stopContextWatch = undefined;
    scene.dispose();
    scene = undefined;
    partLabels?.destroy();
    partLabels = undefined;
    // The plan has no depth to pull apart.
    pull.element.style.display = 'none';
    explosion = 0;
    canvas.remove();
    canvas = useFallback(why);
    prepare(canvas);
    view.prepend(canvas);
    bindInput(canvas);
    render();
  }

  function render(): void {
    if (destroyed) return;
    const angles = arborAngles(state);
    if (scene) {
      const sweeps = arborSweeps(state.sweepRad);
      const blurred = new Set<ArborId>();
      for (const [arbor, teeth] of MOST_TEETH) {
        if (!SLOW_ARBORS.has(arbor) && isBlurred(sweeps[arbor], teeth)) blurred.add(arbor);
      }
      scene.setAngles(angles, blurred);
      scene.setPose(pose);
      if (explosion !== sceneExplosion) {
        scene.setExplosion(explosion);
        sceneExplosion = explosion;
      }
      scene.render();
      publishProbes();
      placeLabels();
    } else if (plain) {
      const ctx = plain.context;
      const s = plain.size();
      if (ctx) {
        ctx.clearRect(0, 0, s.cssWidth, s.cssHeight);
        drawPlan(ctx, s, theme(), angles, pose.azimuthRad);
      }
    }
    root.dataset.ticks = String(ticks);
    readouts(state, pose, playback, explosion).forEach(({ value }, i) => {
      const cell = valueCells[i];
      if (cell && cell.textContent !== value) cell.textContent = value;
    });
  }

  let sceneExplosion = 0;
  /** Write each part's name where the part is, while the movement is pulled apart. */
  function placeLabels(): void {
    if (!scene || !partLabels) return;
    if (explosion <= 0) {
      partLabels.hide();
      return;
    }
    const key = `${explosion}|${pose.azimuthRad}|${pose.elevationRad}|${pose.distanceM}|${pose.targetM.join(',')}|${size.width}x${size.height}`;
    const s = scene;
    partLabels.update(key, size, (part) => s.project(part.anchorM, part.topTier));
  }

  /** Where each part's probe point falls on the canvas, for the e2e test that samples pixels there. */
  let lastProbePose: Pose | undefined;
  function publishProbes(): void {
    if (!scene || lastProbePose === pose) return;
    lastProbePose = pose;
    root.dataset.probes = JSON.stringify({ dial: scene.probes('dial'), back: scene.probes('back') });
  }

  function pulled(value: number): void {
    const before = explosion;
    explosion = value;
    if (preset) goal = presetPose(preset, size.aspect, explosion);
    else goal = pose = explodedPose(pose, before, explosion);
    // A reader's hand is on the slider: the camera follows at once, and gliding is for the presets.
    pose = goal;
    refresh();
  }

  function refresh(): void {
    // Not ticking, nothing moves on its own, so a change has to be drawn by hand.
    render();
  }

  // ---- Presets, drag, keys ----
  function syncPresetButtons(): void {
    for (const [id, button] of presetButtons) button.setAttribute('aria-pressed', String(id === preset));
  }

  function choose(id: PresetId): void {
    preset = id;
    goal = presetPose(id, size.aspect, explosion);
    syncPresetButtons();
    // The camera glides there while the widget ticks. Paused, offscreen, or under
    // reduced motion nothing may move by itself, so it goes straight there.
    if (!status?.ticking) pose = goal;
    refresh();
  }

  function turned(next: Pose): void {
    pose = goal = next;
    preset = null;
    syncPresetButtons();
    refresh();
  }

  let drag: { id: number; x: number; y: number } | undefined;
  function bindInput(c: HTMLCanvasElement): void {
    c.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      c.setPointerCapture?.(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const kind = e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse';
      turned(dragPose(pose, e.clientX - drag.x, e.clientY - drag.y, kind));
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    const end = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) drag = undefined;
    };
    c.addEventListener('pointerup', end);
    // The browser cancels a touch when it takes the gesture for a vertical scroll.
    c.addEventListener('pointercancel', end);
    // The view stands above the controls on screen but after them in Tab
    // order, so reaching it from the button below can leave its top cut off by
    // the viewport's edge, even by a fraction of a pixel, and a focused
    // control must be wholly in view. Centre it, but only when it is not.
    c.addEventListener('focus', () => {
      const r = c.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) c.scrollIntoView?.({ block: 'center' });
    });
    c.addEventListener('keydown', (e) => {
      const next = keyPose(pose, e.key);
      if (!next) return;
      e.preventDefault();
      turned(next);
    });
  }
  bindInput(canvas);

  // ---- The scheduler ----
  handle = scheduler.register(root, {
    name: 'movement-3d',
    tick(dtS) {
      state = advanceMovement(state, dtS, PLAYBACK_RATES[playback], params);
      if (pose !== goal) pose = approachPose(pose, goal, dtS).pose;
      ticks += 1;
      render();
    },
    onStatus(s) {
      status = s;
      motionButton.update(s);
      if (!s.ticking) {
        // A camera on its way to a preset stops where the widget stops, so
        // its still frame is the goal, not a pose between two.
        if (pose !== goal) pose = goal;
        state = { ...state, sweepRad: 0 };
        render();
      }
    },
  });
  const stopSchemeWatch = onSchemeChange(() => {
    scene?.setTheme(theme());
    render();
  });
  scene?.setTheme(theme());
  render();

  return () => {
    if (destroyed) return;
    handle?.unregister();
    handle = undefined;
    stopSchemeWatch();
    observer?.disconnect();
    stopContextWatch?.();
    partLabels?.destroy();
    scene?.dispose();
    scene = undefined;
    plain?.destroy();
    destroyed = true;
    root.remove();
  };
}

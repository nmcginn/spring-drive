import type { CDPSession, Page } from '@playwright/test';
import { THEMES, type Scheme } from '../../src/runtime/palette.ts';
import { rolePart, type Role } from '../../src/widgets/shared/colours.ts';
import { expect, expectStill, expectTicking, frames, press, readout, test, ticks } from './fixtures.ts';

// The 3D movement, in a real browser with WebGL (headless Chromium renders it
// in software). Vitest proves the arithmetic, the plan view, and the contract
// in a DOM without WebGL; this proves what only a GPU path can: that three.js
// is fetched only when the slot nears the viewport, that the scene renders
// each part in its palette colour, that a touch drag and a swipe do what
// decision 43 says, that mounting and unmounting twenty times does not leak
// contexts, and that a browser without WebGL gets the plan and a reason.

const MOVEMENT = '.widget-movement-3d';
const CHUNK = /movement-3d-[\w-]+\.js/;
const PROSE_GAP_PX = 4000;

/** Serve the article with a tall block of "prose" before every widget slot, so slots are screens apart. */
async function padded(page: Page): Promise<void> {
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replaceAll(
      '<figure class="widget-slot"',
      `<div class="test-prose" style="height: ${PROSE_GAP_PX}px"></div><figure class="widget-slot"`,
    );
    await route.fulfill({ response, body: html });
  });
}

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('[data-widget="movement-3d"]').scrollIntoViewIfNeeded();
  await expect(page.locator(MOVEMENT)).toBeVisible();
  // The widget is taller than its slot was, so it has pushed itself below the fold.
  await view(page).scrollIntoViewIfNeeded();
  await expect(view(page)).toBeInViewport();
}

const turned = (page: Page) => readout(page, MOVEMENT, 'Turned');
const view = (page: Page) => page.locator(`${MOVEMENT} canvas`);

/** Wait for the camera to arrive at a preset: the readouts do not say, so the probes settle. */
async function settled(page: Page): Promise<void> {
  let last = '';
  await expect
    .poll(async () => {
      const now = (await page.locator(MOVEMENT).getAttribute('data-probes')) ?? '';
      const same = now === last && now !== '';
      last = now;
      return same;
    })
    .toBe(true);
}

interface Probe {
  part: Role;
  x: number;
  y: number;
}

async function probes(page: Page, side: 'dial' | 'back'): Promise<Probe[]> {
  const json = await page.locator(MOVEMENT).getAttribute('data-probes');
  return (JSON.parse(json ?? '{}') as Record<string, Probe[]>)[side] ?? [];
}

/**
 * The mean colour of a 5 × 5 block of the canvas at each of `points`, in CSS
 * pixels: the canvas is screenshotted, and the screenshot decoded in the page.
 */
async function sample(page: Page, points: { x: number; y: number }[]): Promise<[number, number, number][]> {
  const png = await view(page).screenshot();
  const scale = await page.evaluate(() => devicePixelRatio);
  return page.evaluate(
    async ({ base64, points, scale }) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const c = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      return points.map(({ x, y }) => {
        const half = 2;
        const { data } = ctx.getImageData(Math.round(x * scale) - half, Math.round(y * scale) - half, 5, 5);
        const mean = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4)
          for (let k = 0; k < 3; k++) mean[k]! += data[i + k]! / (data.length / 4);
        return mean as [number, number, number];
      });
    },
    { base64: png.toString('base64'), points, scale },
  );
}

function hexRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/**
 * A swipe or drag by a finger, through the browser's own touch pipeline, so
 * `touch-action` decides what it does, as it would under a real thumb.
 */
async function touchDrag(
  cdp: CDPSession,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12,
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('movement-3d', () => {
  test('fetches nothing of three.js until its slot nears the viewport', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => requested.push(new URL(r.url()).pathname));
    await padded(page);
    await page.goto('/');
    await frames(page, 10);
    expect(requested.filter((p) => CHUNK.test(p))).toEqual([]);
    await expect(page.locator('[data-widget="movement-3d"]')).not.toHaveAttribute('data-mounted');

    await page.locator('[data-widget="movement-3d"]').scrollIntoViewIfNeeded();
    await expect(page.locator(MOVEMENT)).toBeVisible();
    expect(requested.filter((p) => CHUNK.test(p))).toHaveLength(1);
  });

  test('renders in WebGL, ticks, and shows the whole movement at 8 rev/s', async ({ page, snap }) => {
    await open(page);
    await expectTicking(page, MOVEMENT);
    await expect(page.locator(`${MOVEMENT} .widget-note`)).toBeHidden();
    const webgl = await view(page).evaluate((c: HTMLCanvasElement) => c.getContext('webgl2') !== null);
    expect(webgl).toBe(true);
    await expect(readout(page, MOVEMENT, 'Glide wheel')).toHaveText('8.00\u202frev/s');
    await expect(readout(page, MOVEMENT, 'Seconds arbor')).toHaveText('1.00\u202frev/min');
    await expect(readout(page, MOVEMENT, 'Train ratio, glide : barrel')).toHaveText('296,229\u202f:\u202f1');
    await settled(page);
    await snap(page, 'movement-3d-whole');
  });

  test('moves its camera to each preset, and marks the one it is at', async ({ page, snap }) => {
    await open(page);
    for (const [name, shot] of [
      ['Train', 'train'],
      ['Regulator', 'regulator'],
      ['Whole movement', 'whole-again'],
    ] as const) {
      const button = page.getByRole('button', { name: new RegExp(`^${name}`) });
      await press(button);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await settled(page);
      await snap(page, `movement-3d-${shot}`);
    }
  });

  test('turns by a mouse drag, which also tilts, and clears the preset', async ({ page, snap }) => {
    test.skip(await page.evaluate(() => navigator.maxTouchPoints > 0), 'a mouse drag is the desktop project’s');
    await open(page);
    const before = await turned(page).textContent();
    const box = (await view(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    await expect(turned(page)).not.toHaveText(before ?? '');
    await expect(page.locator(`${MOVEMENT} button[aria-pressed="true"]`)).toHaveCount(0);
    await snap(page, 'movement-3d-dragged');
  });

  test('turns with the arrow keys once focused, and leaves other keys alone', async ({ page }) => {
    await open(page);
    await view(page).focus();
    const before = await turned(page).textContent();
    await page.keyboard.press('ArrowLeft');
    await expect(turned(page)).not.toHaveText(before ?? '');
    const once = await turned(page).textContent();
    await page.keyboard.press('Tab');
    await expect(view(page)).not.toBeFocused();
    expect(await turned(page).textContent()).toBe(once);
  });

  test('on touch, a horizontal drag spins the model and a vertical swipe scrolls the page', async ({
    page,
    context,
  }) => {
    test.skip(await page.evaluate(() => navigator.maxTouchPoints === 0), 'touch is the mobile project’s');
    await open(page);
    const cdp = await context.newCDPSession(page);
    const box = (await view(page).boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    const before = await turned(page).textContent();
    const scrollBefore = await page.evaluate(() => scrollY);
    await touchDrag(cdp, { x: middle.x - 60, y: middle.y }, { x: middle.x + 90, y: middle.y });
    await expect(turned(page)).not.toHaveText(before ?? '');
    expect(await page.evaluate(() => scrollY)).toBe(scrollBefore);

    const turnedBeforeSwipe = await turned(page).textContent();
    await touchDrag(cdp, { x: middle.x, y: middle.y + 100 }, { x: middle.x, y: middle.y - 100 });
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scrollBefore + 20);
    expect(await turned(page).textContent()).toBe(turnedBeforeSwipe);
  });

  test('slows to a 64th of real time from its speed control, still ticking', async ({ page, snap }) => {
    await open(page);
    const slow = page.locator(MOVEMENT).getByRole('button', { name: /^Slow motion/ });
    await expect(slow).toHaveAttribute('aria-pressed', 'false');
    await press(slow);
    await expect(slow).toHaveAttribute('aria-pressed', 'true');
    await expect(readout(page, MOVEMENT, 'Playback')).toHaveText('1/64×');
    await expectTicking(page, MOVEMENT);
    await snap(page, 'movement-3d-slow-motion');
    await press(slow);
    await expect(readout(page, MOVEMENT, 'Playback')).toHaveText('1×');
  });

  test('under reduced motion, stills the model, yet a drag still turns it and nothing coasts after release', async ({
    page,
    snap,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await expectStill(page, MOVEMENT);
    await expect(page.getByRole('button', { name: 'Play the movement model' })).toBeVisible();
    await view(page).focus();
    const before = await turned(page).textContent();
    await page.keyboard.press('ArrowRight');
    await expect(turned(page)).not.toHaveText(before ?? '');
    const once = await turned(page).textContent();
    await frames(page, 30);
    // Nothing coasted on, and nothing ticked: the reader drove it.
    expect(await turned(page).textContent()).toBe(once);
    expect(await ticks(page, MOVEMENT)).toBe(0);
    await snap(page, 'movement-3d-reduced-motion');
  });

  test('keeps a preset’s own pose under reduced motion: it goes there at once, not by gliding', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    const before = await page.locator(MOVEMENT).getAttribute('data-probes');
    await press(page.getByRole('button', { name: /^Regulator/ }));
    // No ticks to glide on: the next frame's probes are already the goal's.
    await frames(page, 2);
    const after = await page.locator(MOVEMENT).getAttribute('data-probes');
    expect(after).not.toBe(before);
    await frames(page, 10);
    expect(await page.locator(MOVEMENT).getAttribute('data-probes')).toBe(after);
  });

  // Each part is its palette token to within lighting: the one ambient light
  // and two directional lights add up to 0.969 of a token on a face turned
  // to a light (about 1.5 % in sRGB, 3 of 200), and the 5 × 5 block averages
  // anti-aliased pixels at the edge of a face if the probe is off by a pixel
  // or two. Ten of 255 per channel holds both with room, yet is far below the
  // gap between any two of the parts drawn: the closest, by their largest
  // channel, are the mainspring and the coil in the light scheme (42 apart)
  // and the glide wheel and the IC in the dark (44), so a part drawn as
  // another's colour could not pass.
  const COLOUR_TOLERANCE = 10;
  for (const scheme of ['light', 'dark'] as const satisfies readonly Scheme[]) {
    test(`draws each part in its palette colour, ${scheme} scheme`, async ({ page, snap }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await open(page);
      for (const [preset, side] of [
        ['Train', 'dial'],
        ['Regulator', 'back'],
      ] as const) {
        await press(page.getByRole('button', { name: new RegExp(`^${preset}`) }));
        await settled(page);
        const points = await probes(page, side);
        expect(points.length).toBeGreaterThan(2);
        const colours = await sample(page, points);
        points.forEach((p, i) => {
          const expected = hexRgb(THEMES[scheme].parts[rolePart(p.part)]);
          const got = colours[i]!;
          for (let k = 0; k < 3; k++) {
            expect(
              Math.abs(got[k]! - expected[k]!),
              `${p.part} channel ${k}: ${got.map(Math.round)} vs ${expected}`,
            ).toBeLessThanOrEqual(COLOUR_TOLERANCE);
          }
        });
        await snap(page, `movement-3d-colours-${scheme}-${preset.toLowerCase()}`);
      }
    });
  }

  test('shows a plan of the movement and says why, in a browser without WebGL', async ({ page, snap }) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
        return (getContext as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof getContext;
    });
    await open(page);
    await expect(page.locator(`${MOVEMENT} .widget-note`)).toContainText('WebGL');
    await expectTicking(page, MOVEMENT);
    // The plan is drawn: its canvas holds more than one colour.
    await frames(page, 3);
    const colours = await view(page).evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const seen = new Set<number>();
      for (let i = 0; i < data.length; i += 4 * 97) seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
      return seen.size;
    });
    expect(colours).toBeGreaterThan(3);
    await snap(page, 'movement-3d-no-webgl');
  });

  test('falls back to the plan, saying so, when the GPU context is lost', async ({ page, snap }) => {
    await open(page);
    await expectTicking(page, MOVEMENT);
    await view(page).evaluate((c: HTMLCanvasElement) => {
      c.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    });
    await expect(page.locator(`${MOVEMENT} .widget-note`)).toContainText('lost');
    // The slot is still a working widget: it ticks, and the new canvas turns by key.
    await expectTicking(page, MOVEMENT);
    await view(page).focus();
    const before = await turned(page).textContent();
    await page.keyboard.press('ArrowLeft');
    await expect(turned(page)).not.toHaveText(before ?? '');
    await snap(page, 'movement-3d-context-lost');
  });

  test('releases its WebGL context on unmount, so twenty mounts in a row stay within the browser’s limit', async ({
    page,
  }) => {
    const warnings: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });
    await open(page);
    const url = await page.evaluate(
      () => performance.getEntriesByType('resource').find((r) => /movement-3d-[\w-]+\.js/.test(r.name))?.name ?? '',
    );
    expect(url).not.toBe('');
    const result = await page.evaluate(async (chunk) => {
      const { mount } = (await import(/* @vite-ignore */ chunk)) as { mount: (el: HTMLElement) => () => void };
      let lostAfterUnmount = 0;
      for (let i = 0; i < 20; i++) {
        const host = document.createElement('div');
        document.body.append(host);
        const unmount = mount(host);
        const canvas = host.querySelector('canvas')!;
        const gl = canvas.getContext('webgl2');
        unmount();
        if (gl?.isContextLost()) lostAfterUnmount++;
        host.remove();
      }
      // A twenty-first still gets a live context.
      const host = document.createElement('div');
      document.body.append(host);
      const unmount = mount(host);
      const live = host.querySelector('canvas')!.getContext('webgl2')?.isContextLost() === false;
      unmount();
      host.remove();
      return { lostAfterUnmount, live };
    }, url);
    expect(result).toEqual({ lostAfterUnmount: 20, live: true });
    expect(warnings.filter((w) => /too many active webgl contexts/i.test(w))).toEqual([]);
  });

  test('stops on global pause, keeps its still frame, and resumes', async ({ page }) => {
    await open(page);
    await expectTicking(page, MOVEMENT);
    await press(page.getByRole('button', { name: 'Pause animations' }));
    await expectStill(page, MOVEMENT);
    // Turning by hand still works while paused: the reader is driving.
    await view(page).focus();
    const before = await turned(page).textContent();
    await page.keyboard.press('ArrowLeft');
    await expect(turned(page)).not.toHaveText(before ?? '');
    await press(page.getByRole('button', { name: 'Resume animations' }));
    await expectTicking(page, MOVEMENT);
  });
});

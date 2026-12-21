import { describe, expect, it } from 'vitest';
import { placeLabels, stackLabels } from '../../src/widgets/shared/labels.ts';

describe('placeLabels', () => {
  it('writes each label beside its anchor, to the right if it fits, else to the left, and never over another', () => {
    const placed = placeLabels(
      [
        { x: 100, width: 40 }, // right of its anchor
        { x: 290, width: 40 }, // no room right: left
        { x: 95, width: 40 }, // right overlaps the first: left
        { x: 100, width: 40 }, // both sides taken: left off
      ],
      0,
      300,
    );
    expect(placed).toEqual([{ from: 104, to: 144 }, { from: 246, to: 286 }, { from: 51, to: 91 }, null]);
  });

  it('leaves off a label with no room on either side of the bounds', () => {
    expect(placeLabels([{ x: 20, width: 40 }], 10, 50)).toEqual([null]);
  });
});

describe('stackLabels', () => {
  const H = 14;
  const GAP = 2;

  it('puts a label that has room centred on what it names', () => {
    expect(stackLabels([100], H, 0, 300)).toEqual([93]);
  });

  it('pushes labels that want the same place apart, in the order of their heights, with the gap between', () => {
    const tops = stackLabels([100, 100, 100], H, 0, 300);
    const sorted = tops.map((t) => t ?? NaN).sort((a, b) => a - b);
    expect(sorted[1]! - sorted[0]!).toBeGreaterThanOrEqual(H + GAP);
    expect(sorted[2]! - sorted[1]!).toBeGreaterThanOrEqual(H + GAP);
  });

  it('keeps the labels in the order of what they name, whatever order they were given', () => {
    const [a, b, c] = stackLabels([200, 50, 120], H, 0, 300);
    expect(b!).toBeLessThan(c!);
    expect(c!).toBeLessThan(a!);
  });

  it('packs a crowd at the bottom edge against it, and leaves none past it', () => {
    const tops = stackLabels([299, 299, 299, 299], H, 0, 300);
    expect(Math.max(...tops.map((t) => t!))).toBeLessThanOrEqual(300 - H);
    const sorted = tops.map((t) => t!).sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(H + GAP);
  });

  it('packs a crowd at the top edge against it', () => {
    const tops = stackLabels([0, 0, 0], H, 0, 300);
    expect(Math.min(...tops.map((t) => t!))).toBe(0);
  });

  it('never overlaps, however the labels fall, in a thousand seeded layouts', () => {
    let seed = 12345;
    const next = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let n = 0; n < 1000; n++) {
      const wanted = Array.from({ length: 1 + Math.floor(next() * 12) }, () => next() * 400 - 50);
      const tops = stackLabels(wanted, H, 0, 400);
      const placed = tops.filter((t): t is number => t !== null).sort((a, b) => a - b);
      for (let i = 0; i < placed.length; i++) {
        expect(placed[i]!).toBeGreaterThanOrEqual(0);
        expect(placed[i]! + H).toBeLessThanOrEqual(400 + 1e-9);
        if (i > 0) expect(placed[i]! - placed[i - 1]!).toBeGreaterThanOrEqual(H + GAP - 1e-9);
      }
    }
  });

  it('leaves off the labels that the column has no room for, rather than overlap them', () => {
    const tops = stackLabels([10, 20, 30, 40], H, 0, 40);
    expect(tops.filter((t) => t === null).length).toBeGreaterThan(0);
    expect(tops.filter((t) => t !== null).length).toBe(Math.floor((40 + GAP) / (H + GAP)));
  });
});

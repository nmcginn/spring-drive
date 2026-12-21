// Placing text labels along a line so none overlaps another. Pure, so the
// rule is tested once (tests/widgets/labels.test.ts).

/**
 * Where to write each label along a line, beside its anchor at `x`: to the
 * right if there is room, else to the left. Labels are placed in the order
 * given, which is their priority, and a label that would overlap one already
 * placed, on either side, or run past `minX` or `maxX`, is left off (null).
 * The lenz-brake widget names each run beside where it stopped, the current
 * run first; the loop widget names each event on its scope, newest first.
 */
export function placeLabels(
  labels: readonly { x: number; width: number }[],
  minX: number,
  maxX: number,
  gapPx = 4,
): ({ from: number; to: number } | null)[] {
  const placed: { from: number; to: number }[] = [];
  const clear = (span: { from: number; to: number }) =>
    span.from >= minX && span.to <= maxX && placed.every((o) => span.to + gapPx <= o.from || span.from >= o.to + gapPx);
  return labels.map(({ x, width }) => {
    const right = { from: x + gapPx, to: x + gapPx + width };
    const left = { from: x - gapPx - width, to: x - gapPx };
    const span = [right, left].find(clear) ?? null;
    if (span) placed.push(span);
    return span;
  });
}

/**
 * Where to put a column of labels so that none overlaps another, each as near
 * as it can be to the height `wantedY` of what it names (its centre, so a
 * label of `heightPx` is centred there if it can be). Returns each label's
 * top edge, in the order given, or null for one the column has no room for
 * between `minY` and `maxY`. Labels are pushed down from the top, then up
 * from the bottom, so a crowd at the edge is packed against it; the ones that
 * stay null are the last to fit on the side that overflows. The exploded
 * movement names its parts in two columns, one each side of the model.
 */
export function stackLabels(
  wantedY: readonly number[],
  heightPx: number,
  minY: number,
  maxY: number,
  gapPx = 2,
): (number | null)[] {
  const order = wantedY.map((_, i) => i).sort((a, b) => (wantedY[a] ?? 0) - (wantedY[b] ?? 0) || a - b);
  const tops = new Map<number, number>();
  let floor = minY;
  for (const i of order) {
    const top = Math.max(floor, (wantedY[i] ?? 0) - heightPx / 2);
    tops.set(i, top);
    floor = top + heightPx + gapPx;
  }
  // Packed against the bottom edge where the last ones ran past it.
  let ceiling = maxY;
  for (const i of [...order].reverse()) {
    const top = Math.min(tops.get(i) ?? 0, ceiling - heightPx);
    tops.set(i, top);
    ceiling = top - gapPx;
  }
  return wantedY.map((_, i) => {
    const top = tops.get(i) ?? 0;
    return top >= minY - 1e-9 ? top : null;
  });
}

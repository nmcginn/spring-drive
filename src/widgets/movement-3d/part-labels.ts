// The names of the parts, written over the pulled-apart movement (M10c): one
// label for each part, in its part colour as the prose names it, in a column
// on whichever side of the view the part is nearer, with a line to the part.
// Where the labels stand is `stackLabels`'s (so none overlaps another); this
// only draws them, in the page's DOM rather than on the canvas so that they
// are text, in the page's own type and colours, and sharp at any pixel ratio.

import { labelledParts, type ExplodedPart } from './explode.ts';
import { rolePart } from '../shared/colours.ts';
import { stackLabels } from '../shared/labels.ts';

/** A label's height, px: one line of 11 px type with a pixel above and below. */
export const LABEL_HEIGHT_PX = 16;
/** The distance from the view's edge to a label, px. */
const EDGE_PX = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';

export interface PartLabels {
  /**
   * Place every label for the camera as it is. `key` says what the place
   * depends on (the view, the size, the slider), so that nothing is touched
   * while it has not changed. `project` gives a part's anchor on the canvas.
   */
  update(
    key: string,
    size: { width: number; height: number },
    project: (part: ExplodedPart) => { x: number; y: number },
  ): void;
  /** Take the labels away, and forget where they were. */
  hide(): void;
  destroy(): void;
}

export function createPartLabels(host: HTMLElement): PartLabels {
  const layer = document.createElement('div');
  layer.className = 'movement-labels';
  // The labels repeat what the controls and the view's own description already say, in a form only the eye can use.
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'movement-leaders');
  layer.append(svg);

  const entries = labelledParts().map((part) => {
    const el = document.createElement('span');
    el.className = 'movement-label';
    el.textContent = part.label;
    if (part.role) {
      el.classList.add('part');
      el.dataset.part = rolePart(part.role);
    }
    const group = document.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'movement-leader');
    if (part.role) {
      group.classList.add('part');
      group.dataset.part = rolePart(part.role);
    }
    const line = document.createElementNS(SVG_NS, 'line');
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('r', '2.5');
    group.append(line, dot);
    svg.append(group);
    layer.append(el);
    return { part, el, group, line, dot, width: 0 };
  });
  host.append(layer);

  let lastKey = '';

  function update(
    key: string,
    size: { width: number; height: number },
    project: (part: ExplodedPart) => { x: number; y: number },
  ): void {
    if (key === lastKey && !layer.hidden) return;
    lastKey = key;
    layer.hidden = false;
    const anchors = entries.map((e) => project(e.part));
    for (const side of ['left', 'right'] as const) {
      const column = entries
        .map((entry, i) => ({ entry, anchor: anchors[i] ?? { x: 0, y: 0 } }))
        .filter(({ anchor }) => anchor.x < size.width / 2 === (side === 'left'));
      const tops = stackLabels(
        column.map(({ anchor }) => anchor.y),
        LABEL_HEIGHT_PX,
        0,
        size.height,
      );
      column.forEach(({ entry: e, anchor }, k) => {
        const top = tops[k] ?? null;
        e.el.hidden = top === null;
        e.group.style.display = top === null ? 'none' : '';
        if (top === null) return;
        // A label's width is its text's, which does not change, so it is measured once, when first shown.
        if (e.width === 0) e.width = e.el.offsetWidth;
        const left = side === 'left' ? EDGE_PX : size.width - EDGE_PX - e.width;
        e.el.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
        const edgeX = side === 'left' ? left + e.width : left;
        e.line.setAttribute('x1', edgeX.toFixed(1));
        e.line.setAttribute('y1', (top + LABEL_HEIGHT_PX / 2).toFixed(1));
        e.line.setAttribute('x2', anchor.x.toFixed(1));
        e.line.setAttribute('y2', anchor.y.toFixed(1));
        e.dot.setAttribute('cx', anchor.x.toFixed(1));
        e.dot.setAttribute('cy', anchor.y.toFixed(1));
      });
    }
  }

  return {
    update,
    hide() {
      layer.hidden = true;
      lastKey = '';
    },
    destroy() {
      layer.remove();
    },
  };
}

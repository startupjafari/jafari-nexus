/**
 * Width of what a cell actually shows: text runs, icons and inline boxes
 * (badges, buttons), plus the cell's own padding. Block wrappers are skipped —
 * they stretch to the cell and would report its current width, not the
 * content's. 0 when nothing can be measured (no layout, as in jsdom).
 */
export function contentWidth(cell: HTMLElement): number {
  const doc = cell.ownerDocument;
  const view = doc.defaultView;
  if (!view) return 0;
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  const add = (r: DOMRect | undefined) => {
    if (!r || r.width <= 0) return;
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
  };
  const walker = doc.createTreeWalker(
    cell,
    view.NodeFilter.SHOW_ELEMENT | view.NodeFilter.SHOW_TEXT,
  );
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === view.Node.TEXT_NODE) {
      if (!n.textContent?.trim()) continue;
      const range = doc.createRange();
      range.selectNodeContents(n);
      // Text cut off with an ellipsis still reports its full run.
      add(
        typeof range.getBoundingClientRect === 'function'
          ? range.getBoundingClientRect()
          : undefined,
      );
    } else if (n instanceof view.Element) {
      const tag = n.tagName.toLowerCase();
      if (tag === 'svg' || tag === 'img' || view.getComputedStyle(n).display.startsWith('inline'))
        add(n.getBoundingClientRect());
    }
  }
  if (!(right > left)) return 0;
  const cs = view.getComputedStyle(cell);
  return right - left + (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
}

/** The widest content among `cells` (header and rendered rows of one column). */
export function fitWidth(cells: Iterable<HTMLElement>): number {
  let w = 0;
  for (const cell of cells) w = Math.max(w, contentWidth(cell));
  return Math.ceil(w);
}

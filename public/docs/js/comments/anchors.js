/** Between DOM selections and a block's text: what the server anchors to, and what a thread highlights. */
import { $, closedTogglesAround } from "../dom.js";
import { blockAnchors } from "../../../shared/comments/blocks.js";
import { state } from "../state.js";

// The doc's own text, without what mdview adds to it: a heading's anchor link, a code block's copy button.
const blocks = blockAnchors({ root: () => $("#doc"), decorations: ".heading-anchor, .code-copy" });

/** The block holding a DOM node, if it is in the doc. */
export const blockAt = blocks.blockAt;
/** What the server needs to anchor a selection: its block, the quote trimmed to that block, and its offset. */
export const anchorFromRange = blocks.anchorFromRange;
/** The Range a thread highlights: its quote inside its block, or the whole block when the quote is not there. */
export const rangeFor = blocks.rangeFor;

/** Where a range shows on the page: its own box, or the title of the outermost closed toggle hiding it. */
export function visibleRect(range) {
  const outer = closedTogglesAround(range.startContainer).at(-1);
  const shown = outer ? (outer.querySelector(":scope > summary") ?? outer) : range;
  return shown.getBoundingClientRect();
}

export function threadAtPoint(x, y) {
  let node;
  let offset;
  if (document.caretPositionFromPoint) {
    ({ offsetNode: node, offset } = document.caretPositionFromPoint(x, y) ?? {});
  } else {
    ({ startContainer: node, startOffset: offset } = document.caretRangeFromPoint?.(x, y) ?? {});
  }
  if (!node) return null;
  for (const [id, range] of state.comments.ranges) {
    if (range.isPointInRange(node, offset)) return id;
  }
  return null;
}

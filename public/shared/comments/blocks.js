/**
 * Comments on rendered Markdown (peanut's markdown.block): between a text
 * selection and what the server anchors to, and back from a thread to the
 * text it highlights. Shared by every page that renders Markdown with its
 * blocks tagged data-block="<index>": a branch's description now, mdview's
 * docs next.
 *
 * A comment names its block, its quote trimmed to that block, and the
 * quote's offset in the block's own text. Highlights use the CSS Custom
 * Highlight API, so marking text never touches the rendered DOM.
 */
import { findQuote } from "../lib/quote.js";

const MARKS = ["open", "turn", "suggested", "pending"];

/**
 * Block anchoring inside the element `root()` returns. `decorations` is a
 * selector for elements the renderer adds that are not the doc's text (a
 * heading's anchor link, a code block's copy button). With a `name`, it
 * paints highlights too, registered as `<name>-open`, `<name>-active` and
 * so on for `::highlight()` rules; a page that paints its own leaves it out.
 */
export function blockAnchors({ root, name = null, decorations = null }) {
  const highlights = name && "highlights" in CSS ? Object.fromEntries([...MARKS, "active"].map((mark) => [mark, new Highlight()])) : null;
  if (highlights) {
    highlights.active.priority = 1;
    for (const [mark, highlight] of Object.entries(highlights)) CSS.highlights.set(`${name}-${mark}`, highlight);
  }
  let painted = new Map();

  function blockAt(node) {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const block = el?.closest("[data-block]");
    return block && root()?.contains(block) ? block : null;
  }

  /** A block's own text nodes, leaving out decorations and any nested block (a list item's sub-list). */
  function ownTextNodes(block) {
    const nodes = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement.closest("[data-block]") === block && !(decorations && node.parentElement.closest(decorations)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  function blockByIndex(index) {
    return root()?.querySelector(`[data-block="${index}"]`) ?? null;
  }

  /** What the server needs to anchor a selection: its block, the quote trimmed to that block, and its offset; or null. */
  function anchorFromRange(range) {
    const block = blockAt(range.startContainer);
    if (!block) return null;
    const nodes = ownTextNodes(block);
    const text = nodes.map((n) => n.data).join("");
    const start = textOffset(nodes, range.startContainer, range.startOffset);
    const end = block.contains(range.endContainer) ? textOffset(nodes, range.endContainer, range.endOffset) : text.length;
    const raw = text.slice(start, end);
    const quote = raw.trim();
    if (!quote) return null;
    return { blockIndex: Number(block.dataset.block), quote, start: start + raw.length - raw.trimStart().length };
  }

  /** The Range a thread highlights: its quote inside its block, or the whole block when the quote is not there. */
  function rangeFor(thread) {
    const block = blockByIndex(thread.blockIndex);
    const nodes = block ? ownTextNodes(block) : [];
    if (!nodes.length) return null;
    const text = nodes.map((n) => n.data).join("");
    const [start, end] = findQuote(text, thread.quote, thread.start ?? 0) ?? [0, text.length];
    const range = document.createRange();
    range.setStart(...domPoint(nodes, start));
    range.setEnd(...domPoint(nodes, end));
    return range;
  }

  /** Highlights each thread's quote, tinted by `markOf`, and the `active` one on top. */
  function paint(threads, active, markOf) {
    painted = new Map();
    if (!highlights) return;
    for (const highlight of Object.values(highlights)) highlight.clear();
    for (const t of threads) {
      const range = rangeFor(t);
      if (!range) continue;
      painted.set(t.id, range);
      highlights[markOf(t)].add(range);
      if (t.id === active) highlights.active.add(range);
    }
  }

  /** The painted thread whose highlight holds the point (x, y), or null. */
  function threadAtPoint(x, y) {
    let node;
    let offset;
    if (document.caretPositionFromPoint) ({ offsetNode: node, offset } = document.caretPositionFromPoint(x, y) ?? {});
    else ({ startContainer: node, startOffset: offset } = document.caretRangeFromPoint?.(x, y) ?? {});
    if (!node) return null;
    for (const [id, range] of painted) if (range.isPointInRange(node, offset)) return id;
    return null;
  }

  /** What a thread's card lines up with: its highlight, or its block. */
  function target(thread) {
    return painted.get(thread.id) ?? blockByIndex(thread.blockIndex);
  }

  return { blockAt, blockByIndex, anchorFromRange, rangeFor, paint, threadAtPoint, target };
}

/** The character offset of a DOM point within the concatenated text of `nodes`. */
function textOffset(nodes, container, offset) {
  const point = document.createRange();
  point.setStart(container, offset);
  let total = 0;
  for (const node of nodes) {
    if (node === container) return total + offset;
    if (point.comparePoint(node, node.length) > 0) break;
    total += node.length;
  }
  return total;
}

function domPoint(nodes, offset) {
  for (const node of nodes) {
    if (offset <= node.length) return [node, offset];
    offset -= node.length;
  }
  const last = nodes.at(-1);
  return [last, last.length];
}

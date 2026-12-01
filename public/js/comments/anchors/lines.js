/**
 * Threads on lines of a file's diff, and on whole files.
 *
 * Pierre renders each file into an open shadow root. Lines are picked with
 * its line selection, which reports a side and a range of line numbers.
 * The rail finds a thread's rows inside the shadow root to sit level with
 * them, and marks them with attributes that styles passed in through
 * Pierre's unsafeCSS option tint. Pierre redraws rows on every render, so
 * the marks are applied again after each one. Inline, a thread's card is
 * one of Pierre's line annotations, under its last line.
 */
import { threadCard } from "../../../shared/lib/cards.js";
import { $, PIERRE_SIDE, SIDE_OF, state, toast } from "../../state.js";
import { openComposer } from "../composer.js";
import { batching, markOf, placedThreads } from "../model.js";
import { activate, threadsInline } from "../rail.js";

/** Styles that reach into Pierre's shadow roots: tints on commented rows. */
export const ROW_MARK_CSS = `
[data-dv-comment], [data-hovered], [data-selected-line] {
  background-image: linear-gradient(var(--dv-over, transparent), var(--dv-over, transparent)), linear-gradient(var(--dv-tint, transparent), var(--dv-tint, transparent));
}
[data-hovered] { --dv-over: var(--hover); }
/* Pierre selects whole rows, so in a split diff it marks a context line on both sides; only the side being selected is tinted. */
code[data-unified] [data-selected-line],
:host(:not([data-dv-select-side])) [data-selected-line],
:host([data-dv-select-side="additions"]) code[data-additions] [data-selected-line],
:host([data-dv-select-side="deletions"]) code[data-deletions] [data-selected-line] { --dv-over: var(--select-tint); box-shadow: inset 3px 0 0 var(--accent) !important; }
:host([data-dv-select-side="additions"]) code[data-deletions],
:host([data-dv-select-side="deletions"]) code[data-additions] { --diffs-selection-number-fg: var(--diffs-fg-number); }
[data-dv-comment] { box-shadow: inset 3px 0 0 var(--dv-mark); cursor: pointer; }
[data-dv-comment="open"] { --dv-mark: var(--state-open); --dv-tint: color-mix(in srgb, var(--state-open) 12%, transparent); --dv-tint-active: color-mix(in srgb, var(--state-open) 26%, transparent); }
[data-dv-comment="turn"] { --dv-mark: var(--state-turn); --dv-tint: color-mix(in srgb, var(--state-turn) 10%, transparent); --dv-tint-active: color-mix(in srgb, var(--state-turn) 24%, transparent); }
[data-dv-comment="suggested"] { --dv-mark: var(--state-suggested); --dv-tint: color-mix(in srgb, var(--state-suggested) 12%, transparent); --dv-tint-active: color-mix(in srgb, var(--state-suggested) 26%, transparent); }
[data-dv-comment="pending"] { --dv-mark: var(--state-draft); --dv-tint: color-mix(in srgb, var(--state-draft) 14%, transparent); --dv-tint-active: color-mix(in srgb, var(--state-draft) 30%, transparent); }
[data-dv-active] { --dv-tint: var(--dv-tint-active); box-shadow: inset 4px 0 0 var(--dv-mark); }
`;

/** Pierre line annotations for a file's threads, when they show inline. */
export function lineAnnotationsFor(file) {
  if (!threadsInline()) return [];
  return placedThreads()
    .filter((t) => t.kind !== "branch" && t.path === file.path)
    .map((t) => ({ side: PIERRE_SIDE[t.side ?? "new"], lineNumber: t.kind === "file" ? 0 : t.endLine, metadata: { id: t.id } }));
}

/** Renders a thread's card for Pierre's inline annotation slot. */
export function renderAnnotation(annotation) {
  const thread = state.comments.threads.find((t) => t.id === annotation.metadata.id);
  const el = document.createElement("div");
  el.className = "inline-thread";
  el.dataset.inlineThread = String(annotation.metadata.id);
  if (thread) el.innerHTML = threadCard(thread, { expanded: thread.id === state.comments.active, batching: batching() });
  return el;
}

/* Rows inside Pierre's shadow roots */

/** The row showing `line` on `side` of a rendered file, or null when it is not on screen (collapsed, or not expanded). */
export function rowFor(item, side, line) {
  const shadow = item.section.firstElementChild?.shadowRoot;
  if (!shadow) return null;
  const unified = shadow.querySelector("code[data-unified]");
  if (unified) {
    for (const row of unified.querySelectorAll("[data-line]")) {
      const type = row.dataset.lineType;
      if (side === "new" && type !== "change-deletion" && Number(row.dataset.line) === line) return row;
      if (side === "old" && type === "change-deletion" && Number(row.dataset.line) === line) return row;
      if (side === "old" && (type === "context" || type === "context-expanded") && Number(row.dataset.altLine) === line) return row;
    }
    return null;
  }
  const code = shadow.querySelector(side === "new" ? "code[data-additions]" : "code[data-deletions]");
  return code?.querySelector(`[data-line="${line}"]`) ?? null;
}

function rowsOf(item, thread) {
  const rows = [];
  for (let line = thread.startLine; line <= thread.endLine; line++) {
    const row = rowFor(item, thread.side, line);
    if (row) rows.push(row);
  }
  return rows;
}

/** Tints the rows of every thread on `item`'s file. Called after each of Pierre's renders. */
export function markRows(item) {
  const shadow = item.section.firstElementChild?.shadowRoot;
  if (!shadow) return;
  for (const row of shadow.querySelectorAll("[data-dv-comment]")) {
    row.removeAttribute("data-dv-comment");
    row.removeAttribute("data-dv-active");
    row.removeAttribute("data-dv-thread");
  }
  for (const t of placedThreads()) {
    if (t.kind !== "lines" || t.path !== item.file.path) continue;
    for (const row of rowsOf(item, t)) {
      row.dataset.dvComment = markOf(t);
      row.dataset.dvThread = String(t.id);
      if (t.id === state.comments.active) row.dataset.dvActive = "";
    }
  }
}

/** Opens the thread under a clicked line, if any. Pierre calls this with the line's number and side. */
export function clickedLine(item, props) {
  const side = SIDE_OF[props.annotationSide] ?? "new";
  const hit = placedThreads().find((t) => t.kind === "lines" && t.path === item.file.path && t.side === side && props.lineNumber >= t.startLine && props.lineNumber <= t.endLine);
  if (hit) activate(hit.id);
}

/** Records which side a selection is on, as the selection starts and moves, so ROW_MARK_CSS tints only that column. */
export function markSelectionSide(item, range) {
  const host = item.section.firstElementChild;
  if (!host) return;
  if (range?.side) host.dataset.dvSelectSide = range.side;
  else delete host.dataset.dvSelectSide;
}

/** Whether lines start to end on `side` all lie in one of the patch's hunks. */
function inOneHunk(fileDiff, side, start, end) {
  return fileDiff.hunks.some((h) => {
    const [first, count] = side === "new" ? [h.additionStart, h.additionCount] : [h.deletionStart, h.deletionCount];
    return start >= first && end < first + count;
  });
}

/**
 * The new-file line number of `line` on `side`. Unmodified lines outside the
 * hunks keep their order on both sides, so an old-side line maps across by
 * how many lines the hunks above it added and removed.
 */
function additionLine(fileDiff, side, line) {
  if (side === "new") return line;
  let oldCursor = 1;
  let newCursor = 1;
  for (const h of fileDiff.hunks) {
    if (line < h.deletionStart) return newCursor + (line - oldCursor);
    oldCursor = h.deletionStart + h.deletionCount;
    newCursor = h.additionStart + h.additionCount;
  }
  return newCursor + (line - oldCursor);
}

/**
 * Whether `line` on a thread's side is in the rendered file. Pierre's own
 * check reports every line renderable until the file has loaded, which is
 * exactly when an unmodified line is still collapsed.
 */
function lineShown(item, thread, line) {
  return Boolean(rowFor(item, thread.side, line));
}

/**
 * Expands a file until each comment on lines outside its hunks is on screen.
 * Pierre drops that expansion when the file is rendered again, so this runs
 * whenever those rows are missing.
 */
export function revealCommentedLines(item) {
  if (item.options?.collapsed || item.revealing || item.revealGaveUp || !item.view?.revealLine) return;
  const outside = placedThreads().filter((t) => t.kind === "lines" && t.path === item.file.path && !inOneHunk(item.fileDiff, t.side, t.startLine, t.endLine));
  const missing = outside.filter((t) => !lineShown(item, t, t.startLine) || !lineShown(item, t, t.endLine));
  if (!missing.length) return;
  item.revealing = true;
  reveal(item, missing)
    .catch(() => {})
    .finally(() => {
      item.revealing = false;
      // No adopted diff yet: this attempt could not expand, and the next render will.
      if (item.view.getRenderedDiff?.() == null) return;
      if (missing.some((t) => !lineShown(item, t, t.startLine) || !lineShown(item, t, t.endLine))) item.revealGaveUp = true;
    });
}

async function reveal(item, threads) {
  await item.view.prepareForEditing();
  // Pierre refuses to expand until a render has adopted the diff. A whole-file
  // highlight can still be starting then; the next render tries again.
  if (item.view.getRenderedDiff?.() == null) return;
  for (const t of threads) {
    for (const line of new Set([t.startLine, t.endLine])) {
      const addition = additionLine(item.fileDiff, t.side, line);
      for (let i = 0; i < 20 && !lineShown(item, t, line); i++) {
        if (!item.view.revealLine(addition)) break;
      }
    }
  }
}

/** Pierre calls this when a line selection ends: {start, side, end, endSide}, sides "additions" or "deletions". */
export function selectedLines(item, range) {
  if (!range || state.version?.old) return;
  if (range.endSide && range.side && range.endSide !== range.side) {
    toast("Pick lines on one side: added and context lines, or removed lines");
    item.view.setSelectedLines(null);
    return;
  }
  const side = SIDE_OF[range.side] ?? "new";
  const [startLine, endLine] = range.start <= range.end ? [range.start, range.end] : [range.end, range.start];
  const row = rowFor(item, side, endLine) ?? item.section;
  openComposer({ kind: "lines", path: item.file.path, side, startLine, endLine, item }, row);
}

/** A file header's Comment button. */
export function commentOnFile(item, button) {
  openComposer({ kind: "file", path: item.file.path, side: "new", item }, button);
}


/** The rendered file a thread is on, if it is on the page. */
function viewOf(thread) {
  return state.views.find((v) => v.file.path === thread.path);
}

/** Its first row on screen, or its file's header. */
function rowOrFile(thread) {
  const item = viewOf(thread);
  return item && ((thread.kind === "lines" && rowsOf(item, thread)[0]) || item.section);
}

export const lines = {
  kinds: ["lines", "file"],
  where: (t, { inline }) => (inline ? "inline" : "margin"),
  target: (t) => rowOrFile(t) ?? null,
  scrollTarget: (t) => rowOrFile(t) || $("#branch-head"),
  paint() {
    for (const item of state.views) {
      markRows(item);
      revealCommentedLines(item);
    }
  },
};

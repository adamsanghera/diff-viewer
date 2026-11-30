/**
 * Where threads show: cards in the margin rail beside their text, or inline
 * in it, the list of every thread, and which thread is open. Every kind of
 * thread goes through here alike; its anchor type (anchors/) says where it
 * sits and what its card lines up with.
 */
import { stackCards } from "../../shared/lib/card-stack.js";
import { RAIL_MODES, railHead, railList, threadCard } from "../../shared/lib/cards.js";
import { holdReadingLine } from "../hold.js";
import { $, autosize, root, state, toast } from "../state.js";
import { anchorTypeOf, paintMarks } from "./anchors/index.js";
import { commentHooks } from "./hooks.js";
import { batching, placedThreads } from "./model.js";
import { renderHeader } from "./topbar.js";
import { renderBranchViewed } from "./viewed.js";

const RAIL_GAP = 16;
const CARD_GAP = 8;
// The narrowest diff pane the rail may leave beside it. Below this, threads show inline instead.
const MIN_DIFF_WIDTH_BESIDE_RAIL = 640;
const RAIL_WIDTH = 300;

/** Whether threads show inline: the person chose it, or the rail does not fit beside the diff. */
export function threadsInline() {
  if (state.comments.inline) return true;
  const width = $("#main").clientWidth;
  return width - RAIL_WIDTH - RAIL_GAP < MIN_DIFF_WIDTH_BESIDE_RAIL;
}

export function railShown() {
  const { enabled, listMode, margin, railHeld } = state.comments;
  if (!enabled) return false;
  if (listMode) return true;
  if (threadsInline() || margin === "hidden") return false;
  return margin === "shown" || railHeld || placedThreads().length > 0;
}

function setMargin(margin) {
  state.comments.margin = margin;
  if (margin) localStorage.setItem("galley.margin", margin);
  else localStorage.removeItem("galley.margin");
}

/** `c`: shows or hides the comment margin, and remembers the choice. */
export function toggleMargin() {
  if (threadsInline() && !state.comments.listMode) {
    toast(state.comments.inline ? "Threads are inline; i puts them in the margin" : "The window is too narrow for the margin");
    return;
  }
  const show = !railShown();
  setMargin(show ? "shown" : "hidden");
  if (!show) state.comments.listMode = false;
  renderComments();
}

/** Opening a thread or making one brings back a margin hidden with c: the person wants to see it. */
export function revealMargin() {
  if (state.comments.margin === "hidden") setMargin(null);
}

/** Redraws everything comments show: row tints, the rail or inline cards, the header's counts and batch. */
export function renderComments({ annotationsChanged = false } = {}) {
  if (!state.comments.enabled) return;
  renderHeader();
  if (placedThreads().length) state.comments.railHeld = true;
  const docked = railShown();
  if (docked !== root.classList.contains("rail-docked")) holdReadingLine(() => root.classList.toggle("rail-docked", docked));
  if (annotationsChanged) commentHooks.rerenderFiles();
  paintMarks();
  renderBranchThreads();
  renderRail();
  renderBranchViewed();
}

/**
 * Whole-branch threads sit under the description, whether threads show in
 * the rail or inline. Inline, the description's own threads join them.
 */
function renderBranchThreads() {
  const box = $("#branch-threads");
  const inline = threadsInline() && !state.comments.listMode;
  const threads = placedThreads().filter((t) => anchorTypeOf(t).where(t, { inline }) === "branch");
  box.innerHTML = threads.map((t) => threadCard(t, { expanded: t.id === state.comments.active, batching: batching() })).join("");
}

let layoutFrame = 0;
/** Re-measures where rail cards go, on the next frame. Cheap to call often. */
export function scheduleLayout() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(layoutRail);
}

function renderRail() {
  const rail = $("#rail");
  const head = $("#rail-head");
  rail.classList.toggle("listing", state.comments.listMode);
  head.hidden = !railShown();
  if (head.hidden) {
    rail.innerHTML = "";
    head.innerHTML = "";
    return;
  }
  const threads = state.comments.threads;
  head.innerHTML = railHead(threads, { listing: state.comments.listMode, modes: RAIL_MODES.code, inBar: true });
  if (state.comments.listMode) {
    rail.style.minHeight = "";
    rail.innerHTML = railList(threads, { active: state.comments.active, batching: batching(), empty: "No comments on this branch yet. Click a line number to add one." });
    restoreReplies(rail);
    return;
  }
  const margin = placedThreads().filter((t) => anchorTypeOf(t).where(t, { inline: false }) === "margin");
  rail.innerHTML = margin.map((t) => threadCard(t, { expanded: t.id === state.comments.active, batching: batching() })).join("");
  restoreReplies(rail);
  layoutRail();
}

/** Puts each margin card level with its lines (or its file's header), stacking cards that would overlap. */
function layoutRail() {
  const rail = $("#rail");
  if (!railShown() || state.comments.listMode) return;
  const railTop = rail.getBoundingClientRect().top;
  const items = [];
  for (const card of rail.querySelectorAll(".thread")) {
    const thread = state.comments.threads.find((t) => t.id === Number(card.dataset.thread));
    const anchor = thread && anchorTypeOf(thread).target(thread);
    if (!anchor) continue;
    items.push({ card, id: thread.id, target: anchor.getBoundingClientRect().top - railTop, height: card.offsetHeight });
  }
  items.sort((a, b) => a.target - b.target);
  if (!items.length) return;
  const pivot = Math.max(0, items.findIndex((i) => i.id === state.comments.active));
  const tops = stackCards(items, { pivot, gap: CARD_GAP });
  items.forEach((item, i) => (item.card.style.top = `${tops[i]}px`));
  rail.style.minHeight = `${tops.at(-1) + items.at(-1).height}px`;
}

function restoreReplies(container) {
  for (const input of container.querySelectorAll("textarea.reply")) {
    const id = Number(input.closest(".thread").dataset.thread);
    input.value = state.comments.replyText.get(id) ?? "";
    autosize(input);
  }
}

export function activate(id, { scroll = false } = {}) {
  state.comments.active = id;
  if (id !== null) revealMargin();
  const thread = state.comments.threads.find((t) => t.id === id);
  if (threadsInline() && !state.comments.listMode) {
    for (const el of document.querySelectorAll("[data-inline-thread]")) {
      const t = state.comments.threads.find((x) => x.id === Number(el.dataset.inlineThread));
      if (t) el.innerHTML = threadCard(t, { expanded: t.id === id, batching: batching() });
    }
  }
  renderComments();
  if (scroll && thread) anchorTypeOf(thread).scrollTarget(thread)?.scrollIntoView({ block: "center" });
  document.querySelector(`.thread.expanded[data-thread="${id}"] textarea.reply`)?.focus({ preventScroll: true });
}

/**
 * Opens a card the person clicked. The open card sits level with its lines,
 * which can be a screen away from where stacking had put it, so the page
 * scrolls by as much: the card stays under the pointer and its lines come to it.
 */
export function openClickedCard(card, container) {
  const id = Number(card.dataset.thread);
  const clickedAt = card.getBoundingClientRect().top;
  activate(id, { scroll: state.comments.listMode });
  const opened = container.querySelector(`.thread[data-thread="${id}"]`);
  if (opened && !state.comments.listMode) scrollBy(0, opened.getBoundingClientRect().top - clickedAt);
}

export function deactivate() {
  if (state.comments.active === null) return;
  activate(null);
}

/** `i`: threads in the margin rail, or inline under their lines. */
export function toggleInline() {
  state.comments.inline = !state.comments.inline;
  localStorage.setItem("galley.threads", state.comments.inline ? "inline" : "rail");
  toast(state.comments.inline ? "Threads inline" : "Threads in the margin");
  holdReadingLine(() => {
    renderComments();
    commentHooks.rerenderFiles();
  });
}

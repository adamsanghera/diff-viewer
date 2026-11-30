/**
 * The composer for a new thread, on lines (from Pierre's selection), a file,
 * the whole branch, or a passage of the description (from the floating
 * Comment button beside a text selection).
 */
import { anchorLabel } from "../../shared/lib/cards.js";
import { submitButton } from "../../shared/lib/keys.js";
import { $, autosize, postJson, state, toast } from "../state.js";
import { descriptionBlocks } from "./anchors/description.js";
import { commentHooks } from "./hooks.js";
import { loadComments } from "./load.js";
import { batching } from "./model.js";
import { revealMargin, threadsInline } from "./rail.js";

/** Opens the composer for a new thread: on lines (from Pierre's selection), a file, or the whole branch. */
export function openComposer(target, anchorEl) {
  const composer = $("#composer");
  state.comments.composer = target;
  // Not shown, since the composer opens beside what it comments on; screen readers announce it.
  const where =
    target.kind === "branch"
      ? `Comment on ${state.overview ? "the whole stack" : state.branch}`
      : target.kind === "description"
        ? `Comment on the ${state.overview ? "stack " : ""}description: “${target.quote.length > 60 ? `${target.quote.slice(0, 59)}…` : target.quote}”`
        : `Comment on ${anchorLabel({ ...target, path: target.path })}`;
  $("#composer-text").setAttribute("aria-label", where);
  $("#comment-btn").hidden = true;
  composer.hidden = false;
  const rect = anchorEl.getBoundingClientRect();
  composer.style.top = `${rect.bottom + scrollY + 6}px`;
  composer.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - composer.offsetWidth - 8)) + scrollX}px`;
  $("#composer-actions").innerHTML = submitButton(batching(), { now: "Comment", id: "composer-submit" });
  const input = $("#composer-text");
  autosize(input);
  input.focus({ preventScroll: true });
}

export function composerOpen() {
  return !$("#composer").hidden;
}

/** Closes the composer and clears Pierre's selection. A live reload that waited for it runs then. */
export function closeComposer({ keepText = false } = {}) {
  if (!composerOpen()) return;
  $("#composer").hidden = true;
  if (!keepText) $("#composer-text").value = "";
  const target = state.comments.composer;
  state.comments.composer = null;
  if (target?.item) target.item.view.setSelectedLines(null);
  if (state.reloadWaiting) {
    state.reloadWaiting = false;
    commentHooks.refreshAfterComposer();
  }
}

/** Shows the floating Comment button beside a selection of the description's text, or hides it. */
export function updateCommentButton() {
  const button = $("#comment-btn");
  const selection = getSelection();
  const range = selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  if (!state.comments.enabled || composerOpen() || !range || !descriptionBlocks.blockAt(range.startContainer) || state.version?.old) {
    button.hidden = true;
    return;
  }
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
  button.hidden = false;
  button.style.left = `${Math.min(rect.right + 6, innerWidth - button.offsetWidth - 8) + scrollX}px`;
  button.style.top = `${rect.top + scrollY - 3}px`;
}

/** The Comment button: opens the composer on the selected text of the description. */
export function commentOnSelection() {
  const selection = getSelection();
  if (!selection.rangeCount || selection.isCollapsed || !state.description) return;
  const range = selection.getRangeAt(0).cloneRange();
  const anchor = descriptionBlocks.anchorFromRange(range);
  if (!anchor) {
    toast("Select text inside one paragraph, heading, list item or code block of the description");
    return;
  }
  openComposer({ kind: "description", descriptionSha: state.description.sha256, ...anchor }, range);
}

/** Starts the thread the composer holds: into the batch while "Add to batch" is checked, else sent at once. */
export async function submitComment() {
  const target = state.comments.composer;
  const input = $("#composer-text");
  const body = input.value.trim();
  if (!target || !body) return;
  try {
    const { id } = await postJson("/api/comments", {
      branch: state.branch,
      stack: state.stackOf,
      sha: state.diff.sha,
      kind: target.kind,
      path: target.path ?? null,
      side: target.side ?? "new",
      startLine: target.startLine ?? null,
      endLine: target.endLine ?? null,
      descriptionSha: target.descriptionSha,
      blockIndex: target.blockIndex,
      quote: target.quote ?? "",
      start: target.start,
      body,
      pending: batching(),
    });
    closeComposer();
    state.comments.active = id;
    revealMargin();
    await loadComments();
    if (threadsInline()) commentHooks.rerenderFiles();
  } catch (err) {
    toast(err.status === 409 ? "The diff changed while you wrote. Your comment is kept: reload, then pick the lines again." : err.message);
  }
}

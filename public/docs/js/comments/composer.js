/** The floating Comment button beside a selection, and the composer it opens. */
import { placeCommentButton, placeComposer, selectedRange } from "../../../shared/comments/selection.js";
import { releaseReload } from "../doc.js";
import { $, autosize, toast } from "../dom.js";
import { submitButton } from "../../../shared/lib/keys.js";
import { state } from "../state.js";
import { anchorFromRange, blockAt } from "./anchors.js";
import { paintMarks } from "./marks.js";
import { deactivate } from "./rail.js";

export function updateCommentButton() {
  const range = selectedRange();
  const commentable = state.comments.enabled && $("#composer").hidden && range && blockAt(range.startContainer);
  placeCommentButton($("#comment-btn"), commentable ? range : null);
}

export function openComposer() {
  const comments = state.comments;
  const selection = getSelection();
  if (!comments.enabled || !selection.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const anchor = anchorFromRange(range);
  if (!anchor) {
    toast("Select text in a paragraph, heading, list item, table row or code block");
    return;
  }
  deactivate();
  // The version the selection came from, so the comment anchors to what was selected even if the doc moves on before it is sent.
  comments.selection = { ...anchor, sha: state.doc.sha, range: range.cloneRange() };
  const composer = $("#composer");
  $("#composer-quote").textContent = anchor.quote;
  composer.hidden = false;
  placeComposer(composer, range, 8);
  $("#comment-btn").hidden = true;
  $("#composer-actions").innerHTML = submitButton(comments.batch, { now: "Comment", id: "composer-submit" });
  const input = $("#composer-text");
  input.value = comments.composerText;
  autosize(input);
  input.focus({ preventScroll: true });
  paintMarks();
}

/** Live reload waits while this is true, so the text never moves under a comment being written. */
export function composerOpen() {
  return !$("#composer").hidden;
}

/** Closes the composer. Then, unless `release` is false, a live reload that waited for it applies. */
export function closeComposer({ release = true } = {}) {
  if ($("#composer").hidden) return false;
  $("#composer").hidden = true;
  state.comments.selection = null;
  paintMarks();
  if (release) releaseReload();
  return true;
}

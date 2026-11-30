/**
 * Comments in the page: the threads on a branch's diff, its description and
 * the branch as a whole, in the margin rail or inline, the list of them all,
 * the composer, batches, viewed marks, and the version list.
 *
 * Shaped like mdview's comments/: one module per part of the UI, every kind
 * of thread handled alike, and each kind's own placement in anchors/. This
 * module wires the page's events to them and is what the rest of the page
 * imports.
 */
import { isSubmitKey } from "../../shared/lib/keys.js";
import { $, autosize, state } from "../state.js";
import { act, sendReply } from "./actions.js";
import { descriptionBlocks } from "./anchors/description.js";
import { openBatchMenu, setBatching } from "../../shared/comments/batch.js";
import { closeComposer, commentOnSelection, openComposer, submitComment, updateCommentButton } from "./composer.js";
import { commentHooks } from "./hooks.js";
import { openThreadMenu } from "../../shared/comments/menus.js";
import { batching } from "./model.js";
import { activate, deactivate, openClickedCard, renderComments, scheduleLayout, toggleMargin } from "./rail.js";
import { toggleVersions } from "./topbar.js";

export {
  clickedLine,
  lineAnnotationsFor,
  markRows,
  markSelectionSide,
  renderAnnotation,
  revealCommentedLines,
  ROW_MARK_CSS,
  rowFor,
  selectedLines,
} from "./anchors/lines.js";
export { composerOpen } from "./composer.js";
export { commentHooks } from "./hooks.js";
export { loadComments } from "./load.js";
export { renderComments, scheduleLayout, threadsInline, toggleInline, toggleMargin } from "./rail.js";
export { headerControls, renderBranchViewed, toggleBranchViewed, viewedState } from "./viewed.js";

export function initComments() {
  state.comments.enabled = Boolean(state.info.comments);
  if (!state.comments.enabled) return;
  const onThreadClick = (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    const card = event.target.closest(".thread");
    const id = card && Number(card.dataset.thread);
    if (action === "list" || action === "rail-mode") {
      const listing = action === "list" ? !state.comments.listMode : event.target.closest("[data-mode]").dataset.mode === "list";
      if (listing === state.comments.listMode) return;
      state.comments.listMode = listing;
      renderComments();
      commentHooks.rerenderFiles();
    } else if (action === "resolved" || action === "open") {
      act(`/api/comments/${id}/status`, { status: action, pending: action === "open" && batching() });
    } else if (action === "thread-menu") {
      openThreadMenu(event.target.closest("[data-action]"));
    } else if (action === "delete-thread") {
      openThreadMenu(null);
      act(`/api/comments/${id}/delete`);
    } else if (action === "delete-message") {
      act(`/api/comments/${id}/messages/${event.target.closest("[data-message]").dataset.message}/delete`, {}, { confirmText: "Delete this message permanently?" });
    } else if (action === "version") {
      commentHooks.showVersion(Number(event.target.dataset.seq));
    } else if (card && !card.classList.contains("expanded") && !event.target.closest("a")) {
      openClickedCard(card, event.currentTarget);
    }
  };
  const onReplyKey = (event) => {
    const input = event.target.closest("textarea.reply");
    if (!input) return;
    if (isSubmitKey(event)) {
      event.preventDefault();
      sendReply(input);
    } else if (event.key === "Escape") {
      input.blur();
      deactivate();
    }
  };
  const onReplyInput = (event) => {
    const input = event.target.closest("textarea.reply");
    if (!input) return;
    state.comments.replyText.set(Number(input.closest(".thread").dataset.thread), input.value);
    autosize(input);
    scheduleLayout();
  };
  for (const container of [$("#rail"), $("#rail-head"), $("#diffs"), $("#branch-threads")]) {
    container.addEventListener("click", onThreadClick);
    container.addEventListener("keydown", onReplyKey);
    container.addEventListener("input", onReplyInput);
  }

  $("#composer-cancel").addEventListener("click", () => closeComposer());
  // Submit buttons and their batch menus, in the composer and in every card's reply box.
  document.addEventListener("click", (event) => {
    const submit = event.target.closest?.("[data-submit]");
    const chevron = event.target.closest?.("[data-batch-menu]");
    const choice = event.target.closest?.("[data-batch-choice]");
    if (choice) {
      setBatching(state.comments, choice.dataset.batchChoice === "on", "galley.batch");
      openBatchMenu(null);
    } else if (chevron) {
      openBatchMenu(chevron);
    } else {
      openBatchMenu(null);
    }
    if (!event.target.closest?.(".thread-more")) openThreadMenu(null);
    if (submit?.closest("#composer")) submitComment();
    else if (submit) sendReply(submit.closest(".thread").querySelector("textarea.reply"));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    openBatchMenu(null);
    openThreadMenu(null);
  });
  $("#composer-text").addEventListener("keydown", (event) => {
    if (isSubmitKey(event)) {
      event.preventDefault();
      submitComment();
    } else if (event.key === "Escape") {
      closeComposer();
    }
  });
  $("#composer-text").addEventListener("input", (event) => autosize(event.target));
  $("#comment-branch").addEventListener("click", (event) => openComposer({ kind: "branch" }, event.currentTarget));
  const commentButton = $("#comment-btn");
  commentButton.addEventListener("mousedown", (event) => event.preventDefault());
  commentButton.addEventListener("click", commentOnSelection);
  // A click inside the selection collapses it only after mouseup, so check on the next tick.
  document.addEventListener("mouseup", () => setTimeout(updateCommentButton));
  document.addEventListener("keyup", (event) => {
    if (event.shiftKey || event.key === "Shift") updateCommentButton();
  });
  document.addEventListener("selectionchange", () => {
    if (getSelection().isCollapsed) $("#comment-btn").hidden = true;
  });
  $("#description").addEventListener("click", (event) => {
    if (!getSelection().isCollapsed) return;
    const id = descriptionBlocks.threadAtPoint(event.clientX, event.clientY);
    if (id !== null) activate(id);
  });

  $("#batch-send").addEventListener("click", () => act("/api/comments/batch/send"));
  $("#batch-discard").addEventListener("click", () => act("/api/comments/batch/discard", {}, { confirmText: "Discard every pending comment?" }));
  $("#comments-btn").addEventListener("click", toggleMargin);
  $("#version").addEventListener("click", toggleVersions);
  $("#versions-menu").addEventListener("click", (event) => {
    const row = event.target.closest(".version-row");
    if (!row) return;
    $("#versions-menu").hidden = true;
    commentHooks.showVersion(row.dataset.seq ? Number(row.dataset.seq) : null);
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#versions-menu, #version")) $("#versions-menu").hidden = true;
  });
  new ResizeObserver(scheduleLayout).observe($("#diffs"));
}

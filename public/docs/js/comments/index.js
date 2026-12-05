/** Wires the comment UI's events to the modules that handle them. */
import { $, autosize, root } from "../dom.js";
import { isSubmitKey } from "../../../shared/lib/keys.js";
import { state } from "../state.js";
import { wireCards } from "../../../shared/comments/card-events.js";
import { actions, discardBatch, sendBatch, sendReply, submitComment } from "./actions.js";
import { threadAtPoint } from "./anchors.js";
import { openBatchMenu, setBatching } from "../../../shared/comments/batch.js";
import { closeComposer, openComposer, updateCommentButton } from "./composer.js";
import { activate, deactivate, jumpToThread, openClickedCard, openThreadMenu, renderRail, scheduleLayout, updateRailMode } from "./rail.js";
import { closeVersionsMenu, toggleVersionsMenu } from "./topbar.js";
import { jumpToField } from "../fields.js";

export { forgetRanges, loadComments, resetComments } from "./model.js";
export { jumpToThread, onLayoutChange } from "./rail.js";

export function initComments() {
  state.comments.enabled = Boolean(state.info.comments);
  if (!state.comments.enabled) return;

  wireCards([$("#rail")], {
    comments: state.comments,
    actions,
    setListing(listing) {
      state.comments.listMode = listing;
      updateRailMode();
      renderRail();
    },
    openCard: openClickedCard,
    deactivate,
    scheduleLayout,
    autosize,
    // A drawer, on a narrow window, closes from its header.
    more: { close: () => root.classList.remove("drawer-open") },
    // The document-level link handler navigates; open the thread once that version loads.
    onLink: (link) => (state.comments.activateAfterLoad = Number(link.dataset.threadLink)),
  });

  $("#doc").addEventListener("click", (event) => {
    if (!getSelection().isCollapsed) return;
    const id = threadAtPoint(event.clientX, event.clientY);
    if (id !== null) activate(id);
    else deactivate();
  });

  const commentButton = $("#comment-btn");
  commentButton.addEventListener("mousedown", (event) => event.preventDefault());
  commentButton.addEventListener("click", openComposer);
  $("#composer-cancel").addEventListener("click", () => {
    state.comments.composerText = "";
    closeComposer();
  });
  $("#composer-text").addEventListener("keydown", (event) => {
    if (isSubmitKey(event)) {
      event.preventDefault();
      submitComment();
    } else if (event.key === "Escape") {
      state.comments.composerText = "";
      closeComposer();
    }
  });
  $("#composer-text").addEventListener("input", (event) => autosize(event.target));

  $("#batch-send").addEventListener("click", sendBatch);
  $("#batch-discard").addEventListener("click", discardBatch);
  $("#version").addEventListener("click", toggleVersionsMenu);
  // Submit buttons and their batch menus, in the composer and in every open card.
  document.addEventListener("click", (event) => {
    const submit = event.target.closest("[data-submit]");
    const chevron = event.target.closest("[data-batch-menu]");
    const choice = event.target.closest("[data-batch-choice]");
    if (choice) setBatching(state.comments, choice.dataset.batchChoice === "on", "mdview.batch");
    openBatchMenu(chevron);
    if (submit?.closest("#composer")) submitComment();
    else if (submit) sendReply(submit.closest(".thread").querySelector("textarea.reply"));
    if (!event.target.closest("#versions-menu, #version")) closeVersionsMenu();
    if (!event.target.closest(".thread-more")) openThreadMenu(null);
  });

  $("#comments-btn").addEventListener("click", () => {
    if (root.classList.contains("rail-docked")) {
      state.comments.listMode = !state.comments.listMode;
      updateRailMode();
    } else {
      root.classList.toggle("drawer-open");
    }
    renderRail();
  });

  // A click inside the selection collapses it only after mouseup, so check on the next tick.
  document.addEventListener("mouseup", () => setTimeout(updateCommentButton));
  document.addEventListener("keyup", (event) => {
    if (event.shiftKey || event.key === "Shift") updateCommentButton();
  });
  document.addEventListener("selectionchange", () => {
    if (getSelection().isCollapsed) $("#comment-btn").hidden = true;
  });
  $("#toc").addEventListener("click", (event) => {
    const mark = event.target.closest(".toc-mark");
    if (mark?.dataset.field) jumpToField(mark.dataset.field);
    else if (mark) jumpToThread(Number(mark.dataset.thread));
  });
  new ResizeObserver(scheduleLayout).observe($("#doc"));
}

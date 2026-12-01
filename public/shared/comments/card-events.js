/**
 * The comment cards' clicks and keys, the same on both pages: switching the
 * rail between cards beside the text and the list, resolving and reopening,
 * the ⋯ menu, deleting, opening a card, and the reply box (Shift or ⌘
 * Enter sends, Escape leaves, typing is kept across redraws).
 */
import { isSubmitKey } from "../lib/keys.js";
import { openThreadMenu } from "./menus.js";

/**
 * Listens on each of `containers` (the elements cards are drawn in).
 * `comments` is the page's state.comments, and `actions` its
 * threadActions(). The page supplies what differs:
 *
 *   setListing(listing)        show the list (true) or the cards beside the text
 *   openCard(card, container)  open a card the human clicked
 *   deactivate()               close the open card
 *   scheduleLayout()           place the margin cards again, on the next frame
 *   autosize(textarea)         grow a reply box to fit
 *   more                       handlers for actions only this page has, by
 *                              data-action: `(event, card) => ...`
 *   onLink(link)               a card's link to another version was clicked,
 *                              before the page follows it
 */
export function wireCards(containers, { comments, actions, setListing, openCard, deactivate, scheduleLayout, autosize, more = {}, onLink = () => {} }) {
  const onClick = (event) => {
    const button = event.target.closest("[data-action]");
    const action = button?.dataset.action;
    const card = event.target.closest(".thread");
    const id = card && Number(card.dataset.thread);
    const link = event.target.closest("a[data-thread-link]");
    if (link) {
      onLink(link);
    } else if (action === "list" || action === "rail-mode") {
      const listing = action === "list" ? !comments.listMode : event.target.closest("[data-mode]").dataset.mode === "list";
      if (listing !== comments.listMode) setListing(listing);
    } else if (action === "resolved" || action === "open") {
      actions.setStatus(id, action);
    } else if (action === "thread-menu") {
      openThreadMenu(button);
    } else if (action === "delete-thread") {
      openThreadMenu(null);
      actions.deleteThread(id);
    } else if (action === "delete-message") {
      actions.deleteMessage(id, Number(event.target.closest("[data-message]").dataset.message));
    } else if (action && more[action]) {
      more[action](event, card);
    } else if (card && !card.classList.contains("expanded") && !event.target.closest("a")) {
      openCard(card, event.currentTarget);
    }
  };
  const onKey = (event) => {
    const input = event.target.closest("textarea.reply");
    if (!input) return;
    if (isSubmitKey(event)) {
      event.preventDefault();
      actions.sendReply(input);
    } else if (event.key === "Escape") {
      input.blur();
      deactivate();
    }
  };
  const onInput = (event) => {
    const input = event.target.closest("textarea.reply");
    if (!input) return;
    comments.replyText.set(Number(input.closest(".thread").dataset.thread), input.value);
    autosize(input);
    scheduleLayout();
  };
  for (const container of containers) {
    container.addEventListener("click", onClick);
    container.addEventListener("keydown", onKey);
    container.addEventListener("input", onInput);
  }
}

/**
 * The margin's cards, the same on both pages: each one level with what it
 * comments on, stacked so none overlap, and reply boxes that keep what was
 * typed in them, and the caret, when the rail is drawn again.
 */
import { stackCards } from "../lib/card-stack.js";

/**
 * Sets each card in `rail` level with its target, stacked by stackCards
 * around the open (`active`) card. `rectOf(id)` is the client rect a
 * thread's card lines up with, or null when its target is not on the page.
 * Cards start no higher than `minTop`, measured from the rail's top.
 */
export function layoutMargin(rail, { rectOf, active, gap, minTop = 0 }) {
  const railTop = rail.getBoundingClientRect().top;
  const items = [];
  for (const card of rail.querySelectorAll(".thread")) {
    const id = Number(card.dataset.thread);
    const rect = rectOf(id);
    if (rect) items.push({ card, id, target: rect.top - railTop, height: card.offsetHeight });
  }
  items.sort((a, b) => a.target - b.target);
  if (!items.length) return;
  const pivot = Math.max(0, items.findIndex((item) => item.id === active));
  const tops = stackCards(items, { pivot, minTop, gap });
  items.forEach((item, i) => (item.card.style.top = `${tops[i]}px`));
  rail.style.minHeight = `${tops.at(-1) + items.at(-1).height}px`;
}

/** Which card in `container` has the focus, and, when it is in the reply box, where its caret is, before the cards are drawn again. */
export function captureReply(container) {
  const card = document.activeElement?.closest?.(".thread");
  if (!card || !container.contains(card)) return null;
  const typing = document.activeElement.matches("textarea.reply") ? document.activeElement : null;
  return { id: card.dataset.thread, caret: typing && [typing.selectionStart, typing.selectionEnd, typing.selectionDirection] };
}

/**
 * Fills each reply box in `container` with what was typed in it
 * (`replyText`, by thread id), and gives the card `captured` names the
 * focus back, in its reply box, with the caret where it was (or at the
 * end), so a redraw never takes a reply out from under the hands typing it.
 */
export function restoreReplies(container, replyText, autosize, captured = null) {
  for (const input of container.querySelectorAll("textarea.reply")) {
    input.value = replyText.get(Number(input.closest(".thread").dataset.thread)) ?? "";
    autosize(input);
  }
  const refocus = captured && container.querySelector(`.thread[data-thread="${captured.id}"] textarea.reply`);
  if (refocus) {
    refocus.focus({ preventScroll: true });
    refocus.setSelectionRange(...(captured.caret ?? [refocus.value.length, refocus.value.length]));
  }
}

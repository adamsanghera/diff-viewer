/** The sticky batch mode, and the split submit buttons that show and switch it. */

/**
 * Sets the batch mode on `comments` (the page's state.comments), keeps it
 * under `key` in localStorage for the next visit, and brings every submit
 * button and its menu up to date.
 */
export function setBatching(comments, batch, key) {
  comments.batch = batch;
  localStorage.setItem(key, batch ? "on" : "off");
  for (const button of document.querySelectorAll("[data-submit]")) button.textContent = batch ? "Add to batch" : button.dataset.labelNow;
  for (const choice of document.querySelectorAll("[data-batch-choice]")) choice.setAttribute("aria-checked", String((choice.dataset.batchChoice === "on") === batch));
}

/** Opens a submit button's menu, closing any other, or closes them all with null. Returns whether a menu was open before. */
export function openBatchMenu(chevron) {
  let wasOpen = false;
  for (const other of document.querySelectorAll("[data-batch-menu]")) {
    const expanded = other.getAttribute("aria-expanded") === "true";
    const open = other === chevron && !expanded;
    wasOpen ||= expanded;
    other.setAttribute("aria-expanded", String(open));
    other.parentElement.querySelector(".split-menu").hidden = !open;
  }
  return wasOpen;
}

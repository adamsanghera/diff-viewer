/** Each card's ⋯ menu. */

/** Opens a card's ⋯ menu, closing any other, or closes them all with null. */
export function openThreadMenu(button) {
  for (const other of document.querySelectorAll('[data-action="thread-menu"]')) {
    const open = other === button && other.getAttribute("aria-expanded") !== "true";
    other.setAttribute("aria-expanded", String(open));
    other.nextElementSibling.hidden = !open;
    other.closest(".thread").classList.toggle("menu-open", open);
  }
}

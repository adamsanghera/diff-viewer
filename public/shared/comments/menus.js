/** Each card's ⋯ menu. */

/** Opens a card's ⋯ menu, closing any other, or closes them all with null. Returns whether a menu was open before. */
export function openThreadMenu(button) {
  let wasOpen = false;
  for (const other of document.querySelectorAll('[data-action="thread-menu"]')) {
    const expanded = other.getAttribute("aria-expanded") === "true";
    const open = other === button && !expanded;
    wasOpen ||= expanded;
    other.setAttribute("aria-expanded", String(open));
    other.nextElementSibling.hidden = !open;
    other.closest(".thread").classList.toggle("menu-open", open);
  }
  return wasOpen;
}

/** Commenting on selected text, the same on both pages: the floating Comment button beside a selection, and the composer it opens below. */

/** The selection's range, when something is selected; else null. */
export function selectedRange() {
  const selection = getSelection();
  return selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
}

/** The box of a range's last line, where a button or composer for it lines up. */
function lastLineRect(range) {
  const rects = range.getClientRects();
  return rects[rects.length - 1] ?? range.getBoundingClientRect();
}

/** Shows `button` just after the end of `range`, kept inside the window, or hides it when `range` is null. */
export function placeCommentButton(button, range) {
  if (!range) {
    button.hidden = true;
    return;
  }
  const rect = lastLineRect(range);
  button.hidden = false;
  button.style.left = `${Math.min(rect.right + 6, innerWidth - button.offsetWidth - 8) + scrollX}px`;
  button.style.top = `${rect.top + scrollY - 3}px`;
}

/** Puts the shown `composer` `gap` px below `target` (an element or a range's last line), kept inside the window. */
export function placeComposer(composer, target, gap) {
  const rect = target instanceof Range ? lastLineRect(target) : target.getBoundingClientRect();
  composer.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - composer.offsetWidth - 8)) + scrollX}px`;
  composer.style.top = `${rect.bottom + scrollY + gap}px`;
}

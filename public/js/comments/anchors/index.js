/**
 * The anchor types: each kind of thread, and how the page shows it. The rail,
 * the composer and the rest of comments/ handle every kind the same way and
 * ask its anchor type for the parts that differ. An anchor type is:
 *
 *   kinds          the thread kinds it takes ("lines", "description", ...)
 *   where(t, {inline})
 *                  where an unresolved, current thread shows: "margin" (a
 *                  card in the rail beside its text), "inline" (in the
 *                  text, drawn by the anchor type itself), or "branch" (the
 *                  list of threads under the description)
 *   target(t)      the Element or Range a margin card lines up with, or null
 *                  when it is not on the page
 *   scrollTarget(t)
 *                  the Element to scroll to when the thread is opened
 *   paint()        draws every thread's mark in the text, from state
 *
 * What a thread's card says about where it sits (its label, excerpt, and
 * what its text now reads) is lib/anchor-text.js, kept pure so it is tested
 * without a page.
 */
import { branch } from "./branch.js";
import { description } from "./description.js";
import { lines } from "./lines.js";

const TYPES = [lines, description, branch];
const BY_KIND = new Map(TYPES.flatMap((type) => type.kinds.map((kind) => [kind, type])));

export function anchorTypeOf(thread) {
  const type = BY_KIND.get(thread.kind);
  if (!type) throw new Error(`no anchor type for comments of kind "${thread.kind}"`);
  return type;
}

/** Draws every anchor type's marks: tinted rows, highlighted passages. */
export function paintMarks() {
  for (const type of TYPES) type.paint();
}

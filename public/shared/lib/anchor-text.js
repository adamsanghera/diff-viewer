/**
 * What each kind of anchor says about a thread in its card: where it sits,
 * the text it was made on, and what that text became once it is outdated.
 * The card's HTML (cards.js) is the same for every kind and on every page;
 * only these parts differ. Pure, so the unit tests import it directly.
 * Where a thread shows on the page is up to the page's anchor types.
 *
 * Each kind has: `label(t)`, where the thread sits in words, or null to
 * say nothing; `noun` and `plural`, what changes ("Its lines have", "Its
 * text has"); `versionOf`, whose version a chip names; `excerpt(t)` and
 * `showsExcerpt(t, {listed})`, the text it was made on and when to show
 * it; and `nowReads(t, context)`, an outdated thread's note on what its
 * text became. `context` is what the card was asked to draw with, such as
 * the doc's path.
 */
import { escapeHtml, truncate } from "./format.js";
import { BASE } from "./base.js";

const NOW_READS_PREVIEW_CHARS = 140;

const oneLine = (text) => truncate(text.replace(/\s+/g, " "), NOW_READS_PREVIEW_CHARS);

/** Lines on one side of a file's diff. */
const lines = {
  label(t) {
    const file = t.path.split("/").pop();
    const range = t.startLine === t.endLine ? `${t.startLine}` : `${t.startLine}-${t.endLine}`;
    return `${file}${t.side === "old" ? " (old)" : ""}:${range}`;
  },
  noun: "lines",
  plural: true,
  excerpt(t) {
    const marked = t.excerpt.filter((l) => l.marked);
    if (!marked.length) return "";
    return `<pre class="thread-excerpt">${marked.map((l) => escapeHtml(l.text)).join("\n")}</pre>`;
  },
  /** The excerpt shows in the list, and on outdated cards, which no longer sit beside their lines. */
  showsExcerpt: (t, { listed }) => listed || t.state === "outdated",
  nowReads(t) {
    const text = t.nowReads ? `<strong>Now reads:</strong> <code>${escapeHtml(oneLine(t.nowReads.text))}</code>` : "<strong>Its lines were removed or rewritten.</strong>";
    return `<p class="now-reads">${text} <button class="link" type="button" data-action="version" data-seq="${t.madeOn.seq}">View v${t.madeOn.seq}</button></p>`;
  },
};

/** A whole file. */
const file = {
  label: (t) => t.path.split("/").pop(),
  noun: "lines",
  plural: true,
  excerpt: lines.excerpt,
  showsExcerpt: lines.showsExcerpt,
  nowReads: () => "",
};

/** A passage in a Markdown block of a branch's or a stack's description. */
const description = {
  label: (t) => (t.heading ? `description · ${t.heading}` : "description"),
  noun: "paragraph",
  plural: false,
  versionOf: "description ",
  excerpt: (t) => (t.quote ? `<blockquote class="thread-quote">${escapeHtml(t.quote)}</blockquote>` : ""),
  showsExcerpt: () => true,
  nowReads(t) {
    const text = t.nowReads ? `<strong>Now reads:</strong> ${escapeHtml(oneLine(t.nowReads.text))}` : "<strong>Its paragraph was removed or rewritten.</strong>";
    return `<p class="now-reads">${text}</p>`;
  },
};

/** The whole branch, or the whole stack. */
const branch = {
  label: () => "whole branch",
  noun: "lines",
  plural: true,
  excerpt: () => "",
  showsExcerpt: () => false,
  nowReads: () => "",
};

/** A passage in a Markdown doc in the docs view. Its card needs no label: the doc is the page. */
const doc = {
  label: () => null,
  noun: "text",
  plural: false,
  excerpt: description.excerpt,
  showsExcerpt: () => true,
  nowReads(t, { docPath = "" } = {}) {
    const text = t.nowReads ? `<strong>Now reads:</strong> ${escapeHtml(oneLine(t.nowReads.source))}` : "<strong>Its text was removed or rewritten.</strong>";
    const href = `${BASE}/docs/view/${docPath.split("/").map(encodeURIComponent).join("/")}?v=${t.madeOn.seq}`;
    return `<p class="now-reads">${text} <a href="${href}" data-thread-link="${t.id}">View in v${t.madeOn.seq}</a></p>`;
  },
};

export const ANCHOR_TEXT = { lines, file, description, branch, doc };

/** The text parts for a thread's kind of anchor. */
export function anchorText(t) {
  const text = ANCHOR_TEXT[t.kind];
  if (!text) throw new Error(`no anchor type for comments of kind "${t.kind}"`);
  return text;
}

/** Where a thread sits, in words: "app.js:12-14", "app.js (old):9", "app.js", "description · Why", "whole branch", or null. */
export function anchorLabel(t) {
  return anchorText(t).label(t);
}

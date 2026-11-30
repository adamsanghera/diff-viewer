import { test } from "node:test";
import assert from "node:assert/strict";
import { anchorLabel, anchorText } from "../public/shared/lib/anchor-text.js";
import { threadCard } from "../public/shared/lib/cards.js";

const message = { id: 1, author: "adam", authorKind: "human", createdAt: "2026-11-02T19:00:00Z", versionSeq: 1, bodyHtml: "<p>hi</p>" };
const base = { id: 7, status: "open", state: "current", waitingOn: "agent", pending: false, messages: [message], madeOn: { seq: 2 } };

test("each kind of anchor names where its thread sits", () => {
  assert.equal(anchorLabel({ kind: "lines", path: "src/app.js", side: "new", startLine: 3, endLine: 3 }), "app.js:3");
  assert.equal(anchorLabel({ kind: "lines", path: "src/app.js", side: "old", startLine: 3, endLine: 5 }), "app.js (old):3-5");
  assert.equal(anchorLabel({ kind: "file", path: "src/app.js" }), "app.js");
  assert.equal(anchorLabel({ kind: "description", heading: "Why" }), "description · Why");
  assert.equal(anchorLabel({ kind: "description", heading: null }), "description");
  assert.equal(anchorLabel({ kind: "branch" }), "whole branch");
  assert.throws(() => anchorLabel({ kind: "nope" }), /no anchor type/);
});

test("an outdated thread says what its text now reads, in its kind's words", () => {
  const lines = { ...base, kind: "lines", path: "a.js", side: "new", startLine: 1, endLine: 1, state: "outdated", excerpt: [{ text: "old <line>", marked: true }], nowReads: { text: "new   line" } };
  const card = threadCard(lines, {});
  assert.match(card, /<code>new line<\/code>/, "whitespace runs read as one space");
  assert.match(card, /data-action="version" data-seq="2"/);
  assert.match(card, /old &lt;line&gt;/, "an outdated line thread shows the lines it was made on, escaped");
  assert.match(card, /Its lines changed after v2/);

  const passage = { ...base, kind: "description", quote: "the quote", state: "outdated", nowReads: null };
  const html = threadCard(passage, {});
  assert.match(html, /Its paragraph was removed or rewritten/);
  assert.match(html, /Its paragraph changed after description v2/);
  assert.doesNotMatch(html, /data-action="version"/, "a description has no diff version to open");
});

test("a current thread on lines shows its excerpt only in the list; a passage always shows its quote", () => {
  const lines = { ...base, kind: "lines", path: "a.js", side: "new", startLine: 1, endLine: 1, excerpt: [{ text: "x()", marked: true }] };
  assert.doesNotMatch(threadCard(lines, {}), /thread-excerpt/);
  assert.match(threadCard(lines, { listed: true }), /thread-excerpt/);
  assert.match(threadCard(lines, { listed: true }), /thread-where">a.js:1</);
  const passage = { ...base, kind: "description", quote: "the quote" };
  assert.match(threadCard(passage, {}), /<blockquote class="thread-quote">the quote<\/blockquote>/);
  assert.equal(anchorText({ kind: "branch" }).excerpt({ kind: "branch" }), "");
});

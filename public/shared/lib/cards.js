/**
 * The comment threads' HTML, the same on every page and for every kind of
 * anchor: thread cards, the rail's header, and the grouped list. What a
 * kind says about where a thread sits comes from anchor-text.js. Pure, so
 * the unit tests import it directly.
 */
import { anchorLabel, anchorText } from "./anchor-text.js";
import { ago, escapeHtml } from "./format.js";
import { submitButton } from "./keys.js";

export { anchorLabel };

// The list view's sections, in order. Each thread goes in the first one that takes it.
export const GROUPS = [
  ["Pending, not sent", (t) => t.pending],
  ["Waiting on you", (t) => t.status !== "resolved" && t.state !== "outdated" && t.waitingOn === "human"],
  ["Waiting on the agent", (t) => t.status !== "resolved" && t.state !== "outdated"],
  ["On older versions", (t) => t.status !== "resolved"],
  ["Resolved", () => true],
];

function threadChips(t) {
  const chips = [];
  if (t.pending) chips.push('<span class="chip chip-pending" title="In your batch. Agents see it after you send.">Pending</span>');
  if (t.status === "suggested") chips.push('<span class="chip chip-suggested">Agent suggests resolving</span>');
  if (t.status === "open" && t.waitingOn === "human") chips.push('<span class="chip chip-turn" title="The agent answered. This waits on you.">Your turn</span>');
  if (t.status === "resolved") chips.push('<span class="chip">Resolved</span>');
  const { versionOf: of = "", noun, plural } = anchorText(t);
  const has = plural ? "have" : "has";
  if (t.state === "carried") chips.push(`<span class="chip" title="Made on ${of}v${t.madeOn.seq}. Its ${noun} ${has} not changed since.">from ${of}v${t.madeOn.seq}</span>`);
  if (t.state === "outdated") chips.push(`<span class="chip chip-outdated" title="Its ${noun} changed after ${of}v${t.madeOn.seq}.">outdated · made on ${of}v${t.madeOn.seq}</span>`);
  return chips.join("");
}

/**
 * One message. A reply's delete button shows on open cards; the first message
 * has none, since deleting it is deleting the thread (the header's menu). A
 * pending reply is badged, unless the whole thread is pending and its header
 * already says so.
 */
function messageItem(m, first, threadPending) {
  const time = Date.parse(m.sentAt ?? m.createdAt);
  const session = m.session ? ` title="Session ${escapeHtml(m.session)}"` : "";
  const badge =
    (m.authorKind === "agent" ? `<span class="badge"${session}>agent</span>` : "") +
    (m.pending && !threadPending ? '<span class="badge badge-pending" title="In your batch. Agents see it after you send.">pending</span>' : "");
  const remove = first ? "" : `<button class="message-delete" type="button" data-action="delete-message" data-message="${m.id}" title="Delete this message permanently">×</button>`;
  return `<li class="message" data-kind="${m.authorKind}">
    <div class="message-meta"><span class="author">${escapeHtml(m.author)}</span>${badge}<span class="when" title="${escapeHtml(new Date(time).toLocaleString())}">${ago(time)} · v${m.versionSeq}</span>${remove}</div>
    <div class="message-body">${m.bodyHtml}</div>
  </li>`;
}

/** Resolve, in every card's header, so a thread resolves in one click without opening it. A pending thread is a draft, so it has none. */
function resolveButton(t) {
  if (t.pending || t.status === "resolved") return "";
  return '<button class="thread-resolve" type="button" data-action="resolved" title="Resolve this thread">✓ Resolve</button>';
}

// Inline, so a page needs no icon sprite for them.
const DOTS_ICON = '<svg class="icon icon-dots" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/></svg>';
const TRASH_ICON = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/></svg>';

/** The ⋯ menu at the top right of every card. Picking Delete thread is the confirmation, so deleting takes two clicks without opening the card. */
function threadMenu() {
  return `<span class="thread-more"><button class="thread-more-btn" type="button" data-action="thread-menu" aria-haspopup="menu" aria-expanded="false" title="More">${DOTS_ICON}</button><span class="thread-menu" role="menu" hidden><button type="button" role="menuitem" data-action="delete-thread">${TRASH_ICON}Delete thread</button></span></span>`;
}

/** The open card's reply box and actions. */
function threadControls(t, batching) {
  const placeholder = t.status === "suggested" ? "Reply and reopen…" : "Reply…";
  const reopen = t.pending || t.status === "open" ? "" : '<button class="btn" type="button" data-action="open">Reopen</button>';
  return `<textarea class="reply" rows="1" placeholder="${placeholder}" aria-label="Reply"></textarea>
    <div class="thread-actions"><div class="thread-actions-end">${submitButton(batching, { now: "Reply", primary: false })}${reopen}</div></div>`;
}

/** The text a thread was made on, as it read then, where its kind of anchor shows it. */
function excerpt(t, listed) {
  const text = anchorText(t);
  return text.showsExcerpt(t, { listed }) ? text.excerpt(t) : "";
}

/**
 * A thread card. Collapsed cards show the first and last messages; the open
 * (`expanded`) card shows all of them and its controls. `batching` says
 * replies go into the batch. `listed` cards, in the list view, also say
 * where the thread sits. `docPath`, on the docs view, is the doc's
 * root-relative path, for links to its versions.
 */
export function threadCard(t, { expanded = false, batching = false, listed = false, docPath = "" } = {}) {
  const shown = expanded || t.messages.length <= 2 ? t.messages : [t.messages[0], t.messages.at(-1)];
  const items = shown.map((m) => messageItem(m, m.id === t.messages[0].id, t.pending));
  const hidden = t.messages.length - shown.length;
  if (hidden) items.splice(1, 0, `<li class="message more">${hidden} more</li>`);
  const label = listed ? anchorLabel(t) : null;
  const where = label ? `<span class="thread-where">${escapeHtml(label)}</span>` : "";
  const nowReads = t.state === "outdated" ? anchorText(t).nowReads(t, { docPath }) : "";
  return `<section class="thread${expanded ? " expanded" : ""}" data-thread="${t.id}" data-status="${t.status}" data-pending="${t.pending}" data-turn="${t.waitingOn ?? ""}">
    <header class="thread-head"><span class="thread-tags"><span class="thread-id">#${t.id}</span>${where}${threadChips(t)}</span><span class="thread-head-end">${resolveButton(t)}${threadMenu()}</span></header>
    ${excerpt(t, listed)}
    ${nowReads}
    <ol class="messages">${items.join("")}</ol>
    ${expanded ? threadControls(t, batching) : ""}
  </section>`;
}

/** The rail's two modes, worded for what the page's threads sit on. */
export const RAIL_MODES = {
  code: [
    ["margin", "Beside code", "Each comment next to the lines it is on"],
    ["list", "List", "Every comment on this branch, grouped by who it waits on"],
  ],
  text: [
    ["margin", "Beside text", "Each comment next to the text it is on"],
    ["list", "List", "Every comment on this doc, grouped by who it waits on"],
  ],
};

/**
 * The rail's header: the unresolved count, and, when docked, a switch
 * between cards beside the text and the list; a drawer has a Close link
 * instead. `modes` is one of RAIL_MODES. `inBar` gives just the contents,
 * for a page that shows them in a bar of its own.
 */
export function railHead(threads, { listing, docked = true, modes = RAIL_MODES.text, inBar = false }) {
  const unresolved = threads.filter((t) => t.status !== "resolved");
  const older = unresolved.filter((t) => t.state === "outdated").length;
  const olderLink = older && !listing ? ` · <button class="link" type="button" data-action="list">${older} on older versions</button>` : "";
  const buttons = modes
    .map(([mode, label, title]) => `<button type="button" data-action="rail-mode" data-mode="${mode}" title="${title}" aria-pressed="${(mode === "list") === listing}">${label}</button>`)
    .join("");
  const control = docked ? `<div class="seg" role="group" aria-label="Show comments">${buttons}</div>` : '<button class="link" type="button" data-action="close">Close</button>';
  const contents = `<span>${unresolved.length} unresolved${olderLink}</span>${control}`;
  return inBar ? contents : `<div class="rail-head">${contents}</div>`;
}

/** The list view: every thread under the first group that takes it, with the `active` one open, or `empty` when there are none. */
export function railList(threads, { active, batching, docPath = "", empty }) {
  const groups = GROUPS.map(([title]) => ({ title, threads: [] }));
  for (const thread of threads) groups[GROUPS.findIndex(([, takes]) => takes(thread))].threads.push(thread);
  const html = groups
    .filter((g) => g.threads.length)
    .map((g) => `<h3 class="rail-group">${g.title} <span>${g.threads.length}</span></h3>` + g.threads.map((t) => threadCard(t, { expanded: t.id === active, batching, listed: true, docPath })).join(""))
    .join("");
  return html || `<p class="rail-empty">${empty}</p>`;
}

/**
 * galley's home page and each project's board page, drawn on the server
 * from the board store. Both are plain HTML: links do the selecting and
 * filtering, and one small script (public/board/js/live.js) swaps in the
 * page's <main> again whenever the store changes.
 *
 *   /                       every project, with its progress
 *   /p/<project>/           a project's board
 *   /p/<project>/card/<id>  the same, with one card's chain traced
 *
 * A project's name in its URL comes from lib/board/names.mjs.
 */
import fs from "node:fs";
import { listWorktrees } from "../worktrees.mjs";
import { cardName, findCard, originRepo } from "./model.mjs";
import { namesOf } from "./names.mjs";
import { analyze, escapeHtml, openPrLinks, progressBar, renderBoard } from "./render.mjs";
import { sessionRows, waitingOnYou } from "./waiting.mjs";

/** When a board was last written, the way the page says it: "5m ago". */
export function ago(iso, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** The ids of cards whose status became the done one since local midnight, from the board's history. */
export function doneToday(history, now = new Date()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = new Set();
  for (let i = 1; i < history.length; i++) {
    if (Date.parse(history[i].writtenAt) < midnight.getTime()) continue;
    const { board } = history[i];
    const { isDone } = analyze(board);
    const before = new Map(history[i - 1].board.items.map((c) => [String(c.id), c]));
    for (const card of board.items) if (isDone(card) && !(before.get(String(card.id)) && isDone(before.get(String(card.id))))) today.add(String(card.id));
  }
  // A card that left done again since is not done today.
  const latest = history.at(-1).board;
  const { isDone } = analyze(latest);
  for (const id of today) if (!latest.items.some((c) => String(c.id) === id && isDone(c))) today.delete(id);
  return today;
}

function page({ title, main }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/static/board/styles.css">
  <script type="module" src="/static/board/js/live.js"></script>
</head>
<body>
<main>${main}</main>
</body>
</html>`;
}

/** Whether the project's worktree is still on disk: a board outlives the worktree it was made in. */
function present(project) {
  return fs.existsSync(project.worktree);
}

/**
 * The "Waiting on you" list, grouped by project (or by worktree, for what no
 * one project owns): groups with a permission prompt first, since a session
 * is stuck there, then those an agent is listening on, then the rest by
 * their oldest row. Each row says whether an agent is listening for it.
 */
function waitingSection(rows, now) {
  if (!rows.length) return `<section><h2>Waiting on you</h2><p class="muted">Nothing. Every agent has what it needs.</p></section>`;
  const groups = new Map();
  for (const r of rows) {
    const key = r.project ? `p:${r.project}` : `w:${r.worktree}`;
    if (!groups.has(key)) groups.set(key, { project: r.project, worktree: r.worktree, rows: [] });
    groups.get(key).rows.push(r);
  }
  const rank = (g) => (g.rows.some((r) => r.kind === "allow") ? 0 : g.rows.some((r) => r.listening) ? 1 : 2);
  const oldest = (g) => g.rows.map((r) => r.since).filter(Boolean).sort()[0] ?? null;
  // Oldest first, with a group that has no times after every group that has one.
  const byAge = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b));
  const ordered = [...groups.values()].sort((a, b) => rank(a) - rank(b) || byAge(oldest(a), oldest(b)));
  const row = (r) => `<li class="waiting ${r.listening ? "listening" : "unheard"}">
  <span class="ear" title="${r.listening ? "An agent is listening: answering wakes it" : "No agent is listening: it sees your answer the next time it looks"}">${r.listening ? "●" : "○"}</span>
  <span class="kind">${escapeHtml(r.kind)}</span>
  <a href="${escapeHtml(r.href)}">${escapeHtml(r.text)}</a>
  <span class="muted">${escapeHtml(r.detail)}</span>
  <span class="muted">${r.since ? ago(r.since, now) : ""}</span>
</li>`;
  const group = (g) => {
    const title = g.project ? `<a href="/p/${encodeURIComponent(g.project)}/">${escapeHtml(g.project)}</a>` : `<span>${escapeHtml(g.worktree)}</span>`;
    return `<div class="waiting-group"><h3>${title} <span class="count">${g.rows.length}</span></h3><ol class="waiting-list">${g.rows.map(row).join("\n")}</ol></div>`;
  };
  return `<section><h2>Waiting on you (${rows.length})</h2>${ordered.map(group).join("\n")}</section>`;
}

const SESSION_WORDS = { working: "working", permission: "waiting for you to allow a tool", idle: "stopped" };

/** The sessions section: each running agent session and what it is doing. */
function sessionsSection(sessions, now) {
  if (!sessions.length) return "";
  const row = (s) => {
    const state = s.stale ? "not heard from" : s.listening && s.state === "idle" ? "listening" : SESSION_WORDS[s.state] ?? s.state;
    const tone = s.silent ? "silent" : s.stale ? "stale" : s.state === "permission" ? "permission" : s.listening && s.state === "idle" ? "listening" : s.state;
    return `<li class="session ${tone}">
  <span class="dot-state"></span>
  <span title="${escapeHtml(s.cwd ?? "")}">${s.project ? `<a href="/p/${encodeURIComponent(s.project)}/">${escapeHtml(s.label)}</a>` : escapeHtml(s.label)}</span>
  <span>${escapeHtml(state)}${s.tool ? `: ${escapeHtml(s.tool)}` : ""}${s.silent ? " <b>without asking for anything</b>" : ""}</span>
  <span class="muted">${escapeHtml(s.session.slice(0, 8))}</span>
  <span class="muted">${ago(s.since, now)}</span>
</li>`;
  };
  return `<section><h2>Sessions (${sessions.length})</h2><ol class="sessions">${sessions.map(row).join("\n")}</ol></section>`;
}

/** The home page's <main>: every project, newest change first (those whose worktree is gone folded at the bottom), then what waits on the human, grouped by project, then the sessions. */
export function homeMain(context) {
  const { boards, home, now = Date.now() } = context;
  const projects = boards.projects();
  const names = namesOf(projects, home);
  const waiting = waitingOnYou(context, names);
  const rows = projects
    .map((project) => ({ project, latest: boards.latest(project.key) }))
    .sort((a, b) => b.latest.writtenAt.localeCompare(a.latest.writtenAt));
  const row = ({ project, latest }) => {
    const { board } = latest;
    const { isDone } = analyze(board);
    const done = board.items.filter(isDone).length;
    const total = board.items.length;
    const bar = progressBar(board);
    const name = names.project.get(project.key);
    const mine = waiting.filter((w) => w.project === name).length;
    return `<li class="project">
  <a class="project-name" href="/p/${encodeURIComponent(name)}/">${escapeHtml(board.title)}</a>
  <span class="muted">${escapeHtml(name)} · ${escapeHtml(names.worktree(project.worktree))}</span>
  <div class="progress" title="${done} of ${total} done">${bar}</div>
  <span class="muted">${total && done === total ? "done" : `${done}/${total}`}</span>
  <span class="${mine ? "asks" : "muted"}">${mine ? `${mine} for you` : ""}</span>
  <span class="muted">${ago(latest.writtenAt, now)}</span>
</li>`;
  };
  const live = rows.filter((r) => present(r.project));
  const archived = rows.filter((r) => !present(r.project));
  const known = new Set(projects.map((p) => p.worktree));
  const loose = (home ? listWorktrees(home) : []).filter((w) => !known.has(w.top));
  return `<header><h1>galley</h1></header>
<section>
  <h2>Projects</h2>
  ${live.length ? `<ol class="projects">${live.map(row).join("\n")}</ol>` : `<p class="muted">No boards yet. An agent starts one with <code>galley board init</code> in its worktree.</p>`}
  ${archived.length ? `<details><summary>Archived: the worktree is gone (${archived.length})</summary><ol class="projects">${archived.map(row).join("\n")}</ol></details>` : ""}
</section>
${waitingSection(waiting, now)}
${sessionsSection(sessionRows(context), now)}
${loose.length ? `<section><h2>Worktrees without a board</h2><ul class="worktrees">${loose.map((w) => `<li><a href="/w/${encodeURIComponent(w.name)}/view">${escapeHtml(w.name)}</a> <span class="muted">${escapeHtml(w.top)}</span></li>`).join("")}</ul></section>` : ""}`;
}

/** The project named `name` in a URL, or null. */
export function findProject({ boards, home }, name) {
  const projects = boards.projects();
  const names = namesOf(projects, home);
  return projects.find((p) => names.project.get(p.key) === name) ?? null;
}

/** A project's board page's <main>. `selected` is a card id from the URL, `hidden` the phases ?hide= names. */
export function boardMain({ boards, home, now = Date.now() }, project, { selected = null, hidden = new Set() } = {}) {
  const names = namesOf(boards.projects(), home);
  const name = names.project.get(project.key);
  const worktree = names.worktree(project.worktree);
  const latest = boards.latest(project.key);
  // A board with no repo of its own links its PRs into its worktree's origin, as init would have set it.
  const board = latest.board.repo ? latest.board : { ...latest.board, repo: originRepo(project.worktree) ?? undefined };
  const root = `/p/${encodeURIComponent(name)}/`;
  const query = (set) => (set.size ? `?hide=${[...set].map(encodeURIComponent).join(",")}` : "");
  // A card links to its own page by the name people call it, and the selected card links back to the whole board.
  const cardHref = (card) => (selected !== null && String(card.id) === String(selected) ? root : `${root}card/${encodeURIComponent(cardName(card))}`) + query(hidden);
  const phaseHref = (id) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    const card = selected === null ? null : board.items.find((i) => String(i.id) === String(selected));
    return (card ? `${root}card/${encodeURIComponent(cardName(card))}` : root) + query(next);
  };
  const links = [
    present(project) ? `<a href="/w/${encodeURIComponent(worktree)}/view">Code review</a>` : "",
    fs.existsSync(project.docs) ? `<a href="${root}docs/">Docs</a>` : "",
    ...(board.links ?? []).filter((l) => /^https?:\/\//i.test(l.url ?? "")).map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`),
  ].filter(Boolean);
  return `<header>
  <a class="home" href="/">galley</a><span class="sep">/</span>
  <h1>${escapeHtml(board.title)}</h1>
  <span class="muted">${escapeHtml(project.feat)} · ${escapeHtml(worktree)}${present(project) ? "" : " (worktree gone)"} · updated ${ago(latest.writtenAt, now)} · v${latest.seq}</span>
  <nav>${links.join(" ")}</nav>
</header>
${openPrLinks(board) ? `<p class="open-prs muted">Open PRs: ${openPrLinks(board)}</p>` : ""}
${renderBoard(board, { selected, hidden, cardHref, phaseHref, today: doneToday(boards.history(project.key)), asks: boards.asks(project.key, { open: true }) })}`;
}

/**
 * Serves the home page and the project pages, or returns false for any
 * other path. With ?main, a page sends only its <main>, which is what the
 * live-reload script fetches.
 */
export function serveBoardPages(req, res, url, context, send) {
  const { pathname, searchParams } = url;
  const reply = (title, main) => (searchParams.has("main") ? send(res, 200, main, "text/html; charset=utf-8") : send(res, 200, page({ title, main }), "text/html; charset=utf-8"));
  if (pathname === "/") {
    reply("galley", homeMain(context));
    return true;
  }
  const match = /^\/p\/([^/]+)\/(?:card\/([^/]+))?$/.exec(pathname);
  if (!match) return false;
  const project = findProject(context, decodeOr(match[1]));
  if (!project) {
    send(res, 404, "No project by that name.");
    return true;
  }
  const hidden = new Set((searchParams.get("hide") ?? "").split(",").filter(Boolean));
  const selected = match[2] === undefined ? null : cardIdFor(context, project, decodeOr(match[2]));
  if (selected === undefined) {
    send(res, 404, "No card by that name on this board.");
    return true;
  }
  reply(`${boardTitle(context, project)} · galley`, boardMain(context, project, { selected, hidden }));
  return true;
}

/** A URL path segment decoded, or null when its percent-encoding is malformed (which then matches nothing). */
function decodeOr(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The id of the card `ref` names on the project's board, by label or id, or undefined. */
function cardIdFor({ boards }, project, ref) {
  try {
    return findCard(boards.latest(project.key).board, ref).id;
  } catch {
    return undefined;
  }
}

function boardTitle({ boards }, project) {
  return boards.latest(project.key).board.title;
}

/**
 * What is waiting on the human, across every project galley knows, for the
 * home page: asks on board cards, review threads on a worktree's branches,
 * threads on its docs, and form fields in its project folder that nobody
 * has answered. Each row says whether an agent is listening for it right
 * now (a live wait covers it, lib/registry.mjs), since an answer to one
 * that nobody listens for sits until a session next looks.
 */
import fs from "node:fs";
import path from "node:path";
import { liveWaiters } from "../registry.mjs";
import { listWorktrees } from "../worktrees.mjs";
import { cardName } from "./model.mjs";

/** Whether `file` is `dir` or inside it. */
function inside(file, dir) {
  return file === dir || file.startsWith(dir + path.sep);
}

/** `file`'s real path, or `file` itself when it is gone: the store remembers docs that have since moved. */
function realOrSame(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

/** The Markdown files directly or deeper under `dir`, absolute. */
function markdownUnder(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true, recursive: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isFile() && /\.(md|markdown)$/i.test(e.name)).map((e) => path.join(e.parentPath ?? e.path, e.name));
}

/**
 * The rows, listening ones first, then oldest first where a row has an age:
 * {kind: "ask"|"review"|"doc"|"field", project (a name, or null for a
 * worktree's own threads), worktree, text, href, since (ISO or null), listening}.
 */
export function waitingOnYou({ boards, store, docsStore, home }, names) {
  const waiters = home ? liveWaiters(home) : [];
  const worktrees = home ? listWorktrees(home) : [];
  const rows = [];

  for (const project of boards.projects()) {
    if (!fs.existsSync(project.worktree)) continue;
    const name = names.project.get(project.key);
    const board = boards.latest(project.key).board;
    for (const ask of boards.asks(project.key, { open: true }).filter((a) => a.waitingOn === "human")) {
      const card = board.items.find((c) => String(c.id) === ask.cardId);
      rows.push({
        kind: "ask",
        project: name,
        worktree: names.worktree(project.worktree),
        text: `${ask.action}`,
        detail: card ? `${cardName(card)}. ${card.title}` : `card ${ask.card}`,
        href: `/p/${encodeURIComponent(name)}/card/${encodeURIComponent(card ? cardName(card) : ask.card)}`,
        since: ask.messages.at(-1).sentAt ?? ask.messages.at(-1).createdAt ?? null,
        listening: waiters.some((w) => w.view === "board" && w.project === project.key),
      });
    }
    // Unanswered form fields in the project's own folder, where its agent asks for the human's words.
    const folder = path.join(project.worktree, ".adam", project.feat);
    for (const file of docsStore ? markdownUnder(folder) : []) {
      const content = fs.readFileSync(file, "utf8");
      if (!content.includes("galley-field")) continue;
      const empty = docsStore.emptyFields(file, content);
      if (!empty) continue;
      const rel = path.relative(project.worktree, file);
      rows.push({
        kind: "field",
        project: name,
        worktree: names.worktree(project.worktree),
        text: `${empty} ${empty === 1 ? "field" : "fields"} to answer in your words`,
        detail: path.basename(file),
        href: `/w/${encodeURIComponent(names.worktree(project.worktree))}/docs/view/${rel.split(path.sep).map(encodeURIComponent).join("/")}`,
        since: null,
        listening: waiters.some((w) => w.view === "docs" && w.scope.some((s) => inside(realOrSame(file), s))),
      });
    }
  }

  // Review threads belong to a repo, which its linked worktrees share, so each repo's are listed once.
  const reposSeen = new Set();
  for (const worktree of worktrees) {
    if (!fs.existsSync(worktree.top)) continue;
    const base = `/w/${encodeURIComponent(worktree.name)}`;
    if (store && !reposSeen.has(worktree.commonDir)) {
      reposSeen.add(worktree.commonDir);
      for (const [entry, { human }] of Object.entries(store.countsByEntry(worktree.commonDir))) {
        if (!human || entry.startsWith("stack:")) continue;
        rows.push({
          kind: "review",
          project: null,
          worktree: worktree.name,
          text: `${human} ${human === 1 ? "thread" : "threads"} on ${entry}`,
          detail: "code review",
          href: `${base}/view?${new URLSearchParams({ branch: entry })}`,
          since: null,
          listening: waiters.some((w) => w.view === "diff" && w.repo === worktree.commonDir),
        });
      }
    }
    if (docsStore) {
      for (const [rel, { human }] of Object.entries(docsStore.unresolvedUnder(worktree.top))) {
        if (!human) continue;
        const file = path.join(worktree.top, rel);
        rows.push({
          kind: "doc",
          project: null,
          worktree: worktree.name,
          text: `${human} ${human === 1 ? "thread" : "threads"} on ${path.basename(rel)}`,
          detail: rel,
          href: `${base}/docs/view/${rel.split("/").map(encodeURIComponent).join("/")}`,
          since: null,
          listening: waiters.some((w) => w.view === "docs" && w.scope.some((s) => inside(realOrSame(file), s))),
        });
      }
    }
  }

  return rows.sort((a, b) => Number(b.listening) - Number(a.listening) || olderFirst(a.since, b.since));
}

/** Orders two ISO times oldest first, with a row that has no time after every row that has one. */
function olderFirst(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}

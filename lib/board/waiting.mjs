/**
 * What is waiting on the human, across every project galley knows, for the
 * home page: sessions stopped at a permission prompt, asks on board cards,
 * review threads on a worktree's branches, threads on its docs, and form
 * fields in its project folder that nobody has answered. Each row says
 * whether an agent is listening for it right now (a live wait covers it,
 * lib/registry.mjs), since an answer to one that nobody listens for sits
 * until a session next looks. And each session's state (lib/sessions.mjs),
 * with the ones that stopped without asking for anything picked out.
 *
 * Only what the human can act on is listed: threads on a branch that no
 * longer exists (merged and deleted, say) or a doc that is gone stay in the
 * store, but a link to them would open on nothing.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { docPath } from "../doc-links.mjs";
import { liveWaiters } from "../registry.mjs";
import { liveSessions, STATES } from "../sessions.mjs";
import { listWorktrees } from "../worktrees.mjs";
import { cardName } from "./model.mjs";
import { namesOf } from "./names.mjs";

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

/** The repo's local branch names, read with git from `top`; none when git fails. */
function localBranchNames(top) {
  try {
    return new Set(execFileSync("git", ["for-each-ref", "refs/heads", "--format=%(refname:short)"], { cwd: top, encoding: "utf8" }).split("\n").filter(Boolean));
  } catch {
    return new Set();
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
 * {kind: "allow"|"ask"|"review"|"doc"|"field", project (the name of the
 * project it belongs to, or null when no one project does), worktree, text,
 * href, since (ISO or null), listening}. A doc belongs to the project whose
 * document root holds it; a session's prompt to the session's project; a
 * review thread to its worktree's project when the worktree has only one.
 */
export function waitingOnYou({ boards, store, docsStore, home }, names) {
  const waiters = home ? liveWaiters(home) : [];
  const worktrees = home ? listWorktrees(home) : [];
  const projects = boards.projects();
  const nameOf = (project) => (project ? names.project.get(project.key) : null);
  const onlyProjectIn = (top) => {
    const inWorktree = projects.filter((p) => p.worktree === top);
    return inWorktree.length === 1 ? inWorktree[0] : null;
  };
  const projectHolding = (file) => projects.filter((p) => inside(realOrSame(file), realOrSame(p.docs))).sort((a, b) => b.docs.length - a.docs.length)[0] ?? null;
  const rows = [];

  // A session stopped at a permission prompt is the most blocked of all: it can do nothing until the human answers in its terminal.
  for (const session of home ? liveSessions(home) : []) {
    if (session.state !== STATES.permission || session.stale) continue;
    const worktree = worktreeHolding(worktrees, session.cwd);
    rows.push({
      kind: "allow",
      project: nameOf(projectOfSession(session, { projects, waiters })),
      worktree: worktree?.name ?? (session.cwd ? path.basename(session.cwd) : "a session"),
      // PermissionRequest is the last event before the tool runs, so this also covers a tool allowed and still running.
      text: `allow ${session.tool ?? "a tool"} in its terminal (or it is running now)`,
      detail: session.cwd ?? "",
      href: worktree ? `/w/${encodeURIComponent(worktree.name)}/view` : "/",
      since: session.since,
      listening: true,
    });
  }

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
    // Unanswered form fields in the project's docs, where its agent asks for the human's words.
    for (const file of docsStore ? markdownUnder(project.docs) : []) {
      const content = fs.readFileSync(file, "utf8");
      if (!content.includes("galley-field")) continue;
      const empty = docsStore.emptyFields(file, content);
      if (!empty) continue;
      rows.push({
        kind: "field",
        project: name,
        worktree: names.worktree(project.worktree),
        text: `${empty} ${empty === 1 ? "field" : "fields"} to answer in your words`,
        detail: path.basename(file),
        href: docPath({ boards, home }, file),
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
      const branches = localBranchNames(worktree.top);
      for (const [entry, { human }] of Object.entries(store.countsByEntry(worktree.commonDir))) {
        if (!human || entry.startsWith("stack:") || !branches.has(entry)) continue;
        rows.push({
          kind: "review",
          project: nameOf(onlyProjectIn(worktree.top)),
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
        const file = path.join(worktree.top, rel);
        if (!human || !fs.existsSync(file)) continue;
        rows.push({
          kind: "doc",
          project: nameOf(projectHolding(file)),
          worktree: worktree.name,
          text: `${human} ${human === 1 ? "thread" : "threads"} on ${path.basename(rel)}`,
          detail: rel,
          href: docPath({ boards, home }, file) ?? `${base}/docs/view/${rel.split("/").map(encodeURIComponent).join("/")}`,
          since: null,
          listening: waiters.some((w) => w.view === "docs" && w.scope.some((s) => inside(realOrSame(file), s))),
        });
      }
    }
  }

  const allowFirst = (r) => Number(r.kind === "allow");
  return rows.sort((a, b) => allowFirst(b) - allowFirst(a) || Number(b.listening) - Number(a.listening) || olderFirst(a.since, b.since));
}

/** The recorded worktree deepest in `dir`'s path, or null. */
function worktreeHolding(worktrees, dir) {
  if (!dir) return null;
  // Git reports a worktree's real path, and a session's cwd may come through a symlink (/tmp is /private/tmp on macOS).
  let real = dir;
  try {
    real = fs.realpathSync(dir);
  } catch {}
  return worktrees.filter((w) => inside(real, w.top)).sort((a, b) => b.top.length - a.top.length)[0] ?? null;
}

/** The name of the repo `dir` is in, from git, or `dir`'s own folder name outside a repo. */
function repoName(dir) {
  try {
    return path.basename(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return path.basename(dir);
  }
}

/**
 * The project a session works on: the one whose document root holds its
 * directory, else the one its own waits are on, else the only project in
 * its worktree. Null when none of those decides it.
 */
function projectOfSession(session, { projects, waiters }) {
  const cwd = realOrSame(session.cwd ?? "");
  const holding = projects.filter((p) => inside(cwd, realOrSame(p.docs))).sort((a, b) => b.docs.length - a.docs.length)[0];
  if (holding) return holding;
  const own = waiters.filter((w) => w.session && w.session === session.session);
  const waitedOn = projects.find((p) => own.some((w) => w.project === p.key || w.scope?.some((dir) => inside(realOrSame(dir), realOrSame(p.docs)))));
  if (waitedOn) return waitedOn;
  // Matched against each project's own worktree, so a worktree galley has no record of still counts.
  const inWorktree = projects.filter((p) => inside(cwd, realOrSame(p.worktree)));
  return inWorktree.length === 1 ? inWorktree[0] : null;
}

/**
 * Every live session: {session, state, label (its project's name, else its
 * worktree's or repo's), project (a name, or null), worktree, cwd, since,
 * tool, listening, silent}. `listening` means a wait of the session's runs;
 * `silent` means it stopped with neither a wait nor an open ask in its
 * worktree, the state every turn is meant to avoid.
 */
export function sessionRows({ boards, home }) {
  if (!home) return [];
  const waiters = liveWaiters(home);
  const worktrees = listWorktrees(home);
  const projects = boards.projects();
  const names = namesOf(projects, home);
  const askingIn = new Set(boards.projects().filter((p) => boards.asks(p.key, { open: true }).some((a) => a.waitingOn === "human")).map((p) => p.worktree));
  return liveSessions(home).map((s) => {
    const worktree = worktreeHolding(worktrees, s.cwd);
    const listening = waiters.some((w) => (w.session && w.session === s.session) || (worktree && w.scope?.some((dir) => inside(dir, worktree.top))));
    const silent = s.state === STATES.idle && !s.stale && !listening && !(worktree && askingIn.has(worktree.top));
    const project = projectOfSession(s, { projects, waiters });
    const label = project ? names.project.get(project.key) : (worktree?.name ?? (s.cwd ? repoName(s.cwd) : "a session"));
    return { ...s, label, project: project ? names.project.get(project.key) : null, worktree: worktree?.name ?? null, listening, silent };
  });
}

/** Orders two ISO times oldest first, with a row that has no time after every row that has one. */
function olderFirst(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}

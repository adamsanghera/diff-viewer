/**
 * Where a thread can be read on galley's one server, whichever view it is
 * in: the path /t/<id> redirects to, so an agent can hand out one short
 * link per thread without knowing which page it sits on.
 *
 *   a thread on a branch's diff or description   /w/<worktree>/view?branch=<b>&thread=<id>
 *   a thread on a stack's description            /w/<worktree>/view?stack=<bottom>&overview&thread=<id>
 *   a thread on a doc                            its project's or worktree's docs (lib/doc-links.mjs), ?thread=<id>
 *   an ask on a board's card                     /p/<project>/card/<card>
 *
 * The page opens the thread named by ?thread= (public/shared/lib/thread-link.js).
 * A thread lives in a repo or a file, not a worktree, so it opens in the
 * first recorded worktree that holds it.
 */
import { namesOf } from "./board/names.mjs";
import { BOARD } from "./board/peanut-app.mjs";
import { parseKey } from "./peanut-app.mjs";
import { docPath } from "./doc-links.mjs";
import { listWorktrees } from "./worktrees.mjs";

const STACK_PREFIX = "stack:";

function worktreePath(name) {
  return `/w/${encodeURIComponent(name)}`;
}

/** The path for thread `id`, or null when the thread is unknown or no recorded worktree (or, for an ask, no board in `boards`) holds it. */
export function threadPath({ store, home, boards = null }, id) {
  let document;
  try {
    document = store.documentOf(id);
  } catch {
    return null;
  }
  const worktrees = home ? listWorktrees(home) : [];
  if (document.type.startsWith("diffview.")) {
    const { repo, entry } = parseKey(document.key);
    const worktree = worktrees.find((w) => w.commonDir === repo);
    if (!worktree) return null;
    const params = entry.startsWith(STACK_PREFIX) ? new URLSearchParams({ stack: entry.slice(STACK_PREFIX.length), overview: "", thread: id }) : new URLSearchParams({ branch: entry, thread: id });
    return `${worktreePath(worktree.name)}/view?${params}`;
  }
  if (document.type === BOARD) {
    const project = boards?.project(document.key);
    if (!project) return null;
    const ask = boards.asks(project.key).find((a) => a.id === id);
    const name = namesOf(boards.projects(), home).project.get(project.key);
    return `/p/${encodeURIComponent(name)}/card/${encodeURIComponent(ask.card)}`;
  }
  if (document.type === "mdview.doc") {
    const target = docPath({ boards, home }, document.key);
    return target && `${target}?thread=${id}`;
  }
  return null;
}

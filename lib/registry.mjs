/**
 * Running viewers announce themselves here, one file per process, so that
 * `galley comments wait` can find one to listen to. Waits announce
 * themselves the same way, in a folder of their own, so that anything
 * reading the store can tell which scopes an agent is listening on. Diff viewers and docs
 * viewers share galley's one store, so they share this list too: `view`
 * says which an entry is ("diff" or "docs"), and any of them rings when the
 * store changes. A viewer that dies
 * without cleaning up leaves its file behind. Readers drop such files once
 * they see the process is gone.
 */
import fs from "node:fs";
import path from "node:path";

const SERVERS = "servers";
const WAITERS = "waiters";

/** Writes this process's entry under `home/<folder>`. Returns a function that removes it. */
function announce(home, folder, entry) {
  const dir = path.join(home, folder);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, ...entry, startedAt: new Date().toISOString() }));
  return () => fs.rmSync(file, { force: true });
}

/** Announces this process as a viewer on `port`, serving `root` under the path `base`. Returns a function that withdraws the announcement. */
export function register(home, { port, base = "", root, source = null, view = "diff" }) {
  return announce(home, SERVERS, { port, base, root, source, view });
}

/**
 * Announces this process as waiting for comments. `view` is "diff",
 * "docs" or "board"; `scope` lists the absolute paths it covers (a repo's
 * top for a stack, docs and folders for docs, the worktree for a board);
 * `repo` and `branches` narrow a diff wait, and `project` names a board's.
 * Returns a function that withdraws the announcement.
 */
export function registerWaiter(home, { view, scope, repo = null, branches = null, project = null, author = null, session = null }) {
  return announce(home, WAITERS, { view, scope, repo, branches, project, author, session });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** The entries under `home/<folder>` whose process still runs, newest first. Drops the rest. */
function liveEntries(home, folder) {
  const dir = path.join(home, folder);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const entries = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (alive(entry.pid)) entries.push(entry);
    else fs.rmSync(file, { force: true });
  }
  return entries.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** The viewers still running, newest first. */
export function liveServers(home) {
  return liveEntries(home, SERVERS);
}

/** The waits still running, newest first. */
export function liveWaiters(home) {
  return liveEntries(home, WAITERS);
}

/**
 * The one server for every worktree (view "galley"), newest first when
 * several run, or null. Entries with other views are viewers from before
 * it, each serving one repo or one folder of docs.
 */
export function runningServer(home) {
  return liveServers(home).find((s) => s.view === "galley") ?? null;
}

/** Whether a listed viewer shows a repo's stack, as every entry from before docs viewers joined the list does. */
export function isDiffViewer(server) {
  return (server.view ?? "diff") === "diff";
}

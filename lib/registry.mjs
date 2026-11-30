/**
 * Running viewers announce themselves here, one file per process, so that
 * `galley comments wait` can find one to listen to. Diff viewers and docs
 * viewers share galley's one store, so they share this list too: `view`
 * says which an entry is ("diff" or "docs"), and any of them rings when the
 * store changes. A viewer that dies
 * without cleaning up leaves its file behind. Readers drop such files once
 * they see the process is gone.
 */
import fs from "node:fs";
import path from "node:path";

function serversDir(home) {
  return path.join(home, "servers");
}

/** Announces this process as a viewer on `port`. Returns a function that withdraws the announcement. */
export function register(home, { port, root, source = null, view = "diff" }) {
  const dir = serversDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, root, source, view, startedAt: new Date().toISOString() }));
  return () => fs.rmSync(file, { force: true });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** The viewers still running, newest first. */
export function liveServers(home) {
  const dir = serversDir(home);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const servers = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (alive(entry.pid)) servers.push(entry);
    else fs.rmSync(file, { force: true });
  }
  return servers.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Whether a listed viewer shows a repo's stack, as every entry from before docs viewers joined the list does. */
export function isDiffViewer(server) {
  return (server.view ?? "diff") === "diff";
}

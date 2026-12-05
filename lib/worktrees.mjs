/**
 * The worktrees galley has been asked to show, one file each under
 * ~/.galley/worktrees/<name>.json. Any command that hands out a link to a
 * worktree's pages records it here first, so the one server can open the
 * worktree by the name in the link (/w/<name>/) without being told over
 * HTTP, where only galley's own pages may write.
 *
 * A worktree keeps its name for as long as its record exists. Names come
 * from worktreeName(); when two worktrees would share one, the later gets
 * "-2", "-3" and so on.
 */
import fs from "node:fs";
import path from "node:path";
import { worktreeName } from "./repo.mjs";

function recordsDir(home) {
  return path.join(home, "worktrees");
}

function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Every recorded worktree, by name. */
export function listWorktrees(home) {
  let names;
  try {
    names = fs.readdirSync(recordsDir(home));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => readRecord(path.join(recordsDir(home), n)))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The record named `name`, or null. */
export function findWorktree(home, name) {
  if (!/^[^/\\]+$/.test(name) || name.startsWith(".")) return null;
  return readRecord(path.join(recordsDir(home), `${name}.json`));
}

/**
 * Records `repo` (from openRepo) and returns its record: {name, top,
 * commonDir, source}. `source` is the stacking tool to read stacks from
 * (null for every tool); left out, a known worktree keeps the one it had.
 * Recording one already known keeps its name.
 */
export function rememberWorktree(home, repo, { source } = {}) {
  const dir = recordsDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const known = listWorktrees(home);
  const existing = known.find((w) => w.top === repo.top);
  let name = existing?.name;
  if (!name) {
    const wanted = worktreeName(repo);
    const taken = new Set(known.map((w) => w.name));
    name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}-${n}`;
  }
  const record = { name, top: repo.top, commonDir: repo.commonDir, source: source === undefined ? (existing?.source ?? null) : source };
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(record));
  return record;
}

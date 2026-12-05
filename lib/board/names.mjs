/**
 * What projects and worktrees are called in galley's URLs. A project is
 * named for its feat folder, with "~" and its worktree's name added only
 * when two projects share a feat; a worktree by its record's name
 * (lib/worktrees.mjs), or its folder's when it has none.
 */
import path from "node:path";
import { listWorktrees } from "../worktrees.mjs";

/** Each project's name in URLs, by key, and each worktree's name, by top, from the records under `home`. */
export function namesOf(projects, home) {
  const worktreeNames = new Map((home ? listWorktrees(home) : []).map((w) => [w.top, w.name]));
  const worktreeOf = (top) => worktreeNames.get(top) ?? path.basename(top);
  const feats = new Map();
  for (const p of projects) feats.set(p.feat, (feats.get(p.feat) ?? 0) + 1);
  return {
    project: new Map(projects.map((p) => [p.key, feats.get(p.feat) > 1 ? `${p.feat}~${worktreeOf(p.worktree)}` : p.feat])),
    worktree: worktreeOf,
  };
}

/**
 * Where a Markdown file opens on galley's one server. Each project has a
 * document root (lib/board/store.mjs: .adam/<feat>/ unless it chose
 * another), served at /p/<project>/docs/, so a doc under one opens there,
 * with that project's folder in the sidebar. Any other doc in a worktree
 * opens in the worktree's own docs, /w/<worktree>/docs/. The deepest root
 * wins: a project's folder sits inside its worktree.
 */
import fs from "node:fs";
import path from "node:path";
import { namesOf } from "./board/names.mjs";
import { listWorktrees } from "./worktrees.mjs";

function real(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

function inside(file, dir) {
  return file === dir || file.startsWith(dir + path.sep);
}

function encodeRel(root, file) {
  return path.relative(root, file).split(path.sep).filter(Boolean).map(encodeURIComponent).join("/");
}

/**
 * The path, from the server's root, that opens `file` (a doc or a folder),
 * or null when no project or recorded worktree holds it.
 */
export function docPath({ boards = null, home }, file) {
  const abs = real(path.resolve(file));
  const roots = [];
  if (boards) {
    const projects = boards.projects();
    const names = namesOf(projects, home);
    for (const p of projects) roots.push({ dir: real(p.docs), base: `/p/${encodeURIComponent(names.project.get(p.key))}` });
  }
  for (const w of home ? listWorktrees(home) : []) roots.push({ dir: real(w.top), base: `/w/${encodeURIComponent(w.name)}` });
  const holding = roots.filter((r) => inside(abs, r.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
  return holding ? `${holding.base}/docs/view/${encodeRel(holding.dir, abs)}` : null;
}

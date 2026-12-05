import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openRepo, worktreeName } from "../lib/repo.mjs";
import { findWorktree, listWorktrees, rememberWorktree } from "../lib/worktrees.mjs";
import { makeRepo } from "./helpers/repo.mjs";

const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "galley-worktrees-"));

/** A repo whose folder is named `name`, inside a folder of its own. */
function repoNamed(name) {
  const made = makeRepo();
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-named-")), name);
  fs.renameSync(made.dir, dir);
  return dir;
}

test("a linked worktree is named after its repo and its own folder", async () => {
  const dir = repoNamed("shop");
  execGit(dir, "commit", "-q", "--allow-empty", "-m", "first");
  const linked = path.join(path.dirname(dir), "fix-login");
  execGit(dir, "worktree", "add", "-q", "-b", "sec", linked);
  assert.equal(worktreeName(await openRepo(dir)), "shop");
  assert.equal(worktreeName(await openRepo(linked)), "shop~fix-login");
});

test("recording a worktree keeps its name; a second repo with the same folder name gets the next free one", async () => {
  const home = tempHome();
  const first = await openRepo(repoNamed("api"));
  const second = await openRepo(repoNamed("api"));
  assert.equal(rememberWorktree(home, first).name, "api");
  assert.equal(rememberWorktree(home, second).name, "api-2");
  assert.equal(rememberWorktree(home, first, { source: "graphite" }).name, "api", "the same worktree again keeps its name");
  assert.deepEqual(findWorktree(home, "api"), { name: "api", top: first.top, commonDir: first.commonDir, source: "graphite" });
  assert.deepEqual(listWorktrees(home).map((w) => w.name), ["api", "api-2"]);
});

test("a name that could climb out of the records folder finds nothing", () => {
  const home = tempHome();
  for (const name of ["..", "../servers/1", ".hidden", "a/b", ""]) assert.equal(findWorktree(home, name), null, name);
});

function execGit(dir, ...args) {
  execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
}

test("a known worktree keeps its stack source unless a command chooses one, and a dotted folder still gets a findable name", async () => {
  const home = tempHome();
  const repo = await openRepo(repoNamed(".dotfiles"));
  const { name } = rememberWorktree(home, repo, { source: "graphite" });
  assert.equal(name, "dotfiles");
  assert.equal(rememberWorktree(home, repo).source, "graphite", "a command that doesn't choose keeps it");
  assert.equal(rememberWorktree(home, repo, { source: null }).source, null, "galley without --stack-source reads every tool again");
  assert.equal(findWorktree(home, name).top, repo.top);
});

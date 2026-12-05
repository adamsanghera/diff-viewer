import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeRepo } from "../helpers/repo.mjs";

const BIN = fileURLToPath(new URL("../../bin/galley.mjs", import.meta.url));

function setup({ feats = ["plan"] } = {}) {
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n" });
  for (const feat of feats) fs.mkdirSync(path.join(repo.dir, ".adam", feat), { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-cli-"));
  const board = (session, ...args) => {
    const env = { ...process.env, GALLEY_HOME: home, GALLEY_SESSION: session, GALLEY_AUTHOR: `agent ${session}` };
    const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "board", ...args], { cwd: repo.dir, env, encoding: "utf8" });
    return { status: res.status, out: res.stdout, err: res.stderr };
  };
  return { repo, home, board };
}

test("init names the project from the only .adam folder, and the board takes cards", () => {
  const { board } = setup();
  assert.match(board("s1", "init").out, /Started the board for plan, owned by session s1/);
  assert.match(board("s1", "add", "--title", "Waiters").out, /Added card 1\. Board v2/);
  assert.match(board("s1", "add", "--title", "Run the apply", "--op", "--label", "6a", "--after", "1").out, /Added card 6a/);
  assert.match(board("s1", "set", "1", "--status", "pr", "--pr", "12").out, /Changed card 1\. Board v4/);
  const shown = board("s1", "show").out;
  assert.match(shown, /PR open \(1\)\n {2}1\. Waiters · #12/);
  assert.match(shown, /6a\. Run the apply \(by hand\) · after 1/);
  const json = JSON.parse(board("s1", "show", "--json").out);
  assert.deepEqual([json.seq, json.board.items.map((i) => i.status)], [4, ["pr", "todo"]]);
  assert.match(board("s1", "history", "1").out, /v4 · .* · agent s1\n {2}status "todo" → "pr"\n {2}pr unset → 12/);
});

test("init needs a name when .adam holds several folders, and other verbs need --feat once there are several boards", () => {
  const { board } = setup({ feats: ["one", "two"] });
  const unnamed = board("s1", "init");
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.err, /one of one, two/);
  board("s1", "init", "one");
  board("s1", "init", "two");
  assert.match(board("s1", "show").err, /has boards for one, two\. Pick one with --feat/);
  assert.match(board("s1", "show", "--feat", "two").out, /^two · two · v1/);
});

test("another session is refused until it takes the board over", () => {
  const { board } = setup();
  board("s1", "init");
  const refused = board("s2", "add", "--title", "Mine now");
  assert.equal(refused.status, 1);
  assert.match(refused.err, /Session s1 owns this board.*Subagents never touch the board/);
  assert.match(board("s2", "take-over").out, /Session s2 owns the board for plan now/);
  assert.equal(board("s2", "add", "--title", "Mine now").status, 0);
});

test("a board.html's JSON loads as it is, with init --from or put --from", () => {
  const { repo, board } = setup();
  const project = {
    title: "Tidy",
    statuses: [{ id: "todo", label: "Not started" }, { id: "merged", label: "Merged", done: true }],
    phases: [{ id: "p1", label: "One", color: "#0ea5e9" }],
    items: [
      { id: 6, phase: "p1", title: "Switch", status: "merged", deps: [] },
      { id: 6.5, label: "6a", kind: "op", phase: "p1", title: "Patch state", status: "todo", deps: [6] },
    ],
  };
  const html = path.join(repo.dir, "board.html");
  fs.writeFileSync(html, `<html><script type="application/json" id="project">${JSON.stringify(project)}</script></html>`);
  assert.equal(board("s1", "init", "--from", html).status, 0);
  assert.deepEqual(JSON.parse(board("s1", "show", "--json").out).board, project);
  const bad = path.join(repo.dir, "bad.json");
  fs.writeFileSync(bad, JSON.stringify({ ...project, items: [{ ...project.items[1], deps: [99] }] }));
  const refused = board("s1", "put", "--from", bad);
  assert.equal(refused.status, 1);
  assert.match(refused.err, /6a waits on 99, which is not on the board/);
});

test("malformed commands exit 2", () => {
  const { board } = setup();
  board("s1", "init");
  assert.equal(board("s1", "frobnicate").status, 2);
  assert.equal(board("s1", "set").status, 2);
  assert.equal(board("s1", "add").status, 2);
  assert.equal(board("s1", "set", "1", "--pr", "twelve").status, 2);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openBoardStore } from "../../lib/board/store.mjs";
import { liveWaiters } from "../../lib/registry.mjs";
import { until } from "../helpers/browser.mjs";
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

test("ask puts an ask on a card, and wait returns once the human marks it done", async () => {
  const { home, repo, board } = setup();
  board("s1", "init");
  board("s1", "add", "--title", "Merge it", "--label", "m");
  const asked = board("s1", "ask", "m", "merge #816 once CI is green");
  assert.match(asked.out, /Asked on card m \(#(\d+)\)/);
  const id = Number(/#(\d+)\)/.exec(asked.out)[1]);
  const after = /--after (\d+)/.exec(asked.out)[1];
  assert.match(board("s1", "show").out, /m\. Merge it\n {6}ask #\d+, waiting on the human: merge #816 once CI is green/);

  const env = { ...process.env, GALLEY_HOME: home, GALLEY_SESSION: "s1", GALLEY_AUTHOR: "agent s1" };
  const waiting = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "board", "wait", "--after", after, "--timeout", "20s"], { cwd: repo.dir, env });
  let out = "";
  waiting.stdout.on("data", (chunk) => (out += chunk));
  await until(() => out.includes("waiting for answers"), { what: "the wait to start" });
  assert.deepEqual(liveWaiters(home).map((w) => [w.view, w.scope]), [["board", [repo.dir]]]);
  const store = await openBoardStore(home);
  store.done(id, { name: "adam", kind: "human" }, "merged");
  store.close();
  const status = await new Promise((resolve) => waiting.on("close", resolve));
  assert.equal(status, 0, out);
  assert.match(out, new RegExp(`#${id} on card m \\(done\\): merge #816 once CI is green\\n {4}merged\\nNext: galley board wait --after \\d+`));
  assert.deepEqual(liveWaiters(home), []);
  assert.equal(board("s1", "wait", "--after", /--after (\d+)\n$/.exec(out)[1], "--timeout", "1s").status, 3, "nothing newer: it times out");
});

test("a bare wait waits for answers from now on, not ones already given", async () => {
  const { home, board } = setup();
  board("s1", "init");
  board("s1", "add", "--title", "Merge it");
  const id = Number(/#(\d+)\)/.exec(board("s1", "ask", "1", "merge it").out)[1]);
  const store = await openBoardStore(home);
  store.done(id, { name: "adam", kind: "human" }, "merged");
  store.close();
  assert.equal(board("s1", "wait", "--timeout", "1s").status, 3);
  assert.equal(board("s1", "wait", "--after", "0", "--timeout", "1s").status, 0, "an explicit cursor still sees it");
});

test("init takes the board's repo from origin, a PR set on a card links there, and one with no repo to link says so", () => {
  const { repo, board } = setup();
  repo.git("remote", "add", "origin", "git@github.com:acme/widgets.git");
  board("s1", "init");
  assert.equal(board("s1", "repo").out, "https://github.com/acme/widgets\n");
  board("s1", "add", "--title", "Guards");
  const set = board("s1", "set", "1", "--status", "pr", "--pr", "816");
  assert.doesNotMatch(set.out, /no repo/);
  assert.equal(JSON.parse(board("s1", "show", "--json").out).board.repo, "https://github.com/acme/widgets");

  const bare = setup({ feats: ["bare"] });
  bare.board("s1", "init");
  bare.board("s1", "add", "--title", "Guards");
  assert.match(bare.board("s1", "set", "1", "--pr", "7").out, /PR #7 has no repo to link into: galley board repo <url>/);
  assert.match(bare.board("s1", "repo", "https://github.com/acme/bare").out, /Cards' PRs are in https:\/\/github\.com\/acme\/bare now/);
  assert.equal(bare.board("s1", "repo", "nonsense").status, 1);
});

test("a board started or replaced from JSON without a repo takes origin's, and keeps it through put", () => {
  const { repo, board } = setup();
  repo.git("remote", "add", "origin", "https://github.com/acme/widgets.git");
  const json = path.join(repo.dir, "plan.json");
  fs.writeFileSync(json, JSON.stringify({ title: "Plan", statuses: [{ id: "todo", label: "Not started" }, { id: "pr", label: "PR open" }], phases: [], items: [{ id: 1, title: "Guards", status: "pr", pr: 816, deps: [] }] }));
  assert.equal(board("s1", "init", "--from", json).status, 0);
  assert.equal(board("s1", "repo").out, "https://github.com/acme/widgets\n");
  fs.writeFileSync(json, JSON.stringify({ title: "Plan v2", statuses: [{ id: "todo", label: "Not started" }], phases: [], items: [] }));
  assert.equal(board("s1", "put", "--from", json).status, 0);
  assert.equal(board("s1", "repo").out, "https://github.com/acme/widgets\n", "put without a repo keeps the board's");
});

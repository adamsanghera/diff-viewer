import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyBoard } from "../../lib/board/model.mjs";
import { branchDiff } from "../../lib/branch-diff.mjs";
import { openStore as openDocsStore } from "../../lib/docs/store.mjs";
import { loadStack } from "../../lib/stack.mjs";
import { namesOf } from "../../lib/board/names.mjs";
import { ago, doneToday } from "../../lib/board/pages.mjs";
import { progressBar, renderBoard } from "../../lib/board/render.mjs";
import { openBoardStore } from "../../lib/board/store.mjs";
import { registerWaiter } from "../../lib/registry.mjs";
import { openRepo } from "../../lib/repo.mjs";
import { recordHookEvent } from "../../lib/sessions.mjs";
import { rememberWorktree } from "../../lib/worktrees.mjs";
import { makeRepo } from "../helpers/repo.mjs";
import { startServer } from "../../lib/server.mjs";
import { openStore } from "../../lib/store.mjs";

const card = (id, extra = {}) => ({ id, title: `Card ${id}`, status: "todo", deps: [], ...extra });
const render = (board, opts = {}) => renderBoard(board, { cardHref: (c) => `/card/${c.id}`, phaseHref: (id) => `?hide=${id}`, ...opts });

test("a board's text is escaped, and only http(s) links are drawn", () => {
  const board = { ...emptyBoard("Plan"), repo: "javascript:alert(1)", links: [], items: [card(1, { title: "<script>x</script>", note: '"quoted" & <b>', pr: 4 })] };
  const html = render(board);
  assert.doesNotMatch(html, /<script>x/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /&quot;quoted&quot; &amp; &lt;b&gt;/);
  assert.doesNotMatch(html, /javascript:/, "a PR link on a javascript: repo is left out");
  assert.match(render({ ...board, repo: "https://github.com/a/b" }), /href="https:\/\/github\.com\/a\/b\/pull\/4"/);
});

test("cards that became done since midnight are done today; one that left done again is not", () => {
  const at = (h) => new Date(2026, 11, 4, h).toISOString();
  const board = (statuses) => ({ ...emptyBoard("Plan"), items: statuses.map((status, i) => card(i + 1, { status })) });
  const history = [
    { seq: 1, writtenAt: new Date(2026, 11, 3, 23).toISOString(), board: board(["todo", "todo", "merged"]) },
    { seq: 2, writtenAt: at(9), board: board(["merged", "merged", "merged"]) },
    { seq: 3, writtenAt: at(10), board: board(["merged", "pr", "merged"]) },
  ];
  assert.deepEqual([...doneToday(history, new Date(2026, 11, 4, 12))], ["1"]);
  assert.deepEqual([...doneToday(history.slice(0, 1), new Date(2026, 11, 4, 12))], []);
});

test("a project is named by its feat, with its worktree's name added only when feats collide", () => {
  const names = namesOf(
    [
      { key: "a", feat: "plan", worktree: "/x/shop" },
      { key: "b", feat: "plan", worktree: "/x/blog" },
      { key: "c", feat: "solo", worktree: "/x/blog" },
    ],
    null,
  );
  assert.deepEqual([...names.project.values()], ["plan~shop", "plan~blog", "solo"]);
});

test("ago reads like a person would say it", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(ago("2026-12-04T11:59:30Z", now), "just now");
  assert.equal(ago("2026-12-04T11:55:00Z", now), "5m ago");
  assert.equal(ago("2026-12-04T09:00:00Z", now), "3h ago");
  assert.equal(ago("2026-12-02T12:00:00Z", now), "2d ago");
});

test("the server's root is the home page, and each project's board is at /p/<name>/, with their own script policy", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-pages-"));
  const boards = await openBoardStore(home);
  boards.init({ worktree: home, feat: "plan", board: { ...emptyBoard("The plan"), items: [card(1), card(6.5, { label: "6a", deps: [1] })] }, author: { name: "agent", kind: "agent", session: "s" } });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const get = (p) => fetch(`${started.origin}${p}`);
    const root = await get("/");
    assert.match(await root.text(), /<a class="project-name" href="\/p\/plan\/">The plan<\/a>/);
    assert.match(root.headers.get("content-security-policy"), /script-src http:\/\/127\.0\.0\.1:\d+\/static\/board\/js\/;/);
    const board = await (await get("/p/plan/")).text();
    assert.match(board, /^<!doctype html>/);
    assert.match(board, /href="\/p\/plan\/card\/6a"/);
    const main = await (await get("/p/plan/card/6a?main")).text();
    assert.doesNotMatch(main, /<!doctype/, "?main sends only the page's main");
    assert.match(main, /class="node s-todo todo sel"/);
    assert.equal((await get("/p/plan/card/99")).status, 404);
    assert.equal((await get("/p/elsewhere/")).status, 404);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("the home page lists what waits on the human, listening first, and an ask's Done from the page answers it", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-waiting-"));
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "galley-waiting-wt-"));
  const boards = await openBoardStore(home);
  const agent = { name: "agent", kind: "agent", session: "s" };
  const { key: one } = boards.init({ worktree, feat: "one", board: { ...emptyBoard("One"), items: [card(1)] }, author: agent });
  const { key: two } = boards.init({ worktree, feat: "two", board: { ...emptyBoard("Two"), items: [card(1)] }, author: agent });
  const first = boards.ask(one, "1", "run the apply", agent);
  boards.ask(two, "1", "log in to aws", agent);
  const withdraw = registerWaiter(home, { view: "board", scope: [worktree], project: two });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const rows = async () => [...(await (await fetch(`${started.origin}/?main`)).text()).matchAll(/<li class="waiting (\w+)">[\s\S]*?<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2], m[3]]);
    assert.deepEqual(await rows(), [
      ["listening", "/p/two/card/1", "log in to aws"],
      ["unheard", "/p/one/card/1", "run the apply"],
    ]);
    const post = (headers, body) => fetch(`${started.origin}/api/asks/${first}/done`, { method: "POST", headers, body });
    assert.equal((await post({ origin: "http://evil.example", "content-type": "application/json" }, "{}")).status, 403);
    assert.equal((await post({ origin: started.origin, "content-type": "text/plain" }, "{}")).status, 415);
    assert.equal((await post({ origin: started.origin, "content-type": "application/json" }, JSON.stringify({ note: "applied" }))).status, 200);
    assert.deepEqual((await rows()).map((r) => r[2]), ["log in to aws"]);
    assert.equal(boards.asks(one)[0].answer, "applied");
  } finally {
    withdraw();
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("the home page puts a session's permission prompt first, and picks out a session that stopped without asking", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-home-sessions-"));
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n" });
  const { name } = rememberWorktree(home, await openRepo(repo.dir));
  const boards = await openBoardStore(home);
  const agent = { name: "agent", kind: "agent", session: "s" };
  const { key } = boards.init({ worktree: repo.dir, feat: "plan", board: { ...emptyBoard("Plan"), items: [card(1)] }, author: agent });
  boards.ask(key, "1", "merge it", agent);
  recordHookEvent(home, { session_id: "asking", hook_event_name: "PermissionRequest", cwd: repo.dir, tool_name: "Bash" }, { pid: process.pid });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "galley-elsewhere-"));
  recordHookEvent(home, { session_id: "quiet", hook_event_name: "Stop", cwd: elsewhere }, { pid: process.pid });
  // Through a symlink, as /tmp is on macOS: it still counts as inside the worktree.
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-link-")), "repo");
  fs.symlinkSync(repo.dir, link);
  recordHookEvent(home, { session_id: "asked", hook_event_name: "Stop", cwd: link }, { pid: process.pid });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const main = await (await fetch(`${started.origin}/?main`)).text();
    const kinds = [...main.matchAll(/<li class="waiting \w+">[\s\S]*?<span class="kind">(\w+)<\/span>\s*<a href="([^"]+)">([^<]+)</g)].map((m) => [m[1], m[3]]);
    assert.deepEqual(kinds, [["allow", "allow Bash in its terminal (or it is running now)"], ["ask", "merge it"]]);
    assert.match(main, new RegExp(`/w/${name}/view">allow Bash`));
    const sessions = [...main.matchAll(/<li class="session (\w+)">/g)].map((m) => m[1]);
    assert.deepEqual(sessions.sort(), ["idle", "permission", "silent"], "the quiet one has no wait and no ask; the other idle one has an open ask in its worktree");
    assert.equal([...main.matchAll(/<a href="\/p\/plan\/">plan<\/a><\/span>/g)].length, 2, "sessions in the project's worktree are named for it, linking its board");
    assert.match(main, new RegExp(`title="${elsewhere}">${path.basename(elsewhere)}</span>`), "one outside every project goes by its folder, with the path kept as its title");
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("review threads are listed once per repo, threads on a deleted branch or doc are left out, and /t/ finds an ask's card", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-once-"));
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n" });
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "const a = 1;\n", "gone.md": "# Gone\n\nSoon.\n" });
  const linked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-once-linked-")), "other");
  repo.git("worktree", "add", "-q", "-b", "other", linked);
  rememberWorktree(home, await openRepo(repo.dir));
  rememberWorktree(home, await openRepo(linked));
  const store = await openStore(home);
  const opened = await openRepo(repo.dir);
  const entry = (await loadStack(opened, { entry: "feat/a" })).entries.find((e) => e.id === "feat/a");
  const { patch } = await branchDiff(opened, entry);
  store.createThread({ repo: opened.commonDir, entry: "feat/a", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", side: "new", startLine: 1, endLine: 1, body: "Why 1?", author: { name: "agent", kind: "agent" } });
  // A branch that merged and was deleted keeps its threads in the store.
  repo.git("branch", "-q", "merged/old", "feat/a");
  store.createThread({ repo: opened.commonDir, entry: "merged/old", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", side: "new", startLine: 1, endLine: 1, body: "Old?", author: { name: "agent", kind: "agent" } });
  repo.git("branch", "-q", "-D", "merged/old");
  const docsStore = await openDocsStore(home);
  const gone = fs.realpathSync(path.join(repo.dir, "gone.md"));
  docsStore.createThread({ file: gone, content: fs.readFileSync(gone, "utf8"), line: 3, body: "Still?", author: { name: "agent", kind: "agent" } });
  fs.rmSync(gone);
  const withdraw = registerWaiter(home, { view: "docs", scope: [repo.dir] });
  const boards = await openBoardStore(home);
  const agent = { name: "agent", kind: "agent", session: "s" };
  const { key } = boards.init({ worktree: repo.dir, feat: "plan", board: { ...emptyBoard("Plan"), items: [card(6.5, { label: "6a" })] }, author: agent });
  const ask = boards.ask(key, "6a", "patch it", agent);
  const started = await startServer({ home, port: 0, store, docsStore, boards });
  try {
    const res = await fetch(`${started.origin}/?main`);
    assert.equal(res.status, 200);
    const main = await res.text();
    assert.equal([...main.matchAll(/thread on feat\/a/g)].length, 1, "one row, not one per worktree");
    assert.doesNotMatch(main, /merged\/old/, "its branch is gone, so there's nothing to open");
    assert.doesNotMatch(main, /gone\.md/, "the doc is gone too");
    assert.equal((await fetch(`${started.origin}/t/${ask}`, { redirect: "manual" })).headers.get("location"), "/p/plan/card/6a");
  } finally {
    withdraw();
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("the progress bar fills from the left: done first, then nearest to done, with not started as the track", () => {
  const board = { ...emptyBoard("Plan"), items: [card(1, { status: "merged" }), card(2, { status: "todo" }), card(3, { status: "pr" }), card(4, { status: "doing" })] };
  assert.deepEqual([...progressBar(board).matchAll(/class="s-(\w+)"/g)].map((m) => m[1]), ["merged", "pr", "doing", "todo"]);
});

test("a board's page lists its open PRs as links, and leaves out merged ones", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-open-prs-"));
  const boards = await openBoardStore(home);
  const items = [card(1, { status: "merged", pr: 10 }), card(2, { status: "pr", pr: 11 }), card(3, { status: "doing", pr: 43, repo: "https://github.com/acme/dockerdev" })];
  boards.init({ worktree: home, feat: "plan", board: { ...emptyBoard("Plan", "https://github.com/acme/widgets"), items }, author: { name: "agent", kind: "agent", session: "s" } });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const main = await (await fetch(`${started.origin}/p/plan/?main`)).text();
    const open = /<p class="open-prs muted">Open PRs: (.*?)<\/p>/.exec(main)[1];
    assert.equal(open, '<a href="https://github.com/acme/widgets/pull/11">#11</a> <a href="https://github.com/acme/dockerdev/pull/43">dockerdev#43</a>');
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("a board with no repo of its own links its PRs into its worktree's origin", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-origin-prs-"));
  const repo = makeRepo();
  repo.git("remote", "add", "origin", "git@github.com:acme/widgets.git");
  const boards = await openBoardStore(home);
  boards.init({ worktree: repo.dir, feat: "plan", board: { ...emptyBoard("Plan"), items: [card(1, { status: "pr", pr: 27448 })] }, author: { name: "agent", kind: "agent", session: "s" } });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const main = await (await fetch(`${started.origin}/p/plan/?main`)).text();
    assert.match(main, /Open PRs: <a href="https:\/\/github\.com\/acme\/widgets\/pull\/27448">#27448<\/a>/);
    assert.match(main, /class="card[^"]*"[\s\S]*?<a href="https:\/\/github\.com\/acme\/widgets\/pull\/27448">#27448<\/a>/);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("tracing a card leaves only its chain on the kanban, while the graph keeps every card", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-trace-"));
  const boards = await openBoardStore(home);
  const items = [card(1), card(2, { deps: [1] }), card(3, { deps: [2] }), card(9)];
  boards.init({ worktree: home, feat: "plan", board: { ...emptyBoard("Plan"), items }, author: { name: "agent", kind: "agent", session: "s" } });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const main = await (await fetch(`${started.origin}/p/plan/card/2?main`)).text();
    assert.deepEqual([...main.matchAll(/<li class="card[^"]*" id="card-(\w+)"/g)].map((m) => m[1]), ["1", "2", "3"]);
    assert.equal([...main.matchAll(/<a class="node /g)].length, 4);
    assert.match(main, /<span>Not started<\/span><span class="count">3<\/span>/);
    const whole = await (await fetch(`${started.origin}/p/plan/?main`)).text();
    assert.equal([...whole.matchAll(/<li class="card/g)].length, 4, "with nothing selected, every card shows");
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("the home page lists projects first, then what waits on you grouped by project, a permission prompt's group first", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-grouped-"));
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n" });
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "const a = 1;\n" });
  fs.mkdirSync(path.join(repo.dir, ".adam", "plan"), { recursive: true });
  const spec = path.join(repo.dir, ".adam", "plan", "spec.md");
  fs.writeFileSync(spec, "# Spec\n\nShip it.\n");
  rememberWorktree(home, await openRepo(repo.dir));
  const store = await openStore(home);
  const opened = await openRepo(repo.dir);
  const entry = (await loadStack(opened, { entry: "feat/a" })).entries.find((e) => e.id === "feat/a");
  const { patch } = await branchDiff(opened, entry);
  store.createThread({ repo: opened.commonDir, entry: "feat/a", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", side: "new", startLine: 1, endLine: 1, body: "Why?", author: { name: "agent", kind: "agent" } });
  const docsStore = await openDocsStore(home);
  const real = fs.realpathSync(spec);
  docsStore.createThread({ file: real, content: fs.readFileSync(real, "utf8"), line: 3, body: "When?", author: { name: "agent", kind: "agent" } });
  const boards = await openBoardStore(home);
  const agent = { name: "agent", kind: "agent", session: "s" };
  const { key } = boards.init({ worktree: repo.dir, feat: "plan", board: { ...emptyBoard("Plan"), items: [card(1)] }, author: agent });
  boards.ask(key, "1", "merge it", agent);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "galley-grouped-elsewhere-"));
  const { key: other } = boards.init({ worktree: elsewhere, feat: "side", board: { ...emptyBoard("Side"), items: [card(1)] }, author: agent });
  boards.ask(other, "1", "log in", agent);
  recordHookEvent(home, { session_id: "stuck", hook_event_name: "PermissionRequest", cwd: elsewhere, tool_name: "Bash" }, { pid: process.pid });
  const started = await startServer({ home, port: 0, store, docsStore, boards });
  try {
    const main = await (await fetch(`${started.origin}/?main`)).text();
    assert.ok(main.indexOf("<h2>Projects</h2>") < main.indexOf("<h2>Waiting on you"), "projects come first");
    const groups = [...main.matchAll(/<div class="waiting-group"><h3><a href="\/p\/(\w+)\/">\w+<\/a> <span class="count">(\d+)<\/span><\/h3>([\s\S]*?)<\/ol><\/div>/g)].map((m) => [m[1], Number(m[2]), [...m[3].matchAll(/<span class="kind">(\w+)<\/span>/g)].map((k) => k[1])]);
    assert.deepEqual(groups, [
      ["side", 2, ["allow", "ask"]],
      ["plan", 3, ["ask", "review", "doc"]],
    ]);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

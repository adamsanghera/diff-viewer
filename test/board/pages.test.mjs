import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyBoard } from "../../lib/board/model.mjs";
import { ago, doneToday, namesOf } from "../../lib/board/pages.mjs";
import { renderBoard } from "../../lib/board/render.mjs";
import { openBoardStore } from "../../lib/board/store.mjs";
import { registerWaiter } from "../../lib/registry.mjs";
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

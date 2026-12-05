import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addCard } from "../../lib/board/model.mjs";
import { openBoardStore, projectKey } from "../../lib/board/store.mjs";

const OWNER = { name: "agent s1", kind: "agent", session: "s1" };
const OTHER = { name: "agent s2", kind: "agent", session: "s2" };

async function fresh() {
  const store = await openBoardStore(fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-")));
  const project = store.init({ worktree: "/w/repo", feat: "plan", author: OWNER });
  return { store, key: project.key };
}

test("init starts an empty board owned by its session, once", async () => {
  const { store, key } = await fresh();
  assert.equal(key, projectKey("/w/repo", "plan"));
  assert.deepEqual(store.project(key).owner, "s1");
  assert.deepEqual([store.latest(key).seq, store.latest(key).board.items], [1, []]);
  assert.throws(() => store.init({ worktree: "/w/repo", feat: "plan", author: OWNER }), /already has a board/);
  assert.deepEqual(store.projects({ worktree: "/w/repo" }).map((p) => p.feat), ["plan"]);
  assert.deepEqual(store.projects({ worktree: "/elsewhere" }), []);
});

test("every write is a revision, read back in order", async () => {
  const { store, key } = await fresh();
  const two = addCard(store.latest(key).board, { title: "First" });
  assert.equal(store.write(key, two, OWNER), 2);
  assert.equal(store.write(key, addCard(two, { title: "Second" }), OWNER), 3);
  assert.deepEqual(store.history(key).map((r) => [r.seq, r.board.items.length]), [[1, 0], [2, 1], [3, 2]]);
  assert.throws(() => store.write(key, store.latest(key).board, OWNER), /leaves the board as it was/);
  assert.throws(() => store.write(key, { ...two, items: [{ id: 1, title: "x", status: "nope", deps: [] }] }, OWNER), /status nope/);
  assert.equal(store.latest(key).seq, 3, "refused writes store nothing");
});

test("only the owner writes, until another session takes the board over", async () => {
  const { store, key } = await fresh();
  const board = addCard(store.latest(key).board, { title: "First" });
  assert.throws(() => store.write(key, board, OTHER), /Session s1 owns this board/);
  store.takeOver(key, OTHER);
  assert.equal(store.write(key, board, OTHER), 2);
  assert.throws(() => store.write(key, addCard(board, { title: "Late" }), OWNER), /Session s2 owns this board/);
  assert.throws(() => store.takeOver(key, { name: "agent", kind: "agent", session: null }), /needs a session id/);
});

test("an ask pins to a card, waits on the human, and done answers and resolves it in one write", async () => {
  const { store, key } = await fresh();
  store.write(key, addCard(store.latest(key).board, { title: "Merge it", label: "m" }), OWNER);
  assert.throws(() => store.ask(key, "m", "merge #816", OTHER), /Session s1 owns this board/);
  assert.throws(() => store.ask(key, "zz", "merge", OWNER), /No card zz/);
  const id = store.ask(key, "m", "merge #816 once CI is green", OWNER);
  const cursor = store.cursor(key);
  assert.deepEqual(store.asks(key, { open: true }).map((a) => [a.id, a.card, a.action, a.waitingOn, a.answer]), [[id, "m", "merge #816 once CI is green", "human", null]]);
  assert.deepEqual(store.answeredSince(key, cursor), []);
  assert.throws(() => store.done(id, OWNER), /Only the human/);
  store.done(id, { name: "adam", kind: "human" }, "merged, CI was green");
  assert.deepEqual(store.asks(key, { open: true }), []);
  const [answered] = store.answeredSince(key, cursor);
  assert.deepEqual([answered.id, answered.status, answered.answer], [id, "resolved", "merged, CI was green"]);
});

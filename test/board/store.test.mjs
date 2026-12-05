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

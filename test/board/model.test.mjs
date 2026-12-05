import { test } from "node:test";
import assert from "node:assert/strict";
import { addCard, BoardError, cardChanges, emptyBoard, findCard, githubRepoUrl, prUrl, updateCard, validate } from "../../lib/board/model.mjs";

const card = (id, deps = [], extra = {}) => ({ id, title: `Card ${id}`, status: "todo", deps, ...extra });
const boardOf = (...items) => ({ ...emptyBoard("Plan"), items });
const refused = (board, pattern) => assert.throws(() => validate(board), (err) => err instanceof BoardError && pattern.test(err.message));

test("an empty board and a one-card board hold together", () => {
  assert.ok(validate(emptyBoard("Plan")));
  assert.ok(validate(boardOf(card(1))));
});

test("validate names what doesn't hold together", () => {
  refused({ ...emptyBoard("Plan"), title: " " }, /needs a title/);
  refused({ ...emptyBoard("Plan"), statuses: [] }, /at least one status/);
  refused(boardOf(card(1), card(1)), /share the id 1/);
  refused(boardOf(card(1), card(2, [], { label: "1" })), /both called 1/);
  refused(boardOf(card(1, [9])), /waits on 9, which is not on the board/);
  refused(boardOf(card(1, [], { status: "shipped" })), /status shipped is not one of/);
  refused(boardOf(card(1, [], { phase: "p1" })), /phase p1 is not one of the board's \(it has none\)/);
  refused({ ...boardOf(), phases: [{ id: "p1", label: "One", color: "blue" }] }, /color must look like/);
});

test("a card waiting on itself, or two waiting on each other, is a circle", () => {
  refused(boardOf(card(1, [1])), /circle: 1 → 1/);
  refused(boardOf(card(1, [3]), card(2, [1]), card(3, [2])), /circle: 1 → 3 → 2 → 1/);
});

test("cards are found by label first, then by id", () => {
  const board = boardOf(card(6.5, [], { label: "6a" }), card(7));
  assert.equal(findCard(board, "6a").id, 6.5);
  assert.equal(findCard(board, "6.5").id, 6.5);
  assert.equal(findCard(board, 7).id, 7);
  assert.throws(() => findCard(board, "8"), /No card 8 on this board. It has: 6a, 7/);
});

test("a new card takes the next whole number after the highest, and its deps by name", () => {
  const board = addCard(boardOf(card(6.5, [], { label: "6a" }), card(2)), { title: "Next", deps: ["6a"] });
  assert.deepEqual(board.items.at(-1), { id: 7, title: "Next", status: "todo", deps: [6.5] });
  assert.equal(addCard(emptyBoard("Plan"), { title: "First" }).items[0].id, 1);
});

test("updateCard changes a copy, and null removes a field", () => {
  const before = boardOf(card(1, [], { note: "old" }), card(2));
  const after = updateCard(before, "2", { status: "doing", deps: ["1"] });
  assert.deepEqual(after.items[1], { id: 2, title: "Card 2", status: "doing", deps: [1] });
  assert.equal(before.items[1].status, "todo", "the original is untouched");
  assert.equal("note" in updateCard(before, "1", { note: null }).items[0], false);
});

test("cardChanges says how one card moved between revisions", () => {
  const one = boardOf(card(1));
  const two = updateCard(one, "1", { status: "pr", pr: 12 });
  assert.deepEqual(cardChanges(null, one, 1), ["added"]);
  assert.deepEqual(cardChanges(one, two, 1), ['status "todo" → "pr"', "pr unset → 12"]);
  assert.deepEqual(cardChanges(two, boardOf(), 1), ["removed"]);
  assert.deepEqual(cardChanges(one, one, 1), []);
});

test("ids that read as numbers count when numbering a new card, and a label can't be another card's id", () => {
  const imported = boardOf(card("1"), card("2"));
  assert.equal(addCard(imported, { title: "Third" }).items.at(-1).id, 3);
  assert.ok(validate(addCard(imported, { title: "Third" })));
  refused(boardOf(card(3, [], { label: "x" }), card(8, [], { label: "3" })), /Card 8's label 3 is card 3's id/);
  assert.ok(validate(boardOf(card(6.5, [], { label: "6a" }))), "a card's label may differ from its own id");
});

test("a git remote reads as its GitHub repo, and a card's PR links into its own repo or the board's", () => {
  assert.equal(githubRepoUrl("git@github.com:adamsanghera/galley.git"), "https://github.com/adamsanghera/galley");
  assert.equal(githubRepoUrl("https://github.com/acme/widgets.git\n"), "https://github.com/acme/widgets");
  assert.equal(githubRepoUrl("https://github.com/acme/widgets"), "https://github.com/acme/widgets");
  assert.equal(githubRepoUrl("git@gitlab.com:acme/widgets.git"), null);
  const board = { ...emptyBoard("Plan", "https://github.com/acme/widgets"), items: [card(1, [], { pr: 12 }), card(2, [], { pr: 3, repo: "https://github.com/acme/other" }), card(3)] };
  assert.deepEqual(board.items.map((i) => prUrl(board, i)), ["https://github.com/acme/widgets/pull/12", "https://github.com/acme/other/pull/3", null]);
  refused({ ...board, repo: "javascript:alert(1)" }, /repo must be a repo's https URL/);
});

test("a card with a field it can't have is refused, with a hint for a by-hand step written as op: true", () => {
  refused(boardOf(card(1, [], { op: true })), /Card 1 has "op", which a card can't have: .*A step done by hand is kind: "op"\./);
  refused(boardOf(card(1, [], { stauts: "todo" })), /Card 1 has "stauts"/);
});

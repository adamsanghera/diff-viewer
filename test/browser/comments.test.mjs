import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../../lib/server.mjs";
import { openStore } from "../../lib/store.mjs";
import { ensureVendorBundle } from "../../lib/vendor.mjs";
import { chromeMissing, sharedChrome } from "../helpers/browser.mjs";
import { makeRepo } from "../helpers/repo.mjs";

const chrome = sharedChrome();
const servers = [];
after(() => Promise.all(servers.map(({ server }) => new Promise((resolve) => server.close(resolve)))));
const options = { skip: chromeMissing };

/** Writes a description file outside any repo and returns its path. */
function descriptionFile(text) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-desc-")), "description.md");
  fs.writeFileSync(file, text);
  return file;
}

const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `const v${i} = ${i};`).join("\n") + "\n";

/** feat/a <- feat/b, where b changes line 11 of app.js and adds util.js; the viewer has a store of its own. */
async function openViewer({ width = 1700 } = {}) {
  const repo = makeRepo();
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": lines(30) });
  repo.git("checkout", "-q", "-b", "feat/b");
  repo.commit("b", { "src/app.js": lines(30, { 10: "const v10 = compute(10);" }), "src/util.js": "export const compute = (x) => x * 2;\n" });
  await ensureVendorBundle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-browser-"));
  const started = await startServer({ dir: repo.dir, port: 0, store: await openStore(home) });
  servers.push(started);
  const page = await (await chrome()).open(`${started.url}view`, { width, height: 950 });
  await page.waitFor(() => document.querySelector(".file-diff > *")?.shadowRoot?.querySelector("[data-line]"), { what: "a rendered diff" });
  return { repo, home, page, started };
}

/** Clicks a line number in the first file's new side, as a person would. */
async function clickLineNumber(page, line) {
  const point = await page.eval((n) => {
    const shadow = document.querySelector(".file-diff > *").shadowRoot;
    const cell = shadow.querySelector(`code[data-additions] [data-column-number="${n}"]`) ?? shadow.querySelector(`code[data-unified] [data-column-number="${n}"]`);
    const r = cell.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, line);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
}

// CDP's modifier bits.
const SHIFT = 8;
const COMMAND = 4;

/** Types `text` into the focused box and presses a key: ⌘Enter, which submits, unless told otherwise. */
async function typeAndPress(page, text, key = "Enter", modifiers = COMMAND) {
  await page.send("Input.insertText", { text });
  // A key-down types its `text` unless the page prevents it, as a real Enter types a line break.
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: 13, modifiers, text: key === "Enter" ? "\r" : undefined });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: 13, modifiers });
}

const railCards = () => [...document.querySelectorAll("#rail .thread")].map((c) => ({ id: Number(c.dataset.thread), status: c.dataset.status, text: c.innerText }));
const markedRows = () => [...document.querySelector(".file-diff > *").shadowRoot.querySelectorAll("[data-dv-comment]")].map((r) => `${r.dataset.line}:${r.dataset.dvComment}`);

async function commentOnLine11(page, text = "Why double it here?") {
  await clickLineNumber(page, 11);
  await page.waitFor(() => !document.querySelector("#composer").hidden, { what: "the composer" });
  await typeAndPress(page, text);
  await page.waitFor(() => document.querySelectorAll("#rail .thread").length === 1, { what: "a card in the rail" });
}

async function openCard(page) {
  await page.eval(() => document.querySelector("#rail .thread").click());
  await page.waitFor(() => document.querySelector("#rail .thread.expanded textarea.reply"), { what: "the card to open" });
}

test("a comment can sit on an unmodified line, and the line is expanded again on return", options, async () => {
  const { page, started } = await openViewer();
  const fetches = () => page.eval(() => performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/file")).length);
  const newSide = () => page.eval(() => [...document.querySelector(".file-diff > *").shadowRoot.querySelectorAll("code[data-additions] [data-column-number]")].map((c) => Number(c.dataset.columnNumber)));
  assert.equal(await fetches(), 2, "both sides load so highlighting sees the whole file");
  assert.equal((await newSide())[0], 8, "b's hunk starts three lines above its change at line 11");

  await page.eval(() => document.querySelector(".file-diff > *").shadowRoot.querySelector("[data-separator-first] [data-expand-button]").click());
  await page.waitFor(() => document.querySelector(".file-diff > *").shadowRoot.querySelector('code[data-additions] [data-column-number="1"]'), { what: "line 1, expanded" });
  assert.equal(await fetches(), 2, "expanding uses the sides already loaded");

  await clickLineNumber(page, 2);
  await page.waitFor(() => !document.querySelector("#composer").hidden, { what: "the composer" });
  assert.match(await page.eval(() => document.querySelector("#composer-text").getAttribute("aria-label")), /app\.js:2/);
  await typeAndPress(page, "Why is this still here?");
  await page.waitFor(() => document.querySelector("#rail .thread"), { what: "a card in the rail" });
  assert.deepEqual(await page.eval(markedRows), ["2:open"]);
  const offset = await page.eval(() => {
    const row = document.querySelector(".file-diff > *").shadowRoot.querySelector('code[data-additions] [data-line="2"]');
    return Math.abs(document.querySelector("#rail .thread").getBoundingClientRect().top - row.getBoundingClientRect().top);
  });
  assert.ok(offset < 4, `the card sits ${offset}px from its line`);
  assert.equal(await fetches(), 2, "the file was already loaded");

  await page.goto(`${started.url}view`);
  await page.waitFor(
    () => {
      const shadow = document.querySelector(".file-diff > *")?.shadowRoot;
      const row = shadow?.querySelector('code[data-additions] [data-line="2"]');
      const card = document.querySelector("#rail .thread");
      return row && card && Math.abs(card.getBoundingClientRect().top - row.getBoundingClientRect().top) < 8;
    },
    { what: "line 2 expanded again, with its card", timeout: 8000 },
  );
  assert.match(await page.eval(() => document.querySelector("#rail .thread").innerText), /Why is this still here\?/);
  assert.deepEqual(page.errors, []);
});

test("clicking a line number and pressing Enter leaves a comment beside the line", options, async () => {
  const { page } = await openViewer();
  await commentOnLine11(page);
  assert.match(await page.eval(() => document.querySelector("#composer-text").getAttribute("aria-label")), /app\.js:11/);
  const [card] = await page.eval(railCards);
  assert.match(card.text, /Why double it here\?/);
  assert.deepEqual(await page.eval(markedRows), ["11:open"]);
  const offset = await page.eval(() => {
    const row = document.querySelector(".file-diff > *").shadowRoot.querySelector('code[data-additions] [data-line="11"]');
    return Math.abs(document.querySelector("#rail .thread").getBoundingClientRect().top - row.getBoundingClientRect().top);
  });
  assert.ok(offset < 4, `the card sits ${offset}px from its line`);
  await page.waitFor(() => document.querySelector('.stack-row[data-branch="feat/b"] .unresolved[data-waiting-on="agent"]')?.textContent === "1", { what: "the stack's comment badge" });
  const replyBox = () => page.eval(() => document.querySelector("#rail textarea.reply") !== null);
  assert.equal(await replyBox(), false, "the new card stays closed, with no reply box");
  await openCard(page);
  await page.eval(() => document.querySelector("#rail textarea.reply").focus());
  await typeAndPress(page, "Never mind.");
  await page.waitFor(() => document.querySelector("#rail .thread")?.innerText.includes("Never mind."), { what: "the reply" });
  assert.equal(await replyBox(), false, "a sent reply closes the card too");
  assert.deepEqual(page.errors, []);
});

test("the lines under the pointer, and the lines being selected, are tinted until the composer closes", options, async () => {
  const { page } = await openViewer();
  const centerOf = (n) =>
    page.eval((line) => {
      const shadow = document.querySelector(".file-diff > *").shadowRoot;
      const r = (shadow.querySelector(`code[data-additions] [data-column-number="${line}"]`) ?? shadow.querySelector(`code[data-unified] [data-column-number="${line}"]`)).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, n);
  const tinted = (attribute) =>
    page.eval((attr) => {
      const rows = [...document.querySelector(".file-diff > *").shadowRoot.querySelectorAll(`code[data-additions] [data-line][${attr}]`)];
      return rows.map((row) => `${row.dataset.line}:${getComputedStyle(row).backgroundImage.startsWith("linear-gradient(rgba(0, 0, 0, 0)") ? "clear" : "tinted"}`);
    }, attribute);

  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await centerOf(13)) });
  await page.waitFor(() => document.querySelector(".file-diff > *").shadowRoot.querySelector("[data-line][data-hovered]"), { what: "a hovered row" });
  assert.deepEqual(await tinted("data-hovered"), ["13:tinted"]);

  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await centerOf(9)) });
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...(await centerOf(9)), button: "left", buttons: 1, clickCount: 1 });
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await centerOf(11)), button: "left", buttons: 1 });
  await page.waitFor(() => document.querySelector(".file-diff > *").shadowRoot.querySelectorAll("code[data-additions] [data-line][data-selected-line]").length === 3, {
    what: "three rows selected mid-drag",
  });
  assert.deepEqual(await tinted("data-selected-line"), ["9:tinted", "10:tinted", "11:tinted"]);
  const otherSide = await page.eval(() =>
    [...document.querySelector(".file-diff > *").shadowRoot.querySelectorAll("code[data-deletions] [data-line][data-selected-line]")].map((row) => {
      const style = getComputedStyle(row);
      return style.backgroundImage.startsWith("linear-gradient(rgba(0, 0, 0, 0)") && style.boxShadow === "none";
    }),
  );
  assert.ok(otherSide.length > 0, "Pierre marks the old side's rows of a split diff too");
  assert.ok(
    otherSide.every(Boolean),
    "but only the side being selected is tinted",
  );

  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...(await centerOf(11)), button: "left", clickCount: 1 });
  await page.waitFor(() => !document.querySelector("#composer").hidden, { what: "the composer" });
  assert.match(await page.eval(() => document.querySelector("#composer-text").getAttribute("aria-label")), /app\.js:9-11/);
  assert.equal((await tinted("data-selected-line")).length, 3, "the selection stays while the composer is open");
  await page.eval(() => document.querySelector("#composer-cancel").click());
  assert.deepEqual(await tinted("data-selected-line"), []);
});

test("a suggested card's buttons stay inside the card", options, async () => {
  const { page, home } = await openViewer();
  await commentOnLine11(page);
  const [{ id }] = await page.eval(railCards);
  const agentStore = await openStore(home);
  agentStore.setStatus(id, "suggested", { name: "agent", kind: "agent" }, "Left the check in place.");
  agentStore.close();
  await page.waitFor(() => document.querySelector("#rail .thread")?.innerText.includes("Agent suggests resolving"), { what: "the suggestion" });
  await openCard(page);
  const placed = await page.eval(() => {
    const card = document.querySelector("#rail .thread.expanded");
    const cardBox = card.getBoundingClientRect();
    return [...card.querySelectorAll(".thread-actions .btn")].map((button) => {
      const box = button.getBoundingClientRect();
      return { label: button.textContent.trim(), left: box.left, right: box.right, bottom: box.bottom, cardLeft: cardBox.left, cardRight: cardBox.right, cardBottom: cardBox.bottom };
    });
  });
  assert.ok(placed.some((b) => b.label === "Reopen"), "a suggestion offers Reopen, the row that overflows");
  for (const button of placed) {
    assert.ok(button.left >= button.cardLeft - 1, `${button.label} starts outside the card`);
    assert.ok(button.right <= button.cardRight + 1, `${button.label} ends outside the card`);
    assert.ok(button.bottom <= button.cardBottom + 1, `${button.label} extends below the card`);
  }
});

test("clicking a margin card stacked far below its line keeps it under the pointer, and scrolls its line level with it", options, async () => {
  const repo = makeRepo();
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": lines(200) });
  await ensureVendorBundle();
  const started = await startServer({ dir: repo.dir, port: 0, store: await openStore(fs.mkdtempSync(path.join(os.tmpdir(), "galley-stack-"))) });
  servers.push(started);
  const origin = started.url.replace(/\/$/, "");
  const { sha } = await (await fetch(`${started.url}api/diff?branch=feat%2Fa`)).json();
  const body = "A comment long enough to fill the three lines a closed card shows, so that cards on neighbouring lines stack well below them.";
  for (let line = 100; line < 110; line++) {
    await fetch(`${origin}/api/comments`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ branch: "feat/a", sha, kind: "lines", path: "src/app.js", side: "new", startLine: line, endLine: line, body }),
    });
  }
  const page = await (await chrome()).open(`${started.url}view`, { width: 1700, height: 950 });
  await page.waitFor(() => document.querySelectorAll("#rail .thread").length === 10 && document.querySelector(".file-diff > *")?.shadowRoot?.querySelector('[data-column-number="109"]'), {
    what: "ten cards beside the diff",
  });
  const last = () =>
    page.eval(() => {
      const card = document.querySelector("#rail .thread:last-of-type");
      const row = document.querySelector(".file-diff > *").shadowRoot.querySelector('[data-column-number="109"]');
      return { card: card.getBoundingClientRect().top, line: row.getBoundingClientRect().top, expanded: card.classList.contains("expanded") };
    });
  await page.eval(() => window.scrollTo(0, document.querySelector("#rail .thread:last-of-type").getBoundingClientRect().top + scrollY - 700));
  const before = await last();
  assert.ok(before.card - before.line > 700, `the last card starts well below its line: ${JSON.stringify(before)}`);

  await page.eval(() => document.querySelector("#rail .thread:last-of-type .message-body").click());
  const after = await last();
  assert.equal(after.expanded, true);
  assert.ok(Math.abs(after.card - before.card) <= 1, `the card stays where it was clicked: ${JSON.stringify({ before, after })}`);
  assert.ok(Math.abs(after.card - after.line) <= 1, `its line comes level with it: ${JSON.stringify(after)}`);
  assert.deepEqual(page.errors, []);
});

test("an agent's reply shows up live, and one click on a closed card's Resolve clears the line", options, async () => {
  const { page, home } = await openViewer();
  await commentOnLine11(page);
  const [{ id }] = await page.eval(railCards);
  const agentStore = await openStore(home);
  agentStore.reply(id, "To reuse compute().", { name: "agent", kind: "agent" });
  agentStore.close();
  await page.waitFor(() => document.querySelector("#rail .thread")?.innerText.includes("To reuse compute()"), { what: "the agent's reply" });
  assert.deepEqual(await page.eval(markedRows), ["11:turn"]);
  await openCard(page);
  await page.eval(() => document.querySelector("#rail textarea.reply").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  assert.equal(await page.eval(() => document.querySelector("#rail .thread.expanded")), null, "Escape closes the card");
  const diffWidth = () => page.eval(() => document.querySelector("#diffs").clientWidth);
  const width = await diffWidth();
  await page.eval(() => document.querySelector('#rail .thread-head [data-action="resolved"]').click());
  await page.waitFor(() => !document.querySelector("#rail .thread"), { what: "the card to go" });
  assert.deepEqual(await page.eval(markedRows), []);
  assert.equal(await page.eval(() => document.documentElement.classList.contains("rail-docked")), true, "the margin stays after its last thread");
  assert.equal(await diffWidth(), width, "so the diff does not reflow");
  assert.match(await page.eval(() => document.querySelector("#rail-head").textContent), /0 unresolved/);

  await page.eval(() => document.querySelector('.stack-row[data-branch="feat/a"]').click());
  await page.waitFor(() => !document.documentElement.classList.contains("rail-docked"), { what: "a branch with no threads to show no margin" });
});

test("the file list badges a file's threads by whose turn they are, and a folded folder sums its files'", options, async () => {
  const { page, home } = await openViewer();
  const badges = () =>
    page.eval(() => [...document.querySelectorAll("#tree .unresolved")].filter((b) => b.checkVisibility()).map((b) => `${b.parentElement.querySelector(".file-name, .name").textContent} ${b.dataset.waitingOn} ${b.textContent}`));
  await commentOnLine11(page);
  await page.waitFor(() => document.querySelector("#tree .unresolved"), { what: "a badge" });
  assert.deepEqual(await badges(), ["app.js agent 1"]);

  const [{ id }] = await page.eval(railCards);
  const agentStore = await openStore(home);
  agentStore.reply(id, "To reuse compute().", { name: "agent", kind: "agent" });
  agentStore.close();
  await page.waitFor(() => document.querySelector("#tree .unresolved")?.dataset.waitingOn === "human", { what: "app.js to turn to the human" });

  await page.eval(() => document.querySelector('#tree .dir-label[data-dir="src"]').click());
  assert.deepEqual(await badges(), ["src human 1"], "a folded folder sums its files'");
  await page.eval(() => document.querySelector('#tree .dir-label[data-dir="src"]').click());

  await page.eval(() => document.querySelector('#rail .thread-head [data-action="resolved"]').click());
  await page.waitFor(() => !document.querySelector("#tree .unresolved"), { what: "the resolved thread's badge to clear" });
});

test("a thread on a file the branch then renames still badges the file", options, async () => {
  const { page, repo } = await openViewer();
  await commentOnLine11(page);
  await page.waitFor(() => document.querySelector("#live").dataset.state === "on");
  const content = fs.readFileSync(path.join(repo.dir, "src/app.js"), "utf8");
  repo.commit("rename", { "src/app.js": null, "src/main.js": content });
  await page.waitFor(() => document.querySelector("#version")?.textContent === "v2", { timeout: 10000, what: "v2" });
  await page.waitFor(() => document.querySelector("#tree .file .unresolved")?.parentElement.querySelector(".file-name").textContent === "main.js", { timeout: 10000, what: "main.js's badge" });
});

test("a closed card deletes in two clicks from its ⋯ menu, which a click elsewhere closes", options, async () => {
  const { page } = await openViewer();
  await commentOnLine11(page);
  const menu = () =>
    page.eval(() => {
      const card = document.querySelector("#rail .thread");
      const box = card.querySelector(".thread-menu");
      const r = box.getBoundingClientRect();
      return { shown: !box.hidden, expanded: card.classList.contains("expanded"), onTop: !box.hidden && document.elementFromPoint(r.left + 8, r.bottom - 6)?.closest(".thread-menu") === box };
    });
  const offCenter = await page.eval(() => {
    const button = document.querySelector('#rail [data-action="thread-menu"]').getBoundingClientRect();
    const dots = document.querySelector("#rail .thread-more-btn path").getBoundingClientRect();
    return [dots.left + dots.width / 2 - (button.left + button.width / 2), dots.top + dots.height / 2 - (button.top + button.height / 2)].map((d) => Math.round(d) + 0);
  });
  assert.deepEqual(offCenter, [0, 0], "the dots sit in the middle of their button");
  await page.eval(() => document.querySelector('#rail [data-action="thread-menu"]').click());
  assert.deepEqual(await menu(), { shown: true, expanded: false, onTop: true }, "the menu opens over the page without opening the card");
  await page.eval(() => document.querySelector("main").click());
  assert.equal((await menu()).shown, false, "a click elsewhere closes it");

  await page.eval(() => document.querySelector('#rail [data-action="thread-menu"]').click());
  await page.eval(() => document.querySelector('#rail .thread-menu [data-action="delete-thread"]').click());
  await page.waitFor(() => !document.querySelector("#rail .thread"), { what: "the thread to go" });
  assert.deepEqual(await page.eval(markedRows), []);
  assert.deepEqual(page.errors, []);
});

test("with Add to batch chosen from the button's chevron, ⌘Enter only adds to the batch, which stays hidden from agents until Send batch at the top right", options, async () => {
  const { page, home, started } = await openViewer();
  const agent = await openStore(home);
  const waiting = () => agent.waitingOnAgent({ repo: started.repo.commonDir }).length;
  await clickLineNumber(page, 11);
  await page.waitFor(() => !document.querySelector("#composer").hidden);
  assert.equal(await page.eval(() => document.querySelector("#composer-submit").textContent), "Comment");
  await page.eval(() => document.querySelector("#composer [data-batch-menu]").click());
  assert.equal(await page.eval(() => document.querySelector("#composer .split-menu").hidden), false, "the chevron opens the menu");
  await page.eval(() => document.querySelector('#composer [data-batch-choice="on"]').click());
  assert.equal(await page.eval(() => document.querySelector("#composer .split-menu").hidden), true, "a choice closes it");
  assert.equal(await page.eval(() => document.querySelector("#composer-submit").textContent), "Add to batch", "the button says what ⌘Enter now does");
  assert.equal(await page.eval(() => document.querySelector("#composer").hidden), false, "choosing submits nothing");
  assert.equal(await page.eval(() => localStorage.getItem("galley.batch")), "on", "the choice is kept");
  await page.eval(() => document.querySelector("#composer-text").focus());
  await typeAndPress(page, "Held back", "Enter", 0);
  assert.equal(await page.eval(() => document.querySelector("#composer").hidden), false, "Enter is a new line, not a submit");
  await typeAndPress(page, "and", "Enter", SHIFT);
  assert.equal(await page.eval(() => document.querySelector("#composer").hidden), false, "Shift+Enter is a new line too");
  assert.equal(await page.eval(() => document.querySelector("#composer-text").value), "Held back\nand\n");
  await typeAndPress(page, "on two lines", "Enter", COMMAND);
  await page.waitFor(() => !document.querySelector("#batch").hidden, { what: "the batch bar" });
  assert.equal(await page.eval(() => document.querySelector("#rail .thread").dataset.pending), "true");
  assert.equal(waiting(), 0, "⌘Enter added it to the batch and sent nothing");
  assert.equal(await page.eval(() => document.querySelector("#batch").closest(".actions") !== null), true, "the batch's buttons sit at the top right");
  await openCard(page);
  assert.equal(await page.eval(() => document.querySelector("#rail .thread [data-submit]").textContent), "Add to batch", "the card's reply button shows the same choice");

  await page.eval(() => document.querySelector("#batch-send").click());
  await page.waitFor(() => document.querySelector("#batch").hidden, { what: "the batch to send" });
  assert.equal(waiting(), 1);

  await clickLineNumber(page, 13);
  await page.waitFor(() => !document.querySelector("#composer").hidden);
  assert.equal(await page.eval(() => document.querySelector("#composer-submit").textContent), "Add to batch", "the choice is sticky");
  await page.eval(() => document.querySelector("#composer [data-batch-menu]").click());
  await page.eval(() => document.querySelector('#composer [data-batch-choice="off"]').click());
  assert.equal(await page.eval(() => document.querySelector("#composer-submit").textContent), "Comment");
  await page.eval(() => document.querySelector("#composer-text").focus());
  await typeAndPress(page, "Right away", "Enter");
  await page.waitFor(() => document.querySelectorAll("#rail .thread").length === 2, { what: "the second card" });
  assert.equal(waiting(), 2, "with Comment chosen, ⌘Enter sends at once");
  assert.equal(await page.eval(() => document.querySelector("#batch").hidden), true);
  agent.close();
});

test("i moves threads inline under their lines, and back", options, async () => {
  const { page } = await openViewer();
  await commentOnLine11(page);
  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true })));
  await page.waitFor(() => document.querySelector(".inline-thread .thread"), { what: "an inline card" });
  assert.equal(await page.eval(() => document.documentElement.classList.contains("rail-docked")), false);
  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true })));
  await page.waitFor(() => document.querySelectorAll("#rail .thread").length === 1 && !document.querySelector(".inline-thread"), { what: "the card back in the rail" });
});

test("the first comment's margin narrows the diff from split to unified, and the commented line stays where it was on screen", options, async () => {
  const repo = makeRepo();
  repo.commit("base", { "src/app.js": lines(200) });
  repo.git("checkout", "-q", "-b", "feat/a");
  const edits = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i * 5, `const v${i * 5} = changed(${i});`]));
  repo.commit("a", { "src/app.js": lines(200, edits) });
  await ensureVendorBundle();
  const started = await startServer({ dir: repo.dir, port: 0, store: await openStore(fs.mkdtempSync(path.join(os.tmpdir(), "galley-hold-"))) });
  servers.push(started);
  // 1500px wide: the diff pane is about 1150px without the margin (split under Auto) and 836px beside it (unified).
  const page = await (await chrome()).open(`${started.url}view`, { width: 1500, height: 950 });
  const diffTypeIs = (type) => document.querySelector(".file-diff > *")?.shadowRoot?.querySelector("[data-diff-type]")?.dataset.diffType === type;
  await page.waitFor(diffTypeIs, { what: "a split diff" }, "split");
  const lineTop = () =>
    page.eval(() => {
      const shadow = document.querySelector(".file-diff > *").shadowRoot;
      const row = shadow.querySelector('code[data-additions] [data-line="151"]') ?? [...shadow.querySelectorAll("code[data-unified] [data-line='151']")].find((r) => r.dataset.lineType !== "change-deletion");
      return row.getBoundingClientRect().top;
    });
  await page.eval(() => {
    const row = document.querySelector(".file-diff > *").shadowRoot.querySelector('code[data-additions] [data-line="151"]');
    scrollBy(0, row.getBoundingClientRect().top - 500);
  });
  const before = await lineTop();
  await clickLineNumber(page, 151);
  await page.waitFor(() => !document.querySelector("#composer").hidden, { what: "the composer" });
  await typeAndPress(page, "Hold still");
  await page.waitFor(diffTypeIs, { what: "the margin to narrow the diff to one column" }, "single");
  await page.eval(() => new Promise((resolve) => setTimeout(resolve, 600)));
  const after = await lineTop();
  assert.ok(Math.abs(after - before) <= 1, `line 151 stays put: ${JSON.stringify({ before, after })}`);

  // A new card stays closed; opening it makes its line the one held from here on.
  await openCard(page);
  await page.eval(() => new Promise((resolve) => setTimeout(resolve, 600)));
  const opened = await lineTop();
  for (const key of ["s", "f"]) await page.eval((k) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })), key);
  await page.waitFor(diffTypeIs, { what: "hiding the sidebar to widen the diff to split again" }, "split");
  await page.eval(() => new Promise((resolve) => setTimeout(resolve, 600)));
  const widened = await lineTop();
  assert.ok(Math.abs(widened - opened) <= 1, `and stays put when the sidebar goes: ${JSON.stringify({ opened, widened })}`);
  assert.deepEqual(page.errors, []);
});

test("c shows the margin before any comment and hides it, the choice is kept, and opening a thread brings it back", options, async () => {
  const { page } = await openViewer();
  const press = (key) => page.eval((k) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })), key);
  const margin = () =>
    page.eval(() => ({ docked: document.documentElement.classList.contains("rail-docked"), pressed: document.querySelector("#comments-btn").getAttribute("aria-pressed") }));
  await page.waitFor(() => !document.querySelector("#comments-btn").hidden, { what: "the comments button" });
  assert.deepEqual(await margin(), { docked: false, pressed: "false" });
  await press("c");
  assert.deepEqual(await margin(), { docked: true, pressed: "true" }, "c shows an empty margin");
  assert.match(await page.eval(() => document.querySelector("#rail-head").textContent), /0 unresolved/);

  await commentOnLine11(page);
  await press("c");
  assert.deepEqual(await margin(), { docked: false, pressed: "false" }, "c hides it, thread and all");
  assert.equal(await page.eval(() => document.querySelector("#rail-head").hidden), true, "and its header in the bar");
  await page.goto(await page.eval(() => location.href));
  await page.waitFor(() => document.querySelector(".file-diff > *")?.shadowRoot?.querySelector("[data-dv-comment]"), { what: "the reloaded page's marked line" });
  assert.deepEqual(await margin(), { docked: false, pressed: "false" }, "and it stays hidden after a reload");

  await clickLineNumber(page, 11);
  await page.waitFor(() => document.documentElement.classList.contains("rail-docked"), { what: "opening the thread to bring the margin back" });
  assert.equal(await page.eval(() => document.querySelector("#rail .thread.expanded") !== null), true);
  assert.deepEqual(page.errors, []);
});

test("the subbar puts the stack and files toggles over the sidebar and the comments toggle over the margin", options, async () => {
  const { page } = await openViewer();
  await commentOnLine11(page);
  const edges = await page.eval(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON();
    return { stack: box("#toggle-stack"), files: box("#toggle-files"), sidebar: box("#sidebar"), comments: box("#comments-btn"), rail: box("#rail"), subbar: box(".subbar"), topbar: box(".topbar") };
  });
  assert.equal(edges.subbar.top, edges.topbar.bottom, "the subbar sits right under the top bar");
  for (const key of ["stack", "files"]) assert.ok(edges[key].right <= edges.sidebar.right, `${key} sits over the sidebar`);
  assert.ok(Math.abs(edges.comments.right - edges.rail.right) <= 1, `the comments toggle ends where the margin does: ${JSON.stringify([edges.comments.right, edges.rail.right])}`);
  const head = await page.eval(() => ({ inBar: document.querySelector(".subbar #rail-head:not([hidden])") !== null, text: document.querySelector("#rail-head").textContent, inRail: document.querySelector("#rail .seg") !== null }));
  assert.deepEqual(head, { inBar: true, text: "1 unresolvedBeside codeList", inRail: false }, "the margin's count and switch sit in the bar, not atop the margin");
});

test("the rail's switch shows which of Beside code and List is on, and moves between them", options, async () => {
  const { page } = await openViewer();
  await commentOnLine11(page);
  const mode = () =>
    page.eval(() => ({
      listing: document.querySelector("#rail").classList.contains("listing"),
      pressed: [...document.querySelectorAll('#rail-head [data-action="rail-mode"][aria-pressed="true"]')].map((b) => b.textContent),
    }));
  assert.deepEqual(await mode(), { listing: false, pressed: ["Beside code"] });
  await page.eval(() => document.querySelector('#rail-head [data-mode="list"]').click());
  assert.deepEqual(await mode(), { listing: true, pressed: ["List"] });
  await page.eval(() => document.querySelector('#rail-head [data-mode="list"]').click());
  assert.deepEqual(await mode(), { listing: true, pressed: ["List"] }, "pressing the mode that is on keeps it");
  await page.eval(() => document.querySelector('#rail-head [data-mode="margin"]').click());
  assert.deepEqual(await mode(), { listing: false, pressed: ["Beside code"] });
});

test("in a narrow window threads show inline, since the rail does not fit", options, async () => {
  const { page } = await openViewer({ width: 1000 });
  await clickLineNumber(page, 11);
  await page.waitFor(() => !document.querySelector("#composer").hidden);
  await typeAndPress(page, "Narrow");
  await page.waitFor(() => document.querySelector(".inline-thread .thread"), { what: "an inline card" });
  assert.equal(await page.eval(() => document.documentElement.classList.contains("rail-docked")), false);
});

test("marking a file viewed collapses it once, the chevron expands it again while viewed, and a commit that changes it clears the mark", options, async () => {
  const { page, repo } = await openViewer();
  const collapsed = () => page.eval(() => !document.querySelector(".file-diff > *").shadowRoot.querySelector("[data-line]"));
  await page.eval(() => document.querySelector(".file-diff > *").querySelector(".viewed input").click());
  await page.waitFor(() => document.querySelector("#tree .file-viewed"), { what: "the file list to mark it viewed" });
  assert.equal(await collapsed(), true, "checking viewed collapses the file");

  await page.eval(() => document.querySelector(".file-diff > *").querySelector(".collapse-toggle").click());
  assert.equal(await collapsed(), false, "the chevron expands it");
  assert.equal(await page.eval(() => document.querySelector(".file-diff > *").querySelector(".viewed input").checked), true, "and it stays viewed");
  await page.eval(() => document.querySelector('[data-layout="unified"]').click());
  await page.eval(() => document.querySelector('[data-layout="auto"]').click());
  assert.equal(await collapsed(), false, "re-rendering keeps it as the person left it");
  await page.eval(() => document.querySelector(".file-diff > *").querySelector(".collapse-toggle").click());
  assert.equal(await collapsed(), true, "the chevron collapses it again");

  await page.waitFor(() => document.querySelector("#live").dataset.state === "on");
  repo.commit("edit app.js", { "src/app.js": lines(30, { 10: "const v10 = compute(10);", 20: "const v20 = 21;" }) });
  await page.waitFor(() => document.querySelector("#tree .file-changed"), { timeout: 10000, what: "the mark to show the file changed" });
  assert.match(await page.eval(() => document.querySelector(".file-diff > *").querySelector(".viewed").textContent), /Changed since viewed/);
});

test("v marks the whole branch viewed, on purpose only, and the stack shows which branches are viewed or changed since", options, async () => {
  const { page, repo } = await openViewer();
  const row = (branch) => `.stack-row[data-branch="${branch}"]`;
  await page.waitFor(() => document.querySelector("[data-branch-viewed]")?.textContent === "Mark branch viewed", { what: "the branch's viewed toggle" });

  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));
  await page.waitFor(() => document.querySelector("[data-branch-viewed]")?.textContent === "✓ Branch viewed", { what: "the toggle to say viewed" });
  assert.equal(await page.eval(() => document.querySelectorAll("#tree .file-viewed").length), 0, "marking the branch marks no file");
  assert.equal(await page.eval(() => [...document.querySelectorAll(".file-diff > *")].every((f) => f.shadowRoot.querySelector("[data-line]"))), true, "and collapses none");
  await page.waitFor((sel) => document.querySelector(sel)?.classList.contains("stack-viewed"), { what: "the stack to show feat/b viewed" }, row("feat/b"));
  assert.match(await page.eval((sel) => document.querySelector(`${sel} .stack-size`).textContent, row("feat/b")), /· ✓ viewed$/);
  assert.equal(await page.eval((sel) => document.querySelector(`${sel} .stack-size`).textContent.includes("viewed"), row("feat/a")), false);

  await page.waitFor(() => document.querySelector("#live").dataset.state === "on");
  repo.commit("triple", { "src/util.js": "export const compute = (x) => x * 3;\n" });
  await page.waitFor((sel) => document.querySelector(`${sel} .stack-size`)?.textContent.endsWith("· ↻ changed"), { timeout: 10000, what: "the stack to show feat/b changed" }, row("feat/b"));
  await page.waitFor(() => document.querySelector("[data-branch-viewed]")?.textContent === "↻ Changed since viewed", { what: "the toggle to say it changed" });

  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));
  await page.waitFor(() => document.querySelector("[data-branch-viewed]")?.textContent === "✓ Branch viewed", { what: "v to mark it viewed again" });
  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));
  await page.waitFor(() => document.querySelector("[data-branch-viewed]")?.textContent === "Mark branch viewed", { what: "v again to take the branch's mark away" });

  await page.eval(() => {
    for (const input of document.querySelectorAll(".file-diff > * .viewed input")) input.click();
  });
  await page.waitFor((sel) => document.querySelector(`${sel} .stack-size`)?.textContent.endsWith("· 2/2 files"), { what: "both files viewed, one by one" }, row("feat/b"));
  assert.equal(await page.eval((sel) => document.querySelector(sel).classList.contains("stack-viewed"), row("feat/b")), false, "viewing every file is not marking the branch");
  assert.equal(await page.eval(() => document.querySelector("[data-branch-viewed]").textContent), "Mark branch viewed");
  assert.deepEqual(page.errors, []);
});

test("the filter menu hides tests and generated files by default, filters by kind, what to hide and extension, and a comment brings a file into view", options, async () => {
  const repo = makeRepo();
  repo.write(".gitattributes", "docs/api.md linguist-generated\n");
  repo.commit("attributes", { ".gitattributes": "docs/api.md linguist-generated\n" });
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "one\n", "src/app.test.js": "test one\ntest two\n", "docs/api.md": "generated\n" });
  await ensureVendorBundle();
  const started = await startServer({ dir: repo.dir, port: 0, store: await openStore(fs.mkdtempSync(path.join(os.tmpdir(), "galley-kinds-"))) });
  servers.push(started);
  const page = await (await chrome()).open(`${started.url}view`, { width: 1700, height: 950 });
  const view = () =>
    page.eval(() => ({
      tree: [...document.querySelectorAll("#tree .file-name")].map((f) => f.textContent),
      diffs: [...document.querySelectorAll(".file-diff")].map((s) => s.dataset.path),
      head: document.querySelector(".branch-meta").textContent.replace(/\s+/g, " "),
      size: document.querySelector('.stack-row[data-branch="feat/a"] .stack-size')?.textContent,
      summary: document.querySelector("#hidden-summary").hidden ? null : document.querySelector("#hidden-summary-text").textContent,
    }));
  const menu = () =>
    page.eval(() =>
      document.querySelector("#filter-menu").hidden
        ? null
        : [...document.querySelectorAll("#filter-menu .menu-section")].map((s) =>
            [...s.querySelectorAll(".menu-item")].map((i) => `${i.textContent.trim()}${i.getAttribute("aria-checked") === "true" || i.querySelector("input")?.checked ? " ✓" : ""}`),
          ),
    );
  const click = (selector) => page.eval((sel) => document.querySelector(sel).click(), selector);
  await page.waitFor(() => document.querySelector(".file-diff") && document.querySelector(".branch-meta") && document.querySelector('.stack-row[data-branch="feat/a"] .stack-size .add'), {
    what: "the diff, its header and the stack's sizes",
  });
  let shown = await view();
  assert.deepEqual([shown.tree, shown.diffs, shown.size], [["app.js"], ["src/app.js"], "+1 −0"]);
  assert.match(shown.summary, /^2 files hidden: (tests, autogenerated|autogenerated, tests)$/);
  assert.match(shown.head, /1 file \+1 −0 \(2 hidden\)/);

  await click("#filter-btn");
  assert.deepEqual(await menu(), [
    ["All", "Code ✓", "Tests"],
    ["Viewed", "Deleted", "Autogenerated ✓"],
    [".js 2 ✓", ".md 1 ✓"],
  ]);
  await click('[data-filter-kind="all"]');
  shown = await view();
  assert.deepEqual([shown.diffs, shown.size, shown.summary], [["src/app.js", "src/app.test.js"], "+3 −0", "1 file hidden: autogenerated"]);
  assert.equal((await menu())[0][0], "All ✓", "the menu stays open, showing the choice");
  assert.equal(JSON.parse(await page.eval(() => localStorage.getItem("galley.filters"))).kind, "all", "the choice is kept for the next visit");

  await click('[data-filter-ext=".js"]');
  shown = await view();
  assert.deepEqual(shown.diffs, [], "unchecking .js hides both .js files");
  assert.match(shown.head, /2 files \+3 −0 \(1 hidden\)/, "extensions hide files but leave the counts");
  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  assert.equal(await menu(), null, "Escape closes the menu");

  await click("#hidden-summary [data-reset-filters]");
  shown = await view();
  assert.deepEqual([shown.diffs.length, shown.summary], [3, null]);
  assert.match(shown.head, /3 files \+4 −0/);

  await click("#filter-btn");
  await click('[data-filter-kind="tests"]');
  shown = await view();
  assert.deepEqual([shown.diffs, shown.size], [["src/app.test.js"], "+2 −0"]);
  await click('[data-filter-kind="code"]');
  await click('[data-filter-hide="hideGenerated"]');
  await click("main");
  assert.equal(await menu(), null, "a click outside closes the menu");
  assert.deepEqual((await view()).diffs, ["src/app.js"]);
  const diff = await (await fetch(`${started.url}api/diff?branch=feat%2Fa`)).json();
  const origin = started.url.replace(/\/$/, "");
  const created = await fetch(`${origin}/api/comments`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ branch: "feat/a", sha: diff.sha, kind: "lines", path: "src/app.test.js", side: "new", startLine: 2, endLine: 2, body: "Why two?" }),
  });
  assert.equal(created.status, 201);
  await page.waitFor(() => document.querySelector('.file-diff[data-path="src/app.test.js"]'), { what: "the commented test file to come into view" });
  shown = await view();
  assert.match(shown.head, /1 file \+1 −0 \(2 hidden\)/, "shown for its comment, still not counted");
  assert.deepEqual(page.errors, []);
});

test("the agent's description shows above the diff, and selected text in it takes a comment", options, async () => {
  const { page, home, started } = await openViewer();
  assert.match(await page.eval(() => document.querySelector("#description").innerText), /No description yet/);
  const agent = await openStore(home);
  const body = "## Why\n\nCallers repeat the doubling logic.\n\n## How\n\n- Add `compute()` in util.js.\n";
  const file = descriptionFile(`---\ntitle: Share compute()\n---\n${body}`);
  agent.linkDescription(started.repo.commonDir, "feat/b", file, { name: "agent", kind: "agent" });
  await page.waitFor(() => document.querySelector(".description-title")?.textContent === "Share compute()", { what: "the description to arrive live" });

  await page.eval(() => {
    const paragraph = document.querySelector('#description-body [data-block="1"]');
    const text = paragraph.firstChild;
    const range = document.createRange();
    range.setStart(text, text.data.indexOf("repeat"));
    range.setEnd(text, text.data.indexOf("repeat") + "repeat the doubling".length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.waitFor(() => !document.querySelector("#comment-btn").hidden, { what: "the Comment button" });
  await page.eval(() => document.querySelector("#comment-btn").click());
  await page.waitFor(() => !document.querySelector("#composer").hidden);
  assert.match(await page.eval(() => document.querySelector("#composer-text").getAttribute("aria-label")), /repeat the doubling/);
  await typeAndPress(page, "Which callers?");
  await page.waitFor(() => document.querySelector("#rail .thread"), { what: "the card" });
  const offset = await page.eval(() => {
    const block = document.querySelector('#description-body [data-block="1"]');
    return Math.abs(document.querySelector("#rail .thread").getBoundingClientRect().top - block.getBoundingClientRect().top);
  });
  assert.ok(offset < 6, `the card sits ${offset}px from its paragraph`);
  assert.equal(await page.eval(() => CSS.highlights.get("dv-description-open")?.size), 1);

  const [{ id }] = await page.eval(railCards);
  assert.equal(agent.thread(id).thread.quote, "repeat the doubling");
  agent.close();
  fs.writeFileSync(file, `---\ntitle: Share compute()\n---\n${body.replace("Callers repeat the doubling logic.", "Two callers repeat the doubling logic.")}`);
  await page.waitFor(() => document.querySelector("#description-body")?.textContent.includes("Two callers"), { what: "the edited file to reach the page" });
  await page.waitFor(() => !document.querySelector("#rail .thread"), { what: "the outdated thread to leave the margin" });
  assert.equal(await page.eval(() => CSS.highlights.get("dv-description-open")?.size ?? 0), 0);
});

test("moving to another branch shows its description with its diff, not over the last branch's diff", options, async () => {
  const { page, home, started } = await openViewer();
  const agent = await openStore(home);
  agent.linkDescription(started.repo.commonDir, "feat/a", descriptionFile("---\ntitle: Branch a\n---\nA's body.\n"), { name: "agent", kind: "agent" });
  agent.linkDescription(started.repo.commonDir, "feat/b", descriptionFile("---\ntitle: Branch b\n---\nB's body.\n"), { name: "agent", kind: "agent" });
  agent.close();
  await page.waitFor(() => document.querySelector(".description-title")?.textContent === "Branch b", { what: "b's description" });
  const seen = await page.eval(
    () =>
      new Promise((resolve) => {
        const files = () => [...document.querySelectorAll(".file-diff")].map((s) => s.dataset.path);
        new MutationObserver((_, observer) => {
          if (document.querySelector(".description-title")?.textContent !== "Branch a") return;
          observer.disconnect();
          resolve(files());
        }).observe(document.querySelector("#description"), { childList: true, subtree: true });
        document.querySelector('.stack-row[data-branch="feat/a"]').click();
      }),
  );
  assert.deepEqual(seen, ["src/app.js"], "when a's description appears, a's diff (app.js alone) is already there");
});

test("the overview shows the stack's description and its branches, and its text takes comments", options, async () => {
  const { page, home, started } = await openViewer();
  const repo = started.repo.commonDir;
  const agent = await openStore(home);
  const AGENT = { name: "agent", kind: "agent" };
  agent.linkDescription(repo, "feat/a", descriptionFile("---\ntitle: Thirty lines\n---\nLines for `compute()` to change.\n\n## More\n\nNot in the summary.\n"), AGENT);

  await page.eval(() => document.querySelector(".overview-row").click());
  await page.waitFor(() => document.querySelectorAll(".overview-branch").length === 2, { what: "the overview's branches" });
  assert.match(await page.eval(() => location.search), /overview/);
  assert.match(await page.eval(() => document.querySelector("#description").innerText), /No stack description yet/);
  assert.deepEqual(
    await page.eval(() => [...document.querySelectorAll(".overview-branch")].map((b) => [b.querySelector("a").textContent, b.querySelector(".overview-summary").innerHTML])),
    [
      ["feat/b", "No description yet."],
      ["Thirty lines", "Lines for <code>compute()</code> to change."],
    ],
    "top branch first, as the sidebar lists them",
  );

  agent.linkStackDescription(repo, ["feat/a", "feat/b"], descriptionFile("---\ntitle: Double with compute()\n---\n## Why\n\nTwo steps keep each review small.\n"), AGENT);
  await page.waitFor(() => document.querySelector(".description-title")?.textContent === "Double with compute()", { what: "the stack description to arrive live" });
  await page.eval(() => {
    const text = document.querySelector('#description-body [data-block="1"]').firstChild;
    const range = document.createRange();
    range.setStart(text, text.data.indexOf("each review"));
    range.setEnd(text, text.data.indexOf("each review") + "each review".length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.waitFor(() => !document.querySelector("#comment-btn").hidden, { what: "the Comment button" });
  await page.eval(() => document.querySelector("#comment-btn").click());
  await page.waitFor(() => !document.querySelector("#composer").hidden);
  assert.match(await page.eval(() => document.querySelector("#composer-text").getAttribute("aria-label")), /the stack description: “each review”/);
  await typeAndPress(page, "How small?");
  await page.waitFor(() => document.querySelector("#rail .thread"), { what: "the card" });
  const [{ id }] = await page.eval(railCards);
  assert.deepEqual([agent.reviewOf(id).entry, agent.thread(id).thread.quote], ["stack:feat/a", "each review"]);
  await page.waitFor(() => document.querySelector('.overview-row .unresolved[data-waiting-on="agent"]')?.textContent === "1", { what: "the overview row's comment badge" });
  agent.close();

  await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true })));
  await page.waitFor(() => document.querySelector(".file-diff"), { what: "[ to move to the top branch" });
  assert.equal(await page.eval(() => document.querySelector("#branch-name").textContent), "feat/b");
  assert.deepEqual(page.errors, []);
});

test("a comment survives a commit elsewhere in the file, and goes outdated when one changes its line", options, async () => {
  const { page, repo } = await openViewer();
  await commentOnLine11(page);
  await page.waitFor(() => document.querySelector("#live").dataset.state === "on");
  repo.commit("edit elsewhere", { "src/app.js": lines(30, { 2: "const v2 = 'two';", 10: "const v10 = compute(10);" }) });
  await page.waitFor(() => document.querySelector("#version")?.textContent === "v2", { timeout: 10000, what: "v2" });
  // The version chip comes with the diff, the cards with the comments: a separate request that can land a moment later.
  await page.waitFor(() => document.querySelector("#rail .thread")?.innerText.includes("from v1"), { timeout: 10000, what: "the card to say it is from v1" });
  assert.deepEqual(await page.eval(markedRows), ["11:open"]);
  assert.match((await page.eval(railCards))[0].text, /from v1/);
  repo.commit("edit the line", { "src/app.js": lines(30, { 10: "const v10 = compute(10) + 1;" }) });
  await page.waitFor(() => document.querySelector("#version")?.textContent === "v3", { timeout: 10000, what: "v3" });
  await page.waitFor(() => !document.documentElement.classList.contains("rail-docked") || document.querySelector("#rail-head")?.innerText.includes("older"), { what: "the thread to leave the margin" });
  assert.deepEqual(await page.eval(markedRows), []);
  await page.eval(() => document.querySelector('#rail-head [data-mode="list"]').click());
  await page.waitFor(() => document.querySelector("#rail.listing .chip-outdated"), { what: "the outdated chip in the list" });
  assert.match(await page.eval(() => document.querySelector("#rail .now-reads").innerText), /Now reads: const v10 = compute\(10\) \+ 1;/);
});

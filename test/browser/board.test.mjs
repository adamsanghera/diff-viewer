import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyze, layout } from "../../lib/board/render.mjs";
import { openBoardStore } from "../../lib/board/store.mjs";
import { openStore as openDocsStore } from "../../lib/docs/store.mjs";
import { startServer } from "../../lib/server.mjs";
import { openStore } from "../../lib/store.mjs";
import { chromeMissing, sharedChrome, until } from "../helpers/browser.mjs";

const chrome = sharedChrome();
const options = { skip: chromeMissing };
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const REFERENCE = JSON.parse(fs.readFileSync(path.join(FIXTURES, "board-reference.json"), "utf8"));

test("the board's graph puts every card where the hand-kept board.html did, with the same edges", options, async () => {
  const page = await (await chrome()).open(pathToFileURL(path.join(FIXTURES, "board-reference.html")).href);
  const drawn = await page.eval(() => ({
    at: Object.fromEntries([...document.querySelectorAll("#graph .node")].map((g) => [g.dataset.id, [Number(g.querySelector("rect").getAttribute("x")), Number(g.querySelector("rect").getAttribute("y"))]])),
    edges: document.querySelectorAll("#graph .edge").length,
  }));
  const facts = analyze(REFERENCE);
  const { at } = layout(REFERENCE, facts, REFERENCE.items);
  assert.deepEqual(Object.fromEntries([...at].map(([id, p]) => [id, [p.x, p.y]])), drawn.at);
  assert.equal([...facts.reduced.values()].flat().length, drawn.edges);
});

test("a board page traces a card's chain from a link, and follows the board as it changes", options, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-page-"));
  const boards = await openBoardStore(home);
  const author = { name: "agent s1", kind: "agent", session: "s1" };
  const { key } = boards.init({ worktree: home, feat: "plan", board: REFERENCE, author });
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const page = await (await chrome()).open(`${started.origin}/p/plan/`);
    await page.eval(() => document.querySelector('a.node[href$="/card/2a"]').dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await until(() => page.eval(() => location.pathname === "/p/plan/card/2a"), { what: "the card's page" });
    const traced = await page.eval(() => ({ selected: document.querySelector(".node.sel title").textContent.split("\n")[0], dim: [...document.querySelectorAll(".node.dim title")].map((t) => t.textContent.split(".")[0]).sort() }));
    assert.equal(traced.selected, "2a. Patch state by hand");
    assert.deepEqual(traced.dim, ["3", "4", "5", "6", "7"], "only cards outside 2a's chain dim");

    const next = structuredClone(REFERENCE);
    next.items.find((i) => i.id === 7).status = "merged";
    boards.write(key, next, author);
    await until(() => page.eval(() => document.querySelector(".muted")?.textContent.includes("v2")), { what: "the page to follow the write" });
    assert.deepEqual(page.errors, []);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("Done on an ask's card answers it with the note, and the card lets go of it", options, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-done-"));
  const boards = await openBoardStore(home);
  const author = { name: "agent s1", kind: "agent", session: "s1" };
  const { key } = boards.init({ worktree: home, feat: "plan", board: REFERENCE, author });
  const id = boards.ask(key, "2a", "patch the state by hand", author);
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const page = await (await chrome()).open(`${started.origin}/p/plan/card/2a`);
    assert.equal(await page.eval(() => document.querySelectorAll("circle.ask-dot").length), 1);
    await page.eval(() => {
      const form = document.querySelector("form.ask-done");
      form.elements.note.value = "patched, serial 34";
      form.requestSubmit();
    });
    await until(() => page.eval(() => !document.querySelector("form.ask-done")), { what: "the ask to leave the card" });
    assert.equal(boards.asks(key)[0].answer, "patched, serial 34");
    assert.equal(boards.asks(key)[0].status, "resolved");
    assert.equal(boards.asks(key)[0].id, id);
    assert.deepEqual(page.errors, []);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("a note being typed into an ask survives the board changing under it", options, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-typing-"));
  const boards = await openBoardStore(home);
  const author = { name: "agent s1", kind: "agent", session: "s1" };
  const { key } = boards.init({ worktree: home, feat: "plan", board: REFERENCE, author });
  boards.ask(key, "2a", "patch the state by hand", author);
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const page = await (await chrome()).open(`${started.origin}/p/plan/`);
    await page.eval(() => {
      const input = document.querySelector("form.ask-done input");
      input.focus();
      input.value = "half a no";
    });
    const next = structuredClone(REFERENCE);
    next.items.find((i) => i.id === 7).status = "merged";
    boards.write(key, next, author);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await page.eval(() => document.querySelector("form.ask-done input").value), "half a no");
    await page.eval(() => document.activeElement.blur());
    await until(() => page.eval(() => document.querySelector(".muted")?.textContent.includes("v2")), { what: "the page to catch up once the note lost focus" });
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("a project's docs page renders under its project's path, with its own folder in the sidebar", options, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-project-docs-page-"));
  const folder = path.join(home, "work", ".adam", "plan");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "spec.md"), "# Spec\n\nSee [the notes](notes.md).\n");
  fs.writeFileSync(path.join(folder, "notes.md"), "# Notes\n\nNoted.\n");
  const boards = await openBoardStore(home);
  boards.init({ worktree: path.join(home, "work"), feat: "plan", board: REFERENCE, author: { name: "agent", kind: "agent", session: "s1" } });
  const started = await startServer({ home, port: 0, store: await openStore(home), docsStore: await openDocsStore(home), boards });
  try {
    const page = await (await chrome()).open(`${started.origin}/p/plan/docs/view/spec.md`);
    await page.waitFor(() => document.querySelector("#doc h1")?.textContent.endsWith("Spec"), { what: "the spec rendered" });
    const seen = await page.eval(() => ({
      files: [...document.querySelectorAll("#tree a")].map((a) => a.getAttribute("href")).sort(),
      link: document.querySelector("#doc a[href*='notes']")?.getAttribute("href"),
    }));
    assert.deepEqual(seen.files, ["/p/plan/docs/view/notes.md", "/p/plan/docs/view/spec.md"]);
    assert.equal(seen.link, "/p/plan/docs/view/notes.md");
    assert.deepEqual(page.errors, []);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("Done that can't reach galley, or that galley refuses, says why under the ask and can be pressed again", options, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-board-done-fails-"));
  const boards = await openBoardStore(home);
  const author = { name: "agent s1", kind: "agent", session: "s1" };
  const { key } = boards.init({ worktree: home, feat: "plan", board: REFERENCE, author });
  boards.ask(key, "2a", "patch the state by hand", author);
  const started = await startServer({ home, port: 0, store: await openStore(home), boards });
  try {
    const page = await (await chrome()).open(`${started.origin}/p/plan/`);
    const pressWith = (respond) =>
      page.eval(async (respond) => {
        window.fetch = async () => (respond === "unreachable" ? Promise.reject(new TypeError("Failed to fetch")) : new Response(JSON.stringify({ error: "No thread #1." }), { status: 400 }));
        document.querySelector("form.ask-done").requestSubmit();
        await new Promise((r) => setTimeout(r, 100));
        return { error: document.querySelector(".ask-error")?.textContent, disabled: document.querySelector("form.ask-done button").disabled };
      }, respond);
    assert.deepEqual(await pressWith("unreachable"), { error: "Couldn't reach galley. Is it running? Try Done again.", disabled: false });
    assert.deepEqual(await pressWith("refused"), { error: "No thread #1.", disabled: false });
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

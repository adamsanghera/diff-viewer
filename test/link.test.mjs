import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { branchDiff } from "../lib/branch-diff.mjs";
import { openStore as openDocsStore } from "../lib/docs/store.mjs";
import { register } from "../lib/registry.mjs";
import { openRepo } from "../lib/repo.mjs";
import { startServer } from "../lib/server.mjs";
import { loadStack } from "../lib/stack.mjs";
import { openStore } from "../lib/store.mjs";
import { makeRepo } from "./helpers/repo.mjs";

const BIN = fileURLToPath(new URL("../bin/galley.mjs", import.meta.url));
const HUMAN = { name: "adam", kind: "human" };

function setup() {
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n" });
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "const a = 1;\n", "notes/plan.md": "# Plan\n\nShip it.\n" });
  fs.mkdirSync(path.join(repo.dir, ".adam", "plan"), { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-link-"));
  const env = { ...process.env, GALLEY_HOME: home, GALLEY_SESSION: "s1" };
  const galley = (...args) => {
    const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, ...args], { cwd: repo.dir, env, encoding: "utf8" });
    return { status: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  return { repo, home, galley };
}

async function diffThread({ repo, home }) {
  const opened = await openRepo(repo.dir);
  const entry = (await loadStack(opened, { entry: "feat/a" })).entries.find((e) => e.id === "feat/a");
  const { patch } = await branchDiff(opened, entry);
  const store = await openStore(home);
  try {
    return store.createThread({ repo: opened.commonDir, entry: "feat/a", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", side: "new", startLine: 1, endLine: 1, body: "Why 1?", author: HUMAN });
  } finally {
    store.close();
  }
}

async function docThread({ repo, home }) {
  const file = fs.realpathSync(path.join(repo.dir, "notes", "plan.md"));
  const store = await openDocsStore(home);
  try {
    return store.createThread({ file, content: fs.readFileSync(file, "utf8"), line: 3, body: "When?", author: HUMAN });
  } finally {
    store.close();
  }
}

test("galley link prints the board, a card, a branch, a doc, or a thread on the running server", async () => {
  const ctx = setup();
  const unregister = register(ctx.home, { port: 4612, root: null, view: "galley" });
  try {
    const { galley } = ctx;
    galley("board", "init");
    galley("board", "add", "--title", "Patch by hand", "--op", "--label", "6a");
    const name = encodeURIComponent(path.basename(ctx.repo.dir));
    assert.equal(galley("link").out, "http://127.0.0.1:4612/p/plan/");
    assert.equal(galley("link", "--card", "6a").out, "http://127.0.0.1:4612/p/plan/card/6a");
    assert.equal(galley("link", "--branch", "feat/a").out, `http://127.0.0.1:4612/w/${name}/view?branch=feat%2Fa`);
    assert.equal(galley("link", "--branch", "feat/a", "--overview").out, `http://127.0.0.1:4612/w/${name}/view?stack=feat%2Fa&overview=`);
    assert.equal(galley("link", "--doc", "notes/plan.md").out, `http://127.0.0.1:4612/w/${name}/docs/view/notes/plan.md`);
    const onDiff = await diffThread(ctx);
    assert.equal(galley("link", "--thread", String(onDiff)).out, `http://127.0.0.1:4612/w/${name}/view?branch=feat%2Fa&thread=${onDiff}`);
    const onDoc = await docThread(ctx);
    assert.equal(galley("link", "--thread", String(onDoc)).out, `http://127.0.0.1:4612/w/${name}/docs/view/notes/plan.md?thread=${onDoc}`);
  } finally {
    unregister();
  }
});

test("galley link says when galley isn't running, refuses what isn't there, and links one thing at a time", () => {
  const { galley } = setup();
  galley("board", "init");
  const idle = galley("link");
  assert.equal(idle.status, 0);
  assert.match(idle.out, /^http:\/\/127\.0\.0\.1:4600\/p\/plan\/$/);
  assert.match(idle.err, /galley isn't running/);
  assert.equal(galley("link", "--card", "99").status, 1);
  assert.equal(galley("link", "--thread", "99999").status, 1);
  assert.equal(galley("link", "--doc", "missing.md").status, 1);
  assert.equal(galley("link", "--card", "1", "--thread", "2").status, 2);
  assert.equal(galley("link", "--thread", "abc").status, 2);
});

test("/t/<id> redirects to the page a thread sits on", async () => {
  const ctx = setup();
  const store = await openStore(ctx.home);
  const started = await startServer({ dir: ctx.repo.dir, home: ctx.home, port: 0, store });
  try {
    const onDiff = await diffThread(ctx);
    const onDoc = await docThread(ctx);
    const location = async (id) => (await fetch(`${started.origin}/t/${id}`, { redirect: "manual" })).headers.get("location");
    assert.equal(await location(onDiff), `${started.base}/view?branch=feat%2Fa&thread=${onDiff}`);
    assert.equal(await location(onDoc), `${started.base}/docs/view/notes/plan.md?thread=${onDoc}`);
    assert.equal((await fetch(`${started.origin}/t/99999`)).status, 404);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openBoardStore } from "../../lib/board/store.mjs";
import { openStore as openDocsStore } from "../../lib/docs/store.mjs";
import { register } from "../../lib/registry.mjs";
import { startServer } from "../../lib/server.mjs";
import { openStore } from "../../lib/store.mjs";
import { makeRepo } from "../helpers/repo.mjs";

const BIN = fileURLToPath(new URL("../../bin/galley.mjs", import.meta.url));

function setup() {
  const repo = makeRepo();
  repo.commit("first", { "README.md": "# Repo\n", "docs/guide/intro.md": "# Intro\n\nHello.\n" });
  fs.mkdirSync(path.join(repo.dir, ".adam", "plan"), { recursive: true });
  fs.writeFileSync(path.join(repo.dir, ".adam", "plan", "spec.md"), "# Spec\n\nShip it.\n");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-project-docs-"));
  const env = { ...process.env, GALLEY_HOME: home, GALLEY_SESSION: "s1" };
  const galley = (...args) => {
    const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, ...args], { cwd: repo.dir, env, encoding: "utf8" });
    return { status: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  return { repo, home, galley };
}

test("a project's docs are served at /p/<project>/docs/ with its folder as the root, and take comments there", async () => {
  const { repo, home, galley } = setup();
  galley("board", "init");
  const store = await openStore(home);
  const docsStore = await openDocsStore(home);
  const started = await startServer({ home, port: 0, store, docsStore, boards: await openBoardStore(home) });
  try {
    const at = `${started.origin}/p/plan`;
    assert.deepEqual((await (await fetch(`${at}/docs/api/tree`)).json()).files, ["spec.md"], "only the project's folder");
    const info = await (await fetch(`${at}/docs/api/info`)).json();
    assert.equal(info.diffView, `/w/${encodeURIComponent(path.basename(repo.dir))}/view`);
    const page = await (await fetch(`${at}/docs/view/spec.md`)).text();
    assert.match(page, /<meta name="galley-base" content="\/p\/plan">/);
    const doc = await (await fetch(`${at}/docs/api/doc?path=spec.md`)).json();
    const created = await fetch(`${at}/docs/api/comments`, {
      method: "POST",
      headers: { origin: started.origin, "content-type": "application/json" },
      body: JSON.stringify({ path: "spec.md", sha: doc.sha, blockIndex: 1, quote: "Ship", start: 0, body: "When?" }),
    });
    assert.ok(created.ok, await created.clone().text());
    const { id } = await created.json();
    assert.equal((await fetch(`${started.origin}/t/${id}`, { redirect: "manual" })).headers.get("location"), `/p/plan/docs/view/spec.md?thread=${id}`);
    assert.match(await (await fetch(`${started.origin}/p/plan/`)).text(), /<a href="\/p\/plan\/docs\/">Docs<\/a>/);
    assert.equal((await fetch(`${started.origin}/p/nope/docs/`)).status, 404);
  } finally {
    started.server.closeAllConnections();
    started.server.close();
  }
});

test("a project can name another document root, and links to docs go to the project that holds them", () => {
  const { repo, home, galley } = setup();
  assert.equal(galley("board", "init", "--docs", "docs/guide").status, 0);
  const unregister = register(home, { port: 4613, root: null, view: "galley" });
  try {
    const name = encodeURIComponent(path.basename(repo.dir));
    assert.equal(galley("link", "--doc", "docs/guide/intro.md").out, "http://127.0.0.1:4613/p/plan/docs/view/intro.md");
    assert.equal(galley("link", "--doc", "README.md").out, `http://127.0.0.1:4613/w/${name}/docs/view/README.md`, "a doc outside every project's root opens in the worktree");
    const opened = galley("docs", "docs/guide/intro.md", "--no-open");
    assert.equal(opened.status, 0, opened.err);
    assert.match(opened.out, /http:\/\/127\.0\.0\.1:4613\/p\/plan\/docs\/view\/intro\.md/);
    assert.equal(galley("board", "init", "other", "--docs", "missing").status, 2);
  } finally {
    unregister();
  }
});

test("galley docs --project prints the doc's link in that project, from anywhere", () => {
  const { repo, home, galley } = setup();
  galley("board", "init");
  const unregister = register(home, { port: 4614, root: null, view: "galley" });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "galley-elsewhere-"));
  const docs = (...args) => {
    const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "docs", ...args, "--no-open"], { cwd: elsewhere, env: { ...process.env, GALLEY_HOME: home }, encoding: "utf8" });
    return { status: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  try {
    assert.equal(docs("--project", "plan", "spec.md").out, "http://127.0.0.1:4614/p/plan/docs/view/spec.md");
    assert.equal(docs("--project", "plan", path.join(repo.dir, ".adam", "plan", "spec.md")).out, "http://127.0.0.1:4614/p/plan/docs/view/spec.md");
    assert.equal(docs("--project", "plan").out, "http://127.0.0.1:4614/p/plan/docs/view/", "no file: the project's docs");
    assert.match(docs("--project", "plan", path.join(repo.dir, "README.md")).err, /outside plan's document root/);
    assert.match(docs("--project", "nope", "spec.md").err, /no project nope\. Projects: plan\./);
    assert.match(docs("--project", "plan", "missing.md").err, /no missing\.md in plan's docs/);
  } finally {
    unregister();
  }
});

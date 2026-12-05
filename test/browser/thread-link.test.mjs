import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { branchDiff } from "../../lib/branch-diff.mjs";
import { openStore as openDocsStore } from "../../lib/docs/store.mjs";
import { openRepo } from "../../lib/repo.mjs";
import { startServer } from "../../lib/server.mjs";
import { loadStack } from "../../lib/stack.mjs";
import { openStore } from "../../lib/store.mjs";
import { ensureVendorBundle } from "../../lib/vendor.mjs";
import { chromeMissing, sharedChrome } from "../helpers/browser.mjs";
import { makeRepo } from "../helpers/repo.mjs";

const chrome = sharedChrome();
const options = { skip: chromeMissing };
const servers = [];
after(() => servers.forEach((s) => (s.server.closeAllConnections(), s.server.close())));
const HUMAN = { name: "adam", kind: "human" };

test("a link to a thread opens the page on it, in the stack and in the docs, and the URL lets go of it", options, async () => {
  const repo = makeRepo();
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "const a = 1;\n", "plan.md": "# Plan\n\nShip it.\n" });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-thread-link-"));
  const store = await openStore(home);
  const docsStore = await openDocsStore(home);
  const opened = await openRepo(repo.dir);
  const entry = (await loadStack(opened, { entry: "feat/a" })).entries[0];
  const { patch } = await branchDiff(opened, entry);
  const onDiff = store.createThread({ repo: opened.commonDir, entry: "feat/a", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", side: "new", startLine: 1, endLine: 1, body: "Why 1?", author: HUMAN });
  const file = fs.realpathSync(path.join(repo.dir, "plan.md"));
  const onDoc = docsStore.createThread({ file, content: fs.readFileSync(file, "utf8"), line: 3, body: "When?", author: HUMAN });
  await ensureVendorBundle();
  const started = await startServer({ dir: repo.dir, home, port: 0, store, docsStore });
  servers.push(started);

  const page = await (await chrome()).open(`${started.origin}/t/${onDiff}`);
  await page.waitFor(() => document.querySelector(".thread.expanded"), { what: "the linked diff thread, open" });
  assert.equal(await page.eval(() => document.querySelector(".thread.expanded").dataset.thread), String(onDiff));
  assert.equal(await page.eval(() => location.search), "?branch=feat%2Fa");

  await page.goto(`${started.origin}/t/${onDoc}`);
  await page.waitFor(() => document.querySelector("#rail .thread.expanded"), { what: "the linked doc thread, open" });
  assert.equal(await page.eval(() => document.querySelector("#rail .thread.expanded").dataset.thread), String(onDoc));
  assert.equal(await page.eval(() => location.search), "");
  assert.deepEqual(page.errors, []);
});

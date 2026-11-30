import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { branchDiff } from "../lib/branch-diff.mjs";
import { openStore as openDocsStore } from "../lib/docs/store.mjs";
import { isDiffViewer, liveServers, register } from "../lib/registry.mjs";
import { openRepo } from "../lib/repo.mjs";
import { loadStack } from "../lib/stack.mjs";
import { openStore } from "../lib/store.mjs";
import { makeRepo } from "./helpers/repo.mjs";

const HUMAN = { name: "adam", kind: "human", session: null };

test("diff threads and doc threads live in one store, and each view sees only its own", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-one-store-"));
  const repo = makeRepo();
  repo.git("checkout", "-q", "-b", "feat/a");
  repo.commit("a", { "src/app.js": "const a = 1;\n" });
  const opened = await openRepo(repo.dir);
  const entry = (await loadStack(opened, { entry: "feat/a" })).entries.find((e) => e.id === "feat/a");
  const { patch } = await branchDiff(opened, entry);

  const diffs = await openStore(home);
  const docs = await openDocsStore(home);
  try {
    const onLine = diffs.createThread({ repo: opened.commonDir, entry: "feat/a", snapshot: { base: entry.base, head: entry.head, patch }, kind: "lines", path: "src/app.js", startLine: 1, endLine: 1, body: "On a line", author: HUMAN });
    const file = path.join(repo.dir, "notes.md");
    fs.writeFileSync(file, "# Notes\n\nA paragraph to comment on.\n");
    const onDoc = docs.createThread({ file, content: fs.readFileSync(file, "utf8"), blockIndex: 1, quote: "paragraph", body: "On a doc", author: HUMAN });
    const docId = typeof onDoc === "object" ? onDoc.id : onDoc;

    assert.deepEqual(diffs.waitingOnAgent({ repo: opened.commonDir }), [onLine]);
    assert.deepEqual(docs.waitingOnAgent({ files: [file] }), [docId]);
    assert.deepEqual(docs.threadsAt(file).threads.map((t) => [t.kind, t.blockIndex, t.quote]), [["doc", 1, "paragraph"]]);
    assert.equal(diffs.pendingCount(), 0);
    assert.notEqual(onLine, docId, "one sequence of thread ids for both views");
  } finally {
    diffs.close();
    docs.close();
  }
  assert.ok(fs.existsSync(path.join(home, "peanut.sqlite3")));
});

test("a docs viewer is listed beside diff viewers, and never taken for one", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-viewers-"));
  const unregister = register(home, { port: 4999, root: "/some/repo", view: "docs" });
  try {
    const [listed] = liveServers(home);
    assert.equal(listed.view, "docs");
    assert.equal(isDiffViewer(listed), false);
    assert.equal(isDiffViewer({ pid: 1, port: 1, root: "/x" }), true, "an entry from before docs viewers joined the list is a diff viewer");
  } finally {
    unregister();
  }
});

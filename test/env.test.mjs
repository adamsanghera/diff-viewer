import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { homeDir, setting } from "../lib/env.mjs";

test("a GALLEY_ setting wins, and its DIFFVIEW_ name from before the rename still counts", () => {
  assert.equal(setting("AUTHOR", { GALLEY_AUTHOR: "new", DIFFVIEW_AUTHOR: "old" }), "new");
  assert.equal(setting("AUTHOR", { DIFFVIEW_AUTHOR: "old" }), "old");
  assert.equal(setting("AUTHOR", { GALLEY_AUTHOR: "", DIFFVIEW_AUTHOR: "old" }), "old");
  assert.equal(setting("AUTHOR", {}), undefined);
});

test("the home folder is ~/.galley, unless only ~/.diffview holds a store", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-home-"));
  assert.equal(homeDir({}, home), path.join(home, ".galley"), "neither exists: the new name");
  fs.mkdirSync(path.join(home, ".diffview"));
  assert.equal(homeDir({}, home), path.join(home, ".diffview"), "only the old one: it keeps the comments");
  fs.mkdirSync(path.join(home, ".galley"));
  assert.equal(homeDir({}, home), path.join(home, ".galley"), "both: the new one");
  assert.equal(homeDir({ DIFFVIEW_HOME: "/x" }, home), "/x");
  assert.equal(homeDir({ GALLEY_HOME: "/y", DIFFVIEW_HOME: "/x" }, home), "/y");
});

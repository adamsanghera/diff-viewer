import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { homeDir, setting } from "../lib/env.mjs";

test("a GALLEY_ setting wins, then its DIFFVIEW_ name, then its MDVIEW_ name", () => {
  assert.equal(setting("AUTHOR", { GALLEY_AUTHOR: "new", DIFFVIEW_AUTHOR: "old", MDVIEW_AUTHOR: "older" }), "new");
  assert.equal(setting("AUTHOR", { DIFFVIEW_AUTHOR: "old", MDVIEW_AUTHOR: "older" }), "old");
  assert.equal(setting("AUTHOR", { MDVIEW_AUTHOR: "older" }), "older");
  assert.equal(setting("AUTHOR", { GALLEY_AUTHOR: "", MDVIEW_AUTHOR: "older" }), "older", "empty counts as unset");
  assert.equal(setting("AUTHOR", {}), undefined);
});

test("the home folder is ~/.galley, whatever older stores sit beside it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-home-"));
  fs.mkdirSync(path.join(home, ".diffview"));
  fs.mkdirSync(path.join(home, ".mdview"));
  assert.equal(homeDir({}, home), path.join(home, ".galley"));
  assert.equal(homeDir({ MDVIEW_HOME: "/m" }, home), "/m");
  assert.equal(homeDir({ GALLEY_HOME: "/g", DIFFVIEW_HOME: "/d", MDVIEW_HOME: "/m" }, home), "/g");
});

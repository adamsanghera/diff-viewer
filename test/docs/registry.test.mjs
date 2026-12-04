import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { liveServers, liveWaiters, register, registerWaiter } from "../../lib/registry.mjs";

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), "mdview-registry-"));
}

test("a viewer is listed while it runs and gone once it withdraws", async () => {
  const home = await tempHome();
  const unregister = register(home, { port: 4545, root: "/docs" });

  assert.deepEqual(
    liveServers(home).map((s) => [s.pid, s.port, s.root]),
    [[process.pid, 4545, "/docs"]],
  );
  unregister();
  assert.deepEqual(liveServers(home), []);
});

test("an announcement left by a viewer that died is dropped", async () => {
  const home = await tempHome();
  await fs.mkdir(path.join(home, "servers"));
  const stale = path.join(home, "servers", "999999999.json");
  await fs.writeFile(stale, JSON.stringify({ pid: 999999999, port: 4546, root: "/gone", startedAt: new Date().toISOString() }));

  assert.deepEqual(liveServers(home), []);
  await assert.rejects(fs.access(stale));
});

test("a wait is listed apart from viewers while it runs, and gone once it withdraws", async () => {
  const home = await tempHome();
  const unregisterViewer = register(home, { port: 4545, root: "/docs" });
  const withdraw = registerWaiter(home, { view: "docs", scope: ["/docs/plan.md"], author: "agent 940d8cee", session: "940d8cee-1" });

  assert.deepEqual(
    liveWaiters(home).map((w) => [w.pid, w.view, w.scope, w.author, w.session]),
    [[process.pid, "docs", ["/docs/plan.md"], "agent 940d8cee", "940d8cee-1"]],
  );
  assert.equal(liveServers(home).length, 1);
  withdraw();
  assert.deepEqual(liveWaiters(home), []);
  assert.equal(liveServers(home).length, 1);
  unregisterViewer();
});

test("a wait left behind by a process that died is dropped", async () => {
  const home = await tempHome();
  await fs.mkdir(path.join(home, "waiters"));
  const stale = path.join(home, "waiters", "999999999.json");
  await fs.writeFile(stale, JSON.stringify({ pid: 999999999, view: "diff", scope: ["/gone"], startedAt: new Date().toISOString() }));

  assert.deepEqual(liveWaiters(home), []);
  await assert.rejects(fs.access(stale));
});

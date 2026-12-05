import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hookSettings } from "../lib/hook-cli.mjs";
import { liveSessions, recordHookEvent } from "../lib/sessions.mjs";

const HOOK = fileURLToPath(new URL("../bin/galley-hook.mjs", import.meta.url));
const BIN = fileURLToPath(new URL("../bin/galley.mjs", import.meta.url));
const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "galley-sessions-"));
const event = (hook_event_name, extra = {}) => ({ session_id: "5b1d0c2a", hook_event_name, cwd: "/w/repo", ...extra });

test("each hook event moves the session's state, and SessionEnd removes it", () => {
  const home = tempHome();
  const at = (minute) => ({ now: new Date(Date.UTC(2026, 11, 4, 12, minute)), pid: process.pid });
  assert.equal(recordHookEvent(home, event("UserPromptSubmit"), at(0)), "working");
  assert.equal(recordHookEvent(home, event("PermissionRequest", { tool_name: "Bash" }), at(1)), "permission");
  assert.deepEqual(liveSessions(home).map((s) => [s.state, s.tool, s.cwd]), [["permission", "Bash", "/w/repo"]]);
  assert.equal(recordHookEvent(home, event("PostToolUse", { tool_name: "Bash" }), at(2)), "working");
  assert.equal(liveSessions(home)[0].tool, null, "allowing the tool clears it");
  assert.equal(recordHookEvent(home, event("Stop"), at(3)), "idle");
  assert.equal(recordHookEvent(home, event("Notification")), null, "an event galley doesn't read changes nothing");
  assert.equal(liveSessions(home)[0].state, "idle");
  assert.equal(recordHookEvent(home, event("SessionEnd")), "ended");
  assert.deepEqual(liveSessions(home), []);
});

test("a subagent's events keep its parent's state and place, and only say it is still at work", () => {
  const home = tempHome();
  recordHookEvent(home, event("PermissionRequest", { tool_name: "Edit" }), { pid: process.pid });
  recordHookEvent(home, event("PostToolUse", { agent_id: "sub-1", cwd: "/elsewhere" }), { pid: process.pid });
  recordHookEvent(home, event("Stop", { agent_id: "sub-1" }), { pid: process.pid });
  assert.deepEqual(liveSessions(home).map((s) => [s.state, s.tool, s.cwd]), [["permission", "Edit", "/w/repo"]]);
});

test("a session whose host is gone is dropped, and one with no host to check goes stale after a while", () => {
  const home = tempHome();
  recordHookEvent(home, { ...event("Stop"), session_id: "dead" }, { pid: 999_999_999 });
  recordHookEvent(home, { ...event("Stop"), session_id: "unknown" }, { pid: null, now: new Date(Date.UTC(2026, 11, 4, 0)) });
  const now = Date.UTC(2026, 11, 4, 13);
  assert.deepEqual(liveSessions(home, { now }).map((s) => [s.session, s.stale]), [["unknown", true]]);
  assert.equal(liveSessions(home, { now: Date.UTC(2026, 11, 4, 1) })[0].stale, false);
});

test("the hook script records the event on stdin, and never fails its host", () => {
  const home = tempHome();
  const run = (input) => spawnSync(process.execPath, [HOOK], { input, env: { ...process.env, GALLEY_HOME: home, CLAUDE_PID: String(process.pid) }, encoding: "utf8" });
  assert.equal(run(JSON.stringify(event("PermissionRequest", { tool_name: "Bash" }))).status, 0);
  assert.deepEqual(liveSessions(home).map((s) => [s.state, s.pid]), [["permission", process.pid]]);
  const broken = run("not json");
  assert.equal(broken.status, 0);
  assert.match(broken.stderr, /galley-hook:/);
});

test("hook install prints settings that run the hook on each event galley reads", () => {
  const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "hook", "install"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const { hooks } = JSON.parse(res.stdout);
  assert.deepEqual(Object.keys(hooks), ["UserPromptSubmit", "PostToolUse", "PermissionRequest", "Stop", "SessionEnd"]);
  assert.deepEqual(hooks.PermissionRequest, [{ matcher: "*", hooks: [{ type: "command", command: HOOK }] }]);
  assert.deepEqual(hookSettings("x").hooks.Stop, [{ hooks: [{ type: "command", command: "x" }] }]);
});

test("a subagent's permission prompt stops its session as surely as its parent's", () => {
  const home = tempHome();
  recordHookEvent(home, event("UserPromptSubmit"), { pid: process.pid });
  recordHookEvent(home, event("PermissionRequest", { agent_id: "sub-1", tool_name: "WebFetch" }), { pid: process.pid });
  assert.deepEqual(liveSessions(home).map((s) => [s.state, s.tool]), [["permission", "WebFetch"]]);
});

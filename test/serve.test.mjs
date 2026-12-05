import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register, runningServer } from "../lib/registry.mjs";
import { LABEL, launchAgentPlist, runLaunchd } from "../lib/serve-cli.mjs";
import { until } from "./helpers/browser.mjs";

const BIN = fileURLToPath(new URL("../bin/galley.mjs", import.meta.url));

test("the launch agent runs galley serve with the PATH and galley settings it was installed with, kept alive", () => {
  const plist = launchAgentPlist({ node: "/opt/node", bin: "/g/bin/galley.mjs", env: { PATH: "/usr/bin:/opt/bin", GALLEY_PORT: "4700", SECRET: "no" }, home: "/h/.galley" });
  assert.match(plist, /<string>\/opt\/node<\/string>\s*<string>--disable-warning=ExperimentalWarning<\/string>\s*<string>\/g\/bin\/galley\.mjs<\/string>\s*<string>serve<\/string>/);
  assert.match(plist, /<key>PATH<\/key>\s*<string>\/usr\/bin:\/opt\/bin<\/string>/);
  assert.match(plist, /<key>GALLEY_PORT<\/key>\s*<string>4700<\/string>/);
  assert.doesNotMatch(plist, /SECRET/, "only galley's own settings go in");
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(plist, /<string>\/h\/\.galley\/logs\/launchd\.log<\/string>/);
});

test("launchd install writes and loads the agent, replacing any before it, and uninstall removes it", () => {
  const agents = fs.mkdtempSync(path.join(os.tmpdir(), "galley-agents-"));
  const calls = [];
  const launchctl = (args) => calls.push(args[0]);
  const quiet = { write() {} };
  assert.equal(runLaunchd(["install"], { agents, launchctl, out: quiet }), 0);
  assert.ok(fs.existsSync(path.join(agents, `${LABEL}.plist`)));
  assert.deepEqual(calls, ["bootout", "bootstrap"]);
  assert.equal(runLaunchd(["uninstall"], { agents, launchctl, out: quiet }), 0);
  assert.ok(!fs.existsSync(path.join(agents, `${LABEL}.plist`)));
  assert.equal(runLaunchd(["start"], { agents, launchctl, err: quiet }), 2);
});

test("galley serve serves with no worktree, or waits for the running server to go and then takes over", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-serve-"));
  const other = register(home, { port: 4999, root: null, view: "galley" });
  const env = { ...process.env, GALLEY_HOME: home, GALLEY_PORT: "4870" };
  const serve = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "serve"], { env });
  t.after(() => serve.kill());
  let out = "";
  serve.stdout.on("data", (chunk) => (out += chunk));
  await until(() => out.includes("serving once it exits"), { what: "serve to see the running server" });
  other();
  await until(() => out.includes("galley serving every worktree"), { timeout: 15_000, what: "serve to take over" });
  const running = runningServer(home);
  assert.equal(running.pid, serve.pid);
  assert.equal((await fetch(`http://127.0.0.1:${running.port}/`)).status, 200);
});

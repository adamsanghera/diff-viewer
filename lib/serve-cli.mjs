/**
 * `galley serve` runs galley's one server with no worktree opened first,
 * for something that keeps it running: `galley launchd install` writes a
 * macOS launch agent that starts it at login and restarts it when it
 * exits, so a closed terminal or a Ctrl-C never takes every project's
 * pages down.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPort, startOneServer } from "./one-server.mjs";
import { runningServer } from "./registry.mjs";
import { storeHome } from "./store.mjs";

const BIN = fileURLToPath(new URL("../bin/galley.mjs", import.meta.url));
export const LABEL = "dev.galley.server";

const USAGE = `Usage: galley serve
       galley launchd install|uninstall

serve runs galley's one server in the foreground, with no worktree opened
until a link asks for one. When a galley server already runs, it waits for
that one to exit and then takes over.

launchd install writes a launch agent (~/Library/LaunchAgents/${LABEL}.plist)
that runs galley serve at login and starts it again whenever it exits, and
loads it now. Its output goes to ~/.galley/logs/launchd.log. uninstall
unloads and removes it.
`;

function escapeXml(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

/**
 * The launch agent's plist: node running `galley serve`, kept alive, with
 * the PATH it was installed from (git and the stacking tools must be on it)
 * and galley's settings.
 */
export function launchAgentPlist({ node = process.execPath, bin = BIN, env = process.env, home = storeHome(env) } = {}) {
  const variables = { PATH: env.PATH ?? "/usr/bin:/bin", ...Object.fromEntries(Object.entries(env).filter(([k]) => /^GALLEY_/.test(k))) };
  const vars = Object.entries(variables)
    .map(([k, v]) => `      <key>${escapeXml(k)}</key>\n      <string>${escapeXml(v)}</string>`)
    .join("\n");
  const log = path.join(home, "logs", "launchd.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${LABEL}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${escapeXml(node)}</string>
      <string>--disable-warning=ExperimentalWarning</string>
      <string>${escapeXml(bin)}</string>
      <string>serve</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${vars}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${escapeXml(log)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(log)}</string>
  </dict>
</plist>
`;
}

// How often serve looks again for a running server to exit, before taking over.
const TAKE_OVER_POLL_MS = 5000;

/**
 * Runs `galley serve` and returns an exit code only for a malformed command
 * or --help. Otherwise it serves until a signal ends the process: at once,
 * or once the galley server already running exits. (Exiting while another
 * runs would only have launchd start it again every few seconds.)
 */
export async function runServe(args, { out = process.stdout, err = process.stderr } = {}) {
  if (args[0] === "--help" || args[0] === "-h") {
    out.write(USAGE);
    return 0;
  }
  if (args.length) {
    err.write(`galley serve: takes no arguments.\n\n${USAGE}`);
    return 2;
  }
  let running = runningServer(storeHome());
  if (running) out.write(`galley already runs (pid ${running.pid}); serving once it exits\n`);
  while (running) {
    await new Promise((resolve) => setTimeout(resolve, TAKE_OVER_POLL_MS));
    running = runningServer(storeHome());
  }
  const started = await startOneServer({ dir: null, port: defaultPort(), prog: "galley serve" });
  out.write(`galley serving every worktree at ${started.origin}/\n`);
  // Served until a signal ends the process; startOneServer withdraws the announcement on exit.
  return new Promise(() => {});
}

/** Runs `galley launchd <install|uninstall>` and returns the exit code. */
export function runLaunchd(args, { out = process.stdout, err = process.stderr, agents = path.join(os.homedir(), "Library", "LaunchAgents"), launchctl = defaultLaunchctl } = {}) {
  const [verb] = args;
  if (verb === "--help" || verb === "-h") {
    out.write(USAGE);
    return 0;
  }
  if (args.length !== 1 || !["install", "uninstall"].includes(verb)) {
    err.write(`galley launchd: say install or uninstall.\n\n${USAGE}`);
    return 2;
  }
  const plist = path.join(agents, `${LABEL}.plist`);
  // Unloaded first either way, so installing again replaces an agent from an older galley.
  launchctl(["bootout", `gui/${process.getuid()}/${LABEL}`], { quiet: true });
  if (verb === "uninstall") {
    fs.rmSync(plist, { force: true });
    out.write(`Removed ${plist}. galley runs only when a command starts it now.\n`);
    return 0;
  }
  fs.mkdirSync(agents, { recursive: true });
  fs.mkdirSync(path.join(storeHome(), "logs"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(plist, launchAgentPlist());
  launchctl(["bootstrap", `gui/${process.getuid()}`, plist]);
  out.write(`Installed ${plist}: galley serve runs now, at every login, and again whenever it exits.\n`);
  return 0;
}

function defaultLaunchctl(args, { quiet = false } = {}) {
  try {
    execFileSync("launchctl", args, { stdio: quiet ? "ignore" : "inherit" });
  } catch (error) {
    if (!quiet) throw error;
  }
}

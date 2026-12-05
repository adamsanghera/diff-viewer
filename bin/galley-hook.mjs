#!/usr/bin/env node
// Claude Code's hook for galley: records the session's state from the event on stdin (lib/sessions.mjs).
// It loads nothing else, since it runs on every tool call, and never fails the host: errors go to stderr, exit 0.
import { homeDir } from "../lib/env.mjs";
import { recordHookEvent } from "../lib/sessions.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    // CLAUDE_PID names the host, so a session whose host died can be told apart; the hook's own parent may be a shell.
    const pid = Number(process.env.CLAUDE_PID) || null;
    recordHookEvent(homeDir(), JSON.parse(input), { pid });
  } catch (err) {
    process.stderr.write(`galley-hook: ${err.message}\n`);
  }
});

/**
 * `galley hook install`: prints the Claude Code settings that run galley's
 * hook (bin/galley-hook.mjs), so the home page can show each session's
 * state. It prints them rather than editing settings.json, which is the
 * human's file.
 */
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../bin/galley-hook.mjs", import.meta.url));
// The events lib/sessions.mjs reads; tool events match every tool.
const EVENTS = [
  ["UserPromptSubmit", null],
  ["PostToolUse", "*"],
  ["PermissionRequest", "*"],
  ["Stop", null],
  ["SessionEnd", null],
];

/** The settings.json fragment that runs the hook on each event galley reads. */
export function hookSettings(command = HOOK) {
  const hooks = {};
  for (const [event, matcher] of EVENTS) {
    hooks[event] = [{ ...(matcher && { matcher }), hooks: [{ type: "command", command }] }];
  }
  return { hooks };
}

const USAGE = `Usage: galley hook install

Prints the Claude Code settings that run galley's hook, which tells galley's
home page what each session is doing: working, waiting for you to allow a
tool, or stopped. Merge them into the "hooks" of ~/.claude/settings.json
(every project) or a project's .claude/settings.json. galley never edits
those files itself.
`;

/** Runs `galley hook <args>` and returns the exit code. */
export function runHook(args, { out = process.stdout, err = process.stderr } = {}) {
  if (args[0] === "--help" || args[0] === "-h") {
    out.write(USAGE);
    return 0;
  }
  if (args[0] !== "install" || args.length > 1) {
    err.write(`galley hook: ${args.length ? `unknown "${args.join(" ")}"` : "say what to do"}.\n\n${USAGE}`);
    return 2;
  }
  out.write(`${JSON.stringify(hookSettings(), null, 2)}\n`);
  err.write(`Merge these into the "hooks" of ~/.claude/settings.json. They run ${HOOK}.\n`);
  return 0;
}

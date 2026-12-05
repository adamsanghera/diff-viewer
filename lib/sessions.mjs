/**
 * What each agent session is doing, as its host's hooks report it, so the
 * home page can say which are working, which wait for a permission, and
 * which have stopped. One file per session under ~/.galley/sessions/,
 * written by bin/galley-hook.mjs from Claude Code's hook events
 * (https://code.claude.com/docs/en/hooks), and read here. No transcript
 * is ever read.
 *
 *   UserPromptSubmit, PostToolUse   working
 *   PermissionRequest               permission (waiting for the human to allow a tool)
 *   Stop                            idle (the turn ended)
 *   SessionEnd                      the file goes
 *
 * Events from a subagent carry an agent_id. They mean its parent is still
 * at work, so they refresh the file's time but never change its state,
 * except a permission prompt, which stops the whole session as surely.
 *
 * The file is the contract: anything that writes {session, state, cwd,
 * since} here shows up, whatever host it runs in.
 */
import fs from "node:fs";
import path from "node:path";

export const STATES = { working: "working", permission: "permission", idle: "idle" };

const STATE_BY_EVENT = {
  UserPromptSubmit: STATES.working,
  PostToolUse: STATES.working,
  PermissionRequest: STATES.permission,
  Stop: STATES.idle,
};

// A session whose host can't be checked is trusted for this long since its last event.
const UNCHECKED_MS = 12 * 3_600_000;

function sessionsDir(home) {
  return path.join(home, "sessions");
}

function fileOf(home, session) {
  // Session ids are uuids; anything else is made safe for a file name.
  return path.join(sessionsDir(home), `${String(session).replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Records one hook event, `payload` as Claude Code sends it on stdin, for
 * the host process `pid` (null when unknown). Returns the state written,
 * "ended", or null for an event that changes nothing.
 */
export function recordHookEvent(home, payload, { pid = null, now = new Date() } = {}) {
  const session = payload?.session_id;
  const event = payload?.hook_event_name;
  if (!session || !event) return null;
  const file = fileOf(home, session);
  if (event === "SessionEnd") {
    fs.rmSync(file, { force: true });
    return "ended";
  }
  const state = STATE_BY_EVENT[event];
  if (!state) return null;
  let previous = null;
  try {
    previous = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  // A subagent's event keeps its parent's state, place and tool, and only says it is still at work; its permission prompt is the exception.
  const keepsState = Boolean(payload.agent_id) && state !== STATES.permission;
  let next;
  if (keepsState) {
    next = { session, state: previous?.state ?? STATES.working, cwd: previous?.cwd ?? payload.cwd ?? null, tool: previous?.tool ?? null };
  } else {
    next = { session, state, cwd: payload.cwd ?? previous?.cwd ?? null, tool: state === STATES.permission ? (payload.tool_name ?? null) : null };
  }
  next.since = now.toISOString();
  next.pid = pid ?? previous?.pid ?? null;
  fs.mkdirSync(sessionsDir(home), { recursive: true, mode: 0o700 });
  // Written whole and renamed into place, so a reader never sees half a file.
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next));
  fs.renameSync(temp, file);
  return next.state;
}

/**
 * The sessions still running, newest event first. A session whose host
 * process is gone is dropped (its file removed); one with no process to
 * check is kept for UNCHECKED_MS after its last event and then marked
 * `stale`, since a host that crashed never sent SessionEnd.
 */
export function liveSessions(home, { now = Date.now() } = {}) {
  let names;
  try {
    names = fs.readdirSync(sessionsDir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const sessions = [];
  for (const name of names) {
    const file = path.join(sessionsDir(home), name);
    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (entry.pid && !alive(entry.pid)) {
      fs.rmSync(file, { force: true });
      continue;
    }
    sessions.push({ ...entry, stale: !entry.pid && now - Date.parse(entry.since) > UNCHECKED_MS });
  }
  return sessions.sort((a, b) => b.since.localeCompare(a.since));
}

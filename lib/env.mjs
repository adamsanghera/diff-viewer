/**
 * Settings from the environment. galley was diffview, and its docs view was
 * mdview, so each GALLEY_<NAME> still falls back to DIFFVIEW_<NAME> and then
 * MDVIEW_<NAME>: agents and shells set up before the merge keep working.
 */
import os from "node:os";
import path from "node:path";

const PREFIXES = ["GALLEY_", "DIFFVIEW_", "MDVIEW_"];

/** GALLEY_<name>, else DIFFVIEW_<name>, else MDVIEW_<name>, else undefined. Empty counts as unset. */
export function setting(name, env = process.env) {
  for (const prefix of PREFIXES) if (env[prefix + name]) return env[prefix + name];
  return undefined;
}

/**
 * The folder holding galley's one store and the registry of running
 * viewers, for both views: GALLEY_HOME (or an older name for it), else
 * ~/.galley. The stores diffview and mdview kept before (~/.diffview,
 * ~/.mdview) are left as they are, unread.
 */
export function homeDir(env = process.env, home = os.homedir()) {
  return setting("HOME", env) || path.join(home, ".galley");
}

/**
 * Settings from the environment. galley was diffview, so each GALLEY_<NAME>
 * still falls back to DIFFVIEW_<NAME>: agents and shells set up before the
 * rename keep working.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** GALLEY_<name>, else DIFFVIEW_<name>, else undefined. Empty counts as unset. */
export function setting(name, env = process.env) {
  return env[`GALLEY_${name}`] || env[`DIFFVIEW_${name}`] || undefined;
}

/** Both names of a setting, as tests and help text clear or show them. */
export function settingNames(name) {
  return [`GALLEY_${name}`, `DIFFVIEW_${name}`];
}

/**
 * The folder holding the store and the registry of running viewers:
 * GALLEY_HOME (or DIFFVIEW_HOME), else ~/.galley once it exists, else
 * ~/.diffview while it holds an older store, else ~/.galley.
 *
 * Nothing moves the store yet, so comments made before the rename stay
 * where they are and every viewer and CLI keeps finding them.
 */
export function homeDir(env = process.env, home = os.homedir()) {
  const set = setting("HOME", env);
  if (set) return set;
  const galley = path.join(home, ".galley");
  const diffview = path.join(home, ".diffview");
  if (!fs.existsSync(galley) && fs.existsSync(diffview)) return diffview;
  return galley;
}

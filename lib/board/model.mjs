/**
 * A project board: the plan for one piece of work as cards, the steps and
 * PRs it takes, each with a status and the cards it waits on. The shape is
 * the one the hand-kept board.html files used, so those boards load as
 * they are:
 *
 *   { title, repo?, stack?, links?: [{label, url}],   repo: the GitHub repo cards' PRs are in
 *     statuses: [{id, label, done?}],         columns, left to right; one is done
 *     phases:   [{id, label, color}],         groups of cards
 *     items:    [{id, label?, kind?, phase?, title, status, deps: [ids], pr?, repo?, note?}] }
 *
 * A card's id is a number or a string; `label`, when given, is what people
 * call it ("6a" for id 6.5). kind "op" marks a step someone does by hand,
 * not a PR. A card's `pr` links into its own `repo`, or else the board's. Everything here is pure: validate() checks a whole board, and
 * the rest find and change cards in a copy (originRepo alone reads git).
 */
import { execFileSync } from "node:child_process";

export class BoardError extends Error {}

/** The columns a new board starts with: those the first boards settled on. */
export const DEFAULT_STATUSES = [
  { id: "blocked", label: "Blocked" },
  { id: "todo", label: "Not started" },
  { id: "doing", label: "In progress" },
  { id: "review", label: "Local review (galley)" },
  { id: "pr", label: "PR open" },
  { id: "merged", label: "Merged", done: true },
];

const COLOR = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;
// Every field a card may have, so a misspelt one (op: true for kind: "op") is caught rather than silently ignored.
const CARD_FIELDS = new Set(["id", "label", "kind", "phase", "title", "status", "deps", "pr", "repo", "note"]);

/** A new, empty board, its cards' PRs in `repo` when given. */
export function emptyBoard(title, repo = null) {
  return { title, ...(repo && { repo }), statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), phases: [], items: [] };
}

/**
 * The https URL of a GitHub repo a git remote points at, or null for one
 * that isn't GitHub's: both git@github.com:owner/repo.git and
 * https://github.com/owner/repo(.git) read as https://github.com/owner/repo.
 */
export function githubRepoUrl(remote) {
  const match = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remote?.trim() ?? "");
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}

/** The GitHub repo the git worktree at `top` has as its origin remote, or null (no origin, not GitHub, not a repo). */
export function originRepo(top) {
  try {
    return githubRepoUrl(execFileSync("git", ["remote", "get-url", "origin"], { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return null;
  }
}

/** The URL of card `item`'s PR, from its own repo or the board's, or null when there is no PR or no repo to put it in. */
export function prUrl(board, item) {
  const repo = item.repo ?? board.repo;
  return item.pr && repo ? `${repo}/pull/${item.pr}` : null;
}

/** What people call a card: its label, or its id. */
export function cardName(item) {
  return String(item.label ?? item.id);
}

function uniqueIds(list, what) {
  const seen = new Set();
  for (const entry of list) {
    if (entry.id === undefined || entry.id === null || entry.id === "") throw new BoardError(`Every ${what} needs an id.`);
    const key = String(entry.id);
    if (seen.has(key)) throw new BoardError(`Two ${what}s share the id ${key}.`);
    seen.add(key);
  }
}

/**
 * Throws a BoardError saying what is wrong with `board`, the first thing
 * found: a missing or repeated id, a status or phase no card may use, a
 * dependency on a card that isn't there, or cards that wait on each other.
 * Returns the board when it is sound.
 */
export function validate(board) {
  if (!board || typeof board !== "object" || Array.isArray(board)) throw new BoardError("A board is a JSON object.");
  if (typeof board.title !== "string" || !board.title.trim()) throw new BoardError("A board needs a title.");
  for (const field of ["statuses", "phases", "items"]) {
    if (!Array.isArray(board[field])) throw new BoardError(`A board's ${field} is a list.`);
  }
  if (!board.statuses.length) throw new BoardError("A board needs at least one status.");
  uniqueIds(board.statuses, "status");
  uniqueIds(board.phases, "phase");
  uniqueIds(board.items, "card");
  for (const [where, url] of [["The board's repo", board.repo], ...board.items.map((i) => [`Card ${cardName(i)}'s repo`, i.repo])]) {
    if (url !== undefined && !/^https?:\/\/[^\s]+$/.test(url)) throw new BoardError(`${where} must be a repo's https URL, like https://github.com/owner/repo, not ${url}.`);
  }
  for (const phase of board.phases) {
    if (phase.color !== undefined && !COLOR.test(phase.color)) throw new BoardError(`Phase ${phase.id}'s color must look like #0ea5e9, not ${phase.color}.`);
  }
  const names = new Map();
  for (const item of board.items) {
    const name = cardName(item);
    if (names.has(name) && names.get(name) !== item) throw new BoardError(`Two cards are both called ${name}.`);
    names.set(name, item);
  }
  // A label that is another card's id would make "3" mean one card to people and another to deps.
  const byId = new Map(board.items.map((i) => [String(i.id), i]));
  for (const item of board.items) {
    const other = item.label !== undefined && byId.get(String(item.label));
    if (other && other !== item) throw new BoardError(`Card ${item.id}'s label ${item.label} is card ${other.id}'s id.`);
  }

  for (const item of board.items) {
    const unknown = Object.keys(item).filter((k) => !CARD_FIELDS.has(k));
    if (unknown.length) {
      const hint = unknown.includes("op") ? ' A step done by hand is kind: "op".' : "";
      throw new BoardError(`Card ${cardName(item)} has ${unknown.map((k) => `"${k}"`).join(", ")}, which a card can't have: ${[...CARD_FIELDS].join(", ")}.${hint}`);
    }
  }

  const statuses = new Set(board.statuses.map((s) => s.id));
  const phases = new Set(board.phases.map((p) => p.id));
  const ids = new Set(board.items.map((i) => String(i.id)));
  for (const item of board.items) {
    const name = cardName(item);
    if (typeof item.title !== "string" || !item.title.trim()) throw new BoardError(`Card ${name} needs a title.`);
    if (!statuses.has(item.status)) throw new BoardError(`Card ${name}'s status ${item.status} is not one of ${[...statuses].join(", ")}.`);
    if (item.phase !== undefined && !phases.has(item.phase)) throw new BoardError(`Card ${name}'s phase ${item.phase} is not one of ${[...phases].join(", ") || "the board's (it has none)"}.`);
    if (!Array.isArray(item.deps)) throw new BoardError(`Card ${name}'s deps is a list.`);
    for (const dep of item.deps) {
      if (!ids.has(String(dep))) throw new BoardError(`Card ${name} waits on ${dep}, which is not on the board.`);
    }
  }
  const cycle = findCycle(board.items);
  if (cycle) throw new BoardError(`Cards wait on each other in a circle: ${cycle.join(" → ")}.`);
  return board;
}

/** A circle of cards waiting on each other, by name, or null. */
function findCycle(items) {
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const state = new Map(); // id -> "visiting" | "done"
  const trail = [];
  const visit = (id) => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "visiting") return [...trail.slice(trail.indexOf(id)), id].map((x) => cardName(byId.get(x)));
    state.set(id, "visiting");
    trail.push(id);
    for (const dep of byId.get(id).deps) {
      const found = visit(String(dep));
      if (found) return found;
    }
    trail.pop();
    state.set(id, "done");
    return null;
  };
  for (const id of byId.keys()) {
    const found = visit(id);
    if (found) return found;
  }
  return null;
}

/** The card `ref` names, by label or id, or a BoardError listing the cards there are. */
export function findCard(board, ref) {
  const wanted = String(ref);
  const item = board.items.find((i) => cardName(i) === wanted) ?? board.items.find((i) => String(i.id) === wanted);
  if (!item) throw new BoardError(`No card ${wanted} on this board. It has: ${board.items.map(cardName).join(", ") || "none yet"}.`);
  return item;
}

/** The ids `refs` (card names or ids) point at, for a card's deps. */
export function depIds(board, refs) {
  return refs.map((ref) => findCard(board, ref).id);
}

/**
 * A copy of `board` with `changes` made to the card `ref` names: any of
 * title, status, phase, pr, repo, note, label, kind and deps (as card
 * names). A change to null removes that field. Throws on an unknown card.
 */
export function updateCard(board, ref, changes) {
  const next = structuredClone(board);
  const item = findCard(next, ref);
  for (const [field, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (field === "deps") item.deps = depIds(next, value);
    else if (value === null) delete item[field];
    else item[field] = value;
  }
  return next;
}

/** A copy of `board` with `card` added, its deps given as card names. Its id is the next whole number unless it has one. */
export function addCard(board, card) {
  const next = structuredClone(board);
  // Ids that read as numbers count, so a board imported with "1", "2" gets 3, not a second 1.
  const numbers = next.items.map((i) => Number(i.id)).filter(Number.isFinite);
  const id = card.id ?? (numbers.length ? Math.floor(Math.max(...numbers)) + 1 : 1);
  const item = { id, title: card.title, status: card.status ?? "todo", deps: depIds(next, card.deps ?? []) };
  for (const field of ["label", "kind", "phase", "pr", "repo", "note"]) if (card[field] !== undefined) item[field] = card[field];
  next.items.push(item);
  return next;
}

/**
 * How one card changed between two revisions of a board: a list of
 * "status todo → doing" style lines, ["added"] when it first appears,
 * ["removed"] when it goes, or [] when it didn't change.
 */
export function cardChanges(before, after, id) {
  const was = before?.items.find((i) => String(i.id) === String(id));
  const now = after?.items.find((i) => String(i.id) === String(id));
  if (!was && !now) return [];
  if (!was) return ["added"];
  if (!now) return ["removed"];
  const lines = [];
  for (const field of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const a = JSON.stringify(was[field]);
    const b = JSON.stringify(now[field]);
    if (a !== b) lines.push(`${field} ${a ?? "unset"} → ${b ?? "unset"}`);
  }
  return lines;
}

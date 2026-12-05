/**
 * `galley board`: an agent keeps its project's board, the plan as cards,
 * in galley's store. Run in the project's worktree; the project is the one
 * `.adam/<feat>/` folder with a board there, or the one --feat names.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { authorFrom, didYouMean, readFrom, readStdin, UsageError, when } from "../cli.mjs";
import { openRepo } from "../repo.mjs";
import { storeHome } from "../store.mjs";
import { rememberWorktree } from "../worktrees.mjs";
import { addCard, BoardError, cardChanges, cardName, findCard, updateCard } from "./model.mjs";
import { openBoardStore, projectKey } from "./store.mjs";

const USAGE = `Usage: galley board <verb> [options]

Keeps a project's board: its plan as cards, each a PR or a step someone
does by hand, with a status and the cards it waits on. The board lives in
galley's store, never in the repo, and every change is kept, so its history
can be read back. Run it in the project's worktree.

One session owns a board: the one that ran init. Only it changes the board.
Subagents never touch it.

Verbs:
  init [<feat>] [--title <t>] [--from <file>]
                     Start the board for .adam/<feat>/ in this worktree (the
                     only folder in .adam/ when there is one), empty or from a
                     board's JSON, such as a board.html's <script id="project">.
  show [--json]      The board as it reads now.
  add --title <t> [--status <s>] [--phase <p>] [--after <cards>] [--pr <n>]
      [--repo <url>] [--note <text>] [--label <name>] [--op] [--id <id>]
                     Add a card. --after lists the cards it waits on (6a,7).
                     --op marks a step done by hand, not a PR.
  set <card> [--status <s>] [--title <t>] [--phase <p>] [--after <cards>]
      [--pr <n>] [--repo <url>] [--note <text>] [--label <name>]
                     Change a card. An empty value (--note "") removes it.
  put --from <file>  Replace the whole board with a board's JSON, for big
                     reshuffles. (--from - reads stdin.)
  history [<card>]   Every revision, or how one card changed over them.
  take-over          Make this session the board's owner, when it now leads
                     the work.

Options:
      --feat <name>  The project, when this worktree has several boards.
      --json         Print JSON instead of text.
  -h, --help         Show this help.

Exit codes: 0 done, 1 refused (an unknown card, a board that doesn't hold
together, a session that doesn't own the board), 2 malformed command.
`;

const OPTIONS = {
  feat: { type: "string" },
  title: { type: "string" },
  from: { type: "string" },
  status: { type: "string" },
  phase: { type: "string" },
  after: { type: "string" },
  pr: { type: "string" },
  repo: { type: "string" },
  note: { type: "string" },
  label: { type: "string" },
  id: { type: "string" },
  op: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

const ARITY = { init: [0, 1], show: [0, 0], add: [0, 0], set: [1, 1], put: [0, 0], history: [0, 1], "take-over": [0, 0] };

/** A card id from the command line: a number when it reads as one, as the first boards' ids are. */
function idFrom(text) {
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
}

function listFrom(text) {
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}

/** --pr's value as a number, or null to remove it. */
function prFrom(text) {
  if (text === "") return null;
  if (!/^\d+$/.test(text)) throw new UsageError(`--pr must be a PR number, not ${text}`);
  return Number(text);
}

/** The card fields the flags set, for add and set. "" becomes null, which set reads as "remove". */
function cardFields(values) {
  const optional = (text) => (text === undefined ? undefined : text === "" ? null : text);
  return {
    title: values.title,
    status: values.status,
    phase: optional(values.phase),
    note: optional(values.note),
    label: optional(values.label),
    repo: optional(values.repo),
    pr: values.pr === undefined ? undefined : prFrom(values.pr),
    deps: values.after === undefined ? undefined : listFrom(values.after),
  };
}

/** The boards' JSON in `file`: a board, or a board.html whose <script id="project"> holds one. */
async function boardFrom(from, stdin) {
  const text = await readFrom(from, stdin);
  const embedded = /<script type="application\/json" id="project">([\s\S]*?)<\/script>/.exec(text);
  try {
    return JSON.parse(embedded ? embedded[1] : text);
  } catch (err) {
    throw new UsageError(`${from} holds no board's JSON: ${err.message}`);
  }
}

/** The feat folders under the worktree's .adam/. */
function featFolders(top) {
  try {
    return fs
      .readdirSync(path.join(top, ".adam"), { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** The project a verb other than init acts on: --feat's, or the worktree's only one. Throws a BoardError naming the choices. */
export function projectFor(store, top, feat) {
  if (feat) {
    const project = store.project(projectKey(top, feat));
    if (!project) throw new BoardError(`${feat} has no board in ${top}. Start one with galley board init ${feat}.`);
    return project;
  }
  const projects = store.projects({ worktree: top });
  if (projects.length === 1) return projects[0];
  if (!projects.length) throw new BoardError(`No board in ${top} yet. Start one with galley board init.`);
  throw new BoardError(`${top} has boards for ${projects.map((p) => p.feat).join(", ")}. Pick one with --feat.`);
}

/** The board as text: its title, then each column's cards with what they wait on. */
function describe(project, latest) {
  const { board } = latest;
  const lines = [`${board.title} · ${project.feat} · v${latest.seq}, ${when(latest.writtenAt)} by ${latest.author}`];
  const byId = new Map(board.items.map((i) => [String(i.id), i]));
  for (const status of board.statuses) {
    const cards = board.items.filter((i) => i.status === status.id);
    if (!cards.length) continue;
    lines.push("", `${status.label} (${cards.length})`);
    for (const card of cards) {
      const after = card.deps.length ? ` · after ${card.deps.map((d) => cardName(byId.get(String(d)))).join(", ")}` : "";
      const pr = card.pr ? ` · #${card.pr}` : "";
      lines.push(`  ${cardName(card)}. ${card.title}${card.kind === "op" ? " (by hand)" : ""}${pr}${after}`);
    }
  }
  if (!board.items.length) lines.push("", "No cards yet. Add one with galley board add --title ...");
  return `${lines.join("\n")}\n`;
}

/** How the board changed in each revision, or how one card did. */
function describeHistory(history, ref) {
  const lines = [];
  for (const [i, revision] of history.entries()) {
    const before = i ? history[i - 1].board : null;
    let changes;
    if (ref === undefined) {
      const ids = new Set([...(before?.items ?? []), ...revision.board.items].map((c) => String(c.id)));
      changes = [...ids].flatMap((id) => cardChanges(before, revision.board, id).map((c) => `${cardName([...revision.board.items, ...(before?.items ?? [])].find((x) => String(x.id) === id))}: ${c}`));
    } else {
      const card = [...revision.board.items, ...(before?.items ?? [])].find((c) => cardName(c) === String(ref) || String(c.id) === String(ref));
      changes = card ? cardChanges(before, revision.board, card.id) : [];
      if (!changes.length) continue;
    }
    lines.push(`v${revision.seq} · ${when(revision.writtenAt)} · ${revision.author}${changes.length ? "" : " · no card changed"}`, ...changes.map((c) => `  ${c}`));
  }
  if (ref !== undefined && !lines.length) return `No revision changed card ${ref}.\n`;
  return `${lines.join("\n")}\n`;
}

async function run(verb, positionals, values, { env, cwd, stdin, out }) {
  const repo = await openRepo(cwd).catch(() => {
    throw new UsageError(`Not inside a git repo: ${cwd}`);
  });
  const home = storeHome(env);
  const author = authorFrom({}, env);
  const store = await openBoardStore(home);
  try {
    if (verb === "init") {
      const folders = featFolders(repo.top);
      const feat = positionals[0] ?? (folders.length === 1 ? folders[0] : null);
      if (!feat) {
        throw new UsageError(
          folders.length ? `Name the project: galley board init <feat>, one of ${folders.join(", ")}.` : `Name the project: galley board init <feat>. ${repo.top} has no .adam/ folders yet.`,
        );
      }
      if (!/^[A-Za-z0-9._-]+$/.test(feat) || feat.startsWith(".")) throw new UsageError(`A project's name is a folder name, like fix-login, not ${feat}`);
      const board = values.from ? await boardFrom(values.from, stdin) : null;
      const project = store.init({ worktree: repo.top, feat, title: values.title, board, author });
      rememberWorktree(home, repo);
      const json = { project, ...store.latest(project.key) };
      return { json, text: `Started the board for ${feat}${project.owner ? `, owned by session ${project.owner}` : ""}.\n${describe(project, json)}` };
    }

    const project = projectFor(store, repo.top, values.feat);
    const latest = store.latest(project.key);
    const write = (board, what) => {
      const seq = store.write(project.key, board, author);
      const now = store.latest(project.key);
      return { json: { project, ...now }, text: `${what} Board v${seq}.\n` };
    };

    if (verb === "show") return { json: { project, ...latest }, text: describe(project, latest) };
    if (verb === "history") {
      const history = store.history(project.key);
      if (positionals[0] !== undefined) findCard(latest.board, positionals[0]);
      return { json: { project, history }, text: describeHistory(history, positionals[0]) };
    }
    if (verb === "take-over") {
      store.takeOver(project.key, author);
      return { json: { project: store.project(project.key) }, text: `Session ${author.session} owns the board for ${project.feat} now.\n` };
    }
    if (verb === "put") {
      if (!values.from) throw new UsageError("put needs the new board: --from <file>, or --from - for stdin");
      return write(await boardFrom(values.from, stdin), "Replaced the board.");
    }
    if (verb === "add") {
      if (!values.title?.trim()) throw new UsageError("add needs a --title");
      const fields = cardFields(values);
      const card = { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null)), kind: values.op ? "op" : undefined };
      if (values.id !== undefined) card.id = idFrom(values.id);
      const board = addCard(latest.board, card);
      return write(board, `Added card ${cardName(board.items.at(-1))}.`);
    }
    if (verb === "set") {
      const changes = cardFields(values);
      if (values.op !== undefined) changes.kind = values.op ? "op" : null;
      if (Object.values(changes).every((v) => v === undefined)) throw new UsageError("set needs something to change: --status, --title, --note, ...");
      if (changes.title === "") throw new UsageError("A card can't lose its title.");
      const ref = positionals[0];
      return write(updateCard(latest.board, ref, changes), `Changed card ${ref}.`);
    }
    throw new UsageError(`unknown verb "${verb}"`);
  } finally {
    store.close();
  }
}

/** Runs `galley board <args>` and returns the exit code. */
export async function runBoard(args, { out = process.stdout, err = process.stderr, env = process.env, cwd = process.cwd(), stdin = readStdin } = {}) {
  const [verb, ...rest] = args;
  if (!verb || verb === "--help" || verb === "-h") {
    out.write(USAGE);
    return verb ? 0 : 2;
  }
  if (!(verb in ARITY)) {
    err.write(`galley board: unknown verb "${verb}".${didYouMean(verb, Object.keys(ARITY))} See galley board --help.\n`);
    return 2;
  }
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: OPTIONS }));
  } catch (error) {
    err.write(`galley board: ${error.message}. See galley board --help.\n`);
    return 2;
  }
  if (values.help) {
    out.write(USAGE);
    return 0;
  }
  const [min, max] = ARITY[verb];
  if (positionals.length < min || positionals.length > max) {
    err.write(`galley board ${verb}: takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? "" : "s"}, not ${positionals.length}. See galley board --help.\n`);
    return 2;
  }
  try {
    const result = await run(verb, positionals, values, { env, cwd, stdin, out });
    out.write(values.json ? `${JSON.stringify(result.json, null, 2)}\n` : result.text);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      err.write(`galley board ${verb}: ${error.message}\n`);
      return 2;
    }
    if (error instanceof BoardError) {
      err.write(`galley board ${verb}: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

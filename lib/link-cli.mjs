/**
 * `galley link`: prints the link to a page on galley's one server, so an
 * agent never builds a URL itself. Run it in the worktree the link is about.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { projectFor } from "./board/cli.mjs";
import { cardName, findCard } from "./board/model.mjs";
import { namesOf } from "./board/names.mjs";
import { BoardError, openBoardStore } from "./board/store.mjs";
import { UsageError } from "./cli.mjs";
import { defaultPort } from "./one-server.mjs";
import { runningServer } from "./registry.mjs";
import { openRepo } from "./repo.mjs";
import { openStore, storeHome } from "./store.mjs";
import { docPath } from "./doc-links.mjs";
import { threadPath } from "./thread-links.mjs";
import { rememberWorktree } from "./worktrees.mjs";

const USAGE = `Usage: galley link [what] [--feat <name>] [--json]

Prints the link to a page on galley's one server. Give the human one
whenever you ask for something.

What:
  (nothing)          This worktree's project board.
  --card <card>      One card on it, with its chain traced.
  --branch <name>    A branch's diff, in its stack. --overview for the stack's
                     overview page instead.
  --doc <path>       A Markdown doc in this worktree, in its project's docs when
                     a project's document root holds it.
  --thread <id>      Any thread, on a diff, a description, a doc or a card's
                     ask: the page opens on it. To point at lines, start a thread on them
                     (galley comments add) and link that.

Options:
      --feat <name>  The project, when this worktree has several boards.
      --json         Print {url} as JSON.
  -h, --help         Show this help.

When galley isn't running, the link is to its usual port, and galley says
so on stderr: run galley to start it.

Exit codes: 0 printed, 1 nothing by that name (card, project, thread),
2 malformed command.
`;

/** The path a link points at, relative to the server's root. */
async function pathFor(values, { cwd, home }) {
  const asked = ["card", "branch", "doc", "thread"].filter((k) => values[k] !== undefined);
  if (asked.length > 1) throw new UsageError(`link one thing at a time, not --${asked.join(" and --")}`);

  if (values.thread !== undefined) {
    if (!/^\d+$/.test(values.thread)) throw new UsageError(`--thread is a thread's number, not ${values.thread}`);
    const store = await openStore(home);
    const boards = await openBoardStore(home);
    try {
      const target = threadPath({ store, home, boards }, Number(values.thread));
      if (!target) throw new BoardError(`No thread #${values.thread} in a worktree galley knows. Run galley in the thread's worktree once, so galley knows it.`);
      return target;
    } finally {
      store.close();
      boards.close();
    }
  }

  const repo = await openRepo(cwd).catch(() => {
    throw new UsageError(`Not inside a git repo: ${cwd}`);
  });
  const { name: worktree } = rememberWorktree(home, repo);
  const base = `/w/${encodeURIComponent(worktree)}`;
  if (values.branch !== undefined) {
    const params = values.overview ? new URLSearchParams({ stack: values.branch, overview: "" }) : new URLSearchParams({ branch: values.branch });
    return `${base}/view?${params}`;
  }
  if (values.doc !== undefined) {
    const abs = path.resolve(cwd, values.doc);
    if (!fs.existsSync(abs)) throw new BoardError(`No such doc: ${abs}`);
    if (path.relative(fs.realpathSync(repo.top), fs.realpathSync(abs)).startsWith("..")) throw new UsageError(`${abs} is outside this worktree, ${repo.top}`);
    const boards = await openBoardStore(home);
    try {
      return docPath({ boards, home }, abs);
    } finally {
      boards.close();
    }
  }

  const boards = await openBoardStore(home);
  try {
    const project = projectFor(boards, repo.top, values.feat);
    const root = `/p/${encodeURIComponent(namesOf(boards.projects(), home).project.get(project.key))}/`;
    if (values.card === undefined) return root;
    const card = findCard(boards.latest(project.key).board, values.card);
    return `${root}card/${encodeURIComponent(cardName(card))}`;
  } finally {
    boards.close();
  }
}

/** Runs `galley link <args>` and returns the exit code. */
export async function runLink(args, { out = process.stdout, err = process.stderr, env = process.env, cwd = process.cwd() } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        card: { type: "string" },
        branch: { type: "string" },
        overview: { type: "boolean" },
        doc: { type: "string" },
        thread: { type: "string" },
        feat: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    err.write(`galley link: ${error.message}. See galley link --help.\n`);
    return 2;
  }
  if (values.help) {
    out.write(USAGE);
    return 0;
  }
  const home = storeHome(env);
  try {
    const target = await pathFor(values, { cwd, home });
    const running = runningServer(home);
    if (!running) err.write("galley isn't running, so this link won't open yet: run galley to start it.\n");
    const url = `http://127.0.0.1:${running?.port ?? defaultPort(env)}${target}`;
    out.write(values.json ? `${JSON.stringify({ url })}\n` : `${url}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      err.write(`galley link: ${error.message}\n`);
      return 2;
    }
    if (error instanceof BoardError) {
      err.write(`galley link: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

/** galley's command line: the stack viewer, and the review, comments and describe verbs. `galley docs` is lib/docs/main.mjs. */
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { runBoard } from "./board/cli.mjs";
import { runComments } from "./comments-cli.mjs";
import { runDescribe } from "./describe-cli.mjs";
import { runHook } from "./hook-cli.mjs";
import { runLink } from "./link-cli.mjs";
import { runLaunchd, runServe } from "./serve-cli.mjs";
import { runReview } from "./review-cli.mjs";
import { defaultPort, startOneServer } from "./one-server.mjs";
import { runningServer } from "./registry.mjs";
import { openRepo } from "./repo.mjs";
import { SOURCES } from "./stack.mjs";
import { storeHome } from "./store.mjs";
import { rememberWorktree } from "./worktrees.mjs";

if (process.argv[2] === "board") process.exit(await runBoard(process.argv.slice(3)));
if (process.argv[2] === "comments") process.exit(await runComments(process.argv.slice(3)));
if (process.argv[2] === "describe") process.exit(await runDescribe(process.argv.slice(3)));
if (process.argv[2] === "link") process.exit(await runLink(process.argv.slice(3)));
if (process.argv[2] === "hook") process.exit(runHook(process.argv.slice(3)));
if (process.argv[2] === "serve") process.exit(await runServe(process.argv.slice(3)));
if (process.argv[2] === "launchd") process.exit(runLaunchd(process.argv.slice(3)));
if (process.argv[2] === "review") process.exit(await runReview(process.argv.slice(3)));

const SOURCE_NAMES = SOURCES.map((s) => s.name);

const USAGE = `Usage: galley [repo-dir] [options]
       galley review [repo-dir] [options]
       galley comments <verb> [options]
       galley board <verb> [options]
       galley link [what] [options]
       galley hook install
       galley serve
       galley launchd install|uninstall
       galley describe [<file>] [options]
       galley docs [file-or-folder] [options]

Opens the stack of the checked-out branch in a local diff viewer: every
branch from trunk to the top, each with its own diff. Stacks made with
Graphite, Origin, gh stack, or plain git branches all work. One server
serves every worktree, each under /w/<name>/: when it already runs, galley
prints this worktree's link there and exits instead of starting another
(unless --port is given).

Agents hand a stack to review with "galley review", answer comments with
"galley comments", link descriptions with "galley describe", keep their
project's plan with "galley board", and print links to any page with
"galley link"; each takes --help. "galley docs" opens
Markdown docs in a reader instead (mdview, as it was called before it
joined galley).

Options:
  -b, --branch <name>        Open this branch's stack instead of the checked-out one.
      --stack-source <name>  Read stacks from one tool only: ${SOURCE_NAMES.join(", ")}.
  -p, --port <n>             Start a server of its own, trying this port first (default: 4600,
                             or GALLEY_PORT; moves up if taken).
      --no-open              Print the URL without opening a browser.
  -h, --help                 Show this help.

Environment:
  GALLEY_TRACE=1             Log every git call and how long it took.
                             (Each GALLEY_ setting also answers to DIFFVIEW_ and MDVIEW_.)`;

function fail(message) {
  console.error(`galley: ${message}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      branch: { type: "string", short: "b" },
      "stack-source": { type: "string" },
      port: { type: "string", short: "p" },
      "no-open": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
} catch (err) {
  fail(`${err.message}\n\n${USAGE}`);
}
const { values, positionals } = args;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const source = values["stack-source"];
if (source && !SOURCE_NAMES.includes(source)) fail(`--stack-source must be one of ${SOURCE_NAMES.join(", ")}`);
const port = values.port === undefined ? undefined : Number(values.port);
if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) fail(`--port must be a port number, not ${values.port}`);

/** The page for `branch`'s stack under `url`, a worktree's link, or the worktree's own start page. */
function linkTo(url, branch) {
  return branch ? `${url}view?branch=${encodeURIComponent(branch)}` : url;
}

function openInBrowser(url) {
  if (!values["no-open"]) spawn("open", [url], { stdio: "ignore", detached: true }).unref();
}

let repo;
try {
  repo = await openRepo(positionals[0] ?? ".");
} catch (err) {
  fail(err.message);
}
const home = storeHome();
const { name } = rememberWorktree(home, repo, { source: source ?? null });

// One server serves every worktree, so when it runs, hand out its link for this one instead of starting another.
const running = port === undefined ? runningServer(home) : null;
if (running) {
  const link = linkTo(`http://127.0.0.1:${running.port}/w/${encodeURIComponent(name)}/`, values.branch);
  console.log(`galley already running (pid ${running.pid}); it serves ${repo.top} too\n  ${link}`);
  openInBrowser(link);
  process.exit(0);
}

let started;
try {
  started = await startOneServer({ dir: repo.top, initialBranch: values.branch ?? null, source: source ?? null, port: port ?? defaultPort() });
} catch (err) {
  fail(err.message);
}
const link = linkTo(started.url, values.branch);
console.log(`galley serving ${started.repo.top}, and any worktree linked to it\n  ${link}`);
openInBrowser(link);

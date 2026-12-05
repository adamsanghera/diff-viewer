/**
 * The docs view's command line, as `galley docs` and as `mdview`, its name
 * before it joined galley: opens a Markdown file or folder in a local reader,
 * or with `comments` and `fields`, runs the verbs agents answer comments and
 * read form fields with.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { startServer } from "./server.mjs";
import { openStore, storeHome } from "./store.mjs";
import { register, runningServer } from "../registry.mjs";
import { defaultPort, startOneServer } from "../one-server.mjs";
import { openRepo } from "../repo.mjs";
import { rememberWorktree } from "../worktrees.mjs";
import { toPosix } from "./files.mjs";

const usage = (prog) => `Usage: ${prog} [file-or-folder] [options]
       ${prog} comments <verb> [options]
       ${prog} fields <verb> [options]

Opens a Markdown file or folder in a local reader. "${prog} comments --help"
lists the verbs agents use to read and answer comments, and "${prog} fields --help"
the ones for reading the form fields a human answers.

Options:
  -r, --root <dir>   Serve this folder (default: the folder you opened, or the file's folder).
                     Widen it to follow relative links into sibling folders.
  -p, --port <n>     First port to try (default: 4545; moves up if taken).
      --no-open      Print the URL without opening a browser.
  -h, --help         Show this help.`;

let prog = "mdview";

function fail(message) {
  console.error(`${prog}: ${message}`);
  process.exit(1);
}

async function view(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        root: { type: "string", short: "r" },
        port: { type: "string", short: "p" },
        "no-open": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    fail(`${err.message}\n\n${usage(prog)}`);
  }

  const { values, positionals } = args;
  if (values.help) {
    console.log(usage(prog));
    return;
  }

  const target = path.resolve(positionals[0] ?? ".");
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) fail(`no such file or folder: ${target}`);

  const root = path.resolve(values.root ?? (stat.isDirectory() ? target : path.dirname(target)));
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail(`--root is not a folder: ${root}`);

  const initial = toPosix(path.relative(root, target));
  if (initial === ".." || initial.startsWith("../") || path.isAbsolute(initial)) {
    fail(`${target} is outside --root ${root}`);
  }

  // Docs inside a repo are that worktree's, on galley's one server: linked there when it runs, or started here when it doesn't.
  const repo = !values.port && !values.root ? await openRepo(stat.isDirectory() ? target : path.dirname(target)).catch(() => null) : null;
  if (repo) {
    const { name } = rememberWorktree(storeHome(), repo);
    const rel = toPosix(path.relative(fs.realpathSync(repo.top), fs.realpathSync(target)));
    const docPath = `/w/${encodeURIComponent(name)}/docs/view/${rel.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
    const running = runningServer(storeHome());
    let link;
    if (running) {
      link = `http://127.0.0.1:${running.port}${docPath}`;
      console.log(`${prog}: galley already runs (pid ${running.pid}), and serves ${repo.top}'s docs`);
    } else {
      const started = await startOneServer({ dir: repo.top, port: defaultPort(), prog });
      link = `${started.origin}${docPath}`;
      console.log(`${prog}: galley serving ${repo.top}, and any worktree linked to it`);
    }
    console.log(`  ${link}`);
    if (!values["no-open"]) openInBrowser(link);
    return;
  }

  const port = values.port ? Number(values.port) : 4545;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`invalid port: ${values.port}`);

  const store = await openStore().catch((err) => {
    console.error(`${prog}: comments are off because the comment store did not open: ${err.message}`);
    return null;
  });
  const { url, port: listening } = await startServer({ root, initial, port, store });
  console.log(`${prog} serving ${root}`);
  console.log(`  ${url}`);

  if (store) {
    const unregister = register(storeHome(), { port: listening, root, view: "docs" });
    process.on("exit", unregister);
    // SIGHUP stays default, so a viewer started under nohup keeps running when its terminal goes.
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  }

  if (!values["no-open"]) openInBrowser(url);
}

function openInBrowser(url) {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(opener, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).unref();
}

/** Runs the docs view's command line with `argv` (what follows `prog` on the command line). */
export async function runDocs(argv, { name = "mdview" } = {}) {
  prog = name;
  if (argv[0] === "comments") {
    const { runComments } = await import("./comments-cli.mjs");
    process.exitCode = await runComments(argv.slice(1), { name: `${prog} comments` });
  } else if (argv[0] === "fields") {
    const { runFields } = await import("./fields-cli.mjs");
    process.exitCode = await runFields(argv.slice(1), { name: `${prog} fields` });
  } else {
    await view(argv);
  }
}

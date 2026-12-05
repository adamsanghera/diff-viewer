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
import { namesOf } from "../board/names.mjs";
import { findProject } from "../board/pages.mjs";
import { openBoardStore } from "../board/store.mjs";
import { docPath as docPathOf } from "../doc-links.mjs";
import { rememberWorktree } from "../worktrees.mjs";
import { toPosix } from "./files.mjs";

const usage = (prog) => `Usage: ${prog} [file-or-folder] [options]
       ${prog} comments <verb> [options]
       ${prog} fields <verb> [options]

Opens a Markdown file or folder in a local reader. "${prog} comments --help"
lists the verbs agents use to read and answer comments, and "${prog} fields --help"
the ones for reading the form fields a human answers.

Inside a repo, a doc opens on galley's one server: in the project whose
document root holds it, or in its worktree's docs.

Options:
      --project <name>  Open it in this project's docs, as its board's URL names
                     the project (/p/<name>/). A relative path is read from the
                     project's document root first, then from here.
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
        project: { type: "string" },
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

  if (values.project !== undefined) return openInProject(values.project, positionals[0] ?? ".", values);

  const target = path.resolve(positionals[0] ?? ".");
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) fail(`no such file or folder: ${target}`);

  const root = path.resolve(values.root ?? (stat.isDirectory() ? target : path.dirname(target)));
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail(`--root is not a folder: ${root}`);

  const initial = toPosix(path.relative(root, target));
  if (initial === ".." || initial.startsWith("../") || path.isAbsolute(initial)) {
    fail(`${target} is outside --root ${root}`);
  }

  // Docs inside a repo open on galley's one server, in the project whose document root holds them or else the worktree's docs: linked there when it runs, or started here when it doesn't.
  const repo = !values.port && !values.root ? await openRepo(stat.isDirectory() ? target : path.dirname(target)).catch(() => null) : null;
  if (repo) {
    rememberWorktree(storeHome(), repo);
    const boards = await openBoardStore().catch(() => null);
    const docPath = docPathOf({ boards, home: storeHome() }, target);
    boards?.close();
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

/** Prints (and opens) the link to `file` in project `name`'s docs, on the running server or one started here. */
async function openInProject(name, file, values) {
  const boards = await openBoardStore().catch((err) => fail(`the board store did not open: ${err.message}`));
  const project = findProject({ boards, home: storeHome() }, name);
  if (!project) {
    const known = boards.projects().map((p) => namesOf(boards.projects(), storeHome()).project.get(p.key));
    boards.close();
    fail(`no project ${name}. Projects: ${known.join(", ") || "none yet"}.`);
  }
  const root = fs.realpathSync(project.docs);
  const candidates = path.isAbsolute(file) ? [file] : [path.join(root, file), path.resolve(file)];
  const target = candidates.find((c) => fs.existsSync(c));
  boards.close();
  if (!target) fail(`no ${file} in ${name}'s docs (${root}), nor here.`);
  const real = fs.realpathSync(target);
  if (real !== root && !real.startsWith(root + path.sep)) fail(`${real} is outside ${name}'s document root, ${root}.`);
  const rel = path.relative(root, real).split(path.sep).filter(Boolean).map(encodeURIComponent).join("/");
  const docPath = `/p/${encodeURIComponent(name)}/docs/view/${rel}`;
  const running = runningServer(storeHome());
  const origin = running ? `http://127.0.0.1:${running.port}` : (await startOneServer({ dir: null, port: defaultPort(), prog })).origin;
  const link = `${origin}${docPath}`;
  console.log(link);
  if (!values["no-open"]) openInBrowser(link);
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

/**
 * Starting the one server every worktree's pages share, for the commands
 * that hand out links to them (`galley`, `galley docs`): it runs in the
 * process that started it, announced in the registry so later commands
 * link into it instead of starting another.
 */
import { setting } from "./env.mjs";
import { register } from "./registry.mjs";
import { startServer } from "./server.mjs";
import { openBoardStore } from "./board/store.mjs";
import { openStore as openDocsStore } from "./docs/store.mjs";
import { openStore, storeHome } from "./store.mjs";
import { ensureVendorBundle } from "./vendor.mjs";

/** The port the one server tries first, unless GALLEY_PORT says otherwise. */
export const DEFAULT_PORT = 4600;

/** GALLEY_PORT as a number, or DEFAULT_PORT. Throws on anything that is not a port. */
export function defaultPort(env = process.env) {
  const text = setting("PORT", env);
  if (text === undefined) return DEFAULT_PORT;
  const port = Number(text);
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`GALLEY_PORT must be a port number, not ${text}`);
  return port;
}

/**
 * Starts the one server in this process, with `dir`'s worktree open, and
 * announces it until the process exits. `prog` names the command in its
 * messages. Returns startServer()'s result.
 */
export async function startOneServer({ dir, initialBranch = null, source = null, port, prog = "galley" }) {
  await ensureVendorBundle();
  const home = storeHome();
  const store = await openStore().catch((err) => {
    console.error(`${prog}: comments are off because the comment store did not open: ${err.message}`);
    return null;
  });
  // The docs view's comments, on the same store, for each worktree's Markdown at /w/<name>/docs/.
  const docsStore = store && (await openDocsStore().catch(() => null));
  const boards = store && (await openBoardStore().catch(() => null));
  const started = await startServer({ dir, home, initialBranch, source, port, store, docsStore, boards });
  const unregister = register(home, { port: started.port, root: null, view: "galley" });
  process.on("exit", unregister);
  // SIGHUP stays default, so a server started under nohup keeps running when its terminal goes.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  return started;
}

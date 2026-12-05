/**
 * galley's one comment store: a peanut store in galley's home folder that
 * holds both views' comments, the diff view's (lib/peanut-app.mjs) and the
 * docs view's (lib/docs/peanut-app.mjs), and the project boards
 * (lib/board/peanut-app.mjs). Every process opens it with every app
 * registered, whichever view it serves, so each one migrates and reads
 * the same tables, and a CLI for one view never trips over the other's data.
 */
import fs from "node:fs";
import { openStore as openPeanut, Registry } from "peanut";
import { boardApp } from "./board/peanut-app.mjs";
import { mdviewApp } from "./docs/peanut-app.mjs";
import { diffviewApp } from "./peanut-app.mjs";

/** Opens the store in `home`, creating the folder on first use. */
export async function openGalleyPeanut(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  let peanut = null;
  // A description's linked file, read straight from the diff view's table, so any process can read a description revision.
  const linkedPath = (repo, entry) => peanut?.db.prepare("SELECT path FROM diffview_description_links WHERE repo = ? AND entry = ?").get(repo, entry)?.path ?? null;
  const registry = new Registry().register(diffviewApp({ linkedPath })).register(mdviewApp).register(boardApp);
  peanut = await openPeanut({ registry, dir: home });
  return peanut;
}

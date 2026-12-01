/** The pages' fonts (public/shared/styles/tokens.css names them), served from their npm packages. */
import path from "node:path";
import { fileURLToPath } from "node:url";

const NODE_MODULES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules");
// Only these folders, so /fonts/ exposes nothing else under node_modules.
const FONT_DIRS = {
  inter: "@fontsource-variable/inter/files",
  "ibm-plex-mono": "@fontsource/ibm-plex-mono/files",
  "monaspace-neon": "@fontsource/monaspace-neon/files",
};

/** The file a /fonts/<family>/<file>.woff2 path names, or null for any other path. */
export function fontFile(pathname) {
  const [, , family, file, ...rest] = pathname.split("/");
  if (rest.length || !Object.hasOwn(FONT_DIRS, family) || !/^[\w.-]+\.woff2$/.test(file ?? "")) return null;
  return path.join(NODE_MODULES, FONT_DIRS[family], file);
}

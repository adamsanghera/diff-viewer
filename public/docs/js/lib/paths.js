/** Root-relative doc paths and the viewer URLs that carry them. */
import { BASE } from "../../../shared/lib/base.js";

export function encodePath(rel) {
  return rel.split("/").map(encodeURIComponent).join("/");
}

export function relFromPathname(pathname) {
  try {
    const view = `${BASE}/docs/view`;
    const rest = pathname.startsWith(view) ? pathname.slice(view.length).replace(/^\//, "") : pathname;
    return rest.split("/").map(decodeURIComponent).join("/");
  } catch {
    return "";
  }
}

/** The stored version a URL asks for (?v=3), or null for the file as it is now. */
export function versionFromSearch(search) {
  return Number(new URLSearchParams(search).get("v")) || null;
}

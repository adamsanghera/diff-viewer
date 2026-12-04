/**
 * Serving the HTML pages, which carry the path their worktree is served
 * under. A page writes {{base}} wherever that path belongs: its
 * <meta name="galley-base">, which its modules read (public/shared/lib/base.js),
 * and links in the HTML itself.
 */
import fs from "node:fs/promises";

const ATTRIBUTE_ESCAPES = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" };

/** Sends the page at `abs` with {{base}} filled in as `base` ("" at the server's root), or a 404 when it can't be read. */
export async function sendPage(res, abs, base, headers = {}) {
  let html;
  try {
    html = await fs.readFile(abs, "utf8");
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("not found");
  }
  const body = Buffer.from(html.replaceAll("{{base}}", base.replace(/[&"<>]/g, (c) => ATTRIBUTE_ESCAPES[c])));
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

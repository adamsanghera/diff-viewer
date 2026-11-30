/**
 * mdview as a peanut app: one document type, a Markdown file keyed by its
 * realpath, whose threads sit on its blocks. It shares galley's one store
 * with the diff view's app (lib/peanut.mjs).
 *
 * markdown.block parses with mdview's own markdown-it (lib/render.mjs), so
 * a thread's block is the same block the page tags with data-block, front
 * matter and plugins included.
 */
import fs from "node:fs";
import path from "node:path";
import { markdownBlock } from "peanut";
import { blockTokens } from "./render.mjs";

export const DOC = "mdview.doc";
// Its own name, not peanut's markdown.block: galley's store holds the diff view's descriptions too, whose renderer finds other blocks.
export const BLOCK = "mdview.block";

/** A file's text, or null when it cannot be read. */
export function readOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export const mdviewApp = {
  name: "mdview",
  anchorTypes: [markdownBlock({ tokenize: blockTokens, name: BLOCK })],
  documentTypes: [
    {
      name: DOC,
      noun: "doc",
      anchorTypes: [BLOCK],
      readContent(key) {
        const content = readOrNull(key);
        return content === null ? null : { content };
      },
      displayName: (key) => path.basename(key),
    },
  ],
};

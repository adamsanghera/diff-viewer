/**
 * mdview as a peanut app: one document type, a Markdown file keyed by its
 * realpath, whose threads sit on its blocks. It shares galley's one store
 * with the diff view's app (lib/peanut.mjs).
 *
 * markdown.block parses with mdview's own markdown-it (lib/render.mjs), so
 * a thread's block is the same block the page tags with data-block, front
 * matter and plugins included. A field's answer (fields.mjs) is a thread
 * pinned by the field's id instead, so editing its prompt never outdates it.
 */
import fs from "node:fs";
import path from "node:path";
import { AnchorError, markdownBlock } from "peanut";
import { fieldsIn } from "./fields.mjs";
import { blockTokens } from "./render.mjs";

export const DOC = "mdview.doc";
// Its own name, not peanut's markdown.block: galley's store holds the diff view's descriptions too, whose renderer finds other blocks.
export const BLOCK = "mdview.block";
export const FIELD = "mdview.field";

/** A file's text, or null when it cannot be read. */
export function readOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

// A revision's fields by its sha256, so placing every field thread on a doc parses it once.
const fieldCache = new Map();
const FIELD_CACHE_MAX = 64;

function revisionFields(revision) {
  let fields = fieldCache.get(revision.sha256);
  if (!fields) {
    fields = fieldsIn(revision.content);
    if (fieldCache.size >= FIELD_CACHE_MAX) fieldCache.delete(fieldCache.keys().next().value);
    fieldCache.set(revision.sha256, fields);
  }
  return fields;
}

/** The usable field with `id` in a revision, or null when it is gone or its id is shared. */
function findField(revision, id) {
  return revisionFields(revision).find((f) => f.id === id && !f.error) ?? null;
}

/** mdview.field: a field's answer, pinned by {id}. Placed like a block, so the page and CLI read it the same way. */
const fieldAnchor = {
  name: FIELD,
  create(revision, { id }) {
    const field = findField(revision, id);
    if (!field) {
      const shared = revisionFields(revision).find((f) => f.id === id);
      throw new AnchorError(shared ? shared.error : `This doc has no field "${id}".`);
    }
    return { anchor: { id }, quote: field.prompt };
  },
  place(anchor, revision) {
    const field = findField(revision, anchor.id);
    return field && { blockIndex: field.blockIndex, lines: field.lines, heading: field.heading };
  },
  label: (anchor) => `field "${anchor.id}"`,
  excerpt: (anchor, placement, revision) => findField(revision, anchor.id)?.prompt ?? "",
};

export const mdviewApp = {
  name: "mdview",
  anchorTypes: [markdownBlock({ tokenize: blockTokens, name: BLOCK }), fieldAnchor],
  documentTypes: [
    {
      name: DOC,
      noun: "doc",
      anchorTypes: [BLOCK, FIELD],
      readContent(key) {
        const content = readOrNull(key);
        return content === null ? null : { content };
      },
      displayName: (key) => path.basename(key),
    },
  ],
};

/**
 * Form fields in a doc: fenced blocks a human answers in their own words.
 *
 *   ```galley-field id=pr-8-motivation
 *   Motivation: why do you want this change?
 *   ```
 *
 * The fence's body is the prompt. Its answer lives in the store, as a thread
 * pinned by the field's id (the mdview.field anchor type in peanut-app.mjs),
 * never in the file. A fenced block keeps the doc readable anywhere else: on
 * GitHub it is a code block holding the question.
 *
 * The page's renderer and the anchor type both find fields here, from the
 * same parse that tags blocks with data-block, so a field's blockIndex is the
 * block the page shows it in.
 */
import { extractBlocks } from "peanut";
import { blockTokens } from "./render.mjs";

export const FIELD_LANG = "galley-field";
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** Whether a fence's info string makes it a field. */
export function isFieldInfo(info) {
  return info.trim().split(/\s+/)[0] === FIELD_LANG;
}

/** A field fence's id from its info string (`galley-field id=<id>`), or {error} worded for the doc's author. */
export function parseFieldInfo(info) {
  const attrs = Object.fromEntries(
    info
      .trim()
      .split(/\s+/)
      .slice(1)
      .map((pair) => pair.split("=", 2)),
  );
  if (!attrs.id) return { error: "A field needs an id: ```galley-field id=<id>" };
  if (!ID.test(attrs.id)) return { error: `Field id "${attrs.id}" must be lowercase letters, digits and dashes.` };
  return { id: attrs.id };
}

/**
 * Every field in a doc's source, in order: {id, prompt, blockIndex, lines,
 * heading, error}. `error` is null for a usable field. A field without a
 * valid id has id null, and fields sharing an id all carry an error, since
 * none of them can be told apart.
 */
export function fieldsIn(src) {
  const { tokens, lineOffset } = blockTokens(src);
  const blocks = extractBlocks(tokens, lineOffset);
  const fields = [];
  for (const token of tokens) {
    if (token.type !== "fence" || !isFieldInfo(token.info)) continue;
    const blockIndex = Number(token.attrGet("data-block"));
    const block = blocks[blockIndex];
    const { id = null, error = null } = parseFieldInfo(token.info);
    const heading = blocks.slice(0, blockIndex).findLast((b) => b.kind === "heading")?.text ?? null;
    fields.push({ id, prompt: token.content.trim(), blockIndex, lines: [block.startLine, block.endLine], heading, error });
  }
  const seen = new Map();
  for (const f of fields) if (f.id) seen.set(f.id, (seen.get(f.id) ?? 0) + 1);
  for (const f of fields) if (f.id && seen.get(f.id) > 1) f.error = `Field id "${f.id}" is used ${seen.get(f.id)} times in this doc.`;
  return fields;
}

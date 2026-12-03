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
 * Fields that share a group (`group=pr-8`) are answered together: the page
 * gives them one Submit, which saves every answer in one write, so an agent
 * waiting on the doc wakes once with the whole set (answerFields in
 * store.mjs). A field with no group is answered on its own.
 *
 * The page's renderer and the anchor type both find fields with findFields(),
 * over the same parse that tags blocks with data-block (render.mjs's
 * parseFields), so a field's blockIndex is the block the page shows it in.
 */

export const FIELD_LANG = "galley-field";
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** Whether a fence's info string makes it a field. */
export function isFieldInfo(info) {
  return info.trim().split(/\s+/)[0] === FIELD_LANG;
}

/**
 * A field fence's {id, group} from its info string (`galley-field id=<id>
 * group=<group>`), group null when it has none, or {error} worded for the
 * doc's author.
 */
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
  if (attrs.group !== undefined && !ID.test(attrs.group)) return { id: attrs.id, error: `Group "${attrs.group}" must be lowercase letters, digits and dashes.` };
  return { id: attrs.id, group: attrs.group ?? null };
}

/**
 * Every field among a doc's markdown-it tokens, in order: {id, group, prompt,
 * blockIndex, lines, heading, error}, where `blocks` is peanut's
 * extractBlocks() of the same tokens. `error` is null for a usable field.
 * A field without a valid id has id null, and fields sharing an id all carry
 * an error, since none of them can be told apart.
 */
export function findFields(tokens, blocks) {
  const fields = [];
  for (const token of tokens) {
    if (token.type !== "fence" || !isFieldInfo(token.info)) continue;
    const blockIndex = Number(token.attrGet("data-block"));
    const block = blocks[blockIndex];
    const { id = null, group = null, error = null } = parseFieldInfo(token.info);
    const heading = blocks.slice(0, blockIndex).findLast((b) => b.kind === "heading")?.text ?? null;
    fields.push({ id, group, prompt: token.content.trim(), blockIndex, lines: [block.startLine, block.endLine], heading, error });
  }
  const seen = new Map();
  for (const f of fields) if (f.id) seen.set(f.id, (seen.get(f.id) ?? 0) + 1);
  for (const f of fields) if (f.id && seen.get(f.id) > 1) f.error = `Field id "${f.id}" is used ${seen.get(f.id)} times in this doc.`;
  return fields;
}

/**
 * The groups among `fields` (findFields()'s, each with a `state` from the
 * store), in the order their first field appears: {id, fields: [field ids],
 * answered, complete}. `answered` counts fields with a sent answer, and a
 * group is complete once all of them have one, which is how an agent knows
 * the human has submitted it.
 */
export function groupsOf(fields) {
  const groups = new Map();
  for (const f of fields) {
    if (!f.group) continue;
    if (!groups.has(f.group)) groups.set(f.group, { id: f.group, fields: [], answered: 0 });
    const group = groups.get(f.group);
    group.fields.push(f.id);
    if (!f.error && f.state !== "empty" && f.state !== "pending") group.answered++;
  }
  return [...groups.values()].map((g) => ({ ...g, complete: g.answered === g.fields.length }));
}

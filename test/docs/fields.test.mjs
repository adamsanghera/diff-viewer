import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseFieldInfo } from "../../lib/docs/fields.mjs";
import { parseBlocks, parseFields } from "../../lib/docs/render.mjs";
import { openStore, StoreError } from "../../lib/docs/store.mjs";

const ADAM = { name: "adam", kind: "human" };
const AGENT = { name: "agent", kind: "agent", session: "session-1" };

const field = (id, prompt) => `\`\`\`galley-field${id === null ? "" : ` id=${id}`}\n${prompt}\n\`\`\`\n`;
const FORM = `# PRs\n\n## PR 8\n\n${field("pr-8", "Motivation: why?")}\n## PR 9\n\n${field("pr-9", "Motivation?")}`;

let dir;
let store;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "galley-fields-"));
  store = await openStore(path.join(dir, "home"));
});

after(() => store.close());

async function writeDoc(name, content) {
  const file = path.join(dir, name);
  await fs.writeFile(file, content);
  return file;
}

const states = (file) => store.fieldsOf(file).fields.map((f) => `${f.id} ${f.state} ${f.thread?.answer ?? "-"}`);

/* Finding fields */

test("a field is a galley-field fence: its body is the prompt, under the heading above it, on the page's block", () => {
  const src = `---\ntitle: x\n---\n${FORM}`;
  const fields = parseFields(src);
  assert.deepEqual(
    fields.map((f) => [f.id, f.prompt, f.lines, f.heading, f.error]),
    [
      ["pr-8", "Motivation: why?", [8, 10], "PR 8", null],
      ["pr-9", "Motivation?", [14, 16], "PR 9", null],
    ],
  );
  const blocks = parseBlocks(src);
  assert.deepEqual(
    fields.map((f) => blocks[f.blockIndex].kind),
    ["code", "code"],
    "a field's blockIndex is its fence's data-block",
  );
});

test("a field without an id, with a malformed one, or sharing one, carries an error instead of failing quietly", () => {
  const fields = parseFields(`${field(null, "a")}\n${field("Bad_Id", "b")}\n${field("twice", "c")}\n${field("twice", "d")}\n\`\`\`js\nnot a field\n\`\`\`\n`);
  assert.deepEqual(
    fields.map((f) => [f.id, f.error]),
    [
      [null, "A field needs an id: ```galley-field id=<id>"],
      [null, 'Field id "Bad_Id" must be lowercase letters, digits and dashes.'],
      ["twice", 'Field id "twice" is used 2 times in this doc.'],
      ["twice", 'Field id "twice" is used 2 times in this doc.'],
    ],
  );
  assert.deepEqual(parseFieldInfo("galley-field   id=ok  type=text"), { id: "ok" });
});

/* Answers */

test("a field goes empty, answered, taken, edited and done, and its answer is always the latest human message", async () => {
  const file = await writeDoc("lifecycle.md", FORM);
  assert.deepEqual(states(file), ["pr-8 empty -", "pr-9 empty -"]);

  const id = store.answerField({ file, content: FORM, id: "pr-8", body: "Because.", author: ADAM });
  assert.deepEqual(states(file), ["pr-8 answered Because.", "pr-9 empty -"]);
  assert.equal(store.thread(id).thread.waitingOn, "agent", "an answer wakes the agent like a comment does");

  store.setStatus(id, "suggested", AGENT, "Used in #8.");
  assert.deepEqual(states(file)[0], "pr-8 taken Because.");

  assert.equal(store.answerField({ file, content: FORM, id: "pr-8", body: "Because, really.", author: ADAM }), id, "a later answer joins the same thread");
  assert.deepEqual(states(file)[0], "pr-8 edited Because, really.");

  store.reply(id, "Could you cut it to one sentence?", AGENT);
  assert.deepEqual(states(file)[0], "pr-8 revise Because, really.");

  store.setStatus(id, "resolved", ADAM);
  assert.deepEqual(states(file)[0], "pr-8 done Because, really.");
});

test("answering a resolved field reopens it with the new answer", async () => {
  const file = await writeDoc("reopen.md", FORM);
  const id = store.answerField({ file, content: FORM, id: "pr-9", body: "First.", author: ADAM });
  store.setStatus(id, "resolved", ADAM);
  store.answerField({ file, content: FORM, id: "pr-9", body: "Second.", author: ADAM });
  const { thread } = store.thread(id);
  assert.deepEqual([thread.status, thread.waitingOn, thread.answer], ["open", "agent", "Second."]);
});

test("editing a prompt keeps its answer, and removing the field's id outdates it", async () => {
  const file = await writeDoc("anchor.md", FORM);
  const id = store.answerField({ file, content: FORM, id: "pr-8", body: "Kept.", author: ADAM });

  await writeDoc("anchor.md", FORM.replace("Motivation: why?", "Motivation: why now, in a sentence?"));
  assert.equal(store.fieldsOf(file).fields[0].thread.answer, "Kept.");
  assert.equal(store.thread(id).thread.state, "carried");

  await writeDoc("anchor.md", "# PRs\n\nNo fields now.\n");
  const { fields, gone } = store.fieldsOf(file);
  assert.deepEqual([fields.length, gone.map((t) => [t.id, t.field, t.state])], [0, [[id, "pr-8", "outdated"]]]);
});

test("only a human answers, and only a field the doc has once", async () => {
  const file = await writeDoc("refusals.md", `${FORM}\n${field("dup", "a")}\n${field("dup", "b")}`);
  const content = await fs.readFile(file, "utf8");
  assert.throws(() => store.answerField({ file, content, id: "pr-8", body: "x", author: AGENT }), StoreError);
  assert.throws(() => store.answerField({ file, content, id: "nope", body: "x", author: ADAM }), /This doc has no field "nope"/);
  assert.throws(() => store.answerField({ file, content, id: "dup", body: "x", author: ADAM }), /used 2 times/);
});

test("a batched answer stays hidden from agents until the batch is sent", async () => {
  const file = await writeDoc("batch.md", FORM);
  const id = store.answerField({ file, content: FORM, id: "pr-8", body: "Draft.", author: ADAM, pending: true });
  assert.deepEqual(states(file)[0], "pr-8 empty -");
  assert.equal(store.fieldsOf(file, { includePending: true }).fields[0].state, "pending");

  store.sendPending(ADAM);
  assert.deepEqual(states(file)[0], "pr-8 answered Draft.");
  store.answerField({ file, content: FORM, id: "pr-8", body: "Second draft.", author: ADAM, pending: true });
  assert.equal(store.thread(id).thread.answer, "Draft.", "an unsent edit leaves the sent answer as the agent's");
});

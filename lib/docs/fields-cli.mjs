/**
 * `galley docs fields`: reading the form fields in docs (fields.mjs), and a
 * human's way to answer one from a terminal.
 *
 * Fields have no wait or take verbs of their own. An answer is a human
 * message on the field's thread, so `galley docs comments wait` already
 * wakes on it, and the agent takes it with `comments suggest-resolve`.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { authorFrom, textFrom, UsageError } from "../cli.mjs";
import { groupsOf } from "./fields.mjs";
import { listMarkdown } from "./files.mjs";
import { docKey, openStore, StoreError, storeHome } from "./store.mjs";

const usage = (name) => `Usage: ${name} <verb> [options]

Reads the form fields in Markdown docs: fenced blocks a human answers in their own words.

  \`\`\`galley-field id=pr-8-motivation
  Motivation: why do you want this change?
  \`\`\`

Verbs:
  list <doc|folder>... [--json]     Every field, its state and its answer, exactly as the human wrote it.
                                    A folder covers every doc with fields under it.
  answer <doc> <id> --human (-m <text> | --from <file|->)
                                    Answer a field as the human. Agents cannot.

An answer wakes "galley docs comments wait". Take one by copying it verbatim, then
"galley docs comments suggest-resolve <thread> -m 'Used in ...'". To ask for a revision,
"galley docs comments reply <thread> -m ...".

States: empty, answered, edited (answered again after you acted), revise (you asked
for a revision), taken (you suggested resolving it), done (the human resolved it).

Fields with the same group= are submitted together. Use a group's answers once it is
complete: every field in it answered.

Options:
  -m, --message <text>  The answer, in the human's words
      --from <file|->   The answer from a file, or "-" for stdin
      --json            Print JSON instead of text
      --human           Act as the human (GALLEY_USER, or the OS username)
  -h, --help            Show this help

Exit codes: 0 done, 1 refused, 2 malformed command.
`;

function displayPath(file) {
  const rel = path.relative(process.cwd(), file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : file;
}

const indent = (text, prefix) =>
  text
    .split("\n")
    .map((line) => prefix + line)
    .join("\n");

const lineRange = ([start, end]) => (start === end ? `line ${start}` : `lines ${start}-${end}`);

/** The human's answers on a field thread, oldest first: the last is the answer, the rest its history. */
function answersOf(thread) {
  return (thread?.messages ?? []).filter((m) => m.authorKind === "human").map((m) => ({ body: m.body, author: m.author, sentAt: m.sentAt }));
}

/** A field as `list --json` prints it. */
function fieldJson(f) {
  const answers = answersOf(f.thread);
  return {
    id: f.id,
    group: f.group,
    prompt: f.prompt,
    state: f.error ? "error" : f.state,
    error: f.error,
    answer: answers.at(-1)?.body ?? null,
    answeredAt: answers.at(-1)?.sentAt ?? null,
    thread: f.thread?.id ?? null,
    lines: f.lines,
    heading: f.heading,
    history: answers.slice(0, -1),
  };
}

function fieldText(f) {
  const where = `${lineRange(f.lines)}${f.heading ? ` under "${f.heading}"` : ""}`;
  if (f.error) return `${f.id ?? "(no id)"} · error · ${where}\n  ${f.error}`;
  const head = [f.id, f.group && `group ${f.group}`, f.state, f.thread && `#${f.thread.id}`, where].filter(Boolean).join(" · ");
  const lines = [head, indent(f.prompt, "  > ")];
  const answer = answersOf(f.thread).at(-1);
  if (answer) lines.push(`  Answer (${answer.author}):`, indent(answer.body, "    "));
  const asked = f.state === "revise" ? f.thread.messages.at(-1) : null;
  if (asked) lines.push(`  You asked: ${asked.body}`);
  return lines.join("\n");
}

function docText(doc, fields, gone) {
  const counts = new Map();
  for (const f of fields) counts.set(f.error ? "error" : f.state, (counts.get(f.error ? "error" : f.state) ?? 0) + 1);
  const summary = [...counts].map(([state, n]) => `${n} ${state}`).join(", ");
  const sections = [`${displayPath(doc)} · ${fields.length} ${fields.length === 1 ? "field" : "fields"}${summary ? `: ${summary}` : ""}`];
  const groups = groupsOf(fields).map((g) => `  group ${g.id}: ${g.complete ? "complete" : `${g.answered} of ${g.fields.length} answered`}`);
  if (groups.length) sections[0] += `\n${groups.join("\n")}`;
  sections.push(...fields.map(fieldText));
  if (gone.length) {
    sections.push(`No longer in the doc:\n${gone.map((t) => `  ${t.field} · #${t.id} · answer: ${t.answer ?? "(none)"}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

/** The docs `list` covers: files as given, then every Markdown file under each folder. */
async function docsFor(targets) {
  const docs = new Map();
  for (const target of targets) {
    const abs = path.resolve(target);
    const stat = fs.statSync(abs, { throwIfNoEntry: false });
    if (!stat) throw new UsageError(`No such file or folder: ${target}`);
    if (stat.isDirectory()) {
      for (const rel of await listMarkdown(abs)) {
        const file = docKey(path.join(abs, rel));
        if (!docs.has(file)) docs.set(file, { file, explicit: false });
      }
    } else {
      docs.set(docKey(abs), { file: docKey(abs), explicit: true });
    }
  }
  return [...docs.values()];
}

async function list(store, targets) {
  const sections = [];
  const json = [];
  for (const { file, explicit } of await docsFor(targets)) {
    const { fields, gone } = store.fieldsOf(file);
    if (!fields.length && !gone.length) {
      if (explicit) {
        sections.push(`${displayPath(file)} has no fields.`);
        json.push({ doc: file, fields: [], groups: [], gone: [] });
      }
      continue;
    }
    sections.push(docText(file, fields, gone));
    json.push({ doc: file, fields: fields.map(fieldJson), groups: groupsOf(fields), gone: gone.map((t) => ({ id: t.field, thread: t.id, answer: t.answer })) });
  }
  if (!sections.length) sections.push("No fields in any of these docs.");
  return { text: `${sections.join("\n\n")}\n`, json };
}

async function answer(store, [docArg, id], values, author, { stdin }) {
  if (!id) throw new UsageError("answer needs a doc and a field id: answer <doc> <id>");
  if (!values.human) throw new StoreError("Only a human answers a field (pass --human if that is you). Agents reply to ask for a revision.");
  const body = await textFrom(values, stdin);
  if (!body?.trim()) throw new UsageError("answer needs the answer: -m <text> or --from <file|->");
  const file = path.resolve(docArg);
  let content;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch {
    throw new UsageError(`No such file: ${docArg}`);
  }
  const thread = store.answerField({ file, content, id, body, author });
  return { text: `Answered field "${id}" in ${displayPath(file)} (#${thread}).\n`, json: { doc: docKey(file), id, thread } };
}

const readStdin = () => fs.readFileSync(0, "utf8");

/**
 * Runs `galley docs fields <args>` and returns the exit code: 0 on success,
 * 1 when the store refuses, 2 for a malformed command.
 */
export async function runFields(args, { out = process.stdout, err = process.stderr, env = process.env, name = "galley docs fields", stdin = readStdin } = {}) {
  const USAGE = usage(name);
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        message: { type: "string", short: "m" },
        from: { type: "string" },
        json: { type: "boolean" },
        human: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    err.write(`${name}: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  const [verb, ...targets] = positionals;
  if (values.help) {
    out.write(USAGE);
    return 0;
  }
  const run = { list, answer }[verb];
  if (!run) {
    err.write(`${verb ? `${name}: unknown verb "${verb}"\n\n` : ""}${USAGE}`);
    return 2;
  }
  if (!targets.length) {
    err.write(`${name} ${verb}: missing ${verb === "list" ? "<doc|folder>..." : "<doc> <id>"}\n`);
    return 2;
  }
  let store;
  try {
    store = await openStore(storeHome(env));
    const result = await run(store, targets, values, authorFrom(values, env), { stdin });
    out.write(values.json ? `${JSON.stringify(result.json, null, 2)}\n` : result.text);
    return 0;
  } catch (error) {
    if (error instanceof UsageError || error instanceof StoreError) {
      err.write(`${name} ${verb}: ${error.message}\n`);
      return error instanceof UsageError ? 2 : 1;
    }
    throw error;
  } finally {
    store?.close();
  }
}

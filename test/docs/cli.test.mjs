import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveWaiters, register } from "../../lib/registry.mjs";
import { startServer } from "../../lib/docs/server.mjs";
import { openStore } from "../../lib/docs/store.mjs";

const HUMAN = { name: "adam", kind: "human" };

const BIN = fileURLToPath(new URL("../../bin/mdview.mjs", import.meta.url));

let dir;
let env;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "mdview-cli-"));
  env = { ...process.env, MDVIEW_HOME: path.join(dir, "home"), MDVIEW_USER: "adam", MDVIEW_AUTHOR: "spec-agent" };
  // GALLEY_ and DIFFVIEW_ settings win over MDVIEW_ ones, so none from the shell may leak in.
  for (const key of Object.keys(env)) if (/^(GALLEY|DIFFVIEW)_/.test(key) || key === "MDVIEW_SESSION") delete env[key];
});

function mdview(...args) {
  const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "comments", ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
  });
  return { status: res.status, out: res.stdout, err: res.stderr };
}

/** Starts a CLI process without waiting for it. `done` resolves with its status, output, and exit time. */
function mdviewInBackground(...args) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "comments", ...args], { cwd: dir, env });
  let out = "";
  let err = "";
  let exited = false;
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  return {
    output: () => out,
    exited: () => exited,
    done: new Promise((resolve) =>
      child.on("close", (status) => {
        exited = true;
        resolve({ status, out, err, exitedAt: Date.now() });
      }),
    ),
  };
}

/** Starts `mdview comments wait` and returns once it says it is waiting. */
async function startWaiting(...args) {
  const waiting = mdviewInBackground("wait", ...args);
  await until(() => waiting.output().includes("waiting for comments"));
  return waiting;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function writeDoc(name, content) {
  await fs.writeFile(path.join(dir, name), content);
  return name;
}

function startedId(res) {
  assert.equal(res.status, 0, res.err);
  return Number(/Started thread #(\d+)/.exec(res.out)[1]);
}

test("an agent answers a human's thread, and only the human resolves it", async () => {
  const doc = await writeDoc("flow.md", "# Plan\n\n## Storage\n\nStore versions in sqlite.\n");
  const id = startedId(mdview("add", doc, "--human", "--quote", "versions", "-m", "Global or per-root?"));

  const listed = mdview("list", doc);
  assert.match(listed.out, new RegExp(`#${id} open · waiting on agent · line 5 under "Storage"`));
  assert.match(listed.out, /> versions\n {2}adam \(.*, v1\): Global or per-root\?/);

  assert.equal(mdview("reply", String(id), "-m", "Global, keyed by realpath.").status, 0);
  assert.match(mdview("show", String(id)).out, /spec-agent · .* · v1\n {4}Global, keyed by realpath\./);

  const suggested = mdview("suggest-resolve", String(id), "-m", "Wrote it into the spec.");
  assert.match(suggested.out, new RegExp(`#${id} suggested resolved · waiting on human`));

  const refused = mdview("resolve", String(id));
  assert.equal(refused.status, 1);
  assert.match(refused.err, /Only a human may resolve/);

  assert.equal(mdview("resolve", String(id), "--human").status, 0);
  assert.match(mdview("list", doc).out, /Every thread is resolved/);
  assert.match(mdview("list", doc, "--all").out, new RegExp(`#${id} resolved`));
});

test("threads on later versions say whether their block survived", async () => {
  const doc = await writeDoc("versions.md", "Keep this.\n\nChange this.\n");
  const kept = startedId(mdview("add", doc, "--human", "--line", "1", "-m", "fine"));
  const changed = startedId(mdview("add", doc, "--human", "--line", "3", "-m", "reword"));
  await writeDoc("versions.md", "Keep this.\n\nChanged.\n");

  const { out } = mdview("list", doc);

  assert.match(out, /versions\.md · v2 · 2 open/);
  assert.match(out, new RegExp(`#${kept} open · waiting on agent · line 1 · from v1, block unchanged`));
  assert.match(out, new RegExp(`#${changed} open · waiting on agent · outdated: made on v1, block changed since \\(was line 3\\)`));
});

test("show says what an outdated block now reads", async () => {
  const doc = await writeDoc("now.md", "Retries never happen on a 4xx.\n");
  const id = startedId(mdview("add", doc, "--human", "--line", "1", "-m", "What about 429?"));
  await writeDoc("now.md", "Retries never happen on a 4xx, except a 429.\n");

  const { out } = mdview("show", String(id));

  assert.match(out, /Block in v1, line 1:\n {4}Retries never happen on a 4xx\.\n/);
  assert.match(out, /Now reads, in v2, line 1:\n {4}Retries never happen on a 4xx, except a 429\./);
});

test("wait returns at once when something already waits on the agent", async () => {
  const doc = await writeDoc("wait-now.md", "Already asked.\n");
  const id = startedId(mdview("add", doc, "--human", "--line", "1", "-m", "Still waiting on you."));

  const res = mdview("wait", doc, "--timeout", "5s");

  assert.equal(res.status, 0, res.err);
  assert.match(res.out, new RegExp(`#${id} open · waiting on agent[\\s\\S]*Block in v1, line 1`));
  assert.doesNotMatch(res.out, /waiting for comments/);
});

test("a wait announces the absolute paths it covers while it waits, and withdraws when it returns", async () => {
  const doc = await writeDoc("wait-announce.md", "Listened to.\n");
  const waiting = await startWaiting(doc, "--timeout", "20s");
  try {
    assert.deepEqual(
      liveWaiters(env.MDVIEW_HOME).map((w) => [w.view, w.scope, w.author]),
      [["docs", [await fs.realpath(path.join(dir, doc))], "spec-agent"]],
    );
  } finally {
    mdview("add", doc, "--human", "--line", "1", "-m", "Heard?");
    await waiting.done;
  }
  assert.deepEqual(liveWaiters(env.MDVIEW_HOME), []);
});

test("wait wakes within milliseconds of a comment, through a running viewer's doorbell", async () => {
  const doc = await writeDoc("wait-doorbell.md", "Watched text.\n");
  const file = path.join(dir, doc);
  const viewerStore = await openStore(env.MDVIEW_HOME);
  const { server, port } = await startServer({ root: dir, port: 48100, store: viewerStore });
  let streamOpened = false;
  server.on("request", (req) => {
    if (req.url === "/api/store-events") streamOpened = true;
  });
  const unregister = register(env.MDVIEW_HOME, { port, root: dir });
  try {
    const waiting = await startWaiting(doc, "--timeout", "20s");
    await until(() => streamOpened);
    await sleep(200);
    const wrote = Date.now();
    viewerStore.createThread({ file, content: await fs.readFile(file, "utf8"), line: 1, body: "Rang the doorbell.", author: HUMAN });
    const res = await waiting.done;

    assert.equal(res.status, 0, res.err);
    assert.ok(res.exitedAt - wrote < 500, `woke ${res.exitedAt - wrote} ms after the comment`);
    assert.match(res.out, /Rang the doorbell\./);
  } finally {
    unregister();
    server.closeAllConnections();
    server.close();
    viewerStore.close();
  }
});

test("wait wakes by watching the store itself when no viewer runs", async () => {
  const doc = await writeDoc("wait-poll.md", "Unwatched text.\n");
  const file = path.join(dir, doc);
  const waiting = await startWaiting(doc, "--timeout", "20s");
  const writer = await openStore(env.MDVIEW_HOME);
  const wrote = Date.now();
  writer.createThread({ file, content: await fs.readFile(file, "utf8"), line: 1, body: "No viewer here.", author: HUMAN });
  writer.close();
  const res = await waiting.done;

  assert.equal(res.status, 0, res.err);
  assert.ok(res.exitedAt - wrote < 800, `woke ${res.exitedAt - wrote} ms after the comment`);
  assert.match(res.out, /No viewer here\./);
});

test("a sent batch wakes wait once with every thread, and drafts never wake it", async () => {
  const doc = await writeDoc("wait-batch.md", "First.\n\nSecond.\n");
  const file = path.join(dir, doc);
  const content = await fs.readFile(file, "utf8");
  const waiting = await startWaiting(doc, "--timeout", "20s");
  const store = await openStore(env.MDVIEW_HOME);
  store.createThread({ file, content, line: 1, body: "Draft one.", author: HUMAN, pending: true });
  store.createThread({ file, content, line: 3, body: "Draft two.", author: HUMAN, pending: true });
  await sleep(400);
  const stillWaitingOnDrafts = !waiting.exited();
  store.sendPending(HUMAN);
  store.close();
  const res = await waiting.done;

  assert.equal(stillWaitingOnDrafts, true);
  assert.equal(res.status, 0, res.err);
  assert.match(res.out, /Draft one\.[\s\S]*Draft two\./);
});

test("the agent's own reply never wakes wait, and the human's next word does", async () => {
  const doc = await writeDoc("wait-turns.md", "Text.\n");
  const id = String(startedId(mdview("add", doc, "--human", "--line", "1", "-m", "A question?")));
  mdview("reply", id, "-m", "An answer.");
  const waiting = await startWaiting(doc, "--timeout", "20s");
  mdview("reply", id, "-m", "One more thought.");
  await sleep(400);
  const stillWaitingAfterAgent = !waiting.exited();
  mdview("reply", id, "--human", "-m", "Thanks, one follow-up.");
  const res = await waiting.done;

  assert.equal(stillWaitingAfterAgent, true);
  assert.equal(res.status, 0, res.err);
  assert.match(res.out, /Thanks, one follow-up\./);
});

test("wait on a folder wakes for a doc created after it started", async () => {
  await fs.mkdir(path.join(dir, "live"), { recursive: true });
  const waiting = await startWaiting("live", "--timeout", "20s");
  const doc = await writeDoc("live/new.md", "A brand new doc.\n");
  startedId(mdview("add", doc, "--human", "--line", "1", "-m", "On a doc that did not exist."));
  const res = await waiting.done;

  assert.equal(res.status, 0, res.err);
  assert.match(res.out, /live\/new\.md[\s\S]*On a doc that did not exist\./);
});

test("wait exits 3 at its timeout", async () => {
  const doc = await writeDoc("wait-quiet.md", "Quiet.\n");

  const res = mdview("wait", doc, "--timeout", "1s");

  assert.equal(res.status, 3);
  assert.match(res.out, /Nothing waited on the agent in wait-quiet\.md after 1s\./);
});

test("one list call covers a folder, keeps what waits on the agent, and prints it in full", async () => {
  await fs.mkdir(path.join(dir, "batch", "deep"), { recursive: true });
  const a = await writeDoc("batch/a.md", "Alpha paragraph.\n\nBeta paragraph.\n");
  const b = await writeDoc("batch/deep/b.md", "Gamma paragraph.\n");
  await writeDoc("batch/untouched.md", "No comments here.\n");
  const waiting = startedId(mdview("add", a, "--human", "--line", "1", "-m", "Tighten this."));
  const answered = startedId(mdview("add", a, "--human", "--line", "3", "-m", "Why beta?"));
  mdview("reply", String(answered), "-m", "Because of X.");
  const deep = startedId(mdview("add", b, "--human", "--line", "1", "-m", "Gamma needs a source."));

  const { status, out } = mdview("list", "batch", "--waiting-on", "agent", "--full");
  const json = JSON.parse(mdview("list", "batch", "--waiting-on", "agent", "--json").out);

  assert.equal(status, 0);
  assert.match(out, new RegExp(`#${waiting} open · waiting on agent`));
  assert.match(out, new RegExp(`#${deep} open · waiting on agent`));
  assert.match(out, /Block in v1, line 1:\n {4}Gamma paragraph\./);
  assert.doesNotMatch(out, new RegExp(`#${answered} `));
  assert.doesNotMatch(out, /untouched/);
  assert.deepEqual(
    json.map((d) => [path.basename(d.doc), d.threads.map((t) => t.id)]),
    [
      ["a.md", [waiting]],
      ["b.md", [deep]],
    ],
  );
});

test("show prints several threads in one call", async () => {
  const doc = await writeDoc("several.md", "One.\n\nTwo.\n");
  const first = startedId(mdview("add", doc, "--human", "--line", "1", "-m", "first"));
  const second = startedId(mdview("add", doc, "--human", "--line", "3", "-m", "second"));

  const { out } = mdview("show", String(first), String(second));
  const json = JSON.parse(mdview("show", String(first), String(second), "--json").out);

  assert.match(out, new RegExp(`^#${first} open[\\s\\S]*\\n---\\n\\n#${second} open`));
  assert.deepEqual(
    json.map((r) => r.thread.id),
    [first, second],
  );
});

test("--json prints the thread views", async () => {
  const doc = await writeDoc("json.md", "One paragraph.\n");
  const id = startedId(mdview("add", doc, "--human", "--quote", "paragraph", "-m", "hi"));

  const [listed] = JSON.parse(mdview("list", doc, "--json").out);
  const replied = JSON.parse(mdview("reply", String(id), "-m", "hello", "--json").out);

  assert.equal(listed.version.seq, 1);
  assert.deepEqual(
    listed.threads.map((t) => [t.id, t.status, t.state, t.quote, t.waitingOn]),
    [[id, "open", "current", "paragraph", "agent"]],
  );
  assert.deepEqual(
    replied.thread.messages.map((m) => [m.author, m.authorKind, m.body]),
    [
      ["adam", "human", "hi"],
      ["spec-agent", "agent", "hello"],
    ],
  );
});

test("agents never see a human's pending comments", async () => {
  const doc = await writeDoc("drafts.md", "Visible.\n\nDrafted.\n");
  const visible = startedId(mdview("add", doc, "--human", "--line", "1", "-m", "sent"));
  const store = await openStore(env.MDVIEW_HOME);
  const file = path.join(dir, doc);
  const draft = store.createThread({ file, content: await fs.readFile(file, "utf8"), line: 3, body: "not sent", author: { name: "adam", kind: "human" }, pending: true });
  store.close();

  assert.match(mdview("list", doc).out, /1 open/);
  assert.doesNotMatch(mdview("list", doc, "--all").out, new RegExp(`#${draft} `));
  const onlyDrafts = await writeDoc("only-drafts.md", "Nothing sent yet.\n");
  const reopened = await openStore(env.MDVIEW_HOME);
  reopened.createThread({ file: path.join(dir, onlyDrafts), content: "Nothing sent yet.\n", line: 1, body: "draft", author: { name: "adam", kind: "human" }, pending: true });
  reopened.close();
  assert.equal(mdview("list", onlyDrafts).out, "No comments on only-drafts.md.\n");
  assert.match(mdview("show", String(draft)).err, new RegExp(`No thread #${draft}`));
  assert.match(mdview("show", String(visible)).out, new RegExp(`#${visible} open`));
});

test("no verb writes the doc", async () => {
  const doc = await writeDoc("untouched.md", "# Title\n\nSome text.\n");
  const file = path.join(dir, doc);
  const before = { bytes: await fs.readFile(file), mtimeMs: (await fs.stat(file)).mtimeMs };

  const id = String(startedId(mdview("add", doc, "--human", "--line", "3", "-m", "x")));
  for (const args of [
    ["list", doc, "--all"],
    ["show", id],
    ["reply", id, "-m", "y"],
    ["suggest-resolve", id, "-m", "done"],
    ["reopen", id, "--human"],
    ["resolve", id, "--human", "-m", "thanks"],
  ]) {
    assert.equal(mdview(...args).status, 0, args.join(" "));
  }

  assert.deepEqual(await fs.readFile(file), before.bytes);
  assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs);
});

test("malformed commands exit 2 and refused ones exit 1", async () => {
  const doc = await writeDoc("errors.md", "Same.\n\nSame.\n");
  [
    { desc: "unknown verb", args: ["bogus", "x"], status: 2, err: /unknown verb "bogus"/ },
    { desc: "deleting is for the human, in the viewer", args: ["delete", "1"], status: 2, err: /unknown verb "delete"/ },
    { desc: "single-thread verbs take one id", args: ["reply", "1", "2", "-m", "x"], status: 2, err: /takes one <id>, not 2/ },
    { desc: "bad --waiting-on", args: ["list", doc, "--waiting-on", "bob"], status: 2, err: /--waiting-on must be agent or human/ },
    { desc: "missing target", args: ["show"], status: 2, err: /missing <id>/ },
    { desc: "missing message", args: ["add", doc, "--line", "1"], status: 2, err: /needs a message/ },
    { desc: "bad line", args: ["add", doc, "--line", "zero", "-m", "x"], status: 2, err: /--line must be a line number/ },
    { desc: "missing file", args: ["list", "nope.md"], status: 2, err: /No such file or folder: nope\.md/ },
    { desc: "ambiguous quote", args: ["add", doc, "--quote", "Same", "-m", "x"], status: 1, err: /appears in 2 blocks/ },
    { desc: "unknown thread", args: ["show", "999"], status: 1, err: /No thread #999/ },
  ].forEach((tc) => {
    const res = mdview(...tc.args);
    assert.equal(res.status, tc.status, tc.desc);
    assert.match(res.err, tc.err, tc.desc);
  });
  assert.match(mdview("list", doc).out, /No comments on errors\.md/);
});

test("opening a doc in a repo while galley runs links to that worktree's docs on it, and starts no server", async () => {
  const repoRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mdview-repo-")));
  spawnSync("git", ["init", "-q"], { cwd: repoRoot });
  await fs.mkdir(path.join(repoRoot, "notes"), { recursive: true });
  await fs.writeFile(path.join(repoRoot, "notes", "my plan.md"), "# Plan\n");
  const unregister = register(env.MDVIEW_HOME, { port: 4999, root: null, view: "galley" });
  try {
    const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, path.join(repoRoot, "notes", "my plan.md"), "--no-open"], { cwd: dir, env, encoding: "utf8", timeout: 10_000 });
    assert.equal(res.status, 0, res.stderr);
    const name = encodeURIComponent(path.basename(repoRoot));
    assert.ok(res.stdout.includes(`http://127.0.0.1:4999/w/${name}/docs/view/notes/my%20plan.md`), res.stdout);
    assert.doesNotMatch(res.stdout, /serving/);
  } finally {
    unregister();
  }
});

test("the docs comments CLI names itself as it was run: galley docs comments, or mdview comments", () => {
  const galley = fileURLToPath(new URL("../../bin/galley.mjs", import.meta.url));
  const asGalley = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", galley, "docs", "comments", "nope"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(asGalley.status, 2);
  assert.match(asGalley.stderr, /^galley docs comments: unknown verb "nope"/);
  assert.match(asGalley.stderr, /Usage: galley docs comments <verb>/);
  const asMdview = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "comments", "nope"], { cwd: dir, env, encoding: "utf8" });
  assert.match(asMdview.stderr, /^mdview comments: unknown verb "nope"/);
});

/* Form fields */

function fields(...args) {
  const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BIN, "fields", ...args], { cwd: dir, env, encoding: "utf8" });
  return { status: res.status, out: res.stdout, err: res.stderr };
}

const FIELD_DOC = "# PRs\n\n## PR 8\n\n```galley-field id=pr-8\nMotivation: why?\n```\n\n## PR 9\n\n```galley-field id=pr-9\nMotivation?\n```\n";

test("fields list shows each field's state and its answer verbatim, and only a human answers", async () => {
  await fs.mkdir(path.join(dir, "form"), { recursive: true });
  const doc = await writeDoc("form/prs.md", FIELD_DOC);
  await writeDoc("form/plain.md", "# Nothing to fill in\n");

  const refused = fields("answer", doc, "pr-8", "-m", "Mine.");
  assert.equal(refused.status, 1);
  assert.match(refused.err, /Only a human answers a field/);

  const answer = "Agents need my words,\nnot theirs.";
  const answered = fields("answer", doc, "pr-8", "--human", "-m", answer);
  assert.equal(answered.status, 0, answered.err);
  const id = Number(/\(#(\d+)\)/.exec(answered.out)[1]);

  const listed = fields("list", "form");
  assert.equal(listed.status, 0, listed.err);
  assert.match(listed.out, /form\/prs\.md · 2 fields: 1 answered, 1 empty/);
  assert.match(listed.out, new RegExp(`pr-8 · answered · #${id} · lines 5-7 under "PR 8"\n  > Motivation: why\\?\n  Answer \\(adam\\):\n    Agents need my words,\n    not theirs\\.`));
  assert.match(listed.out, /pr-9 · empty · lines 11-13 under "PR 9"/);
  assert.doesNotMatch(listed.out, /plain\.md/, "a folder leaves out docs without fields");

  const [json] = JSON.parse(fields("list", doc, "--json").out);
  assert.deepEqual(
    json.fields.map((f) => [f.id, f.state, f.answer, f.thread]),
    [
      ["pr-8", "answered", answer, id],
      ["pr-9", "empty", null, null],
    ],
  );

  assert.match(mdview("list", doc).out, new RegExp(`#${id} open · waiting on agent · field "pr-8"\n  > Motivation: why\\?\n  Answer: Agents need my words, not theirs\\.`));
  assert.equal(mdview("suggest-resolve", String(id), "-m", "Used in #8.").status, 0);
  assert.match(fields("list", doc).out, new RegExp(`pr-8 · taken · #${id}`));
});

const GROUP_DOC = "# PR 8\n\n```galley-field id=why group=pr-8\nWhy?\n```\n\n```galley-field id=risk group=pr-8\nRisk?\n```\n";

test("a group's answers wake comments wait once, all there, and fields list says when the group is complete", async () => {
  const doc = await writeDoc("group.md", GROUP_DOC);
  const file = path.join(dir, doc);
  const before = fields("list", doc);
  assert.match(before.out, /group\.md · 2 fields: 2 empty\n  group pr-8: 0 of 2 answered/);
  assert.match(before.out, /why · group pr-8 · empty/);

  const waiting = await startWaiting(doc, "--timeout", "10s");
  const store = await openStore(env.MDVIEW_HOME);
  store.answerFields({ file, content: GROUP_DOC, answers: [{ id: "why", body: "Speed." }, { id: "risk", body: "None." }], author: HUMAN });
  store.close();
  const res = await waiting.done;
  assert.equal(res.status, 0, res.err);
  assert.match(res.out, /Answer: Speed\.[\s\S]*Answer: None\./, "both answers are there when it wakes");

  const [json] = JSON.parse(fields("list", doc, "--json").out);
  assert.deepEqual(json.groups, [{ id: "pr-8", fields: ["why", "risk"], answered: 2, complete: true }]);
  assert.deepEqual(json.fields.map((f) => f.group), ["pr-8", "pr-8"]);
  assert.match(fields("list", doc).out, /group pr-8: complete/);
});

test("comments wait wakes on a field's answer", async () => {
  const doc = await writeDoc("wait-field.md", FIELD_DOC);
  const waiting = await startWaiting(doc, "--timeout", "10s");
  assert.equal(fields("answer", doc, "pr-9", "--human", "-m", "Now.").status, 0);
  const res = await waiting.done;
  assert.equal(res.status, 0, res.err);
  assert.match(res.out, /field "pr-9"[\s\S]*Answer: Now\./);
});

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { sha256 } from "peanut/anchors/markdown-block";
import { startServer } from "../../lib/docs/server.mjs";
import { openStore } from "../../lib/docs/store.mjs";

const AGENT = { name: "agent", kind: "agent", session: null };
const HUMAN = { name: "adam", kind: "human" };

let dir;
let home;
let store;
let server;
let port;

function get(pathname, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: pathname, headers: { Host: host } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
  });
}

/** POSTs JSON as mdview's own page would. A header set to null is left out. */
function post(pathname, body, overrides = {}) {
  const data = JSON.stringify(body);
  const headers = Object.fromEntries(
    Object.entries({
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(data),
      ...overrides,
    }).filter(([, value]) => value !== null),
  );
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method: "POST", headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Not every refusal is JSON.
        }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on("error", reject);
    req.end(data);
  });
}

async function until(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function docJson(rel) {
  return JSON.parse((await get(`/docs/api/doc?path=${encodeURIComponent(rel)}`)).body);
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "mdview-server-"));
  home = await fs.mkdtemp(path.join(os.tmpdir(), "mdview-server-home-"));
  store = await openStore(home);
  await fs.mkdir(path.join(dir, "notes"));
  await fs.writeFile(path.join(dir, "README.md"), "# Home\n\nSee [notes](notes/plan.md).\n");
  await fs.writeFile(path.join(dir, "notes", "plan.md"), "# Plan\n\n## Step one\n");
  await fs.writeFile(path.join(dir, "notes", "draft.md"), "# Draft\n\nFirst pass.\n");
  await fs.writeFile(path.join(dir, "notes", "diagram.png"), "png-bytes");
  ({ server, port } = await startServer({ root: dir, initial: "notes/plan.md", port: 47100, store }));
});

after(() => {
  server.closeAllConnections();
  server.close();
  store.close();
});

test("the root, and the docs view's own root, redirect to the initial document", async () => {
  for (const root of ["/", "/docs", "/docs/"]) {
    const res = await get(root);
    assert.equal(res.status, 302, root);
    assert.equal(res.headers.location, "/docs/view/notes/plan.md", root);
  }
});

test("the doc API renders a file and resolves folders to their index", async () => {
  const file = JSON.parse((await get("/docs/api/doc?path=notes/plan.md")).body);
  const folder = JSON.parse((await get("/docs/api/doc?path=")).body);

  assert.equal(file.title, "Plan");
  assert.deepEqual(file.toc.map((h) => h.id), ["plan", "step-one"]);
  assert.equal(folder.path, "README.md");
  assert.match(folder.html, /href="\/docs\/view\/notes\/plan\.md"/);
});

test("the doc API sends other files to the raw route", async () => {
  const res = JSON.parse((await get("/docs/api/doc?path=notes/diagram.png")).body);

  assert.deepEqual(res, { raw: "notes/diagram.png" });
});

test("the tree lists Markdown files under the root", async () => {
  const res = JSON.parse((await get("/docs/api/tree")).body);

  assert.deepEqual([...res.files].sort(), ["README.md", "notes/draft.md", "notes/plan.md"]);
});

test("the tree lists hidden folders' docs only when asked", async () => {
  await fs.mkdir(path.join(dir, ".scratch"), { recursive: true });
  await fs.writeFile(path.join(dir, ".scratch", "spec.md"), "# Spec\n");
  try {
    assert.ok(!JSON.parse((await get("/docs/api/tree")).body).files.includes(".scratch/spec.md"));
    assert.ok(JSON.parse((await get("/docs/api/tree?hidden=1")).body).files.includes(".scratch/spec.md"));
  } finally {
    await fs.rm(path.join(dir, ".scratch"), { recursive: true });
  }
});

test("the docs-only server serves the pages' fonts, and nothing else under /fonts/", async () => {
  const font = await get("/fonts/inter/inter-latin-wght-normal.woff2");
  assert.equal(font.status, 200);
  assert.equal(font.headers["content-type"], "font/woff2");
  assert.equal((await get("/fonts/express/index.js")).status, 404);
  assert.equal((await get("/fonts/inter/..%2F..%2F..%2Fpackage.json")).status, 404);
});

test("the tree counts each doc's unresolved threads by whose turn", async (t) => {
  const file = path.join(dir, "notes", "counted.md");
  await fs.writeFile(file, "# Counted\n");
  t.after(() => fs.rm(file));
  const id = store.createThread({ file, content: "# Counted\n", blockIndex: 0, body: "Why?", author: AGENT });
  const unresolved = async () => JSON.parse((await get("/docs/api/tree")).body).unresolved["notes/counted.md"];
  assert.deepEqual(await unresolved(), { human: 1, agent: 0 }, "an agent's question waits on the human");
  store.reply(id, "Because.", HUMAN);
  assert.deepEqual(await unresolved(), { human: 0, agent: 1 });

  store.setStatus(id, "resolved", HUMAN);
  assert.equal(await unresolved(), undefined);
});

test("the tree counts a doc's empty fields beside its threads, and a field leaves the count once it has any answer", async (t) => {
  const form = "# Form\n\n```galley-field id=a\nA?\n```\n\n```galley-field id=b\nB?\n```\n\n```galley-field\nNo id.\n```\n";
  const file = path.join(dir, "notes", "fields.md");
  await fs.writeFile(file, form);
  t.after(() => fs.rm(file));
  const counts = async () => JSON.parse((await get("/docs/api/tree")).body).unresolved["notes/fields.md"];
  assert.deepEqual(await counts(), { human: 0, agent: 0, fields: 2 }, "a field the page cannot answer counts on neither side");

  store.answerField({ file, content: form, id: "a", body: "Mine.", author: HUMAN, pending: true });
  assert.deepEqual(await counts(), { human: 0, agent: 0, fields: 1 }, "a batched answer takes its field out, like a draft");
  store.sendPending(HUMAN);
  assert.deepEqual(await counts(), { human: 0, agent: 1, fields: 1 });
});

test("files outside the root are refused", async () => {
  [
    await get("/docs/raw/notes%2F..%2F..%2F..%2Fetc%2Fpasswd"),
    await get("/docs/api/doc?path=../../etc/passwd"),
  ].forEach((res) => assert.equal(res.status, 403));
});

test("the viewer page may run scripts only from its own modules and the ones it shares with galley's", async () => {
  const res = await get("/docs/view/notes/plan.md");
  const policy = res.headers["content-security-policy"];

  assert.match(policy, new RegExp(`script-src http://127\\.0\\.0\\.1:${port}/static/docs/js/ http://127\\.0\\.0\\.1:${port}/static/shared/(;|$)`));
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /unsafe-eval|script-src[^;]*'unsafe-inline'/);
});

test("files from the root open sandboxed, except PDFs", async () => {
  await fs.writeFile(path.join(dir, "notes", "page.html"), "<script>parent.postMessage('hi', '*')</script>");
  await fs.writeFile(path.join(dir, "notes", "paper.pdf"), "%PDF-1.4");
  const html = await get("/docs/raw/notes/page.html");
  const md = await get("/docs/raw/notes/plan.md");
  const pdf = await get("/docs/raw/notes/paper.pdf");

  for (const res of [html, md, pdf]) assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(html.headers["content-security-policy"], "sandbox");
  assert.equal(md.headers["content-security-policy"], "sandbox");
  assert.equal(pdf.headers["content-security-policy"], undefined);
});

test("requests that name another host are refused", async () => {
  const res = await get("/docs/api/tree", `evil.example:${port}`);

  assert.equal(res.status, 403);
});

test("writes need mdview's own Origin and a JSON body", async () => {
  const comment = { path: "notes/plan.md", sha: "x", blockIndex: 0, body: "hi" };
  for (const tc of [
    { desc: "no Origin", headers: { Origin: null }, status: 403 },
    { desc: "another site's Origin", headers: { Origin: "https://evil.example" }, status: 403 },
    { desc: "an opaque Origin", headers: { Origin: "null" }, status: 403 },
    { desc: "a form post", headers: { "Content-Type": "application/x-www-form-urlencoded" }, status: 415 },
  ]) {
    assert.equal((await post("/docs/api/comments", comment, tc.headers)).status, tc.status, tc.desc);
  }
  assert.equal((await post("/docs/api/comments", null)).status, 400, "a body that is not an object");
});

test("a doc's first comment tracks it, and comments come back rendered and escaped", async () => {
  const before = await docJson("notes/plan.md");
  const src = await fs.readFile(path.join(dir, "notes", "plan.md"), "utf8");
  assert.equal(before.version, null);
  assert.equal(before.sha, sha256(src));

  const created = await post("/docs/api/comments", {
    path: "notes/plan.md",
    sha: before.sha,
    blockIndex: 1,
    quote: "Step",
    start: 0,
    body: "Is this **right**? <script>alert(1)</script>",
  });
  assert.equal(created.status, 201);

  const after = await docJson("notes/plan.md");
  assert.deepEqual(after.version, { seq: 1 });
  const { threads } = JSON.parse((await get(`/docs/api/comments?path=notes/plan.md&sha=${after.sha}`)).body);
  assert.deepEqual(
    threads.map((t) => [t.id, t.blockIndex, t.state, t.quote]),
    [[created.body.id, 1, "current", "Step"]],
  );
  assert.match(threads[0].messages[0].bodyHtml, /<strong>right<\/strong>/);
  assert.match(threads[0].messages[0].bodyHtml, /&lt;script&gt;/);
});

test("stored versions render read-only, and the version list counts their threads", async () => {
  await fs.writeFile(path.join(dir, "notes", "plan.md"), "# Plan\n\n## Step one\n\nA new paragraph.\n");

  const latest = await docJson("notes/plan.md");
  const old = JSON.parse((await get("/docs/api/doc?path=notes/plan.md&v=1")).body);
  const { versions } = JSON.parse((await get("/docs/api/versions?path=notes/plan.md")).body);

  assert.deepEqual(latest.version, { seq: 2 });
  assert.equal(old.old, true);
  assert.deepEqual(old.version, { seq: 1, latestSeq: 2 });
  assert.doesNotMatch(old.html, /A new paragraph/);
  assert.deepEqual(
    versions.map((v) => [v.seq, v.threads]),
    [
      [2, 0],
      [1, 1],
    ],
  );
  assert.equal((await get("/docs/api/doc?path=notes/plan.md&v=9")).status, 404);
});

test("the viewer batches comments, and agents see them only after Send", async () => {
  const file = path.join(dir, "notes", "batch.md");
  await fs.writeFile(file, "# Batch\n\nOne.\n\nTwo.\n\nThree.\n");
  const doc = await docJson("notes/batch.md");
  const draft = (blockIndex, body) => post("/docs/api/comments", { path: "notes/batch.md", sha: doc.sha, blockIndex, body, pending: true });
  await draft(1, "first");
  await draft(2, "second");

  const viewer = JSON.parse((await get(`/docs/api/comments?path=notes/batch.md&sha=${doc.sha}`)).body);
  assert.deepEqual([viewer.threads.map((t) => t.pending), viewer.pendingCount], [[true, true], 2]);
  assert.deepEqual(store.threadsAt(file).threads, []);

  assert.deepEqual((await post("/docs/api/comments/batch/send", {})).body, { sent: 2 });
  assert.deepEqual(store.threadsAt(file).threads.map((t) => t.waitingOn), ["agent", "agent"]);

  await draft(3, "third, then thrown away");
  assert.deepEqual((await post("/docs/api/comments/batch/discard", {})).body, { discarded: 1 });
  assert.equal(store.threadsAt(file, { includePending: true }).threads.length, 2);
});

test("a first comment on content that changed underneath gets 409", async () => {
  const opened = await docJson("notes/draft.md");
  await fs.writeFile(path.join(dir, "notes", "draft.md"), "# Draft\n\nRewritten by an agent.\n");

  const res = await post("/docs/api/comments", { path: "notes/draft.md", sha: opened.sha, blockIndex: 1, body: "hi" });

  assert.equal(res.status, 409);
});

test("the browser resolves, reopens and replies, but cannot suggest", async () => {
  const file = path.join(dir, "README.md");
  const id = store.createThread({ file, content: await fs.readFile(file, "utf8"), blockIndex: 0, body: "x", author: AGENT });
  const status = (body) => post(`/docs/api/comments/${id}/status`, body).then((res) => res.status);

  assert.equal(await status({ status: "suggested" }), 400);
  assert.equal(await status({ status: "resolved" }), 200);
  assert.equal((await post(`/docs/api/comments/${id}/messages`, { body: "thanks" })).status, 200);
  assert.equal(store.thread(id).thread.status, "resolved");
  assert.equal(await status({ status: "open" }), 200);
  assert.equal((await post("/docs/api/comments/999/status", { status: "open" })).status, 400);
});

test("the browser deletes threads and replies permanently, behind the same Origin check", async () => {
  const file = path.join(dir, "README.md");
  const id = store.createThread({ file, content: await fs.readFile(file, "utf8"), blockIndex: 0, body: "doomed", author: AGENT });
  store.reply(id, "a reply", AGENT);
  const [first, reply] = store.thread(id).thread.messages;

  assert.equal((await post(`/docs/api/comments/${id}/messages/${first.id}/delete`, {})).status, 400);
  assert.equal((await post(`/docs/api/comments/${id}/messages/${reply.id}/delete`, {})).status, 200);
  assert.equal(store.thread(id).thread.messages.length, 1);
  assert.equal((await post(`/docs/api/comments/${id}/delete`, {}, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post(`/docs/api/comments/${id}/delete`, {})).status, 200);
  assert.throws(() => store.thread(id), /No thread/);
});

test("the doorbell rings at once for the viewer's own writes, and soon for other processes'", async () => {
  const file = path.join(dir, "README.md");
  const id = store.createThread({ file, content: await fs.readFile(file, "utf8"), blockIndex: 0, body: "x", author: AGENT });
  const rings = [];
  const req = http.get({ host: "127.0.0.1", port, path: "/api/store-events", headers: { Host: `127.0.0.1:${port}` } });
  await new Promise((resolve) =>
    req.on("response", (res) => {
      res.on("data", (chunk) => {
        if (String(chunk).includes("event: change")) rings.push(Date.now());
      });
      resolve();
    }),
  );

  const browserWrite = Date.now();
  await post(`/docs/api/comments/${id}/messages`, { body: "a reply from the browser" });
  await until(() => rings.length >= 1);
  const cli = await openStore(home);
  const cliWrite = Date.now();
  cli.reply(id, "a reply from another process", AGENT);
  cli.close();
  await until(() => rings.length >= 2);
  req.destroy();

  assert.ok(rings[0] - browserWrite < 100, `the viewer's own write rang after ${rings[0] - browserWrite} ms`);
  assert.ok(rings[1] - cliWrite < 400, `another process's write rang after ${rings[1] - cliWrite} ms`);
});

test("a write from another process streams a comments event", async () => {
  const file = path.join(dir, "README.md");
  const id = store.createThread({ file, content: await fs.readFile(file, "utf8"), blockIndex: 1, body: "x", author: AGENT });

  const stream = await new Promise((resolve, reject) => {
    let timer;
    const req = http.get({ host: "127.0.0.1", port, path: "/docs/api/events?path=README.md", headers: { Host: `127.0.0.1:${port}` } }, async (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
        if (data.includes("event: comments")) {
          clearTimeout(timer);
          req.destroy();
          resolve(data);
        }
      });
      const cli = await openStore(home);
      cli.reply(id, "from the CLI", AGENT);
      cli.close();
    });
    req.on("error", () => {});
    timer = setTimeout(() => {
      req.destroy();
      reject(new Error("no comments event within 3s"));
    }, 3000);
  });

  assert.match(stream, /event: comments/);
});

test("the stylesheet is served as one bundle of the docs view's styles and the shared tokens", async () => {
  const res = await get("/docs/static/style.css");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /^text\/css/);
  assert.match(res.body, /\/\* \.\.\/\.\.\/shared\/styles\/tokens\.css \*\/\n[^]*--state-open:/);
  assert.match(res.body, /\/\* tokens\.css \*\/\n/);
  assert.doesNotMatch(res.body, /@import/);
});

test("/static/ serves the page's own files and the shared modules, and nothing else of galley's", async () => {
  assert.equal((await get("/static/docs/js/main.js")).status, 200);
  assert.equal((await get("/static/shared/lib/cards.js")).status, 200);
  assert.equal((await get("/static/js/main.js")).status, 404, "galley's own page is not the docs view's to serve");
  assert.equal((await get("/static/docs/%2e%2e/js/main.js")).status, 404, "a folder cannot be climbed out of");
  assert.equal((await get("/static/shared/%2e%2e/%2e%2e/package.json")).status, 404);
});

test("the browser answers a field behind the same Origin check, against the doc it saw", async () => {
  const form = "# Form\n\n```galley-field id=why\nWhy?\n```\n";
  await fs.writeFile(path.join(dir, "notes", "form.md"), form);
  const answer = { path: "notes/form.md", sha: sha256(form), id: "why", body: "Because." };

  assert.equal((await post("/docs/api/fields", answer, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/docs/api/fields", { ...answer, sha: "stale" })).status, 409);
  assert.equal((await post("/docs/api/fields", { ...answer, id: "nope" })).status, 400);

  const res = await post("/docs/api/fields", answer);
  assert.equal(res.status, 200);
  const { thread } = store.thread(res.body.id);
  assert.deepEqual([thread.field, thread.answer, thread.messages[0].authorKind], ["why", "Because.", "human"]);
  assert.equal(await fs.readFile(path.join(dir, "notes", "form.md"), "utf8"), form, "the doc itself is never written");
});

test("a field group's answers post together, and one refused answer saves none", async () => {
  const form = "# Form\n\n```galley-field id=a group=g\nA?\n```\n\n```galley-field id=b group=g\nB?\n```\n";
  await fs.writeFile(path.join(dir, "notes", "group-form.md"), form);
  const submit = { path: "notes/group-form.md", sha: sha256(form) };

  assert.equal((await post("/docs/api/fields", { ...submit, answers: [{ id: "a", body: "Ay." }, { id: "c", body: "?" }] })).status, 400);
  const res = await post("/docs/api/fields", { ...submit, answers: [{ id: "a", body: "Ay." }, { id: "b", body: "Bee." }] });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.ids), ["a", "b"]);
  assert.deepEqual(
    Object.values(res.body.ids).map((id) => store.thread(id).thread.messages.map((m) => m.body)),
    [["Ay."], ["Bee."]],
    "the refused post left nothing behind",
  );
});

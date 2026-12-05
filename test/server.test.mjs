import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { keepWarm, startServer } from "../lib/server.mjs";
import { openStore as openDocsStore } from "../lib/docs/store.mjs";
import { openStore } from "../lib/store.mjs";
import { openRepo } from "../lib/repo.mjs";
import { rememberWorktree } from "../lib/worktrees.mjs";
import { until } from "./helpers/browser.mjs";
import { makeRepo } from "./helpers/repo.mjs";

/** main <- a <- b, with b checked out. */
function stackRepo() {
  const repo = makeRepo();
  repo.git("checkout", "-q", "-b", "a");
  repo.commit("a", { "a.txt": "one\n" });
  repo.git("checkout", "-q", "-b", "b");
  repo.commit("b", { "a.txt": "one\ntwo\n" });
  return repo;
}

const servers = [];
after(() => Promise.all(servers.map(({ server }) => new Promise((resolve) => server.close(resolve)))));

async function serve(repo) {
  const started = await startServer({ dir: repo.dir, port: 0 });
  servers.push(started);
  const fetchFrom = (prefix) => async (path, headers = {}) => {
    const res = await fetch(`${prefix}${path}`, { headers, redirect: "manual" });
    return { status: res.status, headers: res.headers, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
  };
  // `get` reads the worktree's paths, under its base; `shared` reads the server's root, where every page's shared files are.
  return { ...started, get: fetchFrom(`${started.origin}${started.base}`), shared: fetchFrom(started.origin) };
}

test("port 0 takes any free port, which the url names and the Host check accepts", async () => {
  const started = await startServer({ dir: stackRepo().dir, port: 0 });
  servers.push(started);
  assert.ok(started.port > 0, `bound to ${started.port}`);
  assert.equal(started.url, `http://127.0.0.1:${started.port}${started.base}/`);
  assert.equal((await fetch(`${started.url}api/info`)).status, 200);
});

test("the worktree is mounted under /w/<name>/; the root lists worktrees, and older links go there", async () => {
  const repo = stackRepo();
  const { base, shared, get } = await serve(repo);
  assert.equal(base, `/w/${encodeURIComponent(path.basename(repo.dir))}`);
  const root = await shared("/");
  assert.equal(root.status, 200);
  assert.match(root.body, new RegExp(`href="${base}/view"`));
  for (const older of ["/view?branch=b", "/docs/view/README.md"]) {
    const moved = await shared(older);
    assert.deepEqual([moved.status, moved.headers.get("location")], [302, "/"], older);
  }
  assert.equal((await shared("/api/info")).status, 404);
  assert.equal((await shared("/w/nothing-by-this-name/view")).status, 404);
  const page = await get("/view");
  assert.equal(page.status, 200);
  assert.match(page.body, new RegExp(`<meta name="galley-base" content="${base}">`));
  assert.match(page.body, new RegExp(`href="${base}/docs/"`));
});

test("a branch tracked onto a stale trunk is too large to show, and diffs right once trunk moves, without a restart", async () => {
  // main is stale: the branch is built on five commits main does not have yet, and Origin recorded main's old tip as its base.
  const repo = makeRepo();
  const stale = repo.sha("main");
  repo.git("checkout", "-q", "-b", "upstream");
  for (let i = 0; i < 5; i++) repo.commit(`upstream ${i}`, { [`u${i}.txt`]: `${i}\n` });
  const fresh = repo.sha("upstream");
  repo.git("checkout", "-q", "-b", "feature");
  repo.commit("feature", { "f.txt": "f\n" });
  repo.git("branch", "-q", "-D", "upstream");
  repo.git("config", "branch.feature.origin-parent", "main");
  repo.git("config", "branch.feature.origin-parent-sha", stale);
  const started = await startServer({ dir: repo.dir, port: 0, maxDiffFiles: 3 });
  servers.push(started);
  const diff = async () => (await fetch(`${started.url}api/diff?branch=feature`)).json();

  const before = await diff();
  assert.deepEqual(before.tooLarge, { files: 6, commits: 6, base: stale, head: repo.sha("feature") });
  assert.deepEqual([before.files, before.sha], [[], null]);

  repo.git("update-ref", "refs/heads/main", fresh);
  const after = await diff();
  assert.equal(after.tooLarge, undefined);
  assert.equal(after.entry.base, fresh);
  assert.deepEqual(after.files.map((f) => f.path), ["f.txt"]);
});

test("the warm-up logs a failure once, and again only when it changes or after a warm-up succeeds", async () => {
  const logged = [];
  const consoleError = console.error;
  console.error = (message) => logged.push(message.replace("galley: could not pre-compute diffs: ", ""));
  try {
    let failure = "boom";
    const listeners = [];
    const review = { warm: async () => {
      if (failure) throw new Error(failure);
    } };
    await keepWarm(review, { listen: (listener) => listeners.push(listener) });
    const refresh = listeners[0];
    await refresh();
    await refresh();
    failure = "bang";
    await refresh();
    failure = null;
    await refresh();
    failure = "bang";
    await refresh();
  } finally {
    console.error = consoleError;
  }
  assert.deepEqual(logged, ["boom", "bang", "bang"]);
});

test("the stack and a branch's committed diff", async () => {
  const repo = stackRepo();
  const { get } = await serve(repo);
  const stack = await get("/api/stack?branch=b");
  assert.deepEqual(stack.body.entries.map((e) => [e.id, e.parent]), [["a", null], ["b", "a"]]);
  assert.equal(stack.body.checkedOut, "b");
  const diff = await get("/api/diff?branch=a&stack=b");
  assert.deepEqual(diff.body.files.map((f) => [f.path, f.status, f.additions]), [["a.txt", "added", 1]]);
});

test("a file's text at a commit, named only by its full hash", async () => {
  const repo = stackRepo();
  const { get } = await serve(repo);
  const head = repo.git("rev-parse", "b").trim();
  const file = (rev, path) => get(`/api/file?${new URLSearchParams({ rev, path })}`);
  assert.deepEqual((await file(head, "a.txt")).body, { contents: "one\ntwo\n" });
  assert.equal((await file("b", "a.txt")).status, 400, "a branch name is refused");
  assert.equal((await file(head.slice(0, 8), "a.txt")).status, 400, "so is a short hash");
  assert.equal((await file(head, "missing.txt")).status, 404);
});

test("an image's bytes at a commit, for raster types only", async () => {
  const repo = stackRepo();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
  repo.write("logo.png", png);
  repo.write("logo.svg", "<svg><script>alert(1)</script></svg>");
  const head = repo.commit("images");
  const { url } = await serve(repo);
  const image = async (path, rev = head) => {
    const res = await fetch(`${url}api/image?${new URLSearchParams({ rev, path })}`);
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
  };
  const res = await image("logo.png");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(res.bytes, png, "the bytes come through unchanged");
  assert.equal((await image("logo.svg")).status, 415, "an SVG is refused, since it could run script");
  assert.equal((await image("a.txt")).status, 415);
  assert.equal((await image("logo.png", "b")).status, 400, "a branch name is refused");
  assert.equal((await image("gone.png")).status, 404);
});

test("the checked-out branch shows only commits: edits on disk, staged or not, and untracked files never show", async () => {
  const repo = stackRepo();
  const { get } = await serve(repo);
  const committed = await get("/api/diff?branch=b");
  repo.write("a.txt", "one\ntwo\nthree\n");
  repo.write("new file.txt", "fresh\n");
  repo.git("add", "new file.txt");
  const dirty = await get("/api/diff?branch=b");
  assert.equal(dirty.body.sha, committed.body.sha);
  assert.deepEqual(dirty.body.files.map((f) => [f.path, f.additions]), [["a.txt", 1]]);
  repo.commit("more");
  assert.deepEqual(
    (await get("/api/diff?branch=b")).body.files.map((f) => [f.path, f.additions]),
    [
      ["a.txt", 2],
      ["new file.txt", 1],
    ],
    "once committed, both show",
  );
});

/** fetch() drops a Host header it is given, so a request naming another host goes through http. */
function statusWithHost(port, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/api/info", headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
}

test("requests naming another host, or other methods, are refused", async () => {
  const repo = stackRepo();
  const { get, url, port } = await serve(repo);
  assert.equal(await statusWithHost(port, "evil.example"), 403);
  assert.equal((await fetch(`${url}api/info`, { method: "PUT" })).status, 405);
  const unknown = await get("/api/diff?branch=nope");
  assert.deepEqual([unknown.status, unknown.body.error], [400, "No local branch named nope."]);
  const page = await get("/view");
  assert.match(page.headers.get("content-security-policy"), /script-src http:\/\/127\.0\.0\.1:\d+\/static\/js\/ http:\/\/127\.0\.0\.1:\d+\/static\/shared\/ http:\/\/127\.0\.0\.1:\d+\/vendor\//);
});

/** A server with a store of its own, and a post() that writes the way the page does. */
async function serveWithStore(repo) {
  return serveWithStoreAndHandle(repo);
}

/** As serveWithStore, also handing back the store, for writes an agent would make. */
async function serveWithStoreAndHandle(repo) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-writes-"));
  const store = await openStore(home);
  const started = { ...(await startServer({ dir: repo.dir, port: 0, store })), store };
  servers.push(started);
  const { origin } = started;
  const at = `${origin}${started.base}`;
  const post = async (route, body, headers = { origin, "content-type": "application/json" }) => {
    const res = await fetch(`${at}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const get = async (route) => (await fetch(`${at}${route}`)).json();
  return { ...started, post, get, origin };
}

test("the page comments on lines, replies, resolves and marks files viewed", async () => {
  const repo = stackRepo();
  const { post, get } = await serveWithStore(repo);
  const diff = await get("/api/diff?branch=b");
  const created = await post("/api/comments", { branch: "b", sha: diff.sha, kind: "lines", path: "a.txt", side: "new", startLine: 2, endLine: 2, body: "Why **two**?" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { threads, pendingCount } = await get(`/api/comments?branch=b&sha=${diff.sha}`);
  assert.deepEqual([threads.length, threads[0].state, threads[0].startLine, pendingCount], [1, "current", 2, 0]);
  assert.match(threads[0].messages[0].bodyHtml, /<strong>two<\/strong>/);
  assert.equal((await post(`/api/comments/${created.body.id}/messages`, { body: "Pending reply", pending: true })).status, 200);
  assert.equal((await get(`/api/comments?branch=b&sha=${diff.sha}`)).pendingCount, 1);
  assert.equal((await post("/api/comments/batch/send", {})).body.sent, 1);
  assert.equal((await post(`/api/comments/${created.body.id}/status`, { status: "resolved" })).status, 200);
  await post("/api/viewed", { branch: "b", path: "a.txt", fileSha: diff.files[0].sha });
  assert.deepEqual((await get(`/api/comments?branch=b&sha=${diff.sha}`)).viewed, { "a.txt": diff.files[0].sha });
  await post("/api/viewed", { branch: "b", path: "a.txt", fileSha: null });
  assert.deepEqual((await get(`/api/comments?branch=b&sha=${diff.sha}`)).viewed, {});
});

test("writes from anywhere but the page, or not in JSON, are refused", async () => {
  const repo = stackRepo();
  const { post, get, origin } = await serveWithStore(repo);
  const diff = await get("/api/diff?branch=b");
  const body = { branch: "b", sha: diff.sha, kind: "branch", body: "hi" };
  assert.equal((await post("/api/comments", body, { "content-type": "application/json" })).status, 403);
  assert.equal((await post("/api/comments", body, { origin: "http://evil.example", "content-type": "application/json" })).status, 403);
  assert.equal((await post("/api/comments", body, { origin, "content-type": "text/plain" })).status, 415);
  assert.equal((await post("/api/comments", { ...body, sha: "stale" })).status, 409);
  assert.equal((await post("/api/comments", { ...body, kind: "lines", path: "a.txt", startLine: 9 })).status, 400);
});

test("a stored version can be read back while the branch moves on", async () => {
  const repo = stackRepo();
  const { post, get } = await serveWithStore(repo);
  const v1 = await get("/api/diff?branch=b");
  await post("/api/comments", { branch: "b", sha: v1.sha, kind: "branch", body: "hi" });
  repo.commit("more", { "a.txt": "one\ntwo\nthree\n" });
  const now = await get("/api/diff?branch=b");
  assert.deepEqual(now.version, { seq: 2, latestSeq: 2 });
  const old = await get("/api/diff?branch=b&v=1");
  assert.deepEqual([old.sha, old.old, old.version.seq], [v1.sha, true, 1]);
  assert.deepEqual((await get("/api/versions?branch=b")).versions.map((v) => v.seq), [2, 1]);
});

test("a description renders from its file without raw HTML, and the page comments on its text", async () => {
  const repo = stackRepo();
  const { post, get, store, repo: served } = await serveWithStoreAndHandle(repo);
  assert.equal((await get("/api/description?branch=b")).description, null);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-desc-")), "b.md");
  fs.writeFileSync(file, "---\ntitle: Two\n---\n## Why\n\nWe need *two*.\n\n<script>alert(1)</script>\n");
  const written = store.linkDescription(served.commonDir, "b", file, { name: "agent", kind: "agent" });
  const { description } = await get("/api/description?branch=b");
  assert.deepEqual([description.title, description.path], ["Two", file]);
  assert.match(description.html, /<h2 data-block="0">Why<\/h2>/);
  assert.match(description.html, /<p data-block="1">We need <em>two<\/em>\.<\/p>/);
  assert.doesNotMatch(description.html, /<script>/);
  const diff = await get("/api/diff?branch=b");
  const created = await post("/api/comments", { branch: "b", sha: diff.sha, kind: "description", descriptionSha: written.sha256, blockIndex: 1, quote: "need two", start: 3, body: "Why two?" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { threads } = await get(`/api/comments?branch=b&sha=${diff.sha}&descriptionSha=${written.sha256}`);
  assert.deepEqual([threads[0].kind, threads[0].state, threads[0].blockIndex, threads[0].start], ["description", "current", 1, 3]);
  assert.equal((await post("/api/comments", { branch: "b", sha: diff.sha, kind: "description", descriptionSha: "stale", blockIndex: 1, body: "x" })).status, 400);

  fs.rmSync(file);
  const missing = (await get("/api/description?branch=b")).description;
  assert.deepEqual([missing.missing, missing.reason, missing.html], [true, "no file there", undefined]);
});

test("an edit to a description file outside the repo reaches the page's live-reload stream", async () => {
  const repo = stackRepo();
  const { get, store, repo: served, port, base } = await serveWithStoreAndHandle(repo);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "galley-desc-")), "b.md");
  fs.writeFileSync(file, "First.\n");
  store.linkDescription(served.commonDir, "b", file, { name: "agent", kind: "agent" });
  await get("/api/description?branch=b");
  const events = http.get({ host: "127.0.0.1", port, path: `${base}/api/events` });
  try {
    const res = await new Promise((resolve) => events.on("response", resolve));
    let seen = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => (seen += chunk));
    // macOS can drop events in a new watch's first moments, so edit again each second until one lands, as a person's later edits would.
    for (let edit = 1; edit <= 5 && !seen.includes("event: change"); edit++) {
      fs.writeFileSync(file, `Second.\n${"\n".repeat(edit)}`);
      await until(() => seen.includes("event: change"), { timeout: 1000, what: "a change event" }).catch(() => {});
    }
    assert.ok(seen.includes("event: change"), "a change event for the description file");
    assert.match((await get("/api/description?branch=b")).description.html, /Second\./);
  } finally {
    events.destroy();
  }
});

test("the doorbell rings when another process writes to the store", async () => {
  const repo = stackRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-doorbell-"));
  const started = await startServer({ dir: repo.dir, port: 0, store: await openStore(home) });
  servers.push(started);
  const rang = new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: started.port, path: "/api/store-events" }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => chunk.includes("event: change") && (res.destroy(), resolve(Date.now())));
    }).on("error", reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const other = await openStore(home);
  const { patch } = await (await fetch(`${started.url}api/diff?branch=b`)).json();
  const wrote = Date.now();
  other.createThread({ repo: started.repo.commonDir, entry: "b", snapshot: { base: "x", head: "y", patch }, kind: "branch", body: "hi", author: { name: "adam", kind: "human" } });
  assert.ok((await rang) - wrote < 500);
});

test("API responses say how long their git commands and the whole request took", async () => {
  const repo = stackRepo();
  const { get } = await serve(repo);
  const timing = (await get("/api/diff?branch=a&stack=b")).headers.get("server-timing");
  const [, gitMs, calls, totalMs] = /^git;dur=([\d.]+);desc="(\d+) git calls", total;dur=([\d.]+)/.exec(timing) ?? [];
  assert.ok(Number(calls) > 0 && Number(gitMs) > 0 && Number(totalMs) > 0, timing);
  assert.match((await get("/api/info")).headers.get("server-timing"), /git;dur=[\d.]+;desc="1 git call"/);
});

/** Fetches a route and returns its Server-Timing's diff-cache result and git call count. */
async function cacheOf(url) {
  const timing = (await fetch(url)).headers.get("server-timing");
  return { cache: /diff-cache;desc="(\w+)"/.exec(timing)?.[1], gitCalls: Number(/(\d+) git call/.exec(timing)?.[1]) };
}

test("the checked-out branch's stack and diffs are computed at start, before any page asks", async () => {
  const repo = stackRepo();
  const { url, warmed } = await serve(repo);
  await warmed;
  for (const diff of [`${url}api/diff?branch=b`, `${url}api/diff?branch=a&stack=b`]) {
    assert.equal((await cacheOf(diff)).cache, "hit", diff);
  }
});

test("once warm, the stack carries each branch's size, so the sidebar needs no second request", async () => {
  const repo = stackRepo();
  const { url, warmed } = await serve(repo);
  await warmed;
  const { sizes } = await (await fetch(`${url}api/stack?branch=b`)).json();
  assert.deepEqual(Object.keys(sizes).sort(), ["a", "b"]);
  assert.deepEqual([sizes.b.files, sizes.b.additions, sizes.b.deletions], [1, 1, 0]);
});

test("a branch reads as merged once trunk holds it, and pushed once the remote's trunk does", async () => {
  const repo = stackRepo();
  // As a stacking tool records them, so merged branches stay in the stack; git history alone folds them into trunk.
  for (const [branch, parent, base] of [["a", "main", repo.sha("main")], ["b", "a", repo.sha("a")]]) {
    repo.git("config", `branch.${branch}.origin-parent`, parent);
    repo.git("config", `branch.${branch}.origin-parent-sha`, base);
    repo.git("config", `branch.${branch}.origin-change`, "7");
  }
  const { url } = await serve(repo);
  const merged = async () => (await (await fetch(`${url}api/overview?stack=b`)).json()).merged;
  assert.deepEqual(await merged(), {});
  repo.git("branch", "-f", "main", "a");
  assert.deepEqual(await merged(), { a: "merged" });
  repo.git("update-ref", "refs/remotes/origin/main", "a");
  assert.deepEqual(await merged(), { a: "pushed" });
  const { merged: carried } = await (await fetch(`${url}api/stack?branch=b`)).json();
  assert.deepEqual(carried, { a: "pushed" }, "once worked out, the stack's response carries it");
  repo.git("branch", "-f", "main", "b");
  assert.deepEqual(await merged(), { a: "pushed", b: "merged" });
});

test("after a commit, the checked-out branch's diff is computed again ahead of the page", async () => {
  const repo = stackRepo();
  const { url, warmed } = await serve(repo);
  await warmed;
  repo.commit("more", { "a.txt": "one\ntwo\nthree\n" });
  const diff = `${url}api/diff?branch=b`;
  await until(async () => (await cacheOf(diff)).cache === "hit" && (await (await fetch(diff)).json()).files[0].additions === 2, {
    what: "the new commit's diff, computed ahead",
  });
});

test("requests that arrive while a diff is computed share that computation", async () => {
  const repo = stackRepo();
  repo.git("checkout", "-q", "-b", "elsewhere", "main");
  repo.commit("elsewhere", { "e.txt": "e\n" });
  repo.git("checkout", "-q", "b");
  const { url, warmed } = await serve(repo);
  await warmed;
  const diff = `${url}api/diff?branch=elsewhere`;
  const results = await Promise.all([cacheOf(diff), cacheOf(diff), cacheOf(diff)]);
  assert.deepEqual(results.map((r) => r.cache).sort(), ["hit", "hit", "miss"]);
});

test("fonts come from their packages, and /fonts/ serves nothing else", async () => {
  const repo = stackRepo();
  const { shared } = await serve(repo);
  const font = await shared("/fonts/inter/inter-latin-wght-normal.woff2");
  assert.deepEqual([font.status, font.headers.get("content-type")], [200, "font/woff2"]);
  assert.equal((await shared("/fonts/express/index.js")).status, 404);
  assert.equal((await shared("/fonts/inter/..%2F..%2F..%2Fpackage.json")).status, 404);
});

test("the diff view's stylesheet arrives bundled with the shared tokens", async () => {
  const { shared } = await serve(stackRepo());
  const css = (await shared("/static/styles.css")).body;
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /--state-open:/);
});

test("static files cannot climb out of their folder", async () => {
  const repo = stackRepo();
  const { shared } = await serve(repo);
  assert.equal((await shared("/static/..%2f..%2fpackage.json")).status, 404);
  assert.equal((await shared("/static/js/main.js")).status, 200);
});

test("the repo's Markdown docs are served under /docs/, with their comments in the same store", async () => {
  const repo = stackRepo();
  repo.commit("docs", { "README.md": "# Readme\n\nA paragraph.\n", "notes/plan.md": "# Plan\n\nShip it first.\n" });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-docs-"));
  const store = await openStore(home);
  const docsStore = await openDocsStore(home);
  const started = await startServer({ dir: repo.dir, port: 0, store, docsStore });
  servers.push(started);
  const { origin, base } = started;
  const at = `${origin}${base}`;
  const json = async (route) => (await fetch(`${at}${route}`)).json();

  const root = await fetch(`${at}/docs/`, { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), `${base}/docs/view/`);
  const info = await json("/docs/api/info");
  assert.deepEqual([info.root, info.diffView, info.comments], [started.repo.top, `${base}/view`, true]);
  assert.deepEqual((await json("/docs/api/tree")).files, ["notes/plan.md", "README.md"]);
  const page = await fetch(`${at}/docs/view/notes/plan.md`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src [^;]*\/static\/docs\/js\/ [^;]*\/static\/shared\//, "the docs page keeps its own policy");

  const doc = await json("/docs/api/doc?path=notes/plan.md");
  const created = await fetch(`${at}/docs/api/comments`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ path: "notes/plan.md", sha: doc.sha, blockIndex: 1, quote: "Ship it", start: 0, body: "Why first?" }),
  });
  assert.ok(created.ok, `${created.status} ${await created.clone().text()}`);
  const { id } = await created.json();
  assert.deepEqual(docsStore.threadsAt(path.join(started.repo.top, "notes/plan.md")).threads.map((t) => [t.id, t.quote]), [[id, "Ship it"]]);
  assert.equal((await fetch(`${at}/docs/api/comments`, { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await fetch(`${at}/api/info`)).status, 200, "the stack's own routes are untouched");
});

test("one server serves several worktrees, each under its own name, without mixing them up", async () => {
  const one = stackRepo();
  const two = stackRepo();
  two.commit("only in two", { "two.txt": "two\n" });
  const started = await startServer({ dir: one.dir, port: 0 });
  servers.push(started);
  const other = await started.mount(two.dir);
  assert.notEqual(other.base, started.base);
  const info = async (base) => (await fetch(`${started.origin}${base}/api/info`)).json();
  assert.deepEqual([(await info(started.base)).top, (await info(other.base)).top], [one.dir, two.dir]);
  const files = async (base) => (await (await fetch(`${started.origin}${base}/api/diff?branch=b`)).json()).files.map((f) => f.path);
  assert.ok(!(await files(started.base)).includes("two.txt"));
  assert.ok((await files(other.base)).includes("two.txt"));
});

test("a worktree recorded by another process opens on its first request, and closes once idle", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-recorded-"));
  const started = await startServer({ home, port: 0, idleMs: 500 });
  servers.push(started);
  const repo = stackRepo();
  const { name } = rememberWorktree(home, await openRepo(repo.dir));
  const health = async () => (await (await fetch(`${started.origin}/api/health`)).json()).worktrees.map((w) => w.name);
  assert.deepEqual(await health(), []);
  const info = await fetch(`${started.origin}/w/${encodeURIComponent(name)}/api/info`);
  assert.equal(info.status, 200);
  assert.equal((await info.json()).top, repo.dir);
  assert.deepEqual(await health(), [name]);
  await until(async () => (await health()).length === 0, { what: "the idle worktree to close" });
  assert.equal((await fetch(`${started.origin}/w/${encodeURIComponent(name)}/api/info`)).status, 200, "and it opens again when asked");
});

test("a worktree with a page's live-reload stream open stays open past the idle time, and closes once the page goes", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galley-held-"));
  const started = await startServer({ home, port: 0, idleMs: 200 });
  servers.push(started);
  const { name } = rememberWorktree(home, await openRepo(stackRepo().dir));
  const health = async () => (await (await fetch(`${started.origin}/api/health`)).json()).worktrees.map((w) => w.name);
  const stream = http.get({ host: "127.0.0.1", port: started.port, path: `/w/${encodeURIComponent(name)}/api/events` });
  await new Promise((resolve) => stream.on("response", resolve));
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(await health(), [name], "the open stream holds it");
  stream.destroy();
  await until(async () => (await health()).length === 0, { what: "the worktree to close once the stream did" });
  assert.equal((await fetch(`${started.origin}/w/%E0%A4%A/view`)).status, 404, "a malformed name is no worktree");
});

import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { branchDiff, MAX_DIFF_FILES, sha256 } from "./branch-diff.mjs";
import { parseDiff } from "./diff.mjs";
import { sendPage } from "./page.mjs";
import { renderCommentBody, renderDescription, summarizeDescription } from "./render.mjs";
import { humanName, isStackEntry, STACK_SNAPSHOT, StoreError } from "./store.mjs";
import { git, GitError, isAncestor } from "./git.mjs";
import { localBranches, mtimeOf, openRepo, worktreeName } from "./repo.mjs";
import { findWorktree, listWorktrees, rememberWorktree } from "./worktrees.mjs";
import { namesOf } from "./board/names.mjs";
import { findProject, serveBoardPages } from "./board/pages.mjs";
import { BoardError } from "./board/model.mjs";
import { threadPath } from "./thread-links.mjs";
import { loadStack, SOURCES, StackError, staleTrunkWarning } from "./stack.mjs";
import { recordCache, serverTiming, timeRequest } from "./timing.mjs";
import { DiffCache } from "./diff-cache.mjs";
import { fileKinds } from "./file-kinds.mjs";
import { VENDOR_DIR } from "./vendor.mjs";
import { watchFiles, watchRepo } from "./watch.mjs";
import { createDocsHandler, isDocsPath } from "./docs/server.mjs";
import { bundleCss } from "./css-bundle.mjs";
import { fontFile } from "./fonts.mjs";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const STYLES_ENTRY = path.join(PUBLIC_DIR, "styles.css");
const BOARD_STYLES_ENTRY = path.join(PUBLIC_DIR, "board", "styles.css");
const HEARTBEAT_MS = 20_000;
const STORE_POLL_MS = 100;
const MAX_BODY_BYTES = 64 * 1024;
const THREAD_ROUTE = /^\/api\/comments\/(\d+)\/(messages|status|delete)$/;
const MESSAGE_DELETE_ROUTE = /^\/api\/comments\/(\d+)\/messages\/(\d+)\/delete$/;
const HUMAN_STATUSES = new Set(["resolved", "open"]);
const PORT_ATTEMPTS = 20;
// How long a worktree nobody asks for keeps watching its repo.
const IDLE_MS = 30 * 60_000;
// Files whose changes mean a stack's records changed. Listed per source in lib/sources/.
const RECORD_FILES = [".graphite_metadata.db", "config", "gh-stack"];

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

// Images a diff previews, by extension. SVG is left out: it is text, so it diffs as code, and opened on its own it could run script on galley's origin.
// Keep in step with IMAGE_EXTENSIONS in public/js/diffs.js.
const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, type = "text/plain; charset=utf-8", headers = {}) {
  const timing = serverTiming();
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...(timing && { "Server-Timing": timing }), ...headers });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), TYPES[".json"]);
}

/** Serves a file from `dir`, refusing paths that climb out of it. */
async function sendFrom(res, dir, rel, headers = {}) {
  const abs = path.resolve(dir, rel);
  if (path.relative(dir, abs).startsWith("..")) return send(res, 404, "not found");
  try {
    const stat = await fs.stat(abs);
    if (!stat.isFile()) return send(res, 404, "not found");
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(abs)] ?? "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
      ...headers,
    });
    createReadStream(abs).pipe(res);
  } catch {
    send(res, 404, "not found");
  }
}

/**
 * The page's Content-Security-Policy. Diffs show other people's code and
 * agents act on comments made here, so only galley's own scripts run: the
 * page's, the modules it shares with the docs view, and Pierre's bundle.
 * Pierre's renderer puts its styles inline inside shadow roots, hence
 * 'unsafe-inline' for styles only.
 */
/** The board and home pages' policy: their one script, and nothing inline. */
function boardPolicy(host) {
  return pagePolicy(host).replace(/script-src [^;]*/, `script-src http://${host}/static/board/js/`);
}

function pagePolicy(host) {
  return [
    "default-src 'self'",
    `script-src http://${host}/static/js/ http://${host}/static/shared/ http://${host}/vendor/`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * One repo under review. Stacks are slow to build on large repos, so each
 * is cached under a token that changes when any branch moves or any
 * stacking tool's records change. Stacks and diffs are cached as promises,
 * so a page asking while a warm-up computes the same one waits for it
 * instead of starting another.
 */
class Review {
  #stacks = new Map();
  diffs = new DiffCache();

  constructor(repo, { source, store, initialBranch, maxDiffFiles }) {
    this.repo = repo;
    this.source = source;
    this.store = store;
    this.maxDiffFiles = maxDiffFiles;
    /** The stack a page asked for last: the one the next page load likely asks for again. */
    this.lastStack = initialBranch;
    /** Watches a description file for edits; startServer connects it to the live-reload stream. */
    this.watchDescription = () => {};
  }

  // mergeState()'s results by stack, trunk and remote trunk tips: promises, and the settled values.
  #mergeStates = new Map();
  #mergeSettled = new Map();

  async #stackToken() {
    const heads = await localBranches(this.repo);
    const tips = [...heads].map(([name, head]) => `${name}=${head.sha}`).join("\n");
    const records = RECORD_FILES.map((file) => mtimeOf(path.join(this.repo.commonDir, file))).join(",");
    return `${tips}\n${records}`;
  }

  /** The branch checked out now; it changes when someone runs git checkout. */
  async checkedOut() {
    return (await git(this.repo.top, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowExit: [1] })).trim() || null;
  }

  async stack(branch, source = this.source) {
    const token = await this.#stackToken();
    const key = `${branch}\0${source ?? ""}`;
    const cached = this.#stacks.get(key);
    if (cached?.token === token) return cached.stack;
    const stack = loadStack(this.repo, { entry: branch, source });
    this.#stacks.set(key, { token, stack });
    stack.catch(() => this.#stacks.get(key)?.stack === stack && this.#stacks.delete(key));
    return stack;
  }

  /**
   * Computes the stack a page is likeliest to open next, and each branch's
   * diff in it, the checked-out branch's first, so they are cached before
   * a page asks.
   */
  async warm() {
    if (!this.lastStack) return;
    const stack = await this.stack(this.lastStack);
    const checkedOut = await this.checkedOut();
    const entries = [...stack.entries].sort((a, b) => (b.id === checkedOut) - (a.id === checkedOut));
    for (const entry of entries) await this.diff(entry.id, this.lastStack);
    await this.mergeState(stack);
  }

  /**
   * Which of a stack's branches are in trunk: "merged" when the branch's
   * head is reachable from the local trunk, "pushed" when it is also
   * reachable from the remote's trunk (origin/<trunk>, as of the last push
   * or fetch); absent when neither. Ancestry cannot see squash merges,
   * which make new commits. Checks run bottom-up and stop on a chain at its
   * first unmerged branch, since nothing above it can be merged. Cached
   * until a branch, the trunk or the remote's trunk moves.
   */
  async mergeState(stack) {
    const key = await this.#mergeKey(stack);
    if (!this.#mergeStates.has(key)) {
      const computing = this.#computeMergeState(stack);
      this.#mergeStates.set(key, computing);
      computing.then((state) => this.#mergeSettled.set(key, state)).catch(() => this.#mergeStates.delete(key));
    }
    return this.#mergeStates.get(key);
  }

  /** The merge state mergeState() has already worked out for `stack`, without working any out; null when it has not. */
  async cachedMergeState(stack) {
    return this.#mergeSettled.get(await this.#mergeKey(stack)) ?? null;
  }

  async #mergeKey(stack) {
    const remoteTrunk = (await git(this.repo.top, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${stack.trunk}`], { allowExit: [1] })).trim();
    return `${stack.entries.map((e) => `${e.id}=${e.head}`).join(",")}|${stack.trunk}=${(await localBranches(this.repo)).get(stack.trunk)?.sha ?? ""}|${remoteTrunk}`;
  }

  async #computeMergeState(stack) {
    const state = {};
    const unmerged = new Set();
    const local = `refs/heads/${stack.trunk}`;
    const remote = `refs/remotes/origin/${stack.trunk}`;
    for (const entry of stack.entries) {
      if (unmerged.has(entry.parent) || !(await isAncestor(this.repo.top, entry.head, local))) {
        unmerged.add(entry.id);
        continue;
      }
      state[entry.id] = (await isAncestor(this.repo.top, entry.head, remote)) ? "pushed" : "merged";
    }
    return state;
  }

  async entry(branch, stackOf) {
    const stack = await this.stack(stackOf ?? branch);
    const entry = stack.entries.find((e) => e.id === branch);
    if (!entry) throw new HttpError(404, `${branch} is not in the stack of ${stackOf ?? branch}.`);
    return entry;
  }

  /**
   * A branch's diff as it is now, or its stored version `seq`, with a
   * summary of each file. Reading the current diff of a commented branch
   * records it as a version.
   */
  async diff(branch, stackOf, seq = null) {
    if (isStackEntry(branch)) return this.#stackDiff(branch);
    const entry = await this.entry(branch, stackOf);
    if (seq !== null) {
      const stored = this.store?.versionAt(this.repo.commonDir, branch, seq);
      if (!stored) throw new HttpError(404, `No version ${seq} of ${branch} is stored.`);
      // Versions stored before galley showed only commits may have been the working tree.
      const old = { base: stored.base, head: stored.head, patch: stored.patch, sha: stored.sha256, uncommitted: stored.workingTree };
      return { entry: { ...entry, base: stored.base, head: stored.head }, version: stored, old: seq !== stored.latestSeq, files: await this.#summarize(old.patch), ...old };
    }
    const key = this.diffs.key(entry.base, entry.head);
    let pending = this.diffs.get(key);
    recordCache(Boolean(pending));
    if (!pending) {
      pending = branchDiff(this.repo, entry, { maxFiles: this.maxDiffFiles }).then(async (computed) =>
        computed.tooLarge ? { ...computed, patch: "", sha: null, files: [] } : { ...computed, files: await this.#summarize(computed.patch) },
      );
      this.diffs.set(key, pending);
      pending.catch(() => this.diffs.delete(key));
    }
    let diff;
    try {
      diff = await pending;
    } catch (err) {
      throw new HttpError(500, `Could not diff ${branch} from ${entry.base.slice(0, 10)} to ${entry.head.slice(0, 10)}: ${err.message}`);
    }
    if (diff.tooLarge) return { entry, version: null, old: false, ...diff };
    const version = this.#observe(entry, diff.patch);
    return { entry, version: version && { seq: version.seq, latestSeq: version.seq }, old: false, ...diff };
  }

  /** A file at a commit: its text, for highlighting a diff and expanding its unmodified lines, or with `encoding` "buffer" its bytes, for an image preview. */
  async fileAt(rev, filePath, encoding = "utf8") {
    try {
      return await git(this.repo.top, ["cat-file", "blob", `${rev}:${filePath}`], { encoding });
    } catch (err) {
      if (err instanceof GitError && err.code === 128) throw new HttpError(404, `${filePath} is not in ${rev.slice(0, 8)}.`);
      throw err;
    }
  }

  /** Each file of a patch, summarized, with its kind: "test", "generated", or null (lib/file-kinds.mjs). */
  async #summarize(patch) {
    const files = summarize(patch);
    const kinds = await fileKinds(this.repo, files.map((f) => f.path));
    return files.map((f) => ({ ...f, kind: kinds.get(f.path) ?? null }));
  }

  /** A stack description's entry has no code of its own: an empty diff, so threads on it work as a branch's do. */
  #stackDiff(stackEntry) {
    const { base, head, patch } = STACK_SNAPSHOT;
    const entry = { id: stackEntry, base, head };
    const version = this.#observe(entry, patch);
    return { entry, version: version && { seq: version.seq, latestSeq: version.seq }, old: false, base, head, patch, sha: sha256(patch), files: [] };
  }

  /** The entry of the stack description for `stack`, or null when it has none. */
  stackEntry(stack) {
    return this.store?.stackEntry(this.repo.commonDir, stack.entries.map((e) => e.id)) ?? null;
  }

  /**
   * The overview of the stack of `stackOf`: its description's entry and
   * that entry's empty diff (what threads on it are made on), and each
   * branch's title, first paragraph and size.
   */
  async overview(stackOf) {
    const stack = await this.stack(stackOf);
    const branches = await Promise.all(
      stack.entries.map(async (entry) => {
        const diff = await this.diff(entry.id, stackOf);
        const description = this.#readDescription(entry.id);
        const readable = description && !description.missing;
        return {
          id: entry.id,
          title: readable ? description.title : null,
          summaryHtml: readable ? summarizeDescription(description.body) : null,
          ...this.#sizeOf(entry.id, diff),
        };
      }),
    );
    const entry = this.stackEntry(stack);
    return { entry, diff: entry && this.#stackDiff(entry), branches, merged: await this.mergeState(stack) };
  }

  /**
   * The size of each entry of `stack` whose current diff is already
   * computed, by branch name, without computing any: the stack's response
   * carries them, so the sidebar shows sizes with its first paint once the
   * stack is warm.
   */
  cachedSizes(stack) {
    const sizes = {};
    for (const entry of stack.entries) {
      const diff = this.diffs.peek(this.diffs.key(entry.base, entry.head));
      if (diff) sizes[entry.id] = this.#sizeOf(entry.id, diff);
    }
    return sizes;
  }

  /**
   * Whether a branch is marked viewed as a whole: "viewed" when its diff
   * still hashes to `diffSha` as when it was marked, "changed" when it has
   * changed since, null when it is not marked.
   */
  branchViewed(branch, diffSha) {
    const markedOn = this.store?.branchViewedOn(this.repo.commonDir, branch) ?? null;
    if (!markedOn) return null;
    return markedOn === diffSha ? "viewed" : "changed";
  }

  /**
   * A branch's size from its diff ({files, sha, tooLarge}), and how much of it is
   * viewed: {files, additions, deletions, viewed, changed, tooLarge, branch},
   * `viewed` counting files marked as they read now, `changed` those marked
   * on an earlier diff, and `branch` the whole branch's mark (branchViewed).
   * `byKind` gives the counts for its tests and generated files, which the
   * page leaves out of what it shows while they are hidden.
   */
  #sizeOf(branch, { files, sha, tooLarge }) {
    const marks = this.store?.viewed(this.repo.commonDir, branch) ?? {};
    const count = (some) => ({
      files: some.length,
      additions: some.reduce((n, f) => n + f.additions, 0),
      deletions: some.reduce((n, f) => n + f.deletions, 0),
      viewed: some.filter((f) => marks[f.path] === f.sha).length,
      changed: some.filter((f) => marks[f.path] && marks[f.path] !== f.sha).length,
    });
    return {
      ...count(files),
      tooLarge: tooLarge ?? null,
      branch: this.branchViewed(branch, sha),
      byKind: { test: count(files.filter((f) => f.kind === "test")), generated: count(files.filter((f) => f.kind === "generated")) },
    };
  }

  /** Marks a branch viewed as a whole on its current diff, or with `viewed` false, takes the mark away. Files keep their own marks. Returns the branch's mark. */
  async setBranchViewed(branch, stackOf, viewed) {
    const diff = await this.diff(branch, stackOf);
    this.store.setBranchViewed(this.repo.commonDir, branch, viewed ? diff.sha : null);
    return { branchViewed: this.branchViewed(branch, diff.sha) };
  }

  /** An entry's description as its file reads now, from the store's link; the file is watched from then on, so edits reload the page. */
  #readDescription(entry) {
    const found = this.store?.description(this.repo.commonDir, entry);
    if (found) this.watchDescription(found.path);
    return found ?? null;
  }

  /**
   * An entry's description, rendered: {path, shownPath, title, sha256,
   * editedAt, html}, or {path, shownPath, missing, reason} when its file
   * cannot be read; null when none is linked.
   */
  description(entry) {
    const found = this.#readDescription(entry);
    if (!found) return null;
    const where = { path: found.path, shownPath: shownPath(found.path, this.repo.top) };
    if (found.missing) return { ...where, missing: true, reason: found.reason };
    return { ...where, title: found.title, sha256: found.sha256, editedAt: found.editedAt, html: renderDescription(found.body) };
  }

  /** Threads on a branch, placed against the diff (`sha`) and description (`descriptionSha`) the page rendered. */
  comments(branch, sha, descriptionSha) {
    const result = this.store.threadsAt(this.repo.commonDir, branch, { sha, descriptionSha, includePending: true });
    const threads = (result?.threads ?? []).map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, bodyHtml: renderCommentBody(m.body) })) }));
    return {
      version: result?.version ?? null,
      threads,
      pendingCount: this.store.pendingCount(),
      viewed: this.store.viewed(this.repo.commonDir, branch),
      branchViewed: this.branchViewed(branch, sha),
    };
  }

  /**
   * Starts a thread on the diff the page rendered, named by its hash: the
   * current diff, or a stored version. A diff that moved on since, on a
   * branch that had no comments yet, is gone, and the page must reload.
   */
  async createThread(body, author) {
    const branch = String(body.branch ?? "");
    const current = await this.diff(branch, body.stack || undefined);
    const patch = current.sha === body.sha ? current.patch : this.store.patchForSha(this.repo.commonDir, branch, String(body.sha ?? ""));
    if (patch === null) throw new HttpError(409, "This branch's diff changed since you opened it.");
    return this.store.createThread({
      repo: this.repo.commonDir,
      entry: branch,
      snapshot: { base: current.entry.base, head: current.entry.head, patch },
      kind: body.kind,
      path: body.path ?? null,
      side: body.side ?? "new",
      startLine: body.startLine ?? null,
      endLine: body.endLine ?? null,
      quote: String(body.quote ?? ""),
      start: Number.isInteger(body.start) ? body.start : undefined,
      descriptionSha: body.descriptionSha,
      blockIndex: Number.isInteger(body.blockIndex) ? body.blockIndex : undefined,
      body: String(body.body ?? ""),
      author,
      pending: body.pending === true,
    });
  }

  /** Records a commented branch's patch as a version and returns it, logging instead of failing the page when the store cannot. */
  #observe(entry, patch) {
    try {
      return this.store?.observe(this.repo.commonDir, entry.id, { base: entry.base, head: entry.head, patch })?.version ?? null;
    } catch (err) {
      console.error(`galley: could not record a version of ${entry.id}: ${err.message}`);
      return null;
    }
  }
}

/** A path as the page shows it: relative to the repo when inside it, else with the home folder as ~. */
function shownPath(file, top) {
  const inRepo = path.relative(top, file);
  if (!inRepo.startsWith("..") && !path.isAbsolute(inRepo)) return inRepo;
  const home = os.homedir();
  return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
}

/**
 * Each file in a patch, for the file list and headers. `sha` hashes what
 * the diff shows of the file, so a "viewed" mark can tell when it changed.
 */
function summarize(patch) {
  return parseDiff(patch).map((f) => ({
    path: f.newPath ?? f.oldPath,
    oldPath: f.oldPath,
    status: f.status,
    binary: f.binary,
    additions: f.additions,
    deletions: f.deletions,
    firstLine: f.hunks.flatMap((h) => h.lines).find((l) => l.kind !== "context")?.new ?? f.hunks[0]?.newStart ?? 1,
    sha: sha256(JSON.stringify([f.oldPath, f.newPath, f.status, f.oldMode, f.newMode, f.hunks.map((h) => h.lines.map((l) => l.kind[0] + l.text))])),
  }));
}

/**
 * Refuses writes that did not come from galley's own page. Browsers send
 * Origin on every POST, and a cross-site JSON POST needs a CORS preflight
 * that galley never approves, so together the two checks stop any other
 * site from posting comments through the browser, which agents would act on.
 */
function checkWriteRequest(req, allowedHosts) {
  let origin;
  try {
    origin = new URL(req.headers.origin ?? "");
  } catch {
    throw new HttpError(403, "Writes must come from galley's own page.");
  }
  if (origin.protocol !== "http:" || !allowedHosts.has(origin.host)) throw new HttpError(403, "Writes must come from galley's own page.");
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Writes must be JSON.");
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY_BYTES) return reject(new HttpError(413, "That request is too large."));
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reject(new HttpError(400, "The request body is not JSON."));
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return reject(new HttpError(400, "The request body must be a JSON object."));
      resolve(body);
    });
    req.on("error", reject);
  });
}

async function handleWrite(req, res, pathname, { review, allowedHosts }) {
  if (!review.store) throw new HttpError(503, "Comments are off because the comment store did not open.");
  checkWriteRequest(req, allowedHosts);
  const body = await readJsonBody(req);
  const author = { name: humanName(), kind: "human", session: null };
  const store = review.store;

  if (pathname === "/api/comments") return sendJson(res, 201, { id: await review.createThread(body, author) });
  if (pathname === "/api/comments/batch/send") return sendJson(res, 200, { sent: store.sendPending(author) });
  if (pathname === "/api/comments/batch/discard") return sendJson(res, 200, { discarded: store.discardPending(author) });
  if (pathname === "/api/viewed") {
    if (typeof body.branch !== "string" || typeof body.path !== "string") throw new HttpError(400, "Name a branch and a path.");
    store.setViewed(review.repo.commonDir, body.branch, body.path, typeof body.fileSha === "string" ? body.fileSha : null);
    return sendJson(res, 200, {});
  }
  if (pathname === "/api/viewed/branch") {
    if (typeof body.branch !== "string" || typeof body.viewed !== "boolean") throw new HttpError(400, "Name a branch, and whether it is viewed.");
    return sendJson(res, 200, await review.setBranchViewed(body.branch, typeof body.stack === "string" ? body.stack : undefined, body.viewed));
  }
  const messageMatch = MESSAGE_DELETE_ROUTE.exec(pathname);
  if (messageMatch) {
    store.deleteMessage(messageMatch[1], messageMatch[2], author);
    return sendJson(res, 200, { id: Number(messageMatch[1]) });
  }
  const match = THREAD_ROUTE.exec(pathname);
  if (!match) throw new HttpError(404, "not found");
  const [, id, action] = match;
  const pending = body.pending === true;
  if (action === "messages") store.reply(id, String(body.body ?? ""), author, { pending });
  else if (action === "delete") store.deleteThread(id, author);
  else {
    if (!HUMAN_STATUSES.has(body.status)) throw new HttpError(400, 'status must be "resolved" or "open".');
    store.setStatus(id, body.status, author, undefined, { pending });
  }
  return sendJson(res, 200, { id: Number(id) });
}

function changeTokenOf(store) {
  try {
    return store?.changeToken() ?? null;
  } catch {
    return null;
  }
}

/**
 * Rings every listener when the store changes: right after this viewer's own
 * writes, and within STORE_POLL_MS of writes from other processes, which
 * SQLite reports through PRAGMA data_version. It polls only while someone is
 * listening.
 */
function createDoorbell(store) {
  const listeners = new Set();
  let token = null;
  let timer = null;
  const ring = () => {
    token = changeTokenOf(store);
    for (const listener of listeners) listener();
  };
  store.onWrite(ring);
  return {
    listen(listener) {
      listeners.add(listener);
      if (!timer) {
        token = changeTokenOf(store);
        timer = setInterval(() => {
          if (changeTokenOf(store) !== token) ring();
        }, STORE_POLL_MS);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
  };
}

/**
 * Streams a bare "change" event whenever the repo or the comment store may
 * have changed. Pages refetch what they show, and `galley comments wait`
 * re-checks the store.
 */
function streamChanges(req, res, changes) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
  res.write("retry: 1500\n\n");
  const stop = changes.listen(() => res.write("event: change\ndata: \n\n"));
  const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
  req.on("close", () => {
    stop();
    clearInterval(heartbeat);
  });
}

/**
 * Watches the repo, and every description file read, for the server's
 * life; listeners hear once each burst of changes settles. A commit or a
 * stacking tool's rewrite moves a branch, which changes what the page
 * shows; description files may live outside the repo.
 */
function watchChanges(repo) {
  const listeners = new Set();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const stopWatching = watchRepo(repo, tell);
  const descriptionFiles = watchFiles(tell);
  return {
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watchDescription: descriptionFiles.add,
    stop() {
      stopWatching();
      descriptionFiles.stop();
    },
  };
}

/**
 * Keeps the stack a page is likeliest to open, and every diff in it,
 * computed ahead of the page: at start, and again after each burst of
 * changes settles. One warm-up runs at a time; changes during one run it
 * again when it ends. A failure is logged once, and again only when it
 * changes or after a warm-up succeeds, since every refresh repeats it.
 * Returns the first warm-up.
 */
export function keepWarm(review, changes) {
  let running = false;
  let again = false;
  let lastFailure = null;
  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await review.warm();
      } while (again);
      lastFailure = null;
    } catch (err) {
      // A detached HEAD or a trunk checkout has no stack to warm, and the page says so when asked.
      if (!(err instanceof StackError) && err.message !== lastFailure) console.error(`galley: could not pre-compute diffs: ${err.message}`);
      lastFailure = err.message;
    } finally {
      running = false;
    }
  };
  changes.listen(run);
  return run();
}

/** Logs, once at start, when the stack's local trunk is far behind origin's; a stack that cannot load says so elsewhere. */
function warnIfTrunkIsStale(review) {
  if (!review.lastStack) return;
  review
    .stack(review.lastStack)
    .then((stack) => staleTrunkWarning(review.repo, stack.trunk))
    .then((warning) => warning && console.error(`galley: ${warning}`))
    .catch(() => {});
}

/**
 * What every worktree's pages share, served once at the server's root: the
 * pages' modules and stylesheet under /static/, Pierre's bundle under
 * /vendor/, and fonts. Returns false for any other path.
 */
async function serveShared(res, pathname) {
  if (pathname === "/static/styles.css") {
    send(res, 200, await bundleCss(STYLES_ENTRY), TYPES[".css"]);
  } else if (pathname === "/static/board/styles.css") {
    send(res, 200, await bundleCss(BOARD_STYLES_ENTRY), TYPES[".css"]);
  } else if (pathname.startsWith("/static/")) {
    await sendFrom(res, PUBLIC_DIR, pathname.slice("/static/".length));
  } else if (pathname.startsWith("/vendor/")) {
    await sendFrom(res, VENDOR_DIR, pathname.slice("/vendor/".length));
  } else if (pathname.startsWith("/fonts/")) {
    const file = fontFile(pathname);
    if (file) await sendFrom(res, path.dirname(file), path.basename(file));
    else send(res, 404, "not found");
  } else {
    return false;
  }
  return true;
}

/**
 * One worktree's review and docs: a stack opened on `dir`, watched for
 * changes and kept warm, with its docs under /docs/. Its `handle(req, res,
 * url)` takes `url` relative to where the worktree is mounted, and `base`
 * is that mount's path ("" at the server's root), which it puts in front of
 * every link and redirect it sends. The host check and the shared files
 * are the server's (serveShared), and so is `doorbell` when it serves
 * several worktrees from one store.
 */
export async function openWorktree({ dir, base = "", initialBranch = null, source = null, store = null, docsStore = null, doorbell = store && createDoorbell(store), maxDiffFiles = MAX_DIFF_FILES, allowedHosts }) {
  const repo = await openRepo(dir);
  initialBranch ??= repo.branch;
  const review = new Review(repo, { source, store, initialBranch, maxDiffFiles });
  const changes = watchChanges(repo);
  review.watchDescription = changes.watchDescription;
  // The docs view of the repo's Markdown, under /docs/, beside the stack; it handles its own reads and writes.
  const docs = createDocsHandler({ root: repo.top, base, allowedHosts, store: docsStore, diffView: `${base}/view` });

  async function handle(req, res, url) {
    const { pathname, searchParams } = url;
    if (isDocsPath(pathname)) return docs(req, res, url);
    if (req.method === "POST") return handleWrite(req, res, pathname, { review, allowedHosts });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");

    if (pathname === "/") {
      res.writeHead(302, { Location: `${base}/view` });
      return res.end();
    }
    if (pathname === "/view") {
      return sendPage(res, path.join(PUBLIC_DIR, "index.html"), base, { "Content-Security-Policy": pagePolicy(req.headers.host) });
    }
    if (pathname === "/api/info") {
      return sendJson(res, 200, {
        repo: path.basename(review.repo.top),
        top: review.repo.top,
        checkedOut: await review.checkedOut(),
        initialBranch,
        sources: SOURCES.map((s) => s.name),
        comments: Boolean(review.store),
        user: review.store ? humanName() : null,
      });
    }
    if (pathname === "/api/stack") {
      const branch = searchParams.get("branch");
      if (!branch) throw new HttpError(400, "Name a branch.");
      const source = searchParams.get("source") || undefined;
      review.lastStack = branch;
      const comments = review.store?.countsByEntry(review.repo.commonDir) ?? {};
      const stack = await review.stack(branch, source);
      return sendJson(res, 200, {
        ...stack,
        stackEntry: review.stackEntry(stack),
        checkedOut: await review.checkedOut(),
        comments,
        sizes: review.cachedSizes(stack),
        merged: await review.cachedMergeState(stack),
      });
    }
    if (pathname === "/api/overview") {
      const stackOf = searchParams.get("stack");
      if (!stackOf) throw new HttpError(400, "Name a branch in the stack.");
      return sendJson(res, 200, await review.overview(stackOf));
    }
    if (pathname === "/api/diff") {
      const branch = searchParams.get("branch");
      if (!branch) throw new HttpError(400, "Name a branch.");
      const seq = searchParams.get("v") ? Number(searchParams.get("v")) : null;
      return sendJson(res, 200, await review.diff(branch, searchParams.get("stack") || undefined, seq));
    }
    if (pathname === "/api/file") {
      const rev = searchParams.get("rev") ?? "";
      const filePath = searchParams.get("path") ?? "";
      // A full hash only, so the revision can be nothing else: no ref names, no `-` options.
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(rev) || !filePath) throw new HttpError(400, "Name a commit by its full hash, and a path.");
      return sendJson(res, 200, { contents: await review.fileAt(rev, filePath) });
    }
    if (pathname === "/api/image") {
      const rev = searchParams.get("rev") ?? "";
      const filePath = searchParams.get("path") ?? "";
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(rev) || !filePath) throw new HttpError(400, "Name a commit by its full hash, and a path.");
      const type = IMAGE_TYPES[path.extname(filePath).toLowerCase()];
      if (!type) throw new HttpError(415, `galley previews only ${Object.keys(IMAGE_TYPES).join(", ")} images.`);
      return send(res, 200, await review.fileAt(rev, filePath, "buffer"), type, { "X-Content-Type-Options": "nosniff" });
    }
    if (pathname === "/api/comments") {
      const branch = searchParams.get("branch");
      if (!branch) throw new HttpError(400, "Name a branch.");
      if (!review.store) return sendJson(res, 200, { version: null, threads: [], pendingCount: 0, viewed: {}, off: true });
      return sendJson(res, 200, review.comments(branch, searchParams.get("sha") || undefined, searchParams.get("descriptionSha") || undefined));
    }
    if (pathname === "/api/description") {
      const branch = searchParams.get("branch");
      if (!branch) throw new HttpError(400, "Name a branch.");
      return sendJson(res, 200, { description: review.description(branch) });
    }
    if (pathname === "/api/versions") {
      const branch = searchParams.get("branch");
      return sendJson(res, 200, { versions: review.store && branch ? review.store.versions(review.repo.commonDir, branch) : [] });
    }
    if (pathname === "/api/events") return streamChanges(req, res, changes);
    if (pathname === "/api/store-events") {
      if (!doorbell) return send(res, 404, "comments are off");
      return streamChanges(req, res, doorbell);
    }
    return send(res, 404, "not found");
  }

  const warmed = keepWarm(review, changes);
  warnIfTrunkIsStale(review);
  return { repo, review, handle, warmed, close: () => changes.stop() };
}

/**
 * What sits at the server's root besides the shared files and the
 * worktrees: "/" lists the worktrees open or recorded; links from before
 * worktrees were mounted (/view, /docs/...) go there too, since they don't
 * say which worktree they meant; /t/<id> redirects to wherever thread <id>
 * sits (lib/thread-links.mjs); POST /api/asks/<id>/done is the board page's
 * Done on an ask; /api/health says which worktrees are open;
 * and the store's doorbell stays at /api/store-events, where `comments
 * wait` rings.
 */
async function serveRoot(req, res, url, { worktrees, doorbell, boards, home, store, docsStore, allowedHosts }) {
  const { pathname } = url;
  if (pathname === "/api/store-events") {
    if (!doorbell) return send(res, 404, "comments are off");
    return streamChanges(req, res, doorbell);
  }
  const done = /^\/api\/asks\/(\d+)\/done$/.exec(pathname);
  if (done && req.method === "POST" && boards) {
    checkWriteRequest(req, allowedHosts);
    const { note } = await readJsonBody(req);
    if (note !== undefined && typeof note !== "string") throw new HttpError(400, "A note is text.");
    try {
      boards.done(Number(done[1]), { name: humanName(), kind: "human" }, note);
    } catch (err) {
      if (err instanceof BoardError) throw new HttpError(400, err.message);
      throw err;
    }
    return sendJson(res, 200, { done: Number(done[1]) });
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 404, "not found");
  if (pathname === "/view" || isDocsPath(pathname)) {
    res.writeHead(302, { Location: "/" });
    return res.end();
  }
  if (pathname === "/api/health") return sendJson(res, 200, { worktrees: worktrees.health() });
  const thread = /^\/t\/(\d+)$/.exec(pathname);
  if (thread) {
    const target = store && threadPath({ store, home, boards }, Number(thread[1]));
    if (!target) return send(res, 404, "No thread by that number in a worktree galley knows.");
    res.writeHead(302, { Location: target });
    return res.end();
  }
  if (boards) {
    const policy = { "Content-Security-Policy": boardPolicy(req.headers.host) };
    const sendPage = (r, status, body, type) => send(r, status, body, type, policy);
    if (serveBoardPages(req, res, url, { boards, home, store, docsStore }, sendPage)) return;
  }
  if (pathname === "/") {
    const items = worktrees
      .known()
      .map((w) => `<li><a href="/w/${encodeURIComponent(w.name)}/view">${escapeHtml(w.name)}</a> <span>${escapeHtml(w.top)}</span></li>`);
    return send(res, 200, `<!doctype html><meta charset="utf-8"><title>galley</title><h1>galley</h1><ul>${items.join("")}</ul>`, "text/html; charset=utf-8");
  }
  return send(res, 404, "not found");
}

/** A URL path segment decoded, or `fallback` when its percent-encoding is malformed. */
function decodeOr(segment, fallback) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return fallback;
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

/**
 * The worktrees one server has open, by name. A worktree opens on its first
 * request, found among those mounted in this process or recorded under
 * `home` (lib/worktrees.mjs), and closes its watchers once nothing has asked
 * for it in `idleMs` and no response of its is still open (a page's
 * live-reload stream stays open for as long as the page does); the next
 * request opens it again.
 */
function worktreeSet({ home, idleMs, open }) {
  const mounted = new Map(); // name -> {top, source}, added by mount() and kept
  const live = new Map(); // name -> {opening, lastUsed, open: responses still being sent}
  const recordOf = (name) => mounted.get(name) ?? (home ? findWorktree(home, name) : null);
  const sweep = setInterval(() => {
    for (const [name, entry] of live) {
      if (entry.open > 0 || Date.now() - entry.lastUsed < idleMs) continue;
      live.delete(name);
      entry.opening.then((w) => w.close(), () => {});
    }
  }, Math.min(idleMs, 60_000));
  sweep.unref();

  return {
    /**
     * Opens (or reuses) the worktree named `name`, or null when no worktree
     * has that name. With `res`, the worktree stays open at least until that
     * response ends.
     */
    get(name, res = null) {
      if (name === null) return null;
      let entry = live.get(name);
      if (!entry) {
        const record = recordOf(name);
        if (!record) return null;
        entry = { opening: open(name, record), lastUsed: Date.now(), open: 0 };
        live.set(name, entry);
        const { opening } = entry;
        // A worktree that fails to open is forgotten, so the next request tries again.
        opening.catch(() => live.delete(name));
      }
      entry.lastUsed = Date.now();
      if (res) {
        const held = entry;
        held.open++;
        res.once("close", () => {
          held.open--;
          held.lastUsed = Date.now();
        });
      }
      return entry.opening;
    },
    mount(name, record) {
      mounted.set(name, record);
      return this.get(name);
    },
    known() {
      const byName = new Map((home ? listWorktrees(home) : []).map((w) => [w.name, w]));
      for (const [name, record] of mounted) byName.set(name, { name, ...record });
      return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
    health() {
      return [...live].map(([name, entry]) => ({ name, lastUsed: new Date(entry.lastUsed).toISOString() }));
    },
    close() {
      clearInterval(sweep);
      for (const entry of live.values()) entry.opening.then((w) => w.close(), () => {});
      live.clear();
    },
  };
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

/**
 * One server for every worktree's review and docs, on 127.0.0.1, starting
 * at `port` and moving up past ports in use; port 0 takes any free port, as
 * tests do. A worktree's stack and docs sit under /w/<name>/ and open on
 * first request: those recorded under `home` (lib/worktrees.mjs) by name,
 * and `dir`'s at once when it's given. Without a comment `store`, every
 * page is read-only. A diff changing more than `maxDiffFiles` files is
 * reported as too large instead of computed. Docs' comments go through
 * `docsStore`, the docs view's wrapper on the same store as `store`, and
 * with `boards` (lib/board/store.mjs) "/" is the home page and each
 * project's board is at /p/<project>/.
 *
 * Returns the server, its `port` and `origin`; with `dir`, also that
 * worktree's `repo`, `base`, `url` (its page), and `warmed`, which settles
 * once its checked-out stack and diffs are computed. `mount(dir, {source})`
 * adds another worktree and returns the same fields for it.
 */
export async function startServer({ dir = null, home = null, initialBranch = null, source = null, port = 4645, store = null, docsStore = null, boards = null, maxDiffFiles = MAX_DIFF_FILES, idleMs = IDLE_MS }) {
  const allowedHosts = new Set();
  const doorbell = store && createDoorbell(store);
  const worktrees = worktreeSet({
    home,
    idleMs,
    open: (name, record) =>
      openWorktree({ dir: record.top, base: `/w/${encodeURIComponent(name)}`, initialBranch: record.initialBranch ?? null, source: record.source ?? null, store, docsStore, doorbell, maxDiffFiles, allowedHosts }),
  });
  const server = http.createServer();
  server.once("close", () => worktrees.close());
  let origin;

  // Each project's docs, at /p/<project>/docs/ with its document root: {project, handler}, made on first request and kept.
  const projectDocs = new Map();
  function projectDocsFor(name) {
    const project = boards && name !== null && findProject({ boards, home }, name);
    if (!project) return null;
    if (!projectDocs.has(project.key)) {
      const worktree = namesOf(boards.projects(), home).worktree(project.worktree);
      const handler = createDocsHandler({ root: project.docs, base: `/p/${encodeURIComponent(name)}`, allowedHosts, store: docsStore, diffView: `/w/${encodeURIComponent(worktree)}/view` });
      projectDocs.set(project.key, handler);
    }
    return { project, handler: projectDocs.get(project.key) };
  }

  async function mount(at, options = {}) {
    const repo = await openRepo(at);
    const name = home ? rememberWorktree(home, repo, { source: options.source ?? null }).name : worktreeName(repo);
    const worktree = await worktrees.mount(name, { top: repo.top, source: options.source ?? null, initialBranch: options.initialBranch ?? null });
    const base = `/w/${encodeURIComponent(name)}`;
    return { name, base, url: `${origin}${base}/`, repo: worktree.repo, warmed: worktree.warmed };
  }

  // Opened before listening, so a directory that is no repo fails without taking a port.
  const first = dir ? await openRepo(dir) : null;
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
    const candidate = port + attempt;
    try {
      await listen(server, candidate);
    } catch (err) {
      if (err.code !== "EADDRINUSE") throw err;
      continue;
    }
    const bound = server.address().port;
    origin = `http://127.0.0.1:${bound}`;
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) allowedHosts.add(`${host}:${bound}`);
    server.on("request", (req, res) => {
      timeRequest(async () => {
        if (!allowedHosts.has(req.headers.host ?? "")) return send(res, 403, "forbidden host");
        const url = new URL(req.url, "http://localhost");
        const mounted = /^\/w\/([^/]+)(\/.*)?$/.exec(url.pathname);
        if (mounted) {
          const opening = worktrees.get(decodeOr(mounted[1], null), res);
          if (!opening) return send(res, 404, "no worktree by that name");
          const worktree = await opening;
          return worktree.handle(req, res, new URL(`${mounted[2] ?? "/"}${url.search}`, "http://localhost"));
        }
        const docsOf = /^\/p\/([^/]+)(\/docs(?:\/.*)?)$/.exec(url.pathname);
        if (docsOf) {
          const found = projectDocsFor(decodeOr(docsOf[1], null));
          if (!found) return send(res, 404, "No project by that name.");
          if (!existsSync(found.project.docs)) return send(res, 404, "This project's docs folder is gone.");
          return found.handler(req, res, new URL(`${docsOf[2]}${url.search}`, "http://localhost"));
        }
        if ((req.method === "GET" || req.method === "HEAD") && (await serveShared(res, url.pathname))) return;
        return serveRoot(req, res, url, { worktrees, doorbell, boards, home, store, docsStore, allowedHosts });
      }).catch((err) => {
        const status = err instanceof HttpError ? err.status : err instanceof StackError || err instanceof StoreError ? 400 : 500;
        if (!res.headersSent) sendJson(res, status, { error: String(err?.message ?? err) });
        else res.end();
      });
    });
    const started = { server, port: bound, origin, mount };
    if (!first) return started;
    try {
      return { ...started, ...(await mount(first.top, { source, initialBranch })) };
    } catch (err) {
      server.close();
      throw err;
    }
  }
  throw new Error(`No free port in ${port}-${port + PORT_ATTEMPTS - 1}`);
}

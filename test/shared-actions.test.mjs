import { test } from "node:test";
import assert from "node:assert/strict";
import { threadActions } from "../public/shared/comments/actions.js";

/** The actions over a fake server: every POST is recorded, and `fail` makes the next one refuse. */
function setup(base) {
  const posts = [];
  const toasts = [];
  const comments = { active: 7, batch: false, pendingCount: 2, replyText: new Map([[7, "half typed"]]) };
  let reloads = 0;
  let afterWrites = 0;
  let fail = null;
  const actions = threadActions({
    base,
    comments,
    reload: async () => reloads++,
    afterWrite: () => afterWrites++,
    postJson: async (url, body) => {
      posts.push([url, body]);
      if (fail) throw Object.assign(new Error(fail), { status: 400 });
      return url.endsWith("/batch/send") ? { sent: 2 } : { id: 1 };
    },
    toast: (message) => toasts.push(message),
  });
  return { actions, posts, toasts, comments, counts: () => [reloads, afterWrites], failNext: (message) => (fail = message) };
}

test("each action posts to its page's API, then reloads and redraws", async () => {
  for (const base of ["", "/docs"]) {
    const { actions, posts, counts } = setup(base);
    await actions.setStatus(3, "resolved");
    await actions.deleteThread(4);
    await actions.sendBatch();
    assert.deepEqual(posts.map(([url]) => url), [`${base}/api/comments/3/status`, `${base}/api/comments/4/delete`, `${base}/api/comments/batch/send`]);
    assert.deepEqual(counts(), [3, 3]);
  }
});

test("resolving or deleting the open thread closes it, and a reopen joins the batch while batching", async () => {
  const { actions, posts, comments } = setup("");
  comments.batch = true;
  await actions.setStatus(7, "open");
  assert.deepEqual(posts.at(-1)[1], { status: "open", pending: true });
  assert.equal(comments.active, 7, "reopening keeps it open");
  await actions.setStatus(7, "resolved");
  assert.deepEqual(posts.at(-1)[1], { status: "resolved", pending: false });
  assert.equal(comments.active, null);
  comments.active = 7;
  await actions.deleteThread(7);
  assert.deepEqual([comments.active, comments.replyText.has(7)], [null, false], "and drops what was typed in it");
});

test("a reply sends what was typed, and a refused one stays in its box to try again", async () => {
  const { actions, posts, toasts, comments, failNext } = setup("/docs");
  const input = { value: "  Why?  ", disabled: false, closest: () => ({ dataset: { thread: "7" } }) };
  failNext("The thread is gone.");
  await actions.sendReply(input);
  assert.deepEqual([input.disabled, comments.replyText.get(7), toasts], [false, "half typed", ["The thread is gone."]]);
  failNext(null);
  await actions.sendReply(input);
  assert.deepEqual(posts.at(-1), ["/docs/api/comments/7/messages", { body: "Why?", pending: false }]);
  assert.equal(comments.replyText.has(7), false);
  assert.equal(await actions.sendReply({ ...input, value: "   " }), null, "an empty reply sends nothing");
});

test("discarding the batch and deleting a message ask first, and a no sends nothing", async () => {
  const { actions, posts, toasts } = setup("");
  const asked = [];
  globalThis.confirm = (message) => (asked.push(message), false);
  try {
    await actions.discardBatch();
    await actions.deleteMessage(3, 9);
    assert.deepEqual(posts, []);
    assert.match(asked[0], /Discard 2 pending comments\?/);
    globalThis.confirm = () => true;
    await actions.deleteMessage(3, 9);
    await actions.sendBatch();
    assert.deepEqual(posts.map(([url]) => url), ["/api/comments/3/messages/9/delete", "/api/comments/batch/send"]);
    assert.deepEqual(toasts, ["Sent 2 comments to the agent"]);
  } finally {
    delete globalThis.confirm;
  }
});

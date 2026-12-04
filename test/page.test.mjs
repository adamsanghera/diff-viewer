import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { sendPage } from "../lib/page.mjs";

async function served(html, base) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "galley-page-"));
  const file = path.join(dir, "index.html");
  await fs.writeFile(file, html);
  const server = http.createServer((_req, res) => sendPage(res, file, base));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
    return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
  } finally {
    server.close();
  }
}

test("a page's {{base}} is filled with the path its worktree is served under", async () => {
  const page = await served('<meta name="galley-base" content="{{base}}"><a href="{{base}}/docs/">Docs</a>', "/w/galley");
  assert.equal(page.status, 200);
  assert.match(page.type, /^text\/html/);
  assert.equal(page.body, '<meta name="galley-base" content="/w/galley"><a href="/w/galley/docs/">Docs</a>');
});

test("at the server's root {{base}} is empty, and a base can't break out of its attribute", async () => {
  assert.equal((await served('<a href="{{base}}/view">', "")).body, '<a href="/view">');
  assert.equal((await served('<a href="{{base}}/view">', '/w/"><script>')).body, '<a href="/w/&quot;&gt;&lt;script&gt;/view">');
});

/** The comment controls in the top bar: the comments button, the batch bar, and the version chip and menu. */
import { renderCommentChrome as renderSharedChrome } from "../../../shared/comments/chrome.js";
import { $, getJson, toast } from "../dom.js";
import { ago } from "../../../shared/lib/format.js";
import { encodePath } from "../lib/paths.js";
import { commentThreads, state } from "../state.js";
import { BASE } from "../../../shared/lib/base.js";

export function renderCommentChrome() {
  renderSharedChrome($, { threads: commentThreads(), pendingCount: state.comments.pendingCount, version: state.comments.version, noun: "this doc" });
}

export async function toggleVersionsMenu() {
  if (closeVersionsMenu() || !state.doc) return;
  const doc = state.doc;
  let versions;
  try {
    ({ versions } = await getJson(`${BASE}/docs/api/versions?path=${encodeURIComponent(doc.path)}`));
  } catch (err) {
    toast(err.message);
    return;
  }
  const viewing = state.viewVersion ?? versions[0]?.seq;
  const menu = $("#versions-menu");
  menu.innerHTML = versions
    .map((v, i) => {
      const href = `${BASE}/docs/view/${encodePath(doc.path)}${i === 0 ? "" : `?v=${v.seq}`}`;
      const notes = [i === 0 && "latest", ago(Date.parse(v.observedAt)), v.threads && `${v.threads} new comment${v.threads === 1 ? "" : "s"}`];
      return `<a href="${href}"${v.seq === viewing ? ' class="here"' : ""}><span>v${v.seq}</span><span class="notes">${notes.filter(Boolean).join(" · ")}</span></a>`;
    })
    .join("");
  menu.hidden = false;
  const chip = $("#version").getBoundingClientRect();
  menu.style.top = `${chip.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(chip.left, innerWidth - menu.offsetWidth - 8))}px`;
}

export function closeVersionsMenu() {
  const menu = $("#versions-menu");
  if (menu.hidden) return false;
  menu.hidden = true;
  return true;
}

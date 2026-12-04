/** The comment controls in the top bar: the comments button, the batch bar, and the version chip and its menu. */
import { renderCommentChrome } from "../../shared/comments/chrome.js";
import { escapeHtml } from "../lib/format.js";
import { $, getJson, state } from "../state.js";
import { railShown } from "./rail.js";
import { BASE } from "../../shared/lib/base.js";

export function renderHeader() {
  renderCommentChrome($, {
    threads: state.comments.threads,
    pendingCount: state.comments.pendingCount,
    // The stored version being read, which names the latest it is behind, or the latest itself. The overview has none.
    version: state.overview ? null : (state.version ?? state.diff?.version ?? null),
    noun: "this branch's diff",
    alwaysShowButton: true,
    pressed: railShown(),
    hint: "c shows or hides the margin",
  });
}

export async function toggleVersions() {
  const menu = $("#versions-menu");
  if (!menu.hidden) {
    menu.hidden = true;
    return;
  }
  const { versions } = await getJson(`${BASE}/api/versions?${new URLSearchParams({ branch: state.branch })}`);
  const shown = state.version?.seq ?? state.diff?.version?.seq;
  menu.innerHTML = versions
    .map((v, i) => {
      const label = i === 0 ? "latest" : new Date(v.observedAt).toLocaleString();
      const threads = v.threads ? ` · ${v.threads} ${v.threads === 1 ? "comment" : "comments"}` : "";
      return `<button type="button" class="version-row${v.seq === shown ? " current" : ""}" data-seq="${i === 0 ? "" : v.seq}">v${v.seq} <span class="faint">${escapeHtml(label)}${threads}</span></button>`;
    })
    .join("");
  menu.hidden = false;
}

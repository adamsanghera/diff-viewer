/** The comment controls in the top bar: the comments button, the batch bar, and the version chip and its menu. */
import { escapeHtml } from "../lib/format.js";
import { $, getJson, state } from "../state.js";
import { railShown } from "./rail.js";

export function renderHeader() {
  const threads = state.comments.threads;
  const unresolved = threads.filter((t) => t.status !== "resolved").length;
  const button = $("#comments-btn");
  button.hidden = false;
  $("#comments-count").textContent = unresolved ? String(unresolved) : "";
  button.classList.toggle("attention", threads.some((t) => t.waitingOn === "human" && t.status !== "resolved"));
  button.setAttribute("aria-pressed", String(railShown()));
  const pending = state.comments.pendingCount;
  $("#batch").hidden = pending === 0;
  $("#batch-count").textContent = `${pending} pending`;
  const version = state.overview ? null : (state.version ?? state.diff?.version);
  const chip = $("#version");
  chip.hidden = !version;
  if (version) {
    chip.textContent = state.version ? `v${version.seq} of ${version.latestSeq}` : `v${version.seq}`;
    chip.classList.toggle("old", Boolean(state.version));
  }
}

export async function toggleVersions() {
  const menu = $("#versions-menu");
  if (!menu.hidden) {
    menu.hidden = true;
    return;
  }
  const { versions } = await getJson(`/api/versions?${new URLSearchParams({ branch: state.branch })}`);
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

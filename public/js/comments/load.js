/** Loading the shown branch's threads and viewed marks from the server, and drawing what depends on them. */
import { renderedPaths } from "../filters.js";
import { getJson, state } from "../state.js";
import { commentHooks } from "./hooks.js";
import { renderComments, threadsInline } from "./rail.js";
import { BASE } from "../../shared/lib/base.js";

export async function loadComments() {
  if (!state.comments.enabled || !state.diff) return;
  // A diff too large to show, or one that failed, has no lines for threads to sit on.
  if (!state.diff.sha) {
    state.comments.threads = [];
    renderComments();
    return;
  }
  const params = new URLSearchParams({ branch: state.branch, sha: state.diff.sha });
  if (state.description?.sha256) params.set("descriptionSha", state.description.sha256);
  const data = await getJson(`${BASE}/api/comments?${params}`);
  const before = JSON.stringify([state.comments.threads, state.comments.viewed]);
  state.comments.threads = data.threads;
  state.comments.pendingCount = data.pendingCount;
  state.comments.viewed = data.viewed;
  state.comments.branchViewed = { branch: state.branch, mark: data.branchViewed };
  state.comments.version = data.version;
  if (state.comments.active && !data.threads.some((t) => t.id === state.comments.active)) state.comments.active = null;
  const changed = before !== JSON.stringify([state.comments.threads, state.comments.viewed]);
  // A new thread on a hidden test or generated file brings that file into view.
  if (state.views.length && renderedPaths() !== state.renderedPaths) commentHooks.renderFiles();
  renderComments({ annotationsChanged: changed && threadsInline() });
  if (changed) commentHooks.renderTree();
}

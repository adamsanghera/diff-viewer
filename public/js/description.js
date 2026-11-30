/**
 * The branch's description above its diff. Comments on its text are
 * anchored and painted by comments/anchors/description.js.
 */
import { escapeHtml } from "./lib/format.js";
import { $, state } from "./state.js";

/** Draws the description, or a note saying how an agent writes one. */
export function renderDescription() {
  const box = $("#description");
  const d = state.description;
  box.hidden = false;
  if (!d) {
    box.classList.add("empty");
    box.innerHTML = state.overview
      ? `<p class="faint">No stack description yet. The agent writing this stack links a Markdown file with <code>galley describe --stack &lt;file&gt;</code>: what the stack is for and how its branches fit together.</p>`
      : `<p class="faint">No description yet. The agent writing this branch links a Markdown file with <code>galley describe &lt;file&gt;</code>; it becomes the PR's body.</p>`;
    return;
  }
  if (d.missing) {
    box.classList.add("empty");
    box.innerHTML = `<p class="faint">The description file is missing: <code>${escapeHtml(d.shownPath)}</code> (${escapeHtml(d.reason)}). Restore it, or link another with <code>galley describe</code>.</p>`;
    return;
  }
  box.classList.remove("empty");
  const meta = `<p class="description-meta faint" title="${escapeHtml(d.path)}"><code>${escapeHtml(d.shownPath)}</code> · edited ${new Date(d.editedAt).toLocaleString()}</p>`;
  box.innerHTML = `${d.title ? `<h2 class="description-title">${escapeHtml(d.title)}</h2>` : ""}${meta}<div class="description-body" id="description-body">${d.html}</div>`;
}

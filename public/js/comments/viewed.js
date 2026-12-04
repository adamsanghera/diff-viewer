/** Viewed marks: a file's, which collapses it, and the whole branch's own. */
import { $, postJson, state, toast } from "../state.js";
import { commentOnFile } from "./anchors/lines.js";
import { commentHooks } from "./hooks.js";
import { BASE } from "../../shared/lib/base.js";

/** A file is viewed when marked so as its diff reads now; a mark on an older diff means it changed since. */
export function viewedState(file) {
  const mark = state.comments.viewed[file.path];
  if (!mark) return "unviewed";
  return mark === file.sha ? "viewed" : "changed";
}

/**
 * Marks a file viewed or not. Checking it collapses the file and
 * unchecking expands it, once, at that moment; after that the person
 * collapses and expands it as they like (the header's chevron).
 */
async function setViewed(item, viewed) {
  try {
    await postJson(`${BASE}/api/viewed`, { branch: state.branch, path: item.file.path, fileSha: viewed ? item.file.sha : null });
    state.comments.viewed = { ...state.comments.viewed, [item.file.path]: viewed ? item.file.sha : undefined };
    if (!viewed) delete state.comments.viewed[item.file.path];
    commentHooks.setCollapsed(item, viewed);
    commentHooks.renderTree();
  } catch (err) {
    toast(err.message);
  }
}

/**
 * The branch shown's own viewed mark: "viewed", "changed" (its diff changed
 * since it was marked), or null. Set only with v or the header's button,
 * never by viewing every file.
 */
function branchMark() {
  const known = state.comments.branchViewed;
  return known?.branch === state.branch ? known.mark : null;
}

/** The branch header's toggle for marking the whole branch viewed (v). */
export function renderBranchViewed() {
  const slot = $("#branch-viewed");
  if (!slot) return;
  const files = state.diff?.files ?? [];
  if (!state.comments.enabled || state.overview || state.version?.old || !files.length) {
    slot.innerHTML = "";
    return;
  }
  const mark = branchMark();
  const [label, title] =
    mark === "viewed"
      ? ["✓ Branch viewed", "Take the branch's viewed mark away; files keep theirs (v)"]
      : mark === "changed"
        ? ["↻ Changed since viewed", "The branch changed since you marked it viewed; mark it again (v)"]
        : ["Mark branch viewed", "Mark the branch viewed as a whole; its files keep their own marks (v)"];
  slot.innerHTML = `<button class="btn btn-viewed${mark === "viewed" ? " is-viewed" : mark === "changed" ? " is-changed" : ""}" type="button" data-branch-viewed title="${title}">${label}</button>`;
}

/** Marks the branch shown viewed as a whole, or when it is marked, takes the mark away. Its files' marks stay as they are. */
export async function toggleBranchViewed() {
  if (!state.comments.enabled || state.overview || !state.diff?.files.length) return;
  try {
    const result = await postJson(`${BASE}/api/viewed/branch`, { branch: state.branch, stack: state.stackOf, viewed: branchMark() !== "viewed" });
    state.comments.branchViewed = { branch: state.branch, mark: result.branchViewed };
    renderBranchViewed();
  } catch (err) {
    toast(err.message);
  }
}

/** The controls in a file's header: viewed, comment, and open in Cursor. */
export function headerControls(item, openLink) {
  const box = document.createElement("span");
  box.className = "file-controls";
  if (state.comments.enabled) {
    const status = viewedState(item.file);
    const label = document.createElement("label");
    label.className = `viewed viewed-${status}`;
    label.title = status === "changed" ? "Changed since you marked it viewed" : "Mark viewed: collapses the file until it changes";
    label.innerHTML = `<input type="checkbox"${status === "viewed" ? " checked" : ""}> ${status === "changed" ? "Changed since viewed" : "Viewed"}`;
    label.querySelector("input").addEventListener("change", (event) => setViewed(item, event.target.checked));
    const comment = document.createElement("button");
    comment.type = "button";
    comment.className = "link";
    comment.textContent = "Comment";
    comment.title = "Comment on the whole file";
    comment.addEventListener("click", () => commentOnFile(item, comment));
    box.append(label, comment);
  }
  box.append(openLink);
  return box;
}

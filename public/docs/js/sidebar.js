/** The file list: its folders, the filter, and showing or hiding it. */
import { $, getJson, root } from "./dom.js";
import { escapeHtml } from "../../shared/lib/format.js";
import { encodePath } from "./lib/paths.js";
import { buildTree } from "./lib/tree.js";
import { state } from "./state.js";

export const NARROW = matchMedia("(max-width: 820px)");
const CHEVRON = '<svg class="icon" aria-hidden="true"><use href="#i-chevron"/></svg>';

/** Set by main.js: `resized` runs after showing or hiding the list changes the page's layout. */
export const sidebarHooks = { resized() {} };

export function toggleSidebar() {
  if (NARROW.matches) {
    root.classList.toggle("sidebar-open");
    return;
  }
  const hidden = root.classList.toggle("no-sidebar");
  localStorage.setItem("mdview.sidebar", hidden ? "hidden" : "shown");
  sidebarHooks.resized();
}

export function showSidebar() {
  if (NARROW.matches) root.classList.add("sidebar-open");
  else if (root.classList.contains("no-sidebar")) toggleSidebar();
}

const NONE = { human: 0, agent: 0 };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Pills counting unresolved threads waiting on you and on an agent, each left out at zero. `where` ends their titles. */
function unresolvedBadges({ human, agent }, where = "") {
  const pill = (side, n, title) => (n ? `<span class="unresolved" data-waiting-on="${side}" title="${escapeHtml(title + where)}">${n}</span>` : "");
  return pill("human", human, `${plural(human, "thread")} waiting on you`) + pill("agent", agent, `${plural(agent, "thread")} waiting on an agent`);
}

/** Unresolved threads, by whose turn, in every doc inside `node` at any depth. */
function unresolvedIn(node) {
  const total = { ...NONE };
  for (const file of node.files) {
    const counts = state.unresolved[file] ?? NONE;
    total.human += counts.human;
    total.agent += counts.agent;
  }
  for (const child of node.dirs.values()) {
    const counts = unresolvedIn(child);
    total.human += counts.human;
    total.agent += counts.agent;
  }
  return total;
}

function renderNode(node, prefix, expandAll) {
  const list = document.createElement("ul");
  for (const [name, child] of node.dirs) {
    const dirPath = prefix ? `${prefix}/${name}` : name;
    const open = expandAll || state.expanded.has(dirPath);
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.className = "dir-label";
    button.setAttribute("aria-expanded", String(open));
    // An open folder shows its docs' own badges, so only a closed one sums them.
    const badges = open ? "" : unresolvedBadges(unresolvedIn(child), " inside");
    button.innerHTML = `${CHEVRON}<span class="name">${escapeHtml(name)}</span>${badges}`;
    button.addEventListener("click", () => {
      if (state.expanded.has(dirPath)) state.expanded.delete(dirPath);
      else state.expanded.add(dirPath);
      saveExpanded();
      renderTree();
    });
    item.append(button);
    if (open) item.append(renderNode(child, dirPath, expandAll));
    list.append(item);
  }
  for (const file of node.files) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.className = "file";
    link.href = `/docs/view/${encodePath(file)}`;
    link.title = file;
    link.dataset.path = file;
    link.innerHTML = `<span class="name">${escapeHtml(file.split("/").pop().replace(/\.(md|markdown|mdx)$/i, ""))}</span>${unresolvedBadges(state.unresolved[file] ?? NONE)}`;
    if (file === state.doc?.path) link.classList.add("active");
    item.append(link);
    list.append(item);
  }
  return list;
}

export function renderTree() {
  const query = $("#filter").value.trim().toLowerCase();
  const files = query ? state.files.filter((f) => f.toLowerCase().includes(query)) : state.files;
  const nav = $("#tree");
  if (!files.length) {
    nav.innerHTML = `<div class="tree-empty">${query ? "No matching files" : "No Markdown files here"}</div>`;
    return;
  }
  nav.replaceChildren(renderNode(buildTree(files), "", Boolean(query)));
}

function saveExpanded() {
  localStorage.setItem("mdview.expanded", JSON.stringify([...state.expanded]));
}

/** Folders start collapsed. Opening a document expands the folders above it. */
export function expandAncestors(rel) {
  const parts = rel.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) state.expanded.add(parts.slice(0, i).join("/"));
  saveExpanded();
}

export function revealActiveFile() {
  const active = $("#tree .file.active");
  const box = $("#sidebar");
  if (!active) return;
  const top = active.offsetTop;
  if (top < box.scrollTop || top + active.offsetHeight > box.scrollTop + box.clientHeight) {
    box.scrollTop = top - box.clientHeight / 3;
  }
}

export async function refreshTree() {
  try {
    ({ files: state.files, unresolved: state.unresolved = {} } = await getJson("/docs/api/tree"));
    renderTree();
  } catch {
    // The server may be restarting. The next focus or change retries.
  }
}

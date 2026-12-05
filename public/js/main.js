/**
 * The viewer: the stack in the sidebar, the selected branch's files below
 * it, and each file's diff rendered by Pierre's FileDiff in the main pane,
 * with comments (comments.js) beside or under the lines. Or, instead of a
 * branch, the stack's overview (overview.js).
 * The URL names the branch shown (or ?overview) and the branch whose stack
 * the sidebar shows, so moving within a stack keeps the sidebar steady.
 *
 * This module loads what the page shows and wires the pieces together:
 * theme.js, diffs.js (files and layout), sidebar.js, branch-head.js,
 * overview.js, description.js, comments.js and shortcuts.js draw and handle
 * the rest.
 */
import { renderBranchHead } from "./branch-head.js";
import { activate, commentHooks, composerOpen, initComments, loadComments, renderComments, scheduleLayout, threadsInline, toggleBranchViewed } from "./comments.js";
import { takeLinkedThread } from "../shared/lib/thread-link.js";
import { renderDescription } from "./description.js";
import { filters, resetFilters, setFilters } from "./filters.js";
import { renderOverview } from "./overview.js";
import { applyLayout, renderFiles, rerenderFiles, setCollapsed, setLayout } from "./diffs.js";
import { holdHooks } from "./hold.js";
import { escapeHtml } from "./lib/format.js";
import { reportLoad } from "./perf.js";
import { installShortcuts } from "./shortcuts.js";
import { markFileInView, renderStack, renderTree, toggleDir, toggleFilesPanel, toggleFilterMenu, toggleStackPanel } from "./sidebar.js";
import { $, getJson, root, state, toast } from "./state.js";
import { applyTheme, cycleTheme, PREFERS_DARK } from "./theme.js";
import { BASE } from "../shared/lib/base.js";

/* Location */

/** The branch the URL names, or null for the stack's overview (?overview). */
function readLocation() {
  const params = new URLSearchParams(location.search);
  const branch = params.get("branch") || state.info.initialBranch;
  state.stackOf = params.get("stack") || branch;
  return params.has("overview") ? null : branch;
}

function writeLocation() {
  const params = state.overview ? new URLSearchParams({ stack: state.stackOf, overview: "" }) : new URLSearchParams({ branch: state.branch });
  if (!state.overview && state.stackOf !== state.branch) params.set("stack", state.stackOf);
  history.pushState(null, "", `${BASE}/view?${params}`);
}

/* Loading */

/** Opens the thread a link named (?thread=), once its comments are on the page. */
function openLinkedThread() {
  const linked = takeLinkedThread();
  if (linked !== null) activate(linked, { scroll: true });
}

/** The branch shown's description from the server: null with none, undefined when comments (and so descriptions) are off. */
async function fetchDescription() {
  if (!state.comments.enabled) return undefined;
  if (!state.branch) return null;
  const { description } = await getJson(`${BASE}/api/description?${new URLSearchParams({ branch: state.branch })}`);
  return description;
}

function showDescription(description) {
  if (description === undefined) return;
  if (!state.branch) {
    state.description = null;
    renderDescription();
    return;
  }
  const shownAs = (d) => (d ? (d.sha256 ?? `missing:${d.path}`) : null);
  if (shownAs(description) === shownAs(state.description) && $("#description").innerHTML) return;
  state.description = description;
  renderDescription();
}

async function loadDescription() {
  showDescription(await fetchDescription());
}

async function loadStack() {
  state.stack = await getJson(`${BASE}/api/stack?${new URLSearchParams({ branch: state.stackOf })}`);
  const source = [...new Set(state.stack.entries.map((e) => e.source))].join(", ");
  $("#source-chip").textContent = source;
  $("#source-chip").title = "Where this stack's parents came from";
  $("#source-chip").hidden = false;
  // The server sends the sizes and merge state it has already worked out; what it lacks keeps its last value until the fill-in below.
  state.stackSizes = { ...state.stackSizes, ...state.stack.sizes };
  if (state.stack.merged) state.mergeState = state.stack.merged;
  renderStack();
  if (!state.stack.merged || state.stack.entries.some((e) => !state.stack.sizes?.[e.id])) loadStackSizes().catch(() => {});
}

/** Each branch's +/− and merge state for the sidebar, from the overview's summary of the stack. */
async function loadStackSizes() {
  const { branches, merged } = await getJson(`${BASE}/api/overview?${new URLSearchParams({ stack: state.stackOf })}`);
  state.stackSizes = Object.fromEntries(branches.map((b) => [b.id, b]));
  state.mergeState = merged;
  renderStack();
}

/** The overview's branches, and the stack description's entry, which comments on the overview belong to; null until one is written. */
async function loadOverview() {
  state.overview = await getJson(`${BASE}/api/overview?${new URLSearchParams({ stack: state.stackOf })}`);
  state.branch = state.overview.entry;
  state.diff = state.overview.diff;
  state.stackSizes = Object.fromEntries(state.overview.branches.map((b) => [b.id, b]));
  state.mergeState = state.overview.merged;
  renderOverview();
  renderTree();
  renderStack();
}

/** A diff that could not be computed, shown with its stack entry so the header still says which range failed; null when the stack lacks the branch. */
function failedDiff(error) {
  const entry = state.stack?.entries.find((e) => e.id === state.branch);
  return entry ? { entry, error, files: [], patch: "", sha: null, version: null } : null;
}

async function loadDiff({ force = false } = {}) {
  if (state.overview) return loadOverview();
  const params = new URLSearchParams({ branch: state.branch, stack: state.stackOf });
  if (state.version) params.set("v", String(state.version.seq));
  let diff;
  try {
    diff = await getJson(`${BASE}/api/diff?${params}`);
  } catch (err) {
    diff = failedDiff(err.message);
    if (!diff) throw err;
  }
  if (!force && diff.sha && diff.sha === state.diff?.sha && diff.entry.base === state.diff.entry.base) {
    state.diff.version = diff.version;
    return false;
  }
  const scroll = scrollY;
  state.diff = diff;
  if (state.version) state.version = diff.version;
  // The version chip is painted after the files, so it never names a diff that is not on screen yet.
  await renderFiles();
  renderBranchHead();
  renderTree();
  if (!force) scrollTo(0, scroll);
  return true;
}

// Bumped by each show, so only the latest one ends the loading state when several overlap.
let showing = 0;

/**
 * Shows a branch, or with `branch` null, the stack's overview. Until it has
 * painted, the page is marked loading, which dims what is still the previous
 * branch's, and the crumb already names the new one.
 */
async function show(branch, { push = true, version = null } = {}) {
  const started = performance.now();
  const generation = ++showing;
  root.classList.add("loading");
  $("#branch-name").textContent = branch ?? "Overview";
  state.branch = branch;
  state.overview = branch === null ? { entry: null, diff: null, branches: [] } : null;
  state.version = version === null ? null : { seq: version };
  state.comments.active = null;
  state.comments.listMode = false;
  state.comments.railHeld = false;
  if (push) writeLocation();
  renderStack();
  try {
    state.description = null;
    if (state.overview) {
      // The overview names the entry its description and comments are under.
      state.comments.threads = [];
      await loadOverview();
      await loadDescription();
      renderComments();
    } else {
      // Fetched together, but the description shows with the diff, not before it: a quick description over the last branch's diff reads as a mix of both.
      const [, description] = await Promise.all([loadDiff({ force: true }), fetchDescription()]);
      showDescription(description);
    }
    await loadComments();
    scrollTo(0, 0);
    openLinkedThread();
    reportLoad(`Showed ${branch ?? "the overview"}`, started);
  } catch (err) {
    toast(err.message);
  } finally {
    if (generation === showing) root.classList.remove("loading");
  }
}

let refreshing = null;
/** Brings the page up to date with the repo. While a comment is being written, it waits, so lines never move under it. */
async function refresh() {
  if (composerOpen()) {
    state.reloadWaiting = true;
    $("#live").dataset.state = "held";
    $("#live").title = "Live reload: waiting while you write a comment";
    return;
  }
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      await loadStack();
      if (!state.version) await loadDiff();
      await loadDescription();
      await loadComments();
    } catch (err) {
      toast(err.message);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function connectLive() {
  const live = $("#live");
  const events = new EventSource(`${BASE}/api/events`);
  events.onopen = () => {
    live.dataset.state = "on";
    live.title = "Live reload: connected";
  };
  events.onerror = () => {
    live.dataset.state = "off";
    live.title = "Live reload: reconnecting";
  };
  events.addEventListener("change", refresh);
  if (state.comments.enabled) {
    const store = new EventSource(`${BASE}/api/store-events`);
    store.addEventListener("change", async () => {
      try {
        if (state.overview && !composerOpen()) await loadOverview();
        if (!composerOpen()) await loadDescription();
        await loadComments();
        await loadStack();
      } catch {
        // The server may be restarting; the next change retries.
      }
    });
  }
}

/** Applies a change to the file filters, and redraws everything that lists or counts files. */
function applyFilters(change) {
  change();
  if (state.overview) {
    renderOverview();
  } else if (state.diff) {
    renderBranchHead();
    renderFiles();
    renderTree();
    renderComments();
  }
  renderStack();
}

/* Start */

let wasInline = null;
/** After the window or sidebar resizes: the diff style under Auto, and whether the rail still fits. */
function onResize() {
  applyLayout();
  const inline = threadsInline();
  if (wasInline !== null && inline !== wasInline) {
    renderComments();
    rerenderFiles();
  }
  wasInline = inline;
  scheduleLayout();
  markFileInView();
}

let markFrame = 0;
function onScroll() {
  cancelAnimationFrame(markFrame);
  markFrame = requestAnimationFrame(markFileInView);
}

async function main() {
  state.info = await getJson(`${BASE}/api/info`);
  $("#repo-name").textContent = state.info.repo;
  const first = readLocation();
  state.branch = first;
  applyTheme();
  setLayout(state.layout);
  holdHooks.relayout = onResize;
  Object.assign(commentHooks, {
    renderFiles,
    rerenderFiles,
    setCollapsed,
    renderTree,
    showVersion: (seq) => show(state.branch, { push: false, version: seq }),
    refreshAfterComposer: refresh,
  });
  initComments();
  installShortcuts({ show });
  $("#theme").addEventListener("click", cycleTheme);
  PREFERS_DARK.addEventListener("change", applyTheme);
  $("#toggle-stack").addEventListener("click", toggleStackPanel);
  $("#toggle-files").addEventListener("click", toggleFilesPanel);
  for (const button of document.querySelectorAll("[data-layout]")) button.addEventListener("click", () => setLayout(button.dataset.layout));
  const followBranchLink = (event) => {
    const link = event.target.closest("a[data-branch], a[data-overview]");
    if (!link || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    show(link.dataset.branch ?? null);
  };
  $("#stack").addEventListener("click", followBranchLink);
  $("#diffs").addEventListener("click", followBranchLink);
  for (const where of ["#hidden-summary", "#diffs"]) {
    $(where).addEventListener("click", (event) => {
      if (event.target.closest("[data-reset-filters]")) applyFilters(resetFilters);
    });
  }
  $("#filter-btn").addEventListener("click", () => toggleFilterMenu());
  $("#filter-menu").addEventListener("click", (event) => {
    const kind = event.target.closest("[data-filter-kind]")?.dataset.filterKind;
    if (kind) applyFilters(() => setFilters({ kind }));
  });
  $("#filter-menu").addEventListener("change", (event) => {
    const box = event.target;
    if (box.dataset.filterHide) applyFilters(() => setFilters({ [box.dataset.filterHide]: box.checked }));
    if (box.dataset.filterExt) {
      const others = filters.hiddenExtensions.filter((ext) => ext !== box.dataset.filterExt);
      applyFilters(() => setFilters({ hiddenExtensions: box.checked ? others : [...others, box.dataset.filterExt] }));
    }
  });
  document.addEventListener("click", (event) => {
    if ($("#filter-menu").hidden) return;
    // The path is fixed when the click starts; a choice re-renders the menu, detaching the target before the click reaches here.
    const inside = event.composedPath().some((el) => el === $("#filter-menu") || el === $("#filter-btn"));
    if (!inside) toggleFilterMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#filter-menu").hidden) toggleFilterMenu(false);
  });
  $("#branch-head").addEventListener("click", (event) => {
    if (event.target.closest("[data-latest]")) show(state.branch, { push: false });
    if (event.target.closest("[data-branch-viewed]")) toggleBranchViewed();
  });
  $("#tree").addEventListener("click", (event) => {
    const folder = event.target.closest("[data-dir]");
    if (folder) toggleDir(folder.dataset.dir);
    const link = event.target.closest("a[data-index]");
    if (!link) return;
    event.preventDefault();
    document.getElementById(`file-${link.dataset.index}`)?.scrollIntoView({ block: "start" });
  });
  $("#filter").addEventListener("input", renderTree);
  $("#filter").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.target.value = "";
      renderTree();
      event.target.blur();
    }
  });
  new ResizeObserver(onResize).observe($("#main"));
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("popstate", () => show(readLocation(), { push: false }));
  try {
    await loadStack();
    if (first === null) {
      await show(null, { push: false });
    } else {
      await Promise.all([loadDiff({ force: true }), loadDescription()]);
      await loadComments();
      openLinkedThread();
      reportLoad(`Loaded ${first}`, 0);
    }
  } catch (err) {
    $("#branch-head").innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
  connectLive();
}

main();

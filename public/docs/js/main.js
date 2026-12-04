/**
 * The viewer's entry point. It wires the modules together and starts them.
 *
 * Modules depend downward only: lib/ holds pure functions (no DOM, so
 * node --test imports them); dom.js and state.js sit under everything else;
 * doc.js and sidebar.js know nothing of comments, and announce what happens
 * through hook objects that this file fills in; comments/ builds on all of
 * them. Keeping it one-way is what lets each part be read, and tested, alone.
 */
import { composerOpen } from "./comments/composer.js";
import { forgetRanges, initComments, jumpToThread, loadComments, onLayoutChange, resetComments } from "./comments/index.js";
import { takeLinkedThread } from "../../shared/lib/thread-link.js";
import { $, copyText, getJson, toast } from "./dom.js";
import { docHooks, loadDoc, renderMeta, showError, watchToggles } from "./doc.js";
import { fieldHooks, initFields, renderFields } from "./fields.js";
import { encodePath, relFromPathname, versionFromSearch } from "./lib/paths.js";
import { watchNavigation } from "./nav.js";
import { scheduleScrollUpdate, updateScroll } from "./scroll.js";
import { watchShortcuts } from "./shortcuts.js";
import { refreshTree, renderHiddenToggle, renderTree, sidebarHooks, toggleHidden, toggleSidebar, treeUrl } from "./sidebar.js";
import { state } from "./state.js";
import { layoutTables, scheduleTableLayout } from "./tables.js";
import { applyTheme, cycleTheme, PREFERS_DARK } from "./theme.js";
import { BASE } from "../../shared/lib/base.js";

docHooks.leaving = resetComments;
docHooks.replaced = () => {
  forgetRanges();
  renderFields();
};
fieldHooks.saved = loadComments;
// Read before the first load, which rewrites the URL to the doc's canonical one.
let linkedThread = takeLinkedThread();
docHooks.loaded = async () => {
  await loadComments();
  if (linkedThread !== null) jumpToThread(linkedThread);
  linkedThread = null;
};
docHooks.commentsChanged = loadComments;
docHooks.holdReload = composerOpen;
sidebarHooks.resized = () => {
  onLayoutChange();
  layoutTables();
};

async function init() {
  applyTheme();
  PREFERS_DARK.addEventListener("change", applyTheme);
  $("#theme").addEventListener("click", cycleTheme);
  $("#toggle-sidebar").addEventListener("click", toggleSidebar);
  $("#filter").addEventListener("input", renderTree);
  renderHiddenToggle();
  $("#toggle-hidden").addEventListener("click", toggleHidden);
  $("#crumbs").addEventListener("click", async () => {
    if (state.doc && (await copyText(state.doc.abs))) toast(`Copied ${state.doc.abs}`);
  });
  $("#copy-md").addEventListener("click", async () => {
    if (!state.doc) return;
    const res = await fetch(`${BASE}/docs/raw/${encodePath(state.doc.path)}`, { cache: "no-store" });
    if (await copyText(await res.text())) toast("Copied the Markdown");
  });
  addEventListener("focus", refreshTree);
  addEventListener("scroll", scheduleScrollUpdate, { passive: true });
  addEventListener("resize", updateScroll);
  addEventListener("resize", onLayoutChange);
  addEventListener("resize", scheduleTableLayout);
  watchToggles();
  watchNavigation();
  watchShortcuts();
  setInterval(renderMeta, 30_000);

  try {
    const [info, tree] = await Promise.all([getJson(`${BASE}/docs/api/info`), getJson(treeUrl())]);
    state.info = info;
    ({ files: state.files, unresolved: state.unresolved = {} } = tree);
    // On a repo's viewer, the docs link back to its stack.
    const diffView = $("#diff-view-link");
    diffView.hidden = !info.diffView;
    if (info.diffView) diffView.href = info.diffView;
  } catch (err) {
    showError("", err);
    return;
  }
  initComments();
  initFields();
  renderTree();
  await loadDoc(relFromPathname(location.pathname), { version: versionFromSearch(location.search) });
}

init();

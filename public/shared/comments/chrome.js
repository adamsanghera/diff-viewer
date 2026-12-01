/**
 * The comment controls in the top bar, the same on both pages: the
 * comments button with its count and a dot while anything waits on the
 * human, the batch bar, and the version chip. Each page lists the versions
 * in its own menu.
 */

/**
 * Draws them from the page's threads and `pendingCount`, the human's
 * comments and replies in the batch across the whole store. `version` is
 * what the chip names: {seq} for the latest, or {seq, latestSeq} for an
 * older one being read; null hides it. `noun` names what has versions ("this
 * doc", "this branch's diff"). The button shows always when `alwaysShowButton`,
 * else only once there is a thread; `pressed` is whether its rail is open,
 * when the page lets it toggle one. `hint` follows the counts in its title,
 * such as its key.
 */
export function renderCommentChrome($, { threads, pendingCount, version, noun, alwaysShowButton = false, pressed = null, hint = "" }) {
  const unresolved = threads.filter((t) => t.status !== "resolved");
  const waiting = unresolved.filter((t) => t.waitingOn === "human").length;
  const button = $("#comments-btn");
  button.hidden = !alwaysShowButton && !threads.length;
  button.classList.toggle("attention", waiting > 0);
  button.title = `${unresolved.length} unresolved, ${waiting} waiting on you${hint ? `. ${hint}` : ""}`;
  if (pressed !== null) button.setAttribute("aria-pressed", String(pressed));
  $("#comments-count").textContent = unresolved.length || "";

  $("#batch").hidden = !pendingCount;
  $("#batch-count").textContent = `${pendingCount} pending`;
  $("#batch-count").title = "Comments and replies in your batch, across everything galley shows. Agents see them only after you send.";

  const chip = $("#version");
  chip.hidden = !version;
  if (!version) return;
  const old = version.latestSeq != null && version.seq !== version.latestSeq;
  chip.textContent = old ? `v${version.seq} of ${version.latestSeq}` : `v${version.seq}`;
  chip.classList.toggle("old", old);
  chip.title = `Version ${version.seq} of ${noun}. Each comment remembers the version it was made on. Click for every version.`;
}

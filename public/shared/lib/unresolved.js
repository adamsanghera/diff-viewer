/** The pills in both views' file lists counting a file's unresolved threads by whose turn it is. */
import { escapeHtml } from "./format.js";

export const NONE = Object.freeze({ human: 0, agent: 0 });

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `a` plus `b`, side by side. */
export function addCounts(a, b) {
  return { human: a.human + b.human, agent: a.agent + b.agent };
}

/** Pills counting unresolved threads waiting on you and on an agent, each left out at zero. `where` ends their titles. */
export function unresolvedBadges({ human, agent }, where = "") {
  const pill = (side, n, title) => (n ? `<span class="unresolved" data-waiting-on="${side}" title="${escapeHtml(title + where)}">${n}</span>` : "");
  return pill("human", human, `${plural(human, "thread")} waiting on you`) + pill("agent", agent, `${plural(agent, "thread")} waiting on an agent`);
}

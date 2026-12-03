/**
 * The pills in both views' file lists counting what waits on whom in a file:
 * {human, agent} unresolved threads by whose turn it is, and in the docs
 * view `fields`, form fields nobody has answered, which wait on you too.
 */
import { escapeHtml } from "./format.js";

export const NONE = Object.freeze({ human: 0, agent: 0, fields: 0 });

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `a` plus `b`, side by side. */
export function addCounts(a, b) {
  return { human: a.human + b.human, agent: a.agent + b.agent, fields: (a.fields ?? 0) + (b.fields ?? 0) };
}

/** Pills counting what waits on you and on an agent, each left out at zero. `where` ends their titles. */
export function unresolvedBadges({ human, agent, fields = 0 }, where = "") {
  const pill = (side, n, title) => (n ? `<span class="unresolved" data-waiting-on="${side}" title="${escapeHtml(title + where)}">${n}</span>` : "");
  const yours = [human && plural(human, "thread"), fields && plural(fields, "empty field")].filter(Boolean).join(" and ");
  return pill("human", human + fields, `${yours} waiting on you`) + pill("agent", agent, `${plural(agent, "thread")} waiting on an agent`);
}

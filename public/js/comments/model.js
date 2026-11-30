/** The page's threads, and which of them sit where on the version shown. */
import { state } from "../state.js";

/** Whether new comments and replies go into the batch, as the submit buttons' menus set it. */
export const batching = () => state.comments.batch;

export function threadById(id) {
  return state.comments.threads.find((t) => t.id === id);
}

/** Threads that sit at their text on the version shown: unresolved and not outdated. */
export function placedThreads() {
  return state.comments.threads.filter((t) => t.status !== "resolved" && t.state !== "outdated");
}

/** How a thread's mark is tinted: pending, suggested, waiting on the human ("turn"), or open. */
export function markOf(t) {
  if (t.pending) return "pending";
  if (t.status === "suggested") return "suggested";
  return t.waitingOn === "human" ? "turn" : "open";
}

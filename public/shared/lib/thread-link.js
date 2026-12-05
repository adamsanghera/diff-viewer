/**
 * The thread a link asks a page to open (?thread=<id>), as `galley link
 * --thread` and /t/<id> hand them out. It is taken once: the parameter
 * comes off the URL, so a reload or the next load doesn't jump back to it.
 */
export function takeLinkedThread() {
  const url = new URL(location.href);
  const id = Number(url.searchParams.get("thread"));
  if (!url.searchParams.has("thread")) return null;
  url.searchParams.delete("thread");
  history.replaceState(history.state, "", url);
  return Number.isInteger(id) && id > 0 ? id : null;
}

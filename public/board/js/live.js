/**
 * Keeps a board page or the home page current: when the store changes (a
 * board written, a comment made), fetches the page's <main> again and swaps
 * it in. Everything else on these pages is plain links.
 */
const SETTLE_MS = 150;

let timer = null;
async function refresh() {
  const url = new URL(location.href);
  url.searchParams.set("main", "");
  const res = await fetch(url, { cache: "no-store" });
  if (res.ok) document.querySelector("main").innerHTML = await res.text();
}

const events = new EventSource("/api/store-events");
events.addEventListener("change", () => {
  clearTimeout(timer);
  timer = setTimeout(refresh, SETTLE_MS);
});

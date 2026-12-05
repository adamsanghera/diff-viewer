/**
 * Keeps a board page or the home page current: when the store changes (a
 * board written, a comment made), fetches the page's <main> again and swaps
 * it in. It also sends an ask's Done form, which a plain form can't: writes
 * are JSON from galley's own page. Everything else on these pages is links.
 */
const SETTLE_MS = 150;
// How often a refresh put off by typing is tried again.
const RETRY_MS = 1000;

let timer = null;

/** Whether the human is typing a note in an ask's form, which swapping the page would throw away. */
function typing() {
  const field = document.activeElement;
  return Boolean(field?.closest?.("form.ask-done") && field.value);
}

async function refresh() {
  if (typing()) {
    // Tried again shortly, rather than on blur, which a window without focus never sends.
    clearTimeout(timer);
    timer = setTimeout(refresh, RETRY_MS);
    return;
  }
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

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form.ask-done");
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector("button");
  const fail = (message) => {
    button.disabled = false;
    let error = form.querySelector(".ask-error");
    if (!error) {
      error = document.createElement("p");
      error.className = "ask-error";
      form.after(error);
    }
    error.textContent = message;
  };
  button.disabled = true;
  let res;
  try {
    res = await fetch(`/api/asks/${form.dataset.ask}/done`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: form.elements.note.value }),
    });
  } catch {
    return fail("Couldn't reach galley. Is it running? Try Done again.");
  }
  if (!res.ok) return fail((await res.json().catch(() => null))?.error ?? `Done failed: ${res.status}`);
  refresh();
});

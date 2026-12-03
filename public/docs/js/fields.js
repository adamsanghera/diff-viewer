/**
 * Form fields in the doc (lib/docs/fields.mjs): the answer box in each
 * field's slot, which the server renders empty.
 *
 * A field's answer is the latest human message on its thread, so Save
 * always sends a new message, honoring Add to batch like a comment. The
 * thread itself stays out of the margin: its state, and any question the
 * agent asked, show in the field.
 */
import { $, autosize, postJson, toast } from "./dom.js";
import { isSubmitKey } from "../../shared/lib/keys.js";
import { escapeHtml } from "../../shared/lib/format.js";
import { state } from "./state.js";

/** What the field's chip says for each state (fieldState() in lib/docs/store.mjs). */
const STATE_LABELS = {
  empty: "Empty",
  pending: "Pending",
  answered: "Saved",
  edited: "Edited",
  revise: "Agent asks",
  taken: "Taken",
  done: "Done",
};

/** Set by main.js: `saved` reloads the doc's threads after an answer is stored. */
export const fieldHooks = { saved: async () => {} };

// Text typed into a field and not saved yet, by field id, so redraws keep it.
const drafts = new Map();

/** The thread answering field `id`, or undefined while it has none. */
function threadFor(id) {
  return state.comments.threads.findLast((t) => t.field === id && t.state !== "outdated");
}

/** The answer a field's box starts from: the latest human message, sent or in the batch. */
function shownAnswer(thread) {
  return thread?.messages.findLast((m) => m.authorKind === "human")?.body ?? "";
}

function slotHtml(id, thread) {
  const fieldState = thread?.fieldState ?? "empty";
  const asked = fieldState === "revise" || fieldState === "taken" ? thread.messages.at(-1) : null;
  const note = asked ? `<div class="field-note"><b>${escapeHtml(asked.author)}</b> ${asked.bodyHtml ?? escapeHtml(asked.body)}</div>` : "";
  const earlier = (thread?.messages.filter((m) => m.authorKind === "human").length ?? 0) - 1;
  const history = earlier > 0 ? `<span class="field-history">${earlier} earlier ${earlier === 1 ? "answer" : "answers"}</span>` : "";
  const label = `Your answer to ${id}`;
  // A taken field waits on you until you resolve it, so the field offers that itself rather than leaving it to the List view.
  const resolve = fieldState === "taken" ? '<button type="button" class="btn field-resolve">✓ Resolve</button>' : "";
  return `${note}<textarea class="field-answer" rows="3" aria-label="${escapeHtml(label)}" placeholder="In your own words"></textarea>
    <div class="field-foot"><span class="field-state" data-state="${fieldState}">${STATE_LABELS[fieldState]}</span>${history}
    <span class="field-actions">${resolve}<button type="button" class="btn btn-primary field-save">${state.comments.batch ? "Add to batch" : "Save"}</button></span></div>`;
}

/** Fills every field's slot from the doc's threads. A box being typed in keeps its text. */
export function renderFields() {
  const fields = document.querySelectorAll("#doc .field[data-field]");
  for (const field of fields) {
    const id = field.dataset.field;
    const slot = field.querySelector(".field-slot");
    const typing = document.activeElement === slot.querySelector(".field-answer");
    const thread = threadFor(id);
    slot.innerHTML = state.comments.enabled ? slotHtml(id, thread) : '<p class="field-note">Answers need the comment store, which is off.</p>';
    const box = slot.querySelector(".field-answer");
    if (!box) continue;
    if (thread) field.dataset.thread = String(thread.id);
    else delete field.dataset.thread;
    box.value = drafts.get(id) ?? shownAnswer(thread);
    autosize(box);
    markUnsaved(field);
    if (typing) box.focus();
  }
}

/** Save stays off while the box holds the answer already stored. */
function markUnsaved(field) {
  const box = field.querySelector(".field-answer");
  const stored = shownAnswer(threadFor(field.dataset.field)).trim();
  field.querySelector(".field-save").disabled = !box.value.trim() || box.value.trim() === stored;
}

async function resolveField(field) {
  try {
    await postJson(`/docs/api/comments/${field.dataset.thread}/status`, { status: "resolved", pending: state.comments.batch });
    await fieldHooks.saved();
  } catch (err) {
    toast(err.message);
  }
}

async function save(field) {
  const id = field.dataset.field;
  const box = field.querySelector(".field-answer");
  const body = box.value.trim();
  if (!body) {
    toast("Write an answer first.");
    return;
  }
  try {
    await postJson("/docs/api/fields", { path: state.doc.path, sha: state.doc.sha, id, body, pending: state.comments.batch });
    drafts.delete(id);
    box.blur();
    await fieldHooks.saved();
  } catch (err) {
    toast(err.status === 409 ? "The doc changed while you typed. Your answer is kept; save it again." : err.message);
  }
}

export function initFields() {
  const doc = $("#doc");
  doc.addEventListener("input", (event) => {
    if (!event.target.matches(".field-answer")) return;
    const field = event.target.closest(".field");
    drafts.set(field.dataset.field, event.target.value);
    autosize(event.target);
    markUnsaved(field);
  });
  doc.addEventListener("keydown", (event) => {
    if (!event.target.matches(".field-answer") || !isSubmitKey(event)) return;
    event.preventDefault();
    save(event.target.closest(".field"));
  });
  doc.addEventListener("click", (event) => {
    const field = event.target.closest(".field");
    if (event.target.closest(".field-save")) save(field);
    else if (event.target.closest(".field-resolve")) resolveField(field);
  });
}

/** Scrolls field `id` into the middle of the window and puts the cursor in its box. */
export function jumpToField(id) {
  const field = document.querySelector(`#doc .field[data-field="${CSS.escape(id)}"]`);
  if (!field) return;
  field.scrollIntoView({ block: "center" });
  field.querySelector(".field-answer")?.focus({ preventScroll: true });
}

/** Forgets unsaved answers when another doc replaces this one. */
export function resetFields() {
  drafts.clear();
}

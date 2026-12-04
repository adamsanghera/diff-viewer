/**
 * Form fields in the doc (lib/docs/fields.mjs): the answer box in each
 * field's slot, which the server renders empty.
 *
 * A field's answer is the latest human message on its thread, so Save
 * always sends a new message, honoring Add to batch like a comment. The
 * thread itself stays out of the margin: its state, and any question the
 * agent asked, show in the field.
 *
 * Fields sharing a group (data-group) have no Save of their own. The group's
 * last field carries one Submit for all of them, which stays off until every
 * field in the group has text, and posts the changed answers together.
 *
 * Text typed and not yet saved is kept in localStorage, by doc and field, so
 * a reload, or leaving the doc and coming back, keeps a half-filled form.
 */
import { $, autosize, postJson, toast } from "./dom.js";
import { isSubmitKey } from "../../shared/lib/keys.js";
import { escapeHtml } from "../../shared/lib/format.js";
import { state } from "./state.js";
import { BASE } from "../../shared/lib/base.js";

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

/** The localStorage key for field `id`'s unsaved text in the doc shown. */
const draftKey = (id) => `mdview.field:${state.doc.path}#${id}`;
const draftOf = (id) => localStorage.getItem(draftKey(id));
function setDraft(id, text) {
  localStorage.setItem(draftKey(id), text);
}
function clearDraft(id) {
  localStorage.removeItem(draftKey(id));
}

/** The states in which a field has a sent answer (fieldState() in lib/docs/store.mjs). */
const ANSWERED = new Set(["answered", "edited", "revise", "taken", "done"]);

/** The thread answering field `id`, or undefined while it has none. */
function threadFor(id) {
  return state.comments.threads.findLast((t) => t.field === id && t.state !== "outdated");
}

/** The answer a field's box starts from: the latest human message, sent or in the batch. */
function shownAnswer(thread) {
  return thread?.messages.findLast((m) => m.authorKind === "human")?.body ?? "";
}

function slotHtml(id, thread, grouped) {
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
    <span class="field-actions">${resolve}${grouped ? "" : `<button type="button" class="btn btn-primary field-save">${saveLabel("Save")}</button>`}</span></div>`;
}

const saveLabel = (now) => (state.comments.batch ? "Add to batch" : now);

/** The fields in group `group`, in doc order. */
const groupFields = (group) => [...document.querySelectorAll(`#doc .field[data-group="${CSS.escape(group)}"]`)];

/** The group's Submit and progress, drawn in the slot of its last field. */
function groupFootHtml(group) {
  const fields = groupFields(group);
  const answered = fields.filter((f) => ANSWERED.has(threadFor(f.dataset.field)?.fieldState)).length;
  return `<div class="field-group-foot"><span class="field-group-progress">${answered} of ${fields.length} answered</span>
    <button type="button" class="btn btn-primary field-submit">${saveLabel("Submit")}</button></div>`;
}

/** Fills every field's slot from the doc's threads. A box being typed in keeps its text. */
export function renderFields() {
  const fields = document.querySelectorAll("#doc .field[data-field]");
  for (const field of fields) {
    const id = field.dataset.field;
    const slot = field.querySelector(".field-slot");
    const typing = document.activeElement === slot.querySelector(".field-answer");
    const thread = threadFor(id);
    const group = field.dataset.group;
    slot.innerHTML = state.comments.enabled ? slotHtml(id, thread, Boolean(group)) : '<p class="field-note">Answers need the comment store, which is off.</p>';
    const box = slot.querySelector(".field-answer");
    if (!box) continue;
    if (thread) field.dataset.thread = String(thread.id);
    else delete field.dataset.thread;
    if (group && groupFields(group).at(-1) === field) slot.insertAdjacentHTML("beforeend", groupFootHtml(group));
    box.value = draftOf(id) ?? shownAnswer(thread);
    autosize(box);
    if (typing) box.focus();
  }
  for (const field of fields) if (field.querySelector(".field-answer")) markUnsaved(field);
}

/** Whether field's box holds text other than the answer already stored. */
function changed(field) {
  const text = field.querySelector(".field-answer").value.trim();
  return text !== "" && text !== shownAnswer(threadFor(field.dataset.field)).trim();
}

/**
 * Save stays off while the box holds the answer already stored. A group's
 * Submit stays off until every field in it has text and one has changed.
 */
function markUnsaved(field) {
  const group = field.dataset.group;
  if (!group) {
    field.querySelector(".field-save").disabled = !changed(field);
    return;
  }
  const fields = groupFields(group);
  const submit = fields.at(-1).querySelector(".field-submit");
  if (!submit) return;
  const filled = fields.every((f) => f.querySelector(".field-answer")?.value.trim());
  submit.disabled = !filled || !fields.some(changed);
  submit.title = filled ? "" : "Answer every field in this group to submit it.";
}

async function resolveField(field) {
  try {
    await postJson(`${BASE}/docs/api/comments/${field.dataset.thread}/status`, { status: "resolved", pending: state.comments.batch });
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
    await postJson(`${BASE}/docs/api/fields`, { path: state.doc.path, sha: state.doc.sha, id, body, pending: state.comments.batch });
    clearDraft(id);
    box.blur();
    await fieldHooks.saved();
  } catch (err) {
    toast(err.status === 409 ? "The doc changed while you typed. Your answer is kept; save it again." : err.message);
  }
}

/** Posts the changed answers in `group` together. Unchanged ones are not resent, so they do not turn Edited. */
async function submitGroup(group) {
  const fields = groupFields(group);
  if (fields.some((f) => !f.querySelector(".field-answer")?.value.trim())) {
    toast("Answer every field in this group first.");
    return;
  }
  const answers = fields.filter(changed).map((f) => ({ id: f.dataset.field, body: f.querySelector(".field-answer").value.trim() }));
  if (!answers.length) return;
  try {
    await postJson(`${BASE}/docs/api/fields`, { path: state.doc.path, sha: state.doc.sha, answers, pending: state.comments.batch });
    for (const { id } of answers) clearDraft(id);
    document.activeElement?.blur();
    await fieldHooks.saved();
  } catch (err) {
    toast(err.status === 409 ? "The doc changed while you typed. Your answers are kept; submit again." : err.message);
  }
}

const saveOrSubmit = (field) => (field.dataset.group ? submitGroup(field.dataset.group) : save(field));

export function initFields() {
  const doc = $("#doc");
  doc.addEventListener("input", (event) => {
    if (!event.target.matches(".field-answer")) return;
    const field = event.target.closest(".field");
    setDraft(field.dataset.field, event.target.value);
    autosize(event.target);
    markUnsaved(field);
  });
  doc.addEventListener("keydown", (event) => {
    if (!event.target.matches(".field-answer") || !isSubmitKey(event)) return;
    event.preventDefault();
    saveOrSubmit(event.target.closest(".field"));
  });
  doc.addEventListener("click", (event) => {
    const field = event.target.closest(".field");
    if (event.target.closest(".field-save")) save(field);
    else if (event.target.closest(".field-submit")) submitGroup(field.dataset.group);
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

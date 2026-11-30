/** What the human's comment controls send to the server. */
import { postJson, state, toast } from "../state.js";
import { commentHooks } from "./hooks.js";
import { batching } from "./model.js";
import { loadComments } from "./load.js";
import { threadsInline } from "./rail.js";

/** Adds a reply: into the batch while "Add to batch" is checked, else sent at once. */
export async function sendReply(input) {
  const id = Number(input.closest(".thread").dataset.thread);
  const body = input.value.trim();
  if (!body) return;
  try {
    await postJson(`/api/comments/${id}/messages`, { body, pending: batching() });
    state.comments.replyText.delete(id);
    await loadComments();
  } catch (err) {
    toast(err.message);
  }
}

export async function act(url, body = {}, { confirmText } = {}) {
  if (confirmText && !confirm(confirmText)) return;
  try {
    await postJson(url, body);
    await loadComments();
    if (threadsInline()) commentHooks.rerenderFiles();
  } catch (err) {
    toast(err.message);
  }
}

/** What the human's comment controls send to the server: the shared actions on the docs view's API, and starting a thread on a passage. */
import { threadActions } from "../../../shared/comments/actions.js";
import { $, postJson, toast } from "../dom.js";
import { releaseReload, reloadDoc } from "../doc.js";
import { state } from "../state.js";
import { closeComposer } from "./composer.js";
import { loadComments } from "./model.js";
import { BASE } from "../../../shared/lib/base.js";

export const actions = threadActions({ base: `${BASE}/docs`, comments: state.comments, reload: () => loadComments(), postJson, toast });

export const { sendBatch, discardBatch, deleteThread, deleteMessage, sendReply } = actions;
export const setThreadStatus = actions.setStatus;

/** Starts the thread the composer holds: into the batch while batching, else sent at once. */
export async function submitComment() {
  const comments = state.comments;
  const input = $("#composer-text");
  const body = input.value.trim();
  if (!body || !comments.selection) return;
  const { blockIndex, quote, start, sha } = comments.selection;
  try {
    await postJson(`${BASE}/docs/api/comments`, { path: state.doc.path, sha, blockIndex, quote, start, body, pending: comments.batch });
    comments.composerText = "";
    // The new thread is drawn on the text it was made on before a reload that waited moves the doc on.
    closeComposer({ release: false });
    getSelection().removeAllRanges();
    // The new card stays closed, with no reply box, until the reader opens it.
    await loadComments();
    releaseReload();
  } catch (err) {
    if (err.status !== 409) {
      toast(err.message);
      return;
    }
    comments.composerText = input.value;
    closeComposer({ release: false });
    toast("The doc changed while you typed. Select the text again; your draft is kept.");
    await reloadDoc();
  }
}

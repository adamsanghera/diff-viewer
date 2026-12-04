/** What the human's comment controls send to the server: the shared actions, on the diff view's API. */
import { threadActions } from "../../shared/comments/actions.js";
import { postJson, state, toast } from "../state.js";
import { commentHooks } from "./hooks.js";
import { loadComments } from "./load.js";
import { threadsInline } from "./rail.js";
import { BASE } from "../../shared/lib/base.js";

export const actions = threadActions({
  base: BASE,
  comments: state.comments,
  reload: () => loadComments(),
  // Inline threads are Pierre's annotations, drawn with the diff, so the diff draws again.
  afterWrite: () => {
    if (threadsInline()) commentHooks.rerenderFiles();
  },
  postJson,
  toast,
});

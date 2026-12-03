/**
 * What the human's comment controls send to the server, the same on both
 * pages: replies, resolving and reopening, deleting, and sending or
 * discarding the batch. Starting a thread is each page's own, since what a
 * new thread is anchored to differs.
 */

/**
 * The actions for one page. `base` is where its comment API lives ("" for
 * the diff view, "/docs" for the docs view). `comments` is its
 * state.comments. `reload()` loads its threads again after a write, and
 * `afterWrite()` runs after that, for whatever else the page redraws.
 * `postJson` and `toast` are the page's own helpers.
 */
export function threadActions({ base, comments, reload, afterWrite = () => {}, postJson, toast }) {
  const api = `${base}/api/comments`;

  async function write(url, body, { onDone = () => {} } = {}) {
    try {
      const result = await postJson(url, body);
      onDone(result);
      await reload();
      afterWrite();
      return result;
    } catch (err) {
      toast(err.message);
      return null;
    }
  }

  return {
    /** Sends the human's batch, so agents see it all at once. */
    sendBatch: () =>
      write(`${api}/batch/send`, {}, { onDone: ({ sent }) => toast(`Sent ${sent} comment${sent === 1 ? "" : "s"} to the agent`) }),

    discardBatch() {
      const count = comments.pendingCount;
      if (!confirm(`Discard ${count} pending comment${count === 1 ? "" : "s"}? This cannot be undone.`)) return null;
      return write(`${api}/batch/discard`, {});
    },

    /** Resolves or reopens a thread. A reopen's note joins the batch while batching, so the agent hears about it with the rest. */
    setStatus: (id, status) =>
      write(`${api}/${id}/status`, { status, pending: status === "open" && comments.batch }, {
        onDone: () => {
          if (status === "resolved" && comments.active === id) comments.active = null;
        },
      }),

    /** Deletes a thread with no dialog: it is picked from the card's ⋯ menu, and picking it is the confirmation. */
    deleteThread: (id) =>
      write(`${api}/${id}/delete`, {}, {
        onDone: () => {
          if (comments.active === id) comments.active = null;
          comments.replyText.delete(id);
        },
      }),

    deleteMessage(threadId, messageId) {
      if (!confirm("Delete this message? This cannot be undone.")) return null;
      return write(`${api}/${threadId}/messages/${messageId}/delete`, {});
    },

    /** Adds the reply in a card's box: into the batch while batching, else sent at once. The card closes, so no empty box waits under the reply. */
    async sendReply(input) {
      const id = Number(input.closest(".thread").dataset.thread);
      const body = input.value.trim();
      if (!body) return null;
      input.disabled = true;
      const result = await write(`${api}/${id}/messages`, { body, pending: comments.batch }, {
        onDone: () => {
          comments.replyText.delete(id);
          if (comments.active === id) comments.active = null;
        },
      });
      // Still on the page after a failed send, so the reply can be tried again.
      if (!result) input.disabled = false;
      return result;
    },
  };
}

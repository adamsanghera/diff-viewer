/**
 * The board as a peanut app: its tables in galley's one store. A board is
 * not a document peanut tracks, since peanut keeps revisions only of
 * documents with threads, and a board has history whether or not anyone
 * comments on it. So the app keeps each project and every revision of its
 * board in tables of its own.
 *
 * Asks are peanut threads, on a document of type board.board keyed by the
 * project, pinned to one card (board.card). That gives them what every
 * thread has: whose turn it is, replies, the human's batch, and waits.
 */
import { AnchorError } from "peanut";

export const BOARD = "board.board";
export const CARD = "board.card";

/** The card with `id` in a revision's board JSON, or null. */
function cardIn(revision, id) {
  return JSON.parse(revision.content).items.find((c) => String(c.id) === String(id)) ?? null;
}

/** board.card: a thread pinned to a card by its id, so renaming or moving the card keeps it. */
const cardAnchor = {
  name: CARD,
  create(revision, { id }) {
    const card = cardIn(revision, id);
    if (!card) throw new AnchorError(`This board has no card ${id}.`);
    return { anchor: { id: String(id) }, quote: card.title };
  },
  place(anchor, revision) {
    const card = cardIn(revision, anchor.id);
    return card && { id: anchor.id, name: String(card.label ?? card.id) };
  },
  label: (anchor, placement) => `card ${placement?.name ?? anchor.id}`,
  excerpt: (anchor, placement, revision) => cardIn(revision, anchor.id)?.title ?? "",
};

/** The app, reading a project's latest board JSON through `latestContent(key)` (null for none). */
export const boardApp = ({ latestContent }) => ({
  name: "board",
  anchorTypes: [cardAnchor],
  documentTypes: [
    {
      name: BOARD,
      noun: "board",
      anchorTypes: [CARD],
      readContent(key) {
        const content = latestContent(key);
        return content === null ? null : { content };
      },
      displayName: (key) => key.slice(key.lastIndexOf("#") + 1),
    },
  ],
  migrations: [
    `
-- One per project: a folder of work (.adam/<feat>/) in a worktree.
CREATE TABLE board_projects (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,  -- "<worktree top>#<feat>"
  worktree    TEXT NOT NULL,         -- the worktree's top, absolute
  feat        TEXT NOT NULL,
  owner       TEXT,                  -- the session that may write the board, or null for anyone
  created_at  TEXT NOT NULL
);
-- Every version of each project's board, as the whole board's JSON.
CREATE TABLE board_revisions (
  id          INTEGER PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES board_projects(id),
  seq         INTEGER NOT NULL,
  content     TEXT NOT NULL CHECK (json_valid(content)),
  author      TEXT NOT NULL,
  session     TEXT,
  written_at  TEXT NOT NULL,
  UNIQUE (project_id, seq)
);
`,
    `
-- Where the project's docs live: its document root, absolute. Null means .adam/<feat>/ in its worktree.
ALTER TABLE board_projects ADD COLUMN docs TEXT;
`,
  ],
});

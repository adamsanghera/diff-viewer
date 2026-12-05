/**
 * The board as a peanut app: its tables in galley's one store. A board is
 * not a document peanut tracks, since peanut keeps revisions only of
 * documents with threads, and a board has history whether or not anyone
 * comments on it. So the app keeps each project and every revision of its
 * board in tables of its own.
 */
export const boardApp = {
  name: "board",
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
  ],
};

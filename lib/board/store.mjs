/**
 * Project boards in galley's one store (lib/board/peanut-app.mjs). A
 * project is one folder of work, `.adam/<feat>/`, in one worktree, and its
 * board is kept here rather than in the repo, so it is never committed and
 * outlives the worktree. Every write stores the whole board as a new
 * revision, which is the board's history.
 *
 * One session owns a board, the one that ran `galley board init`, and only
 * it writes; another session takes it over with takeOver(). A board whose
 * owner is null takes writes from anyone.
 */
import { openGalleyPeanut } from "../peanut.mjs";
import { storeHome } from "../store.mjs";
import { BoardError, emptyBoard, validate } from "./model.mjs";

export { BoardError };

/** The key naming a project: its worktree's top and its feat folder. */
export function projectKey(worktree, feat) {
  return `${worktree}#${feat}`;
}

function now() {
  return new Date().toISOString();
}

export async function openBoardStore(home = storeHome()) {
  return new BoardStore(await openGalleyPeanut(home));
}

export class BoardStore {
  #p;

  constructor(peanut) {
    this.#p = peanut;
  }

  close() {
    this.#p.close();
  }

  /** Changes whenever this process or another one writes to the store. */
  changeToken() {
    return this.#p.changeToken();
  }

  /** The project with `key`, as {key, worktree, feat, owner, createdAt}, or null. */
  project(key) {
    const row = this.#p.db.prepare("SELECT key, worktree, feat, owner, created_at FROM board_projects WHERE key = ?").get(key);
    return row ? { key: row.key, worktree: row.worktree, feat: row.feat, owner: row.owner, createdAt: row.created_at } : null;
  }

  /** Every project, or those in `worktree`, oldest first. */
  projects({ worktree } = {}) {
    const rows = worktree
      ? this.#p.db.prepare("SELECT key FROM board_projects WHERE worktree = ? ORDER BY id").all(worktree)
      : this.#p.db.prepare("SELECT key FROM board_projects ORDER BY id").all();
    return rows.map((r) => this.project(r.key));
  }

  /**
   * Starts a project's board: `board`, or an empty one titled `title`,
   * owned by `author`'s session. Throws when the project already has one.
   */
  init({ worktree, feat, title, board = null, author }) {
    const key = projectKey(worktree, feat);
    const first = validate(board ?? emptyBoard(title ?? feat));
    return this.#p.write((db) => {
      if (this.project(key)) throw new BoardError(`${feat} in ${worktree} already has a board. Read it with galley board show.`);
      const { id } = db.prepare("INSERT INTO board_projects (key, worktree, feat, owner, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id").get(key, worktree, feat, author.session ?? null, now());
      this.#insertRevision(db, id, 1, first, author);
      return this.project(key);
    });
  }

  /** The board as it reads now, with its revision: {board, seq, writtenAt, author}. Throws for an unknown project. */
  latest(key) {
    const row = this.#p.db
      .prepare("SELECT r.seq, r.content, r.author, r.written_at FROM board_revisions r JOIN board_projects p ON p.id = r.project_id WHERE p.key = ? ORDER BY r.seq DESC LIMIT 1")
      .get(key);
    if (!row) throw new BoardError(`No board for ${key}. Start one with galley board init.`);
    return { board: JSON.parse(row.content), seq: row.seq, writtenAt: row.written_at, author: row.author };
  }

  /** Every revision of the board, oldest first: [{seq, board, writtenAt, author}]. */
  history(key) {
    return this.#p.db
      .prepare("SELECT r.seq, r.content, r.author, r.written_at FROM board_revisions r JOIN board_projects p ON p.id = r.project_id WHERE p.key = ? ORDER BY r.seq")
      .all(key)
      .map((r) => ({ seq: r.seq, board: JSON.parse(r.content), writtenAt: r.written_at, author: r.author }));
  }

  /**
   * Stores `board` as the project's next revision and returns its seq.
   * Throws a BoardError when the board isn't sound (model.validate), when
   * `author` isn't the owner, or when it reads the same as the latest.
   */
  write(key, board, author) {
    validate(board);
    return this.#p.write((db) => {
      const project = this.#ownedBy(key, author);
      const latest = this.latest(key);
      if (JSON.stringify(latest.board) === JSON.stringify(board)) throw new BoardError("That leaves the board as it was.");
      const seq = latest.seq + 1;
      this.#insertRevision(db, this.#projectId(project.key), seq, board, author);
      return seq;
    });
  }

  /** Makes `author`'s session the project's owner. */
  takeOver(key, author) {
    if (!author.session) throw new BoardError("Taking over a board needs a session id to own it by (GALLEY_SESSION).");
    this.#p.write((db) => {
      if (!this.project(key)) throw new BoardError(`No board for ${key}.`);
      db.prepare("UPDATE board_projects SET owner = ? WHERE key = ?").run(author.session, key);
    });
  }

  #ownedBy(key, author) {
    const project = this.project(key);
    if (!project) throw new BoardError(`No board for ${key}. Start one with galley board init.`);
    if (project.owner && project.owner !== author.session) {
      throw new BoardError(
        `Session ${project.owner} owns this board, so only it writes. Subagents never touch the board; if this session now leads the work, run galley board take-over first.`,
      );
    }
    return project;
  }

  #projectId(key) {
    return this.#p.db.prepare("SELECT id FROM board_projects WHERE key = ?").get(key).id;
  }

  #insertRevision(db, projectId, seq, board, author) {
    db.prepare("INSERT INTO board_revisions (project_id, seq, content, author, session, written_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      projectId,
      seq,
      JSON.stringify(board),
      author.name,
      author.session ?? null,
      now(),
    );
  }
}

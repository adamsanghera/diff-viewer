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
 *
 * An ask is the owner asking the human to do something on a card: a peanut
 * thread pinned to it. The human answers with done(), which records what
 * they said and resolves the ask in one write; waits wake on the answer.
 */
import path from "node:path";
import { openGalleyPeanut } from "../peanut.mjs";
import { storeHome } from "../store.mjs";
import { BoardError, emptyBoard, findCard, validate } from "./model.mjs";
import { BOARD, CARD } from "./peanut-app.mjs";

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

  /**
   * The project with `key`, as {key, worktree, feat, docs, owner, createdAt},
   * or null. `docs` is its document root: the folder its docs page serves.
   */
  project(key) {
    const row = this.#p.db.prepare("SELECT key, worktree, feat, docs, owner, created_at FROM board_projects WHERE key = ?").get(key);
    if (!row) return null;
    return { key: row.key, worktree: row.worktree, feat: row.feat, docs: row.docs ?? path.join(row.worktree, ".adam", row.feat), owner: row.owner, createdAt: row.created_at };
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
   * owned by `author`'s session, with its docs in `docs` (absolute; by
   * default .adam/<feat>/) and, for an empty board, its cards' PRs in `repo`.
   * Throws when the project already has one.
   */
  init({ worktree, feat, title, board = null, docs = null, repo = null, author }) {
    const key = projectKey(worktree, feat);
    const first = validate(board ?? emptyBoard(title ?? feat, repo));
    return this.#p.write((db) => {
      if (this.project(key)) throw new BoardError(`${feat} in ${worktree} already has a board. Read it with galley board show.`);
      const { id } = db
        .prepare("INSERT INTO board_projects (key, worktree, feat, docs, owner, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
        .get(key, worktree, feat, docs, author.session ?? null, now());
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

  /**
   * Asks the human to do `action` on the card `ref` names, as the board's
   * owner, and returns the ask's thread id.
   */
  ask(key, ref, action, author) {
    if (!action?.trim()) throw new BoardError("An ask says what to do: galley board ask <card> \"merge #816\".");
    this.#ownedBy(key, author);
    const { board } = this.latest(key);
    const card = findCard(board, ref);
    return this.#p.createThread({ type: BOARD, key, content: JSON.stringify(board), anchorType: CARD, spec: { id: card.id }, body: action, author });
  }

  /**
   * The project's asks, newest first: {id, card (its name, or its id when
   * the card is gone), action, status, waitingOn, answer (the human's last
   * message, or null), messages}. With `open`, only those not yet resolved.
   */
  asks(key, { open = false } = {}) {
    const found = this.#p.threadsAt(BOARD, key);
    if (!found) return [];
    return found.threads
      .filter((t) => !open || t.status !== "resolved")
      .map((t) => {
        const human = t.messages.filter((m) => m.authorKind === "human");
        return {
          id: t.id,
          card: t.placement?.name ?? t.anchor.id,
          cardId: t.anchor.id,
          action: t.messages[0].body,
          status: t.status,
          waitingOn: t.waitingOn,
          answer: human.length ? human.at(-1).body : null,
          messages: t.messages,
        };
      })
      .sort((a, b) => b.id - a.id);
  }

  /** Records the human's answer to ask `id` (`note`, or "Done.") and resolves it, in one write. */
  done(id, human, note) {
    if (human.kind !== "human") throw new BoardError("Only the human marks an ask done.");
    const { type } = this.#p.documentOf(id);
    if (type !== BOARD) throw new BoardError(`#${id} is not an ask.`);
    this.#p.write(() => {
      this.#p.reply(id, note?.trim() || "Done.", human);
      this.#p.setStatus(id, "resolved", human);
    });
  }

  /** The newest message id among the project's asks: the cursor `board wait` waits past. */
  cursor(key) {
    return Math.max(0, ...this.asks(key).flatMap((a) => a.messages.map((m) => m.id)));
  }

  /** The asks with a human message newer than message `after`. */
  answeredSince(key, after) {
    return this.asks(key).filter((a) => a.messages.some((m) => m.authorKind === "human" && m.id > after));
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

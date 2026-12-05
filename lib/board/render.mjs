/**
 * A project's board as HTML, drawn on the server: a dependency graph (SVG)
 * and a kanban board, as the hand-kept board.html files drew them in the
 * browser. Selecting a card and hiding phases are links, so the page needs
 * no script but the one that reloads it when the board changes.
 *
 * The graph places each card in the column of its longest chain of
 * dependencies: cards in one column with no path between them can be worked
 * on in parallel. Within a column, cards sit near the average row of the
 * cards they wait on (the barycenter heuristic), which keeps related cards
 * level and cuts crossings. An edge is drawn only when no longer path
 * already implies it, so a card that needs everything doesn't fan in from
 * every column.
 */
import { cardName } from "./model.mjs";

// Graph geometry: card size, gaps between columns and rows, and the margin.
const W = 150;
const H = 34;
const GX = 60;
const GY = 16;
const PAD = 24;
const LANE_LABEL = 14;
const EDGE_RADIUS = 8;
const TITLE_CHARS = 24;

/** The status classes the page's stylesheet colors; any other status reads as plain. */
const STATUS_CLASSES = new Set(["blocked", "todo", "doing", "review", "pr", "merged"]);

export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** A link's href, when it is one a page may follow: http(s) only, so a board can't smuggle in javascript: links. */
function safeUrl(url) {
  return /^https?:\/\//i.test(url ?? "") ? url : null;
}

/**
 * The board's graph facts: the done status, each card's depth, its deps
 * as drawn (reduced), and its ancestors and descendants. Card ids are
 * compared as strings throughout.
 */
export function analyze(board) {
  const byId = new Map(board.items.map((i) => [String(i.id), i]));
  const deps = (i) => i.deps.map(String);
  const doneStatus = (board.statuses.find((s) => s.done) ?? board.statuses.at(-1)).id;
  const statusIndex = new Map(board.statuses.map((s, i) => [s.id, i]));

  const depth = new Map();
  const depthOf = (id) => {
    if (!depth.has(id)) {
      const d = deps(byId.get(id));
      depth.set(id, d.length ? 1 + Math.max(...d.map(depthOf)) : 0);
    }
    return depth.get(id);
  };
  const ancestors = new Map();
  const ancestorsOf = (id) => {
    if (!ancestors.has(id)) {
      const found = new Set();
      for (const dep of deps(byId.get(id))) {
        found.add(dep);
        for (const a of ancestorsOf(dep)) found.add(a);
      }
      ancestors.set(id, found);
    }
    return ancestors.get(id);
  };
  const descendants = new Map([...byId.keys()].map((id) => [id, new Set()]));
  for (const id of byId.keys()) for (const a of ancestorsOf(id)) descendants.get(a).add(id);
  const reduced = new Map();
  for (const [id, item] of byId) {
    const d = deps(item);
    reduced.set(id, d.filter((x) => !d.some((y) => y !== x && ancestorsOf(y).has(x))));
  }
  for (const id of byId.keys()) depthOf(id);

  const isDone = (i) => i.status === doneStatus;
  const reviewFloor = statusIndex.get("review") ?? 0;
  return {
    byId,
    depth,
    reduced,
    ancestorsOf,
    descendantsOf: (id) => descendants.get(id),
    isDone,
    // Ready: every card it waits on is done. Stackable: every one is at least in review, so it can be stacked on top.
    isReady: (i) => !isDone(i) && i.status !== "blocked" && deps(i).every((d) => isDone(byId.get(d))),
    isStackable: (i) => !isDone(i) && i.status === "todo" && deps(i).every((d) => statusIndex.get(byId.get(d).status) >= reviewFloor),
  };
}

/**
 * Where each card sits in the graph: {id -> {x, y, col, row}}, the columns'
 * depths in order, and the drawing's size.
 */
export function layout(board, facts, items) {
  const phaseOrder = board.phases.map((p) => p.id);
  const columns = new Map();
  for (const item of items) {
    const d = facts.depth.get(String(item.id));
    if (!columns.has(d)) columns.set(d, []);
    columns.get(d).push(item);
  }
  const depths = [...columns.keys()].sort((a, b) => a - b);
  const row = new Map();
  const at = new Map();
  let rows = 0;
  depths.forEach((depthKey, col) => {
    const cards = columns.get(depthKey);
    const bary = (item) => {
      const placed = facts.reduced.get(String(item.id)).map((x) => row.get(x)).filter((v) => v !== undefined);
      return placed.length ? placed.reduce((a, b) => a + b, 0) / placed.length : Infinity;
    };
    const byNumber = (a, b) => (typeof a.id === "number" && typeof b.id === "number" ? a.id - b.id : String(a.id).localeCompare(String(b.id)));
    cards.sort((a, b) => bary(a) - bary(b) || phaseOrder.indexOf(a.phase) - phaseOrder.indexOf(b.phase) || byNumber(a, b));
    rows = Math.max(rows, cards.length);
    cards.forEach((item, r) => {
      const id = String(item.id);
      row.set(id, r);
      at.set(id, { x: PAD + col * (W + GX), y: PAD + LANE_LABEL + r * (H + GY), col, row: r });
    });
  });
  return {
    at,
    columns: depths.map((d) => columns.get(d)),
    width: PAD * 2 + Math.max(depths.length, 1) * (W + GX) - GX,
    height: PAD * 2 + LANE_LABEL + Math.max(rows, 1) * (H + GY),
  };
}

/** The path of an edge from card `a` to card `b`. One that skips columns runs along the gap above b's row, between cards rather than through them. */
function edgePath(a, b) {
  const x1 = a.x + W;
  const y1 = a.y + H / 2;
  const x2 = b.x;
  const y2 = b.y + H / 2;
  if (b.col - a.col <= 1) {
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
  }
  const channel = b.y - GY / 2;
  const ga = x1 + GX / 2;
  const gb = x2 - GX / 2;
  const r = EDGE_RADIUS;
  const down = Math.sign(channel - y1) || 1;
  const back = Math.sign(y2 - channel) || 1;
  return `M${x1},${y1} H${ga - r} Q${ga},${y1} ${ga},${y1 + down * r} V${channel - down * r} Q${ga},${channel} ${ga + r},${channel} H${gb - r} Q${gb},${channel} ${gb},${channel + back * r} V${y2 - back * r} Q${gb},${y2} ${gb + r},${y2} H${x2}`;
}

/**
 * An ask on its card: what the agent asked, and, while it waits on the
 * human, a form to mark it done with an optional note. The page's script
 * sends the form (public/board/js/live.js); a form can't post JSON.
 */
function renderAsk(ask) {
  const mine = ask.waitingOn === "human";
  const reply = ask.messages.length > 1 ? `<div class="ask-reply">${escapeHtml(ask.messages.at(-1).body)}</div>` : "";
  const form = mine
    ? `<form class="ask-done" data-ask="${ask.id}"><input name="note" placeholder="Note for the agent (optional)" aria-label="Note for the agent"><button type="submit">Done</button></form>`
    : "";
  return `<div class="ask${mine ? " mine" : ""}"><div class="ask-label">${mine ? "Waiting on you" : "Waiting on the agent"}</div><div class="ask-action">${escapeHtml(ask.action)}</div>${reply}${form}</div>`;
}

/**
 * The progress bar's segments, filling from the left like any progress
 * bar: the done cards first, then the rest from nearest done to furthest
 * (the board's columns right to left), so not started is the empty track
 * at the right.
 */
export function progressBar(board) {
  const total = board.items.length;
  const doneId = (board.statuses.find((s) => s.done) ?? board.statuses.at(-1)).id;
  const order = [...board.statuses.filter((s) => s.id === doneId), ...board.statuses.filter((s) => s.id !== doneId).reverse()];
  return order
    .map((s) => [s, board.items.filter((i) => i.status === s.id).length])
    .filter(([, n]) => n)
    .map(([s, n]) => `<span class="${statusClass(s.id)}" style="width:${(100 * n) / total}%" title="${escapeHtml(s.label)}: ${n}"></span>`)
    .join("");
}

function statusClass(status) {
  return STATUS_CLASSES.has(status) ? `s-${status}` : "s-other";
}

function prLink(board, item) {
  const repo = safeUrl(item.repo ?? board.repo);
  if (!item.pr || !repo) return null;
  const own = !item.repo || item.repo === board.repo;
  return { href: `${repo}/pull/${item.pr}`, text: own ? `#${item.pr}` : `${repo.split("/").pop()}#${item.pr}` };
}

/** The board's PRs not yet done, as links, for the page's header: what the human can go and review or merge. */
export function openPrLinks(board) {
  const { isDone } = analyze(board);
  return board.items
    .filter((i) => !isDone(i))
    .map((i) => prLink(board, i))
    .filter(Boolean)
    .map((pr) => `<a href="${escapeHtml(pr.href)}">${escapeHtml(pr.text)}</a>`)
    .join(" ");
}

/**
 * The board's graph and kanban as HTML. `selected` is the id of the card
 * whose chain is traced, or null; `hidden` the phase ids left out; `cardHref(card)`
 * links a card (selecting it); `today` the ids of cards done today; `asks`
 * the open asks (lib/board/store.mjs), each drawn on its card with a form to
 * mark it done.
 */
export function renderBoard(board, { selected = null, hidden = new Set(), cardHref, phaseHref, today = new Set(), asks = [] } = {}) {
  const facts = analyze(board);
  const statusLabel = new Map(board.statuses.map((s) => [s.id, s.label]));
  const phase = new Map(board.phases.map((p) => [p.id, p]));
  const shown = board.items.filter((i) => !hidden.has(i.phase));
  const sel = selected === null ? null : String(selected);
  const anc = sel && facts.byId.has(sel) ? facts.ancestorsOf(sel) : null;
  const des = sel && facts.byId.has(sel) ? facts.descendantsOf(sel) : null;
  const inChain = (id) => !anc || id === sel || anc.has(id) || des.has(id);
  const name = (id) => cardName(facts.byId.get(String(id)));

  const total = board.items.length;
  const done = board.items.filter(facts.isDone).length;
  const bar = progressBar(board);

  const chips = board.phases
    .map((p) => `<a class="chip${hidden.has(p.id) ? " off" : ""}" href="${escapeHtml(phaseHref(p.id))}"><span class="dot" style="background:${escapeHtml(p.color ?? "#64748b")}"></span>${escapeHtml(p.label)}</a>`)
    .join("");

  // The graph.
  const { at, columns, width, height } = layout(board, facts, shown);
  let svg = "";
  columns.forEach((cards, col) => {
    const open = cards.filter((i) => !facts.isDone(i)).length;
    svg += `<text class="lane" x="${PAD + col * (W + GX)}" y="${PAD}">step ${facts.depth.get(String(cards[0].id))}${open > 1 ? ` · ${open} in parallel` : ""}</text>`;
  });
  for (const item of shown) {
    const id = String(item.id);
    for (const dep of facts.reduced.get(id)) {
      const a = at.get(dep);
      const b = at.get(id);
      if (!a || !b) continue;
      // Lit when it is part of the selected card's chain: from an ancestor toward it, or from it toward a descendant.
      const lit = Boolean(anc) && (id === sel || (anc.has(dep) && anc.has(id)) || (dep === sel && des.has(id)) || (des.has(id) && des.has(dep)) || (anc.has(dep) && id === sel));
      svg += `<path class="edge${lit ? " lit" : ""}" d="${edgePath(a, b)}"/>`;
    }
  }
  for (const item of shown) {
    const id = String(item.id);
    const p = at.get(id);
    const op = item.kind === "op";
    const mark = facts.isReady(item) ? "✓ " : facts.isStackable(item) ? "↑ " : "";
    const label = `${mark}${cardName(item)}. ${item.title}`;
    const short = label.length > TITLE_CHARS ? `${label.slice(0, TITLE_CHARS - 1)}…` : label;
    const pr = prLink(board, item);
    const tip = [`${cardName(item)}. ${item.title}`, `${phase.get(item.phase)?.label ?? "no phase"} · ${statusLabel.get(item.status)}${pr ? ` · ${pr.text}` : ""}`, item.note, item.deps.length ? `after ${item.deps.map(name).join(", ")}` : null]
      .filter(Boolean)
      .join("\n");
    const asking = asks.some((a) => a.cardId === id && a.waitingOn === "human");
    const classes = ["node", statusClass(item.status), op ? "op" : "", item.status === "todo" ? "todo" : "", asking ? "asking" : "", id === sel ? "sel" : "", inChain(id) ? "" : "dim"].filter(Boolean).join(" ");
    svg += `<a class="${classes}" href="${escapeHtml(cardHref(item))}"><title>${escapeHtml(tip)}</title>`;
    svg += `<rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="${op ? H / 2 : 6}" style="stroke:${escapeHtml(op ? "var(--danger)" : (phase.get(item.phase)?.color ?? "var(--border)"))}"/>`;
    svg += `<text x="${p.x + 8}" y="${p.y + 14}">${escapeHtml(short)}</text>`;
    if (asking) svg += `<circle class="ask-dot" cx="${p.x + W - 8}" cy="${p.y + 8}" r="5"><title>Waiting on you</title></circle>`;
    svg += `<text class="meta" x="${p.x + 8}" y="${p.y + 27}">${op ? "by hand · " : ""}${pr ? `${escapeHtml(pr.text)} · ` : ""}${escapeHtml(statusLabel.get(item.status))}</text></a>`;
  }

  // The kanban board.
  const columnsHtml = board.statuses
    .map((s) => {
      // With a card selected, the kanban holds only its chain; the graph keeps the rest, dimmed, for where the chain sits.
      const cards = shown.filter((i) => i.status === s.id && inChain(String(i.id)));
      const cardsHtml = cards
        .map((item) => {
          const id = String(item.id);
          const pr = prLink(board, item);
          const tags = [
            item.kind === "op" ? `<span class="tag op">by hand</span>` : "",
            facts.isReady(item) ? `<span class="tag ready">ready</span>` : "",
            facts.isStackable(item) ? `<span class="tag ready">stackable</span>` : "",
            today.has(id) ? `<span class="tag today">today</span>` : "",
          ].join("");
          const meta = [
            phase.get(item.phase) ? `<span>${escapeHtml(phase.get(item.phase).label)}</span>` : "",
            pr ? `<a href="${escapeHtml(pr.href)}">${escapeHtml(pr.text)}</a>` : "",
            item.deps.length ? `<span>after ${escapeHtml(item.deps.map(name).join(", "))}</span>` : "",
          ].join("");
          const classes = ["card", item.kind === "op" ? "op" : "", id === sel ? "sel" : ""].filter(Boolean).join(" ");
          return `<li class="${classes}" id="card-${escapeHtml(id)}" style="border-left-color:${escapeHtml(phase.get(item.phase)?.color ?? "var(--border)")}">
  <a class="card-title" href="${escapeHtml(cardHref(item))}"><b>${escapeHtml(cardName(item))}.</b> ${escapeHtml(item.title)}</a>${tags ? `\n  <div class="tags">${tags}</div>` : ""}
  <div class="meta">${meta}</div>${item.note ? `\n  <div class="meta note">${escapeHtml(item.note)}</div>` : ""}${asks
            .filter((a) => a.cardId === id)
            .map((a) => renderAsk(a))
            .join("")}
</li>`;
        })
        .join("\n");
      return `<section class="col"><h3><span>${escapeHtml(s.label)}</span><span class="count">${cards.length}</span></h3><ol>${cardsHtml}</ol></section>`;
    })
    .join("\n");

  return `<div class="bar">${chips}</div>
<div class="bar"><div class="progress" title="${done} of ${total} done">${bar}</div><span class="muted">${done}/${total} done</span></div>
<section class="graph"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svg}</svg></section>
<p class="legend muted">✓ ready: everything it waits on is done · ↑ stackable: everything it waits on is at least in review · pill with a red border: a step done by hand · dashed: not started · click a card to trace its chain</p>
<section class="kanban">${columnsHtml}</section>`;
}

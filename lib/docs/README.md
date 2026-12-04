# galley docs (mdview)

> mdview has joined galley as its docs view: `galley docs` runs it, and `mdview` still does. Its code is `lib/docs/`, `public/docs/` and `test/docs/`. Its comments live in galley's one store, `~/.galley`, beside the diff view's; the old `~/.mdview` is no longer read. A repo's galley viewer serves the repo's docs under `/docs/`, and `galley docs` on a file in such a repo opens that viewer instead of a server of its own; elsewhere it starts a docs-only server, with the same URLs. So everything below still holds, with `galley docs` and `mdview` interchangeable, and with the viewer's paths under `/docs/` (`/docs/view/<doc>`).

A local Markdown reader. Point it at a file or a folder, and it opens a browser tab with:

- GitHub-flavored rendering: tables, task lists, footnotes and syntax-highlighted code
- Notion-style toggle lists: a bullet that starts with `> ` folds away the rest of its item until you open it (example below)
- a file sidebar you can filter, and an "On this page" outline that follows your scroll
- relative links between documents that open in the viewer, with images served alongside
- live reload: save the file and the page updates without losing your place
- light and dark themes that follow the system, or pick one

## Setup

Set up with galley (see its [README](../../README.md)): its `npm link` puts `mdview` on your PATH along with `galley`.

## Use

```bash
mdview notes.md                    # opens notes.md; the sidebar lists its folder
mdview docs/                       # opens docs/README.md, index.md, or the first file
mdview --root docs docs/a/b.md     # serves all of docs/, starting at a/b.md
mdview --port 5000 --no-open       # first port to try, and no browser tab
```

The sidebar and links reach only files under the root. A link that climbs above it shows dotted, and clicking it says to restart with a wider `--root`. The sidebar leaves out hidden folders and files (`.foo`) until you turn on the **.\*** toggle beside the filter; it never lists `.git` or `.venv`.

| Key | Does |
|---|---|
| `/` | filter files (Enter opens the first match, Esc clears) |
| `f` | show or hide the file list |

A toggle's first line is its title. Everything else in the item, including nested bullets and other toggles, shows once you open it:

```markdown
- > Why MySQL
  Vitess shards it, and the team already runs it.
  - a nested bullet, hidden too
```

On GitHub the same bullet reads as a quote with its text under it. A raw `<details>` block looks and behaves the same way. Toggles start closed, live reload keeps the ones you opened open, opening a comment hidden in one opens it, and printing opens them all.

The header shows word count, reading time and when the file last changed. Its buttons copy the file's Markdown, open it in Cursor, and switch the theme. The dot turns green while live reload is connected. Clicking the file path copies its absolute path.

## Comments for agents

Select text in a doc and click **Comment** (or press ⌘⇧M) to leave a note for an agent. Threads float in the margin beside their text, and the agent answers from a terminal:

```bash
mdview comments list notes.md                          # unresolved threads: whose turn, where they sit
mdview comments list docs/ --waiting-on agent --full   # everything waiting on the agent under a folder, in full
mdview comments show 12 15                             # threads in full, with the source of their blocks
mdview comments reply 12 -m "Which section should this move to?"
mdview comments suggest-resolve 12 -m "Moved it under Rollout."
mdview comments wait docs/                             # returns the moment anything there waits on the agent
```

Agents reply and suggest that a thread is resolved. Only you resolve or reopen one, in the viewer, or with `--human` in a terminal. **✓ Resolve** sits in every card's header, so a thread resolves in one click without opening it. A suggested thread turns green, and replying to it reopens it. A thread the agent answered shows **Your turn** with a blue edge.

In a comment or reply box, Enter and ⇧Enter start a new line, and ⌘Enter submits. Clicking a card opens it in place, with its reply box focused, and scrolls its text level with it. The switch at the top of the margin flips between cards **Beside text** and a **List** of every thread, grouped by whose turn it is. Once a doc has had a comment, the margin stays when you resolve the last one, so the text does not move sideways.

While you write a comment, live reload waits, so the text never moves under it (the dot turns amber), and the comment anchors to the version you selected in even if an agent edited the file meanwhile.

To keep an agent from reacting to each comment in turn, batch them. The chevron beside **Comment** or **Reply** switches to **Add to batch**, which holds what you write as pending: you see it with a Pending chip and a gray edge, and agents see nothing. The choice sticks, across comments and visits, until you switch back. No key sends the batch: **Send** in the header publishes everything at once, so the agent wakes once.

`wait` returns within milliseconds of a comment while a viewer is open, because each viewer streams a doorbell event the moment the store changes and `wait` listens to it. With no viewer, `wait` checks the store itself every 100 ms. An agent should answer every thread waiting on it before it waits again, since anything left unanswered returns at once.

Only you can delete, and only in the viewer: **Delete thread** in a card's ⋯ menu removes the whole thread (picking it is the confirmation), and the × beside a reply removes that reply. Deleting is permanent. When a doc's last thread goes, mdview drops its stored versions too. galley's [`skills/galley-comments/SKILL.md`](../../skills/galley-comments/SKILL.md) teaches an agent this loop, in its Docs section, along with the diff view's. Copy it into your agent's skills folder.

mdview never writes your docs. Comments live in galley's store, `~/.galley/peanut.sqlite3` (set `GALLEY_HOME` to move it; `MDVIEW_HOME` still works), kept by [peanut](../../../peanut), and keyed by each file's real path. Once a doc has a comment, mdview keeps a copy of each version of it that it sees, and each comment remembers the version it was made on:

- A comment follows the doc into later versions while its paragraph, heading, list item, code block or table row keeps the same text. Reflowing a paragraph or renumbering a list does not change that.
- When the text changes, the comment is marked outdated and moves to the "On older versions" list. It shows what the text now reads and links to the version it was made on.

The version chip in the header (`v7`) lists every stored version. Renaming or moving a doc loses its comments.

## Form fields

When an agent needs your answer in your own words, to paste somewhere unchanged (the part of a PR template the author must write, say), it puts a field in a doc:

````markdown
```galley-field id=pr-8-motivation
**Motivation:** why do you want this change?
```
````

The page shows the prompt over an answer box. **Save** (or ⌘Enter) stores what you wrote, into the batch while you batch comments. Saving again replaces the answer, and the earlier ones stay as its history. A chip says where the field stands: **Empty**, **Saved**, **Taken** once the agent used it (resolve it right there), **Agent asks** when it wants a revision, and **Edited** when you answered again afterwards. The file list counts empty fields with the threads waiting on you. On GitHub, or in any other viewer, a field reads as a code block holding its question.

Fields that should be answered together share a group:

````markdown
```galley-field id=pr-8-risk group=pr-8
**Risk:** what could this break?
```
````

A run of a group's fields shares one frame, and they have no Save of their own. One **Submit**, under the group's last field, stays off until every field in the group has text, and saves the changed answers together, so an agent waiting on the doc hears about them once. Text you typed and did not save is kept in the browser, so a reload keeps a half-filled form.

An answer is a comment thread pinned to the field's id, so editing the prompt keeps the answer, and removing the id outdates it like a comment whose text changed. Like comments, answers live in the store and never in the doc. Agents read them, and whether each group is complete, with `galley docs fields list <doc-or-folder> [--json]`, wait for them with `galley docs comments wait`, and take one with `suggest-resolve`. Only you answer a field: `galley docs fields answer <doc> <id> --human -m "..."` does it from a terminal.

## Safety

mdview listens on 127.0.0.1 only, refuses requests that name any other host (which blocks DNS rebinding), and serves only files under the root. Comment writes must come from mdview's own page: they need its Origin and a JSON body, which other websites cannot send. Docs render with their raw HTML, but the page's Content-Security-Policy runs only mdview's own scripts, so a doc cannot act as you, and files opened from the root are sandboxed. Raw HTML can still load images from anywhere, so point mdview at files you trust.

## Development

```bash
npm test               # everything; the browser tests drive headless Chrome and skip without it
npm run test:browser   # just the browser tests
```

The viewer is ES modules under `public/docs/js/`, which the browser loads as they are. `public/docs/js/lib/` holds the parts that never touch the page, so the unit tests in `test/docs/ui/` import them directly. The comment cards, submit button, batch mode, menus and block anchoring are shared with galley's page, in `public/shared/`, which this server hands out under `/static/shared/` beside its own `/static/docs/`. The stylesheet is split into files under `public/docs/styles/`, in the order `index.css` imports them, after the colors, type and fonts both views share (`public/shared/styles/tokens.css`). The server inlines them into `/static/style.css` on every request: there is no build step, and a CSS edit shows on reload. `test/palette.test.mjs` checks the shared colors' contrast. Browser tests look for Chrome at its macOS path, or at `MDVIEW_CHROME` (or `GALLEY_CHROME`).

Changes under `public/` show on a page reload. Changes under `lib/` need running viewers restarted.

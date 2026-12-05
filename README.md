# galley

A local review tool for the work coding agents hand you: stacked branches and Markdown docs. You read either in a browser tab and comment on lines or passages, and the agent reads and answers from its terminal.

## Stacks

![A four-branch stack in galley, light on the left and dark on the right: the stack and file list beside a branch's diff, with review threads in the margin and an agent's reply waiting on you](.github/screenshot.png)

- **The whole stack, from any tool.** Graphite (`gt`), Origin (`origin stack`), GitHub's `gh stack`, or plain git branches, from trunk to the top.
- **Each branch's own diff**, the same one its PR shows, split or unified, highlighted by Pierre's [`@pierre/diffs`](https://diffs.com). Only what is committed shows, so you review exactly what the branch holds.
- **Descriptions beside the code.** Each branch, and the stack, can carry a Markdown description that becomes its PR.

## Docs

![galley's docs view on a folder of notes, light on the left and dark on the right: the file list with badges counting open threads, a spec with highlighted passages, and their threads in the margin](.github/docs-screenshot.png)

- **A reader for a folder of Markdown**, rendered the way GitHub does, with Notion-style toggle lists and an outline that follows your scroll.
- **A file list that says where you're needed.** Each doc carries a badge for threads waiting on you and one for threads waiting on an agent.
- **Comments on any passage.** Select text and comment, and the thread follows its paragraph through edits.

## Projects

- **A home page across projects.** galley's root lists what is waiting on you, from every project: an agent's asks, review threads, doc threads and fields to answer, each marked by whether an agent is listening for your answer right now. Below it, each agent session's state, and every project's progress.
- **A board per project.** A project is a `.adam/<feat>/` folder in a worktree, and its plan is a board: cards for its PRs and its by-hand steps, with what each waits on, drawn as a dependency graph and a kanban board. Click a card to trace its chain.
- **Asks.** An agent that needs you to merge, apply or log in asks on the card, and waits. You press **Done**, with a note if you like, and it wakes.

## Both

- **Comments agents answer.** Threads tinted by whose turn it is, that agents list, answer and wait on from a terminal, and that follow their text through rebases and edits.
- **Batches.** Hold comments back and send them at once, so an agent wakes once.
- **Live.** Commit, rebase, or save a doc, and the page follows.
- **One store, one server.** One server, on port 4600, serves every worktree's stack and docs, each under `/w/<name>/`, and comments on both live together.

## Install

```bash
cd ~/mono/galley
npm install
ln -s ~/mono/galley/bin/galley.mjs ~/.local/bin/galley   # or npm link
```

The first start bundles Pierre's renderer into `public/vendor/`, in under a second. It is rebuilt whenever `package-lock.json` changes.

## Quick start

In a repo with a stack checked out, or anywhere with Markdown:

```bash
galley                   # the checked-out branch's stack
galley docs notes.md     # a doc, with its folder in the sidebar
```

A tab opens. Click a line number in a diff, or select text in a doc, and comment. Press ⌘Enter to send.

To have an agent hand you its work and wait on your comments, give it the [`galley-comments` skill](skills/galley-comments/SKILL.md), or have it run:

```bash
galley review --no-wait     # lists missing descriptions, starts or reuses the server, prints the stack's link
galley comments wait        # returns when you leave comments; the agent answers, then waits again
galley docs comments wait docs/   # the same for docs under a folder
```

## Reviewing a stack

```bash
galley                           # the stack of the branch checked out here
galley ~/src/repo -b feature     # another repo, and another branch's stack
galley --stack-source graphite   # read stacks from one tool only
galley --port 5000 --no-open     # a server of its own, trying this port first, and no browser tab
```

| Key | Does |
|---|---|
| `[` `]` | the branch below or above in the stack, with the Overview above the top |
| `j` `k` | the next or previous file |
| `s` | show or hide the stack |
| `f` | show or hide the branch's files |
| `/` | filter files |
| `c` | show or hide the comment margin, even before the first comment; opening or making a thread brings it back |
| `i` | threads in the margin, or inline under their lines |
| `v` | mark the whole branch viewed, or take the mark away |

**Files.** Tests and generated files start hidden and stay out of every count until you turn them on with the **Tests** and **Generated** toggles above the file list. A file with an open comment always shows. [How galley decides](#test-and-generated-files).

**Viewed.** Checking a file's **Viewed** box collapses it, once. The chevron before its name expands or collapses it whenever you like, and it stays as you leave it. When the file's diff changes, the mark clears and it shows **Changed since viewed**. Marking the whole branch viewed (`v`) is a mark of its own, kept until the branch's code changes. It marks no file and collapses nothing.

**Unmodified lines.** The bars between hunks expand the lines around them. A changed file's two versions load with the diff, so highlighting reads each side as a whole file, and a bar only uncovers lines already loaded. A file that starts collapsed loads when you open it.

**Images.** A changed PNG, JPEG, GIF, WebP or AVIF shows before and after, with each side's size, in place of its diff. An added image shows only after, and a deleted one only before. Other binary files show as a line naming them.

## Reading docs

```bash
galley docs notes.md                   # opens notes.md; the sidebar lists its folder
galley docs docs/                      # opens docs/README.md, index.md, or the first file
galley docs --root docs docs/a/b.md    # serves all of docs/, starting at a/b.md
galley docs --port 5000 --no-open      # first port to try, and no browser tab
```

| Key | Does |
|---|---|
| `/` | filter files (Enter opens the first match, Esc clears) |
| `f` | show or hide the file list |
| ⌘⇧M | comment on the selected text |

**Rendering.** GitHub-flavored Markdown: tables, task lists, footnotes and syntax-highlighted code. Relative links between docs open in the viewer, with images served alongside. The sidebar and links reach only files under the root; a link that climbs above it shows dotted. The **.\*** toggle beside the filter adds hidden folders like `.github`.

**Toggles.** A bullet that starts with `> ` folds away the rest of its item until you open it, nested bullets and toggles included. On GitHub it reads as a quote with its text under it, and a raw `<details>` block works the same way.

```markdown
- > Why MySQL
  Vitess shards it, and the team already runs it.
  - a nested bullet, hidden too
```

**The file list** badges each doc with its unresolved threads: a solid blue pill counts those waiting on you, and an outlined one those waiting on an agent. A closed folder sums the docs inside it, and the badges update as comments arrive.

**Form fields.** When an agent needs your answer in your own words, to paste unchanged, it writes a ` ```galley-field id=<id> ` block whose body is the question; fields sharing a `group=` are submitted together. The page shows it with an answer box, the blue pill counts it while it is empty, and the agent reads your answer verbatim with `galley docs fields list`. Answers live in the store, never in the doc.

**The header** shows word count, reading time and when the file last changed. Its buttons copy the file's Markdown, open it in Cursor, and switch the theme. Clicking the file path copies its absolute path.

**In a repo.** A worktree's docs sit beside its stack, at `/w/<name>/docs/`. The **Docs** link beside the branch opens them, and the docs' **Stack** link comes back. `galley docs` on a file inside a repo links to it on the one server, starting the server when it isn't running. Outside a repo, or with `--root` or `--port`, `galley docs` starts a docs-only server of its own.

[`lib/docs/README.md`](lib/docs/README.md) is the docs view's full guide: how comments anchor to blocks, form fields, versions, and its safety model.

## Boards and asks

An agent keeps its project's board with `galley board`, run in the worktree. The board lives in galley's store, never in the repo, and every change is kept, so its history outlives the worktree.

```bash
galley board init fix-login                 # the board for .adam/fix-login/, owned by this session
galley board init --from board.html         # or start from a hand-kept board.html's JSON
galley board add --title "Account guards" --after 1 --pr 789
galley board set 3 --status pr --pr 816     # links the card's PR, in the board's repo (origin's, or galley board repo <url>)
galley board set 2 --status merged
galley board ask 6a "run the migration" --wait     # shows on the home page until you press Done
galley board history 6a                     # how one card changed over the board's revisions
galley board take-over                      # this session owns the board now
```

The session that ran `init` owns the board, and only it writes; subagents never do. Every turn an agent ends should leave a wait or an ask behind: a session that stops with neither shows in red on the home page.

Each project has a document root, `.adam/<feat>/` unless `galley board init --docs <dir>` names another, and its docs are served at `/p/<project>/docs/` with that folder in the sidebar. `galley docs` on a file there, `galley docs --project <name> <file>` from anywhere, and `galley link --doc` open it in its project; a doc outside every project's root opens in its worktree's docs.

`galley link` prints the link to any page, so agents never build one: the board, `--card 6a`, `--branch <b>`, `--doc <path>`, or `--thread <id>`, which opens wherever that thread sits (`/t/<id>` does the same).

### Keeping the server up

One process serves every worktree, so the terminal that started it holds every project's pages. `galley launchd install` writes a macOS launch agent that runs `galley serve` at login and starts it again whenever it exits, and `galley launchd uninstall` removes it. `galley serve` waits for a server already running to exit before it takes over.

### Session states

`galley hook install` prints the Claude Code settings that run `bin/galley-hook.mjs` on its hook events. The hook records each session's state in `~/.galley/sessions/`: working, waiting for you to allow a tool, or stopped. It reads no transcripts. Merge the printed `hooks` into `~/.claude/settings.json`.

## Comments and agents

In a diff, click a line number to comment on that line, or shift-click or drag for a range. A file header's **Comment** comments on the whole file, and **Comment on the whole branch** sits under the branch's description. In a doc or a description, select text and click **Comment**. Threads float in the margin beside their text, tinted by whose turn it is.

In a comment or reply box, Enter starts a new line, and ⌘Enter (Ctrl+Enter elsewhere) submits. The button under the box says what submitting does:

- **Comment** sends at once.
- **Add to batch** holds it as pending, invisible to agents, until you press **Send batch** at the top right, so an agent wakes once.

The button's chevron switches between the two, and the choice sticks until you switch back. No key sends the batch. Live reload waits while you write a comment, so lines never move under it.

Agents reply and suggest that a thread is resolved. Only you resolve or reopen one, in the page, or with `--human` in a terminal. Deleting is permanent and only in the page.

An agent answers from a terminal in the repo:

```bash
galley comments list --waiting-on agent --full     # everything in this stack waiting on the agent, in full
galley comments show 12 15                         # threads in full, with the lines around them
galley comments reply 12 -m "Which helper should this use?"
galley comments suggest-resolve 12 --from why.md   # long messages from a file you can edit first
galley comments apply --from actions.json          # [{"reply": 12, "message": "..."}, {"suggestResolve": 15, "message": "..."}]
galley comments wait --after 41                    # returns the moment anything newer than message 41 waits on the agent
```

On docs, the same verbs take a doc or a folder:

```bash
galley docs comments list docs/ --waiting-on agent --full
galley docs comments reply 12 -m "Moved it under Rollout."
galley docs comments wait docs/
```

An agent hands you its work by printing the link first, then parking the wait where its host can wake it: a background shell in Cursor, a [pi-subagents](https://github.com/nicobailon/pi-subagents) child in Pi. [`skills/galley-comments/SKILL.md`](skills/galley-comments/SKILL.md) teaches an agent this loop. Copy it into the skills folder that agent loads. Pi reads `~/.pi/agent/skills` and a project's `.pi/skills`.

**Comments follow their text.** In a diff, a comment follows its lines' text, not their numbers, so a rebase that moves them keeps it in place. It can sit on unmodified lines as well as changed ones, and those lines are expanded again when you come back. An agent reading the thread sees the lines either way. When the lines themselves change, as when an agent edits them, the thread goes outdated. It leaves the margin for the list (**List** at the top of the margin), says what the lines now read, and links to the version it was made on. The version chip (`v3`) lists every version of a branch's diff that comments were made on. In a doc, a comment follows its paragraph, heading, list item, code block or table row while that block keeps the same text, and goes outdated the same way when it changes.

## Descriptions

Each branch can carry a description: a Markdown file, usually kept by the agent that built the branch, shown above its diff. The file stays the author's. galley remembers only where it is, reloads the page when it changes, and keeps a copy of whatever text someone commented on. Select text in it and click **Comment** to leave a thread on that passage. The thread follows its paragraph through edits the way comments follow lines.

The PR title goes in front matter (`title: ...` between `---` lines), and the description is meant to become the PR:

```bash
galley describe .adam/feature/why-and-how.md     # links the file as the checked-out branch's description
galley describe                                  # prints it as the file reads now
gh pr create --title "$(galley describe --print-title)" --body "$(galley describe --print)"
```

Keep description files outside the worktree or in a gitignored folder. An untracked file in the worktree is one `git add -A` away from being committed into the branch, and `describe` warns when you link one.

The stack can carry one too, linked with `galley describe --stack <file>` from any of its branches: what the stack is for and how its branches fit. The sidebar's **Overview** row shows it above every branch's title, first paragraph and size, and it takes comments like a branch's description. It belongs to the branches it was linked for, so it stays with the stack as branches are added on top or merge from the bottom. No stacking tool has a place for it in a PR, so `--print` hands it to whatever does.

## How it works

### One server

Every worktree's pages are served by one process, on port 4600 by default (`GALLEY_PORT` changes it). A worktree sits under `/w/<name>/`, its repo's folder name with `~<folder>` added for a linked worktree, like `shop~fix-login`. Commands that hand out links (`galley`, `galley review`, `galley docs`) record the worktree in `~/.galley/worktrees/` and link into the server when it runs, or start it when it doesn't. The server opens a worktree on its first request and stops watching it after 30 minutes nobody asks for it. `/` lists the worktrees, and `/api/health` the ones open.

### Finding the stack

When a branch is recorded by several stacking tools, the one that touched it last wins. A rebase by one tool leaves the others' recorded bases out of the branch's history, and among records still valid, the base nearest the tip is the latest. Branches no tool records are placed by their git history. The header names where the stack came from.

### What a branch diffs against

A branch on trunk diffs from where it forks from the freshest trunk, as `git diff main...branch` does, when that is above its recorded base. The freshest trunk is local or any remote's, whichever was committed last. This matters because a branch tracked onto a stale local `main` records that old commit.

A diff that still changes more than 3,000 files is not shown. The page says how large it is and where its base came from. `galley review` warns when local trunk is 1,000 or more commits behind `origin`'s.

Edits on disk, staged or not, and untracked files never show.

### Test and generated files

Generated files are the ones `.gitattributes` marks `linguist-generated` or `linguist-vendored`, plus lockfiles, protobuf output, minified bundles and snapshots. Tests are marked `galley-test` (or `diffview-test`) or have test-shaped paths. Set an attribute to false (`-linguist-generated`) to override the guess.

### Where comments live

Comments live in `~/.galley/peanut.sqlite3` (set `GALLEY_HOME` to move it), one store for diffs and docs alike, kept by [peanut](../peanut). A diff's comments are keyed by each repo's git common dir and branch name, so every worktree of a repo shares them. A doc's are keyed by its real path, so renaming or moving a doc loses them. The stores diffview and mdview kept before, `~/.diffview` and `~/.mdview`, are no longer read.

### Old names

galley was called diffview, and mdview folded into it as the docs view. The old names still work everywhere:

- `diffview` runs galley (link `bin/diffview.mjs` as well as `bin/galley.mjs`), and `mdview` runs `galley docs`.
- Every `GALLEY_` setting also answers to `DIFFVIEW_` and `MDVIEW_`.
- The page carries saved choices over from their old keys.

## Safety

galley never writes your repo: it runs read-only git commands and reads stacking tools' records directly. It listens on 127.0.0.1 only, refuses requests that name any other host, and accepts comment writes only from its own page (they need its Origin and a JSON body). The page's Content-Security-Policy runs only galley's own scripts, and diffs are rendered as text.

## Development

```bash
npm test               # everything; the browser tests drive headless Chrome and skip without it
npm run test:browser   # just the browser tests
GALLEY_TRACE=1 galley  # log every git call and how long it took
```

Changes under `public/` show on reload, and changes under `lib/` need the viewer restarted. Browser tests look for Chrome at its macOS path, or at `GALLEY_CHROME`.

The page is plain ES modules under `public/js/`, with no build step of its own; only Pierre's renderer is bundled.

- **Comments** live in `public/js/comments/`, cut the way the docs view's are: one module per part of the UI, and one anchor type per kind of thread in `comments/anchors/` (`index.js` says what an anchor type answers).
- **What both pages do alike** is `public/shared/`, which each server hands out under `/static/shared/`: the cards, the submit button, batch mode and menus, Markdown block anchoring, what the comment controls send (`comments/actions.js`), the cards' clicks and keys (`card-events.js`), stacking margin cards and keeping replies across redraws (`margin.js`), the top bar's counts (`chrome.js`), and the Comment button and composer's placement (`selection.js`). What a card says about each kind of thread is `public/shared/lib/anchor-text.js`.
- **Each page keeps what it does differently:** this one's inline threads, viewed marks and margin toggle; the docs view's drawer, outline ticks and toggles.
- **Colors, type and fonts** come from `public/shared/styles/tokens.css`, which each server inlines into the page's stylesheet (`lib/css-bundle.mjs`). `test/palette.test.mjs` holds every color to WCAG contrast in both themes.

### Performance

Three ways to see where time goes:

- **Server-Timing headers.** Every API response says how long its git commands took (summed, so parallel commands can add up to more than the request) and how long the request took. DevTools shows them in the Network panel's Timing tab.
- **`?perf`.** Open a stack's page with `?perf` (`/w/<name>/view?perf`) and each load reports, in the console and in `window.galleyPerf`, every API request with its server and git time, plus the time spent rendering diffs.
- **`GALLEY_TRACE=1`.** The server logs every git command and its duration.

On a large monorepo (hundreds of thousands of remote refs and hundreds of pack files), git dominates. Measured there:

| Load | Time | Where it goes |
|---|---|---|
| A branch that is not checked out, 10 files | 0.45 s to all diffs on screen | 0.17 s for its diff, ~0.2 s rendering |
| A stack, first load | 1.8–2.9 s | merge-bases against a fresh trunk; later loads hit the cache until a branch moves |

The page itself is cheap: one task of about 160 ms while Pierre renders and highlights a few dozen files.

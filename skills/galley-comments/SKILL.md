---
name: galley-comments
description: Hand a stack of branches to a human for review in galley (start its server, give them the link), read and answer the comments they leave on a branch's diff or description, keep each branch's PR description in a linked Markdown file, and read and answer comments they leave on Markdown docs in galley's docs view, ask for answers in the human's own words with form fields in a doc, keep the project's plan as a board in galley and ask the human to do things on its cards, and end every turn with a wait or an ask, using the `galley`, `galley comments`, `galley describe`, `galley docs comments`, `galley docs fields`, `galley board` and `galley link` CLIs. Use when a stack is ready for review, when asked to address, answer, or work through review comments or feedback on a branch, PR, stack or doc reviewed locally, when authoring a stack the human reviews in galley, when the user mentions galley, diffview or mdview (galley's old names), or says "check my comments on <branch or doc>", when you need the human to write something themselves (a PR template's author section, a decision) that you will paste unchanged, when starting or updating a project's plan, or when you need the human to merge, apply, log in or otherwise act.
---

# galley comments

The human reviews a stack of branches in galley and comments on lines of
each branch's diff. **galley shows only commits**: edits on disk, staged
or not, and untracked files never appear, so commit before you ask for
review, and commit again before you say a comment is addressed. The
comments live in a local SQLite store
(`~/.galley`), never in the repo. Read and answer them with
`galley comments`, and change the code with your usual tools.

Run it from inside the repo. Its scope is the stack of the branch checked
out there, so it needs no arguments. `--branch <name>` narrows it to one
branch (repeatable), `--repo` widens it to every commented branch, and
`-C <path>` points at another checkout.

## Handing a stack to review

When a stack is ready for the human to review:

1. Commit everything, on the branch it belongs to. Nothing uncommitted
   shows in galley.
2. Write and link each branch's description file, and the stack's (see
   Descriptions below).
3. Leave a comment on the diff for each thing the human should look at:
   a decision they should make, a risky or surprising line, a manual step
   the change needs, or a place you departed from the plan.
   `galley comments add --branch <b> --file <path> --line <n>[-<m>] -m "..."`
   anchors it to those lines (`--file` alone for a whole file,
   `--whole-branch` for the branch). Put each item on the lines it is
   about rather than only listing it in chat, and say why, not what. Your
   chat summary can then point at the threads.
4. From the repo, with the stack's top branch checked out, run
   `galley review --no-wait`. It warns about uncommitted changes, lists
   anything still missing a description, starts galley's one server (or
   reuses it), and prints a link to the stack's Overview.
5. Give the human the link as soon as it prints.
6. Park `galley comments wait` so this session stays free and wakes with
   the comments in full (4h by default), plus a last line
   `Next: galley comments wait --after <n>`.
   - Claude Code or Cursor: run that command in a background shell. (`galley review`
     without `--no-wait` is the same start-and-wait in one process, for a
     background shell that shows the link before the wait ends.)
   - Pi: delegate it to [pi-subagents](https://github.com/nicobailon/pi-subagents).
     This skill is the instruction that authorizes that delegation. If only
     `subagents_enable` is visible, call it first; `subagent` works on the
     next turn. Use `delegate`, in this repo, and tell it not to edit. An
     async child wakes this session when it exits; do not poll. A
     single-agent run dies at 30 minutes unless its deadline outlives the
     wait (4h is 14400000ms; 14520000 leaves the wait room to finish):

     ```typescript
     subagent({
       agent: "delegate",
       cwd: "<repo>",
       task: "Run `galley comments wait` and return its full stdout unchanged, including the final Next line. Do not edit files.",
       options: { timeoutMs: 14520000 },
     })
     ```
7. Work through the comments (the loop below), then park the next wait the
   same way: `galley comments wait --after <n>`, with the `--after` it
   printed last.

## The project board

A project is one `.adam/<feat>/` folder in a worktree, and its plan is a
board in galley's store: cards, each a PR or a step someone does by hand,
each with a status and the cards it waits on. The human sees every
project's board, and everything waiting on them, on galley's home page.
The board is never in the repo: change it only with `galley board`.

- Start it when you start the project: `galley board init <feat>` in the
  worktree, or `--from board.json`. The session that runs init owns the
  board, and only it writes. **Subagents never touch the board**: say so in
  every task you hand one.
- Keep it current as part of finishing each step, not afterwards:
  `galley board add --title "Account guards" --after 3,4`,
  `galley board set 5 --status pr --pr 816`. One card per PR, and one per
  step a person must do (`--op`). When the plan turns out wrong, change the
  cards: add the step nobody foresaw rather than doing it off the board.
  Its history is what the human reads back afterwards.
- **Link every PR the moment it opens:** `galley board set <card> --status pr
  --pr <number>`, adding `--repo <https url>` when the PR is in another repo.
  The board links each card's PR and lists the open ones at its top, so
  that is where the human goes to review and merge. A board takes its repo
  from the worktree's `origin`; when `set` says a PR has no repo to link
  into, fix it with `galley board repo <url>`. Move the card on as the PR
  does: `review` while it's in galley, `merged` once it lands.
- `galley board show` reads it, and `galley board take-over` makes this
  session the owner when you pick up another session's work.
- The project's docs are its document root, `.adam/<feat>/` by default
  (`galley board init --docs <dir>` for another), and the human reads them
  on the project's own docs page. `galley docs --project <project> <file>`
  prints that link from anywhere (a relative file is read from the
  project's document root), and `galley link --doc <path>` does the same
  from the worktree.

## Every turn ends asking for forward progress

End every turn with one of these:

1. A wait parked (`galley comments wait`, `galley docs comments wait`,
   `galley board wait`), when the human has something to read or answer.
2. An ask on a card, when the human must do something only they can:
   merge, run an apply, log in, message someone.
   `galley board ask <card> "<what to do, verb first>" --wait`. When it
   isn't on the board yet, add the card first.

Never end a turn by simply stopping: the home page shows that session in
red, since nothing tells the human it needs them. An ask names a card and a
concrete action ("merge #816 once CI is green"); "anything else?" is not
an ask. Say only the action: the card's title and note already hold the
context, and the human reads them right above the ask.

## Links

Never build a URL. `galley link` prints one: the board with no arguments,
`--card 6a`, `--branch <b>`, `--doc <path>`, or `--thread <id>` for any
thread on a diff, a description or a doc. Give the human a link with every
ask. To point at lines, start a thread on them (`galley comments add`) and
link the thread.

## The loop

1. `galley comments list --waiting-on agent --full` prints every thread
   waiting on you, in full: the branch, where it sits, the lines around
   it, and every message. It covers the whole stack in one call, so there
   is no need to loop.
2. Change the code for each thread, or decide not to and say why, and
   commit the change: the human sees it only once it is committed. A thread
   names its branch. When that is not the branch checked out, move to it
   with the stack's own tool and restack what sits above it: `show` ends
   with the commands for the tool that made the stack (Graphite, Origin,
   `gh stack`, or plain git).
3. Answer each thread:
   - `galley comments reply <id> -m "..."` to explain or to ask.
   - `galley comments suggest-resolve <id> -m "<what changed>"` when it
     is done. The human confirms by resolving it.
   - Several at once: `galley comments apply --from actions.json` with a
     JSON list, applied all or nothing:
     `[{"reply": 7, "message": "..."}, {"suggestResolve": 8, "message": "..."}]`

   For anything longer than a line, or with code blocks, write the message
   to a file outside the worktree and pass `--from <file>` instead of `-m`,
   so you can edit it before sending; `--from -` reads stdin.
4. Run `galley comments list` again and check each thread's state.

`galley comments show <id>...` prints chosen threads in full.

A human reads every reply and description you write. If the user has a
prose linter, as a skill or a tool, run your text through it before you
send a reply or hand over a description.

Never resolve or reopen a thread. Both belong to the human, and the CLI
refuses them without `--human`, a flag that is not for you.

## Descriptions

Each branch in a stack has a description: a Markdown file you keep and edit
with your usual tools. galley shows it above the branch's diff, the human
comments on it like the code, and it becomes the PR's body. galley only
remembers where the file is, and reloads the page when it changes.

Keep description files outside the worktree, or in a gitignored folder in
it (such as the repo's scratch folder for the feature). An untracked file in
the worktree is one `git add -A` away from being committed into the branch,
and `describe` warns when you link one. The PR title goes in front matter:

```markdown
---
title: Share compute() between the two callers
---
## Background
...
## The problem
...
## What changes
...
## Testing
...
## How to reason about the safety of merging this change
...
```

Write it for a reader with almost no context: explain the code the branch
touches before the change, show old and new code, and use real output or
numbers. If a PR description template is installed (the `stacked-prs` skill
has one), follow it; the skeleton above is its short form.

When you author a branch, write its file and link it once:

```bash
galley describe --branch <b> path/to/<b>.md     # link it
galley describe --branch <b>                    # read it back, as the file reads now
gh pr create --title "$(galley describe --print-title)" --body "$(galley describe --print)"
```

After that, change the description by editing the file; there is nothing
to re-run. A thread on it names its section and paragraph, and `show` ends
with the file's path. Answer it by editing the file (or replying to say why
not), then suggest resolving it.

The stack has a description too, shown on its Overview page above a list of
its branches: what the stack is for and how its branches fit together.
Write one when you author a stack of more than one branch, and link it from
any branch in the stack:

```bash
galley describe --stack path/to/stack.md
```

It belongs to the stack's branches, so it follows the stack as you add
branches on top or the bottom ones merge. Threads on it say `the stack
description under "..."` or `the whole stack`.

## Where a thread sits

- `src/app.js lines 40-42`: on those lines as the file reads now, changed
  or unmodified. `(old side)` means the lines the branch removed. Unmodified
  lines are the ones the viewer expands around a hunk; `show` prints them
  from the file.
- `from v3, lines unchanged`: made on an earlier version of the diff, and
  its lines still read the same, so it applies as written.
- `outdated: made on v3, its lines changed since`: the lines it was on
  have changed, usually because someone edited them. `show` prints them as
  they were and what they now read. Check whether that change already
  answers the comment before editing again.
- `the whole file ...` and `the whole branch` have no lines.
- `the description under "How"`: on the branch's description, in that
  section. `from description v2, unchanged` and `outdated: made on
  description v2, its paragraph changed since` work as for lines; v2 is
  the second version of the file someone commented on.

## Also

- Your messages are signed with the start of your session id ("agent
  940d8cee"), so the human can tell sessions apart. Pi's bash sets
  `PI_SESSION_ID` and Cursor sets `CURSOR_CONVERSATION_ID`; either is used,
  and Pi's wins when both are set. Set `GALLEY_AUTHOR=<name>` for a
  friendlier name, or `GALLEY_SESSION` to choose the id.
- Every verb takes `--json` for structured output.
- `galley comments wait` (which `review` runs) returns the moment
  anything in scope waits on you, printing those threads in full and a
  last line `Next: galley comments wait --after <n>` (exit 0), or exits 3
  at its timeout. Without `--after` it returns at once while any thread
  waits on you; with the `--after` it printed, only threads with something
  newer wake it, so a thread you leave waiting on purpose does not. The
  human may batch comments, so one wake can bring several.

## Docs

The human also reads Markdown docs in galley's docs view and comments on
selected text. A worktree's docs sit beside its stack on galley's one
server; `galley docs <file-or-folder>` (or `galley link --doc <path>`)
prints the link, and starts the server when it isn't running. Their comments share the store with the diffs', and you answer them
with `galley docs comments`, whose verbs work like the ones above but take
docs and folders instead of a stack. Edit the doc itself with your usual
file tools.

1. `galley docs comments list <doc-or-folder> --waiting-on agent --full`
   prints every thread waiting on you, in full: where it sits, the source
   of its block, and every message. A folder covers every doc with comments
   under it; pass several docs or folders at once rather than looping.
2. Edit the doc to address each thread, or decide not to and say why.
3. Answer each one: `galley docs comments reply <id> -m "..."` to explain or
   ask, `galley docs comments suggest-resolve <id> -m "<what changed>"` when
   it is done.
4. Run `galley docs comments list <doc-or-folder>` again and check each
   thread's state.

Where a doc thread sits: `line 12` is on the text as it reads now; `from
v3, block unchanged` was made on an earlier version whose block still reads
the same; `outdated: made on v3, block changed since` means its text
changed, and `show` prints the old block and what it now reads.

`galley docs comments add <doc> --line <n> -m "..."` asks the human about a
block (`--quote <text>` picks the one block containing it).
`galley docs comments wait <doc-or-folder>...` returns the moment anything
there waits on you, printing those threads (exit 0), or exits 3 at its
timeout. It has no cursor, so answer every thread waiting on you before you
wait again. `mdview comments` is the same command under its old name.

### Fields: asking for the human's own words

When you need the human's answer **in their words**, to paste somewhere
unchanged (the section of a PR template the author must write, a decision,
a sign-off), put a field in a doc instead of asking in a comment or in chat:

````markdown
## PR 8: Badge files' threads

Facts you may use: the docs view already had these pills.

```galley-field id=pr-8-motivation
**Motivation:** why do you want this change?
```
````

The fence's body is the prompt, in Markdown. `id` is lowercase letters,
digits and dashes, and unique in the doc. The page shows the prompt over an
answer box, and the file list counts empty fields as waiting on the human.
On GitHub it reads as a code block holding the question. Use one field per
answer you will paste, and put context the human may use above it, not in
the prompt.

1. Write the doc, give the human its link, and run `galley docs comments
   wait <doc>`. An answer is a message from the human, so it wakes `wait`
   like a comment.
2. `galley docs fields list <doc-or-folder> --json` gives every field's
   `id`, `state` and `answer`, the exact text of the human's latest answer.
   `history` holds the earlier ones; ignore them.
3. **Copy `answer` verbatim.** Do not fix its grammar, reflow it, shorten
   it or merge answers. If it needs changing, ask:
   `galley docs comments reply <thread> -m "Could you cut this to two
   sentences?"`, and the field shows your question to the human.
4. Once you have used an answer, take it: `galley docs comments
   suggest-resolve <thread> -m "Pasted into #8's body."` The field turns
   **Taken**, and the human resolves it there.

When you need several answers that only make sense together (the author
sections of one PR, say), give their fences the same group:
`galley-field id=pr-8-risk group=pr-8`. The group gets one Submit, which
stays off until every field in it has text, and saves the answers in one
write, so `wait` wakes once with all of them. `fields list --json` gives
each doc's `groups`, each with `answered` and `complete`; use a group's
answers only once `complete` is true. A field with no group is answered on
its own.

A field is `empty`, `answered`, `edited` (answered again after you acted on
it, so use the new answer), `revise` (you asked for a revision), `taken`
or `done`. Editing a prompt keeps its answer. Removing a field's id from
the doc leaves its answer under "No longer in the doc". You cannot answer a
field; only the human can.

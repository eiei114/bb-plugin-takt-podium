# TAKT Podium (bb-plugin-takt-podium)

[![npm version](https://img.shields.io/npm/v/bb-plugin-takt-podium.svg)](https://www.npmjs.com/package/bb-plugin-takt-podium)
[![npm downloads](https://img.shields.io/npm/dm/bb-plugin-takt-podium.svg)](https://www.npmjs.com/package/bb-plugin-takt-podium)

English | [日本語](./docs/README.ja.md) | [简体中文](./docs/README.zh-CN.md)

An unofficial bb plugin (not made by the TAKT authors) that brings
[TAKT](https://github.com/nrslib/takt) into bb: a TAKT Podium page (tasks,
live runs, manager goals, workflows, every project at a glance, settings and
updates) and TAKT as a chat agent. TAKT itself is not modified.

> **Experimental.** TAKT Podium is an early, experimental release. Features,
> screens and data formats may change without notice, and some parts rely on
> TAKT internals that a TAKT update can break. Try it on projects where that is
> acceptable, and keep your own backups.

## Demo

[![A manager asks "Does this frame look right?" with the rendered Blender frame, and it is answered yes or no in the Inbox](./docs/media/frame-check.gif)](./docs/media/takt-podium-blender.mp4)

Click the image for the two-minute video ([MP4](./docs/media/takt-podium-blender.mp4)):
ask the manager for a change to a Blender animation, approve its goal proposal
in the Inbox, let the task render, answer "Does this frame look right?" yes or
no with the rendered frame in front of you, then clear TAKT's leftovers in
Cleanup.

The screens switch between Japanese and English (the switch at the top right;
Auto follows the system language). The video shows the Japanese screens. This
README gives each screen label in English with the Japanese label in
parentheses, so you can find it on either screen.

## Requirements

- bb 0.50 or later.
- `takt` and `takt-mcp` on the PATH of the machine that owns the project
  (TAKT 0.78 or later). The plugin runs them there. Without them, or without
  TAKT's first-run setup, the page opens Get started (below).
- Windows, macOS or Linux. The plugin finds `takt` and `takt-acp` itself —
  PATH (with `PATHEXT` on Windows), npm's global layout, mise shims, or
  `TAKT_ROOT` — without a shell, so a Windows host needs no `/bin/sh`. Long
  jobs (`takt run` / `takt watch`, `takt merge`, `takt install`, npm installs)
  run on Windows as direct commands under a small Node launcher instead of a
  shell script; stopping one ends its whole process tree, so `takt` and the
  tasks it started go with it. Windows has no SIGINT, so a stopped job ends at
  once instead of finishing its own cleanup. `takt` and `takt-mcp` themselves
  are npm `.cmd` shims there, which cannot start without a shell, so the plugin
  runs their JavaScript entries with Node (an npm-only install works; no mise
  needed), and it reads process command lines (who holds the daemon or a
  project's run lock) from Win32_Process instead of `ps`. TAKT can take tens of
  seconds to load every workflow on Windows, so the Workflows tab loads its
  list in a separate process with a longer time limit.
- For the chat side: TAKT registered as a bb ACP agent (below).
- Optional: `gh` for the PR picker, the push-notifications plugin for
  notifications.

## Install

From the bb Marketplace (once listed):

```sh
bb plugin install takt-podium
```

From npm:

```sh
bb plugin install npm:bb-plugin-takt-podium
```

From GitHub:

```sh
bb plugin install https://github.com/eiei114/bb-plugin-takt-podium
```

Plugins run with full trust. Read what this one does (below) before you
install it.

## The TAKT Podium page (the one sidebar entry)

Everything TAKT has is on one page behind one sidebar entry. Inbox (受信箱) and
Overview (全体) span projects; Tasks (タスク), Manager (マネージャー), Workflows
(ワークフロー), Cleanup (お掃除) and Settings (設定) belong to the project chosen
beside them. The director and manager chats are ordinary bb threads, in bb's
thread list.

| Tab | What it does |
|---|---|
| Get started (はじめに) | Shown first while TAKT is not ready on the project's machine or in the project (and from Settings). Step by step: TAKT itself (`npm install -g takt` in a bb terminal; too old → Settings → Update), TAKT's first-run setup — the language, provider and model it asks on a terminal, which never happens through the plugin (no TTY) — as a form writing `~/.takt/config.yaml` and runtime.yaml's default profile, the provider's managed SDK (`takt install <sdk>`) or CLI, signing in (a terminal, or a first TAKT chat to check), `.takt/` and git in the project, and a first task. A machine without TAKT or its setup opens this view by itself. |
| Inbox (受信箱) | Every decision TAKT waits on you for, across projects (below). |
| Overview (全体) | The director (status, every manager with its work state, delegations and notifications; below) and every bb project that uses TAKT, sorted by what needs attention. |
| Tasks (タスク) | Task list and detail: steps, reports, logs, live progress of a running step, tokens and cost, failure reason. Per-status actions as in `takt list`: stop, mark failed, requeue from a chosen step, instruct, edit a pending instruction, diff, try merge, merge from root, pull, merge, create PR, delete; open the task's worktree in a bb thread (Claude Code, Codex, Pi or TAKT). New tasks with workflow, worktree, PR, branch and issue options. `takt run` / `takt watch` runner. Pre-run optimization (below). |
| Manager (マネージャー) | The manager covering this repository — its own, or a workspace's ("Talk to the manager" (マネージャーと話す) opens that manager's one TAKT Manager thread). Goals: create, detail (tasks, diff, history, work log, questions), complete, merge PR, reopen; proposals; the manager daemon and the `takt manager` / `takt director` TUIs in a bb terminal; PR flows (`takt merge`, `takt caccia`) with a PR picker. |
| Workflows (ワークフロー) | Workflows with descriptions and their step structure; validate, inspect, prompt preview, copy for customization; facets; repertoire packages. "Create a task with this workflow" (このワークフローでタスクを作る) opens the new-task form. Create (作成): describe a workflow and TAKT's Workflow Maker drafts, reviews and fixes it in `.takt/make/` (in the background, or `takt make` in a terminal); see its steps and reviews, then install it into `.takt/` or `~/.takt/` after a preview of what it adds, replaces (kept as `.bak`) or would hide; or start from a `takt workflow init` scaffold. |
| Cleanup (お掃除) | What TAKT itself left behind, for a chosen range, with sizes, and one button that clears what is chosen (below). |
| Settings (設定) | TAKT updates and managed SDKs, `runtime.yaml` profiles and targets, `config.yaml`. |

The sidebar entry's badge: decisions waiting (yellow after an hour, red after a
day or on a failure), else failures since you last looked, else "working"
(作業中) while work runs. Finished tasks are announced through bb's
notifications.

The badges (the entry's and the thread rows') update right after a change, not
on their next poll: an action from bb (an answer, a decision, a start), a change
under a watched project's `.takt`, or a task that finished drops the server's
cached inbox and work state and tells open windows to ask again. An item you
decide in the inbox leaves the count at once, before its undo window ends. The
polls (20–30 s while the window is visible, and again when it comes back) only
cover what no event reports, such as the director's own state.

Links: `…/takt/inbox`, `…/takt/all`, `…/takt/<projectId>/<tab>` (`tasks`,
`manager`, `workflows`, `sweep`, `settings`); the page remembers the last view.
Views show what they showed last while they reload (no loading screen on every
tab switch).

- "Fix with AI" (AIで直す): at the right end of a problem the page shows — a
  failing or warning check after an update, another version of takt /
  takt-mcp / takt-acp on PATH, a managed SDK TAKT cannot use, a config.yaml /
  runtime.yaml TAKT rejects, a failed task, a failure in the Inbox, managers
  TAKT could not read. It opens an ordinary bb thread in the project with the
  project's default agent (runtime.yaml `provider.defaults`, as TAKT's
  non-workflow agents resolve it: pi → Pi, codex → Codex, claude → Claude Code,
  others → the TAKT chat), with its model and effort when bb's agent takes
  them, given what the page knows about the problem. The agent asks before
  anything hard to undo.
- Tidy up (片付け; Tasks tab, or Overview → a project): pick old tasks by state
  (failed, exceeded, PR failed, completed) and age, check what is selected,
  then archive them (hidden in the list only; TAKT keeps them; "Show archived"
  (アーカイブ済みを表示) brings them back) or delete them with TAKT's own
  cleanup (`takt_cleanup_tasks`: the task with its worktree clone and branch).
  Running tasks are never selected. Projects in Overview can be archived
  (hidden) the same way. Archives live in the plugin's storage.
- Attachments (添付; images and videos with an instruction): "Re-run with an
  extra instruction" (追加指示をつけて再実行), the note of "Requeue" (再投入),
  `/tell` to a running task, and a written answer in the Inbox take images,
  videos and PDFs (the "+" button, paste, or drop; up to 1 GB each). Each file
  uploads at once, in chunks, to where the agent works: the task's clone (else
  the checkout; for an answer, its project's checkout) under
  `.takt/bb-attachments/<date>/`, kept out of git (`.git/info/exclude` when
  `.takt` is not ignored already). Sending adds a list of their absolute paths
  to the text, as TAKT's own workflow steps read task images by path; for a
  video it asks the agent to pull stills (ffmpeg) when it cannot watch it. Old
  ones go with Cleanup.
- Cleanup (お掃除 tab): what TAKT itself leaves behind, with sizes, and one
  button ("Clear all" (まとめて片付ける), after a confirmation) that deletes what
  is chosen. Only what TAKT made is offered; files agents or people put in
  `.takt` or the temp dirs are not, even there. Range (範囲): this project
  always; "TAKT items shared by this machine" (このマシンの TAKT 共通のもの) adds
  the machine-wide part; "last changed more than N days ago" (最後の更新が N
  日より前; default 7; empty or 0 for any age past each kind's safety margin).
  The range is remembered per viewer. Shift-click a row's checkbox to switch
  every row between it and the one clicked before.
  - This project: `.takt/runs` no task in `tasks.yaml` points at; task
    leftovers (`.takt/tasks/<dir>` no task points at, `clone-meta` and
    `worktree-sessions` of clones that are gone, `.takt/bb-attachments/<date>`);
    clones of completed tasks or of no task (chosen only when clean and their
    HEAD is in the checkout's branches; clones of failed tasks are listed, not
    chosen); local branches with the names TAKT gives (`takt/<time>-<slug>`,
    `takt/<issue>/<slug>`) that no task and no unfinished goal uses (chosen
    only when merged into `origin/HEAD` or their commit is on a remote);
    `.takt/.runtime/npm` (a cache; listed, not chosen, blocked while a task
    runs).
  - The machine (when chosen): temp dirs (`$TMPDIR`, `/tmp`) named by TAKT's
    own code — a `mkdtemp` prefix that names TAKT, found in the installed
    TAKT's `dist/` (and in the checkout's sources and tests when the checkout
    is TAKT itself), plus exactly six random characters — and the TAKT
    daemon's empty socket dirs (`/tmp/takt-<uid>-<hash>`), older than 6 hours;
    provider SDK generations under `~/.takt/<provider>/` that `sdk` no longer
    links (not chosen while a TAKT process older than the switch runs).

  Never touched: pending or running tasks' clones, runs and branches, branches
  of unfinished goals, git worktrees of the checkout, anything a process has
  open or works in (`lsof`), anything written within the last hour, and
  anything outside `.takt`, the clone directory, and (for the machine range)
  the temp dirs and TAKT's config dir. Deleting scans again with the same
  range first and removes only what that scan still finds. Remote branches are
  not touched.
- PR flows: the open PR list puts yours and those CodeRabbit commented on first
  (recommended (おすすめ), preselected), and the PR number field suggests the
  open PRs.

## Inbox (受信箱 tab)

Every decision TAKT waits on a person for, across projects and machines, one
card at a time: goal proposals from the director or a manager, questions
routed to a person, and pre-run optimization recommendations. Each card
carries a recommendation — the manager's own (`recommendation` of the
question), one prepared by an AI, or the review's — so the usual decision is
one key or one swipe.

| Key | Swipe | Does |
|---|---|---|
| E / → / Enter | right | accept the recommendation (answer / register / apply / done) |
| A / ← | left | later (to the end of the stack) |
| X | | reject (withdraw / leave as is / can't do) |
| 1–9 | | answer with that option |
| T | | write an answer |
| Z | | undo |

- Every decision waits 5 seconds before it is sent (Z / "Undo" (取り消す));
  leaving the page sends what is waiting.
- Questions TAKT routes to a person on purpose — permissions, irreversible
  operations, agreement changes, facts or tasks only a person has — and AI
  guesses with low confidence need a second press.
- A question without a recommendation gets one from TAKT's conversation-mode
  provider (one call per repository, read-only tools; switch off per viewer).
  Results are cached in the plugin's data directory (`inbox/`), failures too.
- Proposals are read from TAKT's saved conversations (no daemon needed) and
  decided over daemon IPC as the TUI does; answers go through takt-mcp; the
  review through its own actions. The entry's badge counts what is waiting.
- List (一覧) shows the same decisions as a list.
- Notices (お知らせ): what happened while you were away — tasks that finished
  (completed, failed, exceeded, PR failed), a director or manager writing to
  you on its own (a turn started by an event, not by you), and the director's
  notifications. Only what happened after the plugin first built the inbox; a
  dismissed notice stays dismissed (kept 30 days, plugin storage `inbox:since`
  / `inbox:dismissed`). E or "Got it" (確認した) dismisses it; O or "Open" (開く)
  opens its thread or page.
- Media: paths and URLs of images (png, jpg, gif, webp, svg), videos (mp4,
  webm, mov) and HTML previews in a question or its options are shown on the
  card — for design reviews such as "which UI is better?" or "is this behavior
  OK?". When the options name media ("Option A: design/a.png" in the body, or a
  path in the option), they become comparison cards with "Choose this"
  (これにする). A click enlarges a preview (Esc closes); other URLs become
  links. Local files are read only inside the repository or TAKT's clones next
  to it (`takt-worktrees/`), up to 12 per card (images 8 MB, SVG and HTML 2 MB,
  videos 20 MB); HTML runs in a sandboxed frame.

## Director (in the Overview tab)

TAKT's director belongs to the daemon of a machine — one director over every
repository's manager — so it is in the Overview tab rather than in one
project's. With projects on several machines, the tab picks the machine.
Questions waiting for you are answered in the Inbox tab (the director tab links
there); each manager shows its work state.

- Whether the director and the manager can run on the configured provider,
  and whether the providers they need are installed: each missing one has an
  install button (`takt install <sdk>` as a job, with its output), as in
  Settings → Updates → Managed SDKs.
- The director resolves its provider from TAKT's own directory, so
  `~/.takt/.takt/runtime.yaml` (a project layer of `~/.takt`, with its own
  `provider.defaults`) sets the director alone — provider, model and options
  such as `effort` — while managers keep `~/.takt/runtime.yaml` and their
  repository's. The page shows the director from that layer and managers from
  the global file.
- Effort of the director and the manager: a picker next to each (and the
  chat's Effort option). It writes a runtime profile with the role's provider
  and model and that effort — `podium-director` in `~/.takt/.takt/runtime.yaml`,
  `podium-manager` in `~/.takt/runtime.yaml` — and points the assistant agent
  (`provider.targets.internal_agents.assistant`) at it; 既定 removes it and puts
  the previous target back. TAKT has no seat for the manager alone, so its
  effort is the assistant's: `takt` conversation mode, and the director when
  `~/.takt/.takt/runtime.yaml` does not set its own, use it too. The file is
  checked against TAKT's schema and kept as `runtime.yaml.bak.<time>` first;
  open chats use it from their next message.
- Every question waiting for a person, across repositories, answered here (or
  in the Inbox tab); new ones are announced through bb's notifications.
- The managers the director knows, their goals (origin, who answers the
  questions), a link to each project, prepare / remove a manager, hand a goal's
  questions to the director or take them back — sent to the director as a
  request, which TAKT requires for these.
- The director's delegations to managers and its notifications.
- "Talk to the director" opens the machine's one TAKT Director thread; "Talk
  to the manager" a repository's one TAKT Manager thread. They are reused
  while they exist (`agent_chat`; a deleted or archived thread is replaced).

A running task's live output comes from the page's runner log while `takt run`
or `takt watch` from the page executes it (TAKT writes a step's own output file
only when the step ends); otherwise from the step output files.

## Pre-run optimization (実行前の最適化, advisor)

Tasks people write are often loose ("make it nicer", "tests"). Before `takt
run`, the Tasks tab offers the manager's review of the pending queue:

- **Optimize** (最適化する) reviews every pending task a person wrote (goal,
  merge, PR-review and caccia tasks are left alone). With **Optimize on
  enqueue** (積んだら最適化) on (the default, per viewer), a task queued from
  the form is reviewed right away; one queued while a review runs is reviewed
  next.
- `takt run` / `takt watch` first ask when tasks are unreviewed or advice is
  unapplied: Optimize / Run as is (このまま実行) / Cancel (やめる).
- Per task: the recommended workflow and why, concerns (ambiguity, overlap,
  conflicts), a split when independent outcomes are mixed, and the instruction
  rewritten as a TAKT task order. Apply the rewrite and/or the workflow (or
  edit first), split into new tasks (the original is deleted), or keep it as is.
  For the queue: notes and a recommended order, applied with "Use this order"
  (この順にする).
- Nothing changes until you apply it. Changes go through TAKT's own task store
  (its lock and schema); a task that already started is refused.

How it works: a detached job on the project's machine runs the installed
TAKT's functions (`features/advisor/worker.ts`). One call to the provider of
TAKT's conversation mode (`initializeSession("interactive")`,
`callAIWithRetry`, read-only tools) reviews the queue with the manager's
workflow candidates (`resolveManagerWorkflowSelection`); then each task that
needs it is rewritten with TAKT's `/go` summary prompt (`buildSummaryPrompt`)
for the recommended workflow. Results live in the plugin's data directory
(`advisor/<project>/`), with your decisions kept apart, and a task changed
since its review is shown as unreviewed again.

## Other computers (Peers)

With the [Peers](https://github.com/eiei114/bb-peers) plugin connecting this
bb to the bb on your other computers, TAKT Podium shows their TAKT too: the
project picker lists each connected computer's projects as *name · computer*,
and every tab of such a project (tasks, runs, manager, workflows, cleanup,
settings) reads and acts on TAKT there. The inbox, the overview and the
badges add each computer's part, and the director picker has one entry per
computer. A chat (TAKT, a manager, the director, 「AIで直す」) starts as a
thread on that computer and opens here as a Peers thread.

- The other computer needs TAKT Podium as well; one without it is left out.
  An older TAKT Podium there works too (it answers with its own projects).
- Calls go through Peers (`peer_plugin_rpc`), which keeps this computer's
  machine credential; TAKT Podium here only names the computer and the method.
  Only that computer's own checkouts are shown, not projects of machines
  joined to its bb.
- Changes there are not pushed here: a project of another computer is read
  again every few seconds while it is shown.
- Opening the inbox here can start AI recommendations for questions there,
  as opening it there does (the checkbox on the inbox).
- TUIs (Manager tab) open in bb's terminal only when that computer also
  joined this bb as a machine.
- Without Peers, or with no computer connected, nothing changes.

## Layout

The root files gather feature modules; each feature lives in
`features/<area>/` (see `lib/contract-kit.ts` for the pattern):

| Path | Runs on | Role |
|---|---|---|
| `app.tsx` | bb app | The TAKT Podium page: project switcher and tabs |
| `server.ts`, `contract.ts`, `host.ts` | bb server / shared / the project's machine | Core RPC (projects, `takt_call` to takt-mcp, `.takt` watcher, `open_chat`) and the merged contracts |
| `lib/host-lib.ts` | the project's machine | takt-mcp client pool, one-shot commands, detached jobs, loading TAKT internals |
| `lib/server-api.ts`, `lib/ui.tsx` | bb server / bb app | Project resolution; shared UI pieces |
| `lib/remote.ts`, `lib/remote-rpc.ts` | bb server | Other computers' TAKT through Peers: their projects, calls for them, and their part of the inbox, overview and badges |
| `lib/takt-icon.tsx`, `assets/icon.svg` | bb app / manifest | The plugin's icon |
| `features/tasks/` | all three | Task actions; `bridge.ts` runs TAKT internals in a short-lived child process |
| `features/live/` | all three | Live progress, usage, notifications, badge, overview |
| `features/manager/` | all three | Goals, daemon, TUIs in terminals, PR flows |
| `features/workflows/` | all three | Workflow browser, checks, eject, facets, repertoire; making workflows (Workflow Maker job in `maker-worker.ts`, install, `takt workflow init`) |
| `features/settings/` | all three | `runtime.yaml`, `config.yaml`, Pi models and extensions |
| `features/update/` | all three | TAKT update, rollback, managed SDKs |
| `features/onboarding/` | all three | Get started: where TAKT stands on the project's machine, its first-run setup without a terminal, the project's `.takt/` |
| `features/advisor/` | all three | Pre-run optimization: review job, apply / split / reorder; hand a task to the director |
| `features/inbox/` | all three | Inbox tab: gathering decisions, recommendations job (`worker.ts`), the card stack |
| `features/sweep/` | all three | Cleanup tab: scan a range for what TAKT left behind and delete the chosen ones |
| `features/attach/`, `lib/attach-ui.tsx` | all three | Images and videos with an instruction: chunked upload into the task's clone, the attach button and list |
| `lib/role-effort.mjs` | the project's machine | The director's and the manager's effort in `runtime.yaml` (the page and the chats) |
| `features/director/` | all three | The director in the Overview tab, work states and settling (`work.ts`), badges (`work-ui.tsx`), the single chat threads; `bridge.ts` reads TAKT's director state in a child process |
| `bin/takt-conversation-acp-bb*`, `bin/takt-director-acp-bb`, `bin/takt-manager-acp-bb` | the project's machine | TAKT Director / Manager chats |
| `bin/takt-acp-bb*` | the project's machine | TAKT as a bb chat agent (below) |

Long-running commands (`takt run`, `takt merge`, npm installs…) start detached,
so they keep running when the host worker idles out; their pid and log live in
the plugin's data directory.

## Build from source

```sh
npm install
bb plugin build
bb plugin install .   # registers this directory in place
bb plugin reload takt-podium # after each rebuild
```

## TAKT as a bb chat agent

`bin/takt-acp-bb` runs the **installed** TAKT's ACP core and adds what the TUI
offers and bb can show.

- Slash commands: `/go /accept /replay /cancel /tell /tasks /workflow
  /interaction /model /effort /provider /requeue /retry /issue`.
- Session options: interaction mode (assistant / grill-me), workflow, and the
  `/go` action (enqueue / run now). The conversation's model and effort appear
  in bb's model and thought-level pickers. Changing a setting rebuilds TAKT's
  conversation and carries the transcript over, as the TUI does.
- Images: pasted images are saved under the project's `.takt/tmp/images/` (as
  TAKT's TUI does) and sent to the provider as `[Image #n]`. A task made from
  the conversation, queued or run directly, carries them.
- Resume: each chat is saved after every turn in
  `~/.bb-plugin-takt/chat-sessions/` (override with `BB_PLUGIN_TAKT_HOME`).
  After bb or the agent restarts, the conversation continues with its history,
  settings and images. Records unused for 60 days are deleted with their images.
- Progress: a direct run shows each step, its tool calls and thinking, and bb's
  plan view lists the workflow's steps.
- No bb MCP servers: TAKT hands session MCP servers to each workflow step and
  stops the run when a step's provider cannot use them (Pi cannot).
- bb's `<system_instructions>` block is dropped, so slash commands are
  recognized.
- `/tell`, `/requeue` and `/retry` ask through terminal prompts in TAKT.
  `bin/takt-acp-bb-hooks.mjs` swaps four TAKT modules at load time (select,
  confirm, TTY checks) so those questions reach bb as forms instead.
- stdout carries protocol messages only; anything else goes to stderr.

It relies on TAKT internals (module paths and function names under `dist/`).
If a TAKT update moves one, the affected command answers that it is
unavailable; if the core itself cannot be loaded, the wrapper falls back to
plain `takt-acp` with only the MCP servers removed. `takt-acp-bb --self-check`
prints JSON `{ok, taktRoot, taktVersion, core, shims, commands, features,
errors}` and exits 0 when the core loads; the update panel runs it after an
update.

```sh
ln -sfn "$PWD/bin/takt-acp-bb" ~/.local/bin/takt-acp-bb
bb plugin config provider-acp set customAgents \
  '[{"id":"takt","displayName":"TAKT","command":"takt-acp-bb"}]'
```

Environment variables:

- `TAKT_ROOT` — TAKT package directory. The plugin and the wrappers use it
  first when it is set to an existing directory; otherwise they look for
  `takt` / `takt-acp` on PATH (the npm global layout and mise shims on
  Windows included). TAKT's own dependencies are found the way Node finds
  them, so a mise (aube / pnpm-style) install works as well as an npm one.
  Point it at the install the TAKT daemon runs from: a manager or director
  chat on another install, even of the same version, is refused with
  "Resident daemon version/CLI path mismatch".
- `TAKT_ACP_COMMAND` — command for the fallback (default: `takt-acp`).
- `TAKT_ACP_BB_TRACE` — file to append client messages to, for debugging.
- `BB_PLUGIN_TAKT_HOME` — where chat sessions are saved (default `~/.bb-plugin-takt`).

Run TAKT threads in the **project checkout**, not a bb worktree: TAKT writes
`.takt/tasks.yaml` where it runs, and the TAKT Podium page reads the checkout.
The page's "Talk to TAKT" (TAKT と話す) button does this; TAKT makes its own
worktree for each task it executes.

## TAKT Director / TAKT Manager as bb chat agents

`bin/takt-director-acp-bb` and `bin/takt-manager-acp-bb` attach a bb thread to
the TAKT daemon's director conversation, or to the manager conversation of the
thread's repository, the way `takt director` / `takt manager` do
(`ConversationIpcClient` from the installed TAKT). The TUI, Slack and bb share
one conversation; the daemon starts when needed.

- A message is a turn; its streamed text appears as thinking, tools as tool
  calls, and the reply when the turn ends.
- A goal proposal is offered as a form (register / withdraw the proposal /
  later), questions routed to a person as answer forms. `/proposal`,
  `/questions`, `/status`, `/stop`, and `/manager` in the manager chat.
- TAKT's own commands are offered as `takt manager` completes them and go to
  TAKT as typed: `/clear` (clear the conversation), and in the manager chat
  `/make-goal` and `/verify` (formal specification mode only). `/go` and
  `/tell` belong to the TAKT chat, not to these conversations.
- A TAKT manager is per repository or per workspace (several repositories —
  ask the manager to take another repository). The conversation belongs to the
  manager, not to where the bb thread is: the manager chat talks to the manager
  of the thread's checkout by default (registering it as `takt manager` does).
  Switch with the manager picker (マネージャー ▾) under the composer (bb applies
  it with the next message) or `/manager`; outside a repository it asks which
  one. The thread renames itself to the manager it talks to (only while its
  title still reads "TAKT Manager…"), using `BB_CLI` / `BB_THREAD_ID` from its
  environment.
- Opening a manager (Overview, a project's Manager tab, an inbox item) opens
  that manager's thread — one per manager, wherever its repository is (a
  thread that switched to another manager, per its state file, is not reused);
  archived threads come back when opened.
- Work state, per conversation: working (作業中; a turn, or a goal's task in
  `.takt/tasks.yaml`, runs or waits to run — with the task and its workflow),
  waiting for you (あなた待ち; a question, a goal proposal, or a goal PR to
  merge; yellow after an hour, red after a day), failed (失敗; a goal's latest
  task failed, red), done (完了; the goals registered since the thread started
  are finished). A spinner keeps turning while work runs, also beside waiting
  for you or failed. It shows on bb's thread rows (turn on Organize → Rows →
  Metadata in bb's thread list), on each manager in the Overview tab, and on
  the TAKT Podium sidebar entry. Inbox cards show how long ago ("3 days ago")
  in the same colors.
- Names: a manager thread starts as "<manager> · マネージャー" and, after your
  first request and again when a goal is registered, names itself with bb's
  title generation ("takt · Create a PR updating the Pi SDK to 1.7.0") —
  unless you renamed it. The director's one thread is "TAKT ディレクター" and
  keeps its name.
- Settling: each chat writes what it talks to into
  `~/.bb-plugin-takt/chat-threads/<thread>.json`; the plugin server checks every
  minute and archives a chat thread when its work is done, or when it sat
  idle with nothing open for `autoArchiveMinutes` (default 30). A thread it
  settled comes back when that conversation waits for you, fails, or starts
  working again; opening the conversation brings it back too. Never while work
  runs or waits for you. `/keep` keeps a thread; `"autoArchive": false` in
  `conversation-agents.json` turns settling off.
- Both chats attach on the first message, not when bb opens a session (bb opens
  sessions to probe providers).
- Provider: TAKT runs the director only on Claude or OpenCode (strict tool
  allowlist) and the manager on Claude, Codex or OpenCode (structured output,
  stdio MCP); both default to the conversation-mode (assistant) provider of
  `runtime.yaml`. The chat's provider picker (プロバイダ) overrides it per
  attachment (like `takt manager --provider`), saved in
  `~/.bb-plugin-takt/conversation-agents.json`. bb shows the picker as the
  thread's model; `agent_chat` passes the saved choice as the new thread's
  model, so bb does not apply an older remembered one.
- TAKT runs a provider only with its managed SDK (`takt install claude-sdk` /
  `codex` / `opencode`, under `~/.takt/<sdk>/`). The picker marks one that is
  not installed (未導入). When a message cannot go — the provider cannot run
  the role, its SDK is missing, or it needs a model — the chat asks in a form
  instead: which provider to use (with install state and size), whether to
  install it (`takt install <sdk>` runs in the chat with its output as a tool
  call; stop cancels it), and OpenCode's model. Then it sends. Signing in to the
  provider is separate.
- A chosen provider that `runtime.yaml` already gives is not sent as an
  override, so its model and options (effort) still apply.
- Overriding the provider drops `runtime.yaml`'s model; Claude and Codex then
  use their own default, OpenCode needs `provider/model` (examples from
  `opencode models`). `/model` shows or changes the model of the chosen provider
  (`/model opencode/big-pickle`, `/model default`), saved as `models` in
  `conversation-agents.json`; the director page's requests use it too.
- For clients that pick a model from a list (T3 Code), set
  `BB_PLUGIN_TAKT_MODEL_CATALOG=1` in the agent's environment: the provider
  selector becomes one "model" option listing runtime.yaml's setting, then each
  provider the role runs on with its default model and its models (Claude
  Code's aliases `opus` / `sonnet` / `haiku`, Codex's `~/.codex/models_cache.json`,
  `opencode models`), as `<provider>:<model>`. Picking one sets the provider and
  its model as the selector and `/model` do. The session's model state carries
  each model's efforts (Codex models narrow them to the ones they list), so
  the client shows the right effort list per model. bb keeps the selector.
- `--self-check` prints `{ok, mode, taktRoot, taktVersion, errors}`; the update
  panel runs it after a TAKT update.

```sh
ln -sfn "$PWD/bin/takt-director-acp-bb" ~/.local/bin/takt-director-acp-bb
ln -sfn "$PWD/bin/takt-manager-acp-bb" ~/.local/bin/takt-manager-acp-bb
bb plugin config provider-acp set customAgents '[{"id":"takt","displayName":"TAKT","command":"takt-acp-bb"},{"id":"takt-director","displayName":"TAKT Director","command":"takt-director-acp-bb"},{"id":"takt-manager","displayName":"TAKT Manager","command":"takt-manager-acp-bb"}]'
```

## Settings tab

One page with a search box: Updates (更新) / Profiles (プロファイル) /
Assignments (割り当て) / config.yaml / runtime.yaml, for the global files under
`~/.takt/` or the project's `.takt/` (the global / this project
(全体 / このプロジェクト) switch; project wins; a same-name profile replaces the
global one wholesale). The search (`/` focuses, Esc clears) narrows the page to
matching sections, profiles and config.yaml fields (key, label or
description); the chips under it jump to a section and show the matches.

- config.yaml also has the manager / director Slack keys (channel and allowed
  user IDs; tokens stay in the daemon's environment).
- Updates: installed and latest TAKT, other installs on PATH, the changelog
  with BREAKING entries (flagged when they touch your setup), update and
  rollback as a job (npm of the install's prefix, then `takt update`, then
  checks including `takt-acp-bb --self-check`), and managed SDK status with
  install / update.
- Every save is checked with the installed TAKT's own schema first
  (`RuntimeProviderFileSchema`, `GlobalConfigSchema` / `ProjectConfigSchema`);
  a rejected file is not written. The previous file is kept as
  `<file>.bak.<timestamp>`. Edits go through a YAML document, so comments and
  sections the form does not edit are kept.
- Model suggestions: Pi from `pi --list-models`; Codex and Claude from bb's
  provider catalogs. TAKT's Pi does not fetch Pi's live model catalog, so a
  model Pi only learned online also needs an entry in `~/.pi/agent/models.json`.
- Pi extension recommendations: the packages in your Pi settings (TAKT does not
  read them), npm `pi-package` packages matching this project's stack, and the
  most downloaded ones. Only generic technology words (react, rust, roblox…)
  are sent to the npm registry as search terms; project names and paths are not.

## License

MIT. TAKT is a separate project by its own authors, also under the MIT License.

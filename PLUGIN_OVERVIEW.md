**Experimental**: an early release. Features and screens may change without
notice, and parts rely on TAKT internals that a TAKT update can break.

TAKT Podium is an unofficial bb plugin for [TAKT](https://github.com/nrslib/takt),
the CLI that runs AI coding agents through YAML-defined workflows. See TAKT's
tasks, runs and manager goals in bb, and act on them without the TUI. It is
not made or endorsed by the TAKT authors.

## What you get

- A **TAKT Podium** page in the left sidebar, in Japanese or English:
  - **Get started**: while TAKT is not ready, the steps to get there on the
    project's machine — install TAKT, answer its first-run setup (language,
    provider, model) in a form, install the provider's SDK, sign in, start
    using it in the project — and a first task.
  - **Inbox**: what TAKT is waiting on you for, across projects — goal
    proposals, questions with their options, pre-run recommendations and
    notices — answered in place. Images and videos a question points to are
    shown in its card, so a rendered frame or a screenshot is judged where it
    is asked, and an AI recommendation can be prepared for questions without
    one.
  - **Tasks**: every task by status, each run's steps, reports and logs, the
    failure reason, and actions — enqueue, tell a running task, diff, merge,
    delete the branch, and requeue or retry. Images and videos can be
    attached to instructions. Before `takt run`, pending tasks can be
    reviewed from the manager's point of view: a better-suited workflow,
    concerns, or a rewritten instruction, applied only when you choose.
  - The `takt run` / `takt watch` runner: start, stop, and the latest output.
  - **Manager** and **Director**: goals with their state, proposals to
    approve or reject, pending questions, and chats with TAKT's director and
    managers as ordinary bb threads. The director's and the manager's effort
    (reasoning depth) is a picker on the page and in their chats.
  - **Workflows**: the workflows TAKT can run in the project, and making new
    ones: describe one and TAKT's Workflow Maker drafts, reviews and fixes it,
    then install it after a preview of what it adds or replaces; or start
    from a scaffold.
  - **Cleanup**: old run logs, finished clones, merged TAKT branches and
    TAKT's temp files, listed with sizes and removed on request. Only what
    TAKT itself made is offered.
  - **Settings**: TAKT's `runtime.yaml` (global or project) as a form, saved
    only after TAKT's own schema accepts it, with a backup of the previous
    file.
- Live updates while TAKT works: the page refetches when `.takt` changes.
- **Other computers**: with the Peers plugin connecting this bb to your other
  computers' bb, their TAKT projects show here too (as *name · computer*),
  and the inbox, overview and badges include them. Calls go through Peers,
  which keeps this computer's credential.

## Requirements

- `takt` and `takt-mcp` (TAKT 0.78 or later) on the PATH of the machine that
  owns the project.
- Optional: `gh` for pull request actions.
- Optional: the Peers plugin, and TAKT Podium on the other computers, for
  their TAKT.

## How it works

Everything runs on the machine that owns the project's checkout. The plugin
talks to `takt-mcp` for task, run, workflow and goal state, and runs the
`takt` CLI for runs and branch actions. The plugin itself sends nothing to
outside services; the agents TAKT runs use the providers you configured.

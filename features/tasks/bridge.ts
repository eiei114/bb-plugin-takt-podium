// A child node process that calls the installed TAKT's own task functions.
//
// takt list's actions (stop, mark as failed, requeue, delete, Create PR, pull…)
// exist only as interactive CLI code, but the functions under them take
// explicit arguments. The bridge imports those from <takt>/dist/ in a separate
// process with stdin closed and TAKT_NO_TTY=1, so nothing can wait for a
// terminal and TAKT's console output never reaches the worker. These are TAKT
// internals: when an import fails the caller reports the action as unavailable.
//
// BRIDGE_SOURCE is plain JavaScript in a template string: keep backticks and
// dollar-brace out of it.
import { runCommand, findTaktRoot, type HostContext } from "../../lib/host-lib.js";
import { lang, tr } from "../../lib/lang.js";

export const RESULT_MARK = "@@BB_RESULT@@ ";

export const BRIDGE_SOURCE = String.raw`
import * as fs from "node:fs";
import * as path from "node:path";
import * as cp from "node:child_process";
import { pathToFileURL } from "node:url";

const MARK = "@@BB_RESULT@@ ";
const input = JSON.parse(process.env.BB_TAKT_INPUT || "{}");
const tr = (ja, en) => (input.uiLang === "ja" ? ja : en);
const root = process.env.BB_TAKT_ROOT;
const cwd = input.cwd;
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);
const ok = (message, extra) => Object.assign({ ok: true, message: message, url: null }, extra || {});
const fail = (message) => ({ ok: false, message: message, url: null });
const FORCE_FAIL_MESSAGE = "Manually marked as failed";

function emit(value, code) {
  // Exit only after the pipe has taken the whole line.
  process.stdout.write("\n" + MARK + JSON.stringify(value) + "\n", () => process.exit(code));
}

async function run() {
  const infra = await load("infra/task/index.js");
  const runner = new infra.TaskRunner(cwd);

  function find() {
    const found = runner.listAllTaskItems().find((item) => item.name === input.name && (!input.kind || item.kind === input.kind));
    if (!found) throw new Error(tr("タスクが見つかりません: ", "Task not found: ") + input.name);
    return found;
  }
  function git(dir, args) {
    return cp.execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
  }
  function gitOut(dir, args) {
    try {
      return git(dir, args);
    } catch (error) {
      // git diff --no-index exits 1 when there is a difference.
      if (error && typeof error.stdout === "string" && error.status === 1) return error.stdout;
      throw error;
    }
  }
  function refExists(dir, ref) {
    try {
      git(dir, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
      return true;
    } catch (error) {
      return false;
    }
  }
  function taskDirPath(item) {
    if (!item.taskDir) return null;
    const dir = path.resolve(cwd, item.taskDir);
    const allowed = path.resolve(cwd, ".takt", "tasks") + path.sep;
    if (!dir.startsWith(allowed)) throw new Error(tr("task_dir が .takt/tasks の外を指しています", "task_dir points outside .takt/tasks"));
    return dir;
  }
  function diffTarget(item) {
    if (!item.branch) throw new Error(tr("このタスクにはブランチがありません", "This task has no branch"));
    const base = (item.data && item.data.base_branch) || infra.detectDefaultBranch(cwd);
    const worktreeOk = item.worktreePath && fs.existsSync(item.worktreePath);
    if (infra.localBranchExists(cwd, item.branch) && refExists(cwd, base)) {
      return { dir: cwd, head: item.branch, baseRef: base, base: base, source: "root", worktreeOk: worktreeOk };
    }
    if (worktreeOk) {
      let baseRef = refExists(item.worktreePath, base) ? base : null;
      if (!baseRef && refExists(cwd, base)) {
        const sha = git(cwd, ["rev-parse", base]).trim();
        if (refExists(item.worktreePath, sha)) baseRef = sha;
      }
      if (!baseRef) throw new Error(tr("作業ツリーから ", "Cannot reference ") + base + tr(" を参照できません。takt list の差分を使ってください。", " from the worktree. Use the diff from takt list."));
      return { dir: item.worktreePath, head: "HEAD", baseRef: baseRef, base: base, source: "worktree", worktreeOk: true };
    }
    throw new Error(tr("ブランチも作業ツリーも見つかりません", "Neither the branch nor the worktree was found"));
  }
  function parseNumstat(text) {
    const map = new Map();
    for (const line of text.split("\n")) {
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      map.set(parts.slice(2).join("\t"), { additions: parts[0] === "-" ? null : Number(parts[0]), deletions: parts[1] === "-" ? null : Number(parts[1]) });
    }
    return map;
  }
  async function prDraft(item) {
    const pr = await load("features/tasks/list/taskPullRequestActions.js");
    const summaryModule = await load("features/tasks/list/taskWorktreeSummary.js");
    const reportModule = await load("features/tasks/list/runReportSummary.js");
    const interactive = await load("features/interactive/index.js");
    if (!["completed", "failed", "pr_failed"].includes(item.kind)) return { supported: false, reason: tr("PR は、完了・失敗・PR 失敗のタスクで作成できます", "A PR can be created for completed, failed, or PR-failed tasks") };
    if (!item.branch) return { supported: false, reason: tr("ブランチがありません", "No branch") };
    if (!item.worktreePath || !fs.existsSync(item.worktreePath)) return { supported: false, reason: tr("作業ツリーがありません", "No worktree") };
    if (item.data && item.data.merge_task === true) return { supported: false, reason: tr("PR マージ用のタスクです。takt list の Create PR から操作してください", "This is a PR merge task. Use Create PR in takt list") };
    const current = infra.getCurrentBranch(item.worktreePath);
    if (current !== item.branch) return { supported: false, reason: tr("作業ツリーのブランチ (", "The worktree branch (") + current + tr(") がタスクのブランチ (", ") does not match the task branch (") + item.branch + tr(") と一致しません", ")") };
    const base = (item.data && item.data.base_branch) || infra.detectDefaultBranch(cwd);
    const summary = summaryModule.collectTaskWorktreeSummary(item.worktreePath, base, item.branch);
    let reportSummary = null;
    try {
      const taskText = item.data && item.data.task;
      const slug = item.runSlug || (taskText ? interactive.findRunForTask(item.worktreePath, taskText) : null);
      if (slug) reportSummary = reportModule.summarizeRunReports(interactive.loadRunSessionContext(item.worktreePath, slug).reports);
    } catch (error) {
      reportSummary = null;
    }
    const body = pr.buildTaskPullRequestBody({ taskKind: item.kind, reportSummary: reportSummary, worktreeSummary: summary.text });
    const first = (item.content || "").split(/\r?\n/u, 1)[0].trim();
    const title = ((item.summary && item.summary.trim()) || first).slice(0, 100);
    return { supported: true, reason: null, base: base, title: title, body: body, files: Array.from(summary.files) };
  }

  switch (input.op) {
    case "stop": {
      const item = find();
      if (item.kind !== "running") return fail(tr("実行中のタスクではありません", "This task is not running"));
      if (infra.isStaleRunningTask(item.ownerPid, item.ownerStartTime)) return fail(tr("実行していたプロセスはすでに終了しています。「失敗にする」を使ってください", "The process that was running has already exited. Use \"Mark as failed\""));
      if (!item.executionId) return fail(tr("実行 ID がありません（古い形式です）。「失敗にする」を使ってください", "There is no execution ID (old format). Use \"Mark as failed\""));
      runner.requestTaskStop(item.goalId, item.name, item.executionId);
      return ok(tr("停止を要求しました。ワーカーが自ら停止し、最終状態を決めます", "Stop requested. The worker will stop itself and decide the final state"));
    }
    case "force_fail": {
      const item = find();
      if (item.kind !== "running") return fail(tr("実行中のタスクではありません", "This task is not running"));
      const storage = await load("features/tasks/list/taskRunForceFailStorage.js");
      const warnings = [];
      const handle = storage.createTaskRunForceFailStorage({ task: item, projectDir: cwd, onWarning: (m) => warnings.push(String(m)) });
      const finalization = await (handle ? handle.terminalize(FORCE_FAIL_MESSAGE) : undefined);
      const failer = new infra.TaskRunner(cwd, { onWarning: (m) => warnings.push(String(m)) });
      failer.forceFailRunningTask(item.name, { step: handle ? handle.currentStep : undefined, error: FORCE_FAIL_MESSAGE });
      const issues = finalization && finalization.issues ? finalization.issues : [];
      for (const issue of issues) warnings.push(tr("後処理に失敗しました: ", "Cleanup failed: ") + (issue && issue.message ? issue.message : String(issue)));
      return ok(tr("失敗にしました（ワーカーは止めていません）", "Marked as failed (the worker was not stopped)"), { output: warnings.join("\n") });
    }
    case "requeue_exceeded": {
      const item = find();
      if (item.kind !== "exceeded") return fail(tr("上限に到達したタスクではありません", "This task has not reached its limit"));
      const preflight = await load("features/tasks/execute/providerPreflight.js");
      await preflight.checkQueuedTaskProviders(cwd, item, {}, undefined);
      runner.requeueExceededTask(item.name);
      return ok(tr("待機に戻しました。止まった位置から再開します", "Returned to pending. It will resume from where it stopped"));
    }
    case "delete": {
      const item = find();
      const del = await load("features/tasks/list/taskDeleteActions.js");
      const done = del.deleteTaskResources(item);
      return done ? ok(tr("削除しました", "Deleted")) : fail(tr("ブランチの後片付けに失敗したため、削除していません", "Not deleted because branch cleanup failed"));
    }
    case "requeue_options": {
      const item = find();
      if (item.kind !== "failed") throw new Error(tr("選べるのは失敗したタスクだけです", "Only failed tasks can be selected"));
      const prep = await load("features/tasks/taskRetryPreparation.js");
      const preparation = prep.prepareFailedTaskRetry(item, cwd);
      const workflow = input.workflow || preparation.previousWorkflow || "default";
      const result = { workflow: workflow, previousWorkflow: preparation.previousWorkflow || null, failedStep: preparation.failedStep || null, options: [], defaultId: null, resumeFailureReason: null, error: null };
      try {
        const context = prep.buildFailedTaskRetryStartContext(preparation, cwd, workflow, true);
        result.options = context.startOptions.options.map((o) => ({ id: o.id, label: o.label, path: o.path, selectable: o.selectable, description: o.description || null }));
        result.defaultId = context.startOptions.defaultId || null;
        result.resumeFailureReason = context.startOptions.resumeFailureReason || null;
      } catch (error) {
        result.error = error && error.message ? error.message : String(error);
      }
      return result;
    }
    case "requeue": {
      const item = find();
      if (item.kind !== "failed") return fail(tr("失敗したタスクだけ再投入できます", "Only failed tasks can be requeued"));
      const prep = await load("features/tasks/taskRetryPreparation.js");
      const persistence = await load("features/tasks/taskRetryPersistence.js");
      const preparation = prep.prepareFailedTaskRetry(item, cwd);
      const workflow = input.workflow || preparation.previousWorkflow || "default";
      const context = prep.buildFailedTaskRetryStartContext(preparation, cwd, workflow, true);
      const chosen = context.startOptions.options.find((o) => o.id === input.startOptionId);
      if (!chosen || !chosen.selectable) return fail(tr("選んだ開始位置は使えません", "The chosen start position is not available"));
      const start = prep.resolveFailedTaskRetryStart(context, input.startOptionId);
      let note = persistence.appendRetryNote(item.data && item.data.retry_note, infra.buildAutoRequeueNote(Object.assign({}, preparation.failure, { step: preparation.failedStep })));
      if (input.note && input.note.trim()) note = persistence.appendRetryNote(note, input.note.trim());
      await persistence.persistFailedTaskRetry({
        task: item,
        projectDir: cwd,
        worktreePath: preparation.worktreePath,
        freshStart: preparation.freshStart,
        startStep: start.startStep,
        retryNote: note,
        resumePoint: start.resumePoint,
        workflow: context.workflowOverride,
        taskDir: undefined,
        sourceRunSlug: preparation.matchedRunSlug,
        restartPoint: start.restartPoint,
        sourceResumePoint: start.sourceResumePoint,
      });
      return ok(tr("待機に戻しました（", "Returned to pending (") + start.label + "）");
    }
    case "instruct": {
      const item = find();
      if (!["completed", "pr_failed"].includes(item.kind)) return fail(tr("追加指示を出せるのは、完了または PR 失敗のタスクです", "Follow-up instructions can only be given to completed or PR-failed tasks"));
      if (!item.worktreePath || !fs.existsSync(item.worktreePath)) return fail(tr("作業ツリーがありません", "No worktree"));
      const reused = await load("features/tasks/execute/reusedWorktree.js");
      reused.resolveReusedWorktreeExecution(cwd, reused.toReusedTaskInfo(item, { resumeMode: "instruct" }));
      const preflight = await load("features/tasks/execute/providerPreflight.js");
      const persistence = await load("features/tasks/taskRetryPersistence.js");
      const interactive = await load("features/interactive/index.js");
      await preflight.checkQueuedTaskProviders(cwd, item, {}, undefined, undefined, { workflow: undefined, worktreePath: item.worktreePath, resumeMode: "instruct" });
      const matched = item.runSlug || interactive.findRunForTask(item.worktreePath, item.content);
      const note = persistence.appendRetryNote(item.data && item.data.retry_note, input.instruction);
      runner.requeueTask(item.name, ["completed", "pr_failed"], {
        startStep: undefined,
        retryNote: note,
        resumePoint: undefined,
        workflow: undefined,
        taskDir: item.taskDir,
        sourceRunSlug: matched || undefined,
        restartPoint: undefined,
      });
      return ok(tr("追加指示を付けて待機に戻しました", "Returned to pending with a follow-up instruction"));
    }
    case "order_read": {
      const item = find();
      const dir = taskDirPath(item);
      const file = dir ? path.join(dir, "order.md") : null;
      if (file && fs.existsSync(file)) {
        return { text: fs.readFileSync(file, "utf8"), editable: item.kind === "pending", note: null };
      }
      const inline = (item.data && item.data.task) || item.content || null;
      return { text: inline, editable: false, note: file ? tr("order.md がありません（タスクの本文を表示しています）", "There is no order.md (showing the task text)") : tr("このタスクの指示は tasks.yaml に直接書かれています", "This task's instruction is written directly in tasks.yaml") };
    }
    case "order_write": {
      const item = find();
      if (item.kind !== "pending") return fail(tr("編集できるのは待機中のタスクだけです", "Only pending tasks can be edited"));
      const dir = taskDirPath(item);
      const file = dir ? path.join(dir, "order.md") : null;
      if (!file || !fs.existsSync(file)) return fail(tr("order.md がないタスクは編集できません", "Tasks without order.md cannot be edited"));
      fs.writeFileSync(file, input.text.endsWith("\n") ? input.text : input.text + "\n");
      return ok(tr("指示を保存しました", "Instruction saved"));
    }
    // The advisor's actions. Records change through TAKT's own store (its lock
    // and schema); a task that left pending in the meantime is refused.
    case "pending_update": {
      const workflowLoader = await load("infra/config/loaders/workflowLoader.js");
      if (input.workflow && !workflowLoader.loadWorkflowByIdentifier(input.workflow, cwd)) return fail(tr("ワークフローが見つかりません: ", "Workflow not found: ") + input.workflow);
      const record = runner.store.read().tasks.find((task) => task.name === input.name && task.status === "pending");
      if (!record) return fail(tr("待機中のタスクではなくなりました: ", "This is no longer a pending task: ") + input.name);
      let changedOrder = false;
      if (input.instruction && record.task_dir) {
        const dir = taskDirPath({ taskDir: record.task_dir });
        const file = path.join(dir, "order.md");
        fs.writeFileSync(file, input.instruction.endsWith("\n") ? input.instruction : input.instruction + "\n");
        changedOrder = true;
      }
      const inline = input.instruction && !record.task_dir && !record.content_file;
      if (input.instruction && !record.task_dir && record.content_file) return fail(tr("指示がファイル (content_file) にあるタスクは書き換えられません", "Tasks whose instruction is in a file (content_file) cannot be rewritten"));
      if (inline || input.workflow) {
        let found = false;
        runner.store.update((state) => ({
          tasks: state.tasks.map((task) => {
            if (task.name !== input.name || task.status !== "pending") return task;
            found = true;
            return Object.assign({}, task, inline ? { content: input.instruction } : {}, input.workflow ? { workflow: input.workflow } : {});
          }),
        }));
        if (!found) return fail(tr("待機中のタスクではなくなりました: ", "This is no longer a pending task: ") + input.name);
      }
      return ok(changedOrder || inline ? (input.workflow ? tr("指示とワークフローを更新しました", "Instruction and workflow updated") : tr("指示を更新しました", "Instruction updated")) : tr("ワークフローを更新しました", "Workflow updated"));
    }
    case "pending_split": {
      const workflowLoader = await load("infra/config/loaders/workflowLoader.js");
      const record = runner.store.read().tasks.find((task) => task.name === input.name && task.status === "pending");
      if (!record) return fail(tr("待機中のタスクではなくなりました: ", "This is no longer a pending task: ") + input.name);
      const workflow = input.workflow || record.workflow;
      if (workflow && !workflowLoader.loadWorkflowByIdentifier(workflow, cwd)) return fail(tr("ワークフローが見つかりません: ", "Workflow not found: ") + workflow);
      // Keep how the task runs; a fixed branch name cannot be shared, so it is dropped.
      const keep = {};
      for (const key of ["worktree", "base_branch", "auto_pr", "draft_pr", "issue", "runtime_assignment"]) {
        if (record[key] !== undefined) keep[key] = record[key];
      }
      if (workflow) keep.workflow = workflow;
      const created = [];
      for (const part of input.parts) {
        const options = Object.assign({}, keep, part.title ? { summary: part.title } : {});
        created.push(runner.addTask(part.instruction, options).name);
      }
      const original = runner.listAllTaskItems().find((item) => item.name === input.name && item.kind === "pending");
      const del = await load("features/tasks/list/taskDeleteActions.js");
      if (!original || !del.deleteTaskResources(original)) {
        return fail(tr("分けたタスク (", "The split tasks (") + created.join(", ") + tr(") は積みましたが、元のタスクを削除できませんでした。元のタスクは手動で削除してください", ") were queued, but the original task could not be deleted. Delete it manually"));
      }
      return ok(created.length + tr(" 件に分けて積み直しました: ", " tasks queued after splitting: ") + created.join(", "), { created: created });
    }
    case "pending_reorder": {
      // Pending tasks run in file order: move the named ones into the given
      // order, in the slots they already take. Everything else stays put.
      let moved = 0;
      runner.store.update((state) => {
        const wanted = input.order.filter((name) => state.tasks.some((task) => task.name === name && task.status === "pending"));
        const slots = [];
        state.tasks.forEach((task, index) => {
          if (task.status === "pending" && wanted.includes(task.name)) slots.push(index);
        });
        if (slots.length < 2) return undefined;
        const byName = new Map(state.tasks.map((task) => [task.name + "\u0000" + task.status, task]));
        const tasks = state.tasks.slice();
        slots.forEach((slot, position) => {
          tasks[slot] = byName.get(wanted[position] + "\u0000pending");
        });
        moved = slots.length;
        return { tasks: tasks };
      });
      return moved >= 2 ? ok(tr("実行順を並べ替えました", "Run order rearranged")) : fail(tr("並べ替える待機中のタスクがありません", "There are no pending tasks to rearrange"));
    }
    case "diff_files": {
      const item = find();
      const target = diffTarget(item);
      const range = target.baseRef + "..." + target.head;
      const numstat = parseNumstat(git(target.dir, ["diff", "--numstat", "--no-renames", range]));
      const files = git(target.dir, ["diff", "--name-status", "--no-renames", range]).split("\n").filter(Boolean).slice(0, 1000).map((line) => {
        const parts = line.split("\t");
        const file = parts.slice(1).join("\t");
        const stat = numstat.get(file) || { additions: null, deletions: null };
        return { path: file, status: parts[0].slice(0, 1), additions: stat.additions, deletions: stat.deletions };
      });
      let uncommitted = [];
      let note = null;
      if (target.worktreeOk) {
        const wtStat = parseNumstat(git(item.worktreePath, ["diff", "HEAD", "--numstat", "--no-renames"]));
        uncommitted = git(item.worktreePath, ["status", "--porcelain=v1", "-uall"]).split("\n").filter((l) => l.length > 3).slice(0, 500).map((line) => {
          const file = line.slice(3);
          const letter = line.slice(0, 2) === "??" ? "?" : (line[0] !== " " ? line[0] : line[1]);
          const stat = wtStat.get(file) || { additions: null, deletions: null };
          return { path: file, status: letter, additions: stat.additions, deletions: stat.deletions };
        });
      }
      if (files.length === 0 && uncommitted.length === 0) note = target.base + tr(" との差分はありません", " has no differences");
      return { base: target.base, branch: item.branch, source: target.source, files: files, uncommitted: uncommitted, note: note };
    }
    case "diff_file": {
      const item = find();
      const target = diffTarget(item);
      const LIMIT = 400000;
      let patch;
      if (input.uncommitted) {
        if (!target.worktreeOk) throw new Error(tr("作業ツリーがありません", "No worktree"));
        const untracked = git(item.worktreePath, ["ls-files", "--others", "--exclude-standard", "--", input.path]).trim() !== "";
        patch = untracked
          ? gitOut(item.worktreePath, ["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", input.path])
          : gitOut(item.worktreePath, ["diff", "HEAD", "--no-color", "--no-ext-diff", "--", input.path]);
      } else {
        patch = gitOut(target.dir, ["diff", "--no-color", "--no-ext-diff", "--no-renames", target.baseRef + "..." + target.head, "--", input.path]);
      }
      return { patch: patch.slice(0, LIMIT), truncated: patch.length > LIMIT };
    }
    case "pr_preview": {
      const item = find();
      (await load("infra/git/index.js")).initGitProvider(cwd);
      const draft = await prDraft(item);
      const empty = { supported: false, reason: null, branch: item.branch || null, base: null, title: "", body: "", files: [], existingPrUrl: null, draft: null };
      if (!draft.supported) return Object.assign(empty, draft);
      let existing = item.prUrl || null;
      if (!existing && item.kind === "pr_failed") {
        try {
          const found = (await load("infra/git/index.js")).getGitProvider().findExistingPr(item.branch, cwd);
          existing = found ? found.url : null;
        } catch (error) {
          existing = null;
        }
      }
      return Object.assign(empty, draft, { existingPrUrl: existing, draft: item.data && typeof item.data.draft_pr === "boolean" ? item.data.draft_pr : null });
    }
    case "create_pr": {
      const item = find();
      const gitModule = await load("infra/git/index.js");
      gitModule.initGitProvider(cwd);
      const draft = await prDraft(item);
      if (!draft.supported) return fail(draft.reason);
      await infra.stageAndCommit(item.worktreePath, "takt: " + item.name, infra.resolveAutoCommitOptions(cwd));
      infra.publishTaskBranch(item.worktreePath, cwd, item.branch);
      const provider = gitModule.getGitProvider();
      const existing = item.kind === "pr_failed" ? provider.findExistingPr(item.branch, cwd) : undefined;
      const created = existing
        ? { success: true, url: existing.url }
        : gitModule.createPullRequestSafely(provider, { branch: item.branch, title: draft.title, body: draft.body, base: draft.base, draft: item.data ? item.data.draft_pr : undefined }, cwd);
      if (!created.success) return fail(tr("PR の作成に失敗しました: ", "Failed to create the PR: ") + created.error);
      if (item.kind === "pr_failed") {
        try {
          runner.completePublishedTask(item.name, created.url);
        } catch (error) {
          return ok(tr("PR は公開済みですが、タスクの状態を保存できませんでした。もう一度「PR を作成」を実行すると保存し直せます: ", "The PR is published but the task state could not be saved. Run \"Create PR\" again to save it: ") + (error && error.message ? error.message : String(error)), { url: created.url });
        }
      }
      return ok(existing ? tr("既存の PR を使います", "Using the existing PR") : tr("PR を作りました", "PR created"), { url: created.url });
    }
    case "pull": {
      const item = find();
      const pull = await load("features/tasks/list/taskPullAction.js");
      if (!item.worktreePath || !fs.existsSync(item.worktreePath)) return fail(tr("作業ツリーがありません", "No worktree"));
      const done = pull.pullFromRemote(cwd, item);
      return done ? ok(tr("リモートから pull して push しました", "Pulled from the remote and pushed")) : fail(tr("pull に失敗しました。出力を確認してください（分岐している場合は「ルートから取り込む」を使ってください）", "Pull failed. Check the output (if the branches have diverged, use \"Sync from root\")"));
    }
    default:
      throw new Error("unknown op " + input.op);
  }
}

try {
  emit(await run(), 0);
} catch (error) {
  const text = error && error.code === "ERR_MODULE_NOT_FOUND"
    ? tr("このバージョンの TAKT では使えません（内部モジュールが見つかりません）: ", "Not available in this version of TAKT (internal module not found): ") + (error.message || "").split("\n")[0]
    : (error && error.message ? error.message : String(error));
  emit({ __error: text }, 1);
}
`;

export interface BridgeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Parse the last result line of a bridge run (from a job log or captured output). */
export function parseBridgeOutput(output: string): { value: unknown | null; rest: string } {
  const lines = output.split("\n");
  let value: unknown | null = null;
  const rest: string[] = [];
  for (const line of lines) {
    if (line.startsWith(RESULT_MARK)) {
      try {
        value = JSON.parse(line.slice(RESULT_MARK.length));
      } catch {
        // A damaged line is treated as no result.
      }
    } else if (!line.startsWith("[bb-plugin-takt]")) {
      rest.push(line);
    }
  }
  return { value, rest: rest.join("\n").trim() };
}

export function bridgeEnv(root: string, cwd: string, op: string, input: Record<string, unknown>): Record<string, string> {
  return { BB_TAKT_ROOT: root, BB_TAKT_INPUT: JSON.stringify({ ...input, op, cwd, uiLang: lang() }) };
}

/**
 * Run one bridge operation. Resolves with the operation's value and any other
 * output; rejects with a readable message when TAKT refuses or is unavailable.
 */
export async function runBridge<T>(
  _context: HostContext,
  cwd: string,
  op: string,
  input: Record<string, unknown>,
  options: BridgeOptions = {},
): Promise<{ value: T; output: string }> {
  const root = findTaktRoot();
  if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt was not found (check your PATH)"));
  const result = await runCommand("node", ["--input-type=module", "-e", BRIDGE_SOURCE], {
    cwd,
    ...(options.signal ? { signal: options.signal } : {}),
    env: bridgeEnv(root, cwd, op, input),
    timeoutMs: options.timeoutMs ?? 120_000,
  });
  const { value, rest } = parseBridgeOutput(result.output);
  if (value === null) {
    throw new Error(tr("TAKT の内部 API を呼べませんでした（TAKT の更新で変わった可能性があります）", "Could not call TAKT's internal API (it may have changed in a TAKT update)") + (rest ? `: ${rest.split("\n").slice(-3).join(" / ")}` : ""));
  }
  const error = (value as { __error?: unknown }).__error;
  if (typeof error === "string") throw new Error(error);
  return { value: value as T, output: rest };
}

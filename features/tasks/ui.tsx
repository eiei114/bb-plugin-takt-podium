// The Tasks tab: runner, new task, task list. The detail (actions, run view) is in detail.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { tr } from "../../lib/i18n";
import type { RunnerStatus } from "../../contract";
import {
  callAllPages, callTakt, EmptyState, ErrorLine, errorText, firstLine, formatTime, LoadingState, Section, Select, StatusBadge, STATUS_LABEL, str, Textarea, useAction, WRAP_TEXT_CLASS,
  type Json, type Rpc, useCachedState } from "../../lib/ui";
import { WorkflowPicker } from "../workflows/ui";
import { CleanupPanel, TaktErrorWithFix } from "./cleanup";
import { AdvisorCard, AdvisorPanel, readAutoAdvise, RunGuardPrompt, runGuardFor, storeAutoAdvise, useAdvisor, type RunGuard } from "../advisor/ui";
import { TaskDetail } from "./detail";
import type { TaskBranch } from "./contract";
import type { TaskItem } from "./types";

export type { TaskItem } from "./types";

// ---------------------------------------------------------------------------
// Runner (`takt run` / `takt watch`)

export function RunnerBar({ rpc, projectId, refreshKey, guard }: { rpc: Rpc; projectId: string; refreshKey: number; guard?: RunGuard }) {
  // The last status shown for this project, while it is asked again (switching tabs remounts this).
  const [status, setStatus] = useCachedState<RunnerStatus>(`runner:${projectId}`);
  const [known, setKnown] = useState(status !== null);
  const [confirming, setConfirming] = useState<"run" | "watch" | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [ignoreExceed, setIgnoreExceed] = useState(false);
  const { busy, error, run } = useAction();

  const refresh = useCallback(() => {
    rpc.call("runner_status", { projectId }).then(
      (next) => {
        setStatus(next);
        setKnown(true);
      },
      () => {
        setStatus(null);
        setKnown(true);
      },
    );
  }, [rpc, projectId, setStatus]);
  useEffect(() => {
    refresh();
  }, [refresh, refreshKey]);
  // Poll while this runner runs, and while someone else holds TAKT's lock (to offer run / watch once it is free).
  const watching = status?.running === true || status?.lock != null;
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(refresh, status?.running ? 3000 : 5000);
    return () => clearInterval(timer);
  }, [watching, status?.running, refresh]);

  // One start at a time, however fast the button is pressed.
  const starting = useRef(false);
  const start = (mode: "run" | "watch") => {
    if (starting.current) return;
    starting.current = true;
    void run(mode, async () => {
      setStatus(await rpc.call("runner_start", { projectId, mode, ...(mode === "run" && ignoreExceed ? { ignoreExceed: true } : {}) }));
      setShowLog(true);
    }).finally(() => {
      starting.current = false;
      refresh();
    });
  };
  const stop = () => run("stop", async () => setStatus(await rpc.call("runner_stop", { projectId })));
  // Pending tasks the manager has not reviewed (or advice not yet applied): ask first.
  const request = (mode: "run" | "watch") => {
    if (guard && (guard.unreviewed > 0 || guard.open > 0 || guard.running)) setConfirming(mode);
    else void start(mode);
  };

  const lockHolder = status?.lock ? { daemon: tr("TAKT の daemon（worker）", "TAKT daemon (worker)"), run: tr("別の takt run", "Another takt run"), watch: tr("別の takt watch", "Another takt watch"), other: tr("別の TAKT のプロセス", "Another TAKT process") }[status.lock.holder] : null;
  const lastError = status && !status.running && status.exitCode !== null && status.exitCode !== 0 ? ([...status.tail].reverse().find((line) => /\[ERROR\]|Error/.test(line)) ?? null) : null;
  const label = !known
    ? tr("takt run / watch の状態を確認中…", "Checking takt run / watch…")
    : status?.running
    ? tr(`takt ${status.mode} 実行中（pid ${status.pid}、${formatTime(status.startedAt)} から）`, `takt ${status.mode} running (pid ${status.pid}, since ${formatTime(status.startedAt)})`)
    : status?.lock
      ? tr(`${lockHolder}がこのプロジェクトのタスクを実行中（PID ${status.lock.pid}）`, `${lockHolder} is running tasks for this project (PID ${status.lock.pid})`)
      : status?.mode
        ? tr(`前回の takt ${status.mode} は終了${status.exitCode === null ? "" : `（終了コード ${status.exitCode}）`}`, `Last takt ${status.mode} finished${status.exitCode === null ? "" : ` (exit code ${status.exitCode})`}`)
        : tr("takt run / watch は実行されていません", "takt run / watch is not running");
  const busyElsewhere = !status?.running && status?.lock != null;

  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name={status?.running || busyElsewhere ? "Spinner" : "Pause"} className={cn("size-4 shrink-0 text-muted-foreground", (status?.running || busyElsewhere) && "animate-spin text-primary")} />
        <span className={cn(WRAP_TEXT_CLASS, "text-sm")}>{label}</span>
        {!known ? null : status?.running ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={stop}>
            <Icon name="Square" className="size-3.5" />
            {tr("停止", "Stop")}
          </Button>
        ) : busyElsewhere ? (
          <span className="text-[11px] text-muted-foreground">{tr("終わると run / watch を始められます", "You can start run / watch once it finishes")}</span>
        ) : (
          <>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title={tr("takt run --ignore-exceed: ワークフローの max_steps を無視して続けます", "takt run --ignore-exceed: ignore the workflow's max_steps and keep going")}>
              <Checkbox checked={ignoreExceed} onCheckedChange={(checked) => setIgnoreExceed(checked === true)} />
              {tr("ステップ上限を無視", "Ignore step limit")}
            </label>
            <Button size="sm" disabled={busy !== null} onClick={() => request("run")}>
              <Icon name="Play" className="size-3.5" />
              takt run
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => request("watch")}>
              <Icon name="Eye" className="size-3.5" />
              takt watch
            </Button>
          </>
        )}
        {status && status.tail.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => setShowLog((value) => !value)}>
            {showLog ? tr("ログを隠す", "Hide log") : tr("ログ", "Log")}
          </Button>
        ) : null}
      </div>
      {confirming && guard && !status?.running ? (
        <RunGuardPrompt
          guard={guard}
          onRun={() => {
            const mode = confirming;
            setConfirming(null);
            void start(mode);
          }}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
      {busyElsewhere && status?.lock?.holder === "daemon" ? (
        <p className="mt-1 text-[11px] text-muted-foreground">{tr("ゴールのタスクは TAKT の daemon が実行します。TAKT は1つのプロジェクトで run / watch を1つしか動かせないため、その間は watch を始められません（始める必要もありません）。", "A goal's tasks are run by the TAKT daemon. TAKT can only run one run / watch per project, so you cannot start watch meanwhile (and do not need to).")}</p>
      ) : null}
      {lastError && !busyElsewhere ? <p className="mt-1 break-words text-[11px] text-destructive">{lastError}</p> : null}
      <ErrorLine error={error} />
      {showLog && status ? (
        <pre className="mt-2 max-h-56 overflow-auto rounded bg-muted p-2 text-[11px] leading-relaxed">{status.tail.join("\n")}</pre>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// New task

type IssueMode = "none" | "existing" | "create";

export function NewTaskForm({
  rpc,
  projectId,
  onDone,
  initialWorkflow,
  onEnqueued,
}: {
  rpc: Rpc;
  projectId: string;
  onDone: () => void;
  initialWorkflow?: string;
  /** Called with the new task's name when "Optimize after queuing" is on. */
  onEnqueued?: (name: string) => void;
}) {
  const [task, setTask] = useState("");
  const [autoAdvise, setAutoAdvise] = useState(readAutoAdvise);
  const [workflow, setWorkflow] = useState(initialWorkflow ?? "default");
  const [worktree, setWorktree] = useState(true);
  const [autoPr, setAutoPr] = useState(false);
  const [draftPr, setDraftPr] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [baseBranch, setBaseBranch] = useState("");
  const [branch, setBranch] = useState("");
  const [issueMode, setIssueMode] = useState<IssueMode>("none");
  const [issueNumber, setIssueNumber] = useState("");
  const [issueTitle, setIssueTitle] = useState("");
  const [issueLabels, setIssueLabels] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (task.trim() === "") return;
    const number = Number.parseInt(issueNumber, 10);
    if (issueMode === "existing" && !(number > 0)) {
      setError(tr("Issue 番号を入力してください", "Enter an issue number"));
      return;
    }
    const labels = issueLabels.split(",").map((label) => label.trim()).filter((label) => label !== "");
    const context: Json = {
      ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
      ...(branch.trim() ? { branch: branch.trim() } : {}),
    };
    void run("enqueue", async () => {
      const result = await callTakt<Json>(rpc, projectId, "takt_enqueue_task", {
        task: task.trim(),
        workflow,
        worktree,
        autoPr,
        ...(autoPr ? { draftPr } : {}),
        ...(issueMode === "existing" ? { issue: { number } } : {}),
        ...(issueMode === "create"
          ? { issue: { create: true, ...(issueTitle.trim() ? { title: issueTitle.trim() } : {}), ...(labels.length > 0 ? { labels } : {}) } }
          : {}),
        ...(Object.keys(context).length > 0 ? { taskContext: context } : {}),
      });
      setTask("");
      const name = str(result.taskName ?? result.name ?? "");
      const issue = result.issueNumber !== undefined ? tr(`（Issue #${str(result.issueNumber)}）`, ` (Issue #${str(result.issueNumber)})`) : "";
      const advising = autoAdvise && onEnqueued && name !== "";
      setNotice(tr(`タスクを積みました: ${name}${issue}${advising ? "。続けてマネージャーの観点で見直します" : ""}`, `Task queued: ${name}${issue}${advising ? ". Reviewing it from the Manager's point of view next." : ""}`).trim());
      if (advising) onEnqueued(name);
      onDone();
    });
  };

  return (
    <form onSubmit={submit} className="rounded-lg border border-border bg-card p-3">
      <Textarea
        value={task}
        onChange={(event) => setTask(event.target.value)}
        placeholder={tr("タスクの指示（例: README に使い方を追記する）", "Task instructions (e.g. add usage to the README)")}
        rows={3}
        aria-label={tr("タスクの指示", "Task instructions")}
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-1.5">
          {tr("ワークフロー", "Workflow")}
          <WorkflowPicker rpc={rpc} projectId={projectId} value={workflow} onChange={setWorkflow} />
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={worktree} onCheckedChange={(checked) => setWorktree(checked === true)} />
          {tr("worktree で隔離", "Isolate in a worktree")}
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={autoPr} onCheckedChange={(checked) => setAutoPr(checked === true)} />
          {tr("PR を作成", "Create a PR")}
        </label>
        {autoPr ? (
          <label className="flex items-center gap-1.5">
            <Checkbox checked={draftPr} onCheckedChange={(checked) => setDraftPr(checked === true)} />
            Draft
          </label>
        ) : null}
        {onEnqueued ? (
          <label className="flex items-center gap-1.5" title={tr("積んだあと、TAKT のマネージャーの観点で指示書・ワークフローを見直して推奨を出します（適用するまでタスクは変わりません）", "After queuing, reviews the instructions and workflow from the TAKT Manager's point of view and gives recommendations (the task does not change until you apply them)")}>
            <Checkbox
              checked={autoAdvise}
              onCheckedChange={(checked) => {
                setAutoAdvise(checked === true);
                storeAutoAdvise(checked === true);
              }}
            />
            {tr("積んだら最適化", "Optimize after queuing")}
          </label>
        ) : null}
        <button type="button" className="text-xs text-primary hover:underline" aria-expanded={showMore} onClick={() => setShowMore((value) => !value)}>
          {showMore ? tr("詳細を隠す", "Hide details") : tr("ブランチ・Issue", "Branch / Issue")}
        </button>
        <Button type="submit" size="sm" className="ml-auto" disabled={busy !== null || task.trim() === ""}>
          <Icon name="Plus" className="size-3.5" />
          {tr("タスクに積む", "Queue task")}
        </Button>
      </div>
      {showMore ? (
        <div className="mt-3 grid grid-cols-1 gap-2 border-t border-border pt-3 text-sm sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{tr("ベースブランチ（空欄なら既定）", "Base branch (default if empty)")}</span>
            <Input value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} placeholder="main" aria-label={tr("ベースブランチ", "Base branch")} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{tr("ブランチ名（空欄なら TAKT が決定）", "Branch name (TAKT decides if empty)")}</span>
            <Input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="takt/my-change" aria-label={tr("ブランチ名", "Branch name")} />
          </label>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <span className="text-xs text-muted-foreground">Issue</span>
            <Select
              value={issueMode}
              onChange={(value) => setIssueMode(value as IssueMode)}
              label={tr("Issue との紐づけ", "Link to an issue")}
              options={[
                { value: "none", label: tr("紐づけない", "Do not link") },
                { value: "existing", label: tr("既存の Issue", "Existing issue") },
                { value: "create", label: tr("新しく作成", "Create new") },
              ]}
            />
            {issueMode === "existing" ? (
              <Input className="w-28" inputMode="numeric" value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} placeholder={tr("番号", "Number")} aria-label={tr("Issue 番号", "Issue number")} />
            ) : null}
            {issueMode === "create" ? (
              <>
                <Input className="min-w-40 flex-1" value={issueTitle} onChange={(event) => setIssueTitle(event.target.value)} placeholder={tr("タイトル（空欄なら自動）", "Title (automatic if empty)")} aria-label={tr("Issue のタイトル", "Issue title")} />
                <Input className="min-w-32 flex-1" value={issueLabels} onChange={(event) => setIssueLabels(event.target.value)} placeholder={tr("ラベル（カンマ区切り）", "Labels (comma-separated)")} aria-label={tr("Issue のラベル", "Issue labels")} />
              </>
            ) : null}
          </div>
          {issueMode === "create" ? <p className="text-xs text-muted-foreground sm:col-span-2">{tr("積むときに GitHub に Issue を作成します（gh を使います）。", "An issue is created on GitHub when the task is queued (uses gh).")}</p> : null}
        </div>
      ) : null}
      <ErrorLine error={error} />
      {notice ? <p className="mt-2 text-sm text-muted-foreground">{notice}</p> : null}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Tasks tab

export const STATUS_ORDER = ["running", "pending", "failed", "exceeded", "pr_failed", "completed"];

/** Add what `takt list --format json` knows (branch, worktree, PR, failure…) to takt-mcp's entry. */
function withBranchInfo(task: TaskItem, extra: TaskBranch[]): TaskItem {
  const info = extra.find((candidate) => candidate.name === task.name && candidate.kind === task.status) ?? extra.find((candidate) => candidate.name === task.name);
  if (!info) return task;
  return {
    ...task,
    ...(info.branch ? { branch: info.branch } : {}),
    ...(info.worktreePath ? { worktreePath: info.worktreePath } : {}),
    ...(info.failure ? { failure: info.failure } : {}),
    ...(info.prUrl ? { prUrl: info.prUrl } : {}),
    ...(info.issueNumber !== null ? { issueNumber: info.issueNumber } : {}),
    ...(info.baseBranch ? { baseBranch: info.baseBranch } : {}),
    ...(info.worktree !== null ? { worktree: info.worktree } : {}),
    ...(info.exceededMaxSteps !== null ? { exceededMaxSteps: info.exceededMaxSteps } : {}),
    ...(info.exceededCurrentIteration !== null ? { exceededCurrentIteration: info.exceededCurrentIteration } : {}),
    ...(task.workflow === undefined && info.workflow ? { workflow: info.workflow } : {}),
  };
}

export function TasksTab({
  rpc,
  projectId,
  refreshKey,
  onChat,
  newTaskWorkflow, cleanupKey}: {
  rpc: Rpc;
  projectId: string;
  refreshKey: number;
  onChat: (prompt: string, title: string) => void;
  /** Open the new-task form with this workflow (from the Workflows tab). */
  newTaskWorkflow?: string | null;
  /** Changes when cleanup is asked for from elsewhere (Overview → a project's cleanup). */
  cleanupKey?: number;
}) {
  const [tasks, setTasks] = useCachedState<TaskItem[]>(`tasks:${projectId}`);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  // Cleanup: archived names are hidden here only (TAKT keeps them); delete goes through TAKT.
  // Until they are known the list waits, so archived tasks do not show and then vanish.
  const [archivedIds, setArchivedIds] = useCachedState<string[]>(`archived:tasks:${projectId}`);
  const archived = useMemo(() => new Set(archivedIds ?? []), [archivedIds]);
  const [showArchived, setShowArchived] = useState(false);
  const [cleaning, setCleaning] = useState(cleanupKey !== undefined && cleanupKey > 0);
  useEffect(() => {
    if (cleanupKey) setCleaning(true);
  }, [cleanupKey]);
  useEffect(() => {
    rpc.call("archive_get", { scope: `tasks:${projectId}` }).then(
      (result) => setArchivedIds(result.ids),
      () => setArchivedIds((current) => current ?? []),
    );
  }, [rpc, projectId, setArchivedIds]);
  // Only the newest answer sets the list (quick successive changes can answer out of order).
  const archiveSeq = useRef(0);
  const setArchive = useCallback(
    async (names: string[], value: boolean) => {
      if (names.length === 0) return;
      const mine = ++archiveSeq.current;
      const result = await rpc.call("archive_set", { scope: `tasks:${projectId}`, ids: names, archived: value });
      if (mine === archiveSeq.current) setArchivedIds(result.ids);
    },
    [rpc, projectId, setArchivedIds],
  );
  const [showForm, setShowForm] = useState(Boolean(newTaskWorkflow));
  useEffect(() => {
    if (newTaskWorkflow) setShowForm(true);
  }, [newTaskWorkflow]);
  const generation = useRef(0);
  const advisor = useAdvisor(rpc, projectId, refreshKey);

  const load = useCallback(() => {
    // takt-mcp has the run state and answers fast: show it first. `takt list`
    // starts a CLI and adds each task's branch, worktree, PR and failure after.
    const current = ++generation.current;
    callAllPages<TaskItem>(rpc, projectId, "takt_list_tasks", "tasks").then(
      (items) => {
        if (current !== generation.current) return;
        setTasks((previous) => items.map((task) => {
          const known = previous?.find((candidate) => candidate.name === task.name && candidate.status === task.status);
          // Keep branch details from the last load until the fresh ones arrive.
          return known ? { ...task, ...pickBranchFields(known) } : task;
        }));
        setError(null);
        // .takt may have just been created by the first task; watching is idempotent.
        void rpc.call("watch", { projectId }).catch(() => undefined);
        rpc.call("task_branches", { projectId }).then(
          (extra) => {
            if (current !== generation.current) return;
            setTasks((latest) => (latest ? latest.map((task) => withBranchInfo(task, extra.tasks)) : latest));
          },
          () => undefined,
        );
      },
      (cause) => {
        if (current === generation.current) setError(errorText(cause));
      },
    );
  }, [rpc, projectId]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const task of tasks ?? []) result[task.status] = (result[task.status] ?? 0) + 1;
    return result;
  }, [tasks]);

  const summaries = useMemo(() => new Map((tasks ?? []).map((task) => [task.name, firstLine(task.summary)])), [tasks]);
  const advice = useMemo(() => new Map(advisor.open.map((task) => [task.name, task])), [advisor.open]);
  const reviewing = useMemo(
    () => new Set(advisor.state?.running ? (advisor.state.result?.tasks ?? []).filter((task) => task.status !== "done" && task.status !== "error").map((task) => task.name) : []),
    [advisor.state],
  );
  const optimizeAll = useCallback(() => {
    void advisor.start(null);
  }, [advisor]);

  const visible = useMemo(() => {
    const list = (tasks ?? []).filter((task) => (filter === "all" || task.status === filter) && (showArchived || task.status === "running" || !archived.has(task.name)));
    return list.sort((left, right) => {
      const order = STATUS_ORDER.indexOf(left.status) - STATUS_ORDER.indexOf(right.status);
      if (order !== 0) return order;
      return str(right.startedAt ?? right.createdAt).localeCompare(str(left.startedAt ?? left.createdAt));
    });
  }, [tasks, filter, archived, showArchived]);
  const archivedCount = (tasks ?? []).filter((task) => archived.has(task.name)).length;

  return (
    <>
      <RunnerBar rpc={rpc} projectId={projectId} refreshKey={refreshKey} guard={runGuardFor(advisor, optimizeAll)} />
      <AdvisorPanel rpc={rpc} projectId={projectId} advisor={advisor} summaries={summaries} onChanged={load} />
      <Section
        title={tr("タスク", "Tasks")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={filter}
              onChange={setFilter}
              label={tr("状態で絞り込む", "Filter by status")}
              options={[
                { value: "all", label: tr(`すべて（${tasks?.length ?? 0}）`, `All (${tasks?.length ?? 0})`) },
                ...STATUS_ORDER.filter((status) => counts[status]).map((status) => ({ value: status, label: `${STATUS_LABEL[status] ?? status} (${counts[status]})` })),
              ]}
            />
            {archivedCount > 0 ? (
              <Button size="sm" variant={showArchived ? "secondary" : "ghost"} onClick={() => setShowArchived((value) => !value)}>
                <Icon name="Archive" className="size-3.5" />
                {showArchived ? tr(`アーカイブ済み（${archivedCount}）を隠す`, `Hide archived (${archivedCount})`) : tr(`アーカイブ済み（${archivedCount}）を表示`, `Show archived (${archivedCount})`)}
              </Button>
            ) : null}
            <Button size="sm" variant={cleaning ? "secondary" : "outline"} onClick={() => setCleaning((value) => !value)}>
              <Icon name="Trash2" className="size-3.5" />
              {tr("片付け", "Clean up")}
            </Button>
            <Button size="sm" variant={showForm ? "secondary" : "default"} onClick={() => setShowForm((value) => !value)}>
              <Icon name="Plus" className="size-3.5" />
              {tr("新しいタスク", "New task")}
            </Button>
          </div>
        }
      >
        {cleaning ? <CleanupPanel rpc={rpc} projectId={projectId} archived={archived} onArchive={setArchive} onDeleted={load} onClose={() => setCleaning(false)} /> : null}
        {showForm ? (
          <div className="mb-3">
            <NewTaskForm
              key={newTaskWorkflow ?? "default"}
              rpc={rpc}
              projectId={projectId}
              onDone={load}
              onEnqueued={(name) => void advisor.start([name])}
              {...(newTaskWorkflow ? { initialWorkflow: newTaskWorkflow } : {})}
            />
          </div>
        ) : null}
        <TaktErrorWithFix rpc={rpc} projectId={projectId} error={error} what={tr("タスク一覧の読み込み", "loading the task list")} />
        {tasks === null || archivedIds === null ? (
          error ? null : <LoadingState />
        ) : visible.length === 0 ? (
          <EmptyState>{tr("タスクはありません。「新しいタスク」から積むか、TAKT と話して作成できます。", "No tasks. Queue one with \"New task\" or create one by talking to TAKT.")}</EmptyState>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            {visible.map((task) => {
              const key = `${task.name}\0${task.runSlug ?? ""}`;
              const isOpen = open === key;
              return (
                <li key={key} className="border-b border-border last:border-b-0">
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : key)}
                    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-left text-sm hover:bg-muted/50 max-md:pointer-coarse:py-2.5"
                    aria-expanded={isOpen}
                  >
                    <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
                    <StatusBadge status={task.status} />
                    <span className={cn("min-w-[min(100%,10rem)] flex-1 truncate", archived.has(task.name) && "opacity-60")}>
                      <span className="font-medium">{firstLine(task.summary) || task.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{task.name}</span>
                    </span>
                    {archived.has(task.name) ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                        title={tr("アーカイブから戻す", "Restore from archive")}
                        onClick={(event) => {
                          event.stopPropagation();
                          void setArchive([task.name], false);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.stopPropagation();
                            void setArchive([task.name], false);
                          }
                        }}
                      >
                        {tr("アーカイブ済み · 戻す", "Archived · Restore")}
                      </span>
                    ) : null}
                    {task.status === "pending" && advice.has(task.name) ? (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">{tr("推奨あり", "Recommendation")}</span>
                    ) : task.status === "pending" && reviewing.has(task.name) ? (
                      <span className="shrink-0 text-[11px] text-muted-foreground">{tr("見直し中…", "Reviewing…")}</span>
                    ) : null}
                    {task.prUrl ? <Icon name="GitPullRequest" className="size-3.5 shrink-0 text-primary" /> : null}
                    {task.status === "running" && task.currentStep ? (
                      <span className="hidden shrink-0 text-xs text-primary sm:inline">{task.currentStep}</span>
                    ) : null}
                    <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">{task.workflow}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatTime(task.startedAt ?? task.createdAt)}</span>
                  </button>
                  {isOpen && task.status === "pending" && advice.has(task.name) ? (
                    <div className="px-3 pt-2">
                      <AdvisorCard
                        rpc={rpc}
                        projectId={projectId}
                        task={advice.get(task.name)!}
                        summary={summaries.get(task.name) ?? ""}
                        onChanged={() => {
                          advisor.refresh();
                          load();
                        }}
                      />
                    </div>
                  ) : null}
                  {isOpen ? <TaskDetail rpc={rpc} projectId={projectId} task={task} onChat={onChat} onChanged={load} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}

function pickBranchFields(task: TaskItem): Partial<TaskItem> {
  const { branch, worktreePath, failure, prUrl, issueNumber, baseBranch, worktree, exceededMaxSteps, exceededCurrentIteration } = task;
  return { branch, worktreePath, failure, prUrl, issueNumber, baseBranch, worktree, exceededMaxSteps, exceededCurrentIteration };
}

// The Tasks tab: runner, new task, task list. The detail (actions, run view) is in detail.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { RunnerStatus } from "../../contract";
import {
  callAllPages, callTakt, EmptyState, ErrorLine, errorText, firstLine, formatTime, Section, Select, StatusBadge, STATUS_LABEL, str, Textarea, useAction,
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
  const [status, setStatus] = useState<RunnerStatus | null>(null);
  const [confirming, setConfirming] = useState<"run" | "watch" | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [ignoreExceed, setIgnoreExceed] = useState(false);
  const { busy, error, run } = useAction();

  const refresh = useCallback(() => {
    rpc.call("runner_status", { projectId }).then(setStatus, () => setStatus(null));
  }, [rpc, projectId]);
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

  const lockHolder = status?.lock ? { daemon: "TAKT の daemon（worker）", run: "別の takt run", watch: "別の takt watch", other: "別の TAKT のプロセス" }[status.lock.holder] : null;
  const lastError = status && !status.running && status.exitCode !== null && status.exitCode !== 0 ? ([...status.tail].reverse().find((line) => /\[ERROR\]|Error/.test(line)) ?? null) : null;
  const label = status?.running
    ? `takt ${status.mode} 実行中（pid ${status.pid}、${formatTime(status.startedAt)} から）`
    : status?.lock
      ? `${lockHolder}がこのプロジェクトのタスクを実行中（PID ${status.lock.pid}）`
      : status?.mode
        ? `前回の takt ${status.mode} は終了${status.exitCode === null ? "" : `（終了コード ${status.exitCode}）`}`
        : "takt run / watch は実行されていません";
  const busyElsewhere = !status?.running && status?.lock != null;

  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name={status?.running || busyElsewhere ? "Spinner" : "Pause"} className={cn("size-4 text-muted-foreground", (status?.running || busyElsewhere) && "animate-spin text-primary")} />
        <span className="min-w-0 flex-1 text-sm">{label}</span>
        {status?.running ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={stop}>
            <Icon name="Square" className="size-3.5" />
            停止
          </Button>
        ) : busyElsewhere ? (
          <span className="text-[11px] text-muted-foreground">終わると run / watch を始められます</span>
        ) : (
          <>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title="takt run --ignore-exceed: ワークフローの max_steps を無視して続けます">
              <Checkbox checked={ignoreExceed} onCheckedChange={(checked) => setIgnoreExceed(checked === true)} />
              ステップ上限を無視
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
            ログ{showLog ? "を隠す" : ""}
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
        <p className="mt-1 text-[11px] text-muted-foreground">ゴールのタスクは TAKT の daemon が実行します。TAKT は1つのプロジェクトで run / watch を1つしか動かせないため、その間は watch を始められません（始める必要もありません）。</p>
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
  /** Called with the new task's name when "積んだら最適化" is on. */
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
      setError("Issue 番号を入力してください");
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
      const issue = result.issueNumber !== undefined ? `（Issue #${str(result.issueNumber)}）` : "";
      const advising = autoAdvise && onEnqueued && name !== "";
      setNotice(`タスクを積みました: ${name}${issue}${advising ? "。続けてマネージャーの観点で見直します" : ""}`.trim());
      if (advising) onEnqueued(name);
      onDone();
    });
  };

  return (
    <form onSubmit={submit} className="rounded-lg border border-border bg-card p-3">
      <Textarea
        value={task}
        onChange={(event) => setTask(event.target.value)}
        placeholder="タスクの指示（例: README に使い方を追記する）"
        rows={3}
        aria-label="タスクの指示"
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-1.5">
          ワークフロー
          <WorkflowPicker rpc={rpc} projectId={projectId} value={workflow} onChange={setWorkflow} />
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={worktree} onCheckedChange={(checked) => setWorktree(checked === true)} />
          worktree で隔離
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={autoPr} onCheckedChange={(checked) => setAutoPr(checked === true)} />
          PR を作成
        </label>
        {autoPr ? (
          <label className="flex items-center gap-1.5">
            <Checkbox checked={draftPr} onCheckedChange={(checked) => setDraftPr(checked === true)} />
            Draft
          </label>
        ) : null}
        {onEnqueued ? (
          <label className="flex items-center gap-1.5" title="積んだあと、TAKT のマネージャーの観点で指示書・ワークフローを見直して推奨を出します（適用するまでタスクは変わりません）">
            <Checkbox
              checked={autoAdvise}
              onCheckedChange={(checked) => {
                setAutoAdvise(checked === true);
                storeAutoAdvise(checked === true);
              }}
            />
            積んだら最適化
          </label>
        ) : null}
        <button type="button" className="text-xs text-primary hover:underline" aria-expanded={showMore} onClick={() => setShowMore((value) => !value)}>
          {showMore ? "詳細を隠す" : "ブランチ・Issue"}
        </button>
        <Button type="submit" size="sm" className="ml-auto" disabled={busy !== null || task.trim() === ""}>
          <Icon name="Plus" className="size-3.5" />
          タスクに積む
        </Button>
      </div>
      {showMore ? (
        <div className="mt-3 grid gap-2 border-t border-border pt-3 text-sm sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">ベースブランチ（空欄なら既定）</span>
            <Input value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} placeholder="main" aria-label="ベースブランチ" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">ブランチ名（空欄なら TAKT が決定）</span>
            <Input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="takt/my-change" aria-label="ブランチ名" />
          </label>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <span className="text-xs text-muted-foreground">Issue</span>
            <Select
              value={issueMode}
              onChange={(value) => setIssueMode(value as IssueMode)}
              label="Issue との紐づけ"
              options={[
                { value: "none", label: "紐づけない" },
                { value: "existing", label: "既存の Issue" },
                { value: "create", label: "新しく作成" },
              ]}
            />
            {issueMode === "existing" ? (
              <Input className="w-28" inputMode="numeric" value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} placeholder="番号" aria-label="Issue 番号" />
            ) : null}
            {issueMode === "create" ? (
              <>
                <Input className="min-w-40 flex-1" value={issueTitle} onChange={(event) => setIssueTitle(event.target.value)} placeholder="タイトル（空欄なら自動）" aria-label="Issue のタイトル" />
                <Input className="min-w-32 flex-1" value={issueLabels} onChange={(event) => setIssueLabels(event.target.value)} placeholder="ラベル（カンマ区切り）" aria-label="Issue のラベル" />
              </>
            ) : null}
          </div>
          {issueMode === "create" ? <p className="text-xs text-muted-foreground sm:col-span-2">積むときに GitHub に Issue を作成します（gh を使います）。</p> : null}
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
  /** Changes when 片付け is asked for from elsewhere (全体 → a project's 片付け). */
  cleanupKey?: number;
}) {
  const [tasks, setTasks] = useCachedState<TaskItem[]>(`tasks:${projectId}`);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  // 片付け: archived names are hidden here only (TAKT keeps them); delete goes through TAKT.
  const [archived, setArchived] = useState<Set<string>>(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [cleaning, setCleaning] = useState(cleanupKey !== undefined && cleanupKey > 0);
  useEffect(() => {
    if (cleanupKey) setCleaning(true);
  }, [cleanupKey]);
  useEffect(() => {
    rpc.call("archive_get", { scope: `tasks:${projectId}` }).then((result) => setArchived(new Set(result.ids)), () => undefined);
  }, [rpc, projectId]);
  // Only the newest answer sets the list (quick successive changes can answer out of order).
  const archiveSeq = useRef(0);
  const setArchive = useCallback(
    async (names: string[], value: boolean) => {
      if (names.length === 0) return;
      const mine = ++archiveSeq.current;
      const result = await rpc.call("archive_set", { scope: `tasks:${projectId}`, ids: names, archived: value });
      if (mine === archiveSeq.current) setArchived(new Set(result.ids));
    },
    [rpc, projectId],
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
        title="タスク"
        actions={
          <div className="flex items-center gap-2">
            <Select
              value={filter}
              onChange={setFilter}
              label="状態で絞り込む"
              options={[
                { value: "all", label: `すべて（${tasks?.length ?? 0}）` },
                ...STATUS_ORDER.filter((status) => counts[status]).map((status) => ({ value: status, label: `${STATUS_LABEL[status] ?? status}（${counts[status]}）` })),
              ]}
            />
            {archivedCount > 0 ? (
              <Button size="sm" variant={showArchived ? "secondary" : "ghost"} onClick={() => setShowArchived((value) => !value)}>
                <Icon name="Archive" className="size-3.5" />
                アーカイブ済み（{archivedCount}）{showArchived ? "を隠す" : "を表示"}
              </Button>
            ) : null}
            <Button size="sm" variant={cleaning ? "secondary" : "outline"} onClick={() => setCleaning((value) => !value)}>
              <Icon name="Trash2" className="size-3.5" />
              片付け
            </Button>
            <Button size="sm" variant={showForm ? "secondary" : "default"} onClick={() => setShowForm((value) => !value)}>
              <Icon name="Plus" className="size-3.5" />
              新しいタスク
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
        <TaktErrorWithFix rpc={rpc} projectId={projectId} error={error} what="タスク一覧の読み込み" />
        {tasks === null ? (
          <EmptyState>読み込み中…</EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState>タスクはありません。「新しいタスク」から積むか、TAKT と話して作成できます。</EmptyState>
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
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50"
                    aria-expanded={isOpen}
                  >
                    <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
                    <StatusBadge status={task.status} />
                    <span className={cn("min-w-0 flex-1 truncate", archived.has(task.name) && "opacity-60")}>
                      <span className="font-medium">{firstLine(task.summary) || task.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{task.name}</span>
                    </span>
                    {archived.has(task.name) ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                        title="アーカイブから戻す"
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
                        アーカイブ済み · 戻す
                      </span>
                    ) : null}
                    {task.status === "pending" && advice.has(task.name) ? (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">推奨あり</span>
                    ) : task.status === "pending" && reviewing.has(task.name) ? (
                      <span className="shrink-0 text-[11px] text-muted-foreground">見直し中…</span>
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

// The task detail: what the run did, and the actions valid for the task's status,
// grouped by what they do.
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { callTakt, ErrorLine, errorText, firstLine, formatTime, LoadingState, readText, str, STATUS_LABEL, useAction, useCachedState, type Json, type Rpc } from "../../lib/ui";
import { LiveRunPanel, RunUsage } from "../live/ui";
import { AttachButton, AttachmentList, useAttachments, withAttachments } from "../../lib/attach-ui";
import type { JobAction, TaskJob, TaskResult } from "./contract";
import { DiffPanel, EditOrderPanel, InstructPanel, PrPanel, RequeuePanel } from "./panels";
import { ActionGroup, ConfirmBar, PanelFrame, ProviderSelect, readRunText, ResultNote, TextViewer, useThreadProvider } from "./parts";
import type { TaskItem, TaskKindName } from "./types";
import { FixWithAI } from "../director/fix-ui";
import { tr } from "../../lib/i18n";

type Panel = "requeue" | "instruct" | "edit" | "diff" | "pr";

interface PendingConfirm {
  message: string;
  label: string;
  destructive: boolean;
  run: () => void;
}

const jobTitles = (): Record<string, string> => ({
  try: tr("試験マージ", "Trial merge"),
  merge: tr("マージして後片付け", "Merge and clean up"),
  sync: tr("ルートから取り込み", "Sync from root"),
  create_pr: tr("PR を作成", "Create PR"),
  pull: tr("リモートから pull", "Pull from remote"),
});

const MAX_INSTRUCTIONS = 20;

function ActionButton({ icon, children, onClick, disabled, variant = "outline" }: { icon: string; children: ReactNode; onClick: () => void; disabled?: boolean; variant?: "outline" | "default" | "destructive" }) {
  return (
    <Button size="sm" variant={variant} disabled={disabled} onClick={onClick}>
      <Icon name={icon} className="size-3.5" />
      {children}
    </Button>
  );
}

export function TaskDetail({
  rpc,
  projectId,
  task,
  onChat,
  onChanged,
}: {
  rpc: Rpc;
  projectId: string;
  task: TaskItem;
  onChat: (prompt: string, title: string) => void;
  /** Ask the list to reload after something changed. */
  onChanged: () => void;
}) {
  const navigate = useBbNavigate();
  // The run and job as last shown, while they are asked again (opening a task again, switching tabs).
  const [run, setRun] = useCachedState<Json>(task.runSlug ? `run:${projectId}:${task.runSlug}` : null);
  const [viewer, setViewer] = useState<{ title: string; text: string; markdown: boolean } | null>(null);
  const [tell, setTell] = useState("");
  // Images and videos for /tell go into the running task's clone.
  const tellFiles = useAttachments(rpc, projectId, task.worktreePath);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [result, setResult] = useState<TaskResult | null>(null);
  const [job, setJob] = useCachedState<TaskJob>(`job:${projectId}:${task.name}`);
  const [showJob, setShowJob] = useState(false);
  const [provider, setProvider] = useThreadProvider();
  // Shared with the requeue / instruct / edit panels: one action on this task at a time.
  const action = useAction(`task:${projectId}:${task.name}`);
  const jobWasRunning = useRef(false);
  // The run slug currently shown; a slow answer for another task's run is dropped.
  const latestSlug = useRef(task.runSlug);
  latestSlug.current = task.runSlug;
  const latestName = useRef(task.name);
  latestName.current = task.name;

  const kind = task.status as TaskKindName;
  const hasBranch = Boolean(task.branch);
  const canDiff = hasBranch && kind !== "running" && kind !== "pending";
  const canBranchOps = hasBranch && (kind === "completed" || kind === "pr_failed");
  const canPr = hasBranch && Boolean(task.worktreePath) && task.mergeTask !== true && (kind === "completed" || kind === "failed" || kind === "pr_failed");
  const canInstruct = Boolean(task.worktreePath) && (kind === "completed" || kind === "pr_failed");
  const canThread = kind !== "pending";

  // -- run ------------------------------------------------------------------
  const loadRun = useCallback(() => {
    if (!task.runSlug) return;
    const slug = task.runSlug;
    callTakt<Json>(rpc, projectId, "takt_get_run", { runSlug: slug, limit: 50 }).then(
      (next) => {
        if (latestSlug.current === slug) setRun(next);
      },
      (cause) => action.setError(errorText(cause)),
    );
    // action.setError is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, projectId, task.runSlug]);
  useEffect(() => {
    loadRun();
  }, [loadRun, task.status, task.currentStep]);

  // -- action job (try / merge / sync / create PR / pull) ---------------------
  const refreshJob = useCallback(() => {
    const name = task.name;
    rpc.call("task_job_status", { projectId, name }).then((next) => {
      if (latestName.current === name) setJob(next);
    }, () => undefined);
  }, [rpc, projectId, task.name]);
  useEffect(() => {
    if (kind === "pending" || kind === "running") return;
    let live = true;
    rpc.call("task_job_status", { projectId, name: task.name }).then(
      (status) => {
        if (!live) return;
        setJob(status);
        if (status.running) setShowJob(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [rpc, projectId, task.name, kind]);
  useEffect(() => {
    if (!job?.running) return;
    const timer = setInterval(refreshJob, 2000);
    return () => clearInterval(timer);
  }, [job?.running, refreshJob]);
  useEffect(() => {
    if (jobWasRunning.current && job && !job.running) onChanged();
    jobWasRunning.current = job?.running === true;
  }, [job, onChanged]);

  const startJob = (jobAction: JobAction) =>
    action.run(jobAction, async () => {
      setShowJob(true);
      setResult(null);
      setPanel(null);
      setJob(await rpc.call("task_job_start", { projectId, name: task.name, kind, action: jobAction, ...(task.branch ? { branch: task.branch } : {}) }));
    });
  const stopJob = () => action.run("job-stop", async () => setJob(await rpc.call("task_job_stop", { projectId, name: task.name })));

  // -- direct actions -------------------------------------------------------
  const askConfirm = (next: PendingConfirm) => {
    setConfirm(next);
    setPanel(null);
  };
  const runTaskAction = (name: "stop" | "force_fail" | "requeue_exceeded" | "delete") =>
    action.run(name, async () => {
      setViewer(null);
      setResult(await rpc.call("task_action", { projectId, name: task.name, kind, action: name }));
      onChanged();
    });
  const finished = (next: TaskResult) => {
    setResult(next);
    setPanel(null);
    onChanged();
  };

  const sendTell = (event: FormEvent) => {
    event.preventDefault();
    const content = withAttachments(tell, tellFiles.ready);
    if (!task.runSlug || content === "" || tellFiles.uploading) return;
    void action.run("tell", async () => {
      await callTakt(rpc, projectId, "takt_tell_run", { runSlug: task.runSlug, content });
      setTell("");
      tellFiles.clear();
      setResult({ ok: true, message: tr("追加指示を送りました。次のステップで反映されます。", "Extra instruction sent. It will take effect at the next step."), url: null, output: "" });
    });
  };

  // -- viewers --------------------------------------------------------------
  const show = (title: string, text: string, markdown: boolean) => {
    setPanel(null);
    setViewer({ title, text, markdown });
  };
  const openReport = (report: string) =>
    action.run("report", async () => show(report.split("/").at(-1) ?? report, await readText(rpc, projectId, { runSlug: task.runSlug, view: "report", report }), true));
  const openLog = (stepIndex?: number) =>
    action.run("log", async () =>
      show(
        stepIndex === undefined ? tr("ログ", "Log") : tr(`ログ（step ${stepIndex}）`, `Log (step ${stepIndex})`),
        await readText(rpc, projectId, { runSlug: task.runSlug, view: "log", ...(stepIndex === undefined ? {} : { stepIndex }) }, 16),
        false,
      ),
    );
  const openInstruction = () =>
    action.run("instruction", async () => {
      if (task.runSlug) {
        show(tr("指示書（この実行のタスク文）", "Instructions (this run's task text)"), await readRunText(rpc, projectId, { runSlug: task.runSlug, view: "task" }, "task"), true);
        return;
      }
      const order = await rpc.call("order_read", { projectId, name: task.name, kind });
      show(tr("指示書", "Instructions"), order.text ?? tr("（指示が見つかりません）", "(Instructions not found)"), true);
    });
  const openInstructions = () =>
    action.run("instructions", async () => {
      const list = await callTakt<Json>(rpc, projectId, "takt_get_run", { runSlug: task.runSlug, view: "instructions", limit: 50 });
      const entries = ((list.instructions as Json[] | undefined) ?? []).slice(0, MAX_INSTRUCTIONS);
      if (entries.length === 0) {
        show(tr("追加指示の履歴", "Extra instruction history"), tr("追加指示はまだありません。", "No extra instructions yet."), false);
        return;
      }
      const parts: string[] = [];
      for (const entry of entries) {
        const text = await readRunText(rpc, projectId, { runSlug: task.runSlug, view: "instructions", instructionId: entry.instructionId }, "instruction", 8);
        parts.push(`### #${str(entry.instructionId)} · ${formatTime(entry.issuedAt)} · ${str(entry.state)}\n\n${text}`);
      }
      const omitted = Number(list.totalCount ?? entries.length) - entries.length;
      show(tr("追加指示の履歴", "Extra instruction history"), parts.join("\n\n---\n\n") + (omitted > 0 ? tr(`\n\n…ほか ${omitted} 件`, `\n\n… and ${omitted} more`) : ""), true);
    });
  const openTrace = () =>
    action.run("trace", async () => {
      const trace = await rpc.call("run_trace", { projectId, runSlug: task.runSlug!, ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}) });
      show(trace.truncated ? tr("trace.md（末尾のみ）", "trace.md (tail only)") : "trace.md", trace.text ?? tr("trace.md はまだありません。", "No trace.md yet."), true);
    });

  // -- bb threads -----------------------------------------------------------
  const contextLines = () => [
    tr(`TAKT タスク「${firstLine(task.summary) || task.name}」（${task.name}）`, `TAKT task "${firstLine(task.summary) || task.name}" (${task.name})`),
    tr(`状態: ${STATUS_LABEL[task.status] ?? task.status}${task.workflow ? ` / ワークフロー: ${task.workflow}` : ""}`, `Status: ${STATUS_LABEL[task.status] ?? task.status}${task.workflow ? ` / Workflow: ${task.workflow}` : ""}`),
    ...(task.branch ? [tr(`ブランチ: ${task.branch}`, `Branch: ${task.branch}`)] : []),
    ...(task.failure ? ["", tr("失敗の理由:", "Failure reason:"), task.failure] : []),
  ];
  const openThread = (prompt: string, title: string) =>
    action.run("thread", async () => {
      const { threadId } = await rpc.call("open_chat", {
        projectId,
        prompt,
        title,
        providerId: provider,
        ...(task.worktreePath ? { cwd: task.worktreePath } : {}),
      });
      navigate.toThread(threadId);
    });
  const openWorktreeThread = () =>
    openThread(
      [
        ...contextLines(),
        "",
        task.worktreePath ? tr("このタスクの作業ツリーを開きました。ここで続きの作業を手伝ってください。", "I opened this task's worktree. Please help me continue the work here.") : tr("このタスクは専用の作業ツリーがないため、プロジェクトのチェックアウトで開きました。", "This task has no dedicated worktree, so I opened the project checkout instead."),
        ...(task.summary ? ["", tr("元の指示:", "Original instruction:"), task.summary.slice(0, 3000)] : []),
      ].join("\n"),
      `${task.name}`,
    );
  const thinkInstruction = () =>
    action.run("think", async () => {
      let order = task.summary ?? "";
      try {
        order = (await rpc.call("order_read", { projectId, name: task.name, kind })).text ?? order;
      } catch {
        // The summary is enough context.
      }
      const prompt = [
        ...contextLines(),
        "",
        tr("このタスクをもう一度実行するための「追加指示」を一緒に考えてください。", "Please help me write an \"extra instruction\" for running this task again."),
        tr("作業ツリーの内容と実行結果を読んで確認し、ファイルは変更しないでください。", "Read the worktree contents and the run results to check them, and do not modify any files."),
        tr("最後に、タスクへそのまま貼れる追加指示の本文だけをコードブロックで出してください。", "At the end, output only the text of the extra instruction in a code block, ready to paste into the task as is."),
        ...(order ? ["", tr("元の指示:", "Original instruction:"), order.slice(0, 4000)] : []),
      ].join("\n");
      const { threadId } = await rpc.call("open_chat", {
        projectId,
        prompt,
        title: tr(`追加指示: ${task.name}`, `Extra instruction: ${task.name}`),
        providerId: provider,
        ...(task.worktreePath ? { cwd: task.worktreePath } : {}),
      });
      navigate.toThread(threadId);
    });

  // -- render ---------------------------------------------------------------
  const steps = (run?.stepLogs as Json[] | undefined) ?? [];
  const reports = ((run?.reports as Json[] | undefined) ?? []).map((report) => str(report.filename)).filter(Boolean);
  const stepPath = ((run?.currentStepPath as Json[] | undefined) ?? []).map((entry) => `${str(entry.workflow)} › ${str(entry.step)}`);
  const busy = action.busy !== null || job?.running === true;
  const jobTitle = job?.action ? (jobTitles()[job.action] ?? job.action) : "";
  const jobFinishedResult = job && !job.running ? (job.result ?? (job.exitCode === null ? null : { ok: job.exitCode === 0, message: job.exitCode === 0 ? tr(`${jobTitle}が完了しました`, `${jobTitle} completed`) : tr(`${jobTitle}は終了コード ${job.exitCode} で終了しました`, `${jobTitle} exited with code ${job.exitCode}`), url: null, output: "" })) : null;
  const hasViews = Boolean(task.runSlug) || kind === "pending" || Boolean(task.branch);

  return (
    <div className="border-t border-border bg-muted/30 px-3 py-3 text-sm">
      {task.summary ? (
        <div className="mb-3 max-h-40 overflow-auto rounded border border-border bg-background p-2">
          <Markdown content={task.summary} />
        </div>
      ) : null}

      {task.failure ? (
        <div className="mb-3 rounded border border-destructive/40 bg-destructive/10 p-2">
          <div className="mb-1 flex items-center gap-2 text-xs font-medium text-destructive">
            {tr("失敗の理由", "Failure reason")}
            <FixWithAI
              rpc={rpc}
              projectId={projectId}
              cwd={task.worktreePath ?? null}
              title={tr(`TAKT のタスク ${task.name} が失敗した`, `TAKT task ${task.name} failed`)}
              problem={[tr(`タスク: ${task.name}（状態: ${task.status}）`, `Task: ${task.name} (status: ${task.status})`), task.worktreePath ? `worktree: ${task.worktreePath}` : null, "", tr("失敗の理由:", "Failure reason:"), task.failure, "", tr("TAKT で再実行できる状態に戻すのが目的です。タスクの指示そのものを書き換える前には確認してください。", "The goal is to get it back into a state where TAKT can run it again. Check with me before rewriting the task's instruction itself.")].filter((line) => line !== null).join("\n")}
            />
          </div>
          <pre className="whitespace-pre-wrap break-words text-[11px]">{task.failure}</pre>
        </div>
      ) : null}
      {kind === "exceeded" && task.exceededMaxSteps !== undefined ? (
        <p className="mb-2 text-xs text-muted-foreground">
          {tr(`ステップ上限に到達しました（${task.exceededCurrentIteration ?? "?"}/${task.exceededMaxSteps}）。続きから再投入できます。`, `Step limit reached (${task.exceededCurrentIteration ?? "?"}/${task.exceededMaxSteps}). You can requeue from where it stopped.`)}
        </p>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {task.branch ? <span>{tr("ブランチ: ", "Branch: ")}{task.branch}</span> : null}
        {task.worktreePath ? (
          <span className="min-w-0 truncate" title={task.worktreePath}>
            {tr("作業ツリー: ", "Worktree: ")}{task.worktreePath}
          </span>
        ) : null}
        {task.issueNumber !== undefined ? <span>Issue #{task.issueNumber}</span> : null}
        {task.prUrl ? (
          <a href={task.prUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
            <Icon name="GitPullRequest" className="size-3" />
            {tr("PR を開く", "Open PR")}
          </a>
        ) : null}
      </div>

      {run ? (
        <div className="mb-3">
          <div className="mb-1 text-xs text-muted-foreground">
            run {str(run.runSlug)} · {str(run.workflow)} · {str(run.status)}
            {run.phase !== undefined ? ` · phase ${str(run.phase)}` : ""}
          </div>
          {stepPath.length > 0 && task.status === "running" ? <div className="mb-2 text-xs">{tr("現在: ", "Current: ")}{stepPath.join(" › ")}</div> : null}
          {steps.length > 0 ? (
            <ol className="space-y-1">
              {steps.map((step) => (
                <li key={str(step.index)} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Icon
                    name={step.status === "done" ? "CircleCheck" : step.status === "error" || step.status === "failed" ? "CircleX" : "Circle"}
                    className={cn("size-3.5 shrink-0", step.status === "done" ? "text-primary" : step.status === "error" || step.status === "failed" ? "text-destructive" : "text-muted-foreground")}
                  />
                  <span className="min-w-0 break-all font-medium">{str(step.step)}</span>
                  <span className="min-w-0 break-all text-xs text-muted-foreground">{str(step.persona)}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatTime(step.timestamp)}</span>
                  <button type="button" className="shrink-0 whitespace-nowrap text-xs text-primary hover:underline max-md:pointer-coarse:px-1 max-md:pointer-coarse:py-1" onClick={() => void openLog(Number(step.index))}>
                    {tr("ログ", "Log")}
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">{tr("まだ完了したステップはありません。", "No steps completed yet.")}</p>
          )}
          {reports.length > 0 ? (
            <div className="mt-3">
              <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("レポート", "Reports")}</div>
              <div className="flex flex-wrap gap-1.5">
                {reports.map((report) => (
                  <button
                    key={report}
                    type="button"
                    title={report}
                    onClick={() => void openReport(report)}
                    className="rounded border border-border bg-background px-2 py-0.5 text-xs hover:bg-muted"
                  >
                    {report.split("/").at(-1)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : task.runSlug ? (
        <LoadingState inline className="mb-3">{tr("実行の記録を読み込み中…", "Loading run records…")}</LoadingState>
      ) : kind === "pending" ? (
        <p className="mb-3 text-xs text-muted-foreground">{tr("まだ実行されていません。", "Not run yet.")}</p>
      ) : null}

      {task.status === "running" && task.runSlug ? <LiveRunPanel rpc={rpc} projectId={projectId} runSlug={task.runSlug} /> : null}
      {task.runSlug ? <RunUsage rpc={rpc} projectId={projectId} runSlug={task.runSlug} /> : null}

      {/* ---- actions, grouped by what they do ---- */}
      <div className="mt-3 border-t border-border pt-3">
        {kind === "running" ? (
          <ActionGroup label={tr("実行中のタスク", "Running task")} hint={tr("停止はワーカー自身が行います", "The worker stops itself")}>
            <ActionButton
              icon="Square"
              disabled={busy}
              onClick={() =>
                askConfirm({
                  message: tr(`「${task.name}」の停止を要求します。ワーカーが自ら停止し、最終状態を決めます。`, `Request to stop "${task.name}". The worker will stop itself and decide the final state.`),
                  label: tr("停止を要求", "Request stop"),
                  destructive: false,
                  run: () => void runTaskAction("stop"),
                })
              }
            >
              {tr("停止を要求", "Request stop")}
            </ActionButton>
            <ActionButton
              icon="AlertTriangle"
              disabled={busy}
              onClick={() =>
                askConfirm({
                  message: tr(`応答しなくなった実行中のタスク「${task.name}」を失敗扱いにします。ワーカーは停止しません。動いている場合は、先に停止を要求してください。`, `Mark the unresponsive running task "${task.name}" as failed. This does not stop the worker. If it is still running, request a stop first.`),
                  label: tr("失敗にする", "Mark as failed"),
                  destructive: true,
                  run: () => void runTaskAction("force_fail"),
                })
              }
            >
              {tr("失敗にする", "Mark as failed")}
            </ActionButton>
          </ActionGroup>
        ) : null}

        {kind === "pending" ? (
          <ActionGroup label={tr("待機中のタスク", "Pending task")}>
            <ActionButton icon="Edit" disabled={busy} onClick={() => { setViewer(null); setConfirm(null); setPanel("edit"); }}>
              {tr("指示を編集", "Edit instructions")}
            </ActionButton>
          </ActionGroup>
        ) : null}

        {kind === "failed" || kind === "exceeded" || canInstruct ? (
          <ActionGroup label={tr("再実行", "Rerun")} hint={tr("待機に戻すだけです。実行は takt run で", "This only puts it back to pending. Run it with takt run")}>
            {kind === "failed" ? (
              <>
                <ActionButton icon="RotateCcw" disabled={busy} onClick={() => { setViewer(null); setConfirm(null); setPanel("requeue"); }}>
                  {tr("開始位置を選んで再投入", "Requeue from a chosen step")}
                </ActionButton>
                <ActionButton icon="Edit" disabled={busy} onClick={() => onChat(`/retry ${task.name}`, tr(`指示書を修正して再投入: ${task.name}`, `Fix instructions and requeue: ${task.name}`))}>
                  {tr("TAKT と指示を修正して再投入", "Fix instructions with TAKT and requeue")}
                </ActionButton>
              </>
            ) : null}
            {kind === "exceeded" ? (
              <ActionButton icon="RotateCcw" disabled={busy} onClick={() => void runTaskAction("requeue_exceeded")}>
                {tr("続きから再投入", "Requeue from where it stopped")}
              </ActionButton>
            ) : null}
            {canInstruct ? (
              <ActionButton icon="MessageSquare" disabled={busy} onClick={() => { setViewer(null); setConfirm(null); setPanel("instruct"); }}>
                {tr("追加指示を付けて再実行", "Rerun with extra instruction")}
              </ActionButton>
            ) : null}
          </ActionGroup>
        ) : null}

        {canDiff || canBranchOps ? (
          <ActionGroup label={tr("ブランチ", "Branch")} hint={canBranchOps ? tr("マージとルート取り込みは、プロジェクトのチェックアウトを変更します", "Merge and sync from root change the project checkout") : undefined}>
            {canDiff ? (
              <ActionButton icon="FileDiff" disabled={busy} onClick={() => { setViewer(null); setConfirm(null); setPanel("diff"); }}>
                {tr("差分", "Diff")}
              </ActionButton>
            ) : null}
            {canBranchOps ? (
              <>
                <ActionButton
                  icon="GitMerge"
                  disabled={busy}
                  onClick={() =>
                    askConfirm({
                      message: tr(`${task.branch} をスカッシュマージします。変更はコミットせず、ステージするだけです（プロジェクトのチェックアウトが変わります）。`, `Squash-merge ${task.branch}. Changes are staged, not committed (the project checkout will change).`),
                      label: tr("試験マージ", "Trial merge"),
                      destructive: false,
                      run: () => void startJob("try"),
                    })
                  }
                >
                  {tr("試しマージ", "Trial merge")}
                </ActionButton>
                <ActionButton
                  icon="ArrowReloadHorizontal"
                  disabled={busy}
                  onClick={() =>
                    askConfirm({
                      message: tr(`ルートの HEAD を ${task.branch} へマージします。競合は AI が解決します（AI を使うため、利用料がかかります）。`, `Merge the root HEAD into ${task.branch}. The AI resolves conflicts (this uses AI, so usage fees apply).`),
                      label: tr("取り込む（AI を使う）", "Sync (uses AI)"),
                      destructive: false,
                      run: () => void startJob("sync"),
                    })
                  }
                >
                  {tr("ルートから取り込む（AI）", "Sync from root (AI)")}
                </ActionButton>
                {task.worktreePath ? (
                  <ActionButton
                    icon="ArrowReloadHorizontal"
                    disabled={busy}
                    onClick={() =>
                      askConfirm({
                        message: tr(`リモートの origin から ${task.branch} を fast-forward で pull し、push し直します。`, `Pull ${task.branch} from the remote origin with fast-forward, then push again.`),
                        label: tr("pull する", "Pull"),
                        destructive: false,
                        run: () => void startJob("pull"),
                      })
                    }
                  >
                    {tr("リモートから pull", "Pull from remote")}
                  </ActionButton>
                ) : null}
                <ActionButton
                  icon="Check"
                  disabled={busy}
                  onClick={() =>
                    askConfirm({
                      message: tr(`${task.branch} をスカッシュマージし、ブランチを削除します。`, `Squash-merge ${task.branch} and delete the branch.`),
                      label: tr("マージする", "Merge"),
                      destructive: true,
                      run: () => void startJob("merge"),
                    })
                  }
                >
                  {tr("マージして片付け", "Merge and tidy up")}
                </ActionButton>
              </>
            ) : null}
          </ActionGroup>
        ) : null}

        {canPr ? (
          <ActionGroup label={tr("公開", "Publish")}>
            <ActionButton icon="GitPullRequest" disabled={busy} onClick={() => { setViewer(null); setConfirm(null); setPanel("pr"); }}>
              {tr("PR を作成", "Create PR")}
            </ActionButton>
          </ActionGroup>
        ) : null}

        {hasViews ? (
          <ActionGroup label={tr("確認", "Review")}>
            <ActionButton icon="FileText" disabled={action.busy !== null} onClick={() => void openInstruction()}>
              {tr("指示書", "Instructions")}
            </ActionButton>
            {task.runSlug ? (
              <>
                <ActionButton icon="MessageSquare" disabled={action.busy !== null} onClick={() => void openInstructions()}>
                  {tr("追加指示の履歴", "Extra instruction history")}
                </ActionButton>
                <ActionButton icon="Workflow" disabled={action.busy !== null} onClick={() => void openTrace()}>
                  trace.md
                </ActionButton>
                <ActionButton icon="Terminal" disabled={action.busy !== null} onClick={() => void openLog()}>
                  {tr("最新のログ", "Latest log")}
                </ActionButton>
              </>
            ) : null}
          </ActionGroup>
        ) : null}

        {canThread ? (
          <ActionGroup label={tr("bb で開く", "Open in bb")} hint={task.worktreePath ? tr("このタスクの作業ツリーで新しいスレッドを開きます", "Opens a new thread in this task's worktree") : tr("作業ツリーがないため、プロジェクトのチェックアウトで開きます", "No worktree, so it opens in the project checkout")}>
            <ProviderSelect value={provider} onChange={setProvider} />
            <ActionButton icon="ExternalLink" disabled={action.busy !== null} onClick={() => void openWorktreeThread()}>
              {tr("bb スレッドで開く", "Open in bb thread")}
            </ActionButton>
          </ActionGroup>
        ) : null}

        {kind !== "running" ? (
          <ActionGroup label={tr("削除", "Delete")}>
            <ActionButton
              icon="Trash2"
              disabled={busy}
              onClick={() =>
                askConfirm({
                  message: task.branch
                    ? tr(`タスク「${task.name}」を削除します。ブランチ ${task.branch} と作業ツリーも消え、作業ツリーの未コミットの変更は失われます。`, `Delete task "${task.name}". The branch ${task.branch} and the worktree are also removed, and uncommitted changes in the worktree are lost.`)
                    : tr(`タスク「${task.name}」を削除します。`, `Delete task "${task.name}".`),
                  label: tr("削除する", "Delete"),
                  destructive: true,
                  run: () => void runTaskAction("delete"),
                })
              }
            >
              {task.branch ? tr("ブランチごと削除", "Delete with branch") : tr("タスクを削除", "Delete task")}
            </ActionButton>
          </ActionGroup>
        ) : null}
      </div>

      {task.status === "running" && task.runSlug ? (
        <form onSubmit={sendTell} className="mt-3" {...tellFiles.zone}>
          <div className="flex gap-2">
            <Input value={tell} onChange={(event) => setTell(event.target.value)} placeholder={tr("実行中のタスクへの追加指示（/tell）。画像・動画は貼り付け・ドロップでも", "Extra instruction for the running task (/tell). You can also paste or drop images and videos")} aria-label={tr("追加指示", "Extra instruction")} />
            <AttachButton state={tellFiles} label={false} />
            <Button type="submit" size="sm" disabled={action.busy !== null || (tell.trim() === "" && tellFiles.ready.length === 0) || tellFiles.uploading}>
              {tr("送る", "Send")}
            </Button>
          </div>
          <AttachmentList state={tellFiles} />
        </form>
      ) : null}

      {confirm ? (
        <ConfirmBar
          message={confirm.message}
          confirmLabel={confirm.label}
          destructive={confirm.destructive}
          busy={action.busy !== null}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const next = confirm;
            setConfirm(null);
            next.run();
          }}
        />
      ) : null}

      {panel === "requeue" ? <RequeuePanel rpc={rpc} projectId={projectId} task={task} onDone={finished} onClose={() => setPanel(null)} /> : null}
      {panel === "instruct" ? (
        <InstructPanel rpc={rpc} projectId={projectId} task={task} onDone={finished} onClose={() => setPanel(null)} onThink={() => void thinkInstruction()} />
      ) : null}
      {panel === "edit" ? <EditOrderPanel rpc={rpc} projectId={projectId} task={task} onDone={finished} onClose={() => setPanel(null)} /> : null}
      {panel === "diff" ? <DiffPanel rpc={rpc} projectId={projectId} task={task} onClose={() => setPanel(null)} /> : null}
      {panel === "pr" ? <PrPanel rpc={rpc} projectId={projectId} task={task} busy={busy} onCreate={() => void startJob("create_pr")} onClose={() => setPanel(null)} /> : null}

      <ErrorLine error={action.error} />
      {action.busy ? <p className="mt-2 text-xs text-muted-foreground">{tr("処理中…", "Working…")}</p> : null}
      <ResultNote result={result} />

      {job && job.action && !showJob && !job.running ? (
        <button type="button" className="mt-3 text-xs text-primary hover:underline" onClick={() => setShowJob(true)}>
          {tr(`前回の操作（${jobTitle}）の出力を見る`, `View output of the last operation (${jobTitle})`)}
        </button>
      ) : null}
      {job && job.action && showJob ? (
        <PanelFrame title={`${jobTitle}${job.running ? tr("（実行中）", " (running)") : ""}`} onClose={() => setShowJob(false)}>
          {job.running ? (
            <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              <Icon name="Spinner" className="size-3.5 animate-spin text-primary" />
              <span className="flex-1">{(job.action === "sync" ? tr("AI が競合を解決することがあります。", "The AI may resolve conflicts. ") : tr("実行中です。", "Running. ")) + tr("ページを閉じても続きます。", "It continues even if you close the page.")}</span>
              <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={() => void stopJob()}>
                {tr("中断", "Stop")}
              </Button>
            </div>
          ) : null}
          {jobFinishedResult ? <ResultNote result={{ ...jobFinishedResult, output: "" }} /> : null}
          {job.output.trim() !== "" ? <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-[11px]">{job.output}</pre> : null}
        </PanelFrame>
      ) : null}
      {viewer ? <TextViewer title={viewer.title} text={viewer.text} markdown={viewer.markdown} onClose={() => setViewer(null)} /> : null}
    </div>
  );
}

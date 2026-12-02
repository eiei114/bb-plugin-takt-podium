// Goal detail: overview / tasks / changes / records / questions.
import { useCallback, useEffect, useState } from "react";
import { Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import type { TaktTool } from "../../contract";
import {
  callAllPages, callTakt, EmptyState, ErrorLine, errorText, firstLine, formatTime, Section, Select, StatusBadge, str, Textarea, useAction,
  type Json, type Rpc,
} from "../../lib/ui";
import { Chip, ConfirmButton, Field, Pre, resultText, shortSha, SubTabs } from "./parts";
import { useAgentChat } from "../director/ui";

export type GoalCall = (tool: TaktTool, args?: Json) => Promise<Json>;
type Act = (name: string, fn: () => Promise<unknown>) => Promise<unknown>;

const GOAL_STATUS: Record<string, string> = { created: "進行中", awaiting_merge: "マージ待ち", completed: "完了" };
const EXECUTION_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "muted" }> = {
  active: { label: "稼働中", tone: "ok" },
  paused: { label: "一時停止", tone: "warn" },
  aborted: { label: "中止", tone: "bad" },
};
const INTEGRATION: Record<string, { label: string; tone: "ok" | "warn" | "muted" }> = {
  integrated: { label: "取り込み済み", tone: "ok" },
  not_integrated: { label: "未取り込み", tone: "warn" },
  direct_push: { label: "PR に直接 push", tone: "muted" },
  unknown: { label: "取り込み状況不明", tone: "muted" },
};

/** Read a saved goal text field (objective, ...) in slices. */
async function readGoalText(call: GoalCall, path: string): Promise<string> {
  let text = "";
  let offset = 0;
  for (let slice = 0; slice < 16; slice += 1) {
    const part = await call("takt_get_goal", { path, textOffset: offset, maxBytes: 4096 });
    text += str(part.content);
    if (part.truncated !== true || typeof part.nextOffset !== "number") break;
    offset = part.nextOffset;
  }
  return text;
}

async function readGoalItems(call: GoalCall, path: string): Promise<string[]> {
  const part = await call("takt_get_goal", { path, limit: 50 });
  return ((part.items as unknown[] | undefined) ?? []).map(str);
}

// ---------------------------------------------------------------------------
// Overview

function Bullets({ title, items }: { title: string; items: string[] | null }) {
  if (items === null || items.length === 0) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted-foreground">{title}</div>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function CompleteForm({ goal, call, act, busy, onResult }: { goal: Json; call: GoalCall; act: Act; busy: boolean; onResult: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<Json | null>(null);
  const [summary, setSummary] = useState("");
  const [humanChecks, setHumanChecks] = useState("");
  const [error, setError] = useState<string | null>(null);
  const criteria = (goal.__criteria as string[] | undefined) ?? [];

  useEffect(() => {
    if (!open) return;
    call("takt_get_goal_diff", { limit: 50 }).then(setDiff, (cause) => setError(errorText(cause)));
  }, [open, call]);

  if (!open) {
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        <Icon name="GitPullRequest" className="size-3.5" />
        完了にする（PR を作成）
      </Button>
    );
  }
  const files = (diff?.files as Json[] | undefined) ?? [];
  const sha = str(diff?.sourceSha);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-background p-3">
      <p className="text-xs text-muted-foreground">
        レビュー済みのゴールブランチを、統合先ブランチへの PR として公開します。受け入れ条件を満たした根拠と、人が確認する手順が必要です。
      </p>
      <div className="text-xs">
        対象: <code>{str(goal.branch)}</code> の先頭 <code>{shortSha(sha) || "…"}</code>（変更 {files.length} ファイル）
      </div>
      {criteria.length > 0 ? (
        <Button size="sm" variant="outline" onClick={() => setSummary(criteria.map((criterion) => `- ${criterion}: `).join("\n"))}>
          受け入れ条件から下書き
        </Button>
      ) : null}
      <Field label="満たした受け入れ条件と根拠">
        <Textarea rows={5} value={summary} onChange={(event) => setSummary(event.target.value)} />
      </Field>
      <Field label="人が確認する手順" hint="PR の説明に記載されます">
        <Textarea rows={3} value={humanChecks} onChange={(event) => setHumanChecks(event.target.value)} />
      </Field>
      <ErrorLine error={error} />
      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          label="PR を作成"
          icon="GitPullRequest"
          variant="default"
          prompt={`ゴールブランチ ${shortSha(sha)} を ${str(goal.integrationBranch)} への PR として GitHub に公開します。`}
          confirmLabel="PR を作成"
          disabled={busy || sha === "" || summary.trim() === "" || humanChecks.trim() === ""}
          onConfirm={() =>
            void act("complete", async () => {
              onResult(resultText(await call("takt_complete_goal", { expectedSha: sha, summary: summary.trim(), humanChecks: humanChecks.trim() })));
              setOpen(false);
            })
          }
        />
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
          閉じる
        </Button>
      </div>
    </div>
  );
}

function Overview({ goal, relation, call, act, busy, onResult }: { goal: Json; relation: Json | null; call: GoalCall; act: Act; busy: boolean; onResult: (text: string) => void }) {
  const navigate = useBbNavigate();
  const [objective, setObjective] = useState<string | null>(null);
  const [criteria, setCriteria] = useState<string[] | null>(null);
  const [constraints, setConstraints] = useState<string[] | null>(null);
  const [outOfScope, setOutOfScope] = useState<string[] | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const [integration, setIntegration] = useState("");
  const [integrationReason, setIntegrationReason] = useState("");
  const status = str(goal.status);
  const aborted = str(goal.executionStatus) === "aborted";
  const pullRequest = goal.pullRequest as Json | undefined;
  const completion = goal.completion as Json | undefined;

  useEffect(() => {
    readGoalText(call, "objective").then(setObjective, () => setObjective(str(goal.objective)));
    readGoalItems(call, "acceptanceCriteria").then(setCriteria, () => setCriteria([]));
    readGoalItems(call, "constraints").then(setConstraints, () => setConstraints([]));
    readGoalItems(call, "outOfScope").then(setOutOfScope, () => setOutOfScope([]));
  }, [call, goal.id, goal.acceptanceCriteriaVersion, goal.objective]);

  return (
    <div className="space-y-4 text-sm">
      <div className="rounded border border-border bg-background p-2">
        <Markdown content={objective ?? str(goal.objective)} />
      </div>
      <Bullets title="受け入れ条件" items={criteria} />
      <Bullets title="制約" items={constraints} />
      <Bullets title="対象外" items={outOfScope} />

      {relation ? (
        <div className="text-xs text-muted-foreground">
          ゴールブランチ <code>{str(relation.goalBranch)}</code> は <code>{str(relation.targetBranch)}</code> より {str(relation.ahead)} コミット先行
          {relation.included === true ? "（統合先に取り込み済み）" : ""}。
        </div>
      ) : null}

      <div className="space-y-2 rounded-lg border border-border bg-background p-3">
        <div className="text-xs font-medium text-muted-foreground">仕上げ</div>
        {status === "created" && !aborted ? <CompleteForm goal={{ ...goal, __criteria: criteria ?? [] }} call={call} act={act} busy={busy} onResult={onResult} /> : null}
        {status === "created" && aborted ? <p className="text-xs text-muted-foreground">中止されたゴールです。</p> : null}
        {status !== "created" && completion ? (
          <div className="space-y-1 text-xs">
            <div className="text-muted-foreground">
              完了の記録: {str(completion.goalBranch)} {shortSha(completion.goalSha)} · {str((completion.changeSummary as Json | undefined)?.filesChanged)} ファイル
            </div>
            <Markdown content={str(completion.summary)} />
          </div>
        ) : null}
        {pullRequest ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Chip tone="ok">
              PR #{str(pullRequest.number)}
              {pullRequest.state ? ` ${str(pullRequest.state)}` : ""}
            </Chip>
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => navigate.openUrl(str(pullRequest.url))}>
              GitHub で開く
            </button>
          </div>
        ) : null}
        {status === "awaiting_merge" ? (
          <>
            <p className="text-xs text-muted-foreground">PR の調整とマージは AI のタスクとして投入されます（プロバイダの利用料がかかります）。</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act("check", async () => onResult(resultText(await call("takt_check_goal_completion"))))}
              >
                PR の状態を確認
              </Button>
              {pullRequest ? (
                <>
                  <ConfirmButton
                    label="PR を調整する（マージはしない）"
                    icon="GitPullRequest"
                    prompt={`PR #${str(pullRequest.number)} を base ブランチに同期し、CI の完了を待ちます。マージはしません（マージは人が行います）。AI を使います。`}
                    disabled={busy}
                    onConfirm={() => void act("pr-prepare", async () => onResult(resultText(await call("takt_merge_goal_pr", { prNumber: pullRequest.number, until: "prepare" }))))}
                  />
                  <ConfirmButton
                    label="PR をマージ"
                    icon="GitMerge"
                    variant="destructive"
                    prompt={`PR #${str(pullRequest.number)} を調整したうえで、${str(goal.integrationBranch)} にマージします。GitHub 上のブランチが変更されます。AI を使います。`}
                    confirmLabel="マージする"
                    disabled={busy}
                    onConfirm={() => void act("pr-merge", async () => onResult(resultText(await call("takt_merge_goal_pr", { prNumber: pullRequest.number, until: "merge" }))))}
                  />
                </>
              ) : null}
            </div>
          </>
        ) : null}
        {status !== "created" ? (
          reopening ? (
            <div className="space-y-2">
              <Field label="再開する理由">
                <Input value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} />
              </Field>
              <div className="flex gap-2">
                <ConfirmButton
                  label="再開する"
                  prompt="ゴールを進行中に戻します。完了の記録は残りますが、PR は自動では閉じません。"
                  disabled={busy || reopenReason.trim() === ""}
                  onConfirm={() =>
                    void act("reopen", async () => {
                      await call("takt_reopen_goal", { reason: reopenReason.trim() });
                      setReopening(false);
                      setReopenReason("");
                    })
                  }
                />
                <Button size="sm" variant="outline" onClick={() => setReopening(false)}>
                  やめる
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setReopening(true)}>
              <Icon name="RotateCcw" className="size-3.5" />
              再開
            </Button>
          )
        ) : null}
      </div>

      {status !== "completed" ? (
        <details className="rounded-lg border border-border bg-background p-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">統合先ブランチを変更</summary>
          <div className="mt-2 space-y-2">
            <Field label={`統合先ブランチ（現在: ${str(goal.integrationBranch)}）`}>
              <Input value={integration} onChange={(event) => setIntegration(event.target.value)} />
            </Field>
            <Field label="理由">
              <Input value={integrationReason} onChange={(event) => setIntegrationReason(event.target.value)} />
            </Field>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || integration.trim() === "" || integrationReason.trim() === ""}
              onClick={() => void act("branches", async () => onResult(resultText(await call("takt_update_goal_branches", { integrationBranch: integration.trim(), reason: integrationReason.trim() }))))}
            >
              変更
            </Button>
          </div>
        </details>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tasks

function DiffView({ call, taskName, onReviewed }: { call: GoalCall; taskName?: string; onReviewed?: (sha: string) => void }) {
  const [diff, setDiff] = useState<Json | null>(null);
  const [patch, setPatch] = useState<{ file: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const args = taskName ? { taskName } : {};
  useEffect(() => {
    call("takt_get_goal_diff", { ...args, limit: 50 }).then(
      (result) => {
        setDiff(result);
        if (onReviewed) onReviewed(str(result.sourceSha));
      },
      (cause) => setError(errorText(cause)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call, taskName]);
  const files = (diff?.files as Json[] | undefined) ?? [];
  const open = (file: string) =>
    call("takt_get_goal_diff", { ...args, file }).then(
      (result) => setPatch({ file, text: str(result.patch) || "（差分なし）" }),
      (cause) => setError(errorText(cause)),
    );
  return (
    <div className="space-y-2 text-xs">
      <ErrorLine error={error} />
      {diff === null && error === null ? <span className="text-muted-foreground">読み込み中…</span> : null}
      {diff ? (
        <div className="text-muted-foreground">
          {str(diff.sourceBranch)} {shortSha(diff.sourceSha)} ↔ {str(diff.comparisonBranch)} {shortSha(diff.comparisonSha)}
          {diff.truncated === true ? "（一部のみ）" : ""}
        </div>
      ) : null}
      {diff && files.length === 0 ? <div className="text-muted-foreground">差分はありません。</div> : null}
      <ul className="space-y-0.5">
        {files.map((file) => (
          <li key={str(file.path)}>
            <button type="button" onClick={() => void open(str(file.path))} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-muted/50">
              <span className="min-w-0 flex-1 truncate font-mono">{str(file.path)}</span>
              <span className="text-primary">+{str(file.additions)}</span>
              <span className="text-destructive">-{str(file.deletions)}</span>
            </button>
          </li>
        ))}
      </ul>
      {patch ? (
        <div>
          <div className="mb-1 font-mono text-muted-foreground">{patch.file}</div>
          <Pre className="max-h-96">
            {patch.text.split("\n").map((line, index) => (
              <span key={index} className={line.startsWith("+") && !line.startsWith("+++") ? "text-primary" : line.startsWith("-") && !line.startsWith("---") ? "text-destructive" : ""}>
                {line}
                {"\n"}
              </span>
            ))}
          </Pre>
        </div>
      ) : null}
    </div>
  );
}

function HistoryView({ call, taskName }: { call: GoalCall; taskName?: string }) {
  const [history, setHistory] = useState<Json | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call("takt_get_goal_history", { ...(taskName ? { taskName } : {}), limit: 30 }).then(setHistory, (cause) => setError(errorText(cause)));
  }, [call, taskName]);
  const commits = (history?.commits as Json[] | undefined) ?? [];
  return (
    <div className="space-y-1 text-xs">
      <ErrorLine error={error} />
      {history === null && error === null ? <span className="text-muted-foreground">読み込み中…</span> : null}
      <ul className="space-y-0.5">
        {commits.map((commit) => (
          <li key={str(commit.sha)} className="flex gap-2">
            <code className="shrink-0 text-muted-foreground">{shortSha(commit.sha)}</code>
            <span className="min-w-0 flex-1 truncate">{str(commit.message).split("\n")[0]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TaskRow({ task, call, act, busy, onResult }: { task: Json; call: GoalCall; act: Act; busy: boolean; onResult: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<"diff" | "history" | "retry" | null>(null);
  const [reviewedSha, setReviewedSha] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [instruction, setInstruction] = useState(str(task.summary));
  const [reason, setReason] = useState("");
  const name = str(task.name);
  const status = str(task.status);
  const integration = str(task.goalIntegration);
  const chip = INTEGRATION[integration];
  const integrated = integration === "integrated";
  const togglePanel = (next: "diff" | "history" | "retry") => setPanel(panel === next ? null : next);

  return (
    <li className="border-b border-border last:border-b-0">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
        <StatusBadge status={status} />
        <span className="min-w-0 flex-1 truncate">{str(task.summary) || name}</span>
        {task.mergeTask === true ? <Chip>PR #{str(task.prNumber)}</Chip> : chip && status === "completed" ? <Chip tone={chip.tone}>{chip.label}</Chip> : null}
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border bg-muted/30 px-3 py-3 text-xs">
          <div className="text-muted-foreground">
            {name}
            {task.workflow ? ` · ${str(task.workflow)}` : ""}
            {task.currentStep ? ` · ${str(task.currentStep)}` : ""}
            {task.runtimeAssignment ? ` · ${str(task.runtimeAssignment)}` : ""}
          </div>
          <div className="flex flex-wrap gap-2">
            {status === "completed" || status === "failed" || status === "exceeded" ? (
              <>
                <Button size="sm" variant="outline" onClick={() => togglePanel("diff")}>
                  変更を見る
                </Button>
                <Button size="sm" variant="outline" onClick={() => togglePanel("history")}>
                  履歴
                </Button>
              </>
            ) : null}
            {(status === "failed" || status === "exceeded") && task.mergeTask !== true ? (
              <>
                <ConfirmButton
                  label="そのまま再実行"
                  icon="RotateCcw"
                  prompt="同じ指示で失敗したところから再実行します。AI を使います。"
                  disabled={busy}
                  onConfirm={() => void act(`requeue-${name}`, async () => onResult(resultText(await call("takt_requeue_goal_task", { taskName: name, ...(note.trim() !== "" ? { retryNote: note.trim() } : {}) }))))}
                />
                <Button size="sm" variant="outline" onClick={() => togglePanel("retry")}>
                  指示を修正して再実行
                </Button>
              </>
            ) : null}
            {status === "completed" && integration === "not_integrated" && task.mergeTask !== true ? (
              <ConfirmButton
                label="ゴールに取り込む"
                icon="GitMerge"
                prompt={reviewedSha ? `確認済みの結果 ${shortSha(reviewedSha)} をゴールブランチに取り込みます。` : "先に「変更を見る」で変更を確認してください。"}
                confirmLabel="取り込む"
                disabled={busy || reviewedSha === null}
                onConfirm={() => void act(`merge-${name}`, async () => onResult(resultText(await call("takt_merge_goal_task", { taskName: name, expectedSha: reviewedSha }))))}
              />
            ) : null}
            {status === "running" && task.executionId ? (
              <ConfirmButton
                label="停止"
                icon="Square"
                variant="destructive"
                prompt="実行中のタスクに停止を要求します。途中の結果は失敗として残ります。"
                confirmLabel="停止する"
                disabled={busy}
                onConfirm={() => void act(`stop-${name}`, async () => onResult(resultText(await call("takt_stop_goal_task", { taskName: name, executionId: str(task.executionId) }))))}
              />
            ) : null}
            {status !== "running" ? (
              <ConfirmButton
                label={status === "pending" ? "取り消す" : "削除"}
                icon="Trash2"
                variant="destructive"
                prompt={
                  status === "completed" && !integrated
                    ? "この結果はまだゴールに取り込まれていません。削除すると worktree ごと失われます。"
                    : status === "pending"
                      ? "待機中のタスクを取り消します。"
                      : "タスクと worktree を削除します。worktree 内の未コミットの変更は失われます。"
                }
                confirmLabel="削除する"
                disabled={busy}
                onConfirm={() =>
                  void act(`remove-${name}`, async () =>
                    onResult(resultText(await call("takt_remove_goal_task", { taskName: name, reason: reason.trim() || "GUI から削除", ...(status === "completed" && !integrated ? { discardUnmerged: true } : {}) }))),
                  )
                }
              />
            ) : null}
          </div>
          {status === "failed" || status === "exceeded" || status === "pending" || status === "completed" ? (
            <Field label="メモ（再実行や削除の理由として記録します）">
              <Input
                value={status === "failed" || status === "exceeded" ? note : reason}
                onChange={(event) => {
                  setNote(event.target.value);
                  setReason(event.target.value);
                }}
              />
            </Field>
          ) : null}
          {panel === "diff" ? <DiffView call={call} taskName={name} onReviewed={setReviewedSha} /> : null}
          {panel === "history" ? <HistoryView call={call} taskName={name} /> : null}
          {panel === "retry" ? (
            <div className="space-y-2">
              <Field label="修正した指示（この内容で置き換えます）">
                <Textarea rows={4} value={instruction} onChange={(event) => setInstruction(event.target.value)} />
              </Field>
              <ConfirmButton
                label="この指示で再実行"
                prompt="指示を置き換えて再実行します。AI を使います。"
                disabled={busy || instruction.trim() === ""}
                onConfirm={() => void act(`retry-${name}`, async () => onResult(resultText(await call("takt_retry_goal_task", { taskName: name, task: instruction.trim() }))))}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function AddTask({ rpc, projectId, call, act, busy, onResult }: { rpc: Rpc; projectId: string; call: GoalCall; act: Act; busy: boolean; onResult: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [workflows, setWorkflows] = useState<Json[]>([]);
  const [assignments, setAssignments] = useState<Json[]>([]);
  const [workflow, setWorkflow] = useState("");
  const [assignment, setAssignment] = useState("");
  const [purpose, setPurpose] = useState("");
  const [task, setTask] = useState("");
  useEffect(() => {
    if (!open) return;
    callAllPages<Json>(rpc, projectId, "takt_list_workflows", "workflows").then(
      (list) => {
        setWorkflows(list);
        setWorkflow((current) => current || str(list.find((entry) => str(entry.name) === "simple")?.name ?? list[0]?.name));
      },
      () => setWorkflows([]),
    );
    callAllPages<Json>(rpc, projectId, "takt_list_runtime_assignments", "runtimeAssignments").then(setAssignments, () => setAssignments([]));
  }, [open, rpc, projectId]);

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Icon name="Plus" className="size-3.5" />
        タスクを追加
      </Button>
    );
  }
  const description = str(workflows.find((entry) => str(entry.name) === workflow)?.description);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3 text-sm">
      <p className="text-xs text-muted-foreground">ゴールブランチで作業するタスクを投入します。自動実行が有効な場合は、すぐに AI が動きます（プロバイダの利用料がかかります）。</p>
      <Field label="目的（ゴールの中でこの作業が担う役割）">
        <Input value={purpose} onChange={(event) => setPurpose(event.target.value)} />
      </Field>
      <Field label="指示" hint="この指示だけで作業できるように書いてください">
        <Textarea rows={5} value={task} onChange={(event) => setTask(event.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="workflow" hint={description}>
          <Select value={workflow} onChange={setWorkflow} label="workflow" options={workflows.map((entry) => ({ value: str(entry.name), label: str(entry.name) }))} />
        </Field>
        {assignments.length > 0 ? (
          <Field label="runtime assignment">
            <Select value={assignment} onChange={setAssignment} label="runtime assignment" options={[{ value: "", label: "既定" }, ...assignments.map((entry) => ({ value: str(entry.name), label: str(entry.name) }))]} />
          </Field>
        ) : null}
      </div>
      <div className="flex gap-2">
        <ConfirmButton
          label="投入する"
          icon="Play"
          variant="default"
          prompt="タスクを投入します。自動実行が有効な場合は AI による実行が始まります。"
          confirmLabel="投入する"
          disabled={busy || purpose.trim() === "" || task.trim() === "" || workflow === ""}
          onConfirm={() =>
            void act("enqueue", async () => {
              onResult(
                resultText(
                  await call("takt_enqueue_goal_task", {
                    workKey: `gui-${crypto.randomUUID()}`,
                    purpose: purpose.trim(),
                    task: task.trim(),
                    workflow,
                    ...(assignment !== "" ? { runtimeAssignment: assignment } : {}),
                  }),
                ),
              );
              setPurpose("");
              setTask("");
              setOpen(false);
            })
          }
        />
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
          閉じる
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Records and questions

function Records({ rpc, projectId, goalId, call, act, busy, refreshKey }: { rpc: Rpc; projectId: string; goalId: string; call: GoalCall; act: Act; busy: boolean; refreshKey: number }) {
  const [workLog, setWorkLog] = useState<Json[] | null>(null);
  const [notifications, setNotifications] = useState<Json[]>([]);
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    callAllPages<Json>(rpc, projectId, "takt_list_goal_work_log", "workLog", { goalId }).then(setWorkLog, (cause) => setError(errorText(cause)));
    call("takt_get_goal", { path: "notifications", limit: 20 }).then((result) => setNotifications(((result.items as Json[] | undefined) ?? []).slice().reverse()), () => setNotifications([]));
  }, [rpc, projectId, goalId, call]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  return (
    <div className="space-y-4 text-sm">
      <ErrorLine error={error} />
      {notifications.length > 0 ? (
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">通知</div>
          <ul className="space-y-1 text-xs">
            {notifications.map((entry, index) => (
              <li key={index} className="rounded border border-border bg-background p-2">
                <div className="mb-0.5 text-muted-foreground">
                  {formatTime(entry.recordedAt)} · {str(entry.kind)}
                  {entry.severity ? ` · ${str(entry.severity)}` : ""}
                </div>
                <span className="whitespace-pre-wrap">{str(entry.body)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <div className="mb-1 text-xs font-medium text-muted-foreground">作業記録</div>
        {workLog === null ? (
          <EmptyState>読み込み中…</EmptyState>
        ) : workLog.length === 0 ? (
          <EmptyState>作業記録はありません。</EmptyState>
        ) : (
          <ul className="space-y-1 text-xs">
            {workLog.map((entry, index) => (
              <li key={str(entry.id) || index} className="rounded border border-border bg-background p-2">
                <span className="text-muted-foreground">{formatTime(entry.recordedAt)}</span>
                {entry.kind ? <span className="ml-2 text-muted-foreground">{str(entry.kind)}</span> : null}
                <div className="mt-0.5 whitespace-pre-wrap">{str(entry.summary)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-2">
        <Field label="メモを残す">
          <Textarea rows={2} value={memo} onChange={(event) => setMemo(event.target.value)} />
        </Field>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || memo.trim() === ""}
          onClick={() =>
            void act("memo", async () => {
              await call("takt_record_goal_work_log", { summary: memo.trim() });
              setMemo("");
              load();
            })
          }
        >
          記録する
        </Button>
      </div>
    </div>
  );
}

function Questions({ rpc, projectId, goalId, call, act, busy, refreshKey, onChanged }: { rpc: Rpc; projectId: string; goalId: string; call: GoalCall; act: Act; busy: boolean; refreshKey: number; onChanged: () => void }) {
  const [questions, setQuestions] = useState<Json[] | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [full, setFull] = useState<Record<string, string>>({});
  // Questions already answered / withdrawn stay out of the pending list until the reload confirms it,
  // so a second Enter or click cannot answer the same question twice.
  const [handled, setHandled] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    callAllPages<Json>(rpc, projectId, "takt_list_goal_questions", "questions", { goalId }).then(setQuestions, (cause) => setError(errorText(cause)));
  }, [rpc, projectId, goalId]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  const pending = (questions ?? []).filter((question) => str(question.status) === "pending" && !handled.includes(str(question.id)));
  const settled = (questions ?? []).filter((question) => str(question.status) !== "pending");

  const send = (id: string, answer: Json) =>
    act(`answer-${id}`, async () => {
      await call("takt_answer_goal_question", { questionId: id, answer });
      setHandled((current) => [...current, id]);
      load();
      onChanged();
    });

  return (
    <div className="space-y-3 text-sm">
      <ErrorLine error={error} />
      {questions !== null && pending.length === 0 ? <EmptyState>未回答の質問はありません。</EmptyState> : null}
      {pending.map((question) => {
        const id = str(question.id);
        const kind = str(question.kind);
        const options = (question.options as string[] | undefined) ?? [];
        const text = answers[id] ?? "";
        const body = full[id] ?? str(question.body);
        return (
          <div key={id} className="space-y-2 rounded border border-border bg-background p-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <Chip>{kind === "operation_request" ? "作業の依頼" : kind === "approval" ? "承認" : "質問"}</Chip>
              {question.questionType ? <span>{str(question.questionType)}</span> : null}
              <span>{formatTime(question.createdAt)}</span>
            </div>
            <Markdown content={body} />
            {question.truncated === true && full[id] === undefined ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void act(`full-${id}`, async () => {
                    const part = await call("takt_get_goal_question", { questionId: id, path: "body", maxBytes: 4096 });
                    setFull({ ...full, [id]: str(part.content) });
                  })
                }
              >
                全文を表示
              </Button>
            ) : null}
            {question.recommendation ? <p className="text-xs text-muted-foreground">おすすめ: {str(question.recommendation)}</p> : null}
            {kind === "approval" ? (
              <p className="text-xs text-muted-foreground">承認の質問はマネージャーの画面（Ctrl+R）で回答します。</p>
            ) : (
              <>
                {options.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {options.map((option) => (
                      <Button key={option} size="sm" variant="outline" disabled={busy} onClick={() => void send(id, { text: option })}>
                        {option}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (kind === "question" && text.trim() !== "") void send(id, { text: text.trim() });
                  }}
                >
                  <Input value={text} onChange={(event) => setAnswers({ ...answers, [id]: event.target.value })} placeholder={kind === "operation_request" ? "結果のメモ（任意）" : "回答を入力"} aria-label="回答" />
                  {kind === "operation_request" ? (
                    <>
                      <Button type="button" size="sm" disabled={busy} onClick={() => void send(id, { report: "completed", text })}>
                        完了した
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void send(id, { report: "unable", text })}>
                        できなかった
                      </Button>
                    </>
                  ) : (
                    <Button type="submit" size="sm" disabled={busy || text.trim() === ""}>
                      回答
                    </Button>
                  )}
                </form>
              </>
            )}
            <ConfirmButton
              label="取り下げる"
              icon="Trash2"
              prompt="この質問を取り下げます（不要になった場合）。"
              disabled={busy}
              onConfirm={() =>
                void act(`withdraw-${id}`, async () => {
                  await call("takt_withdraw_goal_question", { questionId: id, reason: text.trim() || "GUI から取り下げ" });
                  setHandled((current) => [...current, id]);
                  load();
                  onChanged();
                })
              }
            />
          </div>
        );
      })}
      {settled.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">回答済み・取り下げ済み（{settled.length}）</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {settled.map((question) => (
              <li key={str(question.id)} className="rounded border border-border bg-background p-2">
                <div className="text-muted-foreground">
                  {str(question.status) === "answered" ? "回答済み" : "取り下げ"} · {firstLine(question.body)}
                </div>
                {(question.answer as Json | undefined)?.text ? (
                  <div className="mt-0.5">
                    → {str((question.answer as Json).text)}
                    {(question.answer as Json).answeredBy ? (
                      <span className="ml-1.5 text-muted-foreground">（{str((question.answer as Json).answeredBy) === "director" ? "ディレクターが回答" : "あなたが回答"}）</span>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Who answers this goal's questions (TAKT director)

/**
 * Where the goal came from and who answers its routine questions. TAKT changes
 * the route only on a person's instruction to the director, so the switch sends
 * that instruction to the director (its reply appears in its conversation).
 */
function QuestionRoute({ rpc, projectId, goal, goalId }: { rpc: Rpc; projectId: string; goal: Json; goalId: string }) {
  const [root, setRoot] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  const chat = useAgentChat(rpc);
  useEffect(() => {
    rpc.call("projects_list").then((result) => setRoot(result.projects.find((project) => project.id === projectId)?.root ?? null), () => setRoot(null));
  }, [rpc, projectId]);
  const origin = str(goal.creationOrigin) || "manager";
  const route = str(goal.questionRoute) || "human";
  const finished = ["completed", "aborted"].includes(str(goal.status)) || str(goal.executionStatus) === "aborted";
  const toDirector = route !== "director";
  const switchRoute = () => {
    if (!root) return;
    const objective = firstLine(goal.objective);
    const text = toDirector
      ? `${root} のゴール「${objective}」（${goalId}）はお任せします。通常の質問には今後ディレクターが回答してください。`
      : `${root} のゴール「${objective}」（${goalId}）は自分で対応します。今後の質問は私に回してください。`;
    if (!window.confirm(`${toDirector ? "このゴールの通常の質問をディレクターに任せます（権限の許可、取り消せない操作、合意内容の変更などは引き続きあなたに届きます）。" : "このゴールの質問を、あなたが回答する設定に戻します。"}\n\nディレクターに次のメッセージを送ります（AI を使います）:\n\n${text}`)) return;
    void run("route", async () => {
      setNotice(null);
      const result = await rpc.call("director_tell", { projectId, text });
      if (!result.accepted) setError(result.message);
      else setNotice("ディレクターに送りました。返事は TAKT Director のチャットに届きます。");
    });
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <Chip tone="muted">{origin === "director" ? "ディレクターが作成" : "マネージャーが作成"}</Chip>
      <Chip tone={route === "director" ? "ok" : "muted"}>質問の担当: {route === "director" ? "ディレクター" : "あなた"}</Chip>
      {!finished ? (
        <Button size="sm" variant="ghost" disabled={busy !== null || !root} onClick={switchRoute}>
          {toDirector ? "質問をディレクターに任せる" : "質問に自分で回答する"}
        </Button>
      ) : null}
      {notice ? (
        <>
          <span className="text-muted-foreground">{notice}</span>
          <Button size="sm" variant="outline" onClick={() => chat.open("director", projectId)}>
            ディレクターを開く
          </Button>
        </>
      ) : null}
      <ErrorLine error={error ?? chat.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail

export function GoalDetail({ rpc, projectId, goalId, refreshKey, onBack, onChanged }: { rpc: Rpc; projectId: string; goalId: string; refreshKey: number; onBack: () => void; onChanged: () => void }) {
  const [goal, setGoal] = useState<Json | null>(null);
  const [relation, setRelation] = useState<Json | null>(null);
  const [tasks, setTasks] = useState<Json[] | null>(null);
  const [tab, setTab] = useState<"overview" | "tasks" | "changes" | "records" | "questions">("overview");
  const [result, setResult] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [diffTask, setDiffTask] = useState("");
  const action = useAction();
  const call = useCallback<GoalCall>((tool, args = {}) => callTakt<Json>(rpc, projectId, tool, { goalId, ...args }), [rpc, projectId, goalId]);

  const load = useCallback(() => {
    call("takt_get_goal").then((result) => setGoal((result.goal as Json | undefined) ?? result), (cause) => action.setError(errorText(cause)));
    call("takt_get_goal_relation").then(setRelation, () => setRelation(null));
    callAllPages<Json>(rpc, projectId, "takt_list_tasks", "tasks").then(
      (list) => setTasks(list.filter((task) => str(task.goalId) === goalId)),
      (cause) => action.setError(errorText(cause)),
    );
  }, [call, rpc, projectId, goalId, action.setError]);
  useEffect(() => {
    load();
  }, [load, refreshKey, version]);

  // Run an action, then refresh the goal, its tasks and the list behind it.
  const act = useCallback<Act>(
    async (name, fn) => {
      const out = await action.run(name, fn);
      setVersion((current) => current + 1);
      onChanged();
      return out;
    },
    [action, onChanged],
  );
  const busy = action.busy !== null;

  if (goal === null) {
    return (
      <>
        <Button size="sm" variant="outline" onClick={onBack}>
          <Icon name="ChevronRight" className="size-3.5 rotate-180" />
          ゴール一覧
        </Button>
        <div className="mt-3">{action.error ? <ErrorLine error={action.error} /> : <EmptyState>読み込み中…</EmptyState>}</div>
      </>
    );
  }
  const status = str(goal.status);
  const execution = EXECUTION_STATUS[str(goal.executionStatus)];
  const pendingQuestions = Number(goal.pendingQuestionCount) || 0;
  const completedTasks = (tasks ?? []).filter((task) => str(task.status) === "completed" && task.mergeTask !== true);

  return (
    <>
      <Button size="sm" variant="outline" onClick={onBack}>
        <Icon name="ChevronRight" className="size-3.5 rotate-180" />
        ゴール一覧
      </Button>
      <div className="mt-3 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={status === "completed" ? "muted" : "ok"}>{GOAL_STATUS[status] ?? status}</Chip>
          {execution ? <Chip tone={execution.tone}>{execution.label}</Chip> : null}
          <span className="min-w-0 flex-1 font-medium">{firstLine(goal.objective) || goalId}</span>
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          {str(goal.branch)} → {str(goal.integrationBranch)} · id {goalId.slice(0, 8)}
        </div>
        <QuestionRoute rpc={rpc} projectId={projectId} goal={goal} goalId={goalId} />
      </div>
      <div className="mt-3">
        <SubTabs
          value={tab}
          onChange={setTab}
          items={[
            { id: "overview", label: "概要" },
            { id: "tasks", label: `タスク${tasks ? ` ${tasks.length}` : ""}` },
            { id: "changes", label: "変更" },
            { id: "records", label: "記録" },
            { id: "questions", label: "質問", badge: pendingQuestions },
          ]}
        />
      </div>
      <ErrorLine error={action.error} />
      {result ? (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
            <span>結果</span>
            <button type="button" className="hover:text-foreground" onClick={() => setResult(null)}>
              閉じる
            </button>
          </div>
          <Pre>{result}</Pre>
        </div>
      ) : null}
      <div className="mt-3">
        {tab === "overview" ? <Overview goal={goal} relation={relation} call={call} act={act} busy={busy} onResult={setResult} /> : null}
        {tab === "tasks" ? (
          <div className="space-y-3">
            {tasks === null ? (
              <EmptyState>読み込み中…</EmptyState>
            ) : tasks.length === 0 ? (
              <EmptyState>このゴールのタスクはありません。</EmptyState>
            ) : (
              <ul className="overflow-hidden rounded-lg border border-border bg-card">
                {tasks.map((task) => (
                  <TaskRow key={str(task.name)} task={task} call={call} act={act} busy={busy} onResult={setResult} />
                ))}
              </ul>
            )}
            {status !== "completed" && str(goal.executionStatus) !== "aborted" ? <AddTask rpc={rpc} projectId={projectId} call={call} act={act} busy={busy} onResult={setResult} /> : null}
          </div>
        ) : null}
        {tab === "changes" ? (
          <div className="space-y-4">
            <div className="max-w-sm">
              <Select
                value={diffTask}
                onChange={setDiffTask}
                label="見る対象"
                options={[{ value: "", label: "ゴール全体（統合先との差）" }, ...completedTasks.map((task) => ({ value: str(task.name), label: `タスク: ${str(task.summary) || str(task.name)}` }))]}
              />
            </div>
            <Section title="差分">
              <div className="rounded-lg border border-border bg-card p-3">
                <DiffView key={diffTask} call={call} taskName={diffTask || undefined} />
              </div>
            </Section>
            <Section title="履歴">
              <div className="rounded-lg border border-border bg-card p-3">
                <HistoryView key={diffTask} call={call} taskName={diffTask || undefined} />
              </div>
            </Section>
          </div>
        ) : null}
        {tab === "records" ? <Records rpc={rpc} projectId={projectId} goalId={goalId} call={call} act={act} busy={busy} refreshKey={refreshKey + version} /> : null}
        {tab === "questions" ? <Questions rpc={rpc} projectId={projectId} goalId={goalId} call={call} act={act} busy={busy} refreshKey={refreshKey + version} onChanged={onChanged} /> : null}
      </div>
    </>
  );
}

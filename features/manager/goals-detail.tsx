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
import { ChatIcon, useAgentChat } from "../director/ui";
import { tr } from "../../lib/i18n";
import { lang } from "../../lib/lang";

export type GoalCall = (tool: TaktTool, args?: Json) => Promise<Json>;
type Act = (name: string, fn: () => Promise<unknown>) => Promise<unknown>;

// The result panel's close button and the goal's "Open on GitHub" PR link are
// bare 12px text: on a phone's touch screen the hit area was the glyph box
// itself. Behind `max-md:pointer-coarse:` each takes a 36x36px box instead, so a
// tap on 12px text is not a miss. Every utility here sits behind that variant,
// which leaves the fine-pointer (mouse) rendering byte-for-byte the same.
const TEXT_TAP_TARGET_CLASS =
  "max-md:pointer-coarse:inline-flex max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:min-w-9 max-md:pointer-coarse:items-center max-md:pointer-coarse:justify-center max-md:pointer-coarse:rounded max-md:pointer-coarse:px-1.5";
// A changed-file row is already full width, so only its 20px height is a
// problem: on a touch screen it grows to 36px with the repo's 6px vertical
// padding, which keeps a tap from landing on the row above or below it.
const FILE_ROW_TAP_TARGET_CLASS = "max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:px-1.5 max-md:pointer-coarse:py-1.5";

const goalStatus = (): Record<string, string> => ({ created: tr("進行中", "In progress"), awaiting_merge: tr("マージ待ち", "Awaiting merge"), completed: tr("完了", "Completed") });
const executionStatus = (): Record<string, { label: string; tone: "ok" | "warn" | "bad" | "muted" }> => ({
  active: { label: tr("稼働中", "Active"), tone: "ok" },
  paused: { label: tr("一時停止", "Paused"), tone: "warn" },
  aborted: { label: tr("中止", "Aborted"), tone: "bad" },
});
const integrationStatus = (): Record<string, { label: string; tone: "ok" | "warn" | "muted" }> => ({
  integrated: { label: tr("取り込み済み", "Integrated"), tone: "ok" },
  not_integrated: { label: tr("未取り込み", "Not integrated"), tone: "warn" },
  direct_push: { label: tr("PR に直接 push", "Pushed directly to the PR"), tone: "muted" },
  unknown: { label: tr("取り込み状況不明", "Integration status unknown"), tone: "muted" },
});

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
        {tr("完了にする（PR を作成）", "Complete (create PR)")}
      </Button>
    );
  }
  const files = (diff?.files as Json[] | undefined) ?? [];
  const sha = str(diff?.sourceSha);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-background p-3">
      <p className="text-xs text-muted-foreground">
        {tr("レビュー済みのゴールブランチを、統合先ブランチへの PR として公開します。受け入れ条件を満たした根拠と、人が確認する手順が必要です。", "Publishes the reviewed goal branch as a PR to the integration branch. It needs the evidence that the acceptance criteria are met and the steps a human should check.")}
      </p>
      <div className="text-xs">
        {lang() === "ja" ? (
          <>対象: <code>{str(goal.branch)}</code> の先頭 <code>{shortSha(sha) || "…"}</code>（変更 {files.length} ファイル）</>
        ) : (
          <>Target: tip <code>{shortSha(sha) || "…"}</code> of <code>{str(goal.branch)}</code> ({files.length} file{files.length === 1 ? "" : "s"} changed)</>
        )}
      </div>
      {criteria.length > 0 ? (
        <Button size="sm" variant="outline" onClick={() => setSummary(criteria.map((criterion) => `- ${criterion}: `).join("\n"))}>
          {tr("受け入れ条件から下書き", "Draft from acceptance criteria")}
        </Button>
      ) : null}
      <Field label={tr("満たした受け入れ条件と根拠", "Acceptance criteria met and evidence")}>
        <Textarea rows={5} value={summary} onChange={(event) => setSummary(event.target.value)} />
      </Field>
      <Field label={tr("人が確認する手順", "Steps for a human to check")} hint={tr("PR の説明に記載されます", "Included in the PR description")}>
        <Textarea rows={3} value={humanChecks} onChange={(event) => setHumanChecks(event.target.value)} />
      </Field>
      <ErrorLine error={error} />
      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          label={tr("PR を作成", "Create PR")}
          icon="GitPullRequest"
          variant="default"
          prompt={tr(`ゴールブランチ ${shortSha(sha)} を ${str(goal.integrationBranch)} への PR として GitHub に公開します。`, `Publishes goal branch ${shortSha(sha)} on GitHub as a PR to ${str(goal.integrationBranch)}.`)}
          confirmLabel={tr("PR を作成", "Create PR")}
          disabled={busy || sha === "" || summary.trim() === "" || humanChecks.trim() === ""}
          onConfirm={() =>
            void act("complete", async () => {
              onResult(resultText(await call("takt_complete_goal", { expectedSha: sha, summary: summary.trim(), humanChecks: humanChecks.trim() })));
              setOpen(false);
            })
          }
        />
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
          {tr("閉じる", "Close")}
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
      <Bullets title={tr("受け入れ条件", "Acceptance criteria")} items={criteria} />
      <Bullets title={tr("制約", "Constraints")} items={constraints} />
      <Bullets title={tr("対象外", "Out of scope")} items={outOfScope} />

      {relation ? (
        <div className="text-xs text-muted-foreground">
          {lang() === "ja" ? (
            <>
              ゴールブランチ <code>{str(relation.goalBranch)}</code> は <code>{str(relation.targetBranch)}</code> より {str(relation.ahead)} コミット先行
              {relation.included === true ? "（統合先に取り込み済み）" : ""}。
            </>
          ) : (
            <>
              Goal branch <code>{str(relation.goalBranch)}</code> is {str(relation.ahead)} commit{str(relation.ahead) === "1" ? "" : "s"} ahead of <code>{str(relation.targetBranch)}</code>
              {relation.included === true ? " (already integrated into the target)" : ""}.
            </>
          )}
        </div>
      ) : null}

      <div className="space-y-2 rounded-lg border border-border bg-background p-3">
        <div className="text-xs font-medium text-muted-foreground">{tr("仕上げ", "Finish")}</div>
        {status === "created" && !aborted ? <CompleteForm goal={{ ...goal, __criteria: criteria ?? [] }} call={call} act={act} busy={busy} onResult={onResult} /> : null}
        {status === "created" && aborted ? <p className="text-xs text-muted-foreground">{tr("中止されたゴールです。", "This goal was aborted.")}</p> : null}
        {status !== "created" && completion ? (
          <div className="space-y-1 text-xs">
            <div className="text-muted-foreground">
              {tr("完了の記録", "Completion record")}: {str(completion.goalBranch)} {shortSha(completion.goalSha)} · {str((completion.changeSummary as Json | undefined)?.filesChanged)} {tr("ファイル", "files")}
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
            <button type="button" className={`text-primary underline-offset-2 hover:underline ${TEXT_TAP_TARGET_CLASS}`} onClick={() => navigate.openUrl(str(pullRequest.url))}>
              {tr("GitHub で開く", "Open on GitHub")}
            </button>
          </div>
        ) : null}
        {status === "awaiting_merge" ? (
          <>
            <p className="text-xs text-muted-foreground">{tr("PR の調整とマージは AI のタスクとして投入されます（プロバイダの利用料がかかります）。", "PR preparation and merging are queued as AI tasks (provider usage fees apply).")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act("check", async () => onResult(resultText(await call("takt_check_goal_completion"))))}
              >
                {tr("PR の状態を確認", "Check PR status")}
              </Button>
              {pullRequest ? (
                <>
                  <ConfirmButton
                    label={tr("PR を調整する（マージはしない）", "Prepare the PR (do not merge)")}
                    icon="GitPullRequest"
                    prompt={tr(`PR #${str(pullRequest.number)} を base ブランチに同期し、CI の完了を待ちます。マージはしません（マージは人が行います）。AI を使います。`, `Syncs PR #${str(pullRequest.number)} with the base branch and waits for CI to finish. It does not merge (a human merges). Uses AI.`)}
                    disabled={busy}
                    onConfirm={() => void act("pr-prepare", async () => onResult(resultText(await call("takt_merge_goal_pr", { prNumber: pullRequest.number, until: "prepare" }))))}
                  />
                  <ConfirmButton
                    label={tr("PR をマージ", "Merge PR")}
                    icon="GitMerge"
                    variant="destructive"
                    prompt={tr(`PR #${str(pullRequest.number)} を調整したうえで、${str(goal.integrationBranch)} にマージします。GitHub 上のブランチが変更されます。AI を使います。`, `Prepares PR #${str(pullRequest.number)} and then merges it into ${str(goal.integrationBranch)}. Branches on GitHub will change. Uses AI.`)}
                    confirmLabel={tr("マージする", "Merge")}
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
              <Field label={tr("再開する理由", "Reason for reopening")}>
                <Input value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} />
              </Field>
              <div className="flex gap-2">
                <ConfirmButton
                  label={tr("再開する", "Reopen")}
                  prompt={tr("ゴールを進行中に戻します。完了の記録は残りますが、PR は自動では閉じません。", "Returns the goal to in progress. The completion record stays, but the PR is not closed automatically.")}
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
                  {tr("やめる", "Cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setReopening(true)}>
              <Icon name="RotateCcw" className="size-3.5" />
              {tr("再開", "Reopen")}
            </Button>
          )
        ) : null}
      </div>

      {status !== "completed" ? (
        <details className="rounded-lg border border-border bg-background p-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{tr("統合先ブランチを変更", "Change integration branch")}</summary>
          <div className="mt-2 space-y-2">
            <Field label={tr(`統合先ブランチ（現在: ${str(goal.integrationBranch)}）`, `Integration branch (current: ${str(goal.integrationBranch)})`)}>
              <Input value={integration} onChange={(event) => setIntegration(event.target.value)} />
            </Field>
            <Field label={tr("理由", "Reason")}>
              <Input value={integrationReason} onChange={(event) => setIntegrationReason(event.target.value)} />
            </Field>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || integration.trim() === "" || integrationReason.trim() === ""}
              onClick={() => void act("branches", async () => onResult(resultText(await call("takt_update_goal_branches", { integrationBranch: integration.trim(), reason: integrationReason.trim() }))))}
            >
              {tr("変更", "Change")}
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
      (result) => setPatch({ file, text: str(result.patch) || tr("（差分なし）", "(no diff)") }),
      (cause) => setError(errorText(cause)),
    );
  return (
    <div className="space-y-2 text-xs">
      <ErrorLine error={error} />
      {diff === null && error === null ? <span className="text-muted-foreground">{tr("読み込み中…", "Loading…")}</span> : null}
      {diff ? (
        <div className="text-muted-foreground">
          {str(diff.sourceBranch)} {shortSha(diff.sourceSha)} ↔ {str(diff.comparisonBranch)} {shortSha(diff.comparisonSha)}
          {diff.truncated === true ? tr("（一部のみ）", " (partial)") : ""}
        </div>
      ) : null}
      {diff && files.length === 0 ? <div className="text-muted-foreground">{tr("差分はありません。", "No diff.")}</div> : null}
      <ul className="space-y-0.5">
        {files.map((file) => (
          <li key={str(file.path)}>
            <button type="button" onClick={() => void open(str(file.path))} className={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-muted/50 ${FILE_ROW_TAP_TARGET_CLASS}`}>
              <span className="min-w-0 flex-1 truncate font-mono">{str(file.path)}</span>
              <span className="shrink-0 text-primary">+{str(file.additions)}</span>
              <span className="shrink-0 text-destructive">-{str(file.deletions)}</span>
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
      {history === null && error === null ? <span className="text-muted-foreground">{tr("読み込み中…", "Loading…")}</span> : null}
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
  const chip = integrationStatus()[integration];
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
                  {tr("変更を見る", "View changes")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => togglePanel("history")}>
                  {tr("履歴", "History")}
                </Button>
              </>
            ) : null}
            {(status === "failed" || status === "exceeded") && task.mergeTask !== true ? (
              <>
                <ConfirmButton
                  label={tr("そのまま再実行", "Rerun as is")}
                  icon="RotateCcw"
                  prompt={tr("同じ指示で失敗したところから再実行します。AI を使います。", "Reruns with the same instruction from where it failed. Uses AI.")}
                  disabled={busy}
                  onConfirm={() => void act(`requeue-${name}`, async () => onResult(resultText(await call("takt_requeue_goal_task", { taskName: name, ...(note.trim() !== "" ? { retryNote: note.trim() } : {}) }))))}
                />
                <Button size="sm" variant="outline" onClick={() => togglePanel("retry")}>
                  {tr("指示を修正して再実行", "Edit instruction and rerun")}
                </Button>
              </>
            ) : null}
            {status === "completed" && integration === "not_integrated" && task.mergeTask !== true ? (
              <ConfirmButton
                label={tr("ゴールに取り込む", "Integrate into goal")}
                icon="GitMerge"
                prompt={reviewedSha ? tr(`確認済みの結果 ${shortSha(reviewedSha)} をゴールブランチに取り込みます。`, `Integrates the reviewed result ${shortSha(reviewedSha)} into the goal branch.`) : tr("先に「変更を見る」で変更を確認してください。", "Review the changes first with \"View changes\".")}
                confirmLabel={tr("取り込む", "Integrate")}
                disabled={busy || reviewedSha === null}
                onConfirm={() => void act(`merge-${name}`, async () => onResult(resultText(await call("takt_merge_goal_task", { taskName: name, expectedSha: reviewedSha }))))}
              />
            ) : null}
            {status === "running" && task.executionId ? (
              <ConfirmButton
                label={tr("停止", "Stop")}
                icon="Square"
                variant="destructive"
                prompt={tr("実行中のタスクに停止を要求します。途中の結果は失敗として残ります。", "Requests the running task to stop. The partial result stays as failed.")}
                confirmLabel={tr("停止する", "Stop")}
                disabled={busy}
                onConfirm={() => void act(`stop-${name}`, async () => onResult(resultText(await call("takt_stop_goal_task", { taskName: name, executionId: str(task.executionId) }))))}
              />
            ) : null}
            {status !== "running" ? (
              <ConfirmButton
                label={status === "pending" ? tr("取り消す", "Undo") : tr("削除", "Delete")}
                icon="Trash2"
                variant="destructive"
                prompt={
                  status === "completed" && !integrated
                    ? tr("この結果はまだゴールに取り込まれていません。削除すると worktree ごと失われます。", "This result has not been integrated into the goal yet. Deleting it loses the worktree with it.")
                    : status === "pending"
                      ? tr("待機中のタスクを取り消します。", "Cancels the pending task.")
                      : tr("タスクと worktree を削除します。worktree 内の未コミットの変更は失われます。", "Deletes the task and its worktree. Uncommitted changes in the worktree are lost.")
                }
                confirmLabel={tr("削除する", "Delete")}
                disabled={busy}
                onConfirm={() =>
                  void act(`remove-${name}`, async () =>
                    onResult(resultText(await call("takt_remove_goal_task", { taskName: name, reason: reason.trim() || tr("GUI から削除", "Deleted from the GUI"), ...(status === "completed" && !integrated ? { discardUnmerged: true } : {}) }))),
                  )
                }
              />
            ) : null}
          </div>
          {status === "failed" || status === "exceeded" || status === "pending" || status === "completed" ? (
            <Field label={tr("メモ（再実行や削除の理由として記録します）", "Note (recorded as the reason for rerunning or deleting)")}>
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
              <Field label={tr("修正した指示（この内容で置き換えます）", "Edited instruction (replaces the current one)")}>
                <Textarea rows={4} value={instruction} onChange={(event) => setInstruction(event.target.value)} />
              </Field>
              <ConfirmButton
                label={tr("この指示で再実行", "Rerun with this instruction")}
                prompt={tr("指示を置き換えて再実行します。AI を使います。", "Replaces the instruction and reruns. Uses AI.")}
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
        {tr("タスクを追加", "Add task")}
      </Button>
    );
  }
  const description = str(workflows.find((entry) => str(entry.name) === workflow)?.description);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3 text-sm">
      <p className="text-xs text-muted-foreground">{tr("ゴールブランチで作業するタスクを投入します。自動実行が有効な場合は、すぐに AI が動きます（プロバイダの利用料がかかります）。", "Queues a task that works on the goal branch. If auto-run is enabled, the AI starts right away (provider usage fees apply).")}</p>
      <Field label={tr("目的（ゴールの中でこの作業が担う役割）", "Purpose (the role this work plays within the goal)")}>
        <Input value={purpose} onChange={(event) => setPurpose(event.target.value)} />
      </Field>
      <Field label={tr("指示", "Instruction")} hint={tr("この指示だけで作業できるように書いてください", "Write it so the work can be done from this instruction alone")}>
        <Textarea rows={5} value={task} onChange={(event) => setTask(event.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="workflow" hint={description}>
          <Select value={workflow} onChange={setWorkflow} label="workflow" options={workflows.map((entry) => ({ value: str(entry.name), label: str(entry.name) }))} />
        </Field>
        {assignments.length > 0 ? (
          <Field label="runtime assignment">
            <Select value={assignment} onChange={setAssignment} label="runtime assignment" options={[{ value: "", label: tr("既定", "Default") }, ...assignments.map((entry) => ({ value: str(entry.name), label: str(entry.name) }))]} />
          </Field>
        ) : null}
      </div>
      <div className="flex gap-2">
        <ConfirmButton
          label={tr("投入する", "Queue")}
          icon="Play"
          variant="default"
          prompt={tr("タスクを投入します。自動実行が有効な場合は AI による実行が始まります。", "Queues the task. If auto-run is enabled, AI execution starts.")}
          confirmLabel={tr("投入する", "Queue")}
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
          {tr("閉じる", "Close")}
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
          <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("通知", "Notifications")}</div>
          <ul className="space-y-1 text-xs">
            {notifications.map((entry, index) => (
              <li key={index} className="rounded border border-border bg-background p-2">
                <div className="mb-0.5 text-muted-foreground">
                  {formatTime(entry.recordedAt)} · {str(entry.kind)}
                  {entry.severity ? ` · ${str(entry.severity)}` : ""}
                </div>
                <span className="whitespace-pre-wrap break-words">{str(entry.body)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("作業記録", "Work log")}</div>
        {workLog === null ? (
          <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
        ) : workLog.length === 0 ? (
          <EmptyState>{tr("作業記録はありません。", "No work log entries.")}</EmptyState>
        ) : (
          <ul className="space-y-1 text-xs">
            {workLog.map((entry, index) => (
              <li key={str(entry.id) || index} className="rounded border border-border bg-background p-2">
                <span className="text-muted-foreground">{formatTime(entry.recordedAt)}</span>
                {entry.kind ? <span className="ml-2 text-muted-foreground">{str(entry.kind)}</span> : null}
                <div className="mt-0.5 whitespace-pre-wrap break-words">{str(entry.summary)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-2">
        <Field label={tr("メモを残す", "Leave a note")}>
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
          {tr("記録する", "Record")}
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
      {questions !== null && pending.length === 0 ? <EmptyState>{tr("未回答の質問はありません。", "No unanswered questions.")}</EmptyState> : null}
      {pending.map((question) => {
        const id = str(question.id);
        const kind = str(question.kind);
        const options = (question.options as string[] | undefined) ?? [];
        const text = answers[id] ?? "";
        const body = full[id] ?? str(question.body);
        return (
          <div key={id} className="space-y-2 rounded border border-border bg-background p-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <Chip>{kind === "operation_request" ? tr("作業の依頼", "Work request") : kind === "approval" ? tr("承認", "Approval") : tr("質問", "Question")}</Chip>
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
                {tr("全文を表示", "Show full text")}
              </Button>
            ) : null}
            {question.recommendation ? <p className="text-xs text-muted-foreground">{tr("おすすめ", "Recommended")}: {str(question.recommendation)}</p> : null}
            {kind === "approval" ? (
              <p className="text-xs text-muted-foreground">{tr("承認の質問はマネージャーの画面（Ctrl+R）で回答します。", "Answer approval questions in the manager screen (Ctrl+R).")}</p>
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
                  <Input value={text} onChange={(event) => setAnswers({ ...answers, [id]: event.target.value })} placeholder={kind === "operation_request" ? tr("結果のメモ（任意）", "Note on the result (optional)") : tr("回答を入力", "Enter an answer")} aria-label={tr("回答", "Answer")} />
                  {kind === "operation_request" ? (
                    <>
                      <Button type="button" size="sm" disabled={busy} onClick={() => void send(id, { report: "completed", text })}>
                        {tr("完了した", "Done")}
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void send(id, { report: "unable", text })}>
                        {tr("できなかった", "Could not do it")}
                      </Button>
                    </>
                  ) : (
                    <Button type="submit" size="sm" disabled={busy || text.trim() === ""}>
                      {tr("回答", "Answer")}
                    </Button>
                  )}
                </form>
              </>
            )}
            <ConfirmButton
              label={tr("取り下げる", "Withdraw")}
              icon="Trash2"
              prompt={tr("この質問を取り下げます（不要になった場合）。", "Withdraws this question (if it is no longer needed).")}
              disabled={busy}
              onConfirm={() =>
                void act(`withdraw-${id}`, async () => {
                  await call("takt_withdraw_goal_question", { questionId: id, reason: text.trim() || tr("GUI から取り下げ", "Withdrawn from the GUI") });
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
          <summary className="cursor-pointer text-xs text-muted-foreground">{tr(`回答済み・取り下げ済み（${settled.length}）`, `Answered / withdrawn (${settled.length})`)}</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {settled.map((question) => (
              <li key={str(question.id)} className="rounded border border-border bg-background p-2">
                <div className="text-muted-foreground">
                  {str(question.status) === "answered" ? tr("回答済み", "Answered") : tr("取り下げ", "Withdrawn")} · {firstLine(question.body)}
                </div>
                {(question.answer as Json | undefined)?.text ? (
                  <div className="mt-0.5">
                    → {str((question.answer as Json).text)}
                    {(question.answer as Json).answeredBy ? (
                      <span className="ml-1.5 text-muted-foreground">{str((question.answer as Json).answeredBy) === "director" ? tr("（ディレクターが回答）", "(answered by the director)") : tr("（あなたが回答）", "(answered by you)")}</span>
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
      ? tr(
          `${root} のゴール「${objective}」（${goalId}）はお任せします。通常の質問には今後ディレクターが回答してください。`,
          `I leave the goal "${objective}" (${goalId}) in ${root} to you. From now on, the director should answer its routine questions.`,
        )
      : tr(
          `${root} のゴール「${objective}」（${goalId}）は自分で対応します。今後の質問は私に回してください。`,
          `I will handle the goal "${objective}" (${goalId}) in ${root} myself. Please route its questions to me from now on.`,
        );
    const head = toDirector
      ? tr("このゴールの通常の質問をディレクターに任せます（権限の許可、取り消せない操作、合意内容の変更などは引き続きあなたに届きます）。", "Routine questions for this goal will be left to the director (permission grants, irreversible operations, changes to agreed content and the like will still come to you).")
      : tr("このゴールの質問を、あなたが回答する設定に戻します。", "Questions for this goal will go back to being answered by you.");
    if (!window.confirm(`${head}\n\n${tr("ディレクターに次のメッセージを送ります（AI を使います）:", "This sends the following message to the director (uses AI):")}\n\n${text}`)) return;
    void run("route", async () => {
      setNotice(null);
      const result = await rpc.call("director_tell", { projectId, text });
      if (!result.accepted) setError(result.message);
      else setNotice(tr("ディレクターに送りました。返事は TAKT Director のチャットに届きます。", "Sent to the director. The reply will arrive in the TAKT Director chat."));
    });
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <Chip tone="muted">{origin === "director" ? tr("ディレクターが作成", "Created by the director") : tr("マネージャーが作成", "Created by the manager")}</Chip>
      <Chip tone={route === "director" ? "ok" : "muted"}>{tr("質問の担当", "Question owner")}: {route === "director" ? tr("ディレクター", "Director") : tr("あなた", "You")}</Chip>
      {!finished ? (
        <Button size="sm" variant="ghost" disabled={busy !== null || !root} onClick={switchRoute}>
          {toDirector ? tr("質問をディレクターに任せる", "Leave questions to the director") : tr("質問に自分で回答する", "Answer questions myself")}
        </Button>
      ) : null}
      {notice ? (
        <>
          <span className="text-muted-foreground">{notice}</span>
          <Button size="sm" variant="outline" disabled={chat.isOpening("director")} onClick={() => chat.open("director", projectId)}>
            {chat.isOpening("director") ? <ChatIcon opening /> : null}
            {tr("ディレクターを開く", "Open director")}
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
          {tr("ゴール一覧", "Goal list")}
        </Button>
        <div className="mt-3">{action.error ? <ErrorLine error={action.error} /> : <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>}</div>
      </>
    );
  }
  const status = str(goal.status);
  const execution = executionStatus()[str(goal.executionStatus)];
  const pendingQuestions = Number(goal.pendingQuestionCount) || 0;
  const completedTasks = (tasks ?? []).filter((task) => str(task.status) === "completed" && task.mergeTask !== true);

  return (
    <>
      <Button size="sm" variant="outline" onClick={onBack}>
        <Icon name="ChevronRight" className="size-3.5 rotate-180" />
        {tr("ゴール一覧", "Goal list")}
      </Button>
      <div className="mt-3 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={status === "completed" ? "muted" : "ok"}>{goalStatus()[status] ?? status}</Chip>
          {execution ? <Chip tone={execution.tone}>{execution.label}</Chip> : null}
          <span className="min-w-[min(100%,10rem)] flex-1 break-words font-medium">{firstLine(goal.objective) || goalId}</span>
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
            { id: "overview", label: tr("概要", "Overview") },
            { id: "tasks", label: `${tr("タスク", "Tasks")}${tasks ? ` ${tasks.length}` : ""}` },
            { id: "changes", label: tr("変更", "Changes") },
            { id: "records", label: tr("記録", "Records") },
            { id: "questions", label: tr("質問", "Questions"), badge: pendingQuestions },
          ]}
        />
      </div>
      <ErrorLine error={action.error} />
      {result ? (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
            <span>{tr("結果", "Result")}</span>
            <button type="button" className={`hover:text-foreground ${TEXT_TAP_TARGET_CLASS}`} onClick={() => setResult(null)}>
              {tr("閉じる", "Close")}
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
              <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
            ) : tasks.length === 0 ? (
              <EmptyState>{tr("このゴールのタスクはありません。", "This goal has no tasks.")}</EmptyState>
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
                label={tr("見る対象", "View")}
                options={[{ value: "", label: tr("ゴール全体（統合先との差）", "Whole goal (difference from the target)") }, ...completedTasks.map((task) => ({ value: str(task.name), label: `${tr("タスク", "Task")}: ${str(task.summary) || str(task.name)}` }))]}
              />
            </div>
            <Section title={tr("差分", "Diff")}>
              <div className="rounded-lg border border-border bg-card p-3">
                <DiffView key={diffTask} call={call} taskName={diffTask || undefined} />
              </div>
            </Section>
            <Section title={tr("履歴", "History")}>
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

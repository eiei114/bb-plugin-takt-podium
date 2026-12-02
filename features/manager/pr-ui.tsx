// PR flows: pick a pull request, then run `takt merge` or `takt caccia` as a job with a live log.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { PrFlow, PrItem, PrJob } from "./contract";
import { EmptyState, ErrorLine, errorText, formatTime, Section, Select, Textarea, useAction, type Rpc, useCachedState } from "../../lib/ui";
import { Chip, ConfirmButton, Field, JobLog } from "./parts";
import { tr } from "../../lib/i18n";
import { lang } from "../../lib/lang";

const workflowOptions = () => [
  { value: "", label: tr("既定（マージまで進める）", "Default (go through to merge)") },
  { value: "merge-prepare", label: tr("merge-prepare（マージ直前まで準備）", "merge-prepare (prepare up to just before merging)") },
  { value: "merge-review", label: tr("merge-review（レビューコメントのみ）", "merge-review (review comments only)") },
  { value: "merge-review-fix", label: tr("merge-review-fix（修正してマージ・並列レビュー）", "merge-review-fix (fix and merge, parallel review)") },
  { value: "merge-review-fix-simple", label: tr("merge-review-fix-simple（既定と同じ）", "merge-review-fix-simple (same as default)") },
  { value: "merge-review-ci", label: tr("merge-review-ci（CI が成功した PR のみ）", "merge-review-ci (only PRs whose CI passed)") },
];

type MergeFlow = Extract<PrFlow, { flow: "merge" }>;

function workflowOf(value: string): MergeFlow["workflow"] {
  // The options above are the allowed names; the host validates again.
  return value === "" ? undefined : (value as MergeFlow["workflow"]);
}

function mergeEffect(workflow: string): string {
  if (workflow === "merge-prepare") return tr("PR をマージ直前まで整えます（マージはしません）", "Gets the PR ready right before merging (does not merge)");
  if (workflow === "merge-review") return tr("レビューして評価コメントを PR に付けます（コードは変えません）", "Reviews and leaves an evaluation comment on the PR (does not change code)");
  if (workflow === "merge-review-ci") return tr("CI が成功済みの PR をレビューし、評価コメントを付けます", "Reviews PRs whose CI has passed and leaves an evaluation comment");
  return tr("PR を最新の base に同期し、必要なら修正を push し、CI が通ればマージします", "Syncs the PR with the latest base, pushes fixes if needed, and merges once CI passes");
}

const checkChip = (): Record<PrItem["checks"], { label: string; tone: "ok" | "warn" | "bad" | "muted" }> => ({
  success: { label: tr("CI 成功", "CI passed"), tone: "ok" },
  failure: { label: tr("CI 失敗", "CI failed"), tone: "bad" },
  pending: { label: tr("CI 実行中", "CI running"), tone: "warn" },
  none: { label: tr("CI なし", "No CI"), tone: "muted" },
});

function JobCard({ job, onStop, busy }: { job: PrJob; onStop: () => void; busy: boolean }) {
  const failed = !job.running && job.exitCode !== null && job.exitCode !== 0;
  return (
    <div className="rounded-lg border border-border bg-card p-3 text-sm">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-medium">takt {job.mode}</span>
        {job.running ? <Chip tone="ok">{tr("実行中", "Running")}</Chip> : job.exitCode === 0 ? <Chip>{tr("完了", "Completed")}</Chip> : failed ? <Chip tone="bad">{tr(`失敗（終了コード ${job.exitCode}）`, `Failed (exit code ${job.exitCode})`)}</Chip> : <Chip tone="warn">{tr("終了（結果不明）", "Ended (result unknown)")}</Chip>}
        {job.startedAt ? <span className="text-xs text-muted-foreground">{tr(`${formatTime(job.startedAt)} 開始`, `Started ${formatTime(job.startedAt)}`)}</span> : null}
        {job.running ? (
          <span className="ml-auto">
            <ConfirmButton label={tr("停止", "Stop")} icon="Square" variant="destructive" prompt={tr("実行を中断します。PR に途中の変更やコメントが残ることがあります。", "This interrupts the run. Partial changes or comments may remain on the PR.")} confirmLabel={tr("中断する", "Interrupt")} disabled={busy} onConfirm={onStop} />
          </span>
        ) : null}
      </div>
      <JobLog lines={job.tail} />
    </div>
  );
}

export function PrPanel({ rpc, projectId, refreshKey }: { rpc: Rpc; projectId: string; refreshKey: number }) {
  const [prs, setPrs] = useCachedState<PrItem[]>(`prs:${projectId}`);
  const [listError, setListError] = useState<string | null>(null);
  const [job, setJob] = useState<PrJob | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [manualNumber, setManualNumber] = useState("");
  const [workflow, setWorkflow] = useState("");
  const [text, setText] = useState("");
  const [author, setAuthor] = useState("");
  const [labels, setLabels] = useState("");
  const [base, setBase] = useState("");
  const [head, setHead] = useState("");
  const [managed, setManaged] = useState(false);
  const [forks, setForks] = useState(false);
  const [drafts, setDrafts] = useState(false);
  const [concurrency, setConcurrency] = useState("");
  const action = useAction();

  const [prsLoading, setPrsLoading] = useState(false);
  const prsSeq = useRef(0);
  const loadPrs = useCallback(() => {
    setPrsLoading(true);
    const seq = ++prsSeq.current;
    rpc.call("pr_list", { projectId }).finally(() => seq === prsSeq.current && setPrsLoading(false)).then(
      (result) => {
        if (seq !== prsSeq.current) return;
        setPrs(result.prs);
        setListError(result.error);
        // Start from the recommended one (yours, or with CodeRabbit comments to address).
        setSelected((current) => current ?? result.prs.find((pr) => pr.recommended)?.number ?? null);
      },
      (cause) => {
        if (seq !== prsSeq.current) return;
        setPrs([]);
        setListError(errorText(cause));
      },
    );
  }, [rpc, projectId]);
  // A status poll that was sent before a start/stop finished must not overwrite the newer job state.
  const jobSeq = useRef(0);
  const loadJob = useCallback(() => {
    const seq = jobSeq.current;
    rpc.call("pr_job_status", { projectId }).then(
      (value) => seq === jobSeq.current && setJob(value),
      (cause) => seq === jobSeq.current && action.setError(errorText(cause)),
    );
  }, [rpc, projectId, action.setError]);
  useEffect(() => {
    setJob(null);
    return () => {
      jobSeq.current++;
    };
  }, [projectId]);
  useEffect(() => {
    loadPrs();
    return () => {
      prsSeq.current++;
    };
  }, [loadPrs]);
  useEffect(() => {
    loadJob();
  }, [loadJob, refreshKey]);
  const running = job?.running === true;
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(loadJob, 2000);
    return () => window.clearInterval(timer);
  }, [running, loadJob]);

  const start = (flow: PrFlow) =>
    action.run("start", async () => {
      jobSeq.current++;
      const started = await rpc.call("pr_job_start", { projectId, flow });
      jobSeq.current++;
      setJob(started);
    });

  const manual = /^\d+$/.test(manualNumber.trim()) ? Number(manualNumber.trim()) : null;
  const target = manual ?? selected;
  const labelList = labels.split(",").map((label) => label.trim()).filter((label) => label !== "");
  const concurrencyValue = /^\d+$/.test(concurrency.trim()) ? Number(concurrency.trim()) : undefined;
  const hasCondition = text.trim() !== "" || author.trim() !== "" || labelList.length > 0 || base.trim() !== "" || head.trim() !== "" || managed;

  return (
    <>
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
        {lang() === "ja" ? (
          <>
            <code>takt merge</code> は PR を同期・レビュー・修正して、既定ではマージまで進めます。<code>takt caccia</code> は CodeRabbit の指摘に対応します。どちらも <strong>AI を使い</strong>、GitHub に push・コメント・マージします（<code>gh</code> の認証が必要です）。一度に 1 つだけ実行できます。
          </>
        ) : (
          <>
            <code>takt merge</code> syncs, reviews and fixes a PR, and by default goes through to merging it. <code>takt caccia</code> addresses CodeRabbit's findings. Both <strong>use AI</strong> and push, comment and merge on GitHub (<code>gh</code> authentication is required). Only one can run at a time.
          </>
        )}
      </div>

      {job && (job.mode !== null || job.running) ? (
        <Section title={tr("実行", "Run")}>
          <JobCard job={job} busy={action.busy !== null} onStop={() => void action.run("stop", async () => {
            jobSeq.current++;
            const stopped = await rpc.call("pr_job_stop", { projectId });
            jobSeq.current++;
            setJob(stopped);
          })} />
        </Section>
      ) : null}
      <ErrorLine error={action.error} />

      <Section
        title={tr("PR を選ぶ", "Choose a PR")}
        actions={
          <Button size="sm" variant="outline" onClick={loadPrs} disabled={prsLoading}>
            <Icon name={prsLoading ? "Spinner" : "ArrowReloadHorizontal"} className={cn("size-3.5", prsLoading && "animate-spin")} />
            {tr("更新", "Refresh")}
          </Button>
        }
      >
        {prs === null ? (
          <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
        ) : listError ? (
          <EmptyState>
            <span className="whitespace-pre-wrap break-words">{listError}</span>
            <br />
            {tr("PR 番号は下の欄に直接入力できます。", "You can enter the PR number directly in the field below.")}
          </EmptyState>
        ) : prs.length === 0 ? (
          <EmptyState>{tr("開いている PR はありません。", "No open PRs.")}</EmptyState>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            {prs.map((pr) => (
              <li key={pr.number} className="border-b border-border last:border-b-0">
                <button
                  type="button"
                  aria-pressed={selected === pr.number}
                  onClick={() => {
                    setSelected(selected === pr.number ? null : pr.number);
                    setManualNumber("");
                  }}
                  className={cn("flex w-full flex-col gap-1 px-3 py-2 text-left text-sm hover:bg-muted/50", selected === pr.number && manual === null ? "bg-primary/10" : "")}
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="shrink-0 text-xs text-muted-foreground">#{pr.number}</span>
                    <span className="min-w-[min(100%,10rem)] flex-1 truncate font-medium">{pr.title}</span>
                    {pr.recommended ? <Chip tone="ok">{tr("おすすめ", "Recommended")}</Chip> : null}
                    {pr.mine ? <Chip>{tr("あなたの PR", "Your PR")}</Chip> : null}
                    {pr.coderabbit === "changes" ? <Chip tone="warn">{tr("CodeRabbit: 修正の指摘", "CodeRabbit: changes requested")}</Chip> : pr.coderabbit === "commented" ? <Chip tone="warn">{tr("CodeRabbit: コメントあり", "CodeRabbit: has comments")}</Chip> : pr.coderabbit === "approved" ? <Chip>{tr("CodeRabbit: 承認", "CodeRabbit: approved")}</Chip> : null}
                    {pr.isDraft ? <Chip>draft</Chip> : null}
                    <Chip tone={checkChip()[pr.checks].tone}>{checkChip()[pr.checks].label}</Chip>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{pr.author}</span>
                    <span>
                      {pr.headRefName} → {pr.baseRefName}
                    </span>
                    {pr.mergeable === "CONFLICTING" ? <span className="text-destructive">{tr("競合あり", "Has conflicts")}</span> : null}
                    {pr.reviewDecision ? <span>{pr.reviewDecision}</span> : null}
                    {pr.labels.map((label) => (
                      <Chip key={label}>{label}</Chip>
                    ))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={tr("この PR に実行", "Run on this PR")}>
        <div className="space-y-3 rounded-lg border border-border bg-card p-3 text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={tr("PR 番号", "PR number")} hint={selected !== null && manual === null ? tr(`一覧で選択中: #${selected}`, `Selected in the list: #${selected}`) : tr("一覧から選ぶか、番号を入力してください", "Choose from the list or enter a number")}>
              <Input value={manualNumber} onChange={(event) => setManualNumber(event.target.value.replace(/^#/, "").split(/\s/)[0] ?? "")} placeholder={tr("例: 123", "e.g. 123")} inputMode="numeric" list="takt-open-prs" />
              <datalist id="takt-open-prs">
                {(prs ?? []).map((pr) => (
                  <option key={pr.number} value={String(pr.number)}>{`#${pr.number} ${pr.recommended ? "★ " : ""}${pr.title}`}</option>
                ))}
              </datalist>
            </Field>
            <Field label={tr("merge の workflow", "Merge workflow")}>
              <Select value={workflow} onChange={setWorkflow} label={tr("merge の workflow", "Merge workflow")} options={workflowOptions()} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              label={target !== null ? `takt merge #${target}` : "takt merge"}
              icon="GitMerge"
              prompt={tr(`#${target ?? "?"}: ${mergeEffect(workflow)}。AI を使い、GitHub に変更を加えます。`, `#${target ?? "?"}: ${mergeEffect(workflow)}. Uses AI and makes changes on GitHub.`)}
              confirmLabel={tr("merge を実行", "Run merge")}
              disabled={target === null || running || action.busy !== null}
              onConfirm={() => void start({ flow: "merge", pr: target ?? 1, labels: [], managedByTakt: false, includeForks: false, includeDraft: false, workflow: workflowOf(workflow) })}
            />
            <ConfirmButton
              label={target !== null ? `takt caccia #${target}` : "takt caccia"}
              icon="MessageSquare"
              prompt={tr(`#${target ?? "?"}: CodeRabbit の指摘を待ち、未解決のスレッドに AI で対応して push し、スレッドを解決します（最大 30 分ほど待つことがあります）。`, `#${target ?? "?"}: Waits for CodeRabbit's findings, addresses unresolved threads with AI, pushes, and resolves the threads (it may wait up to about 30 minutes).`)}
              confirmLabel={tr("caccia を実行", "Run caccia")}
              disabled={target === null || running || action.busy !== null}
              onConfirm={() => void start({ flow: "caccia", pr: target ?? 1 })}
            />
          </div>
          {running ? <p className="text-xs text-muted-foreground">{tr("別の処理が実行中です。終了するか停止してから始めてください。", "Another run is in progress. Wait for it to finish or stop it before starting.")}</p> : null}
        </div>
      </Section>

      <details className="mt-5 rounded-lg border border-border bg-card">
        <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{tr("条件で選んで merge（複数の PR）", "Merge by conditions (multiple PRs)")}</summary>
        <div className="space-y-3 border-t border-border p-3 text-sm">
          <p className="text-xs text-muted-foreground">
            {tr("選択テキストを書くと、AI が各 PR のタイトル・本文・ラベル・ブランチ名・変更ファイル名から対象を選びます（diff は見ません）。下の条件は先に候補を絞ります。条件を一つも指定しないと実行できません。draft と fork は既定で除外されます。", "Write a selection text and the AI picks targets from each PR's title, body, labels, branch names and changed file names (it does not look at the diff). The conditions below narrow the candidates first. You cannot run without specifying at least one condition. Drafts and forks are excluded by default.")}
          </p>
          <Field label={tr("選択テキスト（AI）", "Selection text (AI)")} hint={tr("例: プロンプトの変更以外すべて", "e.g. everything except prompt changes")}>
            <Textarea rows={2} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={tr("作者（login）", "Author (login)")}>
              <Input value={author} onChange={(event) => setAuthor(event.target.value)} />
            </Field>
            <Field label={tr("ラベル（カンマ区切り。すべてに一致する PR）", "Labels (comma-separated; PRs matching all)")}>
              <Input value={labels} onChange={(event) => setLabels(event.target.value)} />
            </Field>
            <Field label={tr("base ブランチ", "Base branch")}>
              <Input value={base} onChange={(event) => setBase(event.target.value)} />
            </Field>
            <Field label={tr("head ブランチ（* が使えます）", "Head branch (* wildcards allowed)")}>
              <Input value={head} onChange={(event) => setHead(event.target.value)} />
            </Field>
            <Field label={tr("同時実行数（1〜8）", "Concurrency (1-8)")}>
              <Input value={concurrency} onChange={(event) => setConcurrency(event.target.value)} inputMode="numeric" placeholder={tr("既定 2", "Default 2")} />
            </Field>
            <Field label="workflow">
              <Select value={workflow} onChange={setWorkflow} label={tr("merge の workflow（条件）", "Merge workflow (conditions)")} options={workflowOptions()} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-4 text-xs">
            {(
              [
                [tr("TAKT が作成した PR のみ", "Only PRs created by TAKT"), managed, setManaged],
                [tr("fork を含める", "Include forks"), forks, setForks],
                [tr("draft を含める", "Include drafts"), drafts, setDrafts],
              ] as const
            ).map(([label, value, set]) => (
              <label key={label} className="flex items-center gap-2">
                <Checkbox checked={value} onCheckedChange={(checked) => set(checked === true)} />
                {label}
              </label>
            ))}
          </div>
          <ConfirmButton
            label={tr("選択して merge", "Select and merge")}
            icon="GitMerge"
            prompt={tr(`条件に合う PR を選び（AI）、選ばれた PR すべてに実行します。${mergeEffect(workflow)}。確認なしで始まります。`, `Selects PRs matching the conditions (AI) and runs on every selected PR. ${mergeEffect(workflow)}. It starts without further confirmation.`)}
            confirmLabel={tr("merge を実行", "Run merge")}
            disabled={!hasCondition || running || action.busy !== null}
            onConfirm={() =>
              void start({
                flow: "merge",
                labels: labelList,
                managedByTakt: managed,
                includeForks: forks,
                includeDraft: drafts,
                ...(text.trim() !== "" ? { text: text.trim() } : {}),
                ...(author.trim() !== "" ? { author: author.trim() } : {}),
                ...(base.trim() !== "" ? { base: base.trim() } : {}),
                ...(head.trim() !== "" ? { head: head.trim() } : {}),
                ...(concurrencyValue !== undefined ? { concurrency: concurrencyValue } : {}),
                workflow: workflowOf(workflow),
              })
            }
          />
        </div>
      </details>
    </>
  );
}

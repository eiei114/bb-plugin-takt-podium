// Goals: list → detail, creating a goal, goal proposals and standalone inquiries.
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  callAllPages, callTakt, EmptyState, ErrorLine, errorText, firstLine, formatTime, Section, Select, str, Textarea, useAction,
  type Json, type Rpc,
} from "../../lib/ui";
import { GoalDetail } from "./goals-detail";
import { Chip, ConfirmButton, Field, splitLines } from "./parts";
import { useOpenTerminal } from "./runtime-ui";

const GOAL_STATUS: Record<string, string> = { created: "進行中", awaiting_merge: "マージ待ち", completed: "完了" };

function CreateGoal({ rpc, projectId, onCreated, onCancel }: { rpc: Rpc; projectId: string; onCreated: (id: string) => void; onCancel: () => void }) {
  const [objective, setObjective] = useState("");
  const [criteria, setCriteria] = useState("");
  const [constraints, setConstraints] = useState("");
  const [outOfScope, setOutOfScope] = useState("");
  const [startBranch, setStartBranch] = useState("");
  const [integrationBranch, setIntegrationBranch] = useState("");
  const action = useAction();
  const criteriaList = splitLines(criteria);

  const create = () =>
    action.run("create", async () => {
      const id = crypto.randomUUID();
      await callTakt(rpc, projectId, "takt_create_goal", {
        id,
        objective: objective.trim(),
        acceptanceCriteria: criteriaList,
        constraints: splitLines(constraints),
        outOfScope: splitLines(outOfScope),
        ...(startBranch.trim() !== "" ? { startBranch: startBranch.trim() } : {}),
        ...(integrationBranch.trim() !== "" ? { integrationBranch: integrationBranch.trim() } : {}),
      });
      onCreated(id);
    });

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3 text-sm">
      <p className="text-xs text-muted-foreground">
        ゴールをここで直接登録します（AI は使いません）。マネージャーと相談して決めたい場合は、一覧の「マネージャーと相談」から会話し、 <code>/make-goal</code> で提案を作ると承認待ちに表示されます。
      </p>
      <Field label="目的（何を実現するか）">
        <Textarea rows={4} value={objective} onChange={(event) => setObjective(event.target.value)} />
      </Field>
      <Field label="受け入れ条件（1行に1つ、1つ以上）" hint="達成を確認できる条件を書いてください">
        <Textarea rows={4} value={criteria} onChange={(event) => setCriteria(event.target.value)} />
      </Field>
      <Field label="制約（1行に1つ）">
        <Textarea rows={3} value={constraints} onChange={(event) => setConstraints(event.target.value)} />
      </Field>
      <Field label="対象外（1行に1つ）">
        <Textarea rows={3} value={outOfScope} onChange={(event) => setOutOfScope(event.target.value)} />
      </Field>
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">ブランチを指定する（省略すると現在のブランチ）</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Field label="開始ブランチ">
            <Input value={startBranch} onChange={(event) => setStartBranch(event.target.value)} />
          </Field>
          <Field label="統合先ブランチ">
            <Input value={integrationBranch} onChange={(event) => setIntegrationBranch(event.target.value)} />
          </Field>
        </div>
      </details>
      <ErrorLine error={action.error} />
      <div className="flex gap-2">
        <Button size="sm" disabled={action.busy !== null || objective.trim() === "" || criteriaList.length === 0} onClick={() => void create()}>
          ゴールを登録
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          やめる
        </Button>
      </div>
    </div>
  );
}

function Proposals({ rpc, projectId, proposals, onChanged }: { rpc: Rpc; projectId: string; proposals: Json[]; onChanged: () => void }) {
  const action = useAction();
  // Proposals already decided stay hidden until the reloaded list drops them, so they cannot be decided twice.
  const [decided, setDecided] = useState<string[]>([]);
  const proposalKey = (proposal: Json) => `${str(proposal.conversationId)}-${str(proposal.revision)}`;
  const decide = (proposal: Json, approve: boolean) =>
    action.run(approve ? "approve" : "reject", async () => {
      await callTakt(rpc, projectId, approve ? "takt_approve_goal_proposal" : "takt_reject_goal_proposal", {
        revision: proposal.revision,
        conversationId: proposal.conversationId,
      });
      setDecided((current) => [...current, proposalKey(proposal)]);
      onChanged();
    });
  const pending = proposals.filter((proposal) => !decided.includes(proposalKey(proposal)));
  if (pending.length === 0) return null;
  return (
    <Section title="承認待ちのゴール提案">
      <ul className="space-y-2">
        {pending.map((proposal) => {
          const fields = (proposal.fields as Json[] | undefined) ?? [];
          const objective = fields.find((field) => str(field.path) === "summary.objective");
          return (
            <li key={`${str(proposal.conversationId)}-${str(proposal.revision)}`} className="rounded-lg border border-border bg-card p-3 text-sm">
              <Markdown content={str(objective?.preview ?? objective?.text ?? JSON.stringify(fields).slice(0, 600))} />
              <div className="mt-2 flex gap-2">
                <ConfirmButton label="承認してゴールにする" variant="default" prompt="この提案をゴールとして登録します（AI は使いません）。" confirmLabel="登録する" disabled={action.busy !== null} onConfirm={() => void decide(proposal, true)} />
                <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={() => void decide(proposal, false)}>
                  却下
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorLine error={action.error} />
    </Section>
  );
}

function Inquiries({ rpc, projectId, inquiries, onChanged }: { rpc: Rpc; projectId: string; inquiries: Json[]; onChanged: () => void }) {
  const action = useAction();
  const [reason, setReason] = useState("");
  const [withdrawn, setWithdrawn] = useState<string[]>([]);
  const open = inquiries.filter((inquiry) => !withdrawn.includes(str(inquiry.id)));
  if (open.length === 0) return null;
  return (
    <Section title="ゴールに紐づかない問い合わせ">
      <p className="mb-2 text-xs text-muted-foreground">マネージャーからの未回答の問い合わせです。回答はマネージャーの画面（Ctrl+R）で行います。不要になったものはここで取り下げられます。</p>
      <ul className="space-y-2">
        {open.map((inquiry) => (
          <li key={str(inquiry.id)} className="rounded-lg border border-border bg-card p-3 text-sm">
            <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
              <Chip>{str(inquiry.kind) || "question"}</Chip>
              <span>{formatTime(inquiry.createdAt)}</span>
            </div>
            <Markdown content={str(inquiry.body)} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input className="max-w-xs" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="取り下げの理由" aria-label="取り下げの理由" />
              <ConfirmButton
                label="取り下げる"
                icon="Trash2"
                prompt="この問い合わせを取り下げます。"
                disabled={action.busy !== null}
                onConfirm={() =>
                  void action.run("withdraw", async () => {
                    await callTakt(rpc, projectId, "takt_withdraw_standalone_inquiry", { id: str(inquiry.id), reason: reason.trim() || "GUI から取り下げ" });
                    setWithdrawn((current) => [...current, str(inquiry.id)]);
                    onChanged();
                  })
                }
              />
            </div>
          </li>
        ))}
      </ul>
      <ErrorLine error={action.error} />
    </Section>
  );
}

export function GoalsPanel({ rpc, projectId, refreshKey, onChat }: { rpc: Rpc; projectId: string; refreshKey: number; onChat: (prompt: string, title: string) => void }) {
  const [view, setView] = useState<{ kind: "list" } | { kind: "create" } | { kind: "goal"; id: string }>({ kind: "list" });
  const [goals, setGoals] = useState<Json[] | null>(null);
  const [proposals, setProposals] = useState<Json[]>([]);
  const [inquiries, setInquiries] = useState<Json[]>([]);
  const [state, setState] = useState("open");
  const [version, setVersion] = useState(0);
  const action = useAction();
  const openTerminal = useOpenTerminal(rpc, projectId);

  // Only the latest load may write state (project / filter switches, quick reloads).
  const loadSeq = useRef(0);
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current;
    callAllPages<Json>(rpc, projectId, "takt_list_goals", "goals", { state }).then((value) => current() && setGoals(value), (cause) => current() && action.setError(errorText(cause)));
    callTakt<Json>(rpc, projectId, "takt_list_goal_proposals").then(
      (result) => current() && setProposals((result.proposals as Json[] | undefined) ?? []),
      () => current() && setProposals([]),
    );
    callAllPages<Json>(rpc, projectId, "takt_list_standalone_inquiries", "inquiries").then((value) => current() && setInquiries(value), () => current() && setInquiries([]));
  }, [rpc, projectId, state, action.setError]);
  useEffect(() => {
    load();
    return () => {
      loadSeq.current++;
    };
  }, [load, refreshKey, version]);
  const reload = useCallback(() => setVersion((current) => current + 1), []);

  if (view.kind === "goal") {
    return <GoalDetail rpc={rpc} projectId={projectId} goalId={view.id} refreshKey={refreshKey} onBack={() => setView({ kind: "list" })} onChanged={reload} />;
  }
  if (view.kind === "create") {
    return (
      <CreateGoal
        rpc={rpc}
        projectId={projectId}
        onCancel={() => setView({ kind: "list" })}
        onCreated={(id) => {
          reload();
          setView({ kind: "goal", id });
        }}
      />
    );
  }

  return (
    <>
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
        ゴールは大きな目的で、マネージャーが複数のタスクに分けて進めます。ここで直接登録するか、マネージャーと相談して提案を作り、承認すると始まります。
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setView({ kind: "create" })}>
            <Icon name="Plus" className="size-3.5" />
            ゴールを作る
          </Button>
          <Button size="sm" variant="outline" onClick={() => void action.run("manager", () => openTerminal("takt manager", ["takt", "manager"]))}>
            <Icon name="Terminal" className="size-3.5" />
            マネージャーと相談（端末・AI）
          </Button>
          <Button size="sm" variant="outline" onClick={() => onChat("このプロジェクトでゴールにしたいことを相談させてください。", "ゴールの相談")}>
            <Icon name="MessageSquare" className="size-3.5" />
            TAKT チャットで相談
          </Button>
        </div>
      </div>
      <ErrorLine error={action.error} />

      <Proposals rpc={rpc} projectId={projectId} proposals={proposals} onChanged={reload} />

      <Section
        title="goal"
        actions={
          <Select
            value={state}
            onChange={setState}
            label="ゴールの状態"
            options={[
              { value: "open", label: "進行中" },
              { value: "finished", label: "終了" },
              { value: "all", label: "すべて" },
            ]}
          />
        }
      >
        {goals === null ? (
          <EmptyState>読み込み中…</EmptyState>
        ) : goals.length === 0 ? (
          <EmptyState>ゴールはありません。</EmptyState>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            {goals.map((goal) => {
              const execution = str(goal.executionStatus);
              return (
                <li key={str(goal.id)} className="border-b border-border last:border-b-0">
                  <button type="button" onClick={() => setView({ kind: "goal", id: str(goal.id) })} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
                    <Chip tone={str(goal.status) === "completed" ? "muted" : "ok"}>{GOAL_STATUS[str(goal.status)] ?? str(goal.status)}</Chip>
                    {execution && execution !== "active" ? <Chip tone={execution === "aborted" ? "bad" : "warn"}>{execution === "paused" ? "一時停止" : "中止"}</Chip> : null}
                    <span className="min-w-0 flex-1 truncate font-medium">{firstLine(goal.objective) || str(goal.id)}</span>
                    {Number(goal.pendingQuestionCount) > 0 ? <Chip tone="bad">質問 {str(goal.pendingQuestionCount)}</Chip> : null}
                    <Icon name="ChevronRight" className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Inquiries rpc={rpc} projectId={projectId} inquiries={inquiries} onChanged={reload} />
    </>
  );
}

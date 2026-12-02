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
import { tr } from "../../lib/i18n";
import { lang } from "../../lib/lang";

const goalStatus = (): Record<string, string> => ({ created: tr("進行中", "In progress"), awaiting_merge: tr("マージ待ち", "Awaiting merge"), completed: tr("完了", "Completed") });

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
        {lang() === "ja" ? (
          <>ゴールをここで直接登録します（AI は使いません）。マネージャーと相談して決めたい場合は、一覧の「マネージャーと相談」から会話し、 <code>/make-goal</code> で提案を作ると承認待ちに表示されます。</>
        ) : (
          <>Register a goal directly here (no AI is used). To decide it with the manager, start a conversation from "Consult the manager" in the list; a proposal made with <code>/make-goal</code> appears under awaiting approval.</>
        )}
      </p>
      <Field label={tr("目的（何を実現するか）", "Objective (what to achieve)")}>
        <Textarea rows={4} value={objective} onChange={(event) => setObjective(event.target.value)} />
      </Field>
      <Field label={tr("受け入れ条件（1行に1つ、1つ以上）", "Acceptance criteria (one per line, at least one)")} hint={tr("達成を確認できる条件を書いてください", "Write conditions that let you confirm it is achieved")}>
        <Textarea rows={4} value={criteria} onChange={(event) => setCriteria(event.target.value)} />
      </Field>
      <Field label={tr("制約（1行に1つ）", "Constraints (one per line)")}>
        <Textarea rows={3} value={constraints} onChange={(event) => setConstraints(event.target.value)} />
      </Field>
      <Field label={tr("対象外（1行に1つ）", "Out of scope (one per line)")}>
        <Textarea rows={3} value={outOfScope} onChange={(event) => setOutOfScope(event.target.value)} />
      </Field>
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{tr("ブランチを指定する（省略すると現在のブランチ）", "Specify branches (the current branch if omitted)")}</summary>
        <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={tr("開始ブランチ", "Start branch")}>
            <Input value={startBranch} onChange={(event) => setStartBranch(event.target.value)} />
          </Field>
          <Field label={tr("統合先ブランチ", "Integration branch")}>
            <Input value={integrationBranch} onChange={(event) => setIntegrationBranch(event.target.value)} />
          </Field>
        </div>
      </details>
      <ErrorLine error={action.error} />
      <div className="flex gap-2">
        <Button size="sm" disabled={action.busy !== null || objective.trim() === "" || criteriaList.length === 0} onClick={() => void create()}>
          {tr("ゴールを登録", "Register goal")}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {tr("やめる", "Cancel")}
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
    <Section title={tr("承認待ちのゴール提案", "Goal proposals awaiting approval")}>
      <ul className="space-y-2">
        {pending.map((proposal) => {
          const fields = (proposal.fields as Json[] | undefined) ?? [];
          const objective = fields.find((field) => str(field.path) === "summary.objective");
          return (
            <li key={`${str(proposal.conversationId)}-${str(proposal.revision)}`} className="rounded-lg border border-border bg-card p-3 text-sm">
              <Markdown content={str(objective?.preview ?? objective?.text ?? JSON.stringify(fields).slice(0, 600))} />
              <div className="mt-2 flex gap-2">
                <ConfirmButton label={tr("承認してゴールにする", "Approve as goal")} variant="default" prompt={tr("この提案をゴールとして登録します（AI は使いません）。", "This registers the proposal as a goal (no AI is used).")} confirmLabel={tr("登録する", "Register")} disabled={action.busy !== null} onConfirm={() => void decide(proposal, true)} />
                <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={() => void decide(proposal, false)}>
                  {tr("却下", "Reject")}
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
    <Section title={tr("ゴールに紐づかない問い合わせ", "Inquiries not tied to a goal")}>
      <p className="mb-2 text-xs text-muted-foreground">{tr("マネージャーからの未回答の問い合わせです。回答はマネージャーの画面（Ctrl+R）で行います。不要になったものはここで取り下げられます。", "Unanswered inquiries from the manager. Answer them in the manager screen (Ctrl+R). Ones you no longer need can be withdrawn here.")}</p>
      <ul className="space-y-2">
        {open.map((inquiry) => (
          <li key={str(inquiry.id)} className="rounded-lg border border-border bg-card p-3 text-sm">
            <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
              <Chip>{str(inquiry.kind) || "question"}</Chip>
              <span>{formatTime(inquiry.createdAt)}</span>
            </div>
            <Markdown content={str(inquiry.body)} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input className="max-w-xs" value={reason} onChange={(event) => setReason(event.target.value)} placeholder={tr("取り下げの理由", "Reason for withdrawing")} aria-label={tr("取り下げの理由", "Reason for withdrawing")} />
              <ConfirmButton
                label={tr("取り下げる", "Withdraw")}
                icon="Trash2"
                prompt={tr("この問い合わせを取り下げます。", "This withdraws the inquiry.")}
                disabled={action.busy !== null}
                onConfirm={() =>
                  void action.run("withdraw", async () => {
                    await callTakt(rpc, projectId, "takt_withdraw_standalone_inquiry", { id: str(inquiry.id), reason: reason.trim() || tr("GUI から取り下げ", "Withdrawn from the GUI") });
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
        {tr("ゴールは大きな目的で、マネージャーが複数のタスクに分けて進めます。ここで直接登録するか、マネージャーと相談して提案を作り、承認すると始まります。", "A goal is a large objective that the manager splits into several tasks. Register one directly here, or consult the manager to draft a proposal and approve it to start.")}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setView({ kind: "create" })}>
            <Icon name="Plus" className="size-3.5" />
            {tr("ゴールを作る", "Create goal")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void action.run("manager", () => openTerminal("takt manager", ["takt", "manager"]))}>
            <Icon name="Terminal" className="size-3.5" />
            {tr("マネージャーと相談（端末・AI）", "Consult the manager (terminal, AI)")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onChat(tr("このプロジェクトでゴールにしたいことを相談させてください。", "I'd like to discuss what I want to make a goal in this project."), tr("ゴールの相談", "Goal consultation"))}>
            <Icon name="MessageSquare" className="size-3.5" />
            {tr("TAKT チャットで相談", "Consult in TAKT chat")}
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
            label={tr("ゴールの状態", "Goal status")}
            options={[
              { value: "open", label: tr("進行中", "In progress") },
              { value: "finished", label: tr("終了", "Finished") },
              { value: "all", label: tr("すべて", "All") },
            ]}
          />
        }
      >
        {goals === null ? (
          <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
        ) : goals.length === 0 ? (
          <EmptyState>{tr("ゴールはありません。", "No goals.")}</EmptyState>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            {goals.map((goal) => {
              const execution = str(goal.executionStatus);
              return (
                <li key={str(goal.id)} className="border-b border-border last:border-b-0">
                  <button type="button" onClick={() => setView({ kind: "goal", id: str(goal.id) })} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-left text-sm hover:bg-muted/50 max-md:pointer-coarse:py-2.5">
                    <Chip tone={str(goal.status) === "completed" ? "muted" : "ok"}>{goalStatus()[str(goal.status)] ?? str(goal.status)}</Chip>
                    {execution && execution !== "active" ? <Chip tone={execution === "aborted" ? "bad" : "warn"}>{execution === "paused" ? tr("一時停止", "Paused") : tr("中止", "Aborted")}</Chip> : null}
                    <span className="min-w-[min(100%,10rem)] flex-1 truncate font-medium">{firstLine(goal.objective) || str(goal.id)}</span>
                    {Number(goal.pendingQuestionCount) > 0 ? <Chip tone="bad">{tr("質問", "Questions")} {str(goal.pendingQuestionCount)}</Chip> : null}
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

// TAKT Director: its own sidebar entry, because TAKT's director belongs to the
// daemon of a machine — one director over every repository's manager — not to
// a project.
//
//   状態        whether the director / manager can run on the configured provider
//   人宛ての質問  every pending question routed to a person, answered here
//   manager     the managers the director knows, their goals, who answers each
//               goal's questions; prepare / remove a manager, hand a goal's
//               questions to the director or take them back (as requests to the
//               director, which TAKT requires for these)
//   依頼と通知   the director's delegations to managers and its notifications
//
// 「Director と話す」 opens the machine's one TAKT Director thread, and
// 「manager と話す」 a repository's one TAKT Manager thread (agent_chat).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown, useBbNavigate, useRpc, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../../server";
import { EmptyState, ErrorLine, errorText, formatTime, LoadingState, PROJECT_KEY, Section, Select, str, useAction, MOBILE_PAGE_CLASS, WRAP_TEXT_CLASS, type Json, type Rpc, useCachedState } from "../../lib/ui";
import type { DirectorConversation, DirectorGoal, DirectorHistory, DirectorInquiry, DirectorManager, DirectorOverview, RoleEffort } from "./contract";
import type { UpdateJobStatus } from "../update/contract";
import { tr, useLang } from "../../lib/i18n";
import { lang } from "../../lib/lang";
import { ago, WorkBadge } from "./work-ui";
import type { WorkState } from "./contract";
import { FixWithAI } from "./fix-ui";

export interface ProjectInfo {
  id: string;
  name: string;
  root: string;
  hostId: string;
  /** The computer it is on, when it is another one (through Peers). */
  machine?: string | null;
}

type ChatTarget = { repositoryDirectory?: string; managerId?: string; name?: string };
type OpenChat = (kind: "director" | "manager", projectId: string, target?: ChatTarget) => void;

/** What a chat button shows while its thread opens (on another computer it is made there, then here). */
function chatLabel(kind: "director" | "manager", target: ChatTarget): string {
  return kind === "director" ? "director" : `manager\n${target.managerId ?? target.repositoryDirectory ?? ""}`;
}

/** The chat button's icon: a spinner while its thread opens. */
export function ChatIcon({ opening }: { opening: boolean }) {
  return <Icon name={opening ? "Spinner" : "MessageSquare"} className={cn("size-3.5", opening && "animate-spin")} />;
}

/** Open the machine's TAKT Director thread or a repository's TAKT Manager thread (one each, reused). */
export function useAgentChat(rpc: Rpc) {
  const navigate = useBbNavigate();
  const [error, setError] = useState<string | null>(null);
  // One open per thread at a time: a second press (or Enter + click) while it is opening is ignored.
  const opening = useRef(new Set<string>());
  // The same, for the buttons: they show a spinner until the thread opens.
  const [pending, setPending] = useState<string[]>([]);
  const open = useCallback(
    (kind: "director" | "manager", projectId: string, target: ChatTarget = {}, fresh = false) => {
      const slot = `${kind}\n${projectId}\n${target.managerId ?? ""}\n${target.repositoryDirectory ?? ""}`;
      if (opening.current.has(slot)) return;
      opening.current.add(slot);
      const label = chatLabel(kind, target);
      setPending((current) => [...current, label]);
      const done = () => {
        opening.current.delete(slot);
        setPending((current) => {
          const index = current.indexOf(label);
          return index < 0 ? current : [...current.slice(0, index), ...current.slice(index + 1)];
        });
      };
      setError(null);
      rpc.call("agent_chat", { kind, projectId, ...target, ...(fresh ? { fresh: true } : {}) }).then(
        ({ threadId }) => {
          done();
          navigate.toThread(threadId);
        },
        (cause) => {
          done();
          setError(errorText(cause));
        },
      );
    },
    [rpc, navigate],
  );
  /** Whether the director's thread (or this manager's, or any manager's without a target) is opening. */
  const isOpening = useCallback(
    (kind: "director" | "manager", target?: ChatTarget) =>
      kind === "director" || target ? pending.includes(chatLabel(kind, target ?? {})) : pending.some((label) => label.startsWith("manager\n")),
    [pending],
  );
  return { open, error, isOpening };
}

/** Questions waiting for a person, on the TAKT Director sidebar entry. */
export function useDirectorBadge(): ExperimentalBadge | null {
  useLang();
  const rpc = useRpc<typeof rpcContract>();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const poll = () => rpc.call("director_inbox_count", {}).then((result) => !cancelled && setCount(result.count), () => undefined);
    void poll();
    const timer = setInterval(poll, 120_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rpc]);
  return count > 0 ? { count, tone: "warning", label: tr(`TAKT Director: あなた宛ての質問 ${count} 件`, `TAKT Director: ${count} ${count === 1 ? "question" : "questions"} for you`) } : null;
}

/** TAKT keeps status (created / completed) and execution (active / paused / aborted) apart. */
function goalState(goal: DirectorGoal): { label: string; finished: boolean } {
  if (goal.status === "completed") return { label: tr("完了", "Completed"), finished: true };
  if (goal.executionStatus === "aborted" || goal.status === "aborted") return { label: tr("中止", "Aborted"), finished: true };
  if (goal.executionStatus === "paused") return { label: tr("一時停止", "Paused"), finished: false };
  return { label: tr("進行中", "In progress"), finished: false };
}

function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "primary" | "warn" }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px]",
        tone === "primary" ? "bg-primary/10 text-primary" : tone === "warn" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

// ---------------------------------------------------------------------------
// Data

/** The director overview through a project on its machine; nothing until there is one. */
function useDirectorOverviewFor(rpc: Rpc, projectId: string | null, refreshKey: number) {
  const [overview, setOverview] = useCachedState<DirectorOverview>(projectId ? `director:overview:${projectId}` : null);
  useEffect(() => {
    if (!projectId) return;
    rpc.call("director_overview", { projectId }).then(setOverview, () => setOverview({ managers: [], errors: [], providers: { configured: null, configDirectory: null, director: { chat: null, effective: null, ok: false, installed: false, choices: [] }, manager: { chat: null, effective: null, ok: false, installed: false, choices: [] }, sdk: {} } }));
  }, [rpc, projectId, refreshKey]);
  return { overview };
}

export function useDirectorOverview(rpc: Rpc, projectId: string, refreshKey: number) {
  const [overview, setOverview] = useCachedState<DirectorOverview>(`director:overview:${projectId}`);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    rpc.call("director_overview", { projectId }).then(
      (next) => {
        setOverview(next);
        setError(null);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc, projectId]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  return { overview, error, load };
}

/** Send a request to the director; the reply arrives in its conversation. */
function useTell(rpc: Rpc, projectId: string, onOpenDirector: () => void) {
  const { busy, error, setError, run } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const tell = (text: string, confirmText: string) => {
    if (busy !== null) return;
    if (!window.confirm(tr(`${confirmText}\n\nディレクターに次のメッセージを送ります（AI を使います）:\n\n${text}`, `${confirmText}\n\nThis message will be sent to the director (uses AI):\n\n${text}`))) return;
    void run("tell", async () => {
      setNotice(null);
      const result = await rpc.call("director_tell", { projectId, text });
      if (!result.accepted) {
        setError(result.message);
        return;
      }
      setNotice(tr("ディレクターに送りました。返事と登録案は TAKT Director のチャットに届きます。", "Sent to the director. The reply and any proposals will arrive in the TAKT Director chat."));
    });
  };
  const view = (
    <>
      <ErrorLine error={error} />
      {notice ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{notice}</span>
          <Button size="sm" variant="outline" onClick={onOpenDirector}>
            <Icon name="MessageSquare" className="size-3.5" />
            {tr("チャットを開く", "Open chat")}
          </Button>
        </div>
      ) : null}
    </>
  );
  return { tell, busy: busy !== null, view };
}

// ---------------------------------------------------------------------------
// Tab

export function DirectorTab({
  rpc,
  projectId,
  projects,
  refreshKey,
  onOpenSettings,
}: {
  rpc: Rpc;
  /** A project on the director's machine: requests go to that machine. */
  projectId: string;
  projects: ProjectInfo[];
  refreshKey: number;
  onOpenSettings: () => void;
}) {
  const { overview, error, load } = useDirectorOverview(rpc, projectId, refreshKey);
  const chat = useAgentChat(rpc);
  const openChat: OpenChat = chat.open;
  const openDirector = useCallback(() => chat.open("director", projectId), [chat, projectId]);
  const projectFor = useCallback((repository: string) => projects.find((project) => project.root === repository) ?? null, [projects]);
  const inquiries = useMemo(() => (overview?.managers ?? []).flatMap((manager) => manager.inquiries.map((inquiry) => ({ manager, inquiry }))), [overview]);
  const navigate = useBbNavigate();
  // As last shown, while it is asked again (switching tabs remounts this).
  const [workState, setWork] = useCachedState<Record<string, WorkState>>(`director:work:${projectId}`);
  const work = workState ?? {};
  useEffect(() => {
    // The answer of another project (or an older request) must not replace this one's.
    let cancelled = false;
    rpc.call("director_work", { projectId }).then((result) => !cancelled && setWork(result.conversations), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, refreshKey, overview, setWork]);

  return (
    <div className="space-y-6">
      <StatusCard rpc={rpc} projectId={projectId} overview={overview} error={error ?? chat.error} onOpenDirector={openDirector} directorOpening={chat.isOpening("director")} onOpenSettings={onOpenSettings} onReload={load} />
      {inquiries.length > 0 ? (
        <button
          type="button"
          onClick={() => navigate.toPluginPanel("takt", { subPath: "inbox" })}
          className="flex w-full items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left text-sm hover:bg-amber-500/15"
        >
          <Icon name="Mail" className="size-4 text-amber-600 dark:text-amber-400" />
          <span className="flex-1">{tr(`あなた宛ての質問が ${inquiries.length} 件あります。受信箱で答えられます。`, `You have ${inquiries.length} ${inquiries.length === 1 ? "question" : "questions"} waiting. You can answer in the Inbox.`)}</span>
          <Icon name="ChevronRight" className="size-4 text-muted-foreground" />
        </button>
      ) : null}
      <Managers rpc={rpc} projectId={projectId} overview={overview} projects={projects} projectFor={projectFor} onOpenChat={openChat} isOpening={chat.isOpening} onOpenDirector={openDirector} work={work} />
      <HistorySection rpc={rpc} projectId={projectId} refreshKey={refreshKey} />
    </div>
  );
}

// A provider's managed SDK installed from the page: `takt install <sdk>` as a
// job of the update feature (the same as 設定 → 更新 → 管理 SDK).
type SdkProvider = "claude-sdk" | "codex" | "opencode" | "pi" | "deepseek-harness";

export function useSdkInstall(rpc: Rpc, projectId: string, onDone: () => void) {
  const [jobs, setJobs] = useState<Record<string, UpdateJobStatus>>({});
  const [error, setError] = useState<string | null>(null);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const running = Object.entries(jobs).filter(([, job]) => job.running).map(([managed]) => managed);
  const key = running.join(",");
  useEffect(() => {
    if (running.length === 0) return;
    const timer = setInterval(() => {
      for (const managed of running) {
        rpc.call("sdk_job", { projectId, provider: managed as SdkProvider }).then(
          (result) => {
            setJobs((previous) => ({ ...previous, [managed]: result.job }));
            if (!result.job.running) onDone();
          },
          () => undefined,
        );
      }
    }, 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, projectId, key, onDone]);
  const starting = useRef(new Set<string>());
  const start = useCallback(
    async (managed: string) => {
      // One install per provider: a second confirm while the first is starting or running is ignored.
      if (starting.current.has(managed) || jobsRef.current[managed]?.running) return;
      starting.current.add(managed);
      setError(null);
      try {
        const result = await rpc.call("sdk_start", { projectId, provider: managed as SdkProvider, action: "install" });
        if (!result.ok) setError(result.error ?? tr("インストールを始められませんでした", "Could not start the installation"));
        else if (result.job) setJobs((previous) => ({ ...previous, [managed]: result.job as UpdateJobStatus }));
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        starting.current.delete(managed);
      }
    },
    [rpc, projectId],
  );
  return { jobs, start, error, busy: running.length > 0 };
}

function ProviderChoices({
  check,
  sdk,
  install,
}: {
  check: DirectorOverview["providers"]["director"];
  sdk: DirectorOverview["providers"]["sdk"];
  install: ReturnType<typeof useSdkInstall>;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  // Can it run: the required providers. Runs but its SDK is missing: that one.
  const names = check.ok ? (check.effective ? [check.effective] : []) : check.choices;
  return (
    <div className="ml-5 mt-1 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-amber-600 dark:text-amber-400">{check.ok ? tr("SDK が未導入:", "SDK not installed:") : tr("必要なプロバイダ:", "Required providers:")}</span>
        {names.map((provider) => {
          const state = sdk[provider];
          const job = state?.managed ? install.jobs[state.managed] : undefined;
          const missing = state?.state === "missing";
          if (!missing) {
            return (
              <span key={provider} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5">
                <Icon name="Check" className="size-3 text-primary" />
                {provider}
                <span className="text-muted-foreground">{tr("導入済み", "installed")}</span>
              </span>
            );
          }
          if (job?.running) {
            return (
              <span key={provider} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-muted-foreground">
                <Icon name="Spinner" className="size-3 animate-spin" />
                {tr(`${provider} をインストール中…`, `Installing ${provider}…`)}
              </span>
            );
          }
          return (
            <Button key={provider} size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={install.busy} onClick={() => setConfirm(provider)}>
              <Icon name="Download" className="size-3" />
              {tr(`${provider} をインストール${state?.sizeMb ? `（約 ${state.sizeMb} MB）` : ""}`, `Install ${provider}${state?.sizeMb ? ` (about ${state.sizeMb} MB)` : ""}`)}
            </Button>
          );
        })}
      </div>
      {names.includes("opencode") ? (
        <p className="text-[11px] text-muted-foreground">{tr("opencode を使うときは、モデル（provider/model 形式、例: opencode/big-pickle）の指定も必要です。チャットで最初に聞かれ、あとから /model で変えられます。", "When using opencode, you also need to specify a model (provider/model format, e.g. opencode/big-pickle). The chat asks for it first, and you can change it later with /model.")}</p>
      ) : null}
      {confirm && sdk[confirm]?.managed ? (
        <div className="rounded-md border border-border bg-muted/40 p-2 text-xs">
          <div className="mb-1.5">
            {lang() === "ja" ? (
              <>
                <code>takt install {sdk[confirm]!.managed}</code> を実行します{sdk[confirm]!.sizeMb ? `（約 ${sdk[confirm]!.sizeMb} MB をダウンロード）` : ""}。~/.takt/{sdk[confirm]!.managed}/ に TAKT が管理する SDK が入ります。{confirm} へのログインは別途必要です。
              </>
            ) : (
              <>
                Runs <code>takt install {sdk[confirm]!.managed}</code>{sdk[confirm]!.sizeMb ? ` (downloads about ${sdk[confirm]!.sizeMb} MB)` : ""}. The SDK managed by TAKT goes into ~/.takt/{sdk[confirm]!.managed}/. You still need to log in to {confirm} separately.
              </>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                void install.start(sdk[confirm]!.managed!);
                setConfirm(null);
              }}
            >
              {tr("実行する", "Run")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
              {tr("やめる", "Cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {names.map((provider) => {
        const managed = sdk[provider]?.managed;
        const job = managed ? install.jobs[managed] : undefined;
        if (!job || (!job.running && job.exitCode === null)) return null;
        return (
          <div key={provider} className="text-xs">
            {!job.running ? (
              <div className={job.exitCode === 0 ? "text-primary" : "text-destructive"}>
                {job.exitCode === 0 ? tr(`${provider} の SDK を入れました。チャットの「プロバイダ」で選べます。`, `Installed the ${provider} SDK. You can pick it under "Provider" in the chat.`) : tr(`takt install ${managed} が失敗しました（終了コード ${job.exitCode}）`, `takt install ${managed} failed (exit code ${job.exitCode})`)}
              </div>
            ) : null}
            {job.tail.length > 1 ? (
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">{job.tail.slice(-12).join("\n")}</pre>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const EFFORT_DEFAULT = "default";

/**
 * The role's reasoning effort, saved to runtime.yaml as a profile of the
 * plugin's own (lib/role-effort.mjs). "Default" leaves it to runtime.yaml.
 */
function EffortPicker({ effort, busy, onChange }: { effort: RoleEffort | undefined; busy: boolean; onChange: (value: string | null) => void }) {
  if (!effort) return null;
  const label = tr("推論の強さ（effort）", "Reasoning effort");
  if (effort.choices.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">
        {tr(`effort: ${effort.current ?? "既定"}（${effort.provider ?? "未設定のプロバイダ"} では選べません）`, `effort: ${effort.current ?? "default"} (not available for ${effort.provider ?? "an unset provider"})`)}
      </span>
    );
  }
  const shown = effort.current ?? tr("プロバイダの既定", "provider default");
  const defaultLabel = effort.configured ? tr(`既定に戻す（runtime.yaml の設定）`, "Back to runtime.yaml's setting") : tr(`既定（${shown}）`, `Default (${shown})`);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">effort</span>
      <Select
        value={effort.configured ?? EFFORT_DEFAULT}
        disabled={busy}
        label={label}
        className="h-7 text-xs max-md:pointer-coarse:h-9"
        onChange={(next) => onChange(next === EFFORT_DEFAULT ? null : next)}
        options={[{ value: EFFORT_DEFAULT, label: defaultLabel }, ...effort.choices.map((value) => ({ value, label: value }))]}
      />
      {busy ? <Icon name="Spinner" className="size-3.5 animate-spin text-muted-foreground" /> : null}
    </span>
  );
}

/** What choosing an effort for the role also changes, said before it is chosen. */
function effortNote(role: "director" | "manager", effort: RoleEffort | undefined): string | null {
  if (!effort || effort.choices.length === 0) return null;
  const notes: string[] = [];
  if (effort.dropped && !effort.configured && effort.provider) {
    notes.push(
      tr(
        `チャットで ${effort.provider} を選んでいるため、runtime.yaml の effort は効いていません。選ぶと ${effort.provider} を runtime.yaml の${role === "director" ? "ディレクター用の設定" : " assistant 設定"}にも書きます。`,
        `The chat runs ${effort.provider}, so runtime.yaml's effort does not apply now. Choosing one also writes ${effort.provider} to runtime.yaml's ${role === "director" ? "director setting" : "assistant setting"}.`,
      ),
    );
  }
  if (role === "manager") {
    notes.push(
      tr(
        "マネージャーの effort は TAKT の assistant 設定（~/.takt/runtime.yaml）に入り、takt の対話モードと、専用の設定がないときのディレクターにも効きます（TAKT にマネージャー専用の設定がないため）。",
        "The manager's effort goes into TAKT's assistant setting (~/.takt/runtime.yaml), which takt's conversation mode and a director without its own setting also use (TAKT has no manager-only setting).",
      ),
    );
  } else if (!effort.owned) {
    notes.push(tr("ディレクター専用の設定（~/.takt/.takt/runtime.yaml）はまだなく、マネージャーと同じ assistant 設定で動いています。", "The director has no setting of its own yet (~/.takt/.takt/runtime.yaml) and runs on the same assistant setting as the manager."));
  }
  return notes.join(" ");
}

function StatusCard({
  rpc,
  projectId,
  overview,
  error,
  onOpenDirector,
  directorOpening,
  onOpenSettings,
  onReload,
}: {
  rpc: Rpc;
  projectId: string;
  overview: DirectorOverview | null;
  error: string | null;
  onOpenDirector: () => void;
  /** The director's thread is opening (a spinner on its button meanwhile). */
  directorOpening: boolean;
  onOpenSettings: () => void;
  onReload: () => void;
}) {
  const providers = overview?.providers;
  const install = useSdkInstall(rpc, projectId, onReload);
  const effortAction = useAction();
  const [effortNotice, setEffortNotice] = useState<string | null>(null);
  const setEffort = (role: "director" | "manager", effort: string | null) =>
    void effortAction.run(role, async () => {
      setEffortNotice(null);
      const result = await rpc.call("director_role_effort", { projectId, role, effort });
      if (!result.ok) {
        effortAction.setError(result.message);
        return;
      }
      setEffortNotice(result.message);
      onReload();
    });
  const row = (role: "director" | "manager", label: string, check: DirectorOverview["providers"]["director"] | undefined) => {
    const ready = check ? check.ok && check.installed : false;
    const note = effortNote(role, check?.effort);
    return (
      <div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Icon name={ready ? "Check" : "AlertTriangle"} className={cn("size-3.5", ready ? "text-primary" : "text-amber-500")} />
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground">
            {check ? `${check.effective ?? tr("未設定", "not set")}${check.chat ? tr("（チャットで選択）", " (chosen in chat)") : tr("（runtime.yaml の対話用設定）", " (conversation settings in runtime.yaml)")}` : tr("確認中…", "Checking…")}
          </span>
          <EffortPicker effort={check?.effort} busy={effortAction.busy === role} onChange={(value) => setEffort(role, value)} />
        </div>
        {note ? <p className={cn(WRAP_TEXT_CLASS, "ml-5 text-[11px] text-muted-foreground")}>{note}</p> : null}
        {check?.effort?.error ? <p className={cn(WRAP_TEXT_CLASS, "ml-5 text-[11px] text-destructive")}>{check.effort.error}</p> : null}
        {check && providers && !ready ? <ProviderChoices check={check} sdk={providers.sdk} install={install} /> : null}
      </div>
    );
  };
  return (
    <div className="rounded-lg border border-border bg-card p-3" aria-label={tr("ディレクターの状態", "Director status")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{tr("状態", "Status")}</span>
        <Chip>{tr("実験的", "Experimental")}</Chip>
        <span className={cn(WRAP_TEXT_CLASS, "text-xs text-muted-foreground")}>{tr("依頼を担当のマネージャーに割り振り、ゴールの登録案を作り、合意した範囲内の質問に答えます。人の判断が必要な質問はあなたに回します。", "Routes requests to the responsible manager, drafts goal proposals, and answers questions within the agreed scope. Questions that need a human decision are passed to you.")}</span>
        <Button size="sm" variant="ghost" onClick={onReload} aria-label={tr("再読み込み", "Reload")}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
        </Button>
        <Button size="sm" disabled={directorOpening} onClick={onOpenDirector}>
          <ChatIcon opening={directorOpening} />
          {tr("ディレクターと話す", "Talk to the director")}
        </Button>
      </div>
      <div className="mt-2 space-y-1">
        {row("director", tr("ディレクター", "Director"), providers?.director)}
        {row("manager", tr("マネージャー", "Manager"), providers?.manager)}
      </div>
      {effortNotice ? <p className={cn(WRAP_TEXT_CLASS, "mt-2 text-xs text-primary")}>{effortNotice}</p> : null}
      <ErrorLine error={effortAction.error} />
      {providers && (!providers.director.ok || !providers.manager.ok || !providers.director.installed || !providers.manager.installed) ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {tr(
            "TAKT では、ディレクターは Claude か OpenCode、マネージャーは Claude・Codex・OpenCode でしか動きません（ツールの制限と構造化出力が必要なため）。どのプロバイダも、TAKT が管理する SDK が入っていないと動きません。未導入のものは上のボタンで入れられます。チャットでメッセージを送ったときも、使えるプロバイダを選び、その場でインストールできます。既定を変えるときは",
            "In TAKT, the director only runs on Claude or OpenCode, and managers only on Claude, Codex or OpenCode (they need tool use and structured output). No provider works unless the SDK managed by TAKT is installed. You can install missing ones with the buttons above. When you send a message in the chat, you can also pick an available provider and install it on the spot. To change the default, go to ",
          )}
          <button type="button" className="text-primary hover:underline" onClick={onOpenSettings}>
            {tr("設定 → 割り当て", "Settings → Assignments")}
          </button>
          {tr("で内部エージェント assistant を変更してください。会話のたびに AI の利用料がかかります。", " and change the internal agent assistant. Every conversation incurs AI usage costs.")}
        </p>
      ) : null}
      <ErrorLine error={install.error} />
      <ErrorLine error={error} />
      {overview && overview.errors.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className={cn(WRAP_TEXT_CLASS, "text-xs text-destructive")}>{tr("読めなかったマネージャー: ", "Managers that could not be read: ")}{overview.errors.join(tr("、", ", "))}</p>
          <FixWithAI rpc={rpc} projectId={projectId} title={tr("TAKT のマネージャー一覧に読めないものがある", "Some managers in the TAKT manager list cannot be read")} problem={tr(`TAKT（listDirectorManagers）が読めなかったマネージャー:\n${overview.errors.map((entry) => `- ${entry}`).join("\n")}\n\n~/.takt の projects / conversations と、各リポジトリの .takt を確認してください。`, `Managers that TAKT (listDirectorManagers) could not read:\n${overview.errors.map((entry) => `- ${entry}`).join("\n")}\n\nCheck projects / conversations under ~/.takt and the .takt in each repository.`)} />
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Managers

function Managers({
  rpc,
  projectId,
  overview,
  projects,
  projectFor,
  onOpenChat,
  isOpening,
  onOpenDirector,
  work,
}: {
  rpc: Rpc;
  projectId: string;
  overview: DirectorOverview | null;
  projects: ProjectInfo[];
  projectFor: (repository: string) => ProjectInfo | null;
  onOpenChat: OpenChat;
  isOpening: (kind: "director" | "manager", target?: ChatTarget) => boolean;
  onOpenDirector: () => void;
  work: Record<string, WorkState>;
}) {
  const current = projects.find((project) => project.id === projectId) ?? null;
  const [path, setPath] = useState(current?.root ?? "");
  useEffect(() => setPath(current?.root ?? ""), [current?.root]);
  const { tell, busy, view } = useTell(rpc, projectId, onOpenDirector);
  const managers = overview?.managers ?? [];
  const known = new Set(managers.flatMap((manager) => manager.repositoryDirectories));
  const unmanaged = projects.filter((project) => !known.has(project.root));

  return (
    <Section title={tr(`マネージャー${managers.length > 0 ? `（${managers.length}）` : ""}`, `Managers${managers.length > 0 ? ` (${managers.length})` : ""}`)}>
      {overview === null ? (
        <LoadingState />
      ) : managers.length === 0 ? (
        <EmptyState>{tr("ディレクターが把握しているマネージャーはまだありません。下の「マネージャーを用意」から依頼するか、マネージャーと話すと追加されます。", "The director does not know any managers yet. Request one with \"Set up a manager\" below, or talk to a manager to add it.")}</EmptyState>
      ) : (
        <div className="space-y-3">
          {managers.map((manager) => (
            <ManagerCard key={manager.id} manager={manager} project={projectFor(manager.repositoryDirectories[0] ?? "")} anchor={projectId} onOpenChat={onOpenChat} chatOpening={isOpening("manager", { managerId: manager.id })} tell={tell} busy={busy} work={work[manager.id]} />
          ))}
        </div>
      )}

      <form
        className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border p-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          const target = path.trim();
          if (!target.startsWith("/")) return;
          tell(
            tr(`${target} を担当するマネージャーを用意してください。ゴールはまだ作らなくてかまいません。`, `Please set up a manager for ${target}. No goal needs to be created yet.`),
            tr(`${target} にマネージャーを用意します。`, `Sets up a manager for ${target}.`),
          );
        }}
      >
        <span className="text-xs text-muted-foreground">{tr("マネージャーを用意（Git リポジトリの絶対パス）", "Set up a manager (absolute path of a Git repository)")}</span>
        <Input className="min-w-64 flex-1" value={path} onChange={(event) => setPath(event.target.value)} placeholder="/path/to/repository" aria-label={tr("マネージャーを用意するリポジトリ", "Repository to set up a manager for")} list="takt-director-projects" />
        <datalist id="takt-director-projects">
          {unmanaged.map((project) => (
            <option key={project.id} value={project.root}>
              {project.name}
            </option>
          ))}
        </datalist>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !path.trim().startsWith("/")}>
          {tr("ディレクターに依頼", "Ask the director")}
        </Button>
      </form>
      {view}
    </Section>
  );
}

function ManagerCard({
  manager,
  project,
  anchor,
  onOpenChat,
  chatOpening,
  tell,
  busy,
  work,
}: {
  manager: DirectorManager;
  project: ProjectInfo | null;
  /** A project on the machine to hold the chat thread when the repository is not a bb project. */
  anchor: string;
  onOpenChat: OpenChat;
  /** This manager's thread is opening. */
  chatOpening: boolean;
  tell: (text: string, confirmText: string) => void;
  busy: boolean;
  work: WorkState | undefined;
}) {
  const navigate = useBbNavigate();
  const [showDone, setShowDone] = useState(false);
  const open = manager.goals.filter((goal) => !goalState(goal).finished);
  const done = manager.goals.filter((goal) => goalState(goal).finished);
  const repos = manager.repositoryDirectories.join(tr("、", ", "));
  return (
    <div className="rounded-lg border border-border bg-card p-3 text-sm" aria-label={`manager ${manager.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{manager.name}</span>
        {manager.kind === "workspace" ? <Chip>{tr("ワークスペース", "Workspace")}</Chip> : null}
        <span className="min-w-[min(100%,8rem)] flex-1 truncate text-xs text-muted-foreground" title={repos}>
          {repos}
        </span>
        <WorkBadge work={work} />
        <Chip>{tr(`進行中 ${open.length}`, `In progress ${open.length}`)}</Chip>
        {project ? (
          <Button size="sm" variant="ghost" onClick={() => navigate.toPluginPanel("takt", { subPath: `${project.id}/manager` })}>
            <Icon name="ExternalLink" className="size-3.5" />
            {tr("プロジェクト", "Project")}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={chatOpening} onClick={() => onOpenChat("manager", project?.id ?? anchor, { repositoryDirectory: manager.repositoryDirectories[0] ?? "", managerId: manager.id, name: manager.name })}>
          <ChatIcon opening={chatOpening} />
          {tr("マネージャーと話す", "Talk to the manager")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || open.length > 0}
          onClick={() =>
            tell(
              tr(`${manager.repositoryDirectories[0]} のマネージャー（${manager.id}）を外してください。`, `Please remove the manager (${manager.id}) for ${manager.repositoryDirectories[0]}.`),
              tr(`manager「${manager.name}」をディレクターの一覧から外します（リポジトリ、ゴールの記録、ブランチ、会話は残ります）。`, `Removes manager "${manager.name}" from the director's list (the repository, goal records, branches and conversations are kept).`),
            )
          }
        >
          {tr("外す", "Remove")}
        </Button>
      </div>
      {manager.kind === "workspace" ? <p className="mt-1 text-xs text-muted-foreground">{tr(`ワークスペースのマネージャーです。${manager.repositoryDirectories.length} 個のリポジトリをまとめて担当しています。`, `This is a workspace manager. It handles ${manager.repositoryDirectories.length} ${manager.repositoryDirectories.length === 1 ? "repository" : "repositories"} together.`)}</p> : null}
      {open.length === 0 ? <p className="mt-2 text-xs text-muted-foreground">{tr("進行中のゴールはありません。", "No goals in progress.")}</p> : null}
      {open.length > 0 ? (
        <ul className="mt-2 divide-y divide-border rounded border border-border">
          {open.map((goal) => (
            <GoalRow key={goal.id} goal={goal} manager={manager} tell={tell} busy={busy} />
          ))}
        </ul>
      ) : null}
      {done.length > 0 ? (
        <button type="button" className="mt-2 flex items-center gap-1 text-xs text-muted-foreground max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:py-1.5 max-md:pointer-coarse:gap-1.5" aria-expanded={showDone} onClick={() => setShowDone((value) => !value)}>
          <Icon name={showDone ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
          {tr(`終了したゴール（${done.length}）`, `Finished goals (${done.length})`)}
        </button>
      ) : null}
      {showDone ? (
        <ul className="mt-1 divide-y divide-border rounded border border-border">
          {done.map((goal) => (
            <GoalRow key={goal.id} goal={goal} manager={manager} tell={tell} busy={busy} />
          ))}
        </ul>
      ) : null}
      {manager.errors.length > 0 ? <p className="mt-1 text-xs text-destructive">{manager.errors.join(tr("、", ", "))}</p> : null}
    </div>
  );
}

function GoalRow({ goal, manager, tell, busy }: { goal: DirectorGoal; manager: DirectorManager; tell: (text: string, confirmText: string) => void; busy: boolean }) {
  const { label, finished } = goalState(goal);
  const toDirector = goal.questionRoute !== "director";
  return (
    <li className="flex flex-wrap items-center gap-2 px-2 py-1.5">
      <Chip tone={finished ? "muted" : "primary"}>{label}</Chip>
      <span className="min-w-[min(100%,10rem)] flex-1 truncate" title={goal.objective}>
        {goal.objective}
      </span>
      <Chip>{goal.creationOrigin === "director" ? tr("ディレクターが作成", "Created by the director") : tr("マネージャーが作成", "Created by the manager")}</Chip>
      <Chip tone={goal.questionRoute === "director" ? "primary" : "muted"}>{tr("質問の担当: ", "Questions handled by: ")}{goal.questionRoute === "director" ? tr("ディレクター", "Director") : tr("あなた", "You")}</Chip>
      {goal.pendingForHuman > 0 ? <Chip tone="warn">{tr(`あなた宛て ${goal.pendingForHuman}`, `For you ${goal.pendingForHuman}`)}</Chip> : null}
      {goal.pendingForDirector > 0 ? <Chip>{tr(`ディレクター宛て ${goal.pendingForDirector}`, `For the director ${goal.pendingForDirector}`)}</Chip> : null}
      <span className="text-xs text-muted-foreground">{formatTime(goal.updatedAt)}</span>
      {!finished ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            tell(
              toDirector
                ? tr(`${goal.repositoryDirectory} のゴール「${goal.objective}」（${goal.id}）はお任せします。通常の質問には今後ディレクターが回答してください。`, `I leave the goal "${goal.objective}" (${goal.id}) of ${goal.repositoryDirectory} to you. From now on, the director should answer its regular questions.`)
                : tr(`${goal.repositoryDirectory} のゴール「${goal.objective}」（${goal.id}）は自分で対応します。今後の質問は私に回してください。`, `I will handle the goal "${goal.objective}" (${goal.id}) of ${goal.repositoryDirectory} myself. Route its future questions to me.`),
              toDirector
                ? tr("このゴールの通常の質問をディレクターに任せます（人の判断が必要な6種類の質問は、引き続きあなたに届きます）。", "Leaves this goal's regular questions to the director (the 6 kinds of questions that need a human decision still reach you).")
                : tr("このゴールの質問を、あなたが回答する設定に戻します。", "Switches this goal's questions back to being answered by you."),
            )
          }
        >
          {toDirector ? tr("ディレクターに任せる", "Leave to the director") : tr("自分で回答する", "Answer myself")}
        </Button>
      ) : null}
      <span className="sr-only">{manager.name}</span>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Delegations and notifications

function HistorySection({ rpc, projectId, refreshKey }: { rpc: Rpc; projectId: string; refreshKey: number }) {
  const [history, setHistory] = useCachedState<DirectorHistory>(`director:history:${projectId}`);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Record<string, string>>({});
  const { run } = useAction();
  useEffect(() => {
    rpc.call("director_history", { projectId, limit: 30 }).then(setHistory, (cause) => setError(errorText(cause)));
  }, [rpc, projectId, refreshKey]);
  const delegations = ((history?.delegations as Json | undefined)?.delegations as Json[] | undefined) ?? [];
  const notifications = ((history?.notifications as Json | undefined)?.notifications as Json[] | undefined) ?? [];
  const read = (key: string, kind: "delegation" | "notification", id: string, field?: "request" | "reply") =>
    run(key, async () => {
      const record = await rpc.call("director_history_get", { projectId, kind, id, ...(field ? { field } : {}) });
      const page = record.page as Json | null | undefined;
      const text = page ? str(page.text ?? page.content ?? "") : str(record.message ?? record.text ?? "");
      setOpened((current) => ({ ...current, [key]: text || tr("（本文はありません）", "(No content)") }));
    });

  return (
    <Section title={tr("依頼と通知", "Delegations and notifications")}>
      <ErrorLine error={error} />
      {history === null && !error ? <LoadingState /> : null}
      {history !== null ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">{tr("マネージャーへの依頼（受付順）", "Requests to managers (in order received)")}</p>
            {delegations.length === 0 ? (
              <EmptyState>{tr("まだありません。", "None yet.")}</EmptyState>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {delegations.map((entry) => {
                  const id = str(entry.operationId ?? entry.id);
                  const key = `d:${id}`;
                  return (
                    <li key={id} className="rounded border border-border bg-card p-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {entry.status ? <Chip>{str(entry.status)}</Chip> : null}
                        <span className="min-w-0 truncate">{str(entry.managerId).slice(0, 20)}</span>
                        <span className="ml-auto">{formatTime(entry.acceptedAt ?? entry.createdAt ?? entry.recordedAt)}</span>
                      </div>
                      {entry.preview || entry.requestPreview ? <p className="mt-1 text-sm">{str(entry.preview ?? entry.requestPreview)}</p> : null}
                      <div className="mt-1 flex gap-2 text-xs">
                        <button type="button" className="text-primary hover:underline" onClick={() => void read(`${key}:request`, "delegation", id, "request")}>
                          {tr("依頼内容を見る", "View request")}
                        </button>
                        <button type="button" className="text-primary hover:underline" onClick={() => void read(`${key}:reply`, "delegation", id, "reply")}>
                          {tr("結果を見る", "View result")}
                        </button>
                      </div>
                      {opened[`${key}:request`] ? <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">{opened[`${key}:request`]}</pre> : null}
                      {opened[`${key}:reply`] ? <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">{opened[`${key}:reply`]}</pre> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">{tr("ディレクターからの通知（新しい順）", "Notifications from the director (newest first)")}</p>
            {notifications.length === 0 ? (
              <EmptyState>{tr("まだありません。", "None yet.")}</EmptyState>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {notifications.map((entry) => {
                  const id = str(entry.id);
                  const key = `n:${id}`;
                  return (
                    <li key={id} className="rounded border border-border bg-card p-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {entry.managerResultOperationId ? <Chip>{tr("マネージャーからの結果", "Result from the manager")}</Chip> : null}
                        <span className="ml-auto">{formatTime(entry.recordedAt)}</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words">{opened[key] ?? str(entry.preview)}</p>
                      {Number(entry.messageBytes ?? 0) > 384 && !opened[key] ? (
                        <button type="button" className="mt-1 text-xs text-primary hover:underline" onClick={() => void read(key, "notification", id)}>
                          {tr("全文を表示", "Show full text")}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// The TAKT Director page (its own sidebar entry)

const HOST_KEY = "bb-plugin-takt.directorHost";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Per-viewer convenience only.
  }
}

/**
 * One director per machine: pick the machine when bb has projects on several,
 * and send everything through a project on it (its checkout does not matter
 * to the director).
 */
/** bb's projects grouped by machine, the chosen machine, and a project on it to send requests through. */
function useDirectorAnchor(rpc: Rpc) {
  const [projects, setProjects] = useCachedState<ProjectInfo[]>("director:projects");
  const [hostId, setHostIdState] = useState<string | null>(readStored(HOST_KEY));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    rpc.call("projects_list").then(
      (result) => setProjects(result.projects.map(({ id, name, root, hostId: host, machine }) => ({ id, name, root, hostId: host, machine: machine ?? null }))),
      (cause) => setError(errorText(cause)),
    );
  }, [rpc]);
  const hosts = useMemo(() => {
    // Another computer's director is that computer's (through Peers): one per computer, named after it.
    const byHost = new Map<string, ProjectInfo[]>();
    const groupOf = (project: ProjectInfo) => (project.machine ? `machine:${project.machine}` : project.hostId);
    for (const project of projects ?? []) byHost.set(groupOf(project), [...(byHost.get(groupOf(project)) ?? []), project]);
    return [...byHost.entries()].map(([id, list]) => ({ id, label: list[0]?.machine ?? id, projects: list }));
  }, [projects]);
  const host = hosts.find((candidate) => candidate.id === hostId) ?? hosts[0] ?? null;
  const remembered = readStored(PROJECT_KEY);
  const anchor = host ? (host.projects.find((project) => project.id === remembered) ?? host.projects[0] ?? null) : null;
  const setHostId = (value: string) => {
    setHostIdState(value);
    store(HOST_KEY, value);
  };
  return { projects, hosts, host, anchor, setHostId, error };
}


/** `embedded`: part of the TAKT page's 全体 tab, which scrolls and pads it. */
export function DirectorPage({ embedded = false }: { embedded?: boolean } = {}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { projects, hosts, host, anchor, setHostId, error } = useDirectorAnchor(rpc);
  const [refreshKey, setRefreshKey] = useState(0);
  // The director answers slowly-changing state: refresh now and then.
  useEffect(() => {
    const timer = setInterval(() => setRefreshKey((key) => key + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className={embedded ? "" : cn("h-full min-h-0 flex-1 overflow-y-auto", MOBILE_PAGE_CLASS)}>
      <div className={embedded ? "" : "mx-auto box-border w-full max-w-4xl px-4 pb-6 pt-3 md:px-5 md:pt-4"}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-base font-semibold">{tr("ディレクター", "Director")}</h1>
          {hosts.length > 1 ? (
            <Select
              value={host?.id ?? ""}
              onChange={setHostId}
              label={tr("マシン", "Machine")}
              options={hosts.map((candidate) => ({ value: candidate.id, label: tr(`${candidate.label}（${candidate.projects.map((project) => project.name).slice(0, 3).join("、")}${candidate.projects.length > 3 ? " ほか" : ""}）`, `${candidate.label} (${candidate.projects.map((project) => project.name).slice(0, 3).join(", ")}${candidate.projects.length > 3 ? " and more" : ""})`) }))}
            />
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setRefreshKey((key) => key + 1)} aria-label={tr("再読み込み", "Reload")}>
            <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {tr("ディレクターはプロジェクトごとではなく、TAKT の daemon ごと（このマシンに1つ）に存在します。すべてのリポジトリのマネージャーを束ね、依頼を担当に振り分けます。ディレクターやマネージャーとの会話は、普通のスレッドとしてスレッド一覧に並びます。", "There is one director per TAKT daemon (one per machine), not per project. It brings together the managers of all repositories and routes requests to the right one. Conversations with the director and managers appear in the thread list as ordinary threads.")}
        </p>
        <ErrorLine error={error} />
        <div className="mt-4">
          {projects === null ? (
            <LoadingState />
          ) : !anchor ? (
            <EmptyState>{tr("bb にプロジェクトがありません。", "bb has no projects.")}</EmptyState>
          ) : (
            <DirectorTab
              key={host?.id ?? anchor.hostId}
              rpc={rpc}
              projectId={anchor.id}
              projects={host?.projects ?? []}
              refreshKey={refreshKey}
              onOpenSettings={() => navigate.toPluginPanel("takt", { subPath: `${anchor.id}/settings` })}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// はじめに (onboarding): TAKT from nothing to a first task, on the project's
// machine, one step at a time. Each step says whether it is done and offers
// what finishes it: a terminal with the command, a form, an install job.
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorLine, errorText, Select, useAction, type Rpc } from "../../lib/ui";
import { tr, useLang } from "../../lib/i18n";
import { useOpenTerminal } from "../manager/runtime-ui";
import { useSdkInstall } from "../director/ui";
import type { SdkRow } from "../update/contract";
import { SETUP_PROVIDERS, type OnboardingStatus, type SetupProvider } from "./contract";

const PROVIDER_LABEL: Record<SetupProvider, string> = {
  "claude-sdk": "Claude Agent SDK",
  "claude-headless": "Claude Code (headless CLI)",
  "claude-terminal": "Claude Code terminal (experimental)",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor Agent",
  copilot: "GitHub Copilot",
  kiro: "Kiro CLI",
  pi: "Pi SDK",
  "deepseek-harness": "DeepSeek Harness",
  devin: "Devin CLI",
};

/** Providers TAKT runs through an SDK it installs itself (`takt install <sdk>`). */
const MANAGED = new Set(["claude-sdk", "codex", "opencode", "pi", "deepseek-harness"]);
/** The command an external-CLI provider runs. */
const EXTERNAL_CLI: Record<string, string> = {
  "claude-headless": "claude",
  "claude-terminal": "claude",
  cursor: "cursor-agent",
  copilot: "copilot",
  kiro: "kiro-cli",
  devin: "devin",
};

function signInHint(provider: string): string {
  if (provider.startsWith("claude")) return tr("Claude Code にログインしておきます（ターミナルで `claude` を起動して /login）。API キーで使うなら ANTHROPIC_API_KEY を設定します。", "Sign in to Claude Code (run `claude` in a terminal, then /login), or set ANTHROPIC_API_KEY to use an API key.");
  if (provider === "codex") return tr("Codex にログインしておきます（例: ターミナルで `codex login`）。", "Sign in to Codex (e.g. `codex login` in a terminal).");
  if (provider === "opencode") return tr("OpenCode にプロバイダの認証を足しておきます（例: `opencode auth login`）。", "Add a provider login to OpenCode (e.g. `opencode auth login`).");
  if (provider === "pi") return tr("Pi にログインしておきます（ターミナルで `pi` を起動して /login）。", "Sign in to Pi (run `pi` in a terminal, then /login).");
  if (provider === "deepseek-harness") return tr("DEEPSEEK_API_KEY を設定しておきます。", "Set DEEPSEEK_API_KEY.");
  const cli = EXTERNAL_CLI[provider];
  return cli ? tr(`\`${cli}\` にログインしておきます（ターミナルで起動して案内に従います）。`, `Sign in to \`${cli}\` (run it in a terminal and follow its prompts).`) : tr("プロバイダにログインしておきます。", "Sign in to the provider.");
}

/** The onboarding state of a project's machine, read again on `reload()`. */
export function useOnboarding(rpc: Rpc, projectId: string | null) {
  const [status, setStatus] = useState<OnboardingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    rpc.call("onboarding_status", { projectId }).then(
      (next) => {
        if (cancelled) return;
        setStatus(next);
        setError(null);
      },
      (cause) => {
        if (!cancelled) setError(errorText(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, tick]);
  // Another project's answer must not stay on screen after switching.
  useEffect(() => setStatus(null), [projectId]);
  return { status, error, reload };
}

/** The machine is missing TAKT or its first-run setup: nothing else on the page works yet. */
export function machineReady(status: OnboardingStatus): boolean {
  return status.takt.installed && !status.takt.tooOld && status.setup.done;
}

/** A line over the project's tabs while TAKT is not ready to use, leading to はじめに. */
export function SetupBanner({ status, onOpen }: { status: OnboardingStatus; onOpen: () => void }) {
  if (status.ready) return null;
  const machine = machineReady(status);
  const text = !status.takt.installed
    ? tr("このマシンに TAKT がまだありません。", "TAKT is not installed on this machine yet.")
    : status.takt.tooOld
      ? tr(`TAKT ${status.takt.version} は古いため、一部が動きません。`, `TAKT ${status.takt.version} is too old for some features.`)
      : !status.setup.done
        ? tr("TAKT の初期設定（言語・プロバイダ・モデル）がまだです。", "TAKT's first-run setup (language, provider, model) is not done yet.")
        : !status.project.git
          ? tr("このプロジェクトは git リポジトリではないため、TAKT のタスクを実行できません。", "This project is not a git repository, so TAKT cannot run tasks in it.")
          : tr("このプロジェクトではまだ TAKT を使っていません。", "TAKT is not used in this project yet.");
  return (
    <div role="status" className={cn("mt-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm", machine ? "border-border bg-muted/40" : "border-amber-500/50 bg-amber-500/5")}>
      <Icon name={machine ? "Info" : "AlertTriangle"} className={cn("size-4 shrink-0", machine ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400")} />
      <span className="min-w-0 flex-1">{text}</span>
      <Button size="sm" variant={machine ? "outline" : "default"} onClick={onOpen}>
        <Icon name="Sparkles" className="size-3.5" />
        {tr("はじめにを開く", "Open Get started")}
      </Button>
    </div>
  );
}

type StepState = "done" | "todo" | "blocked" | "check";

function Step({ number, title, state, children }: { number: number; title: string; state: StepState; children: ReactNode }) {
  return (
    <li className={cn("rounded-lg border px-3 py-3", state === "todo" ? "border-primary/50 bg-primary/5" : "border-border", state === "blocked" && "opacity-60")}>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            state === "done" ? "bg-primary text-primary-foreground" : state === "todo" ? "border border-primary text-primary" : "border border-border text-muted-foreground",
          )}
          aria-hidden="true"
        >
          {state === "done" ? <Icon name="Check" className="size-3.5" /> : number}
        </span>
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{title}</h3>
        <span className="text-[11px] text-muted-foreground">
          {state === "done" ? tr("完了", "Done") : state === "todo" ? tr("次はここ", "Next") : state === "check" ? tr("確認してください", "Check this") : tr("前の手順のあと", "After the steps above")}
        </span>
      </div>
      <div className="ml-8 mt-1.5 space-y-2 text-xs text-muted-foreground">{children}</div>
    </li>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">{children}</code>;
}

function SetupForm({ rpc, projectId, status, onDone }: { rpc: Rpc; projectId: string; status: OnboardingStatus; onDone: (message: string) => void }) {
  const { lang } = useLang();
  const [language, setLanguage] = useState<"ja" | "en">(lang === "ja" ? "ja" : "en");
  const [provider, setProvider] = useState<SetupProvider>("claude-sdk");
  const [model, setModel] = useState(status.setup.candidates["claude-sdk"]?.[0] ?? "");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const action = useAction();
  const candidates = status.setup.candidates[provider] ?? [];

  // TAKT's suggestions, plus the models bb knows for providers it runs too.
  useEffect(() => {
    let cancelled = false;
    setSuggestions([]);
    const add = (models: string[]) => !cancelled && setSuggestions((current) => [...new Set([...current, ...models])]);
    if (provider === "pi") rpc.call("pi_models", { projectId }).then((result) => add(result.models.map((item) => `${item.provider}/${item.id}`)), () => undefined);
    else if (provider === "codex" || provider.startsWith("claude")) {
      rpc.call("provider_models", { projectId, providerId: provider === "codex" ? "codex" : "claude-code" }).then((result) => add(result.models.map((item) => item.id)), () => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, provider]);

  const choose = (next: string) => {
    const value = (SETUP_PROVIDERS as readonly string[]).includes(next) ? (next as SetupProvider) : "claude-sdk";
    setProvider(value);
    setModel(status.setup.candidates[value]?.[0] ?? "");
  };
  const submit = () =>
    action.run("setup", async () => {
      const result = await rpc.call("onboarding_setup", { projectId, language, provider, model: model.trim() });
      if (!result.ok) throw new Error(result.message);
      onDone(result.message);
    });
  const listId = `onboarding-models-${provider}`;
  const options = [...new Set([...candidates, ...suggestions])];

  return (
    <div className="space-y-2 rounded-md border border-border bg-background p-3 text-foreground">
      <p className="text-xs text-muted-foreground">
        {tr(
          "TAKT が初めて起動したときにターミナルで聞く 3 つ（言語・プロバイダ・モデル）を、ここで答えます。~/.takt/config.yaml と runtime.yaml（既定のプロファイル）を作ります。あとから設定タブで変えられます。",
          "Answers here the three questions TAKT asks on a terminal at its first run (language, provider, model). Creates ~/.takt/config.yaml and runtime.yaml (the default profile). Change them later in Settings.",
        )}
      </p>
      <div className="grid gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
        <span className="text-xs">{tr("言語（組み込みのワークフローとエージェント）", "Language (built-in workflows and agents)")}</span>
        <Select value={language} onChange={(value) => setLanguage(value === "en" ? "en" : "ja")} label={tr("言語", "Language")} options={[{ value: "ja", label: "日本語" }, { value: "en", label: "English" }]} />
        <span className="text-xs">{tr("プロバイダ", "Provider")}</span>
        <Select value={provider} onChange={choose} label={tr("プロバイダ", "Provider")} options={SETUP_PROVIDERS.map((value) => ({ value, label: `${PROVIDER_LABEL[value]}（${value}）` }))} />
        <span className="text-xs">{tr("モデル", "Model")}</span>
        <div>
          <Input value={model} onChange={(event) => setModel(event.target.value)} list={listId} placeholder={provider === "opencode" ? "opencode/big-pickle" : provider === "pi" ? "openai-codex/gpt-5.5" : tr("モデル名", "Model name")} aria-label={tr("モデル", "Model")} className="h-8 text-sm" />
          <datalist id={listId}>
            {options.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
          {options.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {options.slice(0, 8).map((value) => (
                <button key={value} type="button" onClick={() => setModel(value)} className={cn("rounded-full border px-2 py-0.5 text-[11px] max-md:pointer-coarse:inline-flex max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:items-center max-md:pointer-coarse:px-3 max-md:pointer-coarse:py-1.5 max-md:pointer-coarse:text-xs", model === value ? "border-primary text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
                  {value}
                </button>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-[11px] text-muted-foreground">{tr("このプロバイダの候補は TAKT にないので、モデル名を入力します。", "TAKT has no suggestions for this provider: type the model name.")}</p>
          )}
        </div>
      </div>
      <ErrorLine error={action.error} />
      <div className="flex justify-end">
        <Button size="sm" disabled={model.trim() === "" || action.busy !== null} onClick={submit}>
          {action.busy ? tr("設定中…", "Setting up…") : tr("この内容で設定する", "Set up with these")}
        </Button>
      </div>
    </div>
  );
}

function SdkStep({ rpc, projectId, provider, number, blocked }: { rpc: Rpc; projectId: string; provider: string | null; number: number; blocked: boolean }) {
  const [row, setRow] = useState<SdkRow | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);
  const install = useSdkInstall(rpc, projectId, refresh);
  const openTerminal = useOpenTerminal(rpc, projectId);
  const action = useAction();
  const managed = provider !== null && MANAGED.has(provider);

  useEffect(() => {
    if (!managed || blocked) return;
    let cancelled = false;
    rpc.call("sdk_status", { projectId }).then(
      (result) => {
        if (cancelled) return;
        setRow(result.providers.find((item) => item.provider === provider) ?? null);
        setLoadError(result.error);
      },
      (cause) => !cancelled && setLoadError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, provider, managed, blocked, tick]);

  if (blocked || provider === null) {
    return (
      <Step number={number} title={tr("プロバイダの準備", "Get the provider ready")} state="blocked">
        <p>{tr("初期設定でプロバイダを決めたあと、その SDK や CLI を確かめます。", "Once the setup picks a provider, its SDK or CLI is checked here.")}</p>
      </Step>
    );
  }
  if (!managed) {
    const cli = EXTERNAL_CLI[provider] ?? provider;
    return (
      <Step number={number} title={tr("プロバイダの準備", "Get the provider ready")} state="check">
        <p>{tr(`${provider} は \`${cli}\` コマンドを使います。このマシンにインストールされ、PATH から実行できることを確かめてください。`, `${provider} runs the \`${cli}\` command. Make sure it is installed on this machine and runs from PATH.`)}</p>
        <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={() => void action.run("terminal", () => openTerminal(tr("TAKT のセットアップ", "TAKT setup"), "shell"))}>
          <Icon name="SquareTerminal" className="size-3.5" />
          {tr("ターミナルを開く", "Open a terminal")}
        </Button>
        <ErrorLine error={action.error} />
      </Step>
    );
  }
  const job = install.jobs[provider];
  const ready = row?.state === "ready";
  return (
    <Step number={number} title={tr("プロバイダの SDK", "The provider's SDK")} state={ready ? "done" : row === null && loadError === null ? "check" : "todo"}>
      {row === null && loadError === null ? <p>{tr("確認中…", "Checking…")}</p> : null}
      {ready ? <p>{tr(`TAKT が使う ${provider} の SDK は導入済みです。`, `The ${provider} SDK TAKT uses is installed.`)}</p> : null}
      {row && !ready ? (
        <>
          <p>
            {row.state === "stale"
              ? tr(`${provider} の SDK が、この TAKT の指定と違う版です。`, `The ${provider} SDK is not the version this TAKT pins.`)
              : tr(`TAKT は ${provider} を、自分で入れる SDK（~/.takt/${provider}/）で動かします。まだ入っていません。`, `TAKT runs ${provider} with an SDK it installs itself (~/.takt/${provider}/). It is not installed yet.`)}
            {row.sizeMb !== null ? tr(`（約 ${row.sizeMb} MB）`, ` (about ${row.sizeMb} MB)`) : ""}
          </p>
          <Button size="sm" disabled={install.busy} onClick={() => void install.start(provider)}>
            <Icon name="Download" className="size-3.5" />
            {job?.running ? tr("インストール中…", "Installing…") : row.state === "stale" ? tr(`更新する（takt install ${provider}）`, `Update (takt install ${provider})`) : tr(`インストールする（takt install ${provider}）`, `Install (takt install ${provider})`)}
          </Button>
        </>
      ) : null}
      {job && job.tail.length > 0 ? <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px] text-foreground">{job.tail.slice(-8).join("\n")}</pre> : null}
      <ErrorLine error={install.error ?? loadError} />
    </Step>
  );
}

/** The はじめに view of a project. */
export function OnboardingTab({
  rpc,
  projectId,
  onChanged,
  onChat,
  onOpenTab,
}: {
  rpc: Rpc;
  projectId: string;
  /** Called after a step changed something, so the page reads the state again. */
  onChanged: () => void;
  /** Open a TAKT chat with this first message. */
  onChat: (prompt: string, title: string) => void;
  onOpenTab: (tab: "tasks" | "settings") => void;
}) {
  const { status, error, reload } = useOnboarding(rpc, projectId);
  const [notice, setNotice] = useState<string | null>(null);
  const openTerminal = useOpenTerminal(rpc, projectId);
  const action = useAction();
  const changed = () => {
    reload();
    onChanged();
  };
  const terminal = (title: string, start: string[] | { command: string } | "shell") => void action.run(`terminal:${title}`, () => openTerminal(title, start));

  if (!status) return error ? <ErrorLine error={error} /> : <EmptyState>{tr("TAKT の状態を確認中…", "Checking TAKT…")}</EmptyState>;
  const { takt, setup, project } = status;
  const taktOk = takt.installed && !takt.tooOld;
  const provider = setup.provider;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm">
          {status.ready
            ? tr("このプロジェクトで TAKT を使う準備ができています。", "TAKT is ready to use in this project.")
            : tr("上から順に済ませると、このプロジェクトで TAKT のタスクを実行できるようになります。", "Go through these from the top, and TAKT can run tasks in this project.")}
        </p>
        <Button size="sm" variant="ghost" onClick={reload} aria-label={tr("確認し直す", "Check again")}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          {tr("確認し直す", "Check again")}
        </Button>
      </div>
      {notice ? <p className="text-xs text-primary">{notice}</p> : null}
      <ErrorLine error={action.error ?? error} />
      <ol className="space-y-2">
        <Step number={1} title={tr("TAKT 本体", "TAKT itself")} state={taktOk ? "done" : "todo"}>
          {taktOk ? <p>{tr(`TAKT ${takt.version ?? ""} が入っています。`, `TAKT ${takt.version ?? ""} is installed.`)}</p> : null}
          {takt.installed && takt.tooOld ? (
            <>
              <p>{tr(`TAKT ${takt.version} は古いです。このプラグインは ${takt.minimum} 以上に合わせて作っています。`, `TAKT ${takt.version} is too old. This plugin is made for ${takt.minimum} or later.`)}</p>
              <Button size="sm" onClick={() => onOpenTab("settings")}>
                {tr("設定 → 更新 を開く", "Open Settings → Update")}
              </Button>
            </>
          ) : null}
          {!takt.installed ? (
            <>
              <p>
                {tr("TAKT は Node.js の npm パッケージです（Node.js 20 以上）。このマシンのターミナルで ", "TAKT is an npm package for Node.js (20 or later). Run ")}
                <Code>npm install -g takt</Code>
                {tr(" を実行し、終わったら「確認し直す」を押します。", " in a terminal on this machine, then press Check again.")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => terminal(tr("TAKT のインストール", "Install TAKT"), { command: "npm install -g takt" })}>
                  <Icon name="SquareTerminal" className="size-3.5" />
                  {tr("ターミナルでインストール", "Install in a terminal")}
                </Button>
                <Button size="sm" variant="outline" onClick={reload}>
                  {tr("確認し直す", "Check again")}
                </Button>
              </div>
              <p>{tr("PATH に takt が見つかれば次へ進めます。bb が起動したときの PATH を使うので、見つからないときは bb を再起動してください。", "It moves on once takt is found on PATH. bb uses the PATH it started with: restart bb if it is not found.")}</p>
            </>
          ) : null}
        </Step>

        <Step number={2} title={tr("初期設定（言語・プロバイダ・モデル）", "First-run setup (language, provider, model)")} state={setup.done ? "done" : taktOk ? "todo" : "blocked"}>
          {setup.done ? (
            <>
              <p>
                {tr("言語 ", "Language ")}
                <Code>{setup.language ?? tr("en（未指定の既定）", "en (default)")}</Code>
                {tr("、既定のプロバイダ ", ", default provider ")}
                <Code>{provider ?? "—"}</Code>
                {setup.model ? (
                  <>
                    {" / "}
                    <Code>{setup.model}</Code>
                  </>
                ) : null}
                {tr(`（${setup.configDirectory}）`, ` (${setup.configDirectory})`)}
              </p>
              <Button size="sm" variant="outline" onClick={() => onOpenTab("settings")}>
                {tr("設定タブで変える", "Change in Settings")}
              </Button>
            </>
          ) : taktOk ? (
            <SetupForm
              rpc={rpc}
              projectId={projectId}
              status={status}
              onDone={(message) => {
                setNotice(message);
                changed();
              }}
            />
          ) : (
            <p>{tr("TAKT を入れたあとに設定します。", "Set up once TAKT is installed.")}</p>
          )}
        </Step>

        <SdkStep rpc={rpc} projectId={projectId} provider={provider} number={3} blocked={!taktOk || !setup.done} />

        <Step number={4} title={tr("プロバイダへのサインイン", "Sign in to the provider")} state={!taktOk || !setup.done ? "blocked" : "check"}>
          <p>{provider ? signInHint(provider) : tr("初期設定でプロバイダを決めたあとに確かめます。", "Checked once the setup picks a provider.")}</p>
          {taktOk && setup.done ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => terminal(tr("TAKT のセットアップ", "TAKT setup"), "shell")}>
                <Icon name="SquareTerminal" className="size-3.5" />
                {tr("ターミナルを開く", "Open a terminal")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onChat(tr("こんにちは。TAKT のセットアップができているか確かめています。使っているプロバイダとモデルを一言で教えてください。", "Hello. I am checking that TAKT is set up. Tell me in one line which provider and model you run on."), tr("TAKT のセットアップ確認", "TAKT setup check"))}
              >
                <Icon name="MessageSquare" className="size-3.5" />
                {tr("TAKT と話して確かめる", "Check by talking to TAKT")}
              </Button>
            </div>
          ) : null}
          {taktOk && setup.done ? <p>{tr("返事が来れば、プロバイダとサインインは使える状態です。", "If it answers, the provider and the sign-in work.")}</p> : null}
        </Step>

        <Step number={5} title={tr("このプロジェクトで使い始める", "Start using it in this project")} state={project.git && project.takt ? "done" : taktOk ? "todo" : "blocked"}>
          <p className="break-all">{project.root}</p>
          {!project.git ? (
            <>
              <p className="text-amber-600 dark:text-amber-400">{tr("git リポジトリではありません。TAKT はタスクごとに clone とブランチを作るので、git が必要です。", "This is not a git repository. TAKT makes a clone and a branch for each task, so it needs git.")}</p>
              <Button size="sm" variant="outline" onClick={() => terminal(tr("git init", "git init"), { command: "git init" })}>
                <Icon name="SquareTerminal" className="size-3.5" />
                {tr("ターミナルで git init", "git init in a terminal")}
              </Button>
            </>
          ) : null}
          {project.takt ? (
            <p>{tr(".takt/ があります（タスク・実行記録・プロジェクトのワークフローの置き場所）。", ".takt/ is there (tasks, run records, the project's workflows).")}</p>
          ) : taktOk ? (
            <>
              <p>{tr("TAKT のタスクや実行記録を置く .takt/ を作ります（TAKT の .gitignore 付き）。", "Creates .takt/ for TAKT's tasks and run records (with TAKT's .gitignore).")}</p>
              <Button
                size="sm"
                disabled={action.busy !== null}
                onClick={() =>
                  void action.run("init", async () => {
                    const result = await rpc.call("onboarding_project_init", { projectId });
                    if (!result.ok) throw new Error(result.message);
                    setNotice(result.message);
                    changed();
                  })
                }
              >
                {tr("このプロジェクトで TAKT を使い始める", "Start using TAKT here")}
              </Button>
            </>
          ) : null}
        </Step>

        <Step number={6} title={tr("最初のタスク", "A first task")} state={project.used ? "done" : status.ready ? "todo" : "blocked"}>
          {project.used ? (
            <p>{tr("このプロジェクトにはタスクの記録があります。", "This project has tasks.")}</p>
          ) : (
            <p>
              {tr("やりたいことを TAKT と話して ", "Talk through what you want with TAKT and turn it into a task with ")}
              <Code>/go</Code>
              {tr(" でタスクにするか、タスクタブで直接作ります。実行はタスクタブの「実行」（", ", or make one directly in Tasks. Run it from Tasks (")}
              <Code>takt run</Code>
              {tr("）からです。", ").")}
            </p>
          )}
          {status.ready ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={project.used ? "outline" : "default"} onClick={() => onChat(tr("このリポジトリで TAKT に頼めることを相談したいです。まずリポジトリの概要を見て、最初のタスクの候補を 3 つ挙げてください。", "I want to see what TAKT can do in this repository. Look over it first, then suggest three candidate first tasks."), tr("TAKT と最初のタスクを決める", "Decide a first task with TAKT"))}>
                <Icon name="MessageSquare" className="size-3.5" />
                {tr("TAKT と話して決める", "Decide with TAKT")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onOpenTab("tasks")}>
                {tr("タスクタブを開く", "Open Tasks")}
              </Button>
            </div>
          ) : null}
        </Step>
      </ol>
    </div>
  );
}

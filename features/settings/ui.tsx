// The Settings tab, in sub-tabs: 更新 (TAKT itself and its managed SDKs),
// プロファイル (runtime.yaml profiles, models, effort, Pi extensions), 割り当て
// (targets and auto_routing), config.yaml (form + YAML) and runtime.yaml (YAML).
// Saving goes through the host, which checks the result with the installed
// TAKT's own schema and keeps a backup.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../server";
import type { PiModel, PiPackage, RuntimeFile, RuntimeOp, RuntimeScope } from "./contract";
import { UpdatePanel } from "../update/ui";
import { ConfigPanel, configMatchCount, matchesQuery } from "./config-ui";
import { TargetsPanel } from "./targets-ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FixWithAI } from "../director/fix-ui";
import { SIDEWAYS_SCROLL_CLASS, useCachedState } from "../../lib/ui";
import { LangSwitch, tr } from "../../lib/i18n";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type Profile = Record<string, unknown> & { provider?: string; model?: string; options?: Record<string, unknown> };

const PROVIDERS = [
  "pi",
  "claude-sdk",
  "claude-headless",
  "claude-terminal",
  "codex",
  "opencode",
  "deepseek-harness",
  "cursor",
  "copilot",
  "kiro",
  "devin",
];

/** The effort-like option each provider takes, and its values. Empty values mean free text. */
const EFFORT: Record<string, { key: string; label: string; values: string[] }> = {
  pi: { key: "thinking_level", get label() { return tr("思考レベル（thinking_level）", "Thinking level (thinking_level)"); }, values: ["off", "minimal", "low", "medium", "high", "xhigh", "max"] },
  codex: { key: "reasoning_effort", get label() { return tr("推論の強さ（reasoning_effort）", "Reasoning effort (reasoning_effort)"); }, values: ["none", "low", "medium", "high", "xhigh"] },
  "claude-sdk": { key: "effort", label: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
  "claude-headless": { key: "effort", label: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
  claude: { key: "effort", label: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
  "deepseek-harness": { key: "reasoning_effort", get label() { return tr("推論の強さ（reasoning_effort）", "Reasoning effort (reasoning_effort)"); }, values: ["off", "low", "high", "max"] },
  kiro: { key: "effort", label: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
  copilot: { key: "effort", label: "effort", values: ["low", "medium", "high"] },
  opencode: { key: "variant", label: "variant", values: [] },
};

/** Option keys this form edits; every other option is kept as it is. */
const MANAGED_OPTION_KEYS = new Set(["thinking_level", "reasoning_effort", "effort", "variant", "extensions", "fast_mode"]);

const CLAUDE_ALIASES = ["opus", "sonnet", "haiku"];

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function savedNotice(backup: string | null | undefined): string {
  const base = backup ? backup.split("/").at(-1) : "";
  return backup ? tr(`保存しました（元のファイル: ${base}）`, `Saved (original file: ${base})`) : tr("保存しました", "Saved");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function NativeSelect({ value, onChange, options, label }: { value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }>; label: string }) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className="h-8 min-w-0 max-w-full rounded-md border border-border bg-background px-2 text-sm">
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Pi extension picker: recommendations and search

function ExtensionPicker({ rpc, projectId, current, onAdd }: { rpc: Rpc; projectId: string; current: string[]; onAdd: (spec: string) => void }) {
  const [recommended, setRecommended] = useState<PiPackage[] | null>(null);
  const [terms, setTerms] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PiPackage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showMine, setShowMine] = useState(false);

  useEffect(() => {
    rpc.call("pi_recommend", { projectId, current }).then(
      (result) => {
        setRecommended(result.packages);
        setTerms(result.terms);
        if (result.error) setError(tr(`おすすめの一部を取得できませんでした: ${result.error}`, `Could not load some recommendations: ${result.error}`));
      },
      (cause) => setError(errorText(cause)),
    );
    // Recommendations are computed once per opening; adding one only hides it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, projectId]);

  const searching = useRef(false);
  const search = () => {
    if (searching.current) return;
    searching.current = true;
    setBusy(true);
    rpc.call("pi_search", { projectId, query }).then(
      (result) => {
        searching.current = false;
        setResults(result.packages);
        setError(result.error);
        setBusy(false);
      },
      (cause) => {
        searching.current = false;
        setError(errorText(cause));
        setBusy(false);
      },
    );
  };

  const have = new Set(current.map((spec) => spec.replace(/@[^/@]*$/, "")));
  const list = (items: PiPackage[]) => (
    <ul className="divide-y divide-border rounded border border-border bg-background">
      {items
        .filter((item) => !have.has(item.spec.replace(/@[^/@]*$/, "")))
        .map((item) => (
          <li key={item.spec} className="flex items-start gap-2 px-2 py-1.5 text-xs">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <span className="font-medium">{item.name}</span>
                <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">{item.reason}</span>
                {item.weeklyDownloads ? <span className="text-[10px] text-muted-foreground">{tr(`週 ${item.weeklyDownloads.toLocaleString()} DL`, `${item.weeklyDownloads.toLocaleString()} DL/week`)}</span> : null}
              </div>
              {item.description ? <div className="truncate text-muted-foreground">{item.description}</div> : null}
            </div>
            <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => onAdd(item.spec)}>
              {tr("追加", "Add")}
            </Button>
          </li>
        ))}
    </ul>
  );

  return (
    <div className="mt-2 rounded-md border border-border bg-muted/30 p-2">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("Pi の拡張機能を検索（例: browser, memory, git）", "Search Pi extensions (e.g. browser, memory, git)")} aria-label={tr("Pi の拡張機能を検索", "Search Pi extensions")} />
        <Button type="submit" size="sm" disabled={busy}>
          <Icon name="Search" className="size-3.5" />
          {tr("検索", "Search")}
        </Button>
      </form>
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
      {results ? (
        <div className="mt-2">
          <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("検索結果", "Search results")}</div>
          {results.length === 0 ? <p className="text-xs text-muted-foreground">{tr("見つかりませんでした。", "No results.")}</p> : list(results)}
        </div>
      ) : null}
      {recommended === null ? (
        <p className="mt-2 text-xs text-muted-foreground">{tr("おすすめを探しています…", "Looking for recommendations…")}</p>
      ) : (
        <>
          {(() => {
            const forProject = recommended.filter((item) => item.source === "project");
            const popular = recommended.filter((item) => item.source === "popular");
            const mine = recommended.filter((item) => item.source === "mine");
            return (
              <>
                {forProject.length > 0 ? (
                  <div className="mt-2">
                    <div className="mb-1 text-xs font-medium text-muted-foreground">{tr(`このプロジェクト向け（${terms.join(", ")}）`, `For this project (${terms.join(", ")})`)}</div>
                    {list(forProject)}
                  </div>
                ) : null}
                {popular.length > 0 ? (
                  <div className="mt-2">
                    <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("人気（週間ダウンロード順）", "Popular (by weekly downloads)")}</div>
                    {list(popular)}
                  </div>
                ) : null}
                {mine.length > 0 ? (
                  <div className="mt-2">
                    <button type="button" className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground" onClick={() => setShowMine(!showMine)} aria-expanded={showMine}>
                      <Icon name={showMine ? "ChevronDown" : "ChevronRight"} className="size-3" />
                      {tr(`普段の Pi で使っている拡張機能（${mine.length}）`, `Extensions you use in Pi (${mine.length})`)}
                    </button>
                    {showMine ? list(mine) : null}
                  </div>
                ) : null}
              </>
            );
          })()}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One profile

interface ModelLists {
  pi: PiModel[];
  codex: string[];
  claude: string[];
}

function modelSuggestions(provider: string, lists: ModelLists): string[] {
  if (provider === "pi") return lists.pi.map((model) => `${model.provider}/${model.id}`);
  if (provider === "codex") return lists.codex;
  if (provider.startsWith("claude")) return [...CLAUDE_ALIASES, ...lists.claude];
  if (provider === "deepseek-harness") return ["deepseek-v4-flash", "deepseek-v4-pro"];
  return [];
}

function ProfileCard({
  rpc,
  projectId,
  name,
  profile,
  isDefault,
  isNew,
  lists,
  onApply,
}: {
  rpc: Rpc;
  projectId: string;
  name: string;
  profile: Profile;
  isDefault: boolean;
  isNew: boolean;
  lists: ModelLists;
  onApply: (ops: RuntimeOp[]) => Promise<boolean>;
}) {
  const options = asRecord(profile.options);
  const [draftName, setDraftName] = useState(name);
  const [provider, setProvider] = useState(String(profile.provider ?? "pi"));
  const [model, setModel] = useState(String(profile.model ?? ""));
  const effortSpec = EFFORT[provider];
  const [effort, setEffort] = useState(effortSpec ? String(options[effortSpec.key] ?? "") : "");
  const [extensions, setExtensions] = useState<string[]>(Array.isArray(options.extensions) ? options.extensions.map(String) : []);
  const [fastMode, setFastMode] = useState(options.fast_mode === true);
  const [showPicker, setShowPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const saveGuard = useRef(false);
  const [open, setOpen] = useState(isNew);

  const otherOptions = Object.fromEntries(Object.entries(options).filter(([key]) => !MANAGED_OPTION_KEYS.has(key)));
  const otherFields = Object.fromEntries(Object.entries(profile).filter(([key]) => !["provider", "model", "options"].includes(key)));
  const suggestions = modelSuggestions(provider, lists);
  const datalistId = `takt-models-${name}`;
  const piModel = provider === "pi" ? lists.pi.find((candidate) => `${candidate.provider}/${candidate.id}` === model) : undefined;

  const buildProfile = (): Profile => {
    const nextOptions: Record<string, unknown> = { ...otherOptions };
    const spec = EFFORT[provider];
    if (spec && effort !== "") nextOptions[spec.key] = effort;
    if (provider === "pi" && extensions.length > 0) nextOptions.extensions = extensions;
    if (provider === "codex" && fastMode) nextOptions.fast_mode = true;
    return {
      ...otherFields,
      provider,
      ...(model.trim() === "" ? {} : { model: model.trim() }),
      ...(Object.keys(nextOptions).length === 0 ? {} : { options: nextOptions }),
    };
  };

  const save = async () => {
    const target = draftName.trim();
    if (target === "" || saveGuard.current) return;
    saveGuard.current = true;
    setBusy(true);
    const ops: RuntimeOp[] = [];
    if (!isNew && target !== name) ops.push({ op: "renameProfile", from: name, to: target });
    ops.push({ op: "setProfile", name: target, profile: buildProfile() });
    try {
      await onApply(ops);
    } finally {
      saveGuard.current = false;
      setBusy(false);
    }
  };

  return (
    <li className="border-b border-border last:border-b-0">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-left text-sm hover:bg-muted/50" aria-expanded={open}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 break-all font-medium">{isNew ? tr("新しいプロファイル", "New profile") : name}</span>
        {isDefault ? <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary">{tr("既定", "Default")}</span> : null}
        <span className="min-w-[min(100%,9rem)] flex-1 truncate text-xs text-muted-foreground">
          {String(profile.provider ?? "")} {String(profile.model ?? "")}
          {effortSpec && options[effortSpec.key] ? ` · ${String(options[effortSpec.key])}` : ""}
          {Array.isArray(options.extensions) && options.extensions.length > 0 ? tr(` · 拡張機能 ${options.extensions.length}`, ` · ${options.extensions.length} ${options.extensions.length === 1 ? "extension" : "extensions"}`) : ""}
        </span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-border bg-muted/30 px-3 py-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={tr("プロファイル名", "Profile name")}>
              <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} aria-label={tr("プロファイル名", "Profile name")} />
            </Field>
            <Field label={tr("プロバイダ", "Provider")}>
              <NativeSelect
                label={tr("プロバイダ", "Provider")}
                value={provider}
                onChange={(value) => {
                  setProvider(value);
                  const spec = EFFORT[value];
                  setEffort(spec ? String(options[spec.key] ?? "") : "");
                }}
                options={PROVIDERS.map((value) => ({ value, label: value }))}
              />
            </Field>
            <Field
              label={tr("モデル", "Model")}
              hint={
                provider === "pi"
                  ? piModel
                    ? `${piModel.provider} · context ${piModel.context}${piModel.thinking ? tr(" · thinking 対応", " · thinking supported") : tr(" · thinking 非対応", " · thinking not supported")}`
                    : tr("provider/model の形式。候補は pi --list-models の結果です", "Format: provider/model. Suggestions come from pi --list-models.")
                  : provider.startsWith("claude")
                    ? tr("opus / sonnet / haiku の別名か、モデル ID", "An alias (opus / sonnet / haiku) or a model ID")
                    : undefined
              }
            >
              <Input value={model} onChange={(event) => setModel(event.target.value)} list={datalistId} placeholder={tr("空欄ならプロバイダの既定", "Leave empty for the provider default")} aria-label={tr("モデル", "Model")} />
              <datalist id={datalistId}>
                {suggestions.map((suggestion) => (
                  <option key={suggestion} value={suggestion} />
                ))}
              </datalist>
            </Field>
            {effortSpec ? (
              <Field label={effortSpec.label}>
                {effortSpec.values.length > 0 ? (
                  <NativeSelect
                    label={effortSpec.label}
                    value={effort}
                    onChange={setEffort}
                    options={[{ value: "", label: tr("（既定）", "(default)") }, ...effortSpec.values.map((value) => ({ value, label: value }))]}
                  />
                ) : (
                  <Input value={effort} onChange={(event) => setEffort(event.target.value)} aria-label={effortSpec.label} />
                )}
              </Field>
            ) : null}
          </div>

          {provider === "codex" ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={fastMode} onCheckedChange={(checked) => setFastMode(checked === true)} />
              fast_mode
            </label>
          ) : null}

          {provider === "pi" ? (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{tr("Pi の拡張機能（extensions）", "Pi extensions (extensions)")}</span>
                <Button size="sm" variant="outline" className="h-7" onClick={() => setShowPicker(!showPicker)}>
                  <Icon name="Search" className="size-3.5" />
                  {showPicker ? tr("閉じる", "Close") : tr("拡張機能を探す", "Find extensions")}
                </Button>
              </div>
              {extensions.length === 0 ? (
                <p className="text-xs text-muted-foreground">{tr("なし。TAKT は Pi の全体設定を読み込まないため、使う拡張機能はここに指定します。", "None. TAKT does not load Pi's global settings, so list the extensions to use here.")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {extensions.map((spec) => (
                    <span key={spec} className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-xs">
                      {spec}
                      <button type="button" aria-label={tr(`${spec} を外す`, `Remove ${spec}`)} className="text-muted-foreground hover:text-destructive" onClick={() => setExtensions(extensions.filter((item) => item !== spec))}>
                        <Icon name="CircleX" className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {showPicker ? (
                <ExtensionPicker rpc={rpc} projectId={projectId} current={extensions} onAdd={(spec) => setExtensions((list) => (list.includes(spec) ? list : [...list, spec]))} />
              ) : null}
            </div>
          ) : null}

          {Object.keys(otherOptions).length > 0 || Object.keys(otherFields).length > 0 ? (
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">{tr("その他の設定（そのまま保持します。変更は YAML で行ってください）", "Other settings (kept as they are; edit them in YAML)")}</div>
              <pre className="max-h-32 overflow-auto rounded bg-muted p-2 text-[11px] max-md:whitespace-pre-wrap max-md:break-all">
                {JSON.stringify({ ...otherFields, ...(Object.keys(otherOptions).length > 0 ? { options: otherOptions } : {}) }, null, 2)}
              </pre>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || draftName.trim() === ""} onClick={() => void save()}>
              {tr("保存", "Save")}
            </Button>
            {!isNew && !isDefault ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void onApply([{ op: "setDefaultProfile", name }])}>
                {tr("既定にする", "Make default")}
              </Button>
            ) : null}
            {!isNew ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const copy = window.prompt(tr("複製先のプロファイル名", "Name for the copy"), `${name}-copy`);
                  if (copy) void onApply([{ op: "setProfile", name: copy, profile: buildProfile() }]);
                }}
              >
                {tr("複製", "Duplicate")}
              </Button>
            ) : null}
            {!isNew && !isDefault ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(tr(`プロファイル ${name} を削除します。よろしいですか？`, `Delete profile ${name}?`))) void onApply([{ op: "deleteProfile", name }]);
                }}
              >
                <Icon name="Trash2" className="size-3.5" />
                {tr("削除", "Delete")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// The tab: one page with every setting, a search that narrows it down, and
// jump links. The search matches section words, config.yaml fields (label,
// hint, key), and profiles (name, provider, model, extensions).

type SectionId = "language" | "update" | "profiles" | "targets" | "config" | "runtime";

// Titles are getters so they follow the language at render time; the search
// words carry both languages.
const SECTIONS: Array<{ id: SectionId; title: string; scoped: boolean; words: string }> = [
  { id: "language", get title() { return tr("表示言語", "Display language"); }, scoped: false, words: "表示言語 言語 日本語 英語 自動 language display locale english japanese auto" },
  { id: "update", get title() { return tr("更新", "Updates"); }, scoped: false, words: "更新 アップデート バージョン version update updates 変更履歴 changelog 巻き戻し rollback roll back 管理 SDK sdk managed npm mise takt-acp-bb 自己診断 diagnose" },
  { id: "profiles", get title() { return tr("プロファイル", "Profiles"); }, scoped: true, words: "プロファイル profile profiles プロバイダ provider モデル model 思考レベル thinking 推論 effort reasoning 拡張機能 extensions pi claude codex 既定 default" },
  { id: "targets", get title() { return tr("割り当て", "Assignments"); }, scoped: true, words: "割り当て assignment assignments ペルソナ persona タグ tag ステップ step 内部エージェント internal_agents assistant selector プール pool ladder 自動選択" },
  { id: "config", get title() { return "config.yaml"; }, scoped: true, words: "config.yaml 設定 settings" },
  { id: "runtime", get title() { return "runtime.yaml"; }, scoped: true, words: "runtime.yaml yaml 直接編集 edit directly assignments companion mcp" },
];
const section = (id: SectionId) => SECTIONS.find((candidate) => candidate.id === id)!;

function profileText(name: string, profile: Profile): string {
  const options = asRecord(profile.options);
  const extensions = Array.isArray(options.extensions) ? options.extensions.join(" ") : "";
  return `${name} ${String(profile.provider ?? "")} ${String(profile.model ?? "")} ${extensions}`;
}

/** `onOpenSetup` adds a button to the はじめに (onboarding) view. */
export function SettingsTab({ rpc, projectId, onOpenSetup }: { rpc: Rpc; projectId: string; onOpenSetup?: () => void }) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [scope, setScope] = useState<RuntimeScope>("global");
  const [file, setFile] = useCachedState<RuntimeFile>(`runtime:${projectId}:${scope}`);
  const [lists, setLists] = useState<ModelLists>({ pi: [], codex: [], claude: [] });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [version, setVersion] = useState(0);

  const load = useCallback(() => {
    // The answer for another scope or project (after switching) must not fill the editor.
    let cancelled = false;
    rpc.call("runtime_read", { projectId, scope }).then(
      (result) => {
        setFile(result);
        if (!cancelled) setRaw(result.text);
      },
      (cause) => !cancelled && setError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, scope]);
  useEffect(() => load(), [load]);
  // One runtime.yaml write at a time (profiles, defaults, assignments and the raw editor share it).
  const saving = useRef(false);

  useEffect(() => {
    rpc.call("pi_models", { projectId }).then((result) => setLists((current) => ({ ...current, pi: result.models })), () => undefined);
    rpc.call("provider_models", { projectId, providerId: "codex" }).then((result) => setLists((current) => ({ ...current, codex: result.models.map((model) => model.id) })), () => undefined);
    rpc.call("provider_models", { projectId, providerId: "claude-code" }).then((result) => setLists((current) => ({ ...current, claude: result.models.map((model) => model.id) })), () => undefined);
  }, [rpc, projectId]);

  // "/" jumps to the search, as in many settings pages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const data = asRecord(file?.data);
  const providerSection = asRecord(data.provider);
  const profiles = asRecord(providerSection.profiles) as Record<string, Profile>;
  const defaults = asRecord(providerSection.defaults);
  const defaultProfile = typeof defaults.profile === "string" ? defaults.profile : "";

  const apply = async (ops: RuntimeOp[]): Promise<boolean> => {
    if (saving.current) return false;
    saving.current = true;
    setNotice(null);
    setError(null);
    try {
      const result = await rpc.call("runtime_apply", { projectId, scope, ops });
      if (!result.ok) {
        setError(tr(`保存しませんでした。\n${result.error ?? ""}`, `Not saved.\n${result.error ?? ""}`));
        return false;
      }
      if (result.file) {
        setFile(result.file);
        setRaw(result.file.text);
      }
      setAdding(false);
      setVersion((value) => value + 1);
      setNotice(savedNotice(result.backup));
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      saving.current = false;
    }
  };

  const saveRaw = async () => {
    if (saving.current) return;
    saving.current = true;
    setNotice(null);
    setError(null);
    const result = await rpc.call("runtime_save", { projectId, scope, text: raw }).catch((cause: unknown) => {
      setError(errorText(cause));
      return null;
    });
    saving.current = false;
    if (!result) return;
    if (!result.ok) {
      setError(tr(`保存しませんでした。TAKT の検証で問題がありました:\n${result.error ?? ""}`, `Not saved. TAKT's validation found a problem:\n${result.error ?? ""}`));
      return;
    }
    if (result.file) setFile(result.file);
    setVersion((value) => value + 1);
    setNotice(savedNotice(result.backup));
  };

  // --- what the search shows ---
  const searching = query.trim() !== "";
  const profileHits = Object.entries(profiles).filter(([name, profile]) => matchesQuery(profileText(name, asRecord(profile) as Profile), query));
  const sectionMatches = (id: SectionId) => matchesQuery(`${section(id).title} ${section(id).words}`, query);
  const shown: Record<SectionId, boolean> = {
    language: !searching || sectionMatches("language"),
    update: !searching || sectionMatches("update"),
    profiles: !searching || sectionMatches("profiles") || profileHits.length > 0,
    targets: !searching || sectionMatches("targets"),
    config: !searching || configMatchCount(query) > 0 || sectionMatches("config"),
    runtime: !searching || sectionMatches("runtime"),
  };
  // A query naming the section itself shows the whole section.
  const profilesWhole = !searching || sectionMatches("profiles");
  const configWhole = !searching || sectionMatches("config");
  const visibleProfiles = profilesWhole ? Object.entries(profiles) : profileHits;
  const nothing = searching && !Object.values(shown).some(Boolean);

  const jump = (id: SectionId) => document.getElementById(`takt-settings-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const sectionHeader = (id: SectionId, extra?: ReactNode) => {
    const current = section(id);
    return (
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="shrink-0 text-base font-semibold">{current.title}</h2>
        {current.scoped ? <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{scope === "global" ? tr("全体", "Global") : tr("このプロジェクト", "This project")}</span> : null}
        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">{extra}</div>
      </div>
    );
  };

  return (
    <div className="space-y-8">
      {/* Search, scope and jump links stay at the top while the page scrolls. */}
      <div className="sticky top-0 z-10 -mx-1 space-y-2 bg-background/95 px-1 pb-2 pt-1 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          {onOpenSetup ? (
            <Button size="sm" variant="outline" onClick={onOpenSetup} aria-label={tr("はじめに: TAKT のセットアップを順に確認する", "Get started: check TAKT's setup step by step")}>
              <Icon name="Sparkles" className="size-3.5" />
              {tr("はじめに", "Get started")}
            </Button>
          ) : null}
          <div className="relative min-w-56 flex-1">
            <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setQuery("");
              }}
              placeholder={tr("設定を検索（例: thinking、Slack、並列、拡張機能）  /", "Search settings (e.g. thinking, Slack, concurrency, extensions)  /")}
              aria-label={tr("設定を検索", "Search settings")}
              className="h-9 pl-8"
            />
          </div>
          <div role="tablist" aria-label={tr("設定の範囲", "Settings scope")} className={cn("flex max-w-full rounded-md border border-border p-0.5", SIDEWAYS_SCROLL_CLASS)}>
            {(
              [
                ["global", tr("全体（~/.takt）", "Global (~/.takt)")],
                ["project", tr("このプロジェクト（.takt）", "This project (.takt)")],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                role="tab"
                type="button"
                aria-selected={scope === value}
                onClick={() => {
                  setScope(value);
                  setNotice(null);
                  setError(null);
                }}
                className={cn("shrink-0 whitespace-nowrap rounded px-3 py-1 text-sm max-md:px-2 max-md:pointer-coarse:py-1.5", scope === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <nav aria-label={tr("設定の目次", "Settings contents")} className="flex flex-wrap gap-1 text-xs">
          {SECTIONS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              disabled={!shown[entry.id]}
              onClick={() => jump(entry.id)}
              className={cn("rounded-full border border-border px-2.5 py-0.5", shown[entry.id] ? "text-foreground hover:bg-muted" : "text-muted-foreground/50")}
            >
              {entry.title}
              {searching && entry.id === "config" && configMatchCount(query) > 0 ? `（${configMatchCount(query)}）` : ""}
              {searching && entry.id === "profiles" && !profilesWhole && profileHits.length > 0 ? `（${profileHits.length}）` : ""}
            </button>
          ))}
        </nav>
        {notice ? <p className="text-sm text-primary">{notice}</p> : null}
        {error ? <pre className="whitespace-pre-wrap break-words text-sm text-destructive">{error}</pre> : null}
      </div>

      {nothing ? <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">{tr(`「${query}」に一致する設定はありません。`, `No settings match "${query}".`)}</div> : null}

      {shown.language ? (
        <section id="takt-settings-language" className="scroll-mt-28">
          {sectionHeader("language", <LangSwitch />)}
          <p className="text-xs text-muted-foreground">{tr("プラグインの表示言語。自動はシステムの言語に合わせます（日本語なら日本語、それ以外は英語）。", "The plugin's display language. Auto follows the system language (Japanese for Japanese, English otherwise).")}</p>
        </section>
      ) : null}

      {shown.update ? (
        <section id="takt-settings-update" className="scroll-mt-28">
          {sectionHeader("update")}
          <UpdatePanel rpc={rpc} projectId={projectId} />
        </section>
      ) : null}

      {shown.profiles || shown.targets || shown.runtime ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{file?.path}</span>
            {file ? (
              file.validation.ok ? (
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">{file.exists ? tr("TAKT の検証 OK", "Passes TAKT validation") : tr("まだありません", "Not created yet")}</span>
              ) : (
                <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] text-destructive">{tr("TAKT の検証でエラー", "TAKT validation error")}</span>
              )
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {tr("プロファイル・割り当て・runtime.yaml は同じファイル（runtime.yaml）です。両方にある場合はプロジェクトの設定が優先されます（同じ名前のプロファイルは丸ごと置き換わります）。保存する前に TAKT 自身で検証し、元のファイルをバックアップします。", "Profiles, assignments and runtime.yaml are the same file (runtime.yaml). When both exist, the project settings take priority (a profile with the same name is replaced entirely). Before saving, TAKT itself validates the result and the original file is backed up.")}
          </p>
          {file?.validation.warning ? <p className="mt-1 text-xs text-muted-foreground">{file.validation.warning}</p> : null}
          {file && !file.validation.ok ? <pre className="mt-2 whitespace-pre-wrap break-words rounded bg-destructive/10 p-2 text-[11px] text-destructive">{file.validation.error}</pre> : null}
          {file && !file.validation.ok ? (
            <div className="mt-2 flex">
              <FixWithAI rpc={rpc} projectId={projectId} title={tr(`${file.path} が TAKT の検証を通らない`, `${file.path} fails TAKT validation`)} problem={tr(`ファイル: ${file.path}\n\nTAKT（RuntimeProviderFileSchema）の検証エラー:\n${file.validation.error ?? ""}`, `File: ${file.path}\n\nTAKT (RuntimeProviderFileSchema) validation error:\n${file.validation.error ?? ""}`)} />
            </div>
          ) : null}
        </div>
      ) : null}

      {shown.profiles ? (
        <section id="takt-settings-profiles" className="scroll-mt-28">
          {sectionHeader(
            "profiles",
            <>
              {Object.keys(profiles).length > 0 ? (
                <label className="flex items-center gap-1.5 text-sm">
                  {tr("既定", "Default")}
                  <NativeSelect
                    label={tr("既定のプロファイル", "Default profile")}
                    value={defaultProfile}
                    onChange={(value) => value && void apply([{ op: "setDefaultProfile", name: value }])}
                    options={[
                      ...(defaultProfile === "" ? [{ value: "", label: defaults.ladder ? "（ladder）" : defaults.assignment ? `（assignment: ${String(defaults.assignment)}）` : tr("（未設定）", "(not set)") }] : []),
                      ...Object.keys(profiles).map((name) => ({ value: name, label: name })),
                    ]}
                  />
                </label>
              ) : null}
              <Button size="sm" variant={adding ? "secondary" : "default"} onClick={() => setAdding(!adding)}>
                <Icon name="Plus" className="size-3.5" />
                {tr("新しいプロファイル", "New profile")}
              </Button>
            </>,
          )}
          {file === null ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{tr("読み込み中…", "Loading…")}</div>
          ) : (
            <ul key={version} className="overflow-hidden rounded-lg border border-border bg-card">
              {adding ? <ProfileCard rpc={rpc} projectId={projectId} name="" profile={{ provider: "pi" }} isDefault={false} isNew lists={lists} onApply={apply} /> : null}
              {visibleProfiles.map(([name, profile]) => (
                <ProfileCard key={name} rpc={rpc} projectId={projectId} name={name} profile={asRecord(profile) as Profile} isDefault={name === defaultProfile} isNew={false} lists={lists} onApply={apply} />
              ))}
              {!adding && Object.keys(profiles).length === 0 ? (
                <li className="px-3 py-4 text-center text-sm text-muted-foreground">{tr("プロファイルはありません。「新しいプロファイル」から作成できます。", "No profiles. Create one with \"New profile\".")}</li>
              ) : null}
            </ul>
          )}
        </section>
      ) : null}

      {shown.targets ? (
        <section id="takt-settings-targets" className="scroll-mt-28">
          {sectionHeader("targets")}
          {file !== null ? <TargetsPanel key={scope} rpc={rpc} projectId={projectId} scope={scope} file={file} onApply={apply} /> : null}
        </section>
      ) : null}

      {shown.config ? (
        <section id="takt-settings-config" className="scroll-mt-28">
          {sectionHeader("config")}
          <ConfigPanel key={scope} rpc={rpc} projectId={projectId} scope={scope} query={configWhole ? "" : query} />
        </section>
      ) : null}

      {shown.runtime && file !== null ? (
        <section id="takt-settings-runtime" className="scroll-mt-28">
          {sectionHeader("runtime")}
          <button type="button" className="flex items-center gap-1 text-sm font-medium" onClick={() => setRawOpen(!rawOpen)} aria-expanded={rawOpen}>
            <Icon name={rawOpen ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
            {tr("YAML を直接編集", "Edit YAML directly")}
          </button>
          <p className="mt-1 text-[11px] text-muted-foreground">{tr("フォームにない項目（assignments、companion、mcp など）はここで編集します。コメントは保持されます。", "Edit items that are not in the form (assignments, companion, mcp, etc.) here. Comments are kept.")}</p>
          {rawOpen ? (
            <div className="mt-2">
              <textarea
                value={raw}
                onChange={(event) => setRaw(event.target.value)}
                spellCheck={false}
                rows={18}
                aria-label="runtime.yaml"
                className="w-full rounded-md border border-border bg-background p-2 font-mono text-xs"
              />
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void saveRaw()}>
                  {tr("検証して保存", "Validate and save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRaw(file.text)}>
                  {tr("元に戻す", "Revert")}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

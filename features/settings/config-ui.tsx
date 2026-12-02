// The "config.yaml" sub-tab: the common keys of TAKT's global
// (~/.takt/config.yaml) and project (.takt/config.yaml) configuration as a form,
// plus the raw YAML. A save is checked with TAKT's own GlobalConfigSchema /
// ProjectConfigSchema first, keeps comments, and leaves a backup.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { errorText, peekCache, remember } from "../../lib/ui";
import type { Rpc } from "../../lib/ui";
import type { ConfigFile, RuntimeScope } from "./contract";
import { FixWithAI } from "../director/fix-ui";

type Plain = Record<string, unknown>;

interface Field {
  key: string;
  label: string;
  hint: string;
  /** list: comma-separated strings, saved as a YAML sequence. */
  type: "bool" | "int" | "string" | "enum" | "list";
  /** Where the key is valid: the project file takes fewer keys than the global one. */
  scope: "both" | "global";
  min?: number;
  max?: number;
  options?: Array<{ value: string; label: string }>;
  /** TAKT's default, for the hint. */
  fallback?: string;
}

interface Group {
  title: string;
  fields: Field[];
}

const GROUPS: Group[] = [
  {
    title: "全般",
    fields: [
      { key: "language", label: "表示言語", hint: "TAKT の画面・メッセージの言語", type: "enum", scope: "both", options: [{ value: "ja", label: "日本語（ja）" }, { value: "en", label: "English（en）" }], fallback: "en" },
      { key: "base_branch", label: "基準ブランチ（base_branch）", hint: "タスクの作業ブランチの分岐元。空欄ならリモートの既定ブランチ", type: "string", scope: "both" },
      { key: "branch_name_strategy", label: "ブランチ名の付け方", hint: "romaji は日本語をローマ字にし、ai は AI が名前を考えます", type: "enum", scope: "both", options: [{ value: "romaji", label: "romaji" }, { value: "ai", label: "ai" }], fallback: "romaji" },
      { key: "vcs_provider", label: "VCS（vcs_provider）", hint: "github.com / gitlab.com 以外のホストでは指定が必要", type: "enum", scope: "both", options: [{ value: "github", label: "github" }, { value: "gitlab", label: "gitlab" }], fallback: "自動判定" },
      { key: "worktree_dir", label: "クローンの置き場所（worktree_dir）", hint: "空欄なら ../{クローン名}", type: "string", scope: "global" },
      { key: "auto_fetch", label: "クローン前に fetch（auto_fetch）", hint: "クローンを作る前にリモートを取得して最新にする", type: "bool", scope: "global", fallback: "いいえ" },
      { key: "minimal_output", label: "AI の出力を抑える（minimal_output）", hint: "CI 向け", type: "bool", scope: "both", fallback: "いいえ" },
      { key: "enable_builtin_workflows", label: "同梱の workflow を使う", hint: "enable_builtin_workflows", type: "bool", scope: "global", fallback: "はい" },
    ],
  },
  {
    title: "実行",
    fields: [
      { key: "concurrency", label: "同時に動かすタスク数（concurrency）", hint: "takt run / watch の並列数。1〜10", type: "int", scope: "both", min: 1, max: 10, fallback: "1" },
      { key: "task_poll_interval_ms", label: "新しいタスクの確認間隔（ミリ秒）", hint: "task_poll_interval_ms。100〜5000", type: "int", scope: "both", min: 100, max: 5000, fallback: "500" },
      { key: "auto_requeue_max_attempts", label: "失敗時の自動やり直し回数", hint: "auto_requeue_max_attempts。0 で自動やり直しなし", type: "int", scope: "both", min: 0, fallback: "0" },
      { key: "ignore_exceed", label: "反復上限を無視（ignore_exceed）", hint: "takt run / watch で反復回数の上限を超えても続ける", type: "bool", scope: "both", fallback: "いいえ" },
      { key: "interactive_preview_steps", label: "対話モードのステップ先読み数", hint: "interactive_preview_steps。0〜10", type: "int", scope: "both", min: 0, max: 10, fallback: "3" },
      { key: "sync_project_local_takt_on_retry", label: "再試行時に .takt を同期", hint: "sync_project_local_takt_on_retry", type: "bool", scope: "both", fallback: "はい" },
    ],
  },
  {
    title: "プルリクエスト",
    fields: [
      { key: "auto_pr", label: "実行後に PR を作成（auto_pr）", hint: "worktree で実行したあと PR を自動作成", type: "bool", scope: "both" },
      { key: "draft_pr", label: "ドラフトで作る（draft_pr）", hint: "自動作成する PR をドラフトにする", type: "bool", scope: "both", fallback: "いいえ" },
    ],
  },
  {
    title: "マネージャー / ディレクターの Slack",
    fields: [
      { key: "manager.slack.channel_id", label: "マネージャーのチャンネル ID", hint: "manager.slack.channel_id（例: C0MGR）。トークンはここには書かず、daemon を起動するシェルの環境変数 TAKT_SLACK_APP_TOKEN / TAKT_SLACK_BOT_TOKEN に設定します", type: "string", scope: "global" },
      { key: "manager.slack.allowed_user_ids", label: "マネージャーを操作できるユーザー", hint: "manager.slack.allowed_user_ids。Slack のユーザー ID をカンマ区切りで入力（空にすると誰も操作できません）", type: "list", scope: "global" },
      { key: "director.slack.channel_id", label: "ディレクターのチャンネル ID", hint: "director.slack.channel_id（例: C0DIR）。マネージャーと同じ Slack App を使い、ボットをチャンネルに招待します", type: "string", scope: "global" },
      { key: "director.slack.allowed_user_ids", label: "ディレクターと話せるユーザー", hint: "director.slack.allowed_user_ids。発言と、登録・問い合わせのボタン操作に適用されます。変更後は daemon を再起動してください", type: "list", scope: "global" },
    ],
  },
  {
    title: "通知とスリープ",
    fields: [
      { key: "prevent_sleep", label: "スリープを防ぐ（prevent_sleep）", hint: "macOS の caffeinate を使う", type: "bool", scope: "global", fallback: "いいえ" },
      { key: "notification_sound", label: "通知音（notification_sound）", hint: "通知音全体のオン・オフ", type: "bool", scope: "global", fallback: "はい" },
      { key: "notification_sound_events.iteration_limit", label: "通知音: 反復の上限に達したとき", hint: "notification_sound_events.iteration_limit", type: "bool", scope: "global" },
      { key: "notification_sound_events.workflow_complete", label: "通知音: workflow が完了したとき", hint: "notification_sound_events.workflow_complete", type: "bool", scope: "global" },
      { key: "notification_sound_events.workflow_abort", label: "通知音: workflow が中断したとき", hint: "notification_sound_events.workflow_abort", type: "bool", scope: "global" },
      { key: "notification_sound_events.run_complete", label: "通知音: run が完了したとき", hint: "notification_sound_events.run_complete", type: "bool", scope: "global" },
      { key: "notification_sound_events.run_abort", label: "通知音: run が中断したとき", hint: "notification_sound_events.run_abort", type: "bool", scope: "global" },
    ],
  },
];

const ALL_FIELDS = GROUPS.flatMap((group) => group.fields);

/** Every word of the query appears in the text (case-insensitive). */
export function matchesQuery(text: string, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = text.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function fieldText(group: Group, field: Field): string {
  return `${group.title} ${field.label} ${field.hint} ${field.key} ${field.fallback ?? ""}`;
}

/** How many config.yaml fields the query finds (all of them for an empty query). */
export function configMatchCount(query: string): number {
  if (query.trim() === "") return ALL_FIELDS.length;
  return GROUPS.reduce((count, group) => count + group.fields.filter((field) => matchesQuery(fieldText(group, field), query)).length, 0);
}
const FORM_ROOTS = new Set(ALL_FIELDS.map((field) => field.key.split(".")[0] as string));

function valueAt(data: unknown, key: string): unknown {
  let current: unknown = data;
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Plain)[part];
  }
  return current;
}

/** The form holds strings: "" is unset. */
function toDraft(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

function parseDraft(field: Field, draft: string): string | number | boolean | string[] | null {
  if (draft === "") return null;
  if (field.type === "bool") return draft === "true";
  if (field.type === "int") return Number(draft);
  if (field.type === "list") return draft.split(",").map((item) => item.trim()).filter((item) => item !== "");
  return draft;
}

function fieldProblem(field: Field, draft: string): string | null {
  if (draft === "" || field.type !== "int") return null;
  const value = Number(draft);
  if (!Number.isInteger(value)) return "整数で入力してください";
  if (field.min !== undefined && value < field.min) return `${field.min} 以上`;
  if (field.max !== undefined && value > field.max) return `${field.max} 以下`;
  return null;
}

function Control({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  const base = "h-8 rounded-md border border-border bg-background px-2 text-sm";
  if (field.type === "bool") {
    return (
      <select aria-label={field.label} value={value} onChange={(event) => onChange(event.target.value)} className={base}>
        <option value="">未設定</option>
        <option value="true">はい</option>
        <option value="false">いいえ</option>
      </select>
    );
  }
  if (field.type === "enum") {
    return (
      <select aria-label={field.label} value={value} onChange={(event) => onChange(event.target.value)} className={base}>
        <option value="">未設定</option>
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Input
      aria-label={field.label}
      value={value}
      inputMode={field.type === "int" ? "numeric" : undefined}
      onChange={(event) => onChange(event.target.value)}
      placeholder="未設定"
      className="h-8 w-56 max-w-full"
    />
  );
}

export function ConfigPanel({ rpc, projectId, scope, query = "" }: { rpc: Rpc; projectId: string; scope: RuntimeScope; query?: string }) {
  const cacheKey = `config:${projectId}:${scope}`;
  const [file, setFile] = useState<ConfigFile | null>(() => peekCache<ConfigFile>(cacheKey));
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const cached = peekCache<ConfigFile>(cacheKey);
    return cached ? Object.fromEntries(ALL_FIELDS.map((field) => [field.key, toDraft(valueAt(cached.data, field.key))])) : {};
  });
  const [raw, setRaw] = useState(() => peekCache<ConfigFile>(cacheKey)?.text ?? "");
  const [rawOpen, setRawOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);

  const adopt = useCallback((next: ConfigFile) => {
    remember(`config:${next.path}`, next);
    setFile(next);
    setRaw(next.text);
    setDraft(Object.fromEntries(ALL_FIELDS.map((field) => [field.key, toDraft(valueAt(next.data, field.key))])));
  }, []);

  useEffect(() => {
    const cached = peekCache<ConfigFile>(cacheKey);
    if (cached) adopt(cached);
    else setFile(null);
    setNotice(null);
    setError(null);
    let cancelled = false;
    rpc.call("config_read", { projectId, scope }).then(
      (next) => {
        remember(cacheKey, next);
        // A read for another project or scope (after switching) must not replace the form.
        if (!cancelled) adopt(next);
      },
      (cause) => !cancelled && setError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, scope, adopt, cacheKey]);

  const fields = useMemo(() => ALL_FIELDS.filter((field) => scope === "global" || field.scope === "both"), [scope]);
  const changed = useMemo(() => {
    if (!file) return [];
    return fields.filter((field) => (draft[field.key] ?? "") !== toDraft(valueAt(file.data, field.key)));
  }, [file, draft, fields]);
  const problems = changed.map((field) => fieldProblem(field, draft[field.key] ?? "")).filter((problem) => problem !== null);

  const afterSave = (result: { ok: boolean; error: string | null; backup: string | null; file: ConfigFile | null }) => {
    if (!result.ok) {
      setError(`保存しませんでした。\n${result.error ?? ""}`);
      return;
    }
    if (result.file) adopt(result.file);
    setNotice(`保存しました${result.backup ? `（元のファイル: ${result.backup.split("/").at(-1)}）` : ""}`);
  };

  const save = async () => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const set: Record<string, string | number | boolean | string[] | null> = {};
      for (const field of changed) set[field.key] = parseDraft(field, draft[field.key] ?? "");
      afterSave(await rpc.call("config_apply", { projectId, scope, set }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const saveRaw = async () => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      afterSave(await rpc.call("config_save", { projectId, scope, text: raw }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const otherKeys = file && file.data && typeof file.data === "object" && !Array.isArray(file.data) ? Object.keys(file.data as Plain).filter((key) => !FORM_ROOTS.has(key)) : [];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{file?.path}</span>
          {file ? (
            file.validation.ok ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">{file.exists ? "TAKT の検証 OK" : "まだありません"}</span>
            ) : (
              <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] text-destructive">TAKT の検証でエラー</span>
            )
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {scope === "global"
            ? "~/.takt/config.yaml です。「未設定」の項目はファイルに書き込まれず、TAKT の既定値が使われます。"
            : "プロジェクトの .takt/config.yaml です。「未設定」の項目には全体の設定（なければ既定値）が使われます。"}
          保存する前に TAKT 自身のスキーマで検証し、元のファイルをバックアップします。コメントは保持されます。
        </p>
        {file?.validation.warning ? <p className="mt-1 whitespace-pre-wrap text-xs text-amber-700 dark:text-amber-400">{file.validation.warning}</p> : null}
        {file && !file.validation.ok ? <pre className="mt-2 whitespace-pre-wrap rounded bg-destructive/10 p-2 text-[11px] text-destructive">{file.validation.error}</pre> : null}
        {file && !file.validation.ok ? (
          <div className="mt-2 flex">
            <FixWithAI rpc={rpc} projectId={projectId} title={`${file.path} が TAKT の検証を通らない`} problem={`ファイル: ${file.path}\n\nTAKT（GlobalConfigSchema / ProjectConfigSchema）の検証エラー:\n${file.validation.error ?? ""}`} />
          </div>
        ) : null}
      </div>

      {notice ? <p className="text-sm text-primary">{notice}</p> : null}
      {error ? <pre className="whitespace-pre-wrap text-sm text-destructive">{error}</pre> : null}

      {file === null ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">読み込み中…</div>
      ) : (
        <>
          {GROUPS.map((group) => {
            const visible = group.fields.filter((field) => fields.includes(field) && (query.trim() === "" || matchesQuery(fieldText(group, field), query)));
            if (visible.length === 0) return null;
            return (
              <section key={group.title}>
                <h2 className="mb-2 text-sm font-semibold">{group.title}</h2>
                <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                  {visible.map((field) => {
                    const value = draft[field.key] ?? "";
                    const problem = fieldProblem(field, value);
                    const edited = changed.includes(field);
                    return (
                      <li key={field.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                        <div className="min-w-0 basis-72 flex-1">
                          <div className="text-sm">
                            {field.label}
                            {edited ? <span className="ml-1.5 text-[11px] text-amber-600 dark:text-amber-400">変更あり</span> : null}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {field.hint}
                            {field.fallback ? `（既定: ${field.fallback}）` : ""}
                          </div>
                        </div>
                        <Control field={field} value={value} onChange={(next) => setDraft((current) => ({ ...current, [field.key]: next }))} />
                        {problem ? <span className="basis-full text-xs text-destructive sm:basis-auto">{problem}</span> : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}

          <div className="sticky bottom-0 flex items-center gap-2 rounded-lg border border-border bg-card/95 px-3 py-2 backdrop-blur">
            <Button size="sm" disabled={busy || changed.length === 0 || problems.length > 0} onClick={() => void save()}>
              <Icon name={busy ? "Spinner" : "Check"} className="size-3.5" />
              検証して保存{changed.length > 0 ? `（${changed.length} 件）` : ""}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || changed.length === 0} onClick={() => file && adopt(file)}>
              変更を戻す
            </Button>
            {otherKeys.length > 0 ? <span className="ml-auto truncate text-[11px] text-muted-foreground">フォームにないキー: {otherKeys.join(", ")}（YAML で編集）</span> : null}
          </div>

          <section>
            <button type="button" className="flex items-center gap-1 text-sm font-semibold" onClick={() => setRawOpen(!rawOpen)} aria-expanded={rawOpen}>
              <Icon name={rawOpen ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
              YAML を直接編集
            </button>
            {rawOpen ? (
              <div className="mt-2">
                <textarea
                  value={raw}
                  onChange={(event) => setRaw(event.target.value)}
                  spellCheck={false}
                  rows={16}
                  aria-label="config.yaml"
                  className="w-full rounded-md border border-border bg-background p-2 font-mono text-xs"
                />
                <div className="mt-2 flex gap-2">
                  <Button size="sm" disabled={busy || raw === file.text} onClick={() => void saveRaw()}>
                    検証して保存
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRaw(file.text)}>
                    元に戻す
                  </Button>
                </div>
              </div>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}

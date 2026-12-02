// The "割り当て" sub-tab: runtime.yaml provider.targets (personas / tags /
// steps / internal_agents → profile, pool or ladder) and provider.auto_routing.
//
// Edits go through runtime_apply ops, which check references (a profile or pool
// that does not exist is refused) and validate with TAKT's own schema first.
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { errorText } from "../../lib/ui";
import type { Rpc } from "../../lib/ui";
import type { RuntimeFile, RuntimeOp, RuntimeScope, TargetSuggestions } from "./contract";

type Kind = "personas" | "tags" | "steps" | "internal_agents";
type Form = "profile" | "pool" | "ladder";
type Plain = Record<string, unknown>;

const KINDS: Array<{ kind: Kind; title: string; hint: string; suggestKey: "personas" | "tags" | "steps" | "internalAgents" }> = [
  { kind: "personas", title: "ペルソナ", hint: "workflow のステップが使うペルソナ（coder など）ごとに割り当てます。", suggestKey: "personas" },
  { kind: "tags", title: "タグ", hint: "ステップのタグ（review、plan など）ごとに割り当てます。", suggestKey: "tags" },
  { kind: "steps", title: "ステップ", hint: "<workflow 名>/<ステップ名> で特定のステップを指定します。最も優先されます。", suggestKey: "steps" },
  { kind: "internal_agents", title: "内部エージェント", hint: "selector や assistant など、workflow の外で動く TAKT 内部のエージェントです。プールは使えません。", suggestKey: "internalAgents" },
];

function asRecord(value: unknown): Plain {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Plain) : {};
}

function formOf(assignment: Plain): Form {
  if (typeof assignment.pool === "string") return "pool";
  if (Array.isArray(assignment.ladder)) return "ladder";
  return "profile";
}

const selectClass = "h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm";

function Pick({ value, onChange, options, label, empty }: { value: string; onChange: (value: string) => void; options: string[]; label: string; empty?: string }) {
  const list = value !== "" && !options.includes(value) ? [value, ...options] : options;
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={selectClass}>
      <option value="">{empty ?? "選んでください"}</option>
      {list.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  );
}

/** Delete needs a second click. */
function DeleteButton({ onConfirm, label }: { onConfirm: () => void; label: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "ghost"}
      aria-label={label}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      <Icon name="Trash2" className="size-3.5" />
      {armed ? "本当に削除" : "削除"}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Ladder: profiles in order

function LadderEditor({ value, onChange, profiles }: { value: string[]; onChange: (value: string[]) => void; profiles: string[] }) {
  const move = (index: number, delta: number) => {
    const next = [...value];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target] as string, next[index] as string];
    onChange(next);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <ol className="flex flex-wrap items-center gap-1">
        {value.map((name, index) => (
          <li key={`${name}-${index}`} className="flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-xs">
            <span className="text-muted-foreground">{index + 1}.</span>
            {name}
            <button type="button" aria-label={`${name} を前へ`} className="px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={index === 0} onClick={() => move(index, -1)}>
              ←
            </button>
            <button type="button" aria-label={`${name} を後ろへ`} className="px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={index === value.length - 1} onClick={() => move(index, 1)}>
              →
            </button>
            <button type="button" aria-label={`${name} を外す`} className="px-0.5 text-muted-foreground hover:text-destructive" onClick={() => onChange(value.filter((_, at) => at !== index))}>
              ×
            </button>
          </li>
        ))}
        <li>
          <Pick value="" onChange={(name) => name && onChange([...value, name])} options={profiles} label="ladder に追加するプロファイル" empty="＋ 追加" />
        </li>
      </ol>
      <span className="text-[11px] text-muted-foreground">先頭から順に使い、ステップが上位のモデルを求めると次に進みます。</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One target row

interface Names {
  profiles: string[];
  pools: string[];
}

function TargetRow({
  kind,
  name,
  assignment,
  isNew,
  suggestions,
  names,
  existing,
  onApply,
  onCancel,
}: {
  kind: Kind;
  name: string;
  assignment: Plain;
  isNew: boolean;
  suggestions: string[];
  names: Names;
  existing: string[];
  onApply: (ops: RuntimeOp[]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [draftName, setDraftName] = useState(name);
  const [form, setForm] = useState<Form>(formOf(assignment));
  const [profile, setProfile] = useState(typeof assignment.profile === "string" ? assignment.profile : "");
  const [pool, setPool] = useState(typeof assignment.pool === "string" ? assignment.pool : "");
  const [ladder, setLadder] = useState<string[]>(Array.isArray(assignment.ladder) ? assignment.ladder.map(String) : []);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const listId = `targets-${kind}-${isNew ? "new" : name}`;
  const poolAllowed = kind !== "internal_agents";

  const built: { profile?: string; pool?: string; ladder?: string[] } | null =
    form === "profile" ? (profile ? { profile } : null) : form === "pool" ? (pool ? { pool } : null) : ladder.length > 0 ? { ladder } : null;
  const trimmed = draftName.trim();
  const clash = isNew && existing.includes(trimmed);
  const dirty = isNew || JSON.stringify(built) !== JSON.stringify(Object.fromEntries(Object.entries({ profile: assignment.profile, pool: assignment.pool, ladder: assignment.ladder }).filter(([, v]) => v !== undefined)));
  const valid = built !== null && trimmed !== "" && !clash;

  const save = async () => {
    if (!built || !valid || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await onApply([{ op: "setTarget", kind, name: trimmed, assignment: built }]);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2">
      {isNew ? (
        <>
          <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} list={listId} placeholder="名前" aria-label="名前" className="h-8 w-56" />
          <datalist id={listId}>
            {suggestions
              .filter((candidate) => !existing.includes(candidate))
              .map((candidate) => (
                <option key={candidate} value={candidate} />
              ))}
          </datalist>
        </>
      ) : (
        <span className="w-56 max-w-full break-all text-sm font-medium">{name}</span>
      )}
      <Icon name="ChevronRight" className="size-3.5 text-muted-foreground" />
      <select aria-label="割り当て方法" value={form} onChange={(event) => setForm(event.target.value as Form)} className={selectClass}>
        <option value="profile">プロファイル</option>
        {poolAllowed ? <option value="pool">プール（自動選択）</option> : null}
        <option value="ladder">ladder（段階）</option>
      </select>
      {form === "profile" ? <Pick value={profile} onChange={setProfile} options={names.profiles} label="プロファイル" /> : null}
      {form === "pool" ? <Pick value={pool} onChange={setPool} options={names.pools} label="プール" empty={names.pools.length === 0 ? "プールがありません" : undefined} /> : null}
      {form === "ladder" ? <LadderEditor value={ladder} onChange={setLadder} profiles={names.profiles} /> : null}
      <div className="ml-auto flex items-center gap-1">
        <Button size="sm" disabled={!valid || !dirty || busy} onClick={() => void save()}>
          保存
        </Button>
        {isNew ? (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            やめる
          </Button>
        ) : (
          <DeleteButton label={`${name} の割り当てを削除`} onConfirm={() => void onApply([{ op: "deleteTarget", kind, name }])} />
        )}
      </div>
      {clash ? <p className="basis-full text-xs text-destructive">同じ名前がすでにあります。</p> : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// auto_routing

interface PoolDraft {
  candidates: Array<{ profile: string; tier: string }>;
  fallback: string;
}

function PoolCard({
  name,
  pool,
  isNew,
  profiles,
  existing,
  onApply,
  onCancel,
}: {
  name: string;
  pool: Plain;
  isNew: boolean;
  profiles: string[];
  existing: string[];
  onApply: (ops: RuntimeOp[]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const initial: PoolDraft = {
    candidates: (Array.isArray(pool.candidates) ? pool.candidates : []).map((candidate) => ({
      profile: String(asRecord(candidate).profile ?? ""),
      tier: String(asRecord(candidate).tier ?? ""),
    })),
    fallback: typeof pool.fallback_profile === "string" ? pool.fallback_profile : "",
  };
  const [draftName, setDraftName] = useState(name);
  const [draft, setDraft] = useState<PoolDraft>(isNew ? { candidates: [{ profile: "", tier: "" }], fallback: "" } : initial);
  const [open, setOpen] = useState(isNew);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const trimmed = draftName.trim();
  const clash = isNew && existing.includes(trimmed);
  const valid = trimmed !== "" && !clash && draft.candidates.length > 0 && draft.candidates.every((candidate) => candidate.profile !== "");
  const dirty = isNew || JSON.stringify(draft) !== JSON.stringify(initial);

  const setCandidate = (index: number, patch: Partial<PoolDraft["candidates"][number]>) =>
    setDraft((current) => ({ ...current, candidates: current.candidates.map((candidate, at) => (at === index ? { ...candidate, ...patch } : candidate)) }));

  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
    await onApply([
      {
        op: "setPool",
        name: trimmed,
        candidates: draft.candidates.map((candidate) => (candidate.tier ? { profile: candidate.profile, tier: candidate.tier as "low" | "medium" | "high" } : { profile: candidate.profile })),
        fallbackProfile: draft.fallback === "" ? null : draft.fallback,
      },
    ]);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <li className="px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        {isNew ? (
          <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} placeholder="プール名" aria-label="プール名" className="h-8 w-56" />
        ) : (
          <button type="button" className="flex items-center gap-1 text-sm font-medium" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
            {name}
          </button>
        )}
        <span className="text-xs text-muted-foreground">候補 {draft.candidates.length} 件</span>
        {!isNew ? <DeleteButton label={`プール ${name} を削除`} onConfirm={() => void onApply([{ op: "deletePool", name }])} /> : null}
      </div>
      {open ? (
        <div className="mt-2 space-y-2">
          <ul className="space-y-1">
            {draft.candidates.map((candidate, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2">
                <span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>
                <Pick value={candidate.profile} onChange={(value) => setCandidate(index, { profile: value })} options={profiles} label="候補のプロファイル" />
                <select aria-label="tier" value={candidate.tier} onChange={(event) => setCandidate(index, { tier: event.target.value })} className={selectClass}>
                  <option value="">tier なし</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
                <button type="button" aria-label="候補を外す" className="text-muted-foreground hover:text-destructive" onClick={() => setDraft((current) => ({ ...current, candidates: current.candidates.filter((_, at) => at !== index) }))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="outline" onClick={() => setDraft((current) => ({ ...current, candidates: [...current.candidates, { profile: "", tier: "" }] }))}>
            <Icon name="Plus" className="size-3.5" />
            候補を追加
          </Button>
          <label className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">選択できなかった場合（fallback）</span>
            <Pick value={draft.fallback} onChange={(value) => setDraft((current) => ({ ...current, fallback: value }))} options={profiles} label="fallback" empty="なし" />
          </label>
          {clash ? <p className="text-xs text-destructive">同じ名前のプールがあります。</p> : null}
          <div className="flex gap-2">
            <Button size="sm" disabled={!valid || !dirty || busy} onClick={() => void save()}>
              保存
            </Button>
            {isNew ? (
              <Button size="sm" variant="ghost" onClick={onCancel}>
                やめる
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// The tab

export function TargetsPanel({
  rpc,
  projectId,
  scope,
  file,
  onApply,
}: {
  rpc: Rpc;
  projectId: string;
  scope: RuntimeScope;
  file: RuntimeFile;
  onApply: (ops: RuntimeOp[]) => Promise<boolean>;
}) {
  const [suggest, setSuggest] = useState<TargetSuggestions | null>(null);
  const [other, setOther] = useState<RuntimeFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<Kind | "pool" | null>(null);

  useEffect(() => {
    let cancelled = false;
    rpc.call("target_suggestions", { projectId }).then((next) => !cancelled && setSuggest(next), (cause) => !cancelled && setError(errorText(cause)));
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId]);
  // Names may come from the other file (a project target can use a global profile).
  useEffect(() => {
    setOther(null);
    let cancelled = false;
    rpc.call("runtime_read", { projectId, scope: scope === "global" ? "project" : "global" }).then((next) => !cancelled && setOther(next), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, scope]);

  const provider = asRecord(asRecord(file.data).provider);
  const targets = asRecord(provider.targets);
  const routing = asRecord(provider.auto_routing);
  const pools = asRecord(routing.pools);
  const otherProvider = asRecord(asRecord(other?.data).provider);
  const names: Names = useMemo(
    () => ({
      profiles: [...new Set([...Object.keys(asRecord(provider.profiles)), ...Object.keys(asRecord(otherProvider.profiles))])],
      pools: [...new Set([...Object.keys(pools), ...Object.keys(asRecord(asRecord(otherProvider.auto_routing).pools))])],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file.data, other?.data],
  );
  const hasDefaults = provider.defaults !== undefined;

  return (
    <div className="space-y-5">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {names.profiles.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">先に「プロファイル」を作成してください。割り当てでは、作成済みのプロファイルを選びます。</p>
      ) : null}
      {!hasDefaults && names.profiles.length > 0 ? (
        <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          このファイルには既定（provider.defaults）がありません。割り当てを有効にするには、上の「プロファイル」で既定のプロファイルを選んでください。
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        優先順位: 既定 &lt; ペルソナ &lt; タグ &lt; ステップ。同じ優先度で異なるプロバイダが重なると、TAKT はどちらも選ばずに停止します。
      </p>

      {KINDS.map(({ kind, title, hint, suggestKey }) => {
        const entries = Object.entries(asRecord(targets[kind]));
        const suggestions = suggest?.[suggestKey] ?? [];
        return (
          <section key={kind}>
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {title} <span className="font-normal text-muted-foreground">（{kind}）</span>
              </h2>
              <Button size="sm" variant={adding === kind ? "secondary" : "outline"} disabled={names.profiles.length === 0} onClick={() => setAdding(adding === kind ? null : kind)}>
                <Icon name="Plus" className="size-3.5" />
                追加
              </Button>
            </div>
            <p className="mb-2 text-[11px] text-muted-foreground">{hint}</p>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {adding === kind ? (
                <TargetRow kind={kind} name="" assignment={{}} isNew suggestions={suggestions} names={names} existing={entries.map(([name]) => name)} onApply={async (ops) => {
                  const ok = await onApply(ops);
                  if (ok) setAdding(null);
                  return ok;
                }} onCancel={() => setAdding(null)} />
              ) : null}
              {entries.map(([name, assignment]) => (
                <TargetRow key={`${kind}/${name}/${JSON.stringify(assignment)}`} kind={kind} name={name} assignment={asRecord(assignment)} isNew={false} suggestions={suggestions} names={names} existing={entries.map(([entry]) => entry)} onApply={onApply} />
              ))}
              {entries.length === 0 && adding !== kind ? <li className={cn("px-3 py-3 text-center text-xs text-muted-foreground")}>割り当てはありません（既定のプロファイルが使われます）。</li> : null}
            </ul>
          </section>
        );
      })}
      {suggest?.error ? <p className="text-[11px] text-muted-foreground">{suggest.error}</p> : null}
      {suggest ? <p className="text-[11px] text-muted-foreground">候補は、インストール済みの workflow（同梱とこのプロジェクト）に出てくる名前から作っています。</p> : null}

      <section>
        <h2 className="mb-1 text-sm font-semibold">
          自動選択 <span className="font-normal text-muted-foreground">（auto_routing）</span>
        </h2>
        <p className="mb-2 text-[11px] text-muted-foreground">プールの候補から、タスクに合うプロファイルを選ぶ仕組みです。割り当てで「プール」を選ぶと使われます。</p>
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">方針（strategy）</span>
            <select
              aria-label="strategy"
              value={typeof routing.strategy === "string" ? routing.strategy : ""}
              onChange={(event) => void onApply([{ op: "setAutoRouting", strategy: event.target.value === "" ? null : (event.target.value as "cost" | "balanced" | "performance") }])}
              className={selectClass}
            >
              <option value="">未設定</option>
              <option value="cost">cost（コスト重視）</option>
              <option value="balanced">balanced</option>
              <option value="performance">performance（性能重視）</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">選択に使うプロファイル（router_profile）</span>
            <Pick
              value={typeof routing.router_profile === "string" ? routing.router_profile : ""}
              onChange={(value) => void onApply([{ op: "setAutoRouting", routerProfile: value === "" ? null : value }])}
              options={names.profiles}
              label="router_profile"
              empty="未設定"
            />
          </label>
        </div>
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-muted-foreground">プール</h3>
          <Button size="sm" variant={adding === "pool" ? "secondary" : "outline"} disabled={names.profiles.length === 0} onClick={() => setAdding(adding === "pool" ? null : "pool")}>
            <Icon name="Plus" className="size-3.5" />
            プールを追加
          </Button>
        </div>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {adding === "pool" ? (
            <PoolCard name="" pool={{}} isNew profiles={names.profiles} existing={Object.keys(pools)} onCancel={() => setAdding(null)} onApply={async (ops) => {
              const ok = await onApply(ops);
              if (ok) setAdding(null);
              return ok;
            }} />
          ) : null}
          {Object.entries(pools).map(([name, pool]) => (
            <PoolCard key={`${name}/${JSON.stringify(pool)}`} name={name} pool={asRecord(pool)} isNew={false} profiles={names.profiles} existing={Object.keys(pools)} onApply={onApply} />
          ))}
          {Object.keys(pools).length === 0 && adding !== "pool" ? <li className="px-3 py-3 text-center text-xs text-muted-foreground">プールはありません。</li> : null}
        </ul>
      </section>

      {Object.keys(asRecord(provider.assignments)).length > 0 ? (
        <section>
          <h2 className="mb-1 text-sm font-semibold">名前付きの割り当てセット（assignments）</h2>
          <p className="mb-1 text-[11px] text-muted-foreground">
            {Object.keys(asRecord(provider.assignments)).join(", ")} — 数が少なく形も複雑なため、下の「runtime.yaml」の YAML で編集します。
          </p>
        </section>
      ) : null}
    </div>
  );
}

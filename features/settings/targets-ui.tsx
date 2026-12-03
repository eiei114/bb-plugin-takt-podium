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
import { tr } from "../../lib/i18n";
import type { Rpc } from "../../lib/ui";
import type { RuntimeFile, RuntimeOp, RuntimeScope, TargetSuggestions } from "./contract";

type Kind = "personas" | "tags" | "steps" | "internal_agents";
type Form = "profile" | "pool" | "ladder";
type Plain = Record<string, unknown>;

const KINDS: Array<{ kind: Kind; title: string; hint: string; suggestKey: "personas" | "tags" | "steps" | "internalAgents" }> = [
  { kind: "personas", get title() { return tr("ペルソナ", "Personas"); }, get hint() { return tr("workflow のステップが使うペルソナ（coder など）ごとに割り当てます。", "Assign per persona (coder, etc.) used by workflow steps."); }, suggestKey: "personas" },
  { kind: "tags", get title() { return tr("タグ", "Tags"); }, get hint() { return tr("ステップのタグ（review、plan など）ごとに割り当てます。", "Assign per step tag (review, plan, etc.)."); }, suggestKey: "tags" },
  { kind: "steps", get title() { return tr("ステップ", "Steps"); }, get hint() { return tr("<workflow 名>/<ステップ名> で特定のステップを指定します。最も優先されます。", "Target a specific step as <workflow name>/<step name>. Takes the highest priority."); }, suggestKey: "steps" },
  { kind: "internal_agents", get title() { return tr("内部エージェント", "Internal agents"); }, get hint() { return tr("selector や assistant など、workflow の外で動く TAKT 内部のエージェントです。プールは使えません。", "TAKT-internal agents that run outside workflows, such as selector and assistant. Pools are not available."); }, suggestKey: "internalAgents" },
];

function asRecord(value: unknown): Plain {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Plain) : {};
}

function formOf(assignment: Plain): Form {
  if (typeof assignment.pool === "string") return "pool";
  if (Array.isArray(assignment.ladder)) return "ladder";
  return "profile";
}

// Same sizes as the shared Input: 32px/14px on mouse, 40px/16px on a phone's
// touch screen (16px text keeps iOS from zooming the page on focus).
const selectClass =
  "h-8 min-w-0 max-w-full rounded-md border border-border bg-background px-2 text-sm max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-base";

// A square tap target for the inline ← / → / × glyph buttons. The glyph and the
// aria-label stay as they are; only the box grows on a coarse pointer.
const GLYPH_TAP_TARGET_CLASS =
  "max-md:pointer-coarse:inline-flex max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:shrink-0 max-md:pointer-coarse:items-center max-md:pointer-coarse:justify-center";

function Pick({ value, onChange, options, label, empty }: { value: string; onChange: (value: string) => void; options: string[]; label: string; empty?: string }) {
  const list = value !== "" && !options.includes(value) ? [value, ...options] : options;
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={selectClass}>
      <option value="">{empty ?? tr("選んでください", "Choose…")}</option>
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
      {armed ? tr("本当に削除", "Really delete") : tr("削除", "Delete")}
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
    <div className="flex min-w-0 flex-1 flex-col gap-1 max-md:basis-full">
      <ol className="flex flex-wrap items-center gap-1">
        {value.map((name, index) => (
          <li key={`${name}-${index}`} className="flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-xs max-md:max-w-full">
            <span className="text-muted-foreground">{index + 1}.</span>
            <span className="max-md:min-w-0 max-md:break-all">{name}</span>
            <button type="button" aria-label={tr(`${name} を前へ`, `Move ${name} earlier`)} className={cn("px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30", GLYPH_TAP_TARGET_CLASS)} disabled={index === 0} onClick={() => move(index, -1)}>
              ←
            </button>
            <button type="button" aria-label={tr(`${name} を後ろへ`, `Move ${name} later`)} className={cn("px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30", GLYPH_TAP_TARGET_CLASS)} disabled={index === value.length - 1} onClick={() => move(index, 1)}>
              →
            </button>
            <button type="button" aria-label={tr(`${name} を外す`, `Remove ${name}`)} className={cn("px-0.5 text-muted-foreground hover:text-destructive", GLYPH_TAP_TARGET_CLASS)} onClick={() => onChange(value.filter((_, at) => at !== index))}>
              ×
            </button>
          </li>
        ))}
        <li className="max-md:min-w-0 max-md:max-w-full">
          <Pick value="" onChange={(name) => name && onChange([...value, name])} options={profiles} label={tr("ladder に追加するプロファイル", "Profile to add to the ladder")} empty={tr("＋ 追加", "+ Add")} />
        </li>
      </ol>
      <span className="text-[11px] text-muted-foreground">{tr("先頭から順に使い、ステップが上位のモデルを求めると次に進みます。", "Used in order from the top; moves to the next one when a step asks for a higher-tier model.")}</span>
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
          <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} list={listId} placeholder={tr("名前", "Name")} aria-label={tr("名前", "Name")} className="h-8 w-full sm:w-56" />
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
      <select aria-label={tr("割り当て方法", "Assignment type")} value={form} onChange={(event) => setForm(event.target.value as Form)} className={selectClass}>
        <option value="profile">{tr("プロファイル", "Profile")}</option>
        {poolAllowed ? <option value="pool">{tr("プール（自動選択）", "Pool (auto-select)")}</option> : null}
        <option value="ladder">{tr("ladder（段階）", "ladder (tiered)")}</option>
      </select>
      {form === "profile" ? <Pick value={profile} onChange={setProfile} options={names.profiles} label={tr("プロファイル", "Profile")} /> : null}
      {form === "pool" ? <Pick value={pool} onChange={setPool} options={names.pools} label={tr("プール", "Pool")} empty={names.pools.length === 0 ? tr("プールがありません", "No pools") : undefined} /> : null}
      {form === "ladder" ? <LadderEditor value={ladder} onChange={setLadder} profiles={names.profiles} /> : null}
      <div className="ml-auto flex items-center gap-1">
        <Button size="sm" disabled={!valid || !dirty || busy} onClick={() => void save()}>
          {tr("保存", "Save")}
        </Button>
        {isNew ? (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {tr("やめる", "Cancel")}
          </Button>
        ) : (
          <DeleteButton label={tr(`${name} の割り当てを削除`, `Delete assignment for ${name}`)} onConfirm={() => void onApply([{ op: "deleteTarget", kind, name }])} />
        )}
      </div>
      {clash ? <p className="basis-full text-xs text-destructive">{tr("同じ名前がすでにあります。", "That name already exists.")}</p> : null}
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
          <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} placeholder={tr("プール名", "Pool name")} aria-label={tr("プール名", "Pool name")} className="h-8 w-full sm:w-56" />
        ) : (
          <button type="button" className="flex items-center gap-1 text-sm font-medium" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
            {name}
          </button>
        )}
        <span className="text-xs text-muted-foreground">{tr(`候補 ${draft.candidates.length} 件`, `${draft.candidates.length} ${draft.candidates.length === 1 ? "candidate" : "candidates"}`)}</span>
        {!isNew ? <DeleteButton label={tr(`プール ${name} を削除`, `Delete pool ${name}`)} onConfirm={() => void onApply([{ op: "deletePool", name }])} /> : null}
      </div>
      {open ? (
        <div className="mt-2 space-y-2">
          <ul className="space-y-1">
            {draft.candidates.map((candidate, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2">
                <span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>
                <Pick value={candidate.profile} onChange={(value) => setCandidate(index, { profile: value })} options={profiles} label={tr("候補のプロファイル", "Candidate profile")} />
                <select aria-label="tier" value={candidate.tier} onChange={(event) => setCandidate(index, { tier: event.target.value })} className={selectClass}>
                  <option value="">{tr("tier なし", "No tier")}</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
                <button type="button" aria-label={tr("候補を外す", "Remove candidate")} className={cn("text-muted-foreground hover:text-destructive", GLYPH_TAP_TARGET_CLASS)} onClick={() => setDraft((current) => ({ ...current, candidates: current.candidates.filter((_, at) => at !== index) }))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="outline" onClick={() => setDraft((current) => ({ ...current, candidates: [...current.candidates, { profile: "", tier: "" }] }))}>
            <Icon name="Plus" className="size-3.5" />
            {tr("候補を追加", "Add candidate")}
          </Button>
          <label className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">{tr("選択できなかった場合（fallback）", "If none can be selected (fallback)")}</span>
            <Pick value={draft.fallback} onChange={(value) => setDraft((current) => ({ ...current, fallback: value }))} options={profiles} label="fallback" empty={tr("なし", "None")} />
          </label>
          {clash ? <p className="text-xs text-destructive">{tr("同じ名前のプールがあります。", "A pool with that name already exists.")}</p> : null}
          <div className="flex gap-2">
            <Button size="sm" disabled={!valid || !dirty || busy} onClick={() => void save()}>
              {tr("保存", "Save")}
            </Button>
            {isNew ? (
              <Button size="sm" variant="ghost" onClick={onCancel}>
                {tr("やめる", "Cancel")}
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
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">{tr("先に「プロファイル」を作成してください。割り当てでは、作成済みのプロファイルを選びます。", "Create a profile first. Assignments pick from the profiles you have created.")}</p>
      ) : null}
      {!hasDefaults && names.profiles.length > 0 ? (
        <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {tr("このファイルには既定（provider.defaults）がありません。割り当てを有効にするには、上の「プロファイル」で既定のプロファイルを選んでください。", "This file has no defaults (provider.defaults). To enable assignments, choose a default profile under Profiles above.")}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {tr("優先順位: 既定 < ペルソナ < タグ < ステップ。同じ優先度で異なるプロバイダが重なると、TAKT はどちらも選ばずに停止します。", "Priority: default < persona < tag < step. If different providers collide at the same priority, TAKT stops without choosing either.")}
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
                {tr("追加", "Add")}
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
              {entries.length === 0 && adding !== kind ? <li className={cn("px-3 py-3 text-center text-xs text-muted-foreground")}>{tr("割り当てはありません（既定のプロファイルが使われます）。", "No assignments (the default profile is used).")}</li> : null}
            </ul>
          </section>
        );
      })}
      {suggest?.error ? <p className="text-[11px] text-muted-foreground">{suggest.error}</p> : null}
      {suggest ? <p className="text-[11px] text-muted-foreground">{tr("候補は、インストール済みの workflow（同梱とこのプロジェクト）に出てくる名前から作っています。", "Suggestions come from names found in installed workflows (bundled and this project).")}</p> : null}

      <section>
        <h2 className="mb-1 text-sm font-semibold">
          {tr("自動選択", "Auto-routing")} <span className="font-normal text-muted-foreground">(auto_routing)</span>
        </h2>
        <p className="mb-2 text-[11px] text-muted-foreground">{tr("プールの候補から、タスクに合うプロファイルを選ぶ仕組みです。割り当てで「プール」を選ぶと使われます。", "Picks the profile that fits a task from a pool's candidates. Used when you choose \"Pool\" in an assignment.")}</p>
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{tr("方針（strategy）", "Strategy (strategy)")}</span>
            <select
              aria-label="strategy"
              value={typeof routing.strategy === "string" ? routing.strategy : ""}
              onChange={(event) => void onApply([{ op: "setAutoRouting", strategy: event.target.value === "" ? null : (event.target.value as "cost" | "balanced" | "performance") }])}
              className={selectClass}
            >
              <option value="">{tr("未設定", "Not set")}</option>
              <option value="cost">{tr("cost（コスト重視）", "cost (prioritize cost)")}</option>
              <option value="balanced">balanced</option>
              <option value="performance">{tr("performance（性能重視）", "performance (prioritize quality)")}</option>
            </select>
          </label>
          <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{tr("選択に使うプロファイル（router_profile）", "Profile used for routing (router_profile)")}</span>
            <Pick
              value={typeof routing.router_profile === "string" ? routing.router_profile : ""}
              onChange={(value) => void onApply([{ op: "setAutoRouting", routerProfile: value === "" ? null : value }])}
              options={names.profiles}
              label="router_profile"
              empty={tr("未設定", "Not set")}
            />
          </label>
        </div>
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-muted-foreground">{tr("プール", "Pools")}</h3>
          <Button size="sm" variant={adding === "pool" ? "secondary" : "outline"} disabled={names.profiles.length === 0} onClick={() => setAdding(adding === "pool" ? null : "pool")}>
            <Icon name="Plus" className="size-3.5" />
            {tr("プールを追加", "Add pool")}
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
          {Object.keys(pools).length === 0 && adding !== "pool" ? <li className="px-3 py-3 text-center text-xs text-muted-foreground">{tr("プールはありません。", "No pools.")}</li> : null}
        </ul>
      </section>

      {Object.keys(asRecord(provider.assignments)).length > 0 ? (
        <section>
          <h2 className="mb-1 text-sm font-semibold">{tr("名前付きの割り当てセット（assignments）", "Named assignment sets (assignments)")}</h2>
          <p className="mb-1 text-[11px] text-muted-foreground">
            {Object.keys(asRecord(provider.assignments)).join(", ")} — {tr("数が少なく形も複雑なため、下の「runtime.yaml」の YAML で編集します。", "These are few and complex, so edit them in the runtime.yaml YAML below.")}
          </p>
        </section>
      ) : null}
    </div>
  );
}

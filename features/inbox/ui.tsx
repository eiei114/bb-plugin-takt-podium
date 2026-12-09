// TAKT 受信箱: every decision TAKT waits on a person for, one card at a time.
//
// Each card comes with a recommendation (the manager's own, one an AI
// prepared, or the pre-run review's), so the usual decision is one key or one
// swipe:
//
//   E / → / swipe right   accept the recommendation (登録 / 適用 / 完了した)
//   A / ← / swipe left    later (to the end of the stack)
//   X                     reject (取り下げ / このまま / できない), when there is one
//   1–9                   answer with that option
//   T                     write an answer
//   Z                     undo — every decision waits 5 seconds before it is sent
//
// Questions TAKT routes to a person on purpose (permissions, irreversible
// operations, agreement changes, facts or tasks only a person has) need a
// second press: the card says so.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { Markdown, useBbNavigate, useRpc, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../../server";
import { EmptyState, ErrorLine, errorText, formatTime, MOBILE_PAGE_CLASS, refreshBadges, type Rpc, useBadgeRefresh, useCachedState } from "../../lib/ui";
import { tr } from "../../lib/i18n";
import { useAgentChat } from "../director/ui";
import { inboxBadgeEntries, type InboxBadgeEntry, type InboxItem } from "./contract";
import { ago, TONE_CHIP, waitTone } from "../director/work-ui";
import { FixWithAI } from "../director/fix-ui";
import { MediaGallery, OptionCards, optionMedia, useItemMedia, lightboxOpen } from "./media";
import { AttachButton, AttachmentList, useAttachments, withAttachments, type AttachmentState } from "../../lib/attach-ui";

const UNDO_MS = 5_000;
const SWIPE_PX = 120;
const AUTO_KEY = "bb-plugin-takt.inbox.autoRecommend";
const VIEW_KEY = "bb-plugin-takt.inbox.view";

type Action = "accept" | "reject" | "choose" | "answer";
type Filter = "all" | InboxItem["kind"];

interface Pending {
  item: InboxItem;
  action: Action;
  value?: string;
  label: string;
  timer: ReturnType<typeof setTimeout>;
  at: number;
}

// Getters, so the label follows the current language each time it is read.
const KIND_LABEL: Record<InboxItem["kind"], string> = {
  get question() { return tr("質問", "Question"); },
  get proposal() { return tr("登録案", "Proposal"); },
  get advice() { return tr("実行前の推奨", "Pre-run recommendation"); },
  get notice() { return tr("お知らせ", "Notice"); },
};

/**
 * A question that cannot be accepted yet: no recommendation to answer with.
 * A work request (the only question a person cannot write an answer to) is
 * accepted as "done" without one.
 */
function needsRecommendation(item: InboxItem): boolean {
  return item.kind === "question" && !item.recommendation && item.canWrite;
}

function readFlag(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Per-viewer convenience only.
  }
}

// ---------------------------------------------------------------------------
// The badge. It counts what the server lists, without the items this window
// already decided (they leave the stack at once, but reach the server only after
// the undo window), and takes the inbox page's own newer list when there is one.

/** Items decided here, and when: left out of the count until the server no longer lists them. */
const decidedHere = new Map<string, number>();
/** The inbox page's latest list (it is read more often than the badge polls). */
let pageList: { builtAt: number; entries: InboxBadgeEntry[] } | null = null;
const localListeners = new Set<() => void>();
const DECIDED_KEEP_MS = 180_000;

function notifyLocal(): void {
  for (const listener of localListeners) listener();
}

function badgeOf(entries: readonly InboxBadgeEntry[], builtAt: number): ExperimentalBadge | null {
  const now = Date.now();
  for (const [id, at] of decidedHere) {
    // Gone from a list read after the decision, or kept too long (the decision failed elsewhere): stop leaving it out.
    if (now - at > DECIDED_KEEP_MS || (builtAt > at && !entries.some((entry) => entry.id === id))) decidedHere.delete(id);
  }
  const open = entries.filter((entry) => !decidedHere.has(entry.id));
  if (open.length === 0) return null;
  let oldestAt: string | null = null;
  for (const entry of open) if (!entry.notice && entry.at && (!oldestAt || entry.at < oldestAt)) oldestAt = entry.at;
  // Fresh decisions are neutral; waiting an hour turns it yellow, a day (or a failure) red.
  const wait = oldestAt ? waitTone(oldestAt) : "info";
  const tone = open.some((entry) => entry.error) || wait === "critical" ? "critical" : wait === "warning" ? "warning" : "neutral";
  return { count: open.length, tone, label: tr(`TAKT 受信箱: ${open.length} 件`, `TAKT Inbox: ${open.length} ${open.length === 1 ? "item" : "items"}`) };
}

/** Decisions waiting, on the TAKT sidebar entry. */
export function useInboxBadge(): ExperimentalBadge | null {
  const rpc = useRpc<typeof rpcContract>();
  const [server, setServer] = useState<{ builtAt: number; entries: InboxBadgeEntry[] } | null>(null);
  const [, setLocalTick] = useState(0);
  useEffect(() => {
    const listener = () => setLocalTick((value) => value + 1);
    localListeners.add(listener);
    return () => {
      localListeners.delete(listener);
    };
  }, []);
  useBadgeRefresh(
    () =>
      rpc.call("inbox_count", {}).then((result) => {
        setServer({ builtAt: result.builtAt || Date.now(), entries: result.entries });
      }),
    30_000,
  );
  const source = pageList && (!server || pageList.builtAt > server.builtAt) ? pageList : server;
  return source ? badgeOf(source.entries, source.builtAt) : null;
}

function describe(item: InboxItem, action: Action, value?: string): string {
  if (action === "accept") return item.kind === "question" && item.recommendation ? tr(`「${item.recommendation.value}」で回答`, `Answer "${item.recommendation.value}"`) : item.acceptLabel;
  if (action === "reject") return item.rejectLabel ?? tr("却下", "Reject");
  return tr(`「${value ?? ""}」で回答`, `Answer "${value ?? ""}"`);
}

/** `embedded`: a tab of the TAKT page, which scrolls and pads it. */
export function InboxPage({ embedded = false }: { embedded?: boolean } = {}) {
  const rpc = useRpc<typeof rpcContract>();
  const chat = useAgentChat(rpc);
  const navigate = useBbNavigate();
  /** Where an item's 「開く」 goes: a chat, or a tab of a project's TAKT page. */
  const openLink = useCallback(
    (item: InboxItem) => {
      const link = item.link;
      if (!link) return;
      if (link.kind === "page") navigate.toPluginPanel("takt", { subPath: link.subPath ?? link.projectId });
      else if (link.kind === "director") chat.open("director", link.projectId);
      else chat.open("manager", link.projectId, { ...(link.repositoryDirectory ? { repositoryDirectory: link.repositoryDirectory } : {}), ...(link.managerId ? { managerId: link.managerId } : {}), ...(link.name ? { name: link.name } : {}) });
    },
    [navigate, chat],
  );
  const [items, setItems] = useCachedState<InboxItem[]>("inbox:items");
  const [recommending, setRecommending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<"cards" | "list">(readFlag(VIEW_KEY, "cards") === "list" ? "list" : "cards");
  const [auto, setAuto] = useState(readFlag(AUTO_KEY, "on") !== "off");
  const [later, setLater] = useState<string[]>([]);
  const [done, setDone] = useState<Set<string>>(new Set());
  // Decided here (still in the undo window, or being sent): off the badge now. Undone or failed: back on.
  const doneBefore = useRef<Set<string>>(new Set());
  useEffect(() => {
    let changed = false;
    for (const id of done) {
      if (!doneBefore.current.has(id)) {
        decidedHere.set(id, Date.now());
        changed = true;
      }
    }
    for (const id of doneBefore.current) {
      if (!done.has(id)) {
        decidedHere.delete(id);
        changed = true;
      }
    }
    doneBefore.current = new Set(done);
    if (changed) notifyLocal();
  }, [done]);
  const [pending, setPending] = useState<Pending[]>([]);
  const pendingRef = useRef<Pending[]>([]);
  pendingRef.current = pending;
  const [armed, setArmed] = useState<{ id: string; action: Action; value?: string } | null>(null);
  const armedAt = useRef(0);
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Only the newest inbox_list answer is applied, and a poll tick does not stack a second request
  // (each request with autoRecommend may start the AI job) while one is still running.
  const loadSeq = useRef(0);
  const loading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Entries already sent (or being sent): never sent a second time, and no longer undoable.
  const sentRef = useRef<Set<Pending>>(new Set());
  // Items with a decision in flight (pending or sent): a second press on the same card is ignored.
  const decidedRef = useRef<Set<string>>(new Set());

  const load = useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    const seq = ++loadSeq.current;
    rpc.call("inbox_list", { autoRecommend: auto }).then(
      (result) => {
        loading.current = false;
        if (seq !== loadSeq.current || !mounted.current) return;
        setItems(result.items);
        // The badge takes this list when it is newer than its own.
        pageList = { builtAt: result.builtAt || Date.now(), entries: inboxBadgeEntries(result.items) };
        notifyLocal();
        setRecommending(result.recommending);
        setErrors(result.errors);
        setError(null);
        setLoadedAt(Date.now());
        setDone((current) => new Set([...current].filter((id) => result.items.some((item) => item.id === id))));
      },
      (cause) => {
        loading.current = false;
        if (seq === loadSeq.current && mounted.current) setError(errorText(cause));
      },
    );
  }, [rpc, auto]);
  useEffect(() => {
    // A changed setting must not be dropped because an older request is still running.
    loading.current = false;
    load();
  }, [load]);
  useEffect(() => {
    const timer = setInterval(load, recommending ? 8_000 : 45_000);
    return () => clearInterval(timer);
  }, [load, recommending]);

  // --- the stack -------------------------------------------------------------------
  const queue = useMemo(() => {
    const open = (items ?? []).filter((item) => !done.has(item.id) && !pending.some((entry) => entry.item.id === item.id) && (filter === "all" || item.kind === filter));
    const front = open.filter((item) => !later.includes(item.id));
    const back = later.map((id) => open.find((item) => item.id === id)).filter((item): item is InboxItem => item !== undefined);
    return [...front, ...back];
  }, [items, done, pending, later, filter]);
  const current = queue[0] ?? null;
  // Images and videos with a written answer: saved in the item's project (where its manager works).
  const answerFiles = useAttachments(rpc, current?.projectId ?? null);
  const clearAnswerFiles = answerFiles.clear;
  const total = (items ?? []).filter((item) => !done.has(item.id) && (filter === "all" || item.kind === filter)).length;

  useEffect(() => {
    setArmed(null);
    setWriting(false);
    setDraft("");
    clearAnswerFiles();
  }, [current?.id, clearAnswerFiles]);

  // --- decisions (sent after the undo window) -------------------------------------------
  const send = useCallback(
    async (entry: Pending) => {
      if (sentRef.current.has(entry)) return;
      sentRef.current.add(entry);
      setPending((list) => list.filter((candidate) => candidate !== entry));
      const release = () => decidedRef.current.delete(entry.item.id);
      try {
        const result = await rpc.call("inbox_act", { id: entry.item.id, action: entry.action, ...(entry.value !== undefined ? { value: entry.value } : {}) });
        if (!result.ok) {
          release();
          setError(`${entry.item.context ?? entry.item.title}: ${result.message}`);
          setDone((current) => {
            const next = new Set(current);
            next.delete(entry.item.id);
            return next;
          });
          return;
        }
        release();
        setNotice(`${entry.label} — ${result.message}`);
        // The TAKT entry's other badges (a manager waiting for you) change with it.
        refreshBadges();
        setTimeout(load, 1500);
      } catch (cause) {
        release();
        setError(errorText(cause));
        setDone((current) => {
          const next = new Set(current);
          next.delete(entry.item.id);
          return next;
        });
      }
    },
    [rpc, load],
  );

  const decide = useCallback(
    (item: InboxItem, action: Action, value?: string) => {
      if (decidedRef.current.has(item.id)) return;
      decidedRef.current.add(item.id);
      setError(null);
      const entry: Pending = {
        item,
        action,
        ...(value !== undefined ? { value } : {}),
        label: describe(item, action, value),
        at: Date.now(),
        timer: setTimeout(() => void send(entry), UNDO_MS),
      };
      setDone((current) => new Set(current).add(item.id));
      setLater((list) => list.filter((id) => id !== item.id));
      setPending((list) => [...list, entry]);
    },
    [send],
  );

  const undo = useCallback(() => {
    // Not an entry whose send already started (the list may not have re-rendered yet).
    const last = pendingRef.current.filter((entry) => !sentRef.current.has(entry)).at(-1);
    if (!last) return;
    clearTimeout(last.timer);
    decidedRef.current.delete(last.item.id);
    setPending((list) => list.filter((entry) => entry !== last));
    setDone((current) => {
      const next = new Set(current);
      next.delete(last.item.id);
      return next;
    });
    setLater((list) => list.filter((id) => id !== last.item.id));
    setNotice(tr(`取り消しました: ${last.label}`, `Undone: ${last.label}`));
  }, []);

  // Leaving the page sends what is waiting (it was decided).
  useEffect(
    () => () => {
      for (const entry of pendingRef.current) {
        clearTimeout(entry.timer);
        if (sentRef.current.has(entry)) continue;
        sentRef.current.add(entry);
        void rpc.call("inbox_act", { id: entry.item.id, action: entry.action, ...(entry.value !== undefined ? { value: entry.value } : {}) }).catch(() => undefined);
      }
    },
    [rpc],
  );

  /** Accept-like decisions on a cautious card need a second press. */
  const press = useCallback(
    (item: InboxItem, action: Action, value?: string) => {
      const risky = item.caution !== null && action !== "reject";
      const confirming = armed !== null && armed.id === item.id && armed.action === action && armed.value === value;
      // A double-click (or two quick presses) must not count as the confirming second press.
      if (confirming && risky && Date.now() - armedAt.current < 400) return;
      if (risky && !confirming) {
        armedAt.current = Date.now();
        setArmed({ id: item.id, action, ...(value !== undefined ? { value } : {}) });
        return;
      }
      decide(item, action, value);
    },
    [armed, decide],
  );

  const accept = useCallback(
    (item: InboxItem) => {
      if (needsRecommendation(item)) {
        setNotice(item.recommending ? tr("AI がおすすめを考えています。選択肢を選ぶか、T で回答を入力することもできます", "The AI is working on a recommendation. You can also pick an option or press T to write an answer.") : tr("おすすめがありません。選択肢を選ぶか、T で回答を入力してください", "There is no recommendation. Pick an option or press T to write an answer."));
        return;
      }
      press(item, "accept");
    },
    [press],
  );
  const skip = useCallback((item: InboxItem) => setLater((list) => [...list.filter((id) => id !== item.id), item.id]), []);
  const reject = useCallback((item: InboxItem) => item.rejectLabel && press(item, "reject"), [press]);
  const choose = useCallback((item: InboxItem, option: string) => press(item, "choose", option), [press]);

  // --- keyboard ----------------------------------------------------------------------
  useEffect(() => {
    if (view !== "cards") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // An enlarged image or video is in front: its keys (Esc, video controls) are its own, not the card's.
      if (lightboxOpen()) return;
      // Holding a key must not repeat a decision onto the next cards.
      if (event.repeat) {
        if (["e", "E", "a", "A", "x", "X", "z", "Z", "t", "T", "o", "O", "Enter", "ArrowRight", "ArrowLeft"].includes(event.key) || /^[1-9]$/.test(event.key)) event.preventDefault();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const key = event.key;
      if (key === "z" || key === "Z") {
        event.preventDefault();
        undo();
        return;
      }
      if (!current) return;
      // Enter on a focused button already activates that button; do not also accept the card.
      if (key === "Enter" && target && (target.tagName === "BUTTON" || target.tagName === "A")) return;
      if (key === "e" || key === "E" || key === "ArrowRight" || key === "Enter") {
        event.preventDefault();
        accept(current);
      } else if (key === "a" || key === "A" || key === "ArrowLeft") {
        event.preventDefault();
        skip(current);
      } else if (key === "x" || key === "X") {
        event.preventDefault();
        reject(current);
      } else if ((key === "t" || key === "T") && current.canWrite) {
        event.preventDefault();
        setWriting(true);
        setTimeout(() => inputRef.current?.focus(), 0);
      } else if (/^[1-9]$/.test(key)) {
        const option = current.options[Number(key) - 1];
        if (option) {
          event.preventDefault();
          choose(current, option);
        }
      } else if ((key === "o" || key === "O") && current.link) {
        event.preventDefault();
        openLink(current);
      } else if (key === "Escape") {
        setArmed(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, current, accept, skip, reject, choose, undo, openLink]);

  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const item of items ?? []) if (!done.has(item.id)) result[item.kind] = (result[item.kind] ?? 0) + 1;
    return result;
  }, [items, done]);

  return (
    <div className={embedded ? "" : cn("h-full min-h-0 flex-1 overflow-y-auto", MOBILE_PAGE_CLASS)}>
      <div className={embedded ? "pb-24" : "mx-auto box-border w-full max-w-3xl px-4 pb-24 pt-3 md:px-5 md:pt-4"}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-base font-semibold">{tr("受信箱", "Inbox")}</h1>
          <span className="text-sm text-muted-foreground">{items === null ? "" : tr(`${total} 件`, `${total} ${total === 1 ? "item" : "items"}`)}</span>
          <div className="ml-auto flex flex-wrap items-center gap-1 text-xs">
            {(["all", "proposal", "question", "advice", "notice"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={cn("rounded px-2 py-1", filter === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
              >
                {value === "all" ? tr("すべて", "All") : KIND_LABEL[value]}
                {value !== "all" && counts[value] ? tr(`（${counts[value]}）`, ` (${counts[value]})`) : ""}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-border" />
            {(["cards", "list"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  setView(value);
                  writeFlag(VIEW_KEY, value);
                }}
                className={cn("rounded px-2 py-1", view === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
              >
                {value === "cards" ? tr("カード", "Cards") : tr("一覧", "List")}
              </button>
            ))}
            <Button size="sm" variant="ghost" onClick={load} aria-label={tr("再読み込み", "Reload")}>
              <Icon name="ArrowReloadHorizontal" className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{tr("TAKT があなたの判断を待っている項目を、プロジェクトをまたいで1か所に集めています。", "Everything TAKT is waiting on you to decide, across projects, in one place.")}</span>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={auto}
              onChange={(event) => {
                setAuto(event.target.checked);
                writeFlag(AUTO_KEY, event.target.checked ? "on" : "off");
              }}
            />
            {tr("おすすめのない質問は AI に考えさせる（対話用プロバイダを使用。リポジトリごとに1回）", "Let the AI work out recommendations for questions without one (uses the chat provider; once per repository)")}
          </label>
          {recommending ? (
            <span className="flex items-center gap-1">
              <Icon name="Spinner" className="size-3 animate-spin" />
              {tr("AI がおすすめを作成中", "The AI is preparing recommendations")}
            </span>
          ) : null}
          {loadedAt ? <span>{tr("更新", "Updated")} {formatTime(new Date(loadedAt).toISOString())}</span> : null}
        </div>
        <ErrorLine error={error ?? chat.error} />
        {errors.length > 0 ? <p className="mt-1 text-xs text-destructive">{errors.join(" / ")}</p> : null}

        <div className="mt-4">
          {items === null ? (
            <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
          ) : queue.length === 0 ? (
            <EmptyState>{tr("受信箱は空です。TAKT があなたの判断を待っている項目はありません。", "The Inbox is empty. TAKT is not waiting on you for anything.")}</EmptyState>
          ) : view === "cards" && current ? (
            <CardStack
              rpc={rpc}
              item={current}
              behind={queue.length - 1}
              position={total - queue.length + 1}
              total={total}
              armed={armed?.id === current.id ? armed : null}
              writing={writing}
              draft={draft}
              inputRef={inputRef}
              onDraft={setDraft}
              onWrite={() => {
                setWriting(true);
                setTimeout(() => inputRef.current?.focus(), 0);
              }}
              onCancelWrite={() => {
                setWriting(false);
                setDraft("");
                answerFiles.clear();
              }}
              files={current.projectId ? answerFiles : null}
              onSendWrite={() => {
                const answer = withAttachments(draft, answerFiles.ready);
                if (answer !== "" && !answerFiles.uploading) press(current, "answer", answer);
              }}
              onAccept={() => accept(current)}
              onLater={() => skip(current)}
              onReject={() => reject(current)}
              onChoose={(option) => choose(current, option)}
              onChat={() => current.projectId && chat.open(current.kind === "proposal" && current.link?.kind === "director" ? "director" : "manager", current.projectId)}
              onOpenLink={() => openLink(current)}
            />
          ) : (
            <ul className="space-y-2">
              {queue.map((item) => (
                <ListRow
                  key={item.id}
                  rpc={rpc}
                  onOpenLink={() => openLink(item)}
                  item={item}
                  armed={armed?.id === item.id ? armed : null}
                  onAccept={() => accept(item)}
                  onReject={() => reject(item)}
                  onChoose={(option) => choose(item, option)}
                />
              ))}
            </ul>
          )}
        </div>
        {view === "cards" && current ? (
          <p className="mt-8 text-center text-[11px] text-muted-foreground">
            <span className="pointer-coarse:hidden">
              {tr("E / → 承認・確認 ・ A / ← あとで ・ X 却下 ・ 1〜9 選択肢 ・ T 回答を入力 ・ O 開く ・ Z 取り消し ・ 画像や動画はクリックで拡大 ・ スワイプでも操作できます", "E / → approve or confirm · A / ← later · X reject · 1–9 option · T write an answer · O open · Z undo · click an image or video to enlarge · swiping works too")}
            </span>
            <span className="hidden pointer-coarse:inline">
              {tr("右にスワイプで承認・確認 ・ 左にスワイプであとで ・ 画像や動画はタップで拡大", "Swipe right to approve or confirm · swipe left for later · tap an image or video to enlarge")}
            </span>
          </p>
        ) : null}
      </div>

      {pending.length > 0 || notice ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 flex justify-center px-4">
          <div className="pointer-events-auto flex min-w-0 max-w-xl items-center gap-3 rounded-lg border border-border bg-popover px-3 py-2 text-sm shadow-lg">
            {pending.length > 0 ? (
              <>
                <span className="min-w-0 truncate max-md:line-clamp-2 max-md:whitespace-normal">
                  {pending.at(-1)!.label}
                  {pending.length > 1 ? tr(` ほか ${pending.length - 1} 件`, ` and ${pending.length - 1} more`) : ""} — {tr("5 秒後に送信します", "sent in 5 seconds")}
                </span>
                <Button size="sm" variant="outline" className="shrink-0" onClick={undo}>
                  {tr("取り消す", "Undo")}
                  <span className="pointer-coarse:hidden">{tr("（Z）", " (Z)")}</span>
                </Button>
              </>
            ) : (
              <>
                <span className="min-w-0 truncate text-muted-foreground max-md:line-clamp-3 max-md:whitespace-normal">{notice}</span>
                <button type="button" className="shrink-0 text-xs text-muted-foreground max-md:pointer-coarse:inline-flex max-md:pointer-coarse:size-9 max-md:pointer-coarse:items-center max-md:pointer-coarse:justify-center max-md:pointer-coarse:rounded" onClick={() => setNotice(null)} aria-label={tr("閉じる", "Close")}>
                  ×
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Card

function Header({ item }: { item: InboxItem }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">{KIND_LABEL[item.kind]}</span>
      {item.project ? <span className="font-medium text-foreground">{item.project}</span> : null}
      {/* On a phone the context gets its own line, so the age stays beside the kind. */}
      {item.context ? <span className="min-w-0 truncate max-md:order-last max-md:basis-full">{item.context}</span> : null}
      <AgeChip item={item} />
    </div>
  );
}

/**
 * How long the item has waited, colored: a decision turns yellow after an hour
 * and red after a day; a failure is red. The date is in the tooltip.
 */
function AgeChip({ item }: { item: InboxItem }) {
  if (!item.createdAt) return null;
  const tone = item.severity === "error" ? "critical" : item.kind === "notice" ? "none" : waitTone(item.createdAt);
  const label = item.severity === "error" ? `${tr("失敗", "Failed")} · ${ago(item.createdAt)}` : ago(item.createdAt);
  return (
    <span className={cn("ml-auto shrink-0 rounded px-1.5 py-0.5", tone === "none" ? "text-muted-foreground" : TONE_CHIP[tone])} title={formatTime(item.createdAt)}>
      {tone === "warning" || tone === "critical" ? <Icon name="AlertTriangle" className="mr-0.5 inline size-3 align-[-2px]" /> : null}
      {label}
    </span>
  );
}

function Recommendation({ item }: { item: InboxItem }) {
  if (item.recommendation) {
    const source = item.recommendation.source === "takt" ? "TAKT" : item.recommendation.source === "review" ? tr("実行前の最適化", "Pre-run optimization") : item.recommendation.confidence === "low" ? tr("AI（推測）", "AI (guess)") : "AI";
    return (
      <div className="rounded-md border border-primary/30 bg-primary/5 p-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Icon name="Check" className="size-4 text-primary" />
          <span className="font-medium">{tr("おすすめ", "Recommended")}: {item.recommendation.value}</span>
          <span className="ml-auto rounded bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">{source}</span>
        </div>
        {item.recommendation.reason ? <p className="mt-1 text-xs text-muted-foreground">{item.recommendation.reason}</p> : null}
      </div>
    );
  }
  if (item.recommending) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
        <Icon name="Spinner" className="size-4 animate-spin" />
        {tr("AI がおすすめを考えています…", "The AI is working on a recommendation…")}
      </div>
    );
  }
  if (item.recommendationNote) return <p className="text-xs text-muted-foreground">{tr("おすすめなし", "No recommendation")}: {item.recommendationNote}</p>;
  return null;
}

/** Sideways movement that makes a press a swipe (less, and it stays a tap or a scroll). */
const SWIPE_LOCK_PX = 10;
/** A quick flick decides even short of SWIPE_PX. */
const FLICK_PX_PER_MS = 0.45;
const FLICK_MIN_PX = 48;
const FLY_MS = 180;

/**
 * Swiping a card like a dating app: a sideways drag that starts anywhere on it
 * (a tap still clicks, an up-and-down drag still scrolls) decides on release, by
 * distance or by a quick flick. A decision that ends the card flies it off to
 * that side first; one that does not (the first press on a cautious card only
 * arms it, a question without a recommendation has nothing to accept) springs
 * it back. The card moves by style, not state, so the drag stays smooth.
 */
function useSwipe({ itemKey, onRight, onLeft, rightLeaves }: { itemKey: string; onRight: () => void; onLeft: () => void; rightLeaves: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; dx: number; locked: boolean; lastX: number; lastT: number; v: number } | null>(null);
  const swipedAt = useRef(0);
  const [lean, setLean] = useState<-1 | 0 | 1>(0);
  const leanRef = useRef<-1 | 0 | 1>(0);
  const latest = useRef({ onRight, onLeft, rightLeaves });
  latest.current = { onRight, onLeft, rightLeaves };

  const leanTo = (next: -1 | 0 | 1) => {
    if (leanRef.current === next) return;
    leanRef.current = next;
    setLean(next);
  };
  const place = (dx: number, ms: number) => {
    const card = ref.current;
    if (!card) return;
    card.style.transition = ms > 0 ? `transform ${ms}ms ease-out, opacity ${ms}ms ease-out` : "none";
    card.style.transform = dx === 0 ? "" : `translateX(${dx}px) rotate(${dx / 30}deg)`;
  };

  // Another card (decided, or the list changed under the finger) starts in place.
  useEffect(() => {
    gesture.current = null;
    leanTo(0);
    place(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey]);

  const end = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    if (!g.locked) return;
    swipedAt.current = performance.now();
    leanTo(0);
    const dx = g.dx;
    // A finger that stopped before lifting did not flick.
    const flick = event.timeStamp - g.lastT < 100 && Math.abs(g.v) > FLICK_PX_PER_MS && Math.abs(dx) > FLICK_MIN_PX && Math.sign(g.v) === Math.sign(dx);
    if (cancelled || (Math.abs(dx) < SWIPE_PX && !flick)) {
      place(0, 200);
      return;
    }
    const right = dx > 0;
    const { onRight, onLeft, rightLeaves } = latest.current;
    if (right && !rightLeaves) {
      place(0, 200);
      onRight();
      return;
    }
    const card = ref.current;
    place((right ? 1 : -1) * (window.innerWidth + (card?.offsetWidth ?? 0)), FLY_MS);
    if (card) card.style.opacity = "0.3";
    window.setTimeout(() => {
      if (card) {
        card.style.transition = "none";
        card.style.opacity = "0";
        card.style.transform = "";
      }
      (right ? onRight : onLeft)();
      // The next card (or this one again, when it was the last) fades in where it belongs.
      window.setTimeout(() => {
        if (!card || card.style.opacity !== "0") return;
        card.style.transition = "opacity 150ms ease-out";
        card.style.opacity = "";
      }, 30);
    }, FLY_MS);
  };

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      // Fields, players and code keep their own dragging (typing, seeking, selecting, scrolling code sideways).
      // An enlarged image is portaled out of the card, but React still bubbles its events here.
      if (!event.currentTarget.contains(event.target as Node)) return;
      if ((event.target as HTMLElement).closest("input, textarea, select, video, audio, pre, [contenteditable='true'], [data-no-swipe]")) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, locked: false, lastX: event.clientX, lastT: event.timeStamp, v: 0 };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const g = gesture.current;
      if (!g || g.id !== event.pointerId) return;
      const dx = event.clientX - g.x;
      const dy = event.clientY - g.y;
      if (!g.locked) {
        // Up and down first: a scroll, not a swipe.
        if (Math.abs(dy) > SWIPE_LOCK_PX && Math.abs(dy) >= Math.abs(dx)) {
          gesture.current = null;
          return;
        }
        if (Math.abs(dx) < SWIPE_LOCK_PX) return;
        g.locked = true;
        try {
          ref.current?.setPointerCapture(event.pointerId);
        } catch {
          // The pointer is already gone; the move below still shows.
        }
      }
      const dt = event.timeStamp - g.lastT;
      if (dt > 0) g.v = 0.7 * ((event.clientX - g.lastX) / dt) + 0.3 * g.v;
      g.lastX = event.clientX;
      g.lastT = event.timeStamp;
      g.dx = dx;
      place(dx, 0);
      leanTo(dx > 40 ? 1 : dx < -40 ? -1 : 0);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => end(event, false),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => end(event, true),
    // The click that ends a swipe started on a button or an image is not a press.
    onClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => {
      if (performance.now() - swipedAt.current > 350) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
  return { ref, lean, handlers };
}

function CardStack({
  rpc,
  onOpenLink,
  item,
  behind,
  position,
  total,
  armed,
  writing,
  draft,
  inputRef,
  onDraft,
  onWrite,
  onCancelWrite,
  files,
  onSendWrite,
  onAccept,
  onLater,
  onReject,
  onChoose,
  onChat,
}: {
  rpc: Rpc;
  onOpenLink: () => void;
  item: InboxItem;
  behind: number;
  position: number;
  total: number;
  armed: { action: Action; value?: string } | null;
  writing: boolean;
  draft: string;
  inputRef: React.MutableRefObject<HTMLInputElement | null>;
  onDraft: (value: string) => void;
  onWrite: () => void;
  onCancelWrite: () => void;
  /** Attachments for the written answer; null when the item has no project to save them in. */
  files: AttachmentState | null;
  onSendWrite: () => void;
  onAccept: () => void;
  onLater: () => void;
  onReject: () => void;
  onChoose: (option: string) => void;
  onChat: () => void;
}) {
  const { refs, media } = useItemMedia(rpc, item);
  const byOption = useMemo(() => optionMedia(item), [item]);
  // A swipe right sends the card away only when it decides it now: not a
  // question without a recommendation, not the first press on a cautious card.
  const acceptGoes = !needsRecommendation(item) && (item.caution === null || armed?.action === "accept");
  const swipe = useSwipe({
    itemKey: item.id,
    onRight: onAccept,
    onLeft: onLater,
    rightLeaves: acceptGoes,
  });

  return (
    <div className="relative">
      {behind > 0 ? <div className="absolute inset-x-4 -bottom-2 h-full rounded-xl border border-border bg-card/60" aria-hidden /> : null}
      {behind > 1 ? <div className="absolute inset-x-8 -bottom-4 h-full rounded-xl border border-border bg-card/30" aria-hidden /> : null}
      <div
        ref={swipe.ref}
        // bb's own sideways swipes on a phone (open the sidebar / the side panel) leave the card alone.
        data-no-sidebar-swipe=""
        data-no-secondary-panel-swipe=""
        role="group"
        aria-label={`${KIND_LABEL[item.kind]}: ${item.title}`}
        className={cn(
          // pan-y on the card and everything in it (its text box scrolls on its
          // own, which would otherwise hand sideways moves to the browser); code
          // blocks keep their own sideways scrolling.
          "relative touch-pan-y select-none rounded-xl border border-border bg-card p-4 shadow-sm transition-shadow [&_*]:touch-pan-y [&_pre]:touch-auto [&_pre_*]:touch-auto",
          swipe.lean > 0 ? "ring-2 ring-primary/50" : swipe.lean < 0 ? "ring-2 ring-muted-foreground/40" : "",
        )}
        {...swipe.handlers}
      >
        {swipe.lean > 0 ? <span className="pointer-events-none absolute right-4 top-4 z-10 rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground">{armed ? tr("確定", "Confirm") : acceptGoes || item.caution ? item.acceptLabel : tr("おすすめなし", "No recommendation")}</span> : null}
        {swipe.lean < 0 ? <span className="pointer-events-none absolute left-4 top-4 z-10 rounded bg-muted px-2 py-0.5 text-xs">{tr("あとで", "Later")}</span> : null}
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Header item={item} />
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">
            {position} / {total}
          </span>
        </div>
        {item.caution ? (
          <div className="mt-3 flex items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            <Icon name="AlertTriangle" className="size-3.5 shrink-0" />
            <span>{item.caution}: {tr("承認するには2回押してください。", "Press twice to approve.")}</span>
          </div>
        ) : null}
        <h2 className="mt-3 text-base font-semibold">{item.title}</h2>
        <div className="mt-2 max-h-[45vh] overflow-auto rounded border border-border bg-background/60 p-3 text-sm">
          <Markdown content={item.body} />
        </div>
        <MediaGallery refs={refs} media={media} skip={[...byOption.values()].map((entry) => entry.ref)} />
        {item.options.length > 0 && byOption.size > 0 ? (
          <OptionCards item={item} media={media} byOption={byOption} armedValue={armed?.action === "choose" ? (armed.value ?? null) : null} onChoose={onChoose} />
        ) : item.options.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {item.options.map((option, index) => {
              const recommended = item.recommendation?.value === option;
              const armedHere = armed?.action === "choose" && armed.value === option;
              return (
                <Button key={option} size="sm" variant={recommended ? "default" : "outline"} onClick={() => onChoose(option)} className={cn("h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left max-md:pointer-coarse:min-h-10", armedHere && "ring-2 ring-amber-500")}>
                  <span className="mr-1 shrink-0 rounded bg-background/30 px-1 text-[10px]">{index + 1}</span>
                  {option}
                  {armedHere ? tr("（もう一度押すと確定）", " (press again to confirm)") : ""}
                </Button>
              );
            })}
          </div>
        ) : null}
        <div className="mt-3">
          <Recommendation item={item} />
        </div>
        {writing ? (
          <form
            className="mt-3"
            onSubmit={(event) => {
              event.preventDefault();
              onSendWrite();
            }}
            {...(files?.zone ?? {})}
          >
            <div className="flex gap-2">
            <Input
              ref={inputRef}
              className="min-w-0 flex-1"
              value={draft}
              onChange={(event) => onDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") onCancelWrite();
              }}
              placeholder={files ? tr("回答を入力（Enter で送信、Esc で取り消し）。画像・動画は貼り付け・ドロップでも", "Type an answer (Enter to send, Esc to cancel). You can also paste or drop images and videos.") : tr("回答を入力（Enter で送信、Esc で取り消し）", "Type an answer (Enter to send, Esc to cancel)")}
              aria-label={tr("回答", "Answer")}
            />
            {files ? <AttachButton state={files} label={false} /> : null}
            <Button type="submit" size="sm" disabled={(draft.trim() === "" && (files?.ready.length ?? 0) === 0) || files?.uploading === true}>
              {armed?.action === "answer" ? tr("もう一度押して確定", "Press again to confirm") : tr("送信", "Send")}
            </Button>
            </div>
            {files ? <AttachmentList state={files} /> : null}
          </form>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onLater}>
            <Icon name="ChevronRight" className="size-3.5 rotate-180" />
            {tr("あとで", "Later")} <kbd className="ml-1 font-sans text-[10px] pointer-coarse:hidden text-muted-foreground">A</kbd>
          </Button>
          {item.rejectLabel ? (
            <Button size="sm" variant="outline" onClick={onReject}>
              {item.rejectLabel} <kbd className="ml-1 font-sans text-[10px] pointer-coarse:hidden text-muted-foreground">X</kbd>
            </Button>
          ) : null}
          {item.canWrite && !writing ? (
            <Button size="sm" variant="outline" onClick={onWrite}>
              <Icon name="Edit" className="size-3.5" />
              {tr("回答を入力", "Write an answer")} <kbd className="ml-1 font-sans text-[10px] pointer-coarse:hidden text-muted-foreground">T</kbd>
            </Button>
          ) : null}
          {item.severity === "error" ? (
            <FixWithAI rpc={rpc} projectId={item.projectId} title={`${item.project ?? ""} ${item.title}`.trim()} problem={[item.title, item.context ? tr(`対象: ${item.context}`, `Target: ${item.context}`) : null, item.repositoryDirectory ? tr(`リポジトリ: ${item.repositoryDirectory}`, `Repository: ${item.repositoryDirectory}`) : null, "", item.body].filter((line) => line !== null).join("\n")} className="ml-0" />
          ) : null}
          {item.link ? (
            <Button size="sm" variant="outline" onClick={onOpenLink}>
              <Icon name="ExternalLink" className="size-3.5" />
              {tr("開く", "Open")} <kbd className="ml-1 font-sans text-[10px] pointer-coarse:hidden text-muted-foreground">O</kbd>
            </Button>
          ) : null}
          {item.projectId && item.kind !== "notice" ? (
            <Button size="sm" variant="ghost" onClick={onChat}>
              <Icon name="MessageSquare" className="size-3.5" />
              {tr("チャットで相談", "Ask in chat")}
            </Button>
          ) : null}
          <Button
            size="sm"
            className={cn("ml-auto", armed?.action === "accept" && "ring-2 ring-amber-500")}
            disabled={needsRecommendation(item)}
            onClick={onAccept}
          >
            <Icon name="Check" className="size-3.5" />
            {armed?.action === "accept" ? tr("もう一度押して確定", "Press again to confirm") : item.acceptLabel}
            <kbd className="ml-1 font-sans text-[10px] pointer-coarse:hidden opacity-70">E</kbd>
          </Button>
        </div>
      </div>
    </div>
  );
}

function ListRow({
  rpc,
  onOpenLink,
  item,
  armed,
  onAccept,
  onReject,
  onChoose,
}: {
  rpc: Rpc;
  onOpenLink: () => void;
  item: InboxItem;
  armed: { action: Action; value?: string } | null;
  onAccept: () => void;
  onReject: () => void;
  onChoose: (option: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-lg border border-border bg-card p-3 text-sm">
      <Header item={item} />
      <button type="button" className="mt-1 flex w-full items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{item.kind === "question" ? item.body.replace(/\s+/g, " ").slice(0, 120) : item.title}</span>
        {item.caution ? <Icon name="AlertTriangle" className="size-3.5 shrink-0 text-amber-500" /> : null}
      </button>
      {open ? (
        <>
          <div className="mt-2 max-h-72 overflow-auto rounded border border-border bg-background/60 p-3">
            <Markdown content={item.body} />
          </div>
          <ListMedia rpc={rpc} item={item} />
        </>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {item.options.map((option) => (
          <Button key={option} size="sm" variant={item.recommendation?.value === option ? "default" : "outline"} onClick={() => onChoose(option)} className={cn("h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left max-md:pointer-coarse:min-h-10", armed?.action === "choose" && armed.value === option && "ring-2 ring-amber-500")}>
            {option}
          </Button>
        ))}
        {item.recommendation && item.options.length === 0 ? <span className="text-xs text-muted-foreground">{tr("おすすめ", "Recommended")}: {item.recommendation.value}</span> : null}
        {item.recommending ? <span className="text-xs text-muted-foreground">{tr("AI がおすすめを作成中…", "The AI is preparing a recommendation…")}</span> : null}
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {item.severity === "error" ? (
            <FixWithAI rpc={rpc} projectId={item.projectId} title={`${item.project ?? ""} ${item.title}`.trim()} problem={[item.title, item.context ? tr(`対象: ${item.context}`, `Target: ${item.context}`) : null, item.repositoryDirectory ? tr(`リポジトリ: ${item.repositoryDirectory}`, `Repository: ${item.repositoryDirectory}`) : null, "", item.body].filter((line) => line !== null).join("\n")} className="ml-0" />
          ) : null}
          {item.link ? (
            <Button size="sm" variant="outline" onClick={onOpenLink}>
              {tr("開く", "Open")}
            </Button>
          ) : null}
          {item.rejectLabel ? (
            <Button size="sm" variant="outline" onClick={onReject}>
              {item.rejectLabel}
            </Button>
          ) : null}
          <Button size="sm" onClick={onAccept} disabled={needsRecommendation(item)} className={cn(armed?.action === "accept" && "ring-2 ring-amber-500")}>
            {armed?.action === "accept" ? tr("もう一度押して確定", "Press again to confirm") : item.acceptLabel}
          </Button>
        </div>
      </div>
    </li>
  );
}

function ListMedia({ rpc, item }: { rpc: Rpc; item: InboxItem }) {
  const { refs, media } = useItemMedia(rpc, item);
  return <MediaGallery refs={refs} media={media} />;
}

export type { Rpc };

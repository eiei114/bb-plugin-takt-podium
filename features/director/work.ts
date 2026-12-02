// Where each TAKT conversation's work stands, and settling chat threads by it.
//
// A director / manager chat thread shows, on its row and in the TAKT sidebar,
// whether its work is running (a turn, or a goal's task), waits for you (a
// question, a proposal, a PR merge — yellow after an hour, red after a day),
// failed, or is done. Instead of archiving a thread a fixed time after you
// hand off, the thread settles (is archived) when the work it started is done,
// or after it sat idle with nothing open; a thread this settled comes back
// when that conversation needs you again or starts working.
import type { ServerApi } from "../../lib/server-api.js";
import type { ChatThreadState, DirectorConversation, DirectorOverview, WorkState } from "./contract.js";
import { tr } from "../../lib/lang.js";

const HOUR_MS = 3_600_000;
const SNAPSHOT_TTL_MS = 10_000;
const SETTLE_START_MS = 45_000;
const SETTLE_POLL_MS = 60_000;
const SETTLED_KEY = (threadId: string) => `settled:${threadId}`;

interface HostSnapshot {
  at: number;
  overview: DirectorOverview | null;
  conversations: DirectorConversation[];
  threads: ChatThreadState[];
  settings: { autoSettle: boolean; idleMinutes: number };
}

const snapshots = new WeakMap<ServerApi, Map<string, Promise<HostSnapshot>>>();

/** The machine's TAKT state, read once per few seconds however many rows ask. */
export function hostSnapshot(api: ServerApi, hostId: string, cwd: string): Promise<HostSnapshot> {
  let byHost = snapshots.get(api);
  if (!byHost) {
    byHost = new Map();
    snapshots.set(api, byHost);
  }
  const map = byHost;
  // Read only when there is no snapshot, or it is too old: callers meanwhile share it.
  const read = (): Promise<HostSnapshot> => {
    const options = { hostId };
    const promise = (async (): Promise<HostSnapshot> => {
      const [overview, conversations, states] = await Promise.all([
        api.host.call("director_overview", { cwd }, options).catch(() => null),
        api.host.call("director_conversations", { cwd }, options).then((result) => result.conversations, () => []),
        api.host.call("chat_thread_states", { cwd }, options).catch(() => ({ threads: [], settings: { autoSettle: true, idleMinutes: 30 } })),
      ]);
      return { at: Date.now(), overview, conversations, threads: states.threads, settings: states.settings };
    })();
    map.set(hostId, promise);
    promise.catch(() => {
      if (map.get(hostId) === promise) map.delete(hostId);
    });
    return promise;
  };
  const cached = map.get(hostId);
  if (!cached) return read();
  return cached.then(
    (value) => {
      if (Date.now() - value.at < SNAPSHOT_TTL_MS) return value;
      const current = map.get(hostId);
      // Another caller already started the next read (or a change dropped this one): use that.
      return current && current !== cached ? current : read();
    },
    () => read(),
  );
}

const later = (a: string | null, b: string | null | undefined) => (!b ? a : !a || b > a ? b : a);
const earlier = (a: string | null, b: string | null | undefined) => (!b ? a : !a || b < a ? b : a);

function waitingTone(since: string | null, now: number): WorkState["tone"] {
  const at = since ? Date.parse(since) : NaN;
  if (Number.isNaN(at)) return "info";
  const age = now - at;
  return age >= 24 * HOUR_MS ? "critical" : age >= HOUR_MS ? "warning" : "info";
}

/**
 * The work state of one conversation. `startedAt` (the thread's creation) limits
 * "done" to goals registered since: a new thread on a manager whose old goals
 * are finished is idle, not done.
 */
export function workOf(conversationId: string | null, snapshot: HostSnapshot, startedAt: string | null, now = Date.now()): WorkState {
  const conversation = conversationId ? (snapshot.conversations.find((entry) => entry.id === conversationId) ?? null) : null;
  const manager = conversationId ? (snapshot.overview?.managers.find((entry) => entry.id === conversationId) ?? null) : null;
  const goals = manager?.goals ?? [];
  const finished = (goal: (typeof goals)[number]) => goal.status === "completed" || goal.executionStatus === "aborted";
  const active = goals.filter((goal) => !finished(goal));
  let lastAt: string | null = conversation?.lastAt ?? null;
  for (const goal of goals) lastAt = later(later(lastAt, goal.updatedAt), goal.work.lastTaskAt);

  const busy = Boolean(conversation?.running) || active.some((goal) => goal.work.running > 0 || goal.work.pending > 0);
  const failed = active.find((goal) => goal.work.failedTask);
  if (failed?.work.failedTask) {
    return { state: "failed", since: failed.work.failedTask.at ?? lastAt, tone: "critical", label: tr("失敗", "Failed"), detail: tr(`${failed.work.failedTask.name}（${failed.work.failedTask.status}）`, `${failed.work.failedTask.name} (${failed.work.failedTask.status})`), lastAt, busy };
  }

  const waits: string[] = [];
  let waitingSince: string | null = null;
  const questions = manager?.inquiries.filter((inquiry) => inquiry.goalId !== null) ?? [];
  if (questions.length > 0) {
    waits.push(tr(`質問 ${questions.length} 件`, `${questions.length} ${questions.length === 1 ? "question" : "questions"}`));
    for (const inquiry of questions) waitingSince = earlier(waitingSince, inquiry.createdAt);
  }
  if (conversation?.proposal) {
    waits.push(tr("登録案", "Proposal"));
    waitingSince = earlier(waitingSince, conversation.lastAt);
  }
  const merges = active.filter((goal) => goal.work.awaitingMerge);
  if (merges.length > 0) {
    waits.push(tr("PR のマージ", "PR merge"));
    for (const goal of merges) waitingSince = earlier(waitingSince, goal.work.lastTaskAt ?? goal.updatedAt);
  }
  if (waits.length > 0) {
    return { state: "waiting", since: waitingSince, tone: waitingTone(waitingSince, now), label: tr("あなた待ち", "Waiting for you"), detail: waits.join(tr("・", ", ")), lastAt, busy };
  }

  const running = active.find((goal) => goal.work.runningTask);
  if (running?.work.runningTask) {
    const task = running.work.runningTask;
    return { state: "working", since: task.startedAt, tone: "info", label: tr("作業中", "Working"), detail: tr(`${task.name}${task.workflow ? `（${task.workflow}）` : ""}を実行中`, `Running ${task.name}${task.workflow ? ` (${task.workflow})` : ""}`), lastAt, busy };
  }
  const queued = active.reduce((sum, goal) => sum + goal.work.pending, 0);
  if (conversation?.running) {
    return { state: "working", since: conversation.lastAt, tone: "info", label: tr("作業中", "Working"), detail: conversationId?.startsWith("director") ? tr("ディレクターが応答中", "The director is responding") : tr("マネージャーが応答中", "The manager is responding"), lastAt, busy };
  }
  if (queued > 0) {
    return { state: "working", since: lastAt, tone: "info", label: tr("作業中", "Working"), detail: tr(`タスク ${queued} 件が実行を待っています`, `${queued} ${queued === 1 ? "task is" : "tasks are"} waiting to run`), lastAt, busy };
  }

  const since = startedAt ?? "";
  const recent = goals.filter((goal) => (goal.createdAt ?? goal.updatedAt ?? "") >= since);
  if (recent.length > 0 && recent.every(finished)) {
    let doneAt: string | null = null;
    for (const goal of recent) doneAt = later(doneAt, goal.updatedAt);
    return { state: "done", since: doneAt, tone: "success", label: tr("完了", "Completed"), detail: tr(`ゴール ${recent.length} 件が完了`, `${recent.length} ${recent.length === 1 ? "goal" : "goals"} completed`), lastAt, busy };
  }
  return { state: "idle", since: lastAt, tone: "none", label: "", detail: null, lastAt, busy };
}

/** Projects grouped by machine, with a checkout to run host calls in. */
async function machines(api: ServerApi): Promise<Map<string, { cwd: string; projectIds: Set<string> }>> {
  const result = new Map<string, { cwd: string; projectIds: Set<string> }>();
  for (const project of await api.listProjects()) {
    const entry = result.get(project.hostId) ?? { cwd: project.root, projectIds: new Set<string>() };
    entry.projectIds.add(project.id);
    result.set(project.hostId, entry);
  }
  return result;
}

/** Work states by conversation on the machine of a project (the sidebar). */
export async function conversationWork(api: ServerApi, projectId: string): Promise<Record<string, WorkState>> {
  const project = await api.resolveProject(projectId);
  const snapshot = await hostSnapshot(api, project.hostId, project.root);
  const result: Record<string, WorkState> = {};
  const ids = new Set<string>([...snapshot.conversations.map((entry) => entry.id), ...(snapshot.overview?.managers.map((manager) => manager.id) ?? [])]);
  for (const id of ids) result[id] = workOf(id, snapshot, null);
  return result;
}

/** Work states of chat threads (their rows). */
export async function threadWork(api: ServerApi, threads: { id: string; projectId: string }[]): Promise<Record<string, WorkState>> {
  const result: Record<string, WorkState> = {};
  if (threads.length === 0) return result;
  const byMachine = await machines(api);
  const hostOf = new Map<string, string>();
  for (const [hostId, entry] of byMachine) for (const id of entry.projectIds) hostOf.set(id, hostId);
  const wanted = new Map<string, { id: string; projectId: string }[]>();
  for (const thread of threads) {
    const hostId = hostOf.get(thread.projectId);
    if (!hostId) continue;
    wanted.set(hostId, [...(wanted.get(hostId) ?? []), thread]);
  }
  for (const [hostId, list] of wanted) {
    const snapshot = await hostSnapshot(api, hostId, byMachine.get(hostId)!.cwd);
    for (const thread of list) {
      const state = snapshot.threads.find((entry) => entry.threadId === thread.id);
      if (!state?.conversationId) continue;
      let startedAt: string | null = null;
      try {
        const info = (await api.bb.sdk.threads.get({ threadId: thread.id })) as { createdAt?: number };
        startedAt = typeof info.createdAt === "number" ? new Date(info.createdAt).toISOString() : null;
      } catch {
        startedAt = null;
      }
      result[thread.id] = workOf(state.conversationId, snapshot, startedAt);
    }
  }
  return result;
}

/** One settle round: archive manager threads whose work is done or that sat idle; bring settled ones back when needed. */
async function settleRound(api: ServerApi): Promise<void> {
  for (const [hostId, machine] of await machines(api)) {
    const snapshot = await hostSnapshot(api, hostId, machine.cwd);
    for (const state of snapshot.threads) {
      if (!state.conversationId) continue;
      let thread: { archivedAt?: number | null; createdAt?: number; updatedAt?: number; deletedAt?: number | null };
      try {
        thread = (await api.bb.sdk.threads.get({ threadId: state.threadId })) as typeof thread;
      } catch {
        continue;
      }
      if (thread.deletedAt) continue;
      const startedAt = typeof thread.createdAt === "number" ? new Date(thread.createdAt).toISOString() : null;
      const work = workOf(state.conversationId, snapshot, startedAt);
      const settled = await api.bb.storage.kv.get<string>(SETTLED_KEY(state.threadId));
      if (thread.archivedAt) {
        if (settled && (work.state === "waiting" || work.state === "failed" || work.state === "working")) {
          await api.bb.sdk.threads.unarchive({ threadId: state.threadId }).catch(() => undefined);
          await api.bb.storage.kv.delete(SETTLED_KEY(state.threadId));
        }
        continue;
      }
      if (state.keep || !snapshot.settings.autoSettle) continue;
      let settle = work.state === "done";
      if (work.state === "idle") {
        // Idle since its last activity, or since it was last opened from the TAKT page.
        const opened = (await api.bb.storage.kv.get<number>(`opened:${state.threadId}`)) ?? 0;
        const last = Math.max(thread.updatedAt ?? 0, work.lastAt ? Date.parse(work.lastAt) || 0 : 0, opened);
        settle = last > 0 && Date.now() - last >= snapshot.settings.idleMinutes * 60_000;
      }
      if (!settle) continue;
      try {
        await api.bb.sdk.threads.archive({ threadId: state.threadId });
        await api.bb.storage.kv.set(SETTLED_KEY(state.threadId), new Date().toISOString());
      } catch {
        // Next round.
      }
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function workSetup(api: ServerApi): void {
  // A change (an answer, a goal or task moving) drops the snapshot: the next badge read is fresh.
  api.onInvalidate(() => snapshots.get(api)?.clear());
  api.bb.background.service("chat-settle", {
    start: async (signal) => {
      await sleep(SETTLE_START_MS, signal);
      while (!signal.aborted) {
        try {
          await settleRound(api);
        } catch (error) {
          api.bb.log.warn(`TAKT chat settle: ${error instanceof Error ? error.message : String(error)}`);
        }
        await sleep(SETTLE_POLL_MS, signal);
      }
    },
  });
}

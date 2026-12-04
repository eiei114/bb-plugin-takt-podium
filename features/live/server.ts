import { z } from "zod";
import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ProjectRef, ServerApi } from "../../lib/server-api.js";
import {
  FAILURE_STATUSES,
  LIVE_CHANGED,
  NOTIFY_STATUSES,
  type LiveSnapshot,
  type OverviewProject,
  type SnapshotTask,
  type liveRpcMethods,
} from "./contract.js";
import { tr } from "../../lib/lang.js";

/** How often every project is re-read. The `changed` signal refreshes a project sooner. */
const POLL_MS = 45_000;
/** A project without .takt is looked at again after this long. */
const ABSENT_RECHECK_MS = 10 * 60_000;
/** Wait after the plugin loads so hosts are connected and the first poll is only a baseline. */
const START_DELAY_MS = 5_000;
const SIGNAL_DEBOUNCE_MS = 3_000;
const RECENT_FAILURE_MS = 7 * 24 * 3_600_000;
const MAX_INDIVIDUAL_NOTIFICATIONS = 3;

interface ProjectState {
  project: ProjectRef;
  snapshot: LiveSnapshot | null;
  checkedAt: number;
  error: string | null;
}

const noticeText = (status: string): string | undefined =>
  ({
    completed: tr("が完了しました", " completed"),
    failed: tr("が失敗しました", " failed"),
    exceeded: tr("が上限に達しました", " exceeded its limit"),
    pr_failed: tr("の PR 作成に失敗しました", " failed to create its PR"),
  })[status];

const sendResultSchema = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function taskKey(task: SnapshotTask): string {
  return `${task.name}\0${task.runSlug ?? ""}`;
}

function taskTime(task: SnapshotTask): string | null {
  return task.finishedAt ?? task.startedAt ?? task.createdAt;
}

function timeValue(iso: string | null): number {
  if (!iso) return 0;
  const value = Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
}

function summarize(state: ProjectState, now: number): OverviewProject | null {
  const snapshot = state.snapshot;
  if (!snapshot?.present) return null;
  const counts = { running: 0, pending: 0, failed: 0, completed: 0, stale: 0 };
  for (const task of snapshot.tasks) {
    if (task.stale) counts.stale += 1;
    else if (task.status === "running") counts.running += 1;
    else if (task.status === "pending") counts.pending += 1;
    else if ((FAILURE_STATUSES as readonly string[]).includes(task.status)) counts.failed += 1;
    else if (task.status === "completed") counts.completed += 1;
  }
  const newest = [...snapshot.tasks].sort((a, b) => timeValue(taskTime(b)) - timeValue(taskTime(a)))[0];
  const recentFailures = snapshot.tasks
    .filter((task) => (FAILURE_STATUSES as readonly string[]).includes(task.status))
    .map((task) => ({ name: task.name, status: task.status, at: taskTime(task) ?? "" }))
    .filter((failure) => failure.at !== "" && now - timeValue(failure.at) < RECENT_FAILURE_MS)
    .sort((a, b) => timeValue(b.at) - timeValue(a.at))
    .slice(0, 8);
  return {
    id: state.project.id,
    name: state.project.name,
    root: state.project.root,
    machine: null,
    ...counts,
    runnerRunning: snapshot.runner.running,
    runnerMode: snapshot.runner.mode,
    latestAt: newest ? taskTime(newest) : null,
    latestName: newest?.name ?? null,
    latestStatus: newest ? (newest.stale ? "stale" : newest.status) : null,
    runningTasks: snapshot.tasks.filter((task) => task.status === "running" && !task.stale).map((task) => ({ name: task.name, step: task.currentStep })),
    recentFailures,
    error: state.error,
  };
}

/** Most in need of attention first: recent failures, then running, then waiting. */
function attention(project: OverviewProject): number {
  if (project.recentFailures.length > 0) return 3;
  if (project.running > 0) return 2;
  if (project.pending > 0 || project.stale > 0) return 1;
  return 0;
}

export function liveRpcHandlers(api: ServerApi): RpcHandlersFor<typeof liveRpcMethods> {
  const { host, resolveProject } = api;
  return {
    live_overview: async ({ refresh }) => monitor(api).overview(refresh === true),
    live_tail: async ({ projectId, runSlug, file, offset, step }) => {
      const project = await resolveProject(projectId);
      return host.call("live_tail", { cwd: project.root, runSlug, file, offset, step: step ?? null }, { hostId: project.hostId });
    },
    run_usage: async ({ projectId, runSlug }) => {
      const project = await resolveProject(projectId);
      return host.call("run_usage", { cwd: project.root, runSlug }, { hostId: project.hostId });
    },
  };
}

// ---------------------------------------------------------------------------
// The monitor: one cache of every project's task state, refreshed slowly,
// that drives notifications, the sidebar badge and the overview tab.

interface Monitor {
  overview(force: boolean): Promise<{ projects: OverviewProject[]; updatedAt: string | null }>;
  start(signal: AbortSignal): Promise<void>;
}

const monitors = new WeakMap<ServerApi, Monitor>();

function monitor(api: ServerApi): Monitor {
  let existing = monitors.get(api);
  if (!existing) {
    existing = createMonitor(api);
    monitors.set(api, existing);
  }
  return existing;
}

function createMonitor(api: ServerApi): Monitor {
  const { bb, host } = api;
  const states = new Map<string, ProjectState>();
  /** Last seen status of each task, per project; absent until the project's baseline poll. */
  const known = new Map<string, Map<string, string>>();
  const baselineAt = new Map<string, number>();
  const absentSince = new Map<string, number>();
  const warned = new Set<string>();
  let updatedAt: string | null = null;
  let lastSignature = "";
  let inFlight: Promise<void> | null = null;
  let pushWarned = false;

  async function notify(project: ProjectRef, tasks: SnapshotTask[]): Promise<void> {
    const messages = tasks.slice(0, MAX_INDIVIDUAL_NOTIFICATIONS).map((task) => ({
      title: `TAKT: ${project.name}`,
      body: tr(`「${task.name}」`, `"${task.name}"`) + (noticeText(task.status) ?? tr(` が ${task.status} になりました`, ` is now ${task.status}`)),
    }));
    if (tasks.length > MAX_INDIVIDUAL_NOTIFICATIONS) {
      messages.push({ title: `TAKT: ${project.name}`, body: tr(`ほか ${tasks.length - MAX_INDIVIDUAL_NOTIFICATIONS} 件のタスクが終了しました`, `${tasks.length - MAX_INDIVIDUAL_NOTIFICATIONS} more ${tasks.length - MAX_INDIVIDUAL_NOTIFICATIONS === 1 ? "task" : "tasks"} finished`) });
    }
    for (const message of messages) {
      try {
        await bb.sdk.plugins.callRpc({ pluginId: "push-notifications", method: "notifications.send", input: message, outputSchema: sendResultSchema });
      } catch (error) {
        // The push-notifications plugin may be disabled or missing; say so once.
        if (!pushWarned) {
          pushWarned = true;
          bb.log.warn(`TAKT notifications were not sent: ${errorMessage(error)}`);
        }
        return;
      }
    }
  }

  function detect(project: ProjectRef, snapshot: LiveSnapshot): SnapshotTask[] {
    const before = known.get(project.id);
    const next = new Map<string, string>();
    const reached: SnapshotTask[] = [];
    const base = baselineAt.get(project.id);
    for (const task of snapshot.tasks) {
      const key = taskKey(task);
      const status = task.stale ? "stale" : task.status;
      next.set(key, status);
      if (before === undefined || base === undefined) continue;
      if (!(NOTIFY_STATUSES as readonly string[]).includes(status) || before.get(key) === status) continue;
      // A task first seen already finished counts only if it finished since the baseline (it ran between two polls).
      if (!before.has(key) && timeValue(task.finishedAt) < base - 60_000) continue;
      reached.push(task);
    }
    known.set(project.id, next);
    if (base === undefined) baselineAt.set(project.id, Date.now());
    return reached;
  }

  async function refreshProject(project: ProjectRef): Promise<void> {
    const state = states.get(project.id) ?? { project, snapshot: null, checkedAt: 0, error: null };
    state.project = project;
    state.checkedAt = Date.now();
    states.set(project.id, state);
    try {
      const snapshot = await host.call("live_snapshot", { cwd: project.root }, { hostId: project.hostId });
      state.snapshot = snapshot;
      state.error = null;
      warned.delete(project.id);
      if (!snapshot.present) {
        absentSince.set(project.id, Date.now());
        return;
      }
      absentSince.delete(project.id);
      const reached = detect(project, snapshot);
      if (reached.length > 0) await notify(project, reached);
    } catch (error) {
      state.error = errorMessage(error).slice(0, 200);
      if (!warned.has(project.id)) {
        warned.add(project.id);
        bb.log.warn(`TAKT status of ${project.name} could not be read: ${state.error}`);
      }
    }
  }

  function currentOverview(): { projects: OverviewProject[]; updatedAt: string | null } {
    const now = Date.now();
    const projects = [...states.values()]
      .map((state) => summarize(state, now))
      .filter((project): project is OverviewProject => project !== null)
      .sort((a, b) => attention(b) - attention(a) || timeValue(b.latestAt) - timeValue(a.latestAt) || a.name.localeCompare(b.name));
    return { projects, updatedAt };
  }

  function publishIfChanged(): void {
    const { projects } = currentOverview();
    const signature = JSON.stringify(
      projects.map((project) => [project.id, project.running, project.pending, project.failed, project.completed, project.stale, project.runnerRunning, project.latestAt, project.recentFailures.length]),
    );
    if (signature === lastSignature) return;
    lastSignature = signature;
    bb.realtime.publish(LIVE_CHANGED, {});
    // A task that finished or failed changes the inbox (failure notices) and the work badges too.
    api.invalidate("change");
  }

  /** Read every project (skipping ones known to have no .takt) and publish if something changed. */
  function refreshAll(only?: (project: ProjectRef) => boolean): Promise<void> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const projects = await api.listProjects();
        const ids = new Set(projects.map((project) => project.id));
        for (const id of [...states.keys()]) {
          if (!ids.has(id)) {
            states.delete(id);
            known.delete(id);
            baselineAt.delete(id);
          }
        }
        for (const project of projects) {
          if (only && !only(project)) continue;
          const absent = absentSince.get(project.id);
          if (!only && absent !== undefined && Date.now() - absent < ABSENT_RECHECK_MS) continue;
          await refreshProject(project);
        }
        if (!only) updatedAt = new Date().toISOString();
        publishIfChanged();
      } catch (error) {
        bb.log.warn(`TAKT monitor refresh failed: ${errorMessage(error)}`);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    async overview(force) {
      const stale = updatedAt === null || Date.now() - Date.parse(updatedAt) > POLL_MS * 2;
      if (force) {
        // Re-check projects that had no .takt as well.
        absentSince.clear();
        await refreshAll();
      } else if (stale) {
        await refreshAll();
      }
      return currentOverview();
    },
    async start(signal) {
      let signalTimer: ReturnType<typeof setTimeout> | null = null;
      const pendingRoots = new Set<string>();
      const stopListening = host.experimental_onSignal("changed", ({ payload }) => {
        pendingRoots.add(payload.cwd);
        if (signalTimer !== null) return;
        signalTimer = setTimeout(() => {
          signalTimer = null;
          const roots = new Set(pendingRoots);
          pendingRoots.clear();
          void refreshAll((project) => roots.has(project.root));
        }, SIGNAL_DEBOUNCE_MS);
      });
      try {
        await sleep(START_DELAY_MS, signal);
        while (!signal.aborted) {
          await refreshAll();
          await sleep(POLL_MS, signal);
        }
      } finally {
        stopListening();
        if (signalTimer !== null) clearTimeout(signalTimer);
      }
    },
  };
}

/** Background work started once when the plugin loads. */
export function liveSetup(api: ServerApi): void {
  const instance = monitor(api);
  api.bb.background.service("live-monitor", { start: (signal) => instance.start(signal) });
  api.bb.onDispose(() => {
    monitors.delete(api);
  });
}

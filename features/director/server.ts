import { z } from "zod";
import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { DirectorOverview, directorRpcMethods } from "./contract.js";
import { conversationWork, threadWork } from "./work.js";
import { fixAgent, fixWithAi } from "./fix.js";
import { once } from "../../lib/once.js";
import { tr } from "../../lib/lang.js";

const INBOX_TTL_MS = 60_000;
const MONITOR_START_MS = 20_000;
const MONITOR_POLL_MS = 90_000;
const sendResultSchema = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

/** Latest inbox per server instance, shared by the badge RPC and the monitor. */
const inboxes = new WeakMap<ServerApi, { at: number; value: { count: number; available: boolean } }>();

async function readOverview(api: ServerApi): Promise<DirectorOverview | null> {
  const [project] = await api.listProjects();
  if (!project) return null;
  return api.host.call("director_overview", { cwd: project.root }, { hostId: project.hostId });
}

function inboxOf(overview: DirectorOverview) {
  return overview.managers.flatMap((manager) => manager.inquiries.filter((inquiry) => inquiry.goalId !== null).map((inquiry) => ({ manager, inquiry })));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** Notify (through the push-notifications plugin) when a question starts waiting for a person. */
export function directorSetup(api: ServerApi): void {
  api.bb.background.service("director-monitor", {
    start: async (signal) => {
      let seen: Set<string> | null = null;
      let warned = false;
      await sleep(MONITOR_START_MS, signal);
      while (!signal.aborted) {
        try {
          const overview = await readOverview(api);
          if (overview) {
            const items = inboxOf(overview);
            inboxes.set(api, { at: Date.now(), value: { count: items.length, available: true } });
            const keys = items.map(({ inquiry }) => `${inquiry.repositoryDirectory}:${inquiry.goalId}:${inquiry.questionId}`);
            if (seen !== null) {
              const fresh = items.filter((_, index) => !seen!.has(keys[index]!));
              for (const { manager, inquiry } of fresh.slice(0, 3)) {
                try {
                  await api.bb.sdk.plugins.callRpc({
                    pluginId: "push-notifications",
                    method: "notifications.send",
                    input: { title: tr(`TAKT: ${manager.name} からあなたへの質問`, `TAKT: question from ${manager.name} for you`), body: `${inquiry.objective ? `${inquiry.objective}: ` : ""}${inquiry.body.replace(/\s+/g, " ").slice(0, 140)}` },
                    outputSchema: sendResultSchema,
                  });
                } catch (error) {
                  if (!warned) {
                    warned = true;
                    api.bb.log.warn(`TAKT director notifications were not sent: ${error instanceof Error ? error.message : String(error)}`);
                  }
                  break;
                }
              }
            }
            seen = new Set(keys);
          }
        } catch {
          // TAKT or the host is unavailable now; try again next round.
        }
        await sleep(MONITOR_POLL_MS, signal);
      }
    },
  });
}

export function directorRpcHandlers(api: ServerApi): RpcHandlersFor<typeof directorRpcMethods> {
  const { host, resolveProject } = api;
  const on = async (projectId: string) => {
    const project = await resolveProject(projectId);
    return { cwd: project.root, options: { hostId: project.hostId } };
  };
  return {
    director_overview: async ({ projectId }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_overview", { cwd }, options);
    },
    director_history: async ({ projectId, limit }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_history", { cwd, ...(limit ? { limit } : {}) }, options);
    },
    director_history_get: async ({ projectId, kind, id, field }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_history_get", { cwd, kind, id, ...(field ? { field } : {}) }, options);
    },
    director_conversations: async ({ projectId }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_conversations", { cwd }, options);
    },
    director_tell: async ({ projectId, text }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_tell", { cwd, text }, options);
    },
    director_answer: async ({ projectId, repositoryDirectory, goalId, questionId, answer }) => {
      const { cwd, options } = await on(projectId);
      inboxes.delete(api);
      return host.call("director_answer", { cwd, repositoryDirectory, goalId, questionId, answer }, options);
    },
    director_role_effort: async ({ projectId, role, effort }) => {
      const { cwd, options } = await on(projectId);
      return host.call("director_role_effort", { cwd, role, effort }, { ...options, timeoutMs: 120_000 });
    },
    director_work: async ({ projectId }) => ({ conversations: await conversationWork(api, projectId) }),
    archive_get: async ({ scope }) => ({ ids: (await api.bb.storage.kv.get<string[]>(`archive:${scope}`)) ?? [] }),
    archive_set: async ({ scope, ids, archived }) => {
      const current = new Set((await api.bb.storage.kv.get<string[]>(`archive:${scope}`)) ?? []);
      for (const id of ids) {
        if (archived) current.add(id);
        else current.delete(id);
      }
      const next = [...current].slice(-2000);
      await api.bb.storage.kv.set(`archive:${scope}`, next);
      return { ids: next };
    },
    fix_agent: async ({ projectId, cwd }) => {
      const agent = await fixAgent(api, projectId, cwd);
      return { providerId: agent.providerId, label: agent.label };
    },
    fix_with_ai: async ({ projectId, cwd, title, problem }) =>
      once(`fix_with_ai:${JSON.stringify({ projectId, cwd, title, problem })}`, () => fixWithAi(api, { projectId, ...(cwd ? { cwd } : {}), title, problem })),
    work_summary: async () => {
      const [project] = await api.listProjects();
      if (!project) return { working: 0, failed: 0 };
      const states = Object.values(await conversationWork(api, project.id).catch(() => ({})));
      return { working: states.filter((work) => work.busy).length, failed: states.filter((work) => work.state === "failed").length };
    },
    chat_thread_work: async ({ threads }) => ({ threads: await threadWork(api, threads) }),
    director_inbox_count: async () => {
      const cached = inboxes.get(api);
      if (cached && Date.now() - cached.at < INBOX_TTL_MS) return cached.value;
      try {
        const overview = await readOverview(api);
        if (!overview) return { count: 0, available: false };
        const value = { count: inboxOf(overview).length, available: true };
        inboxes.set(api, { at: Date.now(), value });
        return value;
      } catch {
        return { count: 0, available: false };
      }
    },
  };
}

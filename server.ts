// TAKT Podium (bb-plugin-takt-podium) — server entry.
//
// The TAKT page calls these RPC methods with a bb project id. Each call
// resolves the project's default local checkout and its machine, then runs on
// that machine's host worker (host.ts). Feature methods are declared in
// features/<area>/contract.ts and handled in features/<area>/server.ts. A
// project on another computer (through the Peers plugin) goes to TAKT Podium
// there instead (lib/remote.ts, lib/remote-rpc.ts).
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TAKT_TOOLS } from "./contract.js";
import { isReadingTool, MUTATING_RPCS, once, withAfter, withDedupe } from "./lib/once.js";
import { createHostClient, createServerApi, DIRECTOR_PROVIDER_ID, MANAGER_PROVIDER_ID, TAKT_PROVIDER_ID, threadProvider, type ProjectRef } from "./lib/server-api.js";
import { liveRpcMethods } from "./features/live/contract.js";
import { liveRpcHandlers, liveSetup } from "./features/live/server.js";
import { managerRpcMethods } from "./features/manager/contract.js";
import { managerRpcHandlers, managerSetup } from "./features/manager/server.js";
import { settingsRpcMethods } from "./features/settings/contract.js";
import { settingsRpcHandlers } from "./features/settings/server.js";
import { sweepRpcMethods } from "./features/sweep/contract.js";
import { sweepRpcHandlers } from "./features/sweep/server.js";
import { tasksRpcMethods } from "./features/tasks/contract.js";
import { tasksRpcHandlers } from "./features/tasks/server.js";
import { updateRpcMethods } from "./features/update/contract.js";
import { onboardingRpcMethods } from "./features/onboarding/contract.js";
import { advisorRpcMethods } from "./features/advisor/contract.js";
import { attachRpcMethods } from "./features/attach/contract.js";
import { attachRpcHandlers } from "./features/attach/server.js";
import { langRpcMethods } from "./features/lang/contract.js";
import { langRpcHandlers, langSetup } from "./features/lang/server.js";
import { advisorRpcHandlers } from "./features/advisor/server.js";
import { directorRpcMethods } from "./features/director/contract.js";
import { directorRpcHandlers, directorSetup } from "./features/director/server.js";
import { workSetup } from "./features/director/work.js";
import { inboxRpcMethods } from "./features/inbox/contract.js";
import { inboxRpcHandlers } from "./features/inbox/server.js";
import { updateRpcHandlers, updateSetup } from "./features/update/server.js";
import { onboardingRpcHandlers } from "./features/onboarding/server.js";
import { workflowsRpcMethods } from "./features/workflows/contract.js";
import { workflowsRpcHandlers, workflowsSetup } from "./features/workflows/server.js";
import { tr } from "./lib/lang.js";
import { createRemote } from "./lib/remote.js";
import { withRemote } from "./lib/remote-rpc.js";

export { TAKT_CHANGED } from "./lib/server-api.js";
export type { ProjectRef } from "./lib/server-api.js";

const projectRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  root: z.string(),
  /** Its machine in this bb; "" for another computer's project when that computer did not join this bb. */
  hostId: z.string(),
  /** The computer it is on, when it is another one (through Peers); null on this one. */
  machine: z.string().nullable().default(null),
});
const projectInput = z.object({ projectId: z.string().min(1) });

const coreRpcMethods = {
  /** Every TAKT project: this computer's, then each connected computer's (through Peers). */
  projects_list: { input: z.null(), output: z.object({ projects: z.array(projectRefSchema) }) },
  /** This computer's own projects only (what another computer asks for). */
  projects_list_local: { input: z.null(), output: z.object({ projects: z.array(projectRefSchema) }) },
  takt_call: {
    input: projectInput.extend({ tool: z.enum(TAKT_TOOLS), args: z.record(z.string(), z.unknown()).default({}) }),
    output: z.object({ ok: z.boolean(), text: z.string() }),
  },
  watch: { input: projectInput, output: z.object({ watching: z.boolean(), root: z.string() }) },
  open_chat: {
    input: projectInput.extend({
      prompt: z.string().trim().min(1).max(20_000),
      title: z.string().max(200).optional(),
      /** Run the thread here instead of the project checkout (e.g. a task's worktree). */
      cwd: z.string().min(1).optional(),
      /** Provider for the thread; TAKT by default. */
      providerId: z.string().min(1).optional(),
    }),
    output: z.object({ threadId: z.string() }),
  },
  /**
   * The one TAKT Director thread of a machine (the daemon's director is per
   * machine, not per project), or the one TAKT Manager thread of a repository.
   * Reused while it exists and is not archived; `fresh` starts another.
   */
  agent_chat: {
    input: z
      .object({
        kind: z.enum(["director", "manager"]),
        /** The project the thread lives in (any project on the machine: the daemon owns the conversation). */
        projectId: z.string().min(1),
        /** manager: a repository of the manager to talk to (default: the project's checkout); any path on that machine. */
        repositoryDirectory: z.string().min(1).optional(),
        /** manager: the manager's id, so a workspace (several repositories) keeps one thread. */
        managerId: z.string().min(1).optional(),
        /** manager: its short name for the thread title (repository name, or the workspace's name). */
        name: z.string().min(1).max(120).optional(),
        fresh: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ threadId: z.string(), created: z.boolean() }),
  },
};

export const rpcContract = defineRpcContract({
  ...coreRpcMethods,
  ...tasksRpcMethods,
  ...settingsRpcMethods,
  ...liveRpcMethods,
  ...workflowsRpcMethods,
  ...managerRpcMethods,
  ...updateRpcMethods,
  ...onboardingRpcMethods,
  ...advisorRpcMethods,
  ...directorRpcMethods,
  ...inboxRpcMethods,
  ...sweepRpcMethods,
  ...attachRpcMethods,
  ...langRpcMethods,
});

export default async function plugin(bb: BbPluginApi) {
  const host = createHostClient(bb);
  const api = createServerApi(bb, host);
  const { resolveProject, listProjects, publishChanged } = api;
  const remote = createRemote(bb);

  /** Watches to re-assert when a host worker restarts. Keyed by `${hostId}\0${root}`. */
  const watches = new Map<string, { hostId: string; root: string }>();

  host.experimental_onSignal("changed", ({ payload }) => {
    publishChanged(payload.cwd);
    // The inbox and the work badges read .takt too (questions, goals, tasks).
    api.invalidate("change");
  });
  host.experimental_onWorkerExit(({ hostId }) => {
    for (const { hostId: watchedHost, root } of watches.values()) {
      if (watchedHost !== hostId) continue;
      host.call("watch_project", { cwd: root }, { hostId }).catch((error: unknown) => {
        bb.log.warn(`re-watch failed for ${root}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  });

  type OpenChatInput = z.infer<typeof coreRpcMethods.open_chat.input>;
  type AgentChatInput = z.infer<typeof coreRpcMethods.agent_chat.input>;

  async function openChat({ projectId, prompt, title, cwd, providerId }: OpenChatInput): Promise<{ threadId: string }> {
      // By default the chat runs in the project checkout itself, not a bb
      // worktree: TAKT writes .takt/tasks.yaml where it runs, and the page reads
      // the checkout. TAKT makes its own worktree for each task it executes.
      const project = await resolveProject(projectId);
      // As this machine's bb has it (Claude Code may be a Claude Profiles account; Pi takes no "accept-edits").
      const { providerId: provider, permissionMode } = await threadProvider(bb, providerId ?? TAKT_PROVIDER_ID, project.hostId);
      const thread = await bb.sdk.threads.spawn({
        projectId,
        environment: { type: "host", hostId: project.hostId, workspace: { type: "unmanaged", path: cwd ?? project.root } },
        providerId: provider,
        ...(permissionMode ? { permissionMode } : {}),
        ...(title === undefined ? {} : { title }),
        prompt,
      });
      return { threadId: thread.id };
  }

  async function agentChat({ kind, projectId, repositoryDirectory, managerId, name, fresh }: AgentChatInput): Promise<{ threadId: string; created: boolean }> {

      const project = await resolveProject(projectId);
      const target = kind === "manager" ? (repositoryDirectory ?? project.root) : project.root;
      const key = kind === "director" ? `chat:director:${project.hostId}` : `chat:manager:${project.hostId}:${managerId ?? target}`;
      const label = name ?? target.split("/").filter(Boolean).at(-1) ?? project.name;
      // The thread names itself after what it is about once you ask something (the chat agent).
      const title = kind === "director" ? tr("TAKT ディレクター", "TAKT Director") : tr(`${label} · マネージャー`, `${label} · Manager`);
      if (fresh !== true) {
        const saved = await bb.storage.kv.get<string>(key);
        if (saved) {
          try {
            const thread = (await bb.sdk.threads.get({ threadId: saved })) as { archivedAt?: number | null; deletedAt?: number | null; title?: string | null; visibility?: string };
            // A manager thread may have switched to another manager (/manager): then it is no longer this one's.
            const states = await host.call("chat_thread_states", { cwd: project.root }, { hostId: project.hostId }).catch(() => null);
            const state = states?.threads.find((entry) => entry.threadId === saved) ?? null;
            const moved =
              kind === "manager" &&
              (state?.conversationId && managerId
                ? state.conversationId !== managerId
                : typeof thread.title === "string" && thread.title.startsWith("TAKT Manager") && thread.title !== `TAKT Manager: ${label}`);
            if (!thread.deletedAt && !moved) {
              // Settled (archived) threads come back when you open the conversation again.
              if (thread.archivedAt) {
                await bb.sdk.threads.unarchive({ threadId: saved });
                await bb.storage.kv.delete(`settled:${saved}`);
              }
              // Chat threads sit in bb's own thread list (an earlier version hid the director's).
              if (thread.visibility === "hidden") await bb.sdk.threads.update({ threadId: saved, visibility: "visible" }).catch(() => undefined);
              // Opened now: settling counts its idle time from here, not from its last message.
              await bb.storage.kv.set(`opened:${saved}`, Date.now());
              return { threadId: saved, created: false };
            }
          } catch {
            // Deleted: start another below.
          }
        }
      }
      // bb would apply the project's remembered model (the chat's provider picker)
      // to a new thread, overwriting the provider the chat last chose: pass that one.
      const provider = await host
        .call("director_chat_provider", { cwd: project.root, kind }, { hostId: project.hostId })
        .then((result) => result.provider, () => null);
      const { providerId: chatProvider, permissionMode } = await threadProvider(bb, kind === "director" ? DIRECTOR_PROVIDER_ID : MANAGER_PROVIDER_ID, project.hostId);
      const spawnArgs = {
        projectId: project.id,
        // The manager chat attaches to the manager of the thread's checkout, so it starts there.
        environment: { type: "host" as const, hostId: project.hostId, workspace: { type: "unmanaged" as const, path: target } },
        providerId: chatProvider,
        ...(permissionMode ? { permissionMode } : {}),
        title,
        prompt: "/status",
      };
      let thread;
      try {
        thread = await bb.sdk.threads.spawn(provider ? { ...spawnArgs, model: provider } : spawnArgs);
      } catch (error) {
        if (!provider) throw error;
        thread = await bb.sdk.threads.spawn(spawnArgs);
      }
      await bb.storage.kv.set(key, thread.id);
      await bb.storage.kv.set(`opened:${thread.id}`, Date.now());
      return { threadId: thread.id, created: true };
  }

  // What a mutating call changed reaches the badges at once (instead of their next poll).
  const ownProjects = async () => (await listProjects()).map((project) => ({ ...project, machine: null }) satisfies ProjectRef & { machine: null });
  bb.rpc.register(rpcContract, withAfter(withDedupe(withRemote({
    projects_list: async () => {
      const [own, others] = await Promise.all([ownProjects(), remote.listProjects()]);
      return { projects: [...own, ...others] };
    },
    projects_list_local: async () => ({ projects: await ownProjects() }),
    takt_call: async ({ projectId, tool, args }) => {
      const call = async () => {
        const project = await resolveProject(projectId);
        return host.call("takt_call", { cwd: project.root, tool, args }, { hostId: project.hostId });
      };
      // A tool that changes something (enqueue, create, approve, answer, merge, cleanup…) runs once for the same input,
      // and the badges hear of it at once.
      if (isReadingTool(tool)) return call();
      return once(`takt_call:${JSON.stringify({ projectId, tool, args })}`, call).finally(() => api.invalidate("action"));
    },
    watch: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      const { watching } = await host.call("watch_project", { cwd: project.root }, { hostId: project.hostId });
      if (watching) watches.set(`${project.hostId}\0${project.root}`, { hostId: project.hostId, root: project.root });
      return { watching, root: project.root };
    },
    open_chat: async (input) => once(`open_chat:${JSON.stringify(input)}`, () => openChat(input)),
    agent_chat: async (input) => once(`agent_chat:${JSON.stringify(input)}`, () => agentChat(input)),

    ...tasksRpcHandlers(api),
    ...settingsRpcHandlers(api),
    ...liveRpcHandlers(api),
    ...workflowsRpcHandlers(api),
    ...managerRpcHandlers(api),
    ...updateRpcHandlers(api),
    ...onboardingRpcHandlers(api),
    ...advisorRpcHandlers(api),
    ...directorRpcHandlers(api),
    ...inboxRpcHandlers(api),
    ...sweepRpcHandlers(api),
    ...attachRpcHandlers(api),
    ...langRpcHandlers(api),
  }, remote, MUTATING_RPCS), MUTATING_RPCS), MUTATING_RPCS, () => api.invalidate("action")));

  await langSetup(api);
  liveSetup(api);
  workflowsSetup(api);
  managerSetup(api);
  updateSetup(api);
  directorSetup(api);
  workSetup(api);

  bb.onDispose(() => {
    watches.clear();
  });
}

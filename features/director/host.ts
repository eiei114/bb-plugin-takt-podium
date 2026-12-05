// director (host side): overview, history and messages through the bridge;
// answers through takt-mcp in the question's repository.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { callTakt } from "../../lib/host-lib.js";
import { runDirectorBridge } from "./bridge.js";
import { setRoleEffort, withRoleEfforts } from "./role-effort.js";
import { chatThreadStateSchema, type ChatThreadState, type DefaultAgent, type DirectorConversation, type DirectorHistory, type DirectorOverview, type directorHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

const pluginHome = () => process.env.BB_PLUGIN_TAKT_HOME || join(homedir(), ".bb-plugin-takt");

/** The chat threads' states (<home>/chat-threads/*.json) and the settle settings. */
function chatThreadStates(): { threads: ChatThreadState[]; settings: { autoSettle: boolean; idleMinutes: number } } {
  const threads: ChatThreadState[] = [];
  const directory = join(pluginHome(), "chat-threads");
  let names: string[] = [];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith(".json"));
  } catch {
    names = [];
  }
  for (const name of names) {
    try {
      const parsed = chatThreadStateSchema.safeParse(JSON.parse(readFileSync(join(directory, name), "utf8")));
      if (parsed.success) threads.push(parsed.data);
    } catch {
      // A file being written: next round.
    }
  }
  let settings: { autoArchive?: unknown; autoArchiveMinutes?: unknown } = {};
  try {
    settings = JSON.parse(readFileSync(join(pluginHome(), "conversation-agents.json"), "utf8"));
  } catch {
    settings = {};
  }
  const minutes = typeof settings.autoArchiveMinutes === "number" && settings.autoArchiveMinutes > 0 ? settings.autoArchiveMinutes : 30;
  return { threads, settings: { autoSettle: settings.autoArchive !== false, idleMinutes: minutes } };
}

export function directorHostHandlers(): HostHandlersFor<typeof directorHostMethods> {
  return {
    director_overview: async ({ extraRepositories }, context) =>
      withRoleEfforts(await runDirectorBridge<DirectorOverview>(context, "overview", extraRepositories ? { extraRepositories } : {}, context.signal)),
    director_role_effort: ({ role, effort }, context) => setRoleEffort(context, role, effort),
    director_history: ({ limit }, context) => runDirectorBridge<DirectorHistory>(context, "history", limit ? { limit } : {}, context.signal),
    director_history_get: ({ kind, id, field }, context) =>
      runDirectorBridge<Record<string, unknown>>(context, "history_get", { kind, id, ...(field ? { field } : {}) }, context.signal),
    director_conversations: (_input, context) => runDirectorBridge<{ conversations: DirectorConversation[] }>(context, "conversations", {}, context.signal),
    director_tell: ({ text }, context) => runDirectorBridge<{ accepted: boolean; operationId: string | null; message: string }>(context, "tell", { text }, context.signal),
    director_chat_provider: ({ kind }) => {
      try {
        const settings = JSON.parse(readFileSync(join(pluginHome(), "conversation-agents.json"), "utf8")) as Record<string, { provider?: unknown } | undefined>;
        const value = settings[kind]?.provider;
        return { provider: typeof value === "string" && value !== "" ? value : "default" };
      } catch {
        return { provider: "default" };
      }
    },
    chat_thread_states: () => chatThreadStates(),
    director_default_agent: ({ cwd }, context) => runDirectorBridge<DefaultAgent>(context, "default_agent", { cwd }, context.signal),
    director_answer: async ({ repositoryDirectory, goalId, questionId, answer }, context) => {
      // Only repositories TAKT's director knows as managers (or their goals) are answered here.
      const overview = await runDirectorBridge<DirectorOverview>(context, "overview", {}, context.signal);
      const known = overview.managers.some((manager) => manager.repositoryDirectories.includes(repositoryDirectory));
      if (!known) return { ok: false, message: tr("このリポジトリは TAKT のマネージャー一覧にありません", "This repository is not in TAKT's manager list") };
      const result = await callTakt(repositoryDirectory, "takt_answer_goal_question", { goalId, questionId, answer }, context.signal);
      return { ok: result.ok, message: result.ok ? tr("回答しました", "Answered") : result.text || tr("回答できませんでした", "Could not answer") };
    },
  };
}

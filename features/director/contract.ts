// director: TAKT's director and managers on the page — the managers it knows,
// their goals, questions waiting for a person (across every repository),
// delegations and notifications, and requests sent to the director.
//
// Reads use the installed TAKT's functions in a child process (bridge.ts).
// Changes TAKT reserves for a person's instruction to the director (prepare or
// remove a manager, who answers a goal's questions) are sent to the director as
// a message, exactly as typed in its TUI; answers to questions go through
// takt-mcp like the Manager tab's.
import { z } from "zod";

const goalSchema = z.object({
  id: z.string(),
  objective: z.string(),
  status: z.string(),
  executionStatus: z.string().nullable(),
  creationOrigin: z.string(),
  questionRoute: z.string(),
  updatedAt: z.string().nullable(),
  repositoryDirectory: z.string(),
  pendingForHuman: z.number(),
  pendingForDirector: z.number(),
  createdAt: z.string().nullable().default(null),
  /** The goal's tasks in .takt/tasks.yaml. */
  work: z
    .object({
      running: z.number(),
      pending: z.number(),
      failed: z.number(),
      completed: z.number(),
      runningTask: z.object({ name: z.string(), startedAt: z.string().nullable(), workflow: z.string().nullable() }).nullable(),
      /** The latest task failed and nothing runs or waits after it. */
      failedTask: z.object({ name: z.string(), status: z.string(), at: z.string().nullable() }).nullable(),
      /** TAKT waits for a person to merge the goal's PR. */
      awaitingMerge: z.boolean(),
      lastTaskAt: z.string().nullable(),
    })
    .default({ running: 0, pending: 0, failed: 0, completed: 0, runningTask: null, failedTask: null, awaitingMerge: false, lastTaskAt: null }),
});
export type DirectorGoal = z.infer<typeof goalSchema>;

const inquirySchema = z.object({
  goalId: z.string().nullable(),
  repositoryDirectory: z.string().nullable(),
  objective: z.string().nullable(),
  questionId: z.string(),
  kind: z.string(),
  questionType: z.string().nullable(),
  body: z.string(),
  options: z.array(z.string()),
  recommendation: z.string().nullable(),
  createdAt: z.string().nullable(),
});
export type DirectorInquiry = z.infer<typeof inquirySchema>;

const managerSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  repositoryDirectories: z.array(z.string()),
  goals: z.array(goalSchema),
  inquiries: z.array(inquirySchema),
  errors: z.array(z.string()),
});
export type DirectorManager = z.infer<typeof managerSchema>;

/**
 * The role's reasoning effort (lib/role-effort.mjs). The bridge reports what
 * TAKT resolves; the host adds what the plugin set and what can be chosen.
 */
const roleEffort = z.object({
  /** What TAKT uses now, with the chat's override applied (null: the provider's own default). */
  current: z.string().nullable(),
  /** What runtime.yaml alone gives the role. */
  runtimeProvider: z.string().nullable(),
  runtimeModel: z.string().nullable(),
  /** The chat runs another provider than runtime.yaml gives: TAKT drops runtime.yaml's options (the effort). */
  dropped: z.boolean(),
  error: z.string().nullable(),
  /** The plugin's own profile (podium-<role>) is in the role's runtime.yaml. */
  owned: z.boolean().default(false),
  /** The effort the plugin set for the provider below, null when none. */
  configured: z.string().nullable().default(null),
  /** The provider a choice is saved for (the chat's choice, else runtime.yaml's), and its values. */
  provider: z.string().nullable().default(null),
  choices: z.array(z.string()).default([]),
  /** The runtime.yaml a choice is written to. */
  layer: z.string().nullable().default(null),
});
export type RoleEffort = z.infer<typeof roleEffort>;

const providerCheck = z.object({
  chat: z.string().nullable(),
  effective: z.string().nullable(),
  /** TAKT can run this role on the provider. */
  ok: z.boolean(),
  /** Its managed SDK is installed (or it has none). */
  installed: z.boolean().default(true),
  choices: z.array(z.string()),
  effort: roleEffort.optional(),
});

const roleEffortInput = {
  role: z.enum(["director", "manager"]),
  /** null: back to runtime.yaml's own setting (the plugin's profile is removed). */
  effort: z.string().min(1).max(40).nullable(),
};
const roleEffortResult = z.object({ ok: z.boolean(), message: z.string(), file: z.string().nullable(), backup: z.string().nullable() });
/** A provider's managed SDK (~/.takt/<managed>/): state "unmanaged" when it has none. */
const sdkState = z.object({ managed: z.string().nullable(), state: z.enum(["ready", "stale", "missing", "unmanaged"]), sizeMb: z.number().nullable() });
export type ProviderSdkState = z.infer<typeof sdkState>;
export const directorOverviewSchema = z.object({
  managers: z.array(managerSchema),
  errors: z.array(z.string()),
  providers: z.object({
    configured: z.string().nullable(),
    /** TAKT's directory (the daemon's), where runtime.yaml lives. */
    configDirectory: z.string().nullable().default(null),
    director: providerCheck,
    manager: providerCheck,
    sdk: z.record(z.string(), sdkState).default({}),
  }),
});
export type DirectorOverview = z.infer<typeof directorOverviewSchema>;

const historyList = z.record(z.string(), z.unknown());
export const directorHistorySchema = z.object({ delegations: historyList, notifications: historyList });
export type DirectorHistory = z.infer<typeof directorHistorySchema>;

export const conversationSchema = z.object({
  id: z.string(),
  kind: z.enum(["director", "manager"]),
  lastAt: z.string().nullable(),
  lastText: z.string(),
  /** you: your message; agent: the reply; system: an event turn without text. */
  lastFrom: z.enum(["you", "agent", "system"]).nullable(),
  turns: z.number(),
  running: z.boolean(),
  /** A goal proposal waits for you in this conversation. */
  proposal: z.boolean(),
  /** What started the latest turn: your message, or a background event (a run, a watcher, the director). */
  trigger: z.enum(["you", "event"]).nullable(),
});
export type DirectorConversation = z.infer<typeof conversationSchema>;

/** What a director / manager chat thread talks to (written by the chat agent to <home>/chat-threads/<thread>.json). */
export const chatThreadStateSchema = z.object({
  threadId: z.string(),
  mode: z.enum(["director", "manager"]),
  conversationId: z.string().nullable().default(null),
  managerKey: z.string().nullable().default(null),
  label: z.string().nullable().default(null),
  /** /keep: never settle this thread by itself. */
  keep: z.boolean().default(false),
  updatedAt: z.string().nullable().default(null),
});
export type ChatThreadState = z.infer<typeof chatThreadStateSchema>;
const chatThreadStates = z.object({
  threads: z.array(chatThreadStateSchema),
  /** conversation-agents.json: settle idle threads ("autoArchive"), and after how long ("autoArchiveMinutes"). */
  settings: z.object({ autoSettle: z.boolean(), idleMinutes: z.number() }),
});

/**
 * Where a TAKT conversation's work stands, for a thread row, the sidebar and settling:
 * working (a turn or a goal's task runs or waits to run), waiting (a question, a
 * proposal or a PR merge waits for you), failed (a goal's latest task failed),
 * done (the goals since the thread started are finished), idle.
 */
export const workStateSchema = z.object({
  state: z.enum(["working", "waiting", "failed", "done", "idle"]),
  /** Since when (ISO), for its age. */
  since: z.string().nullable(),
  /** Waiting turns warning after an hour and critical after a day; failed is critical. */
  tone: z.enum(["none", "info", "warning", "critical", "success"]),
  label: z.string(),
  detail: z.string().nullable(),
  /** The conversation's latest activity (ISO). */
  lastAt: z.string().nullable(),
  /** Something runs (a turn, or a goal's task) whatever the state shows: waiting for you does not stop the work. */
  busy: z.boolean().default(false),
});
export type WorkState = z.infer<typeof workStateSchema>;

export const defaultAgentSchema = z.object({
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** reasoning effort / thinking level of the profile. */
  effort: z.string().nullable(),
  source: z.enum(["runtime", "config", "error"]),
  error: z.string().nullable(),
});
export type DefaultAgent = z.infer<typeof defaultAgentSchema>;

const tellResult = z.object({ accepted: z.boolean(), operationId: z.string().nullable(), message: z.string() });
const answerInput = {
  repositoryDirectory: z.string().min(1),
  goalId: z.string().min(1),
  questionId: z.string().min(1),
  answer: z.object({ text: z.string(), report: z.enum(["completed", "unable"]).optional() }).strict(),
};
const historyGetInput = { kind: z.enum(["delegation", "notification"]), id: z.string().min(1), field: z.enum(["request", "reply"]).optional() };

const cwd = z.string().min(1);
export const directorHostMethods = {
  director_overview: {
    input: z.object({ cwd, extraRepositories: z.array(z.string()).optional() }).strict(),
    output: directorOverviewSchema,
    experimental_retryable: true,
  },
  director_history: { input: z.object({ cwd, limit: z.number().int().min(1).max(50).optional() }).strict(), output: directorHistorySchema, experimental_retryable: true },
  director_history_get: { input: z.object({ cwd, ...historyGetInput }).strict(), output: z.record(z.string(), z.unknown()) },
  director_tell: { input: z.object({ cwd, text: z.string().min(1).max(32_000) }).strict(), output: tellResult },
  director_conversations: { input: z.object({ cwd }).strict(), output: z.object({ conversations: z.array(conversationSchema) }), experimental_retryable: true },
  director_answer: { input: z.object({ cwd, ...answerInput }).strict(), output: z.object({ ok: z.boolean(), message: z.string() }) },
  /** The provider the director / manager chat last chose (conversation-agents.json), "default" when none. */
  director_chat_provider: {
    input: z.object({ cwd, kind: z.enum(["director", "manager"]) }).strict(),
    output: z.object({ provider: z.string() }),
    experimental_retryable: true,
  },
  chat_thread_states: { input: z.object({ cwd }).strict(), output: chatThreadStates, experimental_retryable: true },
  /** The project's default agent (runtime.yaml provider.defaults; config.yaml otherwise). */
  director_default_agent: { input: z.object({ cwd }).strict(), output: defaultAgentSchema, experimental_retryable: true },
  /** Set or clear the director's / manager's reasoning effort (runtime.yaml, lib/role-effort.mjs). */
  director_role_effort: { input: z.object({ cwd, ...roleEffortInput }).strict(), output: roleEffortResult },
};

const projectId = z.string().min(1);
export const directorRpcMethods = {
  director_overview: { input: z.object({ projectId }).strict(), output: directorOverviewSchema },
  director_history: { input: z.object({ projectId, limit: z.number().int().min(1).max(50).optional() }).strict(), output: directorHistorySchema },
  director_history_get: { input: z.object({ projectId, ...historyGetInput }).strict(), output: z.record(z.string(), z.unknown()) },
  director_tell: { input: z.object({ projectId, text: z.string().min(1).max(32_000) }).strict(), output: tellResult },
  director_conversations: { input: z.object({ projectId }).strict(), output: z.object({ conversations: z.array(conversationSchema) }) },
  director_answer: { input: z.object({ projectId, ...answerInput }).strict(), output: z.object({ ok: z.boolean(), message: z.string() }) },
  director_role_effort: { input: z.object({ projectId, ...roleEffortInput }).strict(), output: roleEffortResult },
  /** Questions waiting for a person across every manager (for the sidebar badge); cached briefly. */
  director_inbox_count: { input: z.object({ /** Only this computer's own part, without other computers' (what one computer asks another). */ localOnly: z.boolean().optional() }).strict(), output: z.object({ count: z.number(), available: z.boolean() }) },
  /**
   * Archived (hidden) items of the TAKT page, kept in the plugin's storage only:
   * scope "tasks:<projectId>" holds task names, "projects" holds project ids.
   * TAKT's own data is not touched (deleting tasks goes through takt_cleanup_tasks).
   */
  archive_get: { input: z.object({ scope: z.string().min(1).max(200) }).strict(), output: z.object({ ids: z.array(z.string()) }) },
  archive_set: {
    input: z.object({ scope: z.string().min(1).max(200), ids: z.array(z.string().min(1)).min(1).max(500), archived: z.boolean() }).strict(),
    output: z.object({ ids: z.array(z.string()) }),
  },
  /** Who 「AIで直す」 would send: the project's default agent, as a bb provider (null: bb's default agent, when this bb does not have it). */
  fix_agent: { input: z.object({ projectId, cwd: z.string().min(1).optional() }).strict(), output: z.object({ providerId: z.string().nullable(), label: z.string() }) },
  /**
   * 「AIで直す」: open an ordinary bb thread in the project with its default agent
   * (runtime.yaml provider.defaults), given the problem to investigate and fix.
   */
  fix_with_ai: {
    input: z
      .object({
        projectId,
        cwd: z.string().min(1).optional(),
        title: z.string().min(1).max(200),
        problem: z.string().min(1).max(20_000),
      })
      .strict(),
    output: z.object({ threadId: z.string(), agent: z.string() }),
  },
  /** Conversations working and goals failed on the first project's machine (the TAKT Director nav badge). */
  work_summary: { input: z.object({ /** Only this computer's own part, without other computers' (what one computer asks another). */ localOnly: z.boolean().optional() }).strict(), output: z.object({ working: z.number(), failed: z.number() }) },
  /** The work state of each conversation on the project's machine (the sidebar). */
  director_work: { input: z.object({ projectId }).strict(), output: z.object({ conversations: z.record(z.string(), workStateSchema) }) },
  /** The work state of director / manager chat threads (thread rows); threads without one are left out. */
  chat_thread_work: {
    input: z.object({ threads: z.array(z.object({ id: z.string().min(1), projectId: z.string().min(1) })).max(400) }).strict(),
    output: z.object({ threads: z.record(z.string(), workStateSchema) }),
  },
};

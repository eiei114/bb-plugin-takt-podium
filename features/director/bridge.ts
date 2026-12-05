// A child node process that reads TAKT's director state with the installed
// TAKT's own functions, and sends a message to the director conversation.
//
//   overview  managers (listDirectorManagers), their goals (GoalStore), pending
//             questions for a person (listPendingInquiries), and whether the
//             director / manager can run on the configured provider
//   history   DirectorHistory: delegations to managers and director notifications
//   history_get  one record's text
//   tell      a message to the director over daemon IPC (as the TUI sends it);
//             returns once the daemon accepted it — the director answers in its
//             conversation (the TAKT Director chat, the TUI or Slack)
//
// TAKT internals, experimental in TAKT: when an import fails the caller reports
// the director as unavailable. DIRECTOR_SOURCE is plain JavaScript in
// String.raw: keep backticks and dollar-brace out of it.
import { findTaktRoot, runCommand, type HostContext } from "../../lib/host-lib.js";
import { parseBridgeOutput } from "../tasks/bridge.js";
import { lang, tr } from "../../lib/lang.js";

export const DIRECTOR_SOURCE = String.raw`
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const MARK = "@@BB_RESULT@@ ";
const input = JSON.parse(process.env.BB_TAKT_INPUT || "{}");
const tr = (ja, en) => (input.uiLang === "ja" ? ja : en);
const root = process.env.BB_TAKT_ROOT;
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);

function emit(value, code) {
  process.stdout.write("\n" + MARK + JSON.stringify(value) + "\n", () => process.exit(code));
}
function message(error) {
  return error instanceof Error ? error.message : String(error);
}

const DIRECTOR_PROVIDERS = ["claude", "opencode"];
const MANAGER_PROVIDERS = ["claude", "codex", "opencode"];

function chatSettings(mode) {
  const home = process.env.BB_PLUGIN_TAKT_HOME || path.join(os.homedir(), ".bb-plugin-takt");
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(home, "conversation-agents.json"), "utf8"));
    return settings[mode] || {};
  } catch (error) {
    return {};
  }
}
function chatProvider(mode) {
  const value = chatSettings(mode).provider;
  return typeof value === "string" && value !== "default" ? value : null;
}
// The model the chat chose for that provider (/model), as the chat passes it.
function chatModel(mode, provider) {
  const models = chatSettings(mode).models || {};
  const value = provider ? models[provider] : null;
  return typeof value === "string" && value !== "" ? value : null;
}

async function context() {
  const paths = await load("infra/config/paths.js");
  const endpoint = await load("infra/daemon/ipcEndpoint.js");
  const configDirectory = await endpoint.resolveDaemonConfigDirectory(paths.getGlobalConfigDir());
  return { configDirectory };
}

// The effort in TAKT's resolved provider options (claude.effort, codex.reasoningEffort, pi.thinkingLevel…).
function effortOf(providerOptions) {
  if (!providerOptions || typeof providerOptions !== "object") return null;
  for (const key of Object.keys(providerOptions)) {
    const value = providerOptions[key];
    if (!value || typeof value !== "object") continue;
    const effort = value.effort || value.reasoningEffort || value.thinkingLevel;
    if (typeof effort === "string" && effort !== "") return effort;
  }
  return null;
}

// What the role's assistant seat resolves to from a directory, with an optional
// override: { provider, model, effort, error }.
async function resolveRole(directory, overrides) {
  const assistant = await load("features/interactive/assistantConfig.js");
  try {
    const resolved = assistant.resolveAssistantProviderModel(directory, overrides);
    return { provider: resolved.provider || null, model: resolved.model || null, effort: effortOf(resolved.providerOptions), error: null };
  } catch (error) {
    return { provider: null, model: null, effort: null, error: message(error) };
  }
}

// The override the chat sends (lib/role-effort.mjs chatOverride): a provider
// runtime.yaml already gives the role is not sent, since TAKT would drop that
// profile's options (the effort); a different model for it still is.
function overrideFor(mode, runtime) {
  const provider = chatProvider(mode);
  if (!provider) return undefined;
  const model = chatModel(mode, provider);
  if (runtime && runtime.provider === provider) return model && model !== runtime.model ? { model: model } : undefined;
  return model ? { provider: provider, model: model } : { provider: provider };
}

async function providerStatus(configDirectory) {
  const providers = await load("infra/providers/index.js");
  // The director resolves from TAKT's own directory (so ~/.takt/.takt/runtime.yaml
  // applies to it alone); a manager from its repository, shown here with the
  // global files only (resolved from a directory without .takt/).
  const directorRuntime = await resolveRole(configDirectory);
  const managerRuntime = await resolveRole(os.tmpdir());
  const directorOverride = overrideFor("director", directorRuntime);
  const managerOverride = overrideFor("manager", managerRuntime);
  const directorUsed = directorOverride ? await resolveRole(configDirectory, directorOverride) : directorRuntime;
  const managerUsed = managerOverride ? await resolveRole(os.tmpdir(), managerOverride) : managerRuntime;
  const effortInfo = (runtime, override, used) => ({
    runtimeProvider: runtime.provider,
    runtimeModel: runtime.model,
    current: used.effort,
    // The chat runs another provider than runtime.yaml gives: TAKT drops the profile's options.
    dropped: Boolean(override && override.provider),
    error: used.error || runtime.error,
  });
  const configured = directorRuntime.provider;
  const managerConfigured = managerRuntime.provider;
  const check = (name, mode) => {
    if (!name) return false;
    try {
      const p = providers.getProvider(name);
      return mode === "director"
        ? p.supportsStrictToolAllowlist === true && Boolean(p.supportedMcpTransports && p.supportedMcpTransports.has("http"))
        : p.supportsStructuredOutput === true && Boolean(p.supportedMcpTransports && p.supportedMcpTransports.has("stdio"));
    } catch (error) {
      return false;
    }
  };
  const directorChat = chatProvider("director");
  const managerChat = chatProvider("manager");
  const names = [];
  for (const name of DIRECTOR_PROVIDERS.concat(MANAGER_PROVIDERS, [directorChat || configured, managerChat || managerConfigured])) {
    if (name && names.indexOf(name) < 0) names.push(name);
  }
  const sdk = await sdkStates(names);
  const installed = (name) => Boolean(name) && (!sdk[name] || sdk[name].state !== "missing");
  return {
    configured: configured,
    configDirectory: configDirectory,
    director: { chat: directorChat, effective: directorChat || configured, ok: check(directorChat || configured, "director"), installed: installed(directorChat || configured), choices: DIRECTOR_PROVIDERS, effort: effortInfo(directorRuntime, directorOverride, directorUsed) },
    manager: { chat: managerChat, effective: managerChat || managerConfigured, ok: check(managerChat || managerConfigured, "manager"), installed: installed(managerChat || managerConfigured), choices: MANAGER_PROVIDERS, effort: effortInfo(managerRuntime, managerOverride, managerUsed) },
    sdk: sdk,
  };
}

// After the page wrote a role's effort: what TAKT resolves for it now. Throws
// when TAKT cannot resolve it any more (the caller puts the old file back).
async function roleCheck() {
  const { configDirectory } = await context();
  const mode = input.role === "director" ? "director" : "manager";
  const directory = mode === "director" ? configDirectory : os.tmpdir();
  const runtime = await resolveRole(directory);
  if (runtime.error) throw new Error(runtime.error);
  const override = overrideFor(mode, runtime);
  const used = override ? await resolveRole(directory, override) : runtime;
  if (used.error) throw new Error(used.error);
  return { configDirectory: configDirectory, provider: used.provider, model: used.model, effort: used.effort, dropped: Boolean(override && override.provider) };
}

// Whether each provider's managed SDK (~/.takt/<sdk>/, what takt install puts
// there) is installed: TAKT runs a provider only with its SDK. Providers
// without a managed SDK (mock, ...) are "unmanaged".
async function sdkStates(names) {
  const result = {};
  let definitions = null;
  let loader = null;
  try {
    definitions = await load("infra/managed-providers/definitions.js");
    loader = await load("infra/managed-providers/loader.js");
  } catch (error) {
    return result;
  }
  const sizes = definitions.MANAGED_PROVIDER_SIZE_MB || {};
  for (const name of names) {
    const managed = typeof definitions.managedProviderFor === "function" ? definitions.managedProviderFor(name) || null : null;
    if (!managed) {
      result[name] = { managed: null, state: "unmanaged", sizeMb: null };
      continue;
    }
    let state = "missing";
    try {
      state = (await loader.inspectProviderInstallation(managed)).state || "missing";
    } catch (error) {
      state = "missing";
    }
    result[name] = { managed: managed, state: state, sizeMb: typeof sizes[managed] === "number" ? sizes[managed] : null };
  }
  return result;
}

// The repository's tasks (.takt/tasks.yaml), to tell whether a goal's work is
// running, waiting, failed or done.
function readTasks(repositoryDirectory) {
  try {
    const file = path.join(repositoryDirectory, ".takt", "tasks.yaml");
    if (!fs.existsSync(file)) return [];
    const yaml = createRequire(path.join(root, "package.json"))("yaml");
    const doc = yaml.parse(fs.readFileSync(file, "utf8"));
    return doc && Array.isArray(doc.tasks) ? doc.tasks : [];
  } catch (error) {
    return [];
  }
}
const FAILED_TASK = ["failed", "exceeded", "pr_failed"];
function taskAt(task) {
  return task.completed_at || task.started_at || task.created_at || null;
}
function goalWork(goal, tasks) {
  const own = tasks.filter((task) => task.goal_id === goal.id);
  const count = (status) => own.filter((task) => task.status === status).length;
  const open = own.filter((task) => task.status === "running" || task.status === "pending");
  const last = own.length > 0 ? own[own.length - 1] : null;
  const failed = open.length === 0 && last && FAILED_TASK.indexOf(last.status) >= 0 ? last : null;
  const running = own.filter((task) => task.status === "running")[0] || null;
  const mergeTasks = own.filter((task) => task.merge_task === true);
  const lastMerge = mergeTasks.length > 0 ? mergeTasks[mergeTasks.length - 1].status : null;
  const awaitingMerge = goal.status === "awaiting_merge"
    && !mergeTasks.some((task) => task.status === "pending" || task.status === "running")
    && FAILED_TASK.indexOf(lastMerge) < 0;
  let lastTaskAt = null;
  for (const task of own) {
    const at = taskAt(task);
    if (at && (!lastTaskAt || String(at) > lastTaskAt)) lastTaskAt = String(at);
  }
  return {
    running: count("running"),
    pending: count("pending"),
    failed: own.filter((task) => FAILED_TASK.indexOf(task.status) >= 0).length,
    completed: count("completed"),
    runningTask: running ? { name: String(running.name || ""), startedAt: running.started_at ? String(running.started_at) : null, workflow: running.workflow ? String(running.workflow) : null } : null,
    failedTask: failed ? { name: String(failed.name || ""), status: String(failed.status), at: taskAt(failed) ? String(taskAt(failed)) : null } : null,
    awaitingMerge: awaitingMerge,
    lastTaskAt: lastTaskAt,
  };
}

function goalSummary(goal, repositoryDirectory, tasks) {
  const questions = Array.isArray(goal.questions) ? goal.questions : [];
  return {
    createdAt: goal.createdAt || null,
    work: goalWork(goal, tasks || []),
    id: goal.id,
    objective: goal.objective,
    status: goal.status,
    executionStatus: goal.executionStatus || null,
    creationOrigin: goal.creationOrigin || "manager",
    questionRoute: goal.questionRoute || "human",
    updatedAt: goal.updatedAt || null,
    repositoryDirectory: repositoryDirectory,
    pendingForHuman: questions.filter((q) => q.status === "pending" && q.recipient === "human").length,
    pendingForDirector: questions.filter((q) => q.status === "pending" && q.recipient === "director").length,
  };
}

function inquirySummary(entry) {
  const q = entry.question || {};
  return {
    goalId: entry.goalId,
    repositoryDirectory: entry.repositoryDirectory || null,
    objective: entry.objective || null,
    questionId: q.id,
    kind: entry.kind || q.kind || "question",
    questionType: q.questionType || null,
    body: q.body || entry.summary || "",
    options: Array.isArray(q.options) ? q.options : [],
    recommendation: q.recommendation || null,
    createdAt: q.createdAt || null,
  };
}

async function overview() {
  const { configDirectory } = await context();
  const managersModule = await load("features/director/managers.js");
  const identity = await load("infra/conversations/identity.js");
  const storeModule = await load("infra/goals/store.js");
  const inquiriesModule = await load("infra/goals/pending-inquiries.js");
  const listed = await managersModule.listDirectorManagers(configDirectory);
  const assignments = listed.managers.slice();
  // Repositories bb knows that are not (yet) managers can still hold goals.
  const covered = new Set(assignments.flatMap((assignment) => assignment.repositoryDirectories));
  for (const repositoryDirectory of Array.isArray(input.extraRepositories) ? input.extraRepositories : []) {
    let real = repositoryDirectory;
    try {
      real = fs.realpathSync(repositoryDirectory);
    } catch (error) {
      continue;
    }
    if (covered.has(real) || covered.has(repositoryDirectory)) continue;
    if (!fs.existsSync(path.join(real, ".takt"))) continue;
    covered.add(real);
    assignments.push({ kind: "repository", repositoryDirectory: real, repositoryDirectories: [real], extra: true });
  }
  const managers = [];
  for (const assignment of assignments) {
    const goals = [];
    const errors = [];
    for (const repositoryDirectory of assignment.repositoryDirectories) {
      try {
        const tasks = readTasks(repositoryDirectory);
        const result = await new storeModule.GoalStore(repositoryDirectory).list((goal) => goalSummary(goal, repositoryDirectory, tasks));
        goals.push(...result.goals);
        for (const entry of result.errors) errors.push(repositoryDirectory + ": " + (entry.reason || entry.message || entry.goalId || "unreadable goal"));
      } catch (error) {
        errors.push(repositoryDirectory + ": " + message(error));
      }
    }
    let inquiries = [];
    try {
      const pending = await inquiriesModule.listPendingInquiries(configDirectory, assignment);
      inquiries = pending.inquiries.map(inquirySummary);
    } catch (error) {
      errors.push(message(error));
    }
    if (assignment.extra && goals.length === 0 && inquiries.length === 0) continue;
    managers.push({
      id: assignment.extra ? "unmanaged:" + assignment.repositoryDirectory : identity.conversationId(assignment),
      kind: assignment.kind,
      name: assignment.kind === "workspace" ? assignment.name : path.basename(assignment.repositoryDirectories[0] || ""),
      repositoryDirectories: assignment.repositoryDirectories,
      goals: goals.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))),
      inquiries: inquiries,
      errors: errors,
    });
  }
  return {
    managers: managers,
    errors: listed.errors.map((entry) => entry.repositoryDirectory + ": " + entry.reason),
    providers: await providerStatus(configDirectory),
  };
}

async function history() {
  const { configDirectory } = await context();
  // TAKT's stores create their folders when constructed: with no director
  // history yet, answer empty instead of leaving folders behind.
  if (!fs.existsSync(path.join(configDirectory, "daemon-events")) && !fs.existsSync(path.join(configDirectory, "director-notifications"))) {
    return { delegations: { delegations: [], totalCount: 0 }, notifications: { notifications: [], totalCount: 0 } };
  }
  const historyModule = await load("features/director/history.js");
  const store = new historyModule.DirectorHistory(configDirectory);
  const signal = new AbortController().signal;
  const delegations = await store.list({ kind: "delegations", limit: input.limit || 30 }, signal);
  const notifications = await store.list({ kind: "notifications", limit: input.limit || 30 }, signal);
  const parse = (result) => {
    const text = result && result.content && result.content[0] && result.content[0].text;
    try {
      return JSON.parse(text);
    } catch (error) {
      return result;
    }
  };
  return { delegations: parse(delegations), notifications: parse(notifications) };
}

async function historyGet() {
  const { configDirectory } = await context();
  const historyModule = await load("features/director/history.js");
  const store = new historyModule.DirectorHistory(configDirectory);
  const request = { kind: input.kind, id: input.id };
  if (input.field) request.field = input.field;
  const result = await store.get(request, new AbortController().signal);
  const text = result && result.content && result.content[0] && result.content[0].text;
  try {
    return JSON.parse(text);
  } catch (error) {
    return result;
  }
}

async function tell() {
  const { configDirectory } = await context();
  const status = await providerStatus(configDirectory);
  if (!status.director.ok) {
    return { accepted: false, operationId: null, message: tr("ディレクターは ", "The Director does not work with ") + (status.director.effective || tr("未設定のプロバイダ", "an unset provider")) + tr(" では動きません（Claude か OpenCode が必要）", " (Claude or OpenCode is required)") };
  }
  if (!status.director.installed) {
    const missing = status.sdk[status.director.effective] || {};
    return { accepted: false, operationId: null, message: tr(status.director.effective + " の SDK（" + (missing.managed || status.director.effective) + "）が入っていません。ディレクターのページの「インストール」から入れてください", "The " + status.director.effective + " SDK (" + (missing.managed || status.director.effective) + ") is not installed. Install it from \"Install\" on the Director page") };
  }
  const ipc = await load("features/manager/conversationIpcClient.js");
  const model = chatModel("director", status.director.chat);
  if (status.director.chat === "opencode" && !model) {
    return { accepted: false, operationId: null, message: tr("opencode はモデルの指定が必要です。ディレクターのチャットで /model provider/model を指定してください", "opencode needs a model. Specify one in the Director chat with /model provider/model") };
  }
  // As the chat sends it: overriding a provider runtime.yaml already gives would drop the director's effort.
  const overrides = overrideFor("director", await resolveRole(configDirectory));
  const client = new ipc.ConversationIpcClient({ kind: "daemon" }, overrides);
  try {
    await client.connect();
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const s = client.getSnapshot();
      if (s.connection === "connected" && s.readStatus === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const result = await client.submit({ kind: "message", text: input.text });
    if (result.kind === "error") return { accepted: false, operationId: null, message: result.message };
    return { accepted: true, operationId: result.operationId, message: tr("Director に送りました", "Sent to the Director") };
  } finally {
    client.close();
  }
}

// The override for a conversation, as its chat sends it (the director resolves
// from TAKT's directory, a repository's manager from the repository).
async function chatOverrides(mode, configDirectory, repositoryDirectory) {
  const directory = mode === "director" ? configDirectory : repositoryDirectory || os.tmpdir();
  return overrideFor(mode, await resolveRole(directory));
}

/** Goal proposals waiting in any director / manager conversation (read from disk: no daemon). */
async function proposals() {
  const { configDirectory } = await context();
  const storeModule = await load("infra/daemon/conversationStateStore.js");
  const summary = await load("features/manager/summaryDisplay.js");
  const config = await load("infra/config/index.js");
  let lang = "en";
  try {
    lang = config.resolveConfigValue(configDirectory, "language") === "ja" ? "ja" : "en";
  } catch (error) {
    lang = "en";
  }
  const store = new storeModule.ConversationStateStore(configDirectory);
  let names = [];
  try {
    names = fs.readdirSync(path.join(configDirectory, "conversations")).filter((name) => name.endsWith(".json"));
  } catch (error) {
    names = [];
  }
  const result = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    try {
      const read = await store.read(id);
      const pending = read && read.state && read.state.pending;
      if (!pending) continue;
      let text = "";
      try {
        text = summary.formatPendingSummary(pending, lang);
      } catch (error) {
        text = JSON.stringify(pending.summary, null, 2);
      }
      result.push({
        conversationId: id,
        assignment: read.state.assignment,
        revision: pending.revision,
        repositoryDirectory: pending.repositoryDirectory,
        objective: (pending.summary && pending.summary.objective) || "",
        text: text,
        director: read.state.assignment.kind === "daemon",
        updatedAt: (read.record && read.record.updatedAt) || null,
      });
    } catch (error) {
      // An unreadable conversation is skipped.
    }
  }
  return { proposals: result };
}

/** Register or dismiss a proposal over daemon IPC, as the TUI does, and wait for the result. */
async function decideProposal() {
  const ipc = await load("features/manager/conversationIpcClient.js");
  const assignment = input.assignment || {};
  const identity = assignment.kind === "daemon" ? { kind: "daemon" }
    : assignment.kind === "workspace" ? { kind: "workspace", workspaceId: assignment.workspaceId }
    : { kind: "repository", repositoryDirectory: assignment.repositoryDirectory };
  const { configDirectory } = await context();
  const overrides = await chatOverrides(identity.kind === "daemon" ? "director" : "manager", configDirectory, identity.repositoryDirectory);
  const client = new ipc.ConversationIpcClient(identity, overrides);
  try {
    await client.connect();
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const s = client.getSnapshot();
      if (s.connection === "connected" && s.readStatus === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const state = client.getSnapshot().state;
    if (!state || !state.pending || state.pending.revision !== input.revision) {
      return { ok: false, message: tr(tr("登録案が更新されたか、すでにありません。受信箱を再読み込みしてください", "The proposal was updated or no longer exists. Reload the Inbox"), "The proposal was updated or no longer exists. Reload the Inbox") };
    }
    let operationId = null;
    const submitted = await client.submit({ kind: input.approve ? "approve_summary" : "dismiss_summary", revision: input.revision, conversationId: state.conversationId }, (id) => {
      operationId = id;
    });
    if (submitted.kind === "error") return { ok: false, message: submitted.message };
    operationId = submitted.operationId;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const item = client.getSnapshot().items.find((entry) => entry.kind === "turn_result" && entry.operationId === operationId);
      if (item) {
        const result = item.result;
        if (result.kind === "error") return { ok: false, message: result.message };
        if (result.kind === "goal_registered") return { ok: true, message: tr("ゴールを登録しました: ", "Goal registered: ") + result.goal.objective };
        return { ok: true, message: result.message || (input.approve ? tr("登録しました", "Registered") : tr("取り下げました", "Withdrawn")) };
      }
      await client.refresh().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { ok: true, message: tr(tr("送りました（結果は会話で確認してください）", "Sent (check the conversation for the result)"), "Sent (check the conversation for the result)") };
  } finally {
    client.close();
  }
}

/**
 * Each director / manager conversation's latest exchange, read from TAKT's
 * saved files (conversation records and daemon events) — no daemon needed, and
 * nothing is created when TAKT has no conversations yet.
 */
async function conversations() {
  const { configDirectory } = await context();
  const conversationsDir = path.join(configDirectory, "conversations");
  if (!fs.existsSync(conversationsDir)) return { conversations: [] };
  const storeModule = await load("infra/daemon/conversationStateStore.js");
  const store = new storeModule.ConversationStateStore(configDirectory);
  let events = null;
  if (fs.existsSync(path.join(configDirectory, "daemon-events"))) {
    const eventModule = await load("infra/daemon/eventStore.js");
    events = new eventModule.FileEventStore(configDirectory);
  }
  const result = [];
  for (const name of fs.readdirSync(conversationsDir).filter((entry) => entry.endsWith(".json"))) {
    const id = name.slice(0, -5);
    let read = null;
    try {
      read = await store.read(id);
    } catch (error) {
      read = null;
    }
    if (!read) continue;
    const entry = {
      id: id,
      kind: read.state.assignment.kind === "daemon" ? "director" : "manager",
      lastAt: null,
      lastText: "",
      lastFrom: null,
      turns: 0,
      running: Boolean(read.record && read.record.running),
      proposal: Boolean(read.state.pending),
      trigger: null,
    };
    if (events) {
      try {
        const turns = await events.readTurns(id);
        entry.turns = turns.length;
        const paths = events.byConversation && events.byConversation.get(id);
        let latest = null;
        for (const file of paths ? Array.from(paths.values()) : []) {
          const record = await events.readStored(file);
          if (!record || !record.event) continue;
          const at = record.event.occurredAt || null;
          if (!latest || (at && (!latest.at || at > latest.at))) latest = { at: at, record: record };
        }
        if (latest) {
          const record = latest.record;
          const inner = record.event.event || {};
          const human = inner.kind === "human_command" && inner.command && inner.command.kind === "message" ? inner.command.text : null;
          const outcome = record.result ? record.result.outcome : null;
          let reply = null;
          if (outcome && outcome.kind === "completed") {
            const done = outcome.result || {};
            reply = done.kind === "goal_registered" ? tr("ゴールを登録しました: ", "Goal registered: ") + (done.goal && done.goal.objective) : done.message || null;
          } else if (outcome && (outcome.kind === "failed" || outcome.kind === "interrupted")) {
            reply = outcome.message || tr("中断しました", "Interrupted");
          }
          entry.lastAt = latest.at;
          entry.lastText = String(reply || human || "").replace(/\s+/g, " ").slice(0, 200);
          entry.lastFrom = reply ? "agent" : human ? "you" : "system";
          // A reply to your own message was read where you sent it; background turns (runs, watchers, the director) were not.
          entry.trigger = inner.kind === "human_command" ? "you" : "event";
        }
      } catch (error) {
        // No readable events for this conversation.
      }
    }
    result.push(entry);
  }
  return { conversations: result };
}

// The project's default agent in TAKT's runtime.yaml (provider.defaults), as
// the non-workflow agents use it; legacy config.yaml provider / model otherwise.
async function defaultAgent() {
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
  let resolved = null;
  try {
    const agents = await load("infra/config/runtime-provider/internal-agents.js");
    resolved = agents.resolveRuntimeNonWorkflowProvider(cwd) || null;
  } catch (error) {
    return { provider: null, model: null, effort: null, source: "error", error: message(error) };
  }
  if (!resolved) {
    try {
      const config = await load("infra/config/index.js");
      return { provider: config.resolveConfigValue(cwd, "provider") || null, model: config.resolveConfigValue(cwd, "model") || null, effort: null, source: "config", error: null };
    } catch (error) {
      return { provider: null, model: null, effort: null, source: "error", error: message(error) };
    }
  }
  const options = resolved.providerOptions || {};
  const effort = (options.codex && options.codex.reasoningEffort) || (options.pi && options.pi.thinkingLevel) || (options.claude && options.claude.effort) || null;
  return { provider: resolved.provider || null, model: resolved.model || null, effort: effort, source: "runtime", error: null };
}

async function run() {
  switch (input.op) {
    case "default_agent":
      return defaultAgent();
    case "conversations":
      return conversations();
    case "proposals":
      return proposals();
    case "decide_proposal":
      return decideProposal();
    case "overview":
      return overview();
    case "role_check":
      return roleCheck();
    case "history":
      return history();
    case "history_get":
      return historyGet();
    case "tell":
      return tell();
    default:
      throw new Error("unknown op " + input.op);
  }
}

run().then(
  (value) => emit(value, 0),
  (error) => emit({ __error: message(error) }, 1),
);
`;

export async function runDirectorBridge<T>(_context: HostContext, op: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const root = findTaktRoot();
  if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt was not found (check your PATH)"));
  const result = await runCommand("node", ["--input-type=module", "-e", DIRECTOR_SOURCE], {
    cwd: root,
    ...(signal ? { signal } : {}),
    env: { BB_TAKT_ROOT: root, BB_TAKT_INPUT: JSON.stringify({ ...input, op, uiLang: lang() }) },
    timeoutMs: 60_000,
  });
  const { value, rest } = parseBridgeOutput(result.output);
  if (value === null) {
    throw new Error(tr("TAKT のディレクターを読めませんでした（TAKT の更新で変わった可能性があります）", "Could not load the TAKT Director (it may have changed in a TAKT update)") + (rest ? `: ${rest.split("\n").slice(-3).join(" / ")}` : ""));
  }
  const error = (value as { __error?: unknown }).__error;
  if (typeof error === "string") throw new Error(error);
  return value as T;
}

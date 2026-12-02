// inbox (server side): gather every decision waiting on a person across bb's
// projects (per machine: questions and proposals are per TAKT daemon, the
// pre-run review per project), attach recommendations, and carry out the
// person's decision.
import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ProjectRef, ServerApi } from "../../lib/server-api.js";
import type { AdvisorState, AdvisorTask } from "../advisor/contract.js";
import type { DirectorConversation, DirectorHistory, DirectorInquiry, DirectorOverview } from "../director/contract.js";
import type { LiveSnapshot } from "../live/contract.js";
import type { InboxItem, InboxProposal, QuestionForAi, StoredRecommendation, inboxRpcMethods } from "./contract.js";
import { inboxBadgeEntries } from "./contract.js";
import { tr } from "../../lib/lang.js";

const LIST_TTL_MS = 8_000;
const COUNT_TTL_MS = 15_000;

/** Question types TAKT routes to a person on purpose: accepting needs a second press. */
const caution = (type: string): string | undefined =>
  ({
    permission: tr("権限の許可", "Granting permission"),
    irreversible: tr("取り消せない操作", "Irreversible action"),
    agreement: tr("合意内容の変更", "Change to an agreement"),
    humanFact: tr("あなたにしか分からない情報", "Information only you know"),
    humanTask: tr("あなたにしかできない作業", "Work only you can do"),
  })[type];

type Ref =
  | { type: "question"; hostId: string; repositoryDirectory: string; goalId: string; questionId: string; kind: string; recommendation: string | null; options: string[] }
  | { type: "proposal"; hostId: string; anchor: string; assignment: Record<string, unknown>; revision: number }
  | { type: "advice"; hostId: string; root: string; name: string; instruction: string | null; workflow: string | null; changes: boolean }
  | { type: "notice" };

interface Built {
  at: number;
  items: InboxItem[];
  refs: Map<string, Ref>;
  recommending: boolean;
  errors: string[];
}

const cache = new WeakMap<ServerApi, Built>();

function basename(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

function projectFor(projects: ProjectRef[], repository: string | null): ProjectRef | null {
  if (!repository) return null;
  return projects.find((project) => project.root === repository) ?? projects.find((project) => basename(project.root) === basename(repository)) ?? null;
}

function questionKey(inquiry: DirectorInquiry): string {
  return `${inquiry.repositoryDirectory}|${inquiry.goalId}|${inquiry.questionId}`;
}

function questionItem(hostId: string, inquiry: DirectorInquiry, projects: ProjectRef[], stored: StoredRecommendation | undefined, running: boolean): { item: InboxItem; ref: Ref } | null {
  if (!inquiry.goalId || !inquiry.repositoryDirectory) return null;
  if (inquiry.kind === "approval") return null;
  const id = `q|${hostId}|${questionKey(inquiry)}`;
  const project = projectFor(projects, inquiry.repositoryDirectory);
  const operation = inquiry.kind === "operation_request";
  const takt = inquiry.recommendation && (inquiry.options.length === 0 || inquiry.options.includes(inquiry.recommendation)) ? inquiry.recommendation : null;
  const ai = !takt && stored?.value ? stored : null;
  const recommendation = operation
    ? null
    : takt
      ? { value: takt, reason: tr("マネージャーのおすすめ", "Recommended by the manager"), source: "takt" as const, confidence: null }
      : ai
        ? { value: ai.value!, reason: ai.reason, source: "ai" as const, confidence: ai.confidence }
        : null;
  const cautionText = operation ? tr("作業の依頼（完了したら承認）", "Work request (approve when done)") : inquiry.questionType ? (caution(inquiry.questionType) ?? null) : null;
  const item: InboxItem = {
    id,
    kind: "question",
    severity: null,
    project: project?.name ?? basename(inquiry.repositoryDirectory),
    repositoryDirectory: inquiry.repositoryDirectory,
    context: inquiry.objective,
    title: operation ? tr("作業の依頼", "Work request") : tr("質問", "Question"),
    body: inquiry.body,
    createdAt: inquiry.createdAt,
    caution: cautionText ?? (ai?.confidence === "low" ? tr("AI の推測（確度が低い）", "AI guess (low confidence)") : null),
    options: inquiry.options,
    recommendation,
    recommending: !operation && !recommendation && running,
    recommendationNote: operation ? null : !recommendation && stored?.error ? stored.error : null,
    acceptLabel: operation ? tr("完了した", "Done") : tr("おすすめで回答", "Answer with recommendation"),
    rejectLabel: operation ? tr("できなかった", "Couldn't do it") : null,
    canWrite: !operation,
    projectId: project?.id ?? null,
    link: null,
  };
  return {
    item,
    ref: { type: "question", hostId, repositoryDirectory: inquiry.repositoryDirectory, goalId: inquiry.goalId, questionId: inquiry.questionId, kind: inquiry.kind, recommendation: recommendation?.value ?? null, options: inquiry.options },
  };
}

function proposalItem(hostId: string, anchor: ProjectRef, proposal: InboxProposal, projects: ProjectRef[]): { item: InboxItem; ref: Ref } {
  const project = projectFor(projects, proposal.repositoryDirectory);
  return {
    item: {
      id: `p|${hostId}|${proposal.conversationId}|${proposal.revision}`,
      kind: "proposal",
      severity: null,
      project: project?.name ?? basename(proposal.repositoryDirectory),
      repositoryDirectory: proposal.repositoryDirectory,
      context: proposal.director ? tr("ディレクターの登録案", "Director proposal") : tr("マネージャーの登録案", "Manager proposal"),
      title: proposal.objective || tr("ゴールの登録案", "Goal proposal"),
      body: proposal.text,
      createdAt: proposal.updatedAt,
      caution: null,
      options: [],
      recommendation: { value: tr("登録する", "Register"), reason: tr("登録すると、担当のマネージャーがこのゴールの作業を始めます。", "Once registered, the responsible manager starts working on this goal."), source: "takt", confidence: null },
      recommending: false,
      recommendationNote: null,
      acceptLabel: tr("登録する", "Register"),
      rejectLabel: tr("取り下げる", "Withdraw"),
      canWrite: false,
      projectId: project?.id ?? anchor.id,
      link: { kind: proposal.director ? "director" : "manager", projectId: project?.id ?? anchor.id, repositoryDirectory: proposal.repositoryDirectory },
    },
    ref: { type: "proposal", hostId, anchor: anchor.root, assignment: proposal.assignment, revision: proposal.revision },
  };
}

function adviceItem(project: ProjectRef, task: AdvisorTask, summary: string | null): { item: InboxItem; ref: Ref } | null {
  const advice = task.recommendation;
  if (!advice) return null;
  const workflow = advice.workflow !== null && advice.workflow !== task.original.workflow ? advice.workflow : null;
  const changes = Boolean(advice.instruction) || workflow !== null;
  const lines: string[] = [];
  if (workflow) lines.push(tr(`**ワークフロー:** ${task.original.workflow ?? "（既定）"} → ${workflow}${advice.workflowReason ? `（${advice.workflowReason}）` : ""}`, `**Workflow:** ${task.original.workflow ?? "(default)"} → ${workflow}${advice.workflowReason ? ` (${advice.workflowReason})` : ""}`));
  if (advice.concerns.length > 0) lines.push("", tr("**懸念**", "**Concerns**"), ...advice.concerns.map((concern) => `- ${concern}`));
  if (advice.split) lines.push("", tr(`**分割の提案:** ${advice.split.map((part) => part.title || part.instruction.slice(0, 30)).join(" / ")}（タスク画面から分割できます）`, `**Suggested split:** ${advice.split.map((part) => part.title || part.instruction.slice(0, 30)).join(" / ")} (you can split it from the Tasks screen)`));
  if (advice.instruction) lines.push("", tr("**書き直した指示書**", "**Rewritten instructions**"), "", advice.instruction);
  else lines.push("", tr("**今の指示**", "**Current instructions**"), "", task.original.instruction);
  return {
    item: {
      id: `a|${project.id}|${task.name}|${task.fingerprint}`,
      kind: "advice",
      severity: null,
      project: project.name,
      repositoryDirectory: project.root,
      context: summary ?? task.name,
      title: changes ? tr("実行前の推奨", "Pre-run recommendation") : tr("実行前の確認", "Pre-run check"),
      body: lines.join("\n"),
      createdAt: null,
      caution: null,
      options: [],
      recommendation: {
        value: changes ? (advice.instruction && workflow ? tr("指示とワークフローを適用", "Apply instructions and workflow") : advice.instruction ? tr("書き直した指示を適用", "Apply rewritten instructions") : tr(`ワークフローを ${workflow} に変更`, `Change workflow to ${workflow}`)) : tr("このまま実行", "Run as is"),
        reason: advice.concerns[0] ?? advice.workflowReason ?? "",
        source: "review",
        confidence: null,
      },
      recommending: false,
      recommendationNote: null,
      acceptLabel: changes ? tr("適用する", "Apply") : tr("確認済みにする", "Mark as checked"),
      rejectLabel: changes ? tr("このままにする", "Keep as is") : null,
      canWrite: false,
      projectId: project.id,
      link: { kind: "page", projectId: project.id, subPath: `${project.id}/tasks` },
    },
    ref: { type: "advice", hostId: project.hostId, root: project.root, name: task.name, instruction: advice.instruction, workflow, changes },
  };
}

// --- notices: what happened since you last looked ------------------------------------

const SINCE_KEY = "inbox:since";
const DISMISSED_KEY = "inbox:dismissed";
const DISMISS_KEEP_MS = 30 * 86_400_000;
const noticeTitle = (status: string): string | undefined =>
  ({
    completed: tr("タスクが完了しました", "Task completed"),
    failed: tr("タスクが失敗しました", "Task failed"),
    exceeded: tr("タスクがステップ上限に達しました", "Task reached the step limit"),
    pr_failed: tr("PR の作成に失敗しました", "Failed to create the PR"),
  })[status];

async function noticeState(api: ServerApi): Promise<{ since: string; dismissed: Record<string, string> }> {
  let since = await api.bb.storage.kv.get<string>(SINCE_KEY);
  if (!since) {
    // Notices start from the first time the inbox looks: old history does not flood it.
    since = new Date().toISOString();
    await api.bb.storage.kv.set(SINCE_KEY, since);
  }
  const dismissed = (await api.bb.storage.kv.get<Record<string, string>>(DISMISSED_KEY)) ?? {};
  return { since, dismissed };
}

export async function dismissNotice(api: ServerApi, id: string): Promise<void> {
  const dismissed = (await api.bb.storage.kv.get<Record<string, string>>(DISMISSED_KEY)) ?? {};
  const now = Date.now();
  dismissed[id] = new Date(now).toISOString();
  for (const [key, at] of Object.entries(dismissed)) if (now - Date.parse(at) > DISMISS_KEEP_MS) delete dismissed[key];
  await api.bb.storage.kv.set(DISMISSED_KEY, dismissed);
}

function notice(item: Omit<InboxItem, "kind" | "severity" | "caution" | "options" | "recommendation" | "recommending" | "recommendationNote" | "acceptLabel" | "rejectLabel" | "canWrite"> & { severity?: InboxItem["severity"] }): InboxItem {
  return { severity: null, ...item, kind: "notice", caution: null, options: [], recommendation: null, recommending: false, recommendationNote: null, acceptLabel: tr("確認した", "Got it"), rejectLabel: null, canWrite: false };
}

function taskNotices(project: ProjectRef, snapshot: LiveSnapshot, since: string): InboxItem[] {
  return snapshot.tasks
    .filter((task) => task.finishedAt && noticeTitle(task.status) && task.finishedAt >= since)
    .map((task) =>
      notice({
        id: `n|task|${project.id}|${task.name}|${task.finishedAt}`,
        project: project.name,
        repositoryDirectory: project.root,
        context: task.name,
        title: noticeTitle(task.status)!,
        severity: task.status === "completed" ? null : "error",
        body: `**${task.name}**${task.workflow ? tr(`（ワークフロー: ${task.workflow}）`, ` (workflow: ${task.workflow})`) : ""}`,
        createdAt: task.finishedAt,
        projectId: project.id,
        link: { kind: "page", projectId: project.id, subPath: `${project.id}/tasks` },
      }),
    );
}

function conversationNotices(anchor: ProjectRef, conversations: DirectorConversation[], overview: DirectorOverview | null, projects: ProjectRef[], since: string): InboxItem[] {
  const items: InboxItem[] = [];
  for (const conversation of conversations) {
    // Replies to your own messages were read in the chat; background results come here.
    if (conversation.lastFrom !== "agent" || conversation.trigger !== "event" || !conversation.lastAt || conversation.lastAt < since) continue;
    const manager = overview?.managers.find((candidate) => candidate.id === conversation.id) ?? null;
    if (conversation.kind === "manager" && !manager) continue;
    const repository = manager?.repositoryDirectories[0];
    const project = repository ? projectFor(projects, repository) : null;
    items.push(
      notice({
        id: `n|conv|${conversation.id}|${conversation.lastAt}`,
        project: manager ? manager.name : null,
        repositoryDirectory: repository ?? null,
        context: conversation.kind === "director" ? tr("ディレクター", "Director") : tr(`マネージャー（${manager!.name}）`, `Manager (${manager!.name})`),
        title: conversation.kind === "director" ? tr("ディレクターから連絡が届きました", "A message from the director") : tr("マネージャーから連絡が届きました", "A message from the manager"),
        body: conversation.lastText || tr("（本文なし）", "(no text)"),
        createdAt: conversation.lastAt,
        projectId: project?.id ?? anchor.id,
        link:
          conversation.kind === "director"
            ? { kind: "director", projectId: anchor.id }
            : { kind: "manager", projectId: project?.id ?? anchor.id, ...(repository ? { repositoryDirectory: repository } : {}), managerId: manager!.id, name: manager!.name },
      }),
    );
  }
  return items;
}

function directorNotices(anchor: ProjectRef, history: DirectorHistory | null, since: string): InboxItem[] {
  const list = ((history?.notifications as { notifications?: Array<Record<string, unknown>> } | undefined)?.notifications ?? []);
  return list
    .filter((entry) => typeof entry.recordedAt === "string" && entry.recordedAt >= since)
    .map((entry) =>
      notice({
        id: `n|dn|${String(entry.id)}`,
        project: null,
        repositoryDirectory: null,
        context: tr("ディレクター", "Director"),
        title: entry.managerResultOperationId ? tr("マネージャーへの依頼の結果", "Result of a request to the manager") : tr("ディレクターからの通知", "Notification from the director"),
        body: String(entry.preview ?? ""),
        createdAt: String(entry.recordedAt),
        projectId: anchor.id,
        link: { kind: "director", projectId: anchor.id },
      }),
    );
}

function openAdvice(state: AdvisorState): AdvisorTask[] {
  return (state.result?.tasks ?? []).filter((task) => task.status === "done" && !task.applied && !task.dismissed && !task.gone && !task.stale && task.recommendation !== null);
}

async function build(api: ServerApi, autoRecommend: boolean): Promise<Built> {
  const { host } = api;
  const projects = await api.listProjects();
  const byHost = new Map<string, ProjectRef[]>();
  for (const project of projects) byHost.set(project.hostId, [...(byHost.get(project.hostId) ?? []), project]);
  const items: InboxItem[] = [];
  const refs = new Map<string, Ref>();
  const errors: string[] = [];
  let recommending = false;

  const { since, dismissed } = await noticeState(api).catch(() => ({ since: new Date().toISOString(), dismissed: {} as Record<string, string> }));
  for (const [hostId, onHost] of byHost) {
    const anchor = onHost[0]!;
    const options = { hostId };
    const [snapshots, conversations, history] = await Promise.all([
      Promise.all(onHost.map((project) => host.call("live_snapshot", { cwd: project.root }, options).then((snapshot) => ({ project, snapshot }), () => null))),
      host.call("director_conversations", { cwd: anchor.root }, options).catch(() => ({ conversations: [] as DirectorConversation[] })),
      host.call("director_history", { cwd: anchor.root, limit: 30 }, options).catch(() => null as DirectorHistory | null),
    ]);
    const [overview, proposals, recommendations, advisors] = await Promise.all([
      host.call("director_overview", { cwd: anchor.root, extraRepositories: onHost.map((project) => project.root) }, options).catch((cause: unknown) => {
        errors.push(`${tr("質問", "Questions")}: ${cause instanceof Error ? cause.message : String(cause)}`);
        return null as DirectorOverview | null;
      }),
      host.call("inbox_proposals", { cwd: anchor.root }, options).catch(() => ({ proposals: [] as InboxProposal[] })),
      host.call("inbox_recommendations", { cwd: anchor.root }, options).catch(() => ({ recommendations: {} as Record<string, StoredRecommendation>, running: false })),
      Promise.all(onHost.map((project) => host.call("advisor_state", { cwd: project.root }, options).then((state) => ({ project, state }), () => null))),
    ]);

    for (const proposal of proposals.proposals) {
      const { item, ref } = proposalItem(hostId, anchor, proposal, projects);
      items.push(item);
      refs.set(item.id, ref);
    }

    const missing: QuestionForAi[] = [];
    for (const manager of overview?.managers ?? []) {
      for (const inquiry of manager.inquiries) {
        const key = inquiry.goalId && inquiry.repositoryDirectory ? questionKey(inquiry) : null;
        const stored = key ? recommendations.recommendations[key] : undefined;
        const built = questionItem(hostId, inquiry, projects, stored, recommendations.running);
        if (!built) continue;
        items.push(built.item);
        refs.set(built.item.id, built.ref);
        if (key && !built.item.recommendation && inquiry.kind !== "operation_request" && stored === undefined) {
          missing.push({ key, repositoryDirectory: inquiry.repositoryDirectory!, objective: inquiry.objective, kind: inquiry.kind, questionType: inquiry.questionType, body: inquiry.body, options: inquiry.options });
        }
      }
    }
    if (missing.length > 0 && autoRecommend && !recommendations.running) {
      try {
        const started = await host.call("inbox_recommend", { cwd: anchor.root, questions: missing.slice(0, 40) }, options);
        if (started.started) {
          recommending = true;
          for (const item of items) if (item.kind === "question" && !item.recommendation && missing.some((question) => item.id.endsWith(question.key))) item.recommending = true;
        }
      } catch (cause) {
        errors.push(`${tr("AI のおすすめ", "AI recommendations")}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    recommending ||= recommendations.running;

    for (const entry of advisors) {
      if (!entry) continue;
      for (const task of openAdvice(entry.state)) {
        const built = adviceItem(entry.project, task, null);
        if (!built) continue;
        items.push(built.item);
        refs.set(built.item.id, built.ref);
      }
    }

    const notices = [
      ...snapshots.flatMap((entry) => (entry ? taskNotices(entry.project, entry.snapshot, since) : [])),
      ...conversationNotices(anchor, conversations.conversations, overview, projects, since),
      ...directorNotices(anchor, history, since),
    ].filter((item) => !dismissed[item.id]);
    for (const item of notices) {
      items.push(item);
      refs.set(item.id, { type: "notice" });
    }
  }
  // Proposals first (they unblock work), then questions (oldest first), then the pre-run review.
  // Decisions first (proposals unblock work, then questions oldest first, then the review), notices newest first.
  const order = { proposal: 0, question: 1, advice: 2, notice: 3 } as const;
  items.sort((left, right) =>
    order[left.kind] - order[right.kind] ||
    (left.kind === "notice" ? String(right.createdAt ?? "").localeCompare(String(left.createdAt ?? "")) : String(left.createdAt ?? "").localeCompare(String(right.createdAt ?? ""))),
  );
  return { at: Date.now(), items, refs, recommending, errors };
}

/** Inbox builds in flight, per server instance and mode. */
const building = new WeakMap<ServerApi, Map<string, ReturnType<typeof build>>>();

export function inboxRpcHandlers(api: ServerApi): RpcHandlersFor<typeof inboxRpcMethods> {
  const { host } = api;
  // Bumped when TAKT state changes (an answer, a decision, a change in .takt): the
  // cached list is dropped, and a build that started before is not shared or kept.
  let generation = 0;
  api.onInvalidate(() => {
    generation += 1;
    cache.delete(api);
  });
  const fresh = async (autoRecommend: boolean, maxAgeMs = LIST_TTL_MS) => {
    const cached = cache.get(api);
    if (cached && Date.now() - cached.at < maxAgeMs && !(autoRecommend && !cached.recommending && cached.items.some((item) => item.kind === "question" && !item.recommendation && !item.recommendationNote))) return cached;
    // Concurrent reads (several windows, a poll and a reload) share one build.
    const key = `${autoRecommend ? "auto" : "plain"}:${generation}`;
    const running = building.get(api)?.get(key);
    if (running) return running;
    const startedIn = generation;
    const promise = build(api, autoRecommend).then(
      (built) => {
        if (startedIn === generation) cache.set(api, built);
        return built;
      },
    );
    const byApi = building.get(api) ?? new Map<string, ReturnType<typeof build>>();
    byApi.set(key, promise);
    building.set(api, byApi);
    try {
      return await promise;
    } finally {
      byApi.delete(key);
    }
  };
  return {
    inbox_list: async ({ autoRecommend }) => {
      const built = await fresh(autoRecommend !== false);
      return { items: built.items, recommending: built.recommending, errors: built.errors, builtAt: built.at };
    },
    inbox_media: async ({ projectId, repositoryDirectory, paths }) => {
      const project = await api.resolveProject(projectId);
      return host.call("inbox_media", { cwd: repositoryDirectory, paths }, { hostId: project.hostId });
    },
    inbox_count: async () => {
      // Changes drop the cache (onInvalidate), so this age only bounds what no event reports (the director's own state).
      const built = await fresh(false, COUNT_TTL_MS).catch(() => null);
      const items = built?.items ?? [];
      let oldestAt: string | null = null;
      for (const item of items) if (item.kind !== "notice" && item.createdAt && (!oldestAt || item.createdAt < oldestAt)) oldestAt = item.createdAt;
      return { count: items.length, oldestAt, failed: items.filter((item) => item.severity === "error").length, entries: inboxBadgeEntries(items), builtAt: built?.at ?? 0 };
    },
    inbox_act: async ({ id, action, value }) => {
      let ref = cache.get(api)?.refs.get(id);
      if (!ref) ref = (await fresh(false, 0)).refs.get(id);
      if (!ref) return { ok: false, message: tr("この項目はすでにありません（ほかの画面で処理された可能性があります）", "This item no longer exists (it may have been handled on another screen)") };
      cache.delete(api);
      if (ref.type === "notice") {
        await dismissNotice(api, id);
        return { ok: true, message: tr("確認済みにしました", "Marked as checked") };
      }
      const options = { hostId: ref.hostId };
      switch (ref.type) {
        case "question": {
          let answer: { text: string; report?: "completed" | "unable" };
          if (ref.kind === "operation_request") {
            if (action !== "accept" && action !== "reject") return { ok: false, message: tr("作業の依頼には「完了した」か「できなかった」で回答してください", "Answer a work request with \"Done\" or \"Couldn't do it\"") };
            answer = { report: action === "accept" ? "completed" : "unable", text: value ?? "" };
          } else if (action === "accept") {
            if (!ref.recommendation) return { ok: false, message: tr("おすすめがまだありません。選択肢を選ぶか、回答を入力してください", "There is no recommendation yet. Choose an option or type an answer") };
            answer = { text: ref.recommendation };
          } else if (action === "choose" || action === "answer") {
            if (!value || value.trim() === "") return { ok: false, message: tr("回答が空です", "The answer is empty") };
            if (action === "choose" && !ref.options.includes(value)) return { ok: false, message: tr("選択肢にない回答です", "That answer is not one of the options") };
            answer = { text: value.trim() };
          } else {
            return { ok: false, message: tr("この質問は却下できません（「あとで」で後回しにできます）", "This question cannot be rejected (you can postpone it with \"Later\")") };
          }
          const result = await host.call("takt_call", { cwd: ref.repositoryDirectory, tool: "takt_answer_goal_question", args: { goalId: ref.goalId, questionId: ref.questionId, answer } }, options);
          return { ok: result.ok, message: result.ok ? tr("回答しました", "Answered") : result.text || tr("回答できませんでした", "Could not answer") };
        }
        case "proposal": {
          if (action !== "accept" && action !== "reject") return { ok: false, message: tr("登録案は「登録する」か「取り下げる」で決めてください", "Decide a proposal with \"Register\" or \"Withdraw\"") };
          return host.call("inbox_decide_proposal", { cwd: ref.anchor, assignment: ref.assignment, revision: ref.revision, approve: action === "accept" }, options);
        }
        case "advice": {
          if (action === "accept" && ref.changes) return host.call("advisor_apply", { cwd: ref.root, name: ref.name, instruction: ref.instruction, workflow: ref.workflow }, options);
          if (action === "accept" || action === "reject") return host.call("advisor_dismiss", { cwd: ref.root, name: ref.name }, options);
          return { ok: false, message: tr("推奨は「適用する」か「このままにする」で決めてください", "Decide a recommendation with \"Apply\" or \"Keep as is\"") };
        }
      }
    },
  };
}

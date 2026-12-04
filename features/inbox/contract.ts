// inbox: one place for every decision TAKT waits on a person for, across
// projects — questions routed to a person, goal proposals from the director or
// a manager, and the pre-run review's recommendations. Each card offers a
// recommendation to accept (TAKT's own, or one an AI prepared), so most
// decisions are one key or one swipe.
import { z } from "zod";

const recommendationSchema = z.object({
  value: z.string(),
  reason: z.string(),
  /** takt: the manager's own recommendation; ai: prepared by this plugin's job; review: 実行前の最適化. */
  source: z.enum(["takt", "ai", "review"]),
  confidence: z.string().nullable(),
});

export const inboxItemSchema = z.object({
  id: z.string(),
  /** notice: something that happened (a task finished, a reply, a director notification) to read and clear. */
  kind: z.enum(["question", "proposal", "advice", "notice"]),
  /** error: a failure to look at (a task failed, hit its step limit, or could not open its PR). */
  severity: z.enum(["error"]).nullable().default(null),
  project: z.string().nullable(),
  repositoryDirectory: z.string().nullable(),
  /** Goal objective, task, or whose proposal. */
  context: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string().nullable(),
  /** Set when accepting needs a second press (permissions, irreversible operations, agreement changes…). */
  caution: z.string().nullable(),
  options: z.array(z.string()),
  recommendation: recommendationSchema.nullable(),
  /** An AI recommendation is being prepared. */
  recommending: z.boolean(),
  /** Why there is no recommendation (failed, or not applicable). */
  recommendationNote: z.string().nullable(),
  acceptLabel: z.string(),
  rejectLabel: z.string().nullable(),
  /** A free-text answer is possible. */
  canWrite: z.boolean(),
  /** bb project to open a chat in (manager / director), when there is one. */
  projectId: z.string().nullable(),
  /** Where 「開く」 goes: a director / manager chat, or a tab of a project's TAKT page. */
  link: z
    .object({
      kind: z.enum(["director", "manager", "page"]),
      projectId: z.string(),
      repositoryDirectory: z.string().optional(),
      managerId: z.string().optional(),
      name: z.string().optional(),
      subPath: z.string().optional(),
    })
    .nullable(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

const proposalSchema = z.object({
  conversationId: z.string(),
  assignment: z.record(z.string(), z.unknown()),
  revision: z.number(),
  repositoryDirectory: z.string(),
  objective: z.string(),
  text: z.string(),
  director: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type InboxProposal = z.infer<typeof proposalSchema>;

const storedRecommendation = z.object({
  value: z.string().nullable(),
  reason: z.string(),
  confidence: z.string().nullable(),
  at: z.string(),
  provider: z.string().nullable(),
  error: z.string().nullable(),
});
export type StoredRecommendation = z.infer<typeof storedRecommendation>;

const questionForAi = z.object({
  key: z.string(),
  repositoryDirectory: z.string(),
  objective: z.string().nullable(),
  kind: z.string(),
  questionType: z.string().nullable(),
  body: z.string(),
  options: z.array(z.string()),
});
export type QuestionForAi = z.infer<typeof questionForAi>;

export const mediaSchema = z.object({
  /** The reference as written in the item. */
  path: z.string(),
  kind: z.enum(["image", "video", "html", "other"]),
  mime: z.string().nullable(),
  /** data: URL for images and videos; null when not readable. */
  dataUrl: z.string().nullable(),
  /** The page itself for HTML previews. */
  html: z.string().nullable(),
  size: z.number().nullable(),
  error: z.string().nullable(),
});
export type InboxMedia = z.infer<typeof mediaSchema>;

const actionResult = z.object({ ok: z.boolean(), message: z.string() });
const cwd = z.string().min(1);
export const inboxHostMethods = {
  inbox_proposals: { input: z.object({ cwd }).strict(), output: z.object({ proposals: z.array(proposalSchema) }), experimental_retryable: true },
  inbox_decide_proposal: {
    input: z.object({ cwd, assignment: z.record(z.string(), z.unknown()), revision: z.number().int().positive(), approve: z.boolean() }).strict(),
    output: actionResult,
  },
  inbox_recommendations: {
    input: z.object({ cwd }).strict(),
    output: z.object({ recommendations: z.record(z.string(), storedRecommendation), running: z.boolean() }),
    experimental_retryable: true,
  },
  inbox_recommend: { input: z.object({ cwd, questions: z.array(questionForAi).min(1).max(40) }).strict(), output: z.object({ started: z.boolean() }) },
  /** Screenshots, recordings and HTML previews an item refers to, read from inside its repository. */
  inbox_media: { input: z.object({ cwd, paths: z.array(z.string().min(1)).min(1).max(12) }).strict(), output: z.object({ media: z.array(mediaSchema) }), experimental_retryable: true },
};

/** What the nav badge needs of one inbox item. */
export const inboxBadgeEntrySchema = z.object({ id: z.string(), at: z.string().nullable(), error: z.boolean(), notice: z.boolean() });
export type InboxBadgeEntry = z.infer<typeof inboxBadgeEntrySchema>;

export function inboxBadgeEntries(items: readonly InboxItem[]): InboxBadgeEntry[] {
  return items.map((item) => ({ id: item.id, at: item.createdAt ?? null, error: item.severity === "error", notice: item.kind === "notice" }));
}

export const inboxRpcMethods = {
  inbox_list: {
    input: z.object({ autoRecommend: z.boolean().optional(), /** Only this computer's own part, without other computers' (what one computer asks another). */ localOnly: z.boolean().optional() }).strict(),
    /** builtAt: when the list was read (it may come from a cache a few seconds old). */
    output: z.object({ items: z.array(inboxItemSchema), recommending: z.boolean(), errors: z.array(z.string()), builtAt: z.number().default(0) }),
  },
  inbox_act: {
    input: z
      .object({
        id: z.string().min(1),
        /** accept: the recommendation / 登録 / 適用; reject: 却下 / 取り下げ / このまま; choose: an option; answer: free text. */
        action: z.enum(["accept", "reject", "choose", "answer"]),
        value: z.string().optional(),
      })
      .strict(),
    output: actionResult,
  },
  inbox_count: {
    input: z.object({ /** Only this computer's own part, without other computers' (what one computer asks another). */ localOnly: z.boolean().optional() }).strict(),
    /**
     * oldestAt: the longest-waiting decision (not notices); failed: failure notices.
     * entries: each item (so a window can leave out the ones you just decided); builtAt: when the list was read.
     */
    output: z.object({
      count: z.number(),
      oldestAt: z.string().nullable().default(null),
      failed: z.number().default(0),
      entries: z.array(inboxBadgeEntrySchema).default([]),
      builtAt: z.number().default(0),
    }),
  },
  inbox_media: {
    input: z.object({ projectId: z.string().min(1), repositoryDirectory: z.string().min(1), paths: z.array(z.string().min(1)).min(1).max(12) }).strict(),
    output: z.object({ media: z.array(mediaSchema) }),
  },
};

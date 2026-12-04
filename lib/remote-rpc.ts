// The page's RPCs for another computer's TAKT (see lib/remote.ts).
//
// A call with a project id of another computer goes to TAKT Podium there as it
// is, with that computer's own project id. A call that opens a bb thread there
// (a chat, 「AIで直す」) then opens that thread here through Peers. A list made
// of every project (the inbox, the overview, the badges) adds each computer's
// own part, with ids that lead back to it.
import { isReadingTool } from "./once.js";
import { parseRemoteId, remoteId, type Remote, type RemoteServer } from "./remote.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (input: any, ...rest: any[]) => any;

/** Calls that open a bb thread on the project's computer; it is then opened here. */
const THREAD_OPENERS = new Set(["open_chat", "agent_chat", "fix_with_ai"]);

interface InboxItemLike {
  id: string;
  project: string | null;
  projectId: string | null;
  link: { projectId: string } | null;
}

interface InboxListLike {
  items: InboxItemLike[];
  recommending: boolean;
  errors: string[];
  builtAt?: number;
}

interface InboxCountLike {
  count: number;
  oldestAt?: string | null;
  failed?: number;
  entries?: Array<{ id: string; at: string | null; error: boolean; notice: boolean }>;
  builtAt?: number;
}

interface OverviewLike {
  projects: Array<{ id: string; machine?: string | null }>;
  updatedAt: string | null;
}

function withoutLocalOnly(input: unknown): { localOnly: boolean; rest: Record<string, unknown> } {
  const { localOnly, ...rest } = (input ?? {}) as Record<string, unknown>;
  return { localOnly: localOnly === true, rest };
}

function remapInboxItem<T extends InboxItemLike>(item: T, server: RemoteServer): T {
  return {
    ...item,
    id: remoteId(server.serverId, item.id),
    project: item.project ? `${item.project} · ${server.label}` : server.label,
    projectId: item.projectId === null ? null : remoteId(server.serverId, item.projectId),
    link: item.link === null ? null : { ...item.link, projectId: remoteId(server.serverId, item.link.projectId) },
  };
}

function earliest(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a < b ? a : b;
}

/**
 * Route the handlers' calls for other computers' projects there, and add the
 * other computers to the lists made of every project.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withRemote<H extends Record<string, any>>(handlers: H, remote: Remote, mutating: readonly string[]): H {
  const writes = new Set(mutating);
  const result: Record<string, Handler> = {};

  for (const [method, handler] of Object.entries(handlers) as Array<[string, Handler]>) {
    result[method] = async (input: unknown, ...rest: unknown[]) => {
      const ref = parseRemoteId((input as { projectId?: unknown } | null)?.projectId);
      if (ref === null) return handler(input, ...rest);
      const answer = await remote.call<Record<string, unknown>>(ref.serverId, method, { ...(input as object), projectId: ref.id });
      const tool = (input as { tool?: unknown }).tool;
      if (writes.has(method) || THREAD_OPENERS.has(method) || (method === "takt_call" && typeof tool === "string" && !isReadingTool(tool))) {
        remote.forgetReads();
      }
      if (THREAD_OPENERS.has(method) && answer !== null && typeof answer.threadId === "string") {
        return { ...answer, threadId: await remote.mirrorThread(ref.serverId, answer.threadId) };
      }
      return answer;
    };
  }

  const local = (method: string): Handler => {
    const handler = handlers[method] as Handler | undefined;
    if (handler === undefined) throw new Error(`no handler for ${method}`);
    return handler;
  };

  // ---- Lists made of every project -------------------------------------------------

  if (handlers.inbox_list) {
    result.inbox_list = async (input: unknown, ...rest: unknown[]) => {
      const { localOnly, rest: body } = withoutLocalOnly(input);
      const own = (await local("inbox_list")(body, ...rest)) as InboxListLike;
      if (localOnly) return own;
      const merged: InboxListLike = { ...own, items: [...own.items], errors: [...own.errors] };
      for (const part of await remote.eachServer<InboxListLike>("inbox_list", body)) {
        if (part.result === null) {
          merged.errors.push(`${part.server.label}: ${part.error ?? "?"}`);
          continue;
        }
        for (const item of part.result.items) {
          // What that computer shows of a project on yet another one is left to that one.
          if (item.projectId !== null && !part.projectIds.has(item.projectId)) continue;
          merged.items.push(remapInboxItem(item, part.server));
        }
        merged.recommending ||= part.result.recommending;
        for (const error of part.result.errors) merged.errors.push(`${part.server.label}: ${error}`);
      }
      return merged;
    };
  }

  if (handlers.inbox_act) {
    result.inbox_act = async (input: { id: string }, ...rest: unknown[]) => {
      const ref = parseRemoteId(input.id);
      if (ref === null) return local("inbox_act")(input, ...rest);
      const answer = await remote.call(ref.serverId, "inbox_act", { ...input, id: ref.id });
      remote.forgetReads();
      return answer;
    };
  }

  if (handlers.inbox_count) {
    result.inbox_count = async (input: unknown, ...rest: unknown[]) => {
      const { localOnly, rest: body } = withoutLocalOnly(input);
      const own = (await local("inbox_count")(body, ...rest)) as InboxCountLike;
      if (localOnly) return own;
      const merged: InboxCountLike = { ...own, entries: [...(own.entries ?? [])] };
      for (const part of await remote.eachServer<InboxCountLike>("inbox_count", body)) {
        if (part.result === null) continue;
        merged.count += part.result.count;
        merged.failed = (merged.failed ?? 0) + (part.result.failed ?? 0);
        merged.oldestAt = earliest(merged.oldestAt, part.result.oldestAt);
        for (const entry of part.result.entries ?? []) merged.entries!.push({ ...entry, id: remoteId(part.server.serverId, entry.id) });
        if (part.result.builtAt) merged.builtAt = merged.builtAt ? Math.min(merged.builtAt, part.result.builtAt) : part.result.builtAt;
      }
      return merged;
    };
  }

  if (handlers.live_overview) {
    result.live_overview = async (input: unknown, ...rest: unknown[]) => {
      const { localOnly, rest: body } = withoutLocalOnly(input);
      const own = (await local("live_overview")(body, ...rest)) as OverviewLike;
      if (localOnly) return own;
      const merged: OverviewLike = { ...own, projects: [...own.projects] };
      for (const part of await remote.eachServer<OverviewLike>("live_overview", body)) {
        if (part.result === null) continue;
        for (const project of part.result.projects) {
          if (!part.projectIds.has(project.id)) continue;
          merged.projects.push({ ...project, id: remoteId(part.server.serverId, project.id), machine: part.server.label });
        }
      }
      return merged;
    };
  }

  if (handlers.director_inbox_count) {
    result.director_inbox_count = async (input: unknown, ...rest: unknown[]) => {
      const { localOnly, rest: body } = withoutLocalOnly(input);
      const own = (await local("director_inbox_count")(body, ...rest)) as { count: number; available: boolean };
      if (localOnly) return own;
      const merged = { ...own };
      for (const part of await remote.eachServer<{ count: number; available: boolean }>("director_inbox_count", body)) {
        if (part.result === null) continue;
        merged.count += part.result.count;
        merged.available ||= part.result.available;
      }
      return merged;
    };
  }

  if (handlers.work_summary) {
    result.work_summary = async (input: unknown, ...rest: unknown[]) => {
      const { localOnly, rest: body } = withoutLocalOnly(input);
      const own = (await local("work_summary")(body, ...rest)) as { working: number; failed: number };
      if (localOnly) return own;
      const merged = { ...own };
      for (const part of await remote.eachServer<{ working: number; failed: number }>("work_summary", body)) {
        if (part.result === null) continue;
        merged.working += part.result.working;
        merged.failed += part.result.failed;
      }
      return merged;
    };
  }

  return result as H;
}

// Other computers' TAKT, through the Peers plugin.
//
// When Peers connects this bb to the bb on another computer that has TAKT
// Podium too, the page here shows that computer's projects beside its own. A
// project there has the id `peer~<server>~<its id there>` here, and every call
// for it goes to TAKT Podium there through Peers (`peer_plugin_rpc`), which
// keeps this computer's credential. Lists made of every project (the inbox,
// the overview, the badges) add each computer's own part. Without Peers, or
// with no computer connected, the page shows this computer's projects only.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const PEERS_PLUGIN_ID = "peers";
const PREFIX = "peer~";

/** How long the list of connected computers and their projects is reused. */
const LIST_TTL_MS = 30_000;
/** A computer whose bb has no TAKT Podium is asked again after this long. */
const MISSING_TTL_MS = 5 * 60_000;
/** How long a computer's part of a list (inbox, overview, badges) is reused. */
const READ_TTL_MS = 5_000;
/** How long a list waits for one computer before leaving its part out. */
const LIST_TIMEOUT_MS = 8_000;

/** Something on another computer: Peers' id for that computer, and the thing's own id there. */
export interface RemoteRef {
  serverId: string;
  id: string;
}

export function remoteId(serverId: string, id: string): string {
  return `${PREFIX}${serverId}~${id}`;
}

/** The computer and id of a `peer~<server>~<id>` id; null for this computer's own. */
export function parseRemoteId(value: unknown): RemoteRef | null {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return null;
  const rest = value.slice(PREFIX.length);
  const cut = rest.indexOf("~");
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { serverId: rest.slice(0, cut), id: rest.slice(cut + 1) };
}

/** A connected computer whose bb has TAKT Podium. */
export interface RemoteServer {
  serverId: string;
  /** Its machine's name. */
  label: string;
  /** Its own machine there: only projects with their checkout on it are that computer's. */
  mainHostId: string | null;
  /** This bb's machine for the same computer, when it also joined this bb (terminals open there). */
  localHostId: string | null;
}

export interface RemoteProject {
  /** The id here (`peer~<server>~<id>`). */
  id: string;
  name: string;
  root: string;
  /** This bb's machine for that computer, or "" when it did not join this bb. */
  hostId: string;
  /** The computer's name. */
  machine: string;
}

export class RemoteCallError extends Error {
  constructor(
    message: string,
    /** bb's error code there ("plugin_not_found", "unknown_method", …), when it sent one. */
    readonly code: string | null,
  ) {
    super(message);
    this.name = "RemoteCallError";
  }
}

const serversSchema = z.object({
  servers: z.array(
    z.object({
      serverId: z.string(),
      label: z.string(),
      mainHostId: z.string().nullable(),
      localHostId: z.string().nullable().default(null),
      error: z.string().nullable(),
    }),
  ),
});
const rpcSchema = z.object({
  ok: z.boolean(),
  result: z.unknown(),
  error: z.object({ code: z.string().nullable(), status: z.number().nullable(), message: z.string() }).nullable(),
});
const projectsSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string(), root: z.string(), hostId: z.string() })),
});
const mirrorSchema = z.object({ threadId: z.string() });

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export type Remote = ReturnType<typeof createRemote>;

/** One computer's answer for a list made of every project. */
export interface RemotePart<T> {
  server: RemoteServer;
  /** Its own projects (ids there), to leave out what it shows of other computers. */
  projectIds: ReadonlySet<string>;
  result: T | null;
  error: string | null;
}

export function createRemote(bb: BbPluginApi) {
  let servers: { at: number; promise: Promise<RemoteServer[]> } | null = null;
  const missing = new Map<string, number>();
  /** Whether TAKT Podium there knows `localOnly` (it has projects_list_local). */
  const modern = new Map<string, boolean>();
  const projects = new Map<string, { at: number; promise: Promise<RemoteProject[]> }>();
  const reads = new Map<string, { at: number; promise: Promise<unknown> }>();

  function listServers(): Promise<RemoteServer[]> {
    if (servers !== null && Date.now() - servers.at < LIST_TTL_MS) return servers.promise;
    const promise = bb.sdk.plugins
      .callRpc({ pluginId: PEERS_PLUGIN_ID, method: "peer_plugin_servers", input: null, outputSchema: serversSchema })
      .then(
        (result) =>
          result.servers
            .filter((server) => server.error === null)
            .map(({ serverId, label, mainHostId, localHostId }) => ({ serverId, label, mainHostId, localHostId })),
        // No Peers here (or an older one): this computer's projects only.
        () => [] as RemoteServer[],
      );
    servers = { at: Date.now(), promise };
    return promise;
  }

  /** Call TAKT Podium's `method` on a connected computer. */
  async function call<T = unknown>(serverId: string, method: string, input: unknown): Promise<T> {
    const answer = await bb.sdk.plugins.callRpc({
      pluginId: PEERS_PLUGIN_ID,
      method: "peer_plugin_rpc",
      input: { serverId, method, input: (input ?? null) as never },
      outputSchema: rpcSchema,
    });
    if (!answer.ok) {
      const code = answer.error?.code ?? null;
      if (code === "plugin_not_found") missing.set(serverId, Date.now() + MISSING_TTL_MS);
      throw new RemoteCallError(answer.error?.message ?? `${method} failed on the other computer`, code);
    }
    return answer.result as T;
  }

  function projectsOf(server: RemoteServer): Promise<RemoteProject[]> {
    const until = missing.get(server.serverId);
    if (until !== undefined && until > Date.now()) return Promise.resolve([]);
    const cached = projects.get(server.serverId);
    if (cached !== undefined && Date.now() - cached.at < LIST_TTL_MS) return cached.promise;
    const promise = (async () => {
      let list: z.infer<typeof projectsSchema>;
      try {
        list = projectsSchema.parse(await call(server.serverId, "projects_list_local", null));
        modern.set(server.serverId, true);
      } catch (error) {
        // An older TAKT Podium there: its projects_list is its own projects only.
        if (!(error instanceof RemoteCallError) || error.code !== "unknown_method") throw error;
        list = projectsSchema.parse(await call(server.serverId, "projects_list", null));
        modern.set(server.serverId, false);
      }
      return list.projects
        .filter((project) => server.mainHostId === null || project.hostId === server.mainHostId)
        .map((project) => ({
          id: remoteId(server.serverId, project.id),
          name: project.name,
          root: project.root,
          hostId: server.localHostId ?? "",
          machine: server.label,
        }));
    })().catch((error: unknown) => {
      projects.delete(server.serverId);
      if (!(error instanceof RemoteCallError && error.code === "plugin_not_found")) {
        bb.log.warn(`TAKT Podium on ${server.label}: ${errorText(error)}`);
      }
      return [] as RemoteProject[];
    });
    projects.set(server.serverId, { at: Date.now(), promise });
    return promise;
  }

  /** Every connected computer's own TAKT projects. */
  async function listProjects(): Promise<RemoteProject[]> {
    const all = await listServers();
    const lists = await Promise.all(
      all.map((server) => withTimeout(projectsOf(server), LIST_TIMEOUT_MS, `${server.label} did not answer`).catch(() => [])),
    );
    return lists.flat();
  }

  /**
   * Each computer's answer to a list `method` (inbox, overview, badges): only
   * computers with TAKT projects, asked for their own part (`localOnly`) so
   * they do not ask this computer back. Reused for a few seconds.
   */
  async function eachServer<T>(method: string, input: Record<string, unknown>): Promise<RemotePart<T>[]> {
    const all = await listServers();
    const parts = await Promise.all(
      all.map(async (server): Promise<RemotePart<T> | null> => {
        const own = await withTimeout(projectsOf(server), LIST_TIMEOUT_MS, `${server.label} did not answer`).catch(() => []);
        if (own.length === 0) return null;
        const projectIds = new Set(own.map((project) => parseRemoteId(project.id)?.id ?? project.id));
        const body = modern.get(server.serverId) === true ? { ...input, localOnly: true } : input;
        const key = `${server.serverId}\0${method}\0${JSON.stringify(body)}`;
        let cached = reads.get(key);
        if (cached === undefined || Date.now() - cached.at > READ_TTL_MS) {
          const promise = withTimeout(call(server.serverId, method, body), LIST_TIMEOUT_MS, `${server.label} did not answer`);
          promise.catch(() => reads.delete(key));
          cached = { at: Date.now(), promise };
          reads.set(key, cached);
        }
        try {
          return { server, projectIds, result: (await cached.promise) as T, error: null };
        } catch (error) {
          return { server, projectIds, result: null, error: errorText(error) };
        }
      }),
    );
    return parts.filter((part): part is RemotePart<T> => part !== null);
  }

  /** A connected computer by Peers' id for it. */
  async function server(serverId: string): Promise<RemoteServer> {
    const found = (await listServers()).find((candidate) => candidate.serverId === serverId);
    if (found === undefined) throw new Error(`Not connected to ${serverId} (Peers)`);
    return found;
  }

  /** Open a thread made on another computer here (Peers binds a thread here to it). */
  async function mirrorThread(serverId: string, threadId: string): Promise<string> {
    const result = await bb.sdk.plugins.callRpc({
      pluginId: PEERS_PLUGIN_ID,
      method: "thread_mirror",
      input: { serverId, threadId },
      outputSchema: mirrorSchema,
    });
    return result.threadId;
  }

  return {
    call,
    server,
    listProjects,
    eachServer,
    mirrorThread,
    /** Something changed on a computer: its lists are read again. */
    forgetReads(): void {
      reads.clear();
    },
  };
}

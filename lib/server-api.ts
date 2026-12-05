// What server-side feature handlers get: the plugin API, the host client, and
// project resolution (a bb project → its default local checkout and machine).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { hostContract, hostSignals } from "../contract.js";

export const TAKT_CHANGED = "takt-changed";
/** The badges (the TAKT nav entry, thread rows) should ask again: something changed. */
export const BADGES_CHANGED = "takt-badges";
/** Changes seen in .takt (a task run writes often) tell the badges at most this often; your own actions at once. */
const CHANGE_PUBLISH_GAP_MS = 3_000;
const ACTION_PUBLISH_DELAY_MS = 150;
export const TAKT_PROVIDER_ID = "acp-takt";
/** bb provider ids of the TAKT Director / Manager chat agents (customAgents takt-director / takt-manager). */
export const DIRECTOR_PROVIDER_ID = "acp-takt-director";
export const MANAGER_PROVIDER_ID = "acp-takt-manager";

export const CLAUDE_CODE_PROVIDER_ID = "claude-code";
/** Claude Profiles' account for the machine's own Claude login. */
const CLAUDE_SYSTEM_PROFILE_ID = "claude-profile-system";

export interface ThreadProvider {
  /** The bb provider the thread runs on. */
  providerId: string;
  /** Its name in bb, when bb lists it. */
  displayName: string | null;
  /** Whether the machine's bb has it enabled; null when bb could not say. */
  available: boolean | null;
  permissionMode?: "accept-edits";
}

/**
 * The bb provider and permission mode for a thread the plugin opens, as the
 * thread's machine has them (only enabled providers are listed).
 *
 * Claude Code may be turned off in favour of Claude Profiles' accounts
 * (claude-profile-<id>, family "claude-code"); bb then rejects
 * "claude-code" as disabled. Then the machine's own login
 * (claude-profile-system), else the first account.
 *
 * "accept-edits" when the provider takes it. Some do not (Pi runs only in
 * "full", and bb rejects the thread with HTTP 400 "Provider pi only supports
 * full permission mode"): then none, and bb picks the project's default or one
 * the provider runs in. When bb cannot say, the provider as asked and
 * "accept-edits", as before.
 */
export async function threadProvider(bb: BbPluginApi, providerId: string, hostId: string): Promise<ThreadProvider> {
  const providers = await bb.sdk.providers.list({ hostId }).catch(() => null);
  let provider = providers?.find((candidate) => candidate.id === providerId) ?? null;
  if (!provider && providerId === CLAUDE_CODE_PROVIDER_ID && providers) {
    const accounts = providers.filter((candidate) => candidate.family === CLAUDE_CODE_PROVIDER_ID);
    provider = accounts.find((candidate) => candidate.id === CLAUDE_SYSTEM_PROFILE_ID) ?? accounts[0] ?? null;
  }
  const modes = provider?.capabilities.permissionModes;
  return {
    providerId: provider?.id ?? providerId,
    displayName: provider?.displayName ?? null,
    available: providers ? provider !== null && provider.available : null,
    ...(!modes || modes.includes("accept-edits") ? { permissionMode: "accept-edits" as const } : {}),
  };
}

export interface ProjectRef {
  id: string;
  name: string;
  /** Absolute path of the default local checkout on `hostId`. */
  root: string;
  hostId: string;
  /** The computer it is on, when it is another one (through Peers); null or absent on this one. */
  machine?: string | null;
}

export function createHostClient(bb: BbPluginApi) {
  return bb.hosts.experimental_client({ contract: hostContract, experimental_signals: hostSignals });
}

export type HostClient = ReturnType<typeof createHostClient>;

export interface ServerApi {
  bb: BbPluginApi;
  host: HostClient;
  listProjects(): Promise<ProjectRef[]>;
  resolveProject(projectId: string): Promise<ProjectRef>;
  /** Tell open TAKT pages showing this checkout to refetch. */
  publishChanged(root: string): void;
  /** Register a cache to drop when TAKT state changes (the inbox, the work snapshot). */
  onInvalidate(drop: () => void): void;
  /**
   * TAKT state changed: drop those caches and tell the badges to ask again.
   * "action": something done from bb (an answer, a decision, a start) — told at once.
   * "change": a change seen in .takt or the overview — told at most every few seconds.
   */
  invalidate(reason: "action" | "change"): void;
}

interface ProjectSourceLike {
  path?: string;
  hostId?: string;
  isDefault?: boolean;
}

interface ProjectLike {
  id: string;
  name: string;
  sources?: ProjectSourceLike[];
}

export function createServerApi(bb: BbPluginApi, host: HostClient): ServerApi {
  const droppers = new Set<() => void>();
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPublish = 0;
  bb.onDispose(() => {
    if (publishTimer) clearTimeout(publishTimer);
    publishTimer = null;
  });

  async function listProjects(): Promise<ProjectRef[]> {
    const projects = (await bb.sdk.projects.list()) as unknown as ProjectLike[];
    const refs: ProjectRef[] = [];
    for (const project of projects) {
      const sources = project.sources ?? [];
      const source = sources.find((candidate) => candidate.isDefault) ?? sources[0];
      if (!source?.path || !source.hostId) continue;
      refs.push({ id: project.id, name: project.name, root: source.path, hostId: source.hostId });
    }
    return refs.sort((left, right) => left.name.localeCompare(right.name));
  }

  return {
    bb,
    host,
    listProjects,
    async resolveProject(projectId) {
      const project = (await listProjects()).find((candidate) => candidate.id === projectId);
      if (!project) throw new Error(`No local checkout for project ${projectId}`);
      return project;
    },
    publishChanged(root) {
      bb.realtime.publish(TAKT_CHANGED, { root });
    },
    onInvalidate(drop) {
      droppers.add(drop);
    },
    invalidate(reason) {
      for (const drop of droppers) drop();
      if (publishTimer) {
        // A change waits for its gap; an action that comes meanwhile is told at once.
        if (reason !== "action") return;
        clearTimeout(publishTimer);
      }
      const wait = reason === "action" ? ACTION_PUBLISH_DELAY_MS : Math.max(0, lastPublish + CHANGE_PUBLISH_GAP_MS - Date.now());
      publishTimer = setTimeout(() => {
        publishTimer = null;
        lastPublish = Date.now();
        bb.realtime.publish(BADGES_CHANGED, {});
      }, wait);
    },
  };
}

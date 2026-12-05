import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import { threadProvider, type ServerApi } from "../../lib/server-api.js";
import type { settingsRpcMethods } from "./contract.js";

export function settingsRpcHandlers(api: ServerApi): RpcHandlersFor<typeof settingsRpcMethods> {
  const { bb, host, resolveProject } = api;
  return {
    runtime_read: async ({ projectId, scope }) => {
      const project = await resolveProject(projectId);
      return host.call("runtime_read", { cwd: project.root, scope }, { hostId: project.hostId });
    },
    runtime_save: async ({ projectId, scope, text }) => {
      const project = await resolveProject(projectId);
      return host.call("runtime_save", { cwd: project.root, scope, text }, { hostId: project.hostId });
    },
    runtime_apply: async ({ projectId, scope, ops }) => {
      const project = await resolveProject(projectId);
      return host.call("runtime_apply", { cwd: project.root, scope, ops }, { hostId: project.hostId });
    },
    config_read: async ({ projectId, scope }) => {
      const project = await resolveProject(projectId);
      return host.call("config_read", { cwd: project.root, scope }, { hostId: project.hostId });
    },
    config_apply: async ({ projectId, scope, set }) => {
      const project = await resolveProject(projectId);
      return host.call("config_apply", { cwd: project.root, scope, set }, { hostId: project.hostId });
    },
    config_save: async ({ projectId, scope, text }) => {
      const project = await resolveProject(projectId);
      return host.call("config_save", { cwd: project.root, scope, text }, { hostId: project.hostId });
    },
    target_suggestions: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("target_suggestions", { cwd: project.root }, { hostId: project.hostId });
    },
    pi_models: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("pi_models", {}, { hostId: project.hostId });
    },
    pi_search: async ({ projectId, query }) => {
      const project = await resolveProject(projectId);
      return host.call("pi_search", { query }, { hostId: project.hostId });
    },
    pi_recommend: async ({ projectId, current }) => {
      const project = await resolveProject(projectId);
      return host.call("pi_recommend", { cwd: project.root, current }, { hostId: project.hostId });
    },
    provider_models: async ({ projectId, providerId }) => {
      const project = await resolveProject(projectId);
      try {
        // Claude Code may be turned off in favour of a Claude Profiles account: its models are the same.
        const { providerId: listed } = await threadProvider(bb, providerId, project.hostId);
        const result = (await bb.sdk.providers.models({ hostId: project.hostId, providerId: listed, preferCached: true })) as unknown as {
          models?: Array<{ id?: string; model?: string; displayName?: string }>;
        };
        const models = (result.models ?? [])
          .map((model) => ({ id: String(model.id ?? model.model ?? ""), name: String(model.displayName ?? model.id ?? "") }))
          .filter((model) => model.id !== "");
        return { models, error: null };
      } catch (error) {
        return { models: [], error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

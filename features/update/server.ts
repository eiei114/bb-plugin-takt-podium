import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { updateRpcMethods } from "./contract.js";

export function updateRpcHandlers(api: ServerApi): RpcHandlersFor<typeof updateRpcMethods> {
  const { host, resolveProject } = api;
  return {
    update_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("update_status", { cwd: project.root }, { hostId: project.hostId });
    },
    update_check: async ({ projectId, refresh }) => {
      const project = await resolveProject(projectId);
      return host.call("update_check", { cwd: project.root, refresh }, { hostId: project.hostId });
    },
    update_badge: async ({ projectId }) => {
      try {
        const project = await resolveProject(projectId);
        const check = await host.call("update_check", { cwd: project.root, refresh: false }, { hostId: project.hostId });
        return { available: check.available, installed: check.installed, latest: check.latest };
      } catch {
        return { available: false, installed: null, latest: null };
      }
    },
    update_changelog: async ({ projectId, from, to }) => {
      const project = await resolveProject(projectId);
      return host.call("update_changelog", { cwd: project.root, from, to }, { hostId: project.hostId });
    },
    update_start: async ({ projectId, action, version, force }) => {
      const project = await resolveProject(projectId);
      return host.call("update_start", { cwd: project.root, action, version, force }, { hostId: project.hostId });
    },
    update_job: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("update_job", { cwd: project.root }, { hostId: project.hostId });
    },
    sdk_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("sdk_status", { cwd: project.root }, { hostId: project.hostId });
    },
    sdk_start: async ({ projectId, provider, action }) => {
      const project = await resolveProject(projectId);
      return host.call("sdk_start", { cwd: project.root, provider, action }, { hostId: project.hostId });
    },
    sdk_job: async ({ projectId, provider }) => {
      const project = await resolveProject(projectId);
      return host.call("sdk_job", { cwd: project.root, provider }, { hostId: project.hostId });
    },
  };
}

/** Background work started once when the plugin loads (none: the check runs when the panel opens). */
export function updateSetup(api: ServerApi): void {
  void api;
}

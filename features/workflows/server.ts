import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { workflowsRpcMethods } from "./contract.js";

/** workflows_index waits for TAKT to load every workflow (up to 150 s in host.ts), plus a margin. */
const WORKFLOWS_INDEX_CALL_TIMEOUT_MS = 180_000;

export function workflowsRpcHandlers(api: ServerApi): RpcHandlersFor<typeof workflowsRpcMethods> {
  const { host, resolveProject, publishChanged } = api;
  return {
    workflows_index: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      // Loading every workflow can take TAKT tens of seconds on Windows: allow more than the default 30 s.
      return host.call("workflows_index", { cwd: project.root }, { hostId: project.hostId, timeoutMs: WORKFLOWS_INDEX_CALL_TIMEOUT_MS });
    },
    workflow_detail: async ({ projectId, name }) => {
      const project = await resolveProject(projectId);
      return host.call("workflow_detail", { cwd: project.root, name }, { hostId: project.hostId });
    },
    workflow_check: async ({ projectId, kind, target }) => {
      const project = await resolveProject(projectId);
      return host.call("workflow_check", { cwd: project.root, kind, target }, { hostId: project.hostId });
    },
    workflow_eject: async ({ projectId, name, facetType, global }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("workflow_eject", { cwd: project.root, name, facetType, global }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    facets_list: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("facets_list", { cwd: project.root }, { hostId: project.hostId });
    },
    facet_read: async ({ projectId, type, name, source }) => {
      const project = await resolveProject(projectId);
      return host.call("facet_read", { cwd: project.root, type, name, source }, { hostId: project.hostId });
    },
    repertoire_list: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("repertoire_list", { cwd: project.root }, { hostId: project.hostId });
    },
    repertoire_add: async ({ projectId, spec }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("repertoire_add", { cwd: project.root, spec }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    repertoire_remove: async ({ projectId, scope }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("repertoire_remove", { cwd: project.root, scope }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
  };
}

/** Background work started once when the plugin loads (optional). */
export function workflowsSetup(api: ServerApi): void {
  void api;
}

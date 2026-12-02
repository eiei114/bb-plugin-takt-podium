import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { advisorRpcMethods } from "./contract.js";

export function advisorRpcHandlers(api: ServerApi): RpcHandlersFor<typeof advisorRpcMethods> {
  const { host, resolveProject } = api;
  const on = async (projectId: string) => {
    const project = await resolveProject(projectId);
    return { cwd: project.root, options: { hostId: project.hostId } };
  };
  return {
    advisor_state: async ({ projectId }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_state", { cwd }, options);
    },
    advisor_start: async ({ projectId, names }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_start", { cwd, names }, options);
    },
    advisor_stop: async ({ projectId }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_stop", { cwd }, options);
    },
    advisor_apply: async ({ projectId, name, instruction, workflow }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_apply", { cwd, name, instruction, workflow }, options);
    },
    advisor_split: async ({ projectId, name, parts, workflow }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_split", { cwd, name, parts, workflow }, options);
    },
    advisor_reorder: async ({ projectId, order }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_reorder", { cwd, order }, options);
    },
    advisor_dismiss: async ({ projectId, name }) => {
      const { cwd, options } = await on(projectId);
      return host.call("advisor_dismiss", { cwd, name }, options);
    },
  };
}

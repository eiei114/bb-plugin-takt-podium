import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { onboardingRpcMethods } from "./contract.js";

export function onboardingRpcHandlers(api: ServerApi): RpcHandlersFor<typeof onboardingRpcMethods> {
  const { host, resolveProject, publishChanged } = api;
  return {
    onboarding_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("onboarding_status", { cwd: project.root }, { hostId: project.hostId, timeoutMs: 60_000 });
    },
    onboarding_setup: async ({ projectId, language, provider, model }) => {
      const project = await resolveProject(projectId);
      return host.call("onboarding_setup", { cwd: project.root, language, provider, model }, { hostId: project.hostId, timeoutMs: 60_000 });
    },
    onboarding_project_init: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("onboarding_project_init", { cwd: project.root }, { hostId: project.hostId, timeoutMs: 60_000 });
      publishChanged(project.root);
      return result;
    },
  };
}

import type { HostHandlersFor } from "../../lib/contract-kit.js";
import type { settingsHostMethods } from "./contract.js";
import { applyConfig, readConfig, saveConfig, targetSuggestions } from "./config-host.js";
import { applyRuntimeOps, listPiModels, readRuntime, recommendPiPackages, saveRuntime, searchPiPackages } from "./runtime-host.js";

export function settingsHostHandlers(): HostHandlersFor<typeof settingsHostMethods> {
  return {
    runtime_read: ({ cwd, scope }) => readRuntime(cwd, scope),
    runtime_save: ({ cwd, scope, text }) => saveRuntime(cwd, scope, text),
    runtime_apply: ({ cwd, scope, ops }) => applyRuntimeOps(cwd, scope, ops),
    config_read: ({ cwd, scope }) => readConfig(cwd, scope),
    config_apply: ({ cwd, scope, set }) => applyConfig(cwd, scope, set),
    config_save: ({ cwd, scope, text }) => saveConfig(cwd, scope, text),
    target_suggestions: ({ cwd }) => targetSuggestions(cwd),
    pi_models: () => listPiModels(),
    pi_search: ({ query }) => searchPiPackages(query),
    pi_recommend: ({ cwd, current }) => recommendPiPackages(cwd, current),
  };
}

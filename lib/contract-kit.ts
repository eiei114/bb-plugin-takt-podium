// Types for feature modules.
//
// Each feature under features/<area>/ declares its methods as plain objects:
//   contract.ts  export const <area>HostMethods = { name: { input, output }, … }
//                export const <area>RpcMethods  = { name: { input, output }, … }
//   host.ts      export function <area>HostHandlers(): HostHandlersFor<typeof <area>HostMethods>
//   server.ts    export function <area>RpcHandlers(api: ServerApi): RpcHandlersFor<typeof <area>RpcMethods>
// The root contract.ts / host.ts / server.ts spread every feature into the one
// host contract and the one RPC contract the plugin registers.
import type { ExperimentalPluginRpcHandlersWithContext, PluginRpcContract } from "@get-bb/plugin-sdk";
import type { ExperimentalHostRpcHandlers } from "@get-bb/plugin-sdk/host";
import type { hostSignals } from "../contract.js";

export type HostHandlersFor<Methods extends PluginRpcContract> = ExperimentalHostRpcHandlers<Methods, typeof hostSignals>;
export type RpcHandlersFor<Methods extends PluginRpcContract> = ExperimentalPluginRpcHandlersWithContext<Methods>;

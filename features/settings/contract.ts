// Settings: runtime.yaml (read, validate with TAKT's own schema, write with a
// backup), Pi models, Pi package search and recommendations, and bb's model
// catalogs for Codex and Claude.
import { z } from "zod";

export const runtimeScopeSchema = z.enum(["global", "project"]);
export type RuntimeScope = z.infer<typeof runtimeScopeSchema>;

export const runtimeValidationSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  /** Set when TAKT's own schema could not be loaded, so only YAML syntax was checked. */
  warning: z.string().nullable(),
});

export const runtimeFileSchema = z.object({
  path: z.string(),
  exists: z.boolean(),
  text: z.string(),
  data: z.unknown(),
  validation: runtimeValidationSchema,
});
export type RuntimeFile = z.infer<typeof runtimeFileSchema>;

export const runtimeOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setProfile"), name: z.string().min(1), profile: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("deleteProfile"), name: z.string().min(1) }),
  z.object({ op: z.literal("renameProfile"), from: z.string().min(1), to: z.string().min(1) }),
  z.object({ op: z.literal("setDefaultProfile"), name: z.string().min(1) }),
  /** provider.targets.<kind>.<name>: exactly one of profile / pool / ladder. */
  z.object({
    op: z.literal("setTarget"),
    kind: z.enum(["personas", "tags", "steps", "internal_agents"]),
    name: z.string().min(1),
    assignment: z
      .object({ profile: z.string().min(1).optional(), pool: z.string().min(1).optional(), ladder: z.array(z.string().min(1)).min(1).optional() })
      .strict(),
  }),
  z.object({ op: z.literal("deleteTarget"), kind: z.enum(["personas", "tags", "steps", "internal_agents"]), name: z.string().min(1) }),
  /** provider.auto_routing: null removes a key, undefined leaves it. */
  z.object({
    op: z.literal("setAutoRouting"),
    strategy: z.enum(["cost", "balanced", "performance"]).nullable().optional(),
    routerProfile: z.string().min(1).nullable().optional(),
  }),
  z.object({
    op: z.literal("setPool"),
    name: z.string().min(1),
    candidates: z.array(z.object({ profile: z.string().min(1), tier: z.enum(["low", "medium", "high"]).optional() })),
    fallbackProfile: z.string().min(1).nullable().optional(),
  }),
  z.object({ op: z.literal("deletePool"), name: z.string().min(1) }),
]);
export type RuntimeOp = z.infer<typeof runtimeOpSchema>;

export const runtimeSaveResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  path: z.string(),
  backup: z.string().nullable(),
  file: runtimeFileSchema.nullable(),
});

export const piModelSchema = z.object({
  provider: z.string(),
  id: z.string(),
  context: z.string(),
  thinking: z.boolean(),
  images: z.boolean(),
});
export type PiModel = z.infer<typeof piModelSchema>;

export const piPackageSchema = z.object({
  /** Value for a profile's `options.extensions`, such as npm:pi-subagents. */
  spec: z.string(),
  name: z.string(),
  description: z.string(),
  version: z.string().nullable(),
  url: z.string().nullable(),
  weeklyDownloads: z.number().nullable(),
  /** Why it is listed (shown as is, in the display language). */
  reason: z.string(),
  /** Which group it belongs to: a search hit, the user's own Pi, this project's stack, or popular. */
  source: z.enum(["search", "mine", "project", "popular"]),
});
export type PiPackage = z.infer<typeof piPackageSchema>;

/** config.yaml (global ~/.takt/config.yaml or <project>/.takt/config.yaml). */
export const configFileSchema = z.object({
  path: z.string(),
  exists: z.boolean(),
  text: z.string(),
  data: z.unknown(),
  validation: runtimeValidationSchema,
});
export type ConfigFile = z.infer<typeof configFileSchema>;

export const configSaveResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  path: z.string(),
  backup: z.string().nullable(),
  file: configFileSchema.nullable(),
});

/** Keys to set (dotted paths such as "notification_sound_events.run_complete"); null removes the key. */
export const configSetSchema = z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]));

/** Names TAKT's installed workflows use, for assignment suggestions. */
export const targetSuggestionsSchema = z.object({
  personas: z.array(z.string()),
  tags: z.array(z.string()),
  steps: z.array(z.string()),
  internalAgents: z.array(z.string()),
  error: z.string().nullable(),
});
export type TargetSuggestions = z.infer<typeof targetSuggestionsSchema>;

export const settingsHostMethods = {
  runtime_read: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema }).strict(),
    output: runtimeFileSchema,
    experimental_retryable: true,
  },
  runtime_save: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema, text: z.string() }).strict(),
    output: runtimeSaveResultSchema,
  },
  runtime_apply: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema, ops: z.array(runtimeOpSchema).min(1) }).strict(),
    output: runtimeSaveResultSchema,
  },
  config_read: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema }).strict(),
    output: configFileSchema,
    experimental_retryable: true,
  },
  config_apply: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema, set: configSetSchema }).strict(),
    output: configSaveResultSchema,
  },
  config_save: {
    input: z.object({ cwd: z.string().min(1), scope: runtimeScopeSchema, text: z.string() }).strict(),
    output: configSaveResultSchema,
  },
  target_suggestions: {
    input: z.object({ cwd: z.string().min(1) }).strict(),
    output: targetSuggestionsSchema,
    experimental_retryable: true,
  },
  pi_models: {
    input: z.object({}).strict(),
    output: z.object({ models: z.array(piModelSchema), error: z.string().nullable() }).strict(),
    experimental_retryable: true,
  },
  pi_search: {
    input: z.object({ query: z.string().max(200) }).strict(),
    output: z.object({ packages: z.array(piPackageSchema), error: z.string().nullable() }).strict(),
    experimental_retryable: true,
  },
  pi_recommend: {
    input: z.object({ cwd: z.string().min(1), current: z.array(z.string()) }).strict(),
    output: z.object({ packages: z.array(piPackageSchema), terms: z.array(z.string()), error: z.string().nullable() }).strict(),
    experimental_retryable: true,
  },
};


const projectInput = z.object({ projectId: z.string().min(1) });

export const settingsRpcMethods = {
  runtime_read: { input: projectInput.extend({ scope: runtimeScopeSchema }), output: runtimeFileSchema },
  runtime_save: { input: projectInput.extend({ scope: runtimeScopeSchema, text: z.string() }), output: runtimeSaveResultSchema },
  runtime_apply: {
    input: projectInput.extend({ scope: runtimeScopeSchema, ops: z.array(runtimeOpSchema).min(1) }),
    output: runtimeSaveResultSchema,
  },
  config_read: { input: projectInput.extend({ scope: runtimeScopeSchema }), output: configFileSchema },
  config_apply: { input: projectInput.extend({ scope: runtimeScopeSchema, set: configSetSchema }), output: configSaveResultSchema },
  config_save: { input: projectInput.extend({ scope: runtimeScopeSchema, text: z.string() }), output: configSaveResultSchema },
  target_suggestions: { input: projectInput, output: targetSuggestionsSchema },
  pi_models: { input: projectInput, output: z.object({ models: z.array(piModelSchema), error: z.string().nullable() }) },
  pi_search: {
    input: projectInput.extend({ query: z.string().max(200) }),
    output: z.object({ packages: z.array(piPackageSchema), error: z.string().nullable() }),
  },
  pi_recommend: {
    input: projectInput.extend({ current: z.array(z.string()) }),
    output: z.object({ packages: z.array(piPackageSchema), terms: z.array(z.string()), error: z.string().nullable() }),
  },
  provider_models: {
    input: projectInput.extend({ providerId: z.string().min(1) }),
    output: z.object({ models: z.array(z.object({ id: z.string(), name: z.string() })), error: z.string().nullable() }),
  },
};

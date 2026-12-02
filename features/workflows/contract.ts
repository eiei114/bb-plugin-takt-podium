// Workflows: browsing workflows, checking and ejecting them, facets and
// repertoire packages. Host methods take a checkout `cwd`; RPC methods take a
// bb project id.
import { z } from "zod";

export const WORKFLOW_SOURCES = ["builtin", "user", "project", "repertoire"] as const;
export type WorkflowSourceName = (typeof WORKFLOW_SOURCES)[number];

/** Facet kinds as `takt catalog` names them (plural). */
export const FACET_TYPES = ["personas", "policies", "knowledge", "instructions", "output-contracts"] as const;
export type FacetType = (typeof FACET_TYPES)[number];

export const workflowSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  /** Where the workflow resolves from; null when TAKT's internals were not readable. */
  source: z.enum(WORKFLOW_SOURCES).nullable(),
  /** Category paths such as "開発" or "レガシー / Simple". */
  categories: z.array(z.string()),
  /** True for workflows meant to be called from another workflow. */
  callable: z.boolean(),
});
export type WorkflowSummary = z.infer<typeof workflowSummarySchema>;

export const workflowsIndexSchema = z.object({
  workflows: z.array(workflowSummarySchema),
  /** True when only the basic list was available (no source / categories). */
  limited: z.boolean(),
});
export type WorkflowsIndex = z.infer<typeof workflowsIndexSchema>;

export const workflowRuleSchema = z.object({ condition: z.string(), next: z.string() });

const stepBase = z.object({
  name: z.string(),
  description: z.string(),
  /** normal / parallel / dynamic-parallel / team-leader / call / system */
  kind: z.enum(["normal", "parallel", "dynamic-parallel", "team-leader", "call", "system"]),
  persona: z.string().nullable(),
  rules: z.array(workflowRuleSchema),
  /** Name of the called subworkflow (kind "call"). */
  call: z.string().nullable(),
  /** Path of the called subworkflow, to open it. */
  callPath: z.string().nullable(),
  /** Short notes: waits, user input, reports and so on. */
  notes: z.array(z.string()),
});
export const workflowStepSchema = stepBase.extend({ children: z.array(stepBase) });
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export const workflowDetailSchema = z.object({
  name: z.string(),
  path: z.string(),
  source: z.enum(WORKFLOW_SOURCES).nullable(),
  description: z.string(),
  initialStep: z.string().nullable(),
  maxSteps: z.number().nullable(),
  /** Names of parameters, for a workflow meant to be called by another. */
  params: z.array(z.string()),
  callable: z.boolean(),
  steps: z.array(workflowStepSchema),
  loopMonitors: z.array(z.object({ cycle: z.array(z.string()), threshold: z.number().nullable() })),
  /** True when only takt-mcp's view was available (no personas). */
  limited: z.boolean(),
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;

export const commandOutputSchema = z.object({ exitCode: z.number(), output: z.string() });
export type CommandOutput = z.infer<typeof commandOutputSchema>;

export const facetSourceSchema = z.enum(WORKFLOW_SOURCES);
export const facetEntrySchema = z.object({
  type: z.enum(FACET_TYPES),
  name: z.string(),
  description: z.string(),
  source: facetSourceSchema,
  /** The layer that overrides this one, when there is one. */
  overriddenBy: facetSourceSchema.nullable(),
});
export type FacetEntry = z.infer<typeof facetEntrySchema>;

export const repertoirePackageSchema = z.object({
  scope: z.string(),
  description: z.string(),
  ref: z.string(),
  commit: z.string(),
  workflows: z.array(z.string()),
  facets: z.array(z.object({ type: z.enum(FACET_TYPES), name: z.string() })),
});
export type RepertoirePackage = z.infer<typeof repertoirePackageSchema>;

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const projectInput = z.object({ projectId: z.string().min(1) });

const checkFields = { kind: z.enum(["doctor", "inspect", "prompt"]), target: z.string().max(500) };
const ejectFields = {
  /** Workflow name, or facet name when `facetType` is set. */
  name: z.string().min(1).max(200),
  facetType: z.enum(FACET_TYPES).nullable(),
  global: z.boolean(),
};
const facetReadFields = { type: z.enum(FACET_TYPES), name: z.string().min(1).max(300), source: facetSourceSchema };
const facetReadOutput = z.object({ content: z.string(), path: z.string() });

export const workflowsHostMethods = {
  workflows_index: { input: cwdInput, output: workflowsIndexSchema, experimental_retryable: true },
  workflow_detail: { input: cwdInput.extend({ name: z.string().min(1).max(1000) }).strict(), output: workflowDetailSchema, experimental_retryable: true },
  workflow_check: { input: cwdInput.extend(checkFields).strict(), output: commandOutputSchema },
  workflow_eject: { input: cwdInput.extend(ejectFields).strict(), output: commandOutputSchema },
  facets_list: { input: cwdInput, output: z.object({ facets: z.array(facetEntrySchema) }).strict(), experimental_retryable: true },
  facet_read: { input: cwdInput.extend(facetReadFields).strict(), output: facetReadOutput, experimental_retryable: true },
  repertoire_list: { input: cwdInput, output: z.object({ packages: z.array(repertoirePackageSchema), directory: z.string() }).strict(), experimental_retryable: true },
  repertoire_add: { input: cwdInput.extend({ spec: z.string().min(1).max(300) }).strict(), output: commandOutputSchema },
  repertoire_remove: { input: cwdInput.extend({ scope: z.string().min(1).max(300) }).strict(), output: commandOutputSchema },
};

export const workflowsRpcMethods = {
  workflows_index: { input: projectInput, output: workflowsIndexSchema },
  workflow_detail: { input: projectInput.extend({ name: z.string().min(1).max(1000) }), output: workflowDetailSchema },
  workflow_check: { input: projectInput.extend(checkFields), output: commandOutputSchema },
  workflow_eject: { input: projectInput.extend(ejectFields), output: commandOutputSchema },
  facets_list: { input: projectInput, output: z.object({ facets: z.array(facetEntrySchema) }) },
  facet_read: { input: projectInput.extend(facetReadFields), output: facetReadOutput },
  repertoire_list: { input: projectInput, output: z.object({ packages: z.array(repertoirePackageSchema), directory: z.string() }) },
  repertoire_add: { input: projectInput.extend({ spec: z.string().min(1).max(300) }), output: commandOutputSchema },
  repertoire_remove: { input: projectInput.extend({ scope: z.string().min(1).max(300) }), output: commandOutputSchema },
};

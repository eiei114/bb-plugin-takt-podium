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

// ---------------------------------------------------------------------------
// Making workflows: TAKT's Workflow Maker (`takt make`) and `takt workflow init`

/** A workflow name TAKT accepts for a new workflow (file name without .yaml). */
export const NEW_WORKFLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const makerBaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new"), name: z.string().min(1).max(100).regex(NEW_WORKFLOW_NAME) }).strict(),
  z.object({ kind: z.literal("existing"), name: z.string().min(1).max(300) }).strict(),
]);
export type MakerBase = z.infer<typeof makerBaseSchema>;

export const MAKER_PHASES = ["planning", "running", "completed", "failed", "stopped", "unknown"] as const;

/** One Workflow Maker result: a .takt/make/<id>/ folder, with what this plugin knows of its run. */
export const makerRunSchema = z.object({
  /** The folder name under .takt/make/ (a timestamp); null before it exists. */
  id: z.string().nullable(),
  artifactRoot: z.string().nullable(),
  workflowName: z.string().nullable(),
  /** The root workflow file, with forward slashes (opens in the workflow view). */
  rootWorkflowPath: z.string().nullable(),
  /** The existing workflow it started from; null for a new one. */
  base: z.string().nullable(),
  request: z.string().nullable(),
  /** "unknown": made outside this page (`takt make`), or its record is gone. */
  phase: z.enum(MAKER_PHASES),
  step: z.string().nullable(),
  iteration: z.number().nullable(),
  maxSteps: z.number().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
  notes: z.array(z.string()),
  /** Reports of the run (workflow-maker-doctor.md, workflow-maker-review.md). */
  reports: z.array(z.object({ name: z.string(), path: z.string() })),
  /** Files of the result, relative to its folder (forward slashes). */
  files: z.array(z.string()),
});
export type MakerRun = z.infer<typeof makerRunSchema>;

export const makerStateSchema = z.object({
  running: z.boolean(),
  /** The latest run started from this page (also before its folder exists). */
  current: makerRunSchema.nullable(),
  /** Every .takt/make/ folder, newest first. */
  runs: z.array(makerRunSchema),
  /** The job's last log lines, when it failed. */
  log: z.array(z.string()),
});
export type MakerState = z.infer<typeof makerStateSchema>;

/** Where a file of the result would go, and what is there now. */
export const installFileSchema = z.object({
  path: z.string(),
  status: z.enum(["new", "same", "changed"]),
  /** A layer below the target with the same name, which this file would hide for every workflow (facets, workflows). */
  shadows: z.object({ layer: z.enum(["user", "builtin"]), same: z.boolean() }).nullable(),
});
export type InstallFile = z.infer<typeof installFileSchema>;
export const installPreviewSchema = z.object({ target: z.string(), files: z.array(installFileSchema) });
export type InstallPreview = z.infer<typeof installPreviewSchema>;

const okMessage = z.object({ ok: z.boolean(), message: z.string() });
const makerStartFields = { base: makerBaseSchema, request: z.string().trim().min(1).max(12_000) };
const makerIdField = { id: z.string().min(1).max(100) };
const makerInstallFields = { ...makerIdField, global: z.boolean() };
const makerReadFields = { ...makerIdField, file: z.string().min(1).max(500) };
const initFields = {
  name: z.string().min(1).max(100).regex(NEW_WORKFLOW_NAME),
  description: z.string().max(500),
  steps: z.number().int().min(1).max(20),
  template: z.enum(["minimal", "faceted"]),
  global: z.boolean(),
};
const initOutput = commandOutputSchema.extend({ path: z.string().nullable() });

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
  workflow_init: { input: cwdInput.extend(initFields).strict(), output: initOutput },
  maker_state: { input: cwdInput, output: makerStateSchema, experimental_retryable: true },
  maker_start: { input: cwdInput.extend(makerStartFields).strict(), output: okMessage },
  maker_stop: { input: cwdInput, output: okMessage },
  maker_read: { input: cwdInput.extend(makerReadFields).strict(), output: z.object({ content: z.string(), path: z.string() }), experimental_retryable: true },
  maker_install_preview: { input: cwdInput.extend(makerInstallFields).strict(), output: installPreviewSchema, experimental_retryable: true },
  maker_install: { input: cwdInput.extend({ ...makerInstallFields, overwrite: z.boolean() }).strict(), output: okMessage.extend({ written: z.array(z.string()), backups: z.array(z.string()) }) },
  maker_delete: { input: cwdInput.extend(makerIdField).strict(), output: okMessage },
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
  workflow_init: { input: projectInput.extend(initFields), output: initOutput },
  maker_state: { input: projectInput, output: makerStateSchema },
  maker_start: { input: projectInput.extend(makerStartFields), output: okMessage },
  maker_stop: { input: projectInput, output: okMessage },
  maker_read: { input: projectInput.extend(makerReadFields), output: z.object({ content: z.string(), path: z.string() }) },
  maker_install_preview: { input: projectInput.extend(makerInstallFields), output: installPreviewSchema },
  maker_install: { input: projectInput.extend({ ...makerInstallFields, overwrite: z.boolean() }), output: okMessage.extend({ written: z.array(z.string()), backups: z.array(z.string()) }) },
  maker_delete: { input: projectInput.extend(makerIdField), output: okMessage },
};

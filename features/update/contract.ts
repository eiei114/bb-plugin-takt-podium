// update: TAKT itself (version, install, update, rollback) and its managed SDKs.
//
// Host methods run on the machine that owns the project; RPC methods are the
// same calls with a bb project id instead of a checkout path.
import { z } from "zod";

export const jobStatusSchema = z.object({
  running: z.boolean(),
  mode: z.string().nullable(),
  pid: z.number().nullable(),
  startedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  tail: z.array(z.string()),
});
export type UpdateJobStatus = z.infer<typeof jobStatusSchema>;

export const taktInstallSchema = z.object({
  /** The command name searched on PATH (takt, takt-mcp, takt-acp, takt-acp-bb). */
  command: z.string(),
  /** The PATH entry that matched. */
  path: z.string(),
  /** Where the entry really points (symlinks resolved), when that could be read. */
  realPath: z.string().nullable(),
  /** The takt package directory behind it, when there is one. */
  root: z.string().nullable(),
  version: z.string().nullable(),
  /** The first match for its command: the one that runs. */
  active: z.boolean(),
  /** "npm" global install, "mise" shim or install, "plugin" (takt-acp-bb), or "other". */
  via: z.enum(["npm", "mise", "plugin", "other"]),
  note: z.string().nullable(),
});
export type TaktInstall = z.infer<typeof taktInstallSchema>;

export const activeWorkSchema = z.object({
  /** Detached `takt run` / `takt watch` jobs started from this plugin that are still alive. */
  runners: z.array(z.string()),
  /** Tasks of this project that are running now. */
  tasks: z.array(z.string()),
});

export const updateCheckSchema = z.object({
  installed: z.string().nullable(),
  latest: z.string().nullable(),
  available: z.boolean(),
  /** Recent versions on the registry, newest last. */
  versions: z.array(z.string()),
  checkedAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type UpdateCheck = z.infer<typeof updateCheckSchema>;

export const checkResultSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "warn", "fail", "skip"]),
  detail: z.string(),
});
export type UpdateCheckResult = z.infer<typeof checkResultSchema>;

export const updateStateSchema = z.object({
  action: z.enum(["update", "rollback"]),
  from: z.string().nullable(),
  to: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  /** running until the job ends; then ok (everything passed), warn (updated, a check needs a look) or failed. */
  phase: z.enum(["running", "ok", "warn", "failed"]),
  /** Step the job failed in, from its log: "npm" or "sdk". */
  failedStep: z.string().nullable(),
  checks: z.array(checkResultSchema),
  message: z.string().nullable(),
});
export type UpdateState = z.infer<typeof updateStateSchema>;

export const updateStatusSchema = z.object({
  root: z.string().nullable(),
  version: z.string().nullable(),
  /** Where `takt` on PATH resolves to (the PATH entry). */
  binary: z.string().nullable(),
  /** The PATH the plugin's host uses to find these. */
  installs: z.array(taktInstallSchema),
  warnings: z.array(z.string()),
  /** npm global prefix that owns the active install, when it is an npm global install. */
  prefix: z.string().nullable(),
  npm: z.object({ path: z.string().nullable(), version: z.string().nullable(), error: z.string().nullable() }),
  /** Why the update button is unavailable, or null when updating is possible. */
  cannotUpdate: z.string().nullable(),
  language: z.enum(["ja", "en"]),
  activeWork: activeWorkSchema,
  state: updateStateSchema.nullable(),
  /** Version the last update came from, when the installed one is the one it installed. */
  rollbackTo: z.string().nullable(),
});
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

export const changelogEntrySchema = z.object({
  text: z.string(),
  breaking: z.boolean(),
  /** What in the user's setup the entry seems to touch ("provider: opencode"…). */
  affects: z.array(z.string()),
});
export const changelogSchema = z.object({
  versions: z.array(
    z.object({
      version: z.string(),
      date: z.string().nullable(),
      sections: z.array(z.object({ heading: z.string(), entries: z.array(changelogEntrySchema) })),
    }),
  ),
  source: z.string().nullable(),
  lang: z.enum(["ja", "en"]),
  error: z.string().nullable(),
});
export type Changelog = z.infer<typeof changelogSchema>;

export const sdkRowSchema = z.object({
  provider: z.string(),
  /** ready, stale (TAKT pins another version), missing (not installed or failed its integrity check). */
  state: z.enum(["ready", "stale", "missing"]),
  cause: z.string().nullable(),
  sizeMb: z.number().nullable(),
  packages: z.array(z.object({ name: z.string(), installed: z.string().nullable(), pinned: z.string().nullable() })),
});
export type SdkRow = z.infer<typeof sdkRowSchema>;
export const sdkStatusSchema = z.object({ providers: z.array(sdkRowSchema), error: z.string().nullable() });

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const startInput = z
  .object({
    cwd: z.string().min(1),
    action: z.enum(["update", "rollback"]),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    /** Start even though runs are active. */
    force: z.boolean().default(false),
  })
  .strict();
const startOutput = z.object({ ok: z.boolean(), error: z.string().nullable(), blockers: z.array(z.string()), job: jobStatusSchema.nullable() });
const jobOutput = z.object({ job: jobStatusSchema, state: updateStateSchema.nullable() });
const sdkProvider = z.enum(["claude-sdk", "codex", "opencode", "pi", "deepseek-harness"]);
const sdkStartInput = z.object({ cwd: z.string().min(1), provider: sdkProvider, action: z.enum(["install", "update"]) }).strict();
const sdkStartOutput = z.object({ ok: z.boolean(), error: z.string().nullable(), job: jobStatusSchema.nullable() });

export const updateHostMethods = {
  update_status: { input: cwdInput, output: updateStatusSchema },
  update_check: { input: z.object({ cwd: z.string().min(1), refresh: z.boolean().default(false) }).strict(), output: updateCheckSchema },
  update_changelog: {
    input: z.object({ cwd: z.string().min(1), from: z.string(), to: z.string() }).strict(),
    output: changelogSchema,
  },
  update_start: { input: startInput, output: startOutput },
  update_job: { input: cwdInput, output: jobOutput },
  sdk_status: { input: cwdInput, output: sdkStatusSchema },
  sdk_start: { input: sdkStartInput, output: sdkStartOutput },
  sdk_job: { input: z.object({ cwd: z.string().min(1), provider: sdkProvider }).strict(), output: z.object({ job: jobStatusSchema }) },
};

const projectInput = z.object({ projectId: z.string().min(1) });

export const updateRpcMethods = {
  update_status: { input: projectInput, output: updateStatusSchema },
  update_check: { input: projectInput.extend({ refresh: z.boolean().default(false) }), output: updateCheckSchema },
  /** For a badge elsewhere: a cached check only, never an error. */
  update_badge: {
    input: projectInput,
    output: z.object({ available: z.boolean(), installed: z.string().nullable(), latest: z.string().nullable() }),
  },
  update_changelog: { input: projectInput.extend({ from: z.string(), to: z.string() }), output: changelogSchema },
  update_start: {
    input: projectInput.extend({
      action: z.enum(["update", "rollback"]),
      version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
      force: z.boolean().default(false),
    }),
    output: startOutput,
  },
  update_job: { input: projectInput, output: jobOutput },
  sdk_status: { input: projectInput, output: sdkStatusSchema },
  sdk_start: { input: projectInput.extend({ provider: sdkProvider, action: z.enum(["install", "update"]) }), output: sdkStartOutput },
  sdk_job: { input: projectInput.extend({ provider: sdkProvider }), output: z.object({ job: jobStatusSchema }) },
};

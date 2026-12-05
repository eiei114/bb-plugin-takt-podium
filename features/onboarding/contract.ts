// Onboarding (はじめに): what a person needs before TAKT works from the page,
// on the project's machine, step by step — TAKT itself, its first-run setup
// (language, provider, model), the provider's SDK, this project's .takt/ and
// a first task.
//
// TAKT asks the first-run questions only on a terminal; every command the
// plugin runs has no TTY, so without this a fresh TAKT never gets its
// config.yaml and runtime.yaml.
import { z } from "zod";

/** The providers TAKT's first-run setup offers, in its order. */
export const SETUP_PROVIDERS = ["claude-sdk", "claude-headless", "claude-terminal", "codex", "opencode", "cursor", "copilot", "kiro", "pi", "deepseek-harness", "devin"] as const;
export type SetupProvider = (typeof SETUP_PROVIDERS)[number];

export const onboardingStatusSchema = z.object({
  takt: z.object({
    installed: z.boolean(),
    version: z.string().nullable(),
    /** Older than the TAKT this plugin is made for. */
    tooOld: z.boolean(),
    minimum: z.string(),
  }),
  setup: z.object({
    configDirectory: z.string(),
    /** ~/.takt/config.yaml: TAKT's sign that its first-run setup was done. */
    done: z.boolean(),
    language: z.string().nullable(),
    /** The default provider and model: runtime.yaml's default profile, else config.yaml's (older setups). */
    provider: z.string().nullable(),
    model: z.string().nullable(),
    /** runtime.yaml exists and already names a default profile (kept as it is by the setup). */
    runtimeActive: z.boolean(),
    /** TAKT's model suggestions per provider, for the setup form (empty when TAKT cannot be read). */
    candidates: z.record(z.string(), z.array(z.string())),
  }),
  project: z.object({
    root: z.string(),
    git: z.boolean(),
    /** .takt/ in the project (TAKT makes it on its first command there). */
    takt: z.boolean(),
    /** A task or run exists. */
    used: z.boolean(),
  }),
  /** Everything needed to run a task is there (the SDK is checked on the page). */
  ready: z.boolean(),
});
export type OnboardingStatus = z.infer<typeof onboardingStatusSchema>;

const setupFields = {
  language: z.enum(["ja", "en"]),
  provider: z.enum(SETUP_PROVIDERS),
  model: z.string().trim().min(1).max(200),
};
const okMessage = z.object({ ok: z.boolean(), message: z.string() });

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const projectInput = z.object({ projectId: z.string().min(1) });

export const onboardingHostMethods = {
  onboarding_status: { input: cwdInput, output: onboardingStatusSchema, experimental_retryable: true },
  onboarding_setup: { input: cwdInput.extend(setupFields).strict(), output: okMessage },
  onboarding_project_init: { input: cwdInput, output: okMessage },
};

export const onboardingRpcMethods = {
  onboarding_status: { input: projectInput, output: onboardingStatusSchema },
  onboarding_setup: { input: projectInput.extend(setupFields), output: okMessage },
  onboarding_project_init: { input: projectInput, output: okMessage },
};

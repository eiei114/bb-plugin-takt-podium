// Onboarding on the project's machine: where TAKT stands, its first-run setup
// without a terminal, and this project's .takt/.
//
// The setup does what `takt`'s first run does after its three questions
// (infra/config/global/initialization.js): runtime.yaml with a `default`
// profile of the chosen provider and model, then config.yaml copied from the
// chosen language's template. config.yaml is written last: it is TAKT's sign
// that the setup is done, so a failure leaves the setup to do again.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "yaml";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { findTaktRoot, installedTaktVersion, runCommand } from "../../lib/host-lib.js";
import { tr } from "../../lib/lang.js";
import { taktConfigDirectory } from "../../lib/role-effort.mjs";
import { parseJsonOutput, runTaktNode } from "../update/takt-node.js";
import { SETUP_PROVIDERS, type OnboardingStatus, type onboardingHostMethods } from "./contract.js";

/** The TAKT this plugin is made for (its internals and commands). */
const MINIMUM_TAKT = "0.78.0";

function olderThan(version: string, minimum: string): boolean {
  const parse = (value: string) => value.split("-")[0]!.split(".").map((part) => Number(part) || 0);
  const [a, b] = [parse(version), parse(minimum)];
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) < (b[index] ?? 0);
  }
  return false;
}

type Obj = Record<string, unknown>;

function readYaml(path: string): Obj | null {
  try {
    const value = yaml.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" ? (value as Obj) : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function nonEmptyDir(path: string): boolean {
  try {
    return statSync(path).isDirectory() && readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

const CANDIDATES_SCRIPT = String.raw`
import * as path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[1];
const providers = JSON.parse(process.argv[2]);
const module = await import(pathToFileURL(path.join(root, "dist", "infra/providers/model-candidates.js")).href);
const result = {};
for (const provider of providers) {
  try {
    result[provider] = module.getExecModelCandidates(provider);
  } catch {
    result[provider] = [];
  }
}
process.stdout.write(JSON.stringify(result));
`;

async function modelCandidates(): Promise<Record<string, string[]>> {
  const run = await runTaktNode(CANDIDATES_SCRIPT, [JSON.stringify(SETUP_PROVIDERS)], undefined, 20_000);
  return parseJsonOutput<Record<string, string[]>>(run) ?? {};
}

async function isGitRepository(cwd: string): Promise<boolean> {
  try {
    const result = await runCommand("git", ["rev-parse", "--is-inside-work-tree"], { cwd, timeoutMs: 10_000 });
    return result.exitCode === 0 && result.output.trim().endsWith("true");
  } catch {
    return existsSync(join(cwd, ".git"));
  }
}

export async function onboardingStatus(cwd: string): Promise<OnboardingStatus> {
  const root = findTaktRoot();
  const version = root ? installedTaktVersion(root) : null;
  const tooOld = version !== null && olderThan(version, MINIMUM_TAKT);
  const configDirectory = taktConfigDirectory();
  const config = readYaml(join(configDirectory, "config.yaml"));
  const done = existsSync(join(configDirectory, "config.yaml"));
  const runtime = readYaml(join(configDirectory, "runtime.yaml"));
  const section = runtime?.provider && typeof runtime.provider === "object" ? (runtime.provider as Obj) : null;
  const defaults = section?.defaults && typeof section.defaults === "object" ? (section.defaults as Obj) : null;
  const profiles = section?.profiles && typeof section.profiles === "object" ? (section.profiles as Obj) : {};
  const profileName = text(defaults?.profile);
  const profile = profileName && profiles[profileName] && typeof profiles[profileName] === "object" ? (profiles[profileName] as Obj) : null;
  const provider = text(profile?.provider) ?? text(config?.provider);
  const model = text(profile?.model) ?? text(config?.model);
  const [git, candidates] = await Promise.all([isGitRepository(cwd), root && !done ? modelCandidates() : Promise.resolve({})]);
  const takt = existsSync(join(cwd, ".takt"));
  const used = nonEmptyDir(join(cwd, ".takt", "runs")) || existsSync(join(cwd, ".takt", "tasks.yaml")) || nonEmptyDir(join(cwd, ".takt", "tasks"));
  return {
    takt: { installed: root !== null, version, tooOld, minimum: MINIMUM_TAKT },
    setup: { configDirectory, done, language: text(config?.language), provider, model, runtimeActive: defaults !== null, candidates },
    project: { root: cwd, git, takt, used },
    ready: root !== null && !tooOld && done && git && takt,
  };
}

// The first-run setup, run against the installed TAKT in a child process.
// stdin: {language, provider, model}. stdout: {runtime, backup, configPath, runtimePath}.
const SETUP_SCRIPT = String.raw`
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const root = process.argv[1];
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const paths = await load("infra/config/paths.js");
const resources = await load("infra/resources/index.js");
const requirements = await load("core/workflow/provider-model-requirements.js");
const constants = await load("infra/config/runtime-provider/constants.js");
const schema = await load("infra/config/runtime-provider/schema.js");
const YAML = createRequire(path.join(root, "package.json"))("yaml");

requirements.validateProviderModelRequirements(input.provider, input.model);
const dir = paths.getGlobalConfigDir();
fs.mkdirSync(dir, { recursive: true });
const configPath = paths.getGlobalConfigPath();
if (fs.existsSync(configPath)) throw new Error("ALREADY " + configPath);
const template = path.join(resources.getLanguageResourcesDir(input.language), "config.yaml");
if (!fs.existsSync(template)) throw new Error("No config.yaml template for " + input.language + ": " + template);

function writeAtomic(file, content) {
  fs.writeFileSync(file + ".tmp", content);
  fs.renameSync(file + ".tmp", file);
}
const section = {
  defaults: { profile: constants.DEFAULT_PROFILE_NAME },
  profiles: { [constants.DEFAULT_PROFILE_NAME]: { provider: input.provider, model: input.model } },
};
const runtimePath = path.join(dir, constants.RUNTIME_PROVIDER_FILENAME);
let runtime = "created";
let backup = null;
if (!fs.existsSync(runtimePath)) {
  const content = { version: constants.RUNTIME_PROVIDER_VERSION, provider: section };
  schema.RuntimeProviderFileSchema.parse(content);
  writeAtomic(runtimePath, YAML.stringify(content));
} else {
  const before = fs.readFileSync(runtimePath, "utf8");
  const doc = YAML.parseDocument(before);
  const data = doc.toJS() || {};
  if (data.provider && data.provider.defaults) {
    runtime = "kept";
  } else {
    // A runtime.yaml without a provider section (TAKT writes one for older setups): add it.
    if (data.provider && data.provider.profiles && data.provider.profiles[constants.DEFAULT_PROFILE_NAME]) {
      doc.setIn(["provider", "defaults"], { profile: constants.DEFAULT_PROFILE_NAME });
    } else if (data.provider) {
      doc.setIn(["provider", "defaults"], section.defaults);
      doc.setIn(["provider", "profiles", constants.DEFAULT_PROFILE_NAME], section.profiles[constants.DEFAULT_PROFILE_NAME]);
    } else {
      doc.set("provider", section);
    }
    if (!doc.has("version")) doc.set("version", constants.RUNTIME_PROVIDER_VERSION);
    schema.RuntimeProviderFileSchema.parse(doc.toJS());
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
    backup = runtimePath + ".bak." + stamp;
    fs.copyFileSync(runtimePath, backup);
    writeAtomic(runtimePath, String(doc));
    runtime = "added";
  }
}
fs.copyFileSync(template, configPath);
process.stdout.write(JSON.stringify({ runtime: runtime, backup: backup, configPath: configPath, runtimePath: runtimePath }));
`;

export async function onboardingSetup(input: { language: "ja" | "en"; provider: string; model: string }): Promise<{ ok: boolean; message: string }> {
  if (!findTaktRoot()) return { ok: false, message: tr("先に TAKT をインストールしてください", "Install TAKT first") };
  const run = await runTaktNode(SETUP_SCRIPT, [], JSON.stringify(input), 30_000);
  const result = parseJsonOutput<{ runtime: "created" | "added" | "kept"; backup: string | null; configPath: string; runtimePath: string }>(run);
  if (!run.ok || !result) {
    // Node prints the throwing source line first; the message is on the line that starts with "<Name>Error: ".
    const thrown = run.stderr.split(/\r?\n/).find((line) => /^[A-Za-z]*Error: /.test(line));
    const reason = (thrown ?? run.error ?? run.stderr.trim().split(/\r?\n/).at(-1) ?? "").replace(/^[A-Za-z]*Error:\s*/, "").trim();
    if (reason.startsWith("ALREADY")) return { ok: false, message: tr("TAKT の初期設定はすでに済んでいます", "TAKT is already set up") };
    return { ok: false, message: tr(`初期設定に失敗しました: ${reason || "不明なエラー"}`, `The setup failed: ${reason || "unknown error"}`) };
  }
  const runtimeNote =
    result.runtime === "kept"
      ? tr("runtime.yaml にはすでに既定のプロバイダがあるので、そのまま使います（設定タブで変えられます）。", "runtime.yaml already names a default provider, so it is kept (change it in Settings).")
      : result.runtime === "added"
        ? tr(`runtime.yaml に既定のプロバイダを足しました（元のファイルは ${result.backup} ）。`, `Added the default provider to runtime.yaml (the previous file is ${result.backup}).`)
        : tr(`${result.runtimePath} を作りました。`, `Created ${result.runtimePath}.`);
  return {
    ok: true,
    message: tr(`初期設定ができました。${result.configPath} を作り、既定を ${input.provider} / ${input.model} にしました。${runtimeNote}`, `Set up. Created ${result.configPath}, with ${input.provider} / ${input.model} as the default. ${runtimeNote}`),
  };
}

const PROJECT_INIT_SCRIPT = String.raw`
import * as path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[1];
const cwd = process.argv[2];
const module = await import(pathToFileURL(path.join(root, "dist", "infra/config/global/initialization.js")).href);
module.initProjectDirs(cwd);
process.stdout.write(JSON.stringify({ ok: true }));
`;

export async function onboardingProjectInit(cwd: string): Promise<{ ok: boolean; message: string }> {
  if (!findTaktRoot()) return { ok: false, message: tr("先に TAKT をインストールしてください", "Install TAKT first") };
  const run = await runTaktNode(PROJECT_INIT_SCRIPT, [cwd], undefined, 20_000);
  if (!run.ok || !existsSync(join(cwd, ".takt"))) {
    return { ok: false, message: tr(`.takt/ を作れませんでした: ${run.error ?? run.stderr.trim().split("\n").at(-1) ?? ""}`, `Could not create .takt/: ${run.error ?? run.stderr.trim().split("\n").at(-1) ?? ""}`) };
  }
  return { ok: true, message: tr(".takt/ を作りました（TAKT の .gitignore 付き）", "Created .takt/ (with TAKT's .gitignore)") };
}

export function onboardingHostHandlers(): HostHandlersFor<typeof onboardingHostMethods> {
  return {
    onboarding_status: ({ cwd }) => onboardingStatus(cwd),
    onboarding_setup: ({ language, provider, model }) => onboardingSetup({ language, provider, model }),
    onboarding_project_init: ({ cwd }) => onboardingProjectInit(cwd),
  };
}

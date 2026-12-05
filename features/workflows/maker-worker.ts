// The Workflow Maker job: a child node process that runs TAKT's builtin
// workflow-maker workflow without its TUI, the way `takt make` does after /go:
//
//   1. planWorkflowMakerArtifact / materializeWorkflowMakerArtifact: a fresh
//      .takt/make/<timestamp>/ with the base workflow (new, or a copy of an
//      existing one and everything it references)
//   2. runWorkflowExecution of builtins/<lang>/workflows/workflow-maker.yaml in
//      that directory, with the person's request as the task (create → review
//      → fix, up to the workflow's max_steps), output silent, no questions
//
// Nothing outside .takt/make/<timestamp>/ changes; installing the result is a
// separate step on the page. Progress goes to `out` (and runs/<id>.json) as
// JSON, replaced atomically. The input is read from BB_TAKT_INPUT_FILE.
//
// MAKER_SOURCE is plain JavaScript in String.raw: keep backticks and
// dollar-brace out of it. TAKT internals: a failed import ends the job with the
// error in the result.
export const MAKER_SOURCE = String.raw`
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const input = JSON.parse(fs.readFileSync(process.env.BB_TAKT_INPUT_FILE, "utf8"));
const root = process.env.BB_TAKT_ROOT;
const cwd = input.cwd;
const ja = input.uiLang === "ja";
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);

const state = {
  id: null,
  artifactRoot: null,
  workflowName: input.base.kind === "new" ? input.base.name : null,
  rootWorkflowPath: null,
  base: input.base.kind === "new" ? null : input.base.name,
  request: input.request,
  phase: "planning",
  step: null,
  iteration: null,
  maxSteps: null,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  error: null,
  reportDirectory: null,
  notes: [],
};

function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", text);
  fs.renameSync(file + ".tmp", file);
}
function save() {
  state.updatedAt = new Date().toISOString();
  const text = JSON.stringify(state, null, 1);
  write(input.out, text);
  if (state.id) write(path.join(input.runsDir, state.id + ".json"), text);
}
function note(text) {
  if (!text) return;
  state.notes.push(String(text).slice(0, 400));
  if (state.notes.length > 20) state.notes.splice(0, state.notes.length - 20);
}

function taskText(plan, base) {
  const rootFile = path.relative(plan.artifactRoot, plan.rootWorkflowPath).split(path.sep).join("/");
  const lines = [];
  if (ja) {
    lines.push(base.kind === "new" ? "新しい TAKT ワークフロー「" + base.name + "」を作成してください。" : "既存の TAKT ワークフロー「" + base.workflow.name + "」を改修してください。");
    lines.push("");
    lines.push("- 成果物ディレクトリ: このディレクトリ（作業ディレクトリ）");
    lines.push("- root workflow: " + rootFile);
    if (base.kind === "existing") lines.push("- 元のワークフロー: " + base.workflow.path + "（" + base.workflow.source + "）。参照しているファイルごと、このディレクトリにコピー済みです。元のファイルは変更しないでください。");
    lines.push("");
    lines.push("## 依頼内容");
  } else {
    lines.push(base.kind === "new" ? "Create a new TAKT workflow named \"" + base.name + "\"." : "Revise the existing TAKT workflow \"" + base.workflow.name + "\".");
    lines.push("");
    lines.push("- Artifact directory: this directory (the working directory)");
    lines.push("- Root workflow: " + rootFile);
    if (base.kind === "existing") lines.push("- Original workflow: " + base.workflow.path + " (" + base.workflow.source + "), copied here with every file it references. Do not change the original files.");
    lines.push("");
    lines.push("## Request");
  }
  lines.push("");
  lines.push(input.request.trim());
  return lines.join("\n");
}

async function main() {
  save();
  const config = await load("infra/config/index.js");
  const artifact = await load("features/workflowMaker/artifact.js");
  const execution = await load("features/tasks/execute/workflowExecutionApi.js");
  let base;
  if (input.base.kind === "new") {
    base = { kind: "new", name: input.base.name };
  } else {
    const entry = config.listWorkflowEntries(cwd).find((item) => item.name === input.base.name);
    if (!entry) throw new Error((ja ? "ワークフローが見つかりません: " : "Workflow not found: ") + input.base.name);
    base = { kind: "existing", workflow: { name: entry.name, path: entry.path, source: entry.source } };
  }
  const plan = await artifact.planWorkflowMakerArtifact({ projectDir: cwd, base: base });
  state.id = path.basename(plan.artifactRoot);
  state.artifactRoot = plan.artifactRoot;
  state.workflowName = plan.workflowName;
  state.rootWorkflowPath = plan.rootWorkflowPath;
  await artifact.materializeWorkflowMakerArtifact(plan);
  state.phase = "running";
  save();
  const lang = config.resolveWorkflowConfigValue(cwd, "language");
  const task = taskText(plan, base);
  const result = await execution.runWorkflowExecution({
    task: task,
    cwd: plan.artifactRoot,
    projectCwd: cwd,
    workflowIdentifier: path.join(config.getBuiltinWorkflowsDir(lang), "workflow-maker.yaml"),
    outputMode: "silent",
    interactiveUserInput: false,
    interactiveMetadata: { confirmed: true, task: task },
    eventSink: (event) => {
      try {
        if (event.type === "run_started") state.reportDirectory = event.reportDirectory;
        else if (event.type === "step_started") {
          state.step = event.step;
          state.iteration = event.iteration;
          state.maxSteps = typeof event.maxSteps === "number" ? event.maxSteps : null;
        } else if (event.type === "step_completed") note(event.step + ": " + event.status);
        else if (event.type === "rate_limited" || event.type === "blocked") note(event.message);
        else if (event.type === "progress" && event.level === "warn") note(event.message);
        else return;
        save();
      } catch (error) {
        // Progress is best effort.
      }
    },
  });
  if (result.reportDirectory) state.reportDirectory = result.reportDirectory;
  state.phase = result.success ? "completed" : "failed";
  if (!result.success) state.error = result.reason || result.lastMessage || (ja ? "Workflow Maker が完了しませんでした" : "Workflow Maker did not complete");
  state.finishedAt = new Date().toISOString();
  save();
}

main().then(
  () => process.exit(0),
  (error) => {
    state.phase = "failed";
    state.error = message(error);
    state.finishedAt = new Date().toISOString();
    try {
      save();
    } catch (saveError) {
      process.stderr.write(message(saveError) + "\n");
    }
    process.stderr.write(message(error) + "\n");
    process.exit(1);
  },
);
`;

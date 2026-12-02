// The advisor job: a child node process that reviews pending tasks with the
// installed TAKT's own functions.
//
//   1. One call to TAKT's assistant provider (initializeSession "interactive",
//      callAIWithRetry, read-only tools) with every pending task a person wrote
//      and the manager's workflow candidates (resolveManagerWorkflowSelection):
//      workflow, concerns, split, rewrite or not; queue notes and order.
//   2. For each task that needs it, TAKT's /go summary prompt
//      (buildSummaryPrompt) for the recommended workflow: the rewritten order.
//
// Progress and results go to BB_TAKT_INPUT.out (JSON, replaced atomically).
// Names other page actions ask for while it runs are read from requests.json
// next to it and reviewed in another pass. Nothing in the project changes.
//
// ADVISOR_SOURCE is plain JavaScript in String.raw: keep backticks and
// dollar-brace out of it. TAKT internals: an import that fails ends the job
// with the error in the result.
export const ADVISOR_SOURCE = String.raw`
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const input = JSON.parse(process.env.BB_TAKT_INPUT || "{}");
const root = process.env.BB_TAKT_ROOT;
const cwd = input.cwd;
const out = input.out;
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);
const FENCE = String.fromCharCode(96).repeat(3);
const MAX_INSTRUCTION = 8000;

function now() {
  return new Date().toISOString();
}
function save(state) {
  state.updatedAt = now();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, out);
}
function fingerprint(instruction, workflow) {
  return crypto.createHash("sha256").update((workflow || "") + "\u0000" + (instruction || "")).digest("hex").slice(0, 16);
}
function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function clip(text, limit, ja) {
  return text.length > limit ? text.slice(0, limit) + (ja ? "\n…（以下略）" : "\n… (truncated)") : text;
}

/** The task's instruction as TAKT reads it: order.md, content_file, or inline content. */
function instructionOf(record) {
  if (record.task_dir) {
    const dir = path.resolve(cwd, record.task_dir);
    const allowed = path.resolve(cwd, ".takt", "tasks") + path.sep;
    if (!dir.startsWith(allowed)) return null;
    const file = path.join(dir, "order.md");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  }
  if (record.content_file) {
    const file = path.resolve(cwd, record.content_file);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  }
  return typeof record.content === "string" ? record.content : null;
}

/** Tasks a person wrote: not owned by a goal, not merge / PR-review / caccia work. */
function advisable(record) {
  return record.status === "pending"
    && record.deletion === undefined
    && record.goal_id === undefined
    && record.merge_task !== true
    && record.source !== "pr_review"
    && record.caccia_execution_source === undefined;
}

function parseJson(text) {
  const blocks = [];
  const pattern = new RegExp(FENCE + "(?:json)?\\s*\\n([\\s\\S]*?)" + FENCE, "g");
  let match;
  while ((match = pattern.exec(text)) !== null) blocks.push(match[1]);
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) blocks.push(text.slice(first, last + 1));
  for (const block of blocks.reverse()) {
    try {
      return JSON.parse(block);
    } catch (error) {
      // Try the next candidate.
    }
  }
  return null;
}

/** Names other page actions asked for while this job ran; "*" means every task. */
function takeRequests() {
  const file = path.join(path.dirname(out), "requests.json");
  const taking = file + ".taking";
  try {
    fs.renameSync(file, taking);
  } catch (error) {
    return null;
  }
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(taking, "utf8"));
  } catch (error) {
    list = [];
  }
  fs.rmSync(taking, { force: true });
  if (!Array.isArray(list) || list.length === 0) return null;
  return list.includes("*") ? [] : Array.from(new Set(list.filter((name) => typeof name === "string")));
}

function strings(value, limit) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim() !== "").map((item) => item.trim()).slice(0, limit) : [];
}

function analysisSystemPrompt(lang) {
  if (lang === "ja") {
    return [
      "あなたは TAKT のマネージャーです。人が書いた待機中のタスクを、takt run の前に見直します。",
      "各タスクの指示はワークフローに渡され、複数の AI エージェントが計画・実装・レビューを順に行います。",
      "",
      "## 各タスクについて判断すること",
      "- workflow: 候補から最も合うワークフローの名前。今のもので合っていれば同じ名前。",
      "- workflowReason: その理由を1文で。",
      "- rewrite: 指示を目的・範囲・受け入れ条件の揃った指示書に書き直すと実行が安定するなら true。すでに十分具体的なら false。",
      "- concerns: 実行前に人が知っておくべき問題（曖昧で解釈が割れる点、範囲が広すぎる、他のタスクとの重複・衝突、元に戻しにくい操作など）。最大3つ、各1文。なければ空配列。",
      "- split: 互いに独立した成果が1つのタスクに混ざっていて、分けた方が良い場合だけ、分けた各タスクの title（短い題）と instruction（そのタスクの指示）。それ以外は null。",
      "",
      "## キュー全体について",
      "- notes: 実行順、重複、同じファイルを触りそうなタスク同士の衝突などの助言。最大5つ、各1文。なければ空配列。",
      "- order: 推奨する実行順（タスク名の配列）。今の順で良ければ null。",
      "",
      "## 守ること",
      "- 指示から読み取れないことを断定しない。ユーザーが書いていない要件や作業を足さない。",
      "- リポジトリを調べてよいが、ファイルを変更しない。",
      "- 出力は次の形の JSON だけを " + FENCE + "json のコードブロックで返す。前置きは不要。",
      "",
      FENCE + "json",
      "{\"tasks\": [{\"name\": \"タスク名\", \"workflow\": \"default\", \"workflowReason\": \"…\", \"rewrite\": true, \"concerns\": [], \"split\": null}], \"notes\": [], \"order\": null}",
      FENCE,
    ].join("\n");
  }
  return [
    "You are TAKT's manager. Review the pending tasks people wrote, before takt run executes them.",
    "Each instruction goes to a workflow where several AI agents plan, implement and review in turn.",
    "",
    "## For each task",
    "- workflow: the best-fitting candidate workflow name (the current one if it fits).",
    "- workflowReason: one sentence why.",
    "- rewrite: true if restating the instruction as a task order with goal, scope and acceptance criteria would make the run more reliable; false if it is already specific.",
    "- concerns: what a person should know before running it (ambiguity, too broad, overlap or conflict with other tasks, hard-to-undo operations). At most 3, one sentence each. Empty array if none.",
    "- split: only when independent outcomes are mixed in one task, the parts as title (short) and instruction. Otherwise null.",
    "",
    "## For the queue",
    "- notes: advice on order, duplicates, tasks likely to touch the same files. At most 5, one sentence each.",
    "- order: recommended execution order (task names), or null if the current order is fine.",
    "",
    "## Rules",
    "- Do not assert what the instructions do not say. Do not add requirements or work the user did not ask for.",
    "- You may read the repository but must not change files.",
    "- Reply only with JSON of this shape in a " + FENCE + "json code block, no preface.",
    "",
    FENCE + "json",
    "{\"tasks\": [{\"name\": \"task-name\", \"workflow\": \"default\", \"workflowReason\": \"...\", \"rewrite\": true, \"concerns\": [], \"split\": null}], \"notes\": [], \"order\": null}",
    FENCE,
  ].join("\n");
}

function analysisPrompt(lang, candidates, tasks, targets) {
  const ja = lang === "ja";
  const lines = [ja ? "## ワークフローの候補" : "## Candidate workflows"];
  for (const candidate of candidates) {
    const parts = [candidate.usageDescription, candidate.description].filter((part) => typeof part === "string" && part.trim() !== "");
    lines.push("- " + candidate.name + (parts.length > 0 ? ": " + parts.join(" / ").replace(/\s+/g, " ").slice(0, 300) : ""));
  }
  lines.push("", ja ? "## 待機中のタスク（今の実行順）" : "## Pending tasks (current order)");
  tasks.forEach((task, index) => {
    const options = [
      (ja ? "ワークフロー: " : "workflow: ") + (task.workflow || (ja ? "（既定）" : "(default)")),
      "worktree: " + (task.record.worktree === false || task.record.worktree === undefined ? "no" : "yes"),
      "PR: " + (task.record.auto_pr ? "yes" : "no"),
    ];
    const mark = targets.has(task.name) ? "" : (ja ? " ［参考：見直し済み］" : " [context only: already reviewed]");
    lines.push("", "### " + (index + 1) + ". " + task.name + " (" + options.join(", ") + ")" + mark, clip(task.instruction, MAX_INSTRUCTION, ja));
  });
  if (targets.size < tasks.length) {
    lines.push("", ja
      ? "「参考」のタスクは判断の対象外です。tasks には参考以外のタスクだけを入れてください（notes と order はキュー全体について）。"
      : "Tasks marked context only are not to be judged: list only the others in tasks (notes and order cover the whole queue).");
  }
  return lines.join("\n");
}

function readPrevious() {
  try {
    return JSON.parse(fs.readFileSync(out, "utf8"));
  } catch (error) {
    return null;
  }
}

async function main() {
  const infra = await load("infra/task/index.js");
  const interactive = await load("features/interactive/index.js");
  const sessionModule = await load("features/interactive/sessionInitialization.js");
  const aiCaller = await load("features/interactive/aiCaller.js");
  const i18n = await load("shared/i18n/index.js");
  const preview = await load("infra/config/loaders/workflowPreview.js");
  const workflowLoader = await load("infra/config/loaders/workflowLoader.js");
  const managerSelection = await load("features/manager/workflowSelection.js");
  const managerConfig = await load("infra/config/managerConfig.js");
  const configModule = await load("infra/config/index.js");

  const ctx = sessionModule.initializeSession(cwd, "interactive");
  const lang = ctx.lang;
  const call = async (prompt, systemPrompt) => {
    const response = await aiCaller.callAIWithRetry(prompt, systemPrompt, ["Read", "Glob", "Grep"], cwd, Object.assign({}, ctx, { sessionId: undefined }), {
      outputMode: "silent",
      persistSession: false,
      permissionMode: "readonly",
      confirmManagedProvider: async () => false,
    });
    const result = response && response.result;
    if (!result) throw new Error(lang === "ja" ? "AI から応答がありませんでした" : "No response from the AI");
    if (!result.success) throw new Error(String(result.content || "AI call failed").slice(0, 500));
    return String(result.content || "");
  };
  const conversationLabel = i18n.getLabel("interactive.conversationLabel", lang);
  const noTranscript = i18n.getLabel("interactive.noTranscript", lang);
  const previewSteps = configModule.resolveConfigValues(cwd, ["interactivePreviewSteps"]).interactivePreviewSteps;

  /** Review the named tasks (every pending task a person wrote when empty) against the whole queue. */
  async function pass(names) {
    const runner = new infra.TaskRunner(cwd);
    const queue = [];
    for (const record of runner.store.read().tasks.filter(advisable)) {
      const instruction = instructionOf(record);
      if (instruction === null || instruction.trim() === "") continue;
      queue.push({ name: record.name, record: record, instruction: instruction, workflow: record.workflow || null });
    }
    const targets = new Set(queue.filter((task) => names.length === 0 || names.includes(task.name)).map((task) => task.name));
    const previous = readPrevious();
    const pendingNames = new Set(queue.map((task) => task.name));
    const state = {
      version: 1,
      startedAt: now(),
      updatedAt: now(),
      finishedAt: null,
      phase: "analyzing",
      provider: ctx.providerType,
      model: ctx.model || null,
      error: null,
      notes: previous && Array.isArray(previous.notes) ? previous.notes : [],
      order: null,
      // Earlier reviews of other tasks that are still pending stay.
      tasks: previous && Array.isArray(previous.tasks)
        ? previous.tasks.filter((task) => !targets.has(task.name) && pendingNames.has(task.name))
        : [],
    };
    const targetTasks = queue.filter((task) => targets.has(task.name));
    for (const task of targetTasks) {
      state.tasks.push({
        name: task.name,
        fingerprint: fingerprint(task.instruction, task.workflow),
        status: "analyzing",
        error: null,
        original: { instruction: task.instruction, workflow: task.workflow },
        recommendation: null,
        applied: false,
        dismissed: false,
      });
    }
    save(state);
    if (targetTasks.length === 0) {
      state.phase = "done";
      state.finishedAt = now();
      save(state);
      return;
    }

    const selection = managerSelection.resolveManagerWorkflowSelection(cwd, managerConfig.resolveManagerConfig(cwd), lang);
    const candidates = [];
    const known = new Set();
    const addCandidate = (name, usageDescription) => {
      if (!name || known.has(name)) return;
      const loaded = workflowLoader.loadWorkflowByIdentifier(name, cwd);
      if (!loaded) return;
      known.add(name);
      candidates.push({ name: name, description: loaded.description || "", usageDescription: usageDescription || "" });
    };
    for (const entry of selection.workflows || []) addCandidate(entry.name, entry.usageDescription);
    for (const task of queue) addCandidate(task.workflow || "default");

    // 1. One manager pass over the whole queue.
    let analysis = null;
    try {
      const text = await call(analysisPrompt(lang, candidates, queue, targets), analysisSystemPrompt(lang));
      analysis = parseJson(text);
      if (!analysis || !Array.isArray(analysis.tasks)) throw new Error((lang === "ja" ? "見直し結果を読み取れませんでした: " : "Could not read the review: ") + text.slice(0, 300));
    } catch (error) {
      state.error = message(error);
    }
    if (analysis) {
      state.notes = strings(analysis.notes, 5);
      const queueNames = queue.map((task) => task.name);
      const order = Array.isArray(analysis.order) ? analysis.order.filter((name, index, list) => queueNames.includes(name) && list.indexOf(name) === index) : null;
      state.order = order && order.length === queueNames.length && order.some((name, index) => name !== queueNames[index]) ? order : null;
    }

    // 2. Rewrite with TAKT's own /go summary prompt, for the recommended workflow.
    state.phase = "rewriting";
    for (const task of targetTasks) state.tasks.find((item) => item.name === task.name).status = "waiting";
    save(state);
    for (const task of targetTasks) {
      const entry = state.tasks.find((item) => item.name === task.name);
      const advice = analysis ? analysis.tasks.find((item) => item && item.name === task.name) : null;
      const recommendedWorkflow = advice && typeof advice.workflow === "string" && known.has(advice.workflow) ? advice.workflow : task.workflow;
      const split = advice && Array.isArray(advice.split)
        ? advice.split
          .filter((part) => part && typeof part.instruction === "string" && part.instruction.trim() !== "")
          .map((part) => ({ title: typeof part.title === "string" ? part.title.trim() : "", instruction: part.instruction.trim() }))
          .slice(0, 8)
        : [];
      const recommendation = {
        workflow: recommendedWorkflow,
        workflowReason: advice && typeof advice.workflowReason === "string" ? advice.workflowReason.trim() : "",
        instruction: null,
        concerns: advice ? strings(advice.concerns, 3) : [],
        split: split.length >= 2 ? split : null,
      };
      entry.recommendation = recommendation;
      // Without the manager's verdict, rewrite anyway: that is what /go would do.
      if (advice && advice.rewrite === false) {
        entry.status = "done";
        save(state);
        continue;
      }
      entry.status = "rewriting";
      save(state);
      try {
        const description = preview.getWorkflowDescription(recommendedWorkflow || "default", cwd, previewSteps, cwd);
        const workflowContext = {
          name: description.name,
          description: description.description,
          workflowStructure: description.workflowStructure,
          stepPreviews: description.stepPreviews,
        };
        const prompt = interactive.buildSummaryPrompt([{ role: "user", content: task.instruction }], false, lang, noTranscript, conversationLabel, workflowContext);
        const text = (await call(prompt, prompt)).trim();
        recommendation.instruction = text === "" || text === task.instruction.trim() ? null : text;
        entry.status = "done";
      } catch (error) {
        entry.status = "error";
        entry.error = message(error);
      }
      save(state);
    }
    state.phase = "done";
    state.finishedAt = now();
    save(state);
  }

  let names = Array.isArray(input.names) ? input.names : [];
  for (let round = 0; round < 20; round++) {
    await pass(names);
    const more = takeRequests();
    if (more === null) break;
    names = more;
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    try {
      const state = readPrevious() || { version: 1, startedAt: null, tasks: [], notes: [], order: null };
      state.phase = "failed";
      state.error = message(error);
      state.finishedAt = now();
      for (const task of state.tasks || []) {
        if (task.status === "analyzing" || task.status === "rewriting" || task.status === "waiting") task.status = "error";
      }
      save(state);
    } catch (inner) {
      // Nothing more to record.
    }
    console.error(message(error));
    process.exit(1);
  },
);
`;

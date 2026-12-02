// The inbox recommendation job: a child node process that asks TAKT's
// conversation-mode (assistant) provider for a recommended answer to each
// question routed to a person that came without one, so the inbox can offer
// "accept the recommendation" as the default.
//
// One call per repository (the questions of that repository together, with
// read-only tools so the AI can look at the code). Results are merged into
// BB_TAKT_INPUT.out keyed by question; a failed question is recorded too, so
// it is not retried on every inbox refresh. Nothing in TAKT changes.
//
// INBOX_SOURCE is plain JavaScript in String.raw: keep backticks and
// dollar-brace out of it.
export const INBOX_SOURCE = String.raw`
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const input = JSON.parse(process.env.BB_TAKT_INPUT || "{}");
const root = process.env.BB_TAKT_ROOT;
const out = input.out;
const load = (p) => import(pathToFileURL(path.join(root, "dist", p)).href);
const FENCE = String.fromCharCode(96).repeat(3);

function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function readOut() {
  try {
    return JSON.parse(fs.readFileSync(out, "utf8"));
  } catch (error) {
    return { recommendations: {} };
  }
}
function save(update) {
  const current = readOut();
  current.recommendations = Object.assign({}, current.recommendations || {}, update);
  current.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out + ".tmp", JSON.stringify(current, null, 1));
  fs.renameSync(out + ".tmp", out);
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
      // Next candidate.
    }
  }
  return null;
}

function systemPrompt(lang) {
  const shape = "{\"answers\": [{\"key\": \"...\", \"value\": \"...\", \"reason\": \"...\", \"confidence\": \"high\"}]}";
  if (lang === "ja") {
    return [
      "あなたは TAKT の manager の作業を見守る補佐役です。manager が人に確認してきた質問それぞれに、人がそのまま承認できるおすすめの回答を1つ用意します。",
      "- 選択肢がある質問は、value に選択肢の文字列をそのまま入れる。",
      "- 選択肢がない質問は、value に短い回答文を書く（そのまま manager に送られる）。",
      "- reason はなぜそれを勧めるかを1文で。リポジトリを読んで根拠にしてよい（変更はしない）。",
      "- confidence は high / medium / low。人にしか分からない情報（humanFact）や判断の材料が足りない場合は low にし、推測であることを reason に書く。",
      "- 指示や前提を創作しない。",
      "出力は次の JSON だけを " + FENCE + "json のコードブロックで返す。",
      FENCE + "json",
      shape,
      FENCE,
    ].join("\n");
  }
  return [
    "You assist a person who supervises TAKT's managers. For each question a manager asked the person, prepare one recommended answer the person can accept as is.",
    "- With options, value is one option, verbatim.",
    "- Without options, value is a short answer (sent to the manager as is).",
    "- reason: one sentence why. You may read the repository for evidence (do not change it).",
    "- confidence: high / medium / low. Use low for facts only the person knows (humanFact) or thin evidence, and say it is a guess.",
    "- Do not invent instructions or premises.",
    "Reply only with this JSON in a " + FENCE + "json code block.",
    FENCE + "json",
    shape,
    FENCE,
  ].join("\n");
}

function prompt(lang, questions) {
  const lines = [];
  for (const question of questions) {
    lines.push("## key: " + question.key);
    if (question.objective) lines.push((lang === "ja" ? "ゴール: " : "Goal: ") + question.objective);
    lines.push((lang === "ja" ? "種類: " : "Type: ") + [question.kind, question.questionType].filter(Boolean).join(" / "));
    if (question.options && question.options.length > 0) lines.push((lang === "ja" ? "選択肢: " : "Options: ") + question.options.map((option) => "「" + option + "」").join(" "));
    lines.push("", question.body.slice(0, 6000), "");
  }
  return lines.join("\n");
}

async function main() {
  const sessionModule = await load("features/interactive/sessionInitialization.js");
  const aiCaller = await load("features/interactive/aiCaller.js");
  const groups = new Map();
  for (const question of input.questions || []) {
    const list = groups.get(question.repositoryDirectory) || [];
    list.push(question);
    groups.set(question.repositoryDirectory, list);
  }
  for (const [cwd, questions] of groups) {
    const at = new Date().toISOString();
    try {
      const ctx = sessionModule.initializeSession(cwd, "interactive");
      const response = await aiCaller.callAIWithRetry(prompt(ctx.lang, questions), systemPrompt(ctx.lang), ["Read", "Glob", "Grep"], cwd, Object.assign({}, ctx, { sessionId: undefined }), {
        outputMode: "silent",
        persistSession: false,
        permissionMode: "readonly",
        confirmManagedProvider: async () => false,
      });
      const result = response && response.result;
      if (!result || !result.success) throw new Error(String((result && result.content) || "no response").slice(0, 300));
      const parsed = parseJson(String(result.content || ""));
      const answers = parsed && Array.isArray(parsed.answers) ? parsed.answers : [];
      const update = {};
      for (const question of questions) {
        const answer = answers.find((entry) => entry && entry.key === question.key);
        let value = answer && typeof answer.value === "string" ? answer.value.trim() : "";
        if (question.options && question.options.length > 0 && !question.options.includes(value)) {
          const near = question.options.find((option) => value.includes(option) || option.includes(value));
          value = near || "";
        }
        update[question.key] = value
          ? { value: value, reason: typeof answer.reason === "string" ? answer.reason.trim() : "", confidence: ["high", "medium", "low"].includes(answer.confidence) ? answer.confidence : "medium", at: at, provider: ctx.providerType, error: null }
          : { value: null, reason: "", confidence: null, at: at, provider: ctx.providerType, error: input.uiLang === "ja" ? "おすすめを作成できませんでした" : "Could not create a recommendation" };
      }
      save(update);
    } catch (error) {
      const update = {};
      for (const question of questions) update[question.key] = { value: null, reason: "", confidence: null, at: at, provider: null, error: message(error).slice(0, 300) };
      save(update);
    }
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(message(error));
    process.exit(1);
  },
);
`;

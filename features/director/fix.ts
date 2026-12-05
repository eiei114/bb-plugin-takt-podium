// 「AIで直す」: hand a problem the plugin shows (an old install on PATH, a
// failing check, a missing SDK, an invalid config, a failed task…) to the
// project's default agent — runtime.yaml's provider.defaults, as TAKT's own
// non-workflow agents use it — in an ordinary bb thread.
import type { ServerApi } from "../../lib/server-api.js";
import { CLAUDE_CODE_PROVIDER_ID, TAKT_PROVIDER_ID, threadProvider } from "../../lib/server-api.js";
import { tr } from "../../lib/lang.js";

/** TAKT provider → bb provider. Providers bb has no agent for go to the TAKT chat (its conversation-mode provider). */
function bbProvider(provider: string | null): string {
  if (!provider) return TAKT_PROVIDER_ID;
  if (provider === "pi") return "pi";
  if (provider === "codex") return "codex";
  if (provider.startsWith("claude")) return CLAUDE_CODE_PROVIDER_ID;
  return TAKT_PROVIDER_ID;
}

const BB_NAME: Record<string, string> = { pi: "Pi", codex: "Codex", [CLAUDE_CODE_PROVIDER_ID]: "Claude Code", [TAKT_PROVIDER_ID]: "TAKT" };

export interface FixAgent {
  /** null: bb's default agent (the machine's bb does not have the project's). */
  providerId: string | null;
  permissionMode?: "accept-edits";
  model: string | null;
  effort: string | null;
  label: string;
}

export async function fixAgent(api: ServerApi, projectId: string, cwd?: string): Promise<FixAgent> {
  const project = await api.resolveProject(projectId);
  const agent = await api.host.call("director_default_agent", { cwd: cwd ?? project.root }, { hostId: project.hostId }).catch(() => null);
  const wanted = bbProvider(agent?.provider ?? null);
  // As this machine's bb has it (Claude Code may be a Claude Profiles account; Pi takes no "accept-edits").
  const { providerId, displayName, available, ...permission } = await threadProvider(api.bb, wanted, project.hostId);
  if (available === false) {
    // Not in this bb (the TAKT chat is a custom agent one adds to bb): any agent can fix the problem, so bb's default one.
    const missing = BB_NAME[wanted] ?? wanted;
    return { providerId: null, model: null, effort: null, label: tr(`bb の既定のエージェント（${missing} は bb にないため）`, `bb's default agent (${missing} is not available in bb)`) };
  }
  // A model only means something to the agent it was configured for.
  const model = providerId === TAKT_PROVIDER_ID ? null : (agent?.model ?? null);
  const effort = providerId === TAKT_PROVIDER_ID ? null : (agent?.effort ?? null);
  const name = providerId === wanted ? (BB_NAME[providerId] ?? displayName ?? providerId) : (displayName ?? providerId);
  const label = [name, model, effort].filter(Boolean).join(" · ") + (providerId === TAKT_PROVIDER_ID && agent?.provider ? tr(`（${agent.provider} は bb にないため）`, ` (${agent.provider} is not available in bb)`) : "");
  return { providerId, ...permission, model, effort, label };
}

function prompt(input: { title: string; problem: string; projectName: string; root: string; cwd: string }): string {
  return [
    tr("TAKT の bb プラグインが表示している問題を直してください。", "Please fix the problem shown by TAKT's bb plugin."),
    "",
    tr("## 問題", "## Problem"),
    input.title,
    "",
    input.problem.trim(),
    "",
    tr("## 場所", "## Location"),
    tr(`- プロジェクト: ${input.projectName}（${input.root}）`, `- Project: ${input.projectName} (${input.root})`),
    tr(`- 作業ディレクトリ: ${input.cwd}`, `- Working directory: ${input.cwd}`),
    "",
    tr("## 進め方", "## How to proceed"),
    tr("- まず原因を調べ、何をどう直すかを短く説明してから直してください。", "- First find the cause, briefly explain what you will fix and how, then fix it."),
    tr("- 削除・上書き・アンインストール・強制 push など元に戻しにくい操作は、実行する前に確認を取ってください。", "- Ask for confirmation before any hard-to-undo operation such as deleting, overwriting, uninstalling, or force-pushing."),
    tr("- TAKT 本体（npm の takt パッケージ）のファイルは書き換えないでください。設定やインストールの状態を直すのは構いません。", "- Do not modify files of TAKT itself (the npm takt package). Fixing configuration or installation state is fine."),
    tr("- 直したら、同じ問題がもう出ないことの確かめ方を示してください。", "- After fixing, show how to confirm that the same problem no longer occurs."),
  ].join("\n");
}

export async function fixWithAi(api: ServerApi, input: { projectId: string; cwd?: string; title: string; problem: string }): Promise<{ threadId: string; agent: string }> {
  const project = await api.resolveProject(input.projectId);
  const cwd = input.cwd ?? project.root;
  const agent = await fixAgent(api, input.projectId, cwd);
  const base = {
    projectId: project.id,
    environment: { type: "host" as const, hostId: project.hostId, workspace: { type: "unmanaged" as const, path: cwd } },
    ...(agent.providerId ? { providerId: agent.providerId } : {}),
    ...(agent.permissionMode ? { permissionMode: agent.permissionMode } : {}),
    title: tr(`直す: ${input.title}`, `Fix: ${input.title}`).slice(0, 120),
    prompt: prompt({ title: input.title, problem: input.problem, projectName: project.name, root: project.root, cwd }),
  };
  // The profile's model and effort when bb's agent takes them; less when it does not.
  const attempts = [
    { ...base, ...(agent.model ? { model: agent.model } : {}), ...(agent.effort ? { reasoningLevel: agent.effort } : {}) },
    { ...base, ...(agent.model ? { model: agent.model } : {}) },
    base,
  ];
  let lastError: unknown = null;
  for (const args of attempts) {
    try {
      const thread = await api.bb.sdk.threads.spawn(args);
      return { threadId: thread.id, agent: agent.label };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

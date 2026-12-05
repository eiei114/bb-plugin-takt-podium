// Calls that create something (a bb thread) must not run twice when a button is
// pressed twice, a form is submitted with Enter and a click, or two windows ask
// at once: the same request while one runs — or shortly after it finished —
// gets the same result instead of a second thread.
const inflight = new Map<string, { promise: Promise<unknown>; settledAt: number | null }>();
const REUSE_MS = 4_000;

export function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [entry, value] of inflight) if (value.settledAt !== null && now - value.settledAt > REUSE_MS) inflight.delete(entry);
  const current = inflight.get(key);
  if (current) return current.promise as Promise<T>;
  const record: { promise: Promise<unknown>; settledAt: number | null } = { promise: Promise.resolve(), settledAt: null };
  record.promise = run().then(
    (value) => {
      record.settledAt = Date.now();
      return value;
    },
    (error: unknown) => {
      // A failure is not reused: the next press tries again.
      inflight.delete(key);
      throw error;
    },
  );
  inflight.set(key, record);
  return record.promise as Promise<T>;
}

/**
 * The RPCs that change something, deduplicated with once(): the same input
 * while one runs (or just after it finished) gets that result instead of a
 * second job, write, answer or thread. Reads are left alone.
 */
export const MUTATING_RPCS = [
  "runner_start", "runner_stop", "list_action", "task_action", "requeue", "instruct", "order_write", "task_job_start", "task_job_stop",
  "advisor_start", "advisor_stop", "advisor_apply", "advisor_split", "advisor_reorder", "advisor_dismiss",
  "daemon_start", "daemon_stop", "pr_job_start", "pr_job_stop",
  "inbox_act",
  "director_tell", "director_answer", "director_role_effort",
  "onboarding_setup", "onboarding_project_init",
  "runtime_save", "runtime_apply", "config_apply", "config_save",
  "update_start", "sdk_start",
  "workflow_eject", "repertoire_add", "repertoire_remove",
  "workflow_init", "maker_start", "maker_stop", "maker_install", "maker_delete",
  "sweep_run",
] as const;

/** takt-mcp tools that only read: everything else that goes through takt_call changes state. */
export function isReadingTool(tool: string): boolean {
  return /^takt_(get|list|check|search|read|show|inspect)_/.test(tool);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withDedupe<H extends Record<string, any>>(handlers: H, keys: readonly string[]): H {
  const result: Record<string, unknown> = { ...handlers };
  for (const key of keys) {
    const handler = handlers[key] as ((input: unknown, ...rest: unknown[]) => Promise<unknown>) | undefined;
    if (!handler) continue;
    result[key] = (input: unknown, ...rest: unknown[]) => once(`${key}:${JSON.stringify(input)}`, () => handler(input, ...rest));
  }
  return result as H;
}

/** Runs `after` once each of these handlers settles (succeeded or failed): what they changed is told to the badges. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withAfter<H extends Record<string, any>>(handlers: H, keys: readonly string[], after: () => void): H {
  const result: Record<string, unknown> = { ...handlers };
  for (const key of keys) {
    const handler = handlers[key] as ((input: unknown, ...rest: unknown[]) => Promise<unknown>) | undefined;
    if (!handler) continue;
    result[key] = (input: unknown, ...rest: unknown[]) => handler(input, ...rest).finally(after);
  }
  return result as H;
}

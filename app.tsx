// TAKT Podium (bb-plugin-takt-podium) — frontend entry: the TAKT page.
//
// The page composes the feature tabs under features/*/ui.tsx. Every read goes
// through takt-mcp on the project's machine (server.ts → host.ts), and the page
// refetches when anything under .takt changes.
import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { ProjectRef, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorLine, errorText, firstLine, MOBILE_PAGE_CLASS, Select, SIDEWAYS_SCROLL_CLASS, Textarea, TAKT_CHANGED, PROJECT_KEY, useCachedState } from "./lib/ui";
import { TasksTab } from "./features/tasks/ui";
import { ManagerTab } from "./features/manager/ui";
import { SettingsTab } from "./features/settings/ui";
import { OverviewTab, useTaktBadge } from "./features/live/ui";
import { WorkflowsTab } from "./features/workflows/ui";
import { SweepTab } from "./features/sweep/ui";
import { machineReady, OnboardingTab, SetupBanner, useOnboarding } from "./features/onboarding/ui";
import { DirectorPage } from "./features/director/ui";
import { InboxPage, useInboxBadge } from "./features/inbox/ui";
import { ThreadRowWork, useDirectorWorkBadge, useThreadRowWork } from "./features/director/work-ui";
import { TAKT_ICON, TaktIcon } from "./lib/takt-icon";
import { LangSwitch, tr, useLang } from "./lib/i18n";

// ---------------------------------------------------------------------------
// Page

function readStoredProject(): string | null {
  try {
    return window.localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}

function storeProject(projectId: string): void {
  try {
    window.localStorage.setItem(PROJECT_KEY, projectId);
  } catch {
    // Per-viewer convenience only.
  }
}

// The one TAKT entry: 受信箱 and 全体 (the director and every project) span
// projects; タスク / マネージャー / ワークフロー / お掃除 / 設定 belong to the chosen one, and
// はじめに (onboarding) shows first among them while TAKT is not ready there.
// Paths: …/takt/inbox, …/takt/all, …/takt/<projectId>/<tab>. Chat threads are
// bb's own threads, in its thread list.
const TABS = ["setup", "tasks", "manager", "workflows", "sweep", "settings"] as const;
type Tab = (typeof TABS)[number];
const isTab = (value: string): value is Tab => (TABS as readonly string[]).includes(value);
type View = "inbox" | "all" | Tab;
const VIEW_KEY = "bb-plugin-takt.view";
/** How often a project on another computer is read again: its changes are not told to this one. */
const REMOTE_REFRESH_MS = 5_000;

function readStoredView(): View {
  try {
    const value = window.localStorage.getItem(VIEW_KEY);
    return value === "inbox" || value === "all" || (value !== null && isTab(value)) ? (value as View) : "inbox";
  } catch {
    return "inbox";
  }
}

function TaktPage({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { lang } = useLang();
  // The server and the hosts make their messages in the page's language.
  useEffect(() => {
    rpc.call("set_lang", { lang }).catch(() => undefined);
  }, [rpc, lang]);
  const navigate = useBbNavigate();
  const inboxBadge = useInboxBadge();
  const [projects, setProjects] = useCachedState<ProjectRef[]>("takt:projects");
  const first = subPath ? decodeURIComponent(subPath.split("/")[0] ?? "") : "";
  const second = subPath ? (subPath.split("/")[1] ?? "") : "";
  // …/inbox and …/all; …/<projectId>/<tab> (an old …/<projectId>/overview is 全体).
  const linkedView: View | null = first === "inbox" || first === "all" ? first : first && second === "overview" ? "all" : first ? (isTab(second) ? second : "tasks") : null;
  const linkedProject = first && first !== "inbox" && first !== "all" ? first : "";
  const [projectId, setProjectId] = useState<string | null>(linkedProject || readStoredProject());
  const [view, setView] = useState<View>(linkedView ?? readStoredView());
  useEffect(() => {
    if (linkedView) setView(linkedView);
    if (linkedProject) setProjectId(linkedProject);
  }, [linkedView, linkedProject]);
  const tab: Tab = isTab(view) ? view : "tasks";
  const setTab = useCallback((next: Tab) => setView(next), []);
  const projectView = isTab(view);
  const [refreshKey, setRefreshKey] = useState(0);
  const [newTaskWorkflow, setNewTaskWorkflow] = useState<string | null>(null);
  const [cleanupKey, setCleanupKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState<string | null>(null);
  const rootRef = useRef<string | null>(null);
  // On a phone the project tabs scroll sideways: keep the chosen one in view.
  const projectTabsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const strip = projectTabsRef.current;
    const selected = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !selected || strip.scrollWidth <= strip.clientWidth) return;
    const left = selected.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft || left + selected.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollTo({ left: Math.max(0, left - 16) });
  }, [view, lang]);

  useEffect(() => {
    rpc.call("projects_list").then(
      (result) => {
        setProjects(result.projects);
        setProjectId((current) => (current && result.projects.some((project) => project.id === current) ? current : result.projects[0]?.id ?? null));
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc]);

  // Keep the address in step with what is shown.
  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_KEY, view);
    } catch {
      // Per-viewer convenience only.
    }
    const path = isTab(view) ? (projectId ? `${projectId}/${view}` : "") : view;
    if (path && path !== subPath) navigate.toPluginPanel("takt", { subPath: path, replace: true });
  }, [view, projectId, subPath, navigate]);

  useEffect(() => {
    if (!projectId) return;
    storeProject(projectId);
    rootRef.current = null;
    // A slow answer for the project we just left must not set the root to watch.
    let cancelled = false;
    rpc.call("watch", { projectId }).then(
      (result) => {
        if (!cancelled) rootRef.current = result.root;
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, linkedProject, navigate]);

  // Coalesce bursts (a running step rewrites its files often) to one refetch per 2 s.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(TAKT_CHANGED, (payload: unknown) => {
    const root = (payload as { root?: string } | undefined)?.root;
    if (root && root !== rootRef.current) return;
    if (refreshTimer.current !== null) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      setRefreshKey((key) => key + 1);
    }, 2000);
  });
  useEffect(() => () => {
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
  }, []);
  // A project on another computer (through Peers): its changes reach this one only by asking again.
  const remoteShown = Boolean(projects?.find((project) => project.id === projectId)?.machine);
  useEffect(() => {
    if (!remoteShown) return;
    const timer = setInterval(() => setRefreshKey((key) => key + 1), REMOTE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [remoteShown]);

  const openingChat = useRef(false);
  const openChat = useCallback(
    (prompt: string, title: string) => {
      if (!projectId || openingChat.current) return;
      openingChat.current = true;
      setError(null);
      rpc.call("open_chat", { projectId, prompt, title }).then(
        ({ threadId }) => {
          openingChat.current = false;
          navigate.toThread(threadId);
        },
        (cause) => {
          openingChat.current = false;
          setError(errorText(cause));
        },
      );
    },
    [rpc, projectId, navigate],
  );

  const project = projects?.find((candidate) => candidate.id === projectId) ?? null;
  // Onboarding: whether TAKT is ready on the project's machine and in the project.
  const onboarding = useOnboarding(rpc, projectId);
  const setupStatus = onboarding.status;
  const showSetupTab = view === "setup" || (setupStatus !== null && !setupStatus.ready);
  // A machine without TAKT or its first-run setup: open はじめに once per project, unless the
  // page was opened by a link to a tab. (The address is rewritten to …/<project>/<tab> right
  // after the page shows, so whether a link asked is read once, when the page opens.)
  const autoSetup = useRef<string | null>(null);
  const openedByLink = useRef(Boolean(linkedProject && second));
  useEffect(() => {
    if (!setupStatus || !projectId || autoSetup.current === projectId) return;
    autoSetup.current = projectId;
    const linked = openedByLink.current;
    openedByLink.current = false;
    if (!machineReady(setupStatus) && projectView && !linked) setView("setup");
  }, [setupStatus, projectId, projectView]);

  return (
    <div key={lang} className={cn("h-full min-h-0 flex-1 overflow-y-auto", MOBILE_PAGE_CLASS)}>
      <div className="mx-auto box-border w-full min-w-0 max-w-4xl px-4 pb-6 pt-3 md:px-5 md:pt-4">
        <div className="mb-1.5 flex items-center justify-end gap-2">
          <LangSwitch />
          <span
            className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] leading-4 text-amber-700 dark:text-amber-400"
            title={tr("TAKT Podium は実験版の非公式プラグインです。動作や画面は予告なく変わることがあります。", "TAKT Podium is an experimental, unofficial plugin. Features and screens may change without notice.")}
          >
            {tr("実験版", "Experimental")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="TAKT" className="flex shrink-0 rounded-md border border-border p-0.5">
            {(
              [
                ["inbox", tr("受信箱", "Inbox"), "Mail"],
                ["all", tr("全体", "Overview"), "Bot"],
              ] as const
            ).map(([value, label, icon]) => (
              <button
                key={value}
                role="tab"
                type="button"
                aria-selected={view === value}
                onClick={() => setView(value)}
                className={cn("flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1 text-sm max-md:pointer-coarse:py-1.5", view === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
              >
                <Icon name={icon} className="size-3.5" />
                {label}
                {value === "inbox" && inboxBadge?.count ? (
                  <span className={cn("rounded-full px-1.5 text-[10px]", inboxBadge.tone === "critical" ? "bg-red-500/15 text-red-700 dark:text-red-400" : inboxBadge.tone === "warning" ? "bg-amber-500/20 text-amber-700 dark:text-amber-400" : "bg-muted-foreground/15")}>
                    {inboxBadge.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          {/* On a phone: the project picker on its own line, the tabs under it in one row that scrolls sideways. */}
          <div className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border p-0.5 max-md:order-2 max-md:w-full max-md:flex-wrap">
            {projects && projects.length > 0 ? (
              <Select
                value={projectId ?? ""}
                onChange={(value) => {
                  setProjectId(value);
                  if (!projectView) setView("tasks");
                }}
                label={tr("プロジェクト", "Project")}
                options={projects.map((candidate) => ({ value: candidate.id, label: candidate.machine ? `${candidate.name} · ${candidate.machine}` : candidate.name }))}
                className="max-md:w-full"
              />
            ) : null}
            <div ref={projectTabsRef} role="tablist" aria-label={tr("プロジェクト", "Project")} className={cn("flex min-w-0 max-md:w-full", SIDEWAYS_SCROLL_CLASS)}>
              {(
                [
                  ...(showSetupTab ? ([["setup", tr("はじめに", "Get started")]] as const) : []),
                  ["tasks", tr("タスク", "Tasks")],
                  ["manager", tr("マネージャー", "Manager")],
                  ["workflows", tr("ワークフロー", "Workflows")],
                  ["sweep", tr("お掃除", "Cleanup")],
                  ["settings", tr("設定", "Settings")],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  role="tab"
                  type="button"
                  aria-selected={view === value}
                  onClick={() => setTab(value)}
                  className={cn("shrink-0 whitespace-nowrap rounded px-3 py-1 text-sm max-md:flex-[1_0_auto] max-md:px-1.5 max-md:pointer-coarse:py-1.5", view === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <Button size="sm" variant="ghost" className="max-md:order-1 max-md:ml-auto" onClick={() => setRefreshKey((key) => key + 1)} aria-label={tr("再読み込み", "Reload")}>
            <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          </Button>
        </div>
        {projectView ? (
          <div className="mt-2 flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{project?.root ?? ""}</p>
            <Button size="sm" disabled={!projectId} onClick={() => setChatDraft(chatDraft === null ? "" : null)}>
              <Icon name="MessageSquare" className="size-3.5" />
              {tr("TAKT と話す", "Talk to TAKT")}
            </Button>
          </div>
        ) : null}

        {chatDraft !== null ? (
          <form
            className="mt-3 rounded-lg border border-border bg-card p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (chatDraft.trim() !== "") openChat(chatDraft.trim(), firstLine(chatDraft).slice(0, 60) || "TAKT");
            }}
          >
            <Textarea value={chatDraft} onChange={(event) => setChatDraft(event.target.value)} rows={3} placeholder={tr("TAKT に相談したいこと。/go でタスクにできます。", "What you want to ask TAKT. Use /go to turn it into a task.")} aria-label={tr("TAKT への最初のメッセージ", "First message to TAKT")} />
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setChatDraft(null)}>
                {tr("やめる", "Cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={chatDraft.trim() === ""}>
                {tr("スレッドを開く", "Open thread")}
              </Button>
            </div>
          </form>
        ) : null}

        <ErrorLine error={error} />
        {projectView && view !== "setup" && setupStatus ? <SetupBanner status={setupStatus} onOpen={() => setTab("setup")} /> : null}

        <div className="mt-4">
          {view === "inbox" ? (
            <InboxPage embedded />
          ) : view === "all" ? (
            <div className="space-y-8">
              <DirectorPage embedded />
              <section>
                <h2 className="mb-2 text-sm font-semibold">{tr("プロジェクト", "Projects")}</h2>
                <OverviewTab
                  rpc={rpc}
                  onOpenProject={(id) => {
                    setProjectId(id);
                    setView("tasks");
                  }}
                  onCleanup={(id) => {
                    setProjectId(id);
                    setView("tasks");
                    setCleanupKey((key) => key + 1);
                  }}
                />
              </section>
            </div>
          ) : projects === null ? (
            <EmptyState>{tr("プロジェクトを読み込み中…", "Loading projects…")}</EmptyState>
          ) : !projectId ? (
            <EmptyState>{tr("bb にプロジェクトがありません。", "There are no projects in bb.")}</EmptyState>
          ) : tab === "setup" ? (
            <OnboardingTab
              key={projectId}
              rpc={rpc}
              projectId={projectId}
              onChanged={() => {
                onboarding.reload();
                setRefreshKey((key) => key + 1);
              }}
              onChat={openChat}
              onOpenTab={setTab}
            />
          ) : tab === "tasks" ? (
            <TasksTab key={projectId} rpc={rpc} projectId={projectId} refreshKey={refreshKey} onChat={openChat} newTaskWorkflow={newTaskWorkflow} cleanupKey={cleanupKey} />
          ) : tab === "manager" ? (
            <ManagerTab key={projectId} rpc={rpc} projectId={projectId} refreshKey={refreshKey} onChat={openChat} />
          ) : tab === "workflows" ? (
            <WorkflowsTab
              key={projectId}
              rpc={rpc}
              projectId={projectId}
              refreshKey={refreshKey}
              onCreateTask={(workflow) => {
                setNewTaskWorkflow(workflow);
                setTab("tasks");
              }}
            />
          ) : tab === "sweep" ? (
            <SweepTab key={projectId} rpc={rpc} projectId={projectId} />
          ) : (
            <SettingsTab key={projectId} rpc={rpc} projectId={projectId} onOpenSetup={() => setTab("setup")} />
          )}
        </div>
      </div>
    </div>
  );
}

/** One badge for the one entry: decisions waiting (yellow, then red), else unseen failures, else work running. */
function useTaktEntryBadge() {
  const inbox = useInboxBadge();
  const work = useDirectorWorkBadge();
  const tasks = useTaktBadge();
  if (inbox) return work?.tone === "critical" || tasks?.tone === "critical" ? { ...inbox, tone: "critical" as const } : inbox;
  if (tasks?.tone === "critical" || work?.tone === "critical") return tasks?.tone === "critical" ? tasks : work;
  return work ?? tasks;
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: TAKT_ICON, component: TaktIcon });
  app.slots.navPanel({
    id: "takt",
    title: "TAKT Podium",
    icon: TAKT_ICON,
    path: "takt",
    component: TaktPage,
    experimental_useBadge: useTaktEntryBadge,
  });
  // On bb's thread rows (Organize → Rows → Metadata): whether a director / manager
  // chat's work runs, waits for you (yellow, then red), failed, or is done.
  app.slots.experimental_threadRowMetadata({
    id: "takt-work",
    order: 0,
    useData: useThreadRowWork,
    component: ThreadRowWork,
  });
});


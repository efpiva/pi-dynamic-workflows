import type { ExtensionAPI, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Focusable, OverlayHandle, TUI } from "@earendil-works/pi-tui";
import { parseKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export interface WorkflowInspectorState {
  selectedRunId?: string;
  focused: boolean;
  closed: boolean;
}

export type WorkflowInspectorAction = "focus" | "unfocus" | "close" | "toggleFocus" | "selectNext" | "selectPrevious";

export interface WorkflowInspectorAgent {
  id: number;
  label: string;
  phase?: string;
  prompt: string;
  status: "queued" | "running" | "done" | "error" | "skipped";
  resultPreview?: string;
  error?: string;
  tokens?: number;
  model?: string;
}

export interface WorkflowInspectorEvent {
  id: string;
  runId: string;
  timestamp: number;
  kind: string;
  severity?: string;
  phase?: string;
  agentId?: number;
  title?: string;
  message: string;
  data?: unknown;
}

export type WorkflowInspectorAttentionLevel = "error" | "warning" | "active" | "paused" | "completed" | "idle";

export interface WorkflowInspectorAttentionSummary {
  level: WorkflowInspectorAttentionLevel;
  rank: number;
  badge: string;
  label: string;
  reasons: string[];
}

export interface WorkflowInspectorStageRow {
  id: string;
  title: string;
  current: boolean;
  counts: {
    total: number;
    queued: number;
    running: number;
    done: number;
    error: number;
    skipped: number;
  };
  attention: WorkflowInspectorAttentionSummary;
  lastEventTimestamp?: number;
  agents: Array<{
    id: number;
    label: string;
    status: string;
    marker: string;
    attention: WorkflowInspectorAttentionSummary;
    lastEventTimestamp?: number;
  }>;
}

export interface WorkflowInspectorPersistedRun {
  runId: string;
  workflowName?: string;
  status?: string;
  currentPhase?: string;
  phases?: string[];
  agents?: WorkflowInspectorAgent[];
  logs?: string[];
  events?: WorkflowInspectorEvent[];
}

export interface WorkflowInspectorManagedRun {
  runId: string;
  status?: string;
  snapshot: {
    name?: string;
    phases?: string[];
    currentPhase?: string;
    logs?: string[];
    agents?: WorkflowInspectorAgent[];
    agentCount?: number;
    runningCount?: number;
    doneCount?: number;
    errorCount?: number;
    events?: WorkflowInspectorEvent[];
    runId?: string;
  };
}

export interface WorkflowInspectorSource {
  listRuns(): WorkflowInspectorPersistedRun[];
  getRun(runId: string): WorkflowInspectorManagedRun | undefined;
}

export interface WorkflowInspectorRunView {
  runId: string;
  name: string;
  status: string;
  selected: boolean;
  currentPhase?: string;
  agentCount: number;
  doneCount: number;
  runningCount: number;
  errorCount: number;
  attention: WorkflowInspectorAttentionSummary;
  stageRows: WorkflowInspectorStageRow[];
  recentEvents: WorkflowInspectorEvent[];
}

export interface WorkflowInspectorView {
  visible: boolean;
  focused: boolean;
  closed: boolean;
  runs: WorkflowInspectorRunView[];
  selectedRun?: Omit<WorkflowInspectorRunView, "selected" | "status">;
}

export interface WorkflowInspectorThemeLike {
  fg(color: string, text: string): string;
  bold(text: string): string;
  bg?(color: string, text: string): string;
}

interface RunSummary extends Omit<WorkflowInspectorRunView, "selected"> {}

interface EventedWorkflowInspectorSource extends WorkflowInspectorSource {
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

const PLAIN_THEME: WorkflowInspectorThemeLike = {
  fg: (_color, text) => text,
  bold: (text) => text,
};

const RAIL_RUN_STATUSES = new Set(["pending", "running", "paused", "completed"]);
const MIN_TERMINAL_COLUMNS = 100;
const DEFAULT_RENDER_WIDTH = 72;
const RECENT_EVENT_COUNT = 5;
const UNPHASED_STAGE_TITLE = "Unphased";
const ATTENTION_BY_LEVEL: Record<
  WorkflowInspectorAttentionLevel,
  Omit<WorkflowInspectorAttentionSummary, "reasons">
> = {
  error: { level: "error", rank: 0, badge: "!", label: "Error" },
  warning: { level: "warning", rank: 1, badge: "!", label: "Warning" },
  active: { level: "active", rank: 2, badge: "●", label: "Active" },
  paused: { level: "paused", rank: 3, badge: "⏸", label: "Paused" },
  idle: { level: "idle", rank: 4, badge: "·", label: "Idle" },
  completed: { level: "completed", rank: 5, badge: "✓", label: "Completed" },
};
const INSPECTOR_EVENTS = [
  "agentStart",
  "agentEnd",
  "agentHistory",
  "tokenUsage",
  "phase",
  "log",
  "workflowEvent",
  "complete",
  "error",
  "stopped",
  "paused",
  "resumed",
];

export function createWorkflowInspectorState(input: Partial<WorkflowInspectorState> = {}): WorkflowInspectorState {
  const state: WorkflowInspectorState = {
    focused: input.focused ?? false,
    closed: input.closed ?? false,
  };
  if (input.selectedRunId) state.selectedRunId = input.selectedRunId;
  return state;
}

export function buildWorkflowInspectorView(
  source: WorkflowInspectorSource,
  state: WorkflowInspectorState,
): WorkflowInspectorView {
  const summaries = activeRuns(source);
  const selectedRunId = selectedRunIdFor(summaries, state.selectedRunId);
  const runs = summaries.map((run) => ({ ...run, selected: run.runId === selectedRunId }));
  const selected = runs.find((run) => run.runId === selectedRunId);
  const visible = !state.closed && runs.length > 0;

  return {
    visible,
    focused: visible && state.focused,
    closed: state.closed,
    runs,
    selectedRun: selected
      ? {
          runId: selected.runId,
          name: selected.name,
          currentPhase: selected.currentPhase,
          agentCount: selected.agentCount,
          doneCount: selected.doneCount,
          runningCount: selected.runningCount,
          errorCount: selected.errorCount,
          attention: selected.attention,
          stageRows: selected.stageRows,
          recentEvents: selected.recentEvents,
        }
      : undefined,
  };
}

export function renderWorkflowInspector(
  source: WorkflowInspectorSource,
  state: WorkflowInspectorState,
  options: { width?: number; height?: number; now?: number; theme?: WorkflowInspectorThemeLike } = {},
): string[] {
  const view = buildWorkflowInspectorView(source, state);
  if (!view.visible) return [];

  const theme = options.theme ?? PLAIN_THEME;
  const width = normalizeRenderWidth(options.width);
  if (width <= 0) return [];

  const mode = view.focused ? "focused: Esc back · Alt+W unfocus · q close" : "live · Alt+W focus · q close";
  const lines: string[] = [theme.bold(`Workflow Inspector [${mode}]`), "", theme.fg("accent", "Active workflows")];

  for (const run of view.runs) {
    const marker = run.selected ? "›" : " ";
    const count = `${run.doneCount}/${run.agentCount}`;
    const details = [
      count,
      run.runningCount > 0 ? `${run.runningCount} running` : undefined,
      run.errorCount > 0 ? `${run.errorCount} errors` : undefined,
      run.currentPhase,
    ].filter((part): part is string => Boolean(part));
    lines.push(`${marker} ${run.attention.badge} ${statusIcon(run.status)} ${run.name}  ${details.join(" · ")}`);
  }

  if (view.selectedRun) {
    lines.push("", theme.fg("accent", "Selected run"), `  ${view.selectedRun.name}`);
    if (view.selectedRun.currentPhase) lines.push(`  Phase: ${view.selectedRun.currentPhase}`);
    lines.push(`  Agents: ${formatAgentCounts(view.selectedRun)}`);
    lines.push(`  Attention: ${formatAttention(view.selectedRun.attention)}`);

    if (view.selectedRun.stageRows.length > 0) {
      lines.push("", theme.fg("accent", "Stage tree"));
      for (const stage of view.selectedRun.stageRows) {
        const current = stage.current ? "›" : " ";
        lines.push(`  ${current} ${stage.attention.badge} ${stage.title}  ${formatStageCounts(stage.counts)}`);
        for (const agent of stage.agents) {
          lines.push(`      ${agent.marker} ${agent.label}`);
        }
      }
    }

    const narratorEvent = latestNarratorEvent(view.selectedRun.recentEvents);
    if (narratorEvent) {
      lines.push("", theme.fg("accent", "Narrator summary"));
      const message = cleanText(narratorEvent.message);
      if (message) lines.push(`  ${message}`);
      const model = narratorModel(narratorEvent);
      if (model) lines.push(`  Narrator model: ${model}`);
      const usage = narratorUsageTotal(narratorEvent);
      if (usage !== undefined) lines.push(`  Narrator usage: ${usage} tokens`);
      const spend = narratorSpend(narratorEvent);
      if (spend !== undefined) lines.push(`  Narrator spend: $${spend}`);
    }

    if (view.selectedRun.recentEvents.length > 0) {
      lines.push("", theme.fg("accent", "Recent events"));
      for (const event of view.selectedRun.recentEvents) {
        lines.push(`  ${workflowEventIcon(event.kind)} ${formatWorkflowEvent(event)}`);
      }
    }
  }

  const fitted = lines.map((line) => fitLine(line, width));
  return typeof options.height === "number" && Number.isFinite(options.height)
    ? fitted.slice(0, Math.max(0, Math.floor(options.height)))
    : fitted;
}

export function reduceWorkflowInspectorState(
  state: WorkflowInspectorState,
  action: WorkflowInspectorAction,
  source: WorkflowInspectorSource,
): WorkflowInspectorState {
  const next = createWorkflowInspectorState(state);

  switch (action) {
    case "focus":
      return { ...next, focused: true, closed: false };
    case "unfocus":
      return { ...next, focused: false };
    case "close":
      return { ...next, focused: false, closed: true };
    case "toggleFocus":
      return { ...next, focused: next.closed ? true : !next.focused, closed: false };
    case "selectNext":
      return selectRelative(next, source, 1);
    case "selectPrevious":
      return selectRelative(next, source, -1);
  }
}

export function keyToWorkflowInspectorAction(keyId: string | undefined): WorkflowInspectorAction | "none" {
  const normalized = keyId?.toLowerCase();
  switch (normalized) {
    case "alt+w":
      return "toggleFocus";
    case "escape":
    case "esc":
      return "unfocus";
    case "q":
      return "close";
    case "down":
    case "j":
      return "selectNext";
    case "up":
    case "k":
      return "selectPrevious";
    default:
      return "none";
  }
}

export function shouldShowWorkflowInspector(
  source: WorkflowInspectorSource,
  state: WorkflowInspectorState,
  size: { columns: number; rows: number },
): boolean {
  if (state.closed) return false;
  if (!Number.isFinite(size.columns) || size.columns < MIN_TERMINAL_COLUMNS) return false;
  return activeRuns(source).length > 0;
}

export function installWorkflowInspector(
  pi: Pick<ExtensionAPI, "registerShortcut">,
  manager: EventedWorkflowInspectorSource,
  ui: ExtensionUIContext,
): void {
  let state = createWorkflowInspectorState();
  let handle: OverlayHandle | undefined;
  let tuiRef: TUI | undefined;

  const currentSize = () => ({
    columns: tuiRef?.terminal?.columns ?? 120,
    rows: tuiRef?.terminal?.rows ?? 30,
  });

  const syncHandle = () => {
    const visible = shouldShowWorkflowInspector(manager, state, currentSize());
    handle?.setHidden(!visible);
    if (!visible) {
      handle?.unfocus();
      return;
    }
    if (state.focused) handle?.focus();
    else handle?.unfocus();
  };

  pi.registerShortcut("alt+w", {
    description: "Focus Workflow Inspector",
    handler: () => {
      state = reduceWorkflowInspectorState(state, "focus", manager);
      syncHandle();
      tuiRef?.requestRender();
    },
  });

  void Promise.resolve(
    ui.custom<void>(
      (tui: TUI, theme: Theme, _keybindings: unknown, _done: (result: undefined) => void) => {
        tuiRef = tui;
        const requestRefresh = () => {
          syncHandle();
          tui.requestRender();
        };
        for (const eventName of INSPECTOR_EVENTS) manager.on?.(eventName, requestRefresh);

        const component: Component & Focusable & { dispose?(): void } = {
          get focused(): boolean {
            return state.focused;
          },
          set focused(value: boolean) {
            state = { ...state, focused: value && !state.closed };
          },
          render: (width: number) =>
            renderWorkflowInspector(manager, state, { width, height: tui.terminal?.rows ?? undefined, theme }),
          handleInput: (data: string) => {
            const action = keyToWorkflowInspectorAction(parseKey(data) ?? data);
            if (action === "none") return;
            state = reduceWorkflowInspectorState(state, action, manager);
            syncHandle();
            tui.requestRender();
          },
          invalidate: () => {},
          dispose: () => {
            for (const eventName of INSPECTOR_EVENTS) {
              if (manager.off) manager.off(eventName, requestRefresh);
              else manager.removeListener?.(eventName, requestRefresh);
            }
          },
        };

        return component;
      },
      {
        overlay: true,
        overlayOptions: {
          anchor: "right-center",
          width: "34%",
          minWidth: 42,
          maxHeight: "80%",
          margin: { right: 1 },
          nonCapturing: true,
          visible: (termWidth, termHeight) =>
            shouldShowWorkflowInspector(manager, state, { columns: termWidth, rows: termHeight }),
        },
        onHandle: (overlayHandle) => {
          handle = overlayHandle;
          syncHandle();
          handle.unfocus();
        },
      },
    ),
  ).catch(() => {});
}

export function deriveWorkflowStageRows(
  snapshot: {
    runId?: string;
    phases?: string[];
    currentPhase?: string;
    agents?: WorkflowInspectorAgent[];
    events?: WorkflowInspectorEvent[];
  },
  events: WorkflowInspectorEvent[] = [],
): WorkflowInspectorStageRow[] {
  const agents = snapshot.agents ?? [];
  const runId = cleanText(snapshot.runId);
  const workflowEvents = uniqueEvents([...(snapshot.events ?? []), ...events]).filter(
    (event) => !runId || event.runId === runId,
  );
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const declaredPhases = uniqueTexts(snapshot.phases ?? []);
  const currentPhase = cleanText(snapshot.currentPhase);
  const agentPhases = uniqueTexts(agents.map((agent) => agent.phase)).filter(
    (phase) => !declaredPhases.includes(phase),
  );
  const eventPhases = uniqueTexts(workflowEvents.map((event) => eventPhaseTitle(event, agentsById))).filter(
    (phase) => !declaredPhases.includes(phase) && !agentPhases.includes(phase),
  );
  const titles = [...declaredPhases];
  titles.push(...agentPhases.filter((phase) => !titles.includes(phase)));
  titles.push(...eventPhases.filter((phase) => !titles.includes(phase)));
  if (currentPhase && !titles.includes(currentPhase)) titles.push(currentPhase);
  const hasUnphasedAgents = agents.some((agent) => !cleanText(agent.phase));
  if (hasUnphasedAgents) titles.push(UNPHASED_STAGE_TITLE);

  return titles.map((title) => {
    const rowAgents = agents.filter((agent) => agentStageTitle(agent) === title);
    const rowAgentIds = new Set(rowAgents.map((agent) => agent.id));
    const rowEvents = workflowEvents.filter((event) => {
      const phase = eventPhaseTitle(event, agentsById);
      return phase === title || (typeof event.agentId === "number" && rowAgentIds.has(event.agentId));
    });
    const counts = countStageAgents(rowAgents);
    const current = currentPhase ? title === currentPhase : counts.running > 0;
    const stageRunId = runId ?? rowEvents[0]?.runId ?? title;

    return {
      id: stageId(title),
      title,
      current,
      counts,
      attention: classifyWorkflowAttention({
        runId: stageRunId,
        status:
          counts.running > 0 ? "running" : counts.done > 0 && counts.done === counts.total ? "completed" : "pending",
        runningCount: counts.running,
        errorCount: counts.error,
        agents: rowAgents,
        events: rowEvents,
      }),
      lastEventTimestamp: latestEventTimestamp(rowEvents),
      agents: rowAgents.map((agent) => {
        const agentEvents = rowEvents.filter((event) => event.agentId === agent.id);
        const agentRunId = runId ?? agentEvents[0]?.runId ?? String(agent.id);
        return {
          id: agent.id,
          label: cleanText(agent.label) ?? `agent ${agent.id}`,
          status: agent.status,
          marker: agentStatusMarker(agent.status),
          attention: classifyWorkflowAttention({
            runId: agentRunId,
            status: agent.status === "done" ? "completed" : agent.status,
            agents: [agent],
            events: agentEvents,
          }),
          lastEventTimestamp: latestEventTimestamp(agentEvents),
        };
      }),
    };
  });
}

export function classifyWorkflowAttention(
  run: {
    runId: string;
    status?: string;
    updatedAt?: string;
    completedAt?: string;
    agents?: WorkflowInspectorAgent[];
    events?: WorkflowInspectorEvent[];
    runningCount?: number;
    errorCount?: number;
    snapshot?: {
      runningCount?: number;
      errorCount?: number;
      agents?: WorkflowInspectorAgent[];
      events?: WorkflowInspectorEvent[];
    };
  },
  _now?: number,
): WorkflowInspectorAttentionSummary {
  const status = cleanText(run.status)?.toLowerCase() ?? "";
  const agents = run.snapshot?.agents ?? run.agents ?? [];
  const events = (run.snapshot?.events ?? run.events ?? []).filter((event) => event.runId === run.runId);
  const runningCount = countCurrentAgentsByStatusOr(agents, "running", run.snapshot?.runningCount, run.runningCount);
  const errorCount = countCurrentAgentsByStatusOr(agents, "error", run.snapshot?.errorCount, run.errorCount);

  if (isErrorStatus(status)) return attention("error", [`run status is ${run.status}`]);
  if (errorCount > 0) return attention("error", [`${errorCount} agent error${errorCount === 1 ? "" : "s"}`]);
  if (agents.some((agent) => agent.status === "error" || Boolean(agent.error))) {
    return attention("error", ["agent error requires attention"]);
  }
  if (events.some(isErrorEvent)) return attention("error", ["error workflow event"]);
  if (events.some(isWarningEvent)) return attention("warning", ["warning workflow event"]);
  if (status === "paused") return attention("paused", ["run is paused"]);
  if (runningCount > 0 || agents.some((agent) => agent.status === "running")) {
    return attention("active", ["agent work is running"]);
  }
  if (status === "running" || status === "pending" || status === "queued")
    return attention("active", [`run is ${status}`]);
  if (isCompletedStatus(status) || run.completedAt) return attention("completed", ["run is completed"]);
  return attention("idle", ["no active attention signals"]);
}

function activeRuns(source: WorkflowInspectorSource): RunSummary[] {
  return safeListRuns(source)
    .map((persisted, index) => ({ index, run: summarizeRun(source, persisted) }))
    .filter((item): item is { index: number; run: RunSummary } =>
      Boolean(item.run && RAIL_RUN_STATUSES.has(item.run.status)),
    )
    .sort((left, right) => left.run.attention.rank - right.run.attention.rank || left.index - right.index)
    .map((item) => item.run);
}

function safeListRuns(source: WorkflowInspectorSource): WorkflowInspectorPersistedRun[] {
  try {
    return source.listRuns() ?? [];
  } catch {
    return [];
  }
}

function summarizeRun(
  source: WorkflowInspectorSource,
  persisted: WorkflowInspectorPersistedRun,
): RunSummary | undefined {
  const live = safeGetRun(source, persisted.runId);
  const snapshot = live?.snapshot;
  const agents = snapshot?.agents ?? persisted.agents ?? [];
  const status = live?.status ?? persisted.status ?? "unknown";
  const events = (snapshot?.events ?? persisted.events ?? []).filter((event) => event.runId === persisted.runId);
  const currentPhase = cleanText(snapshot?.currentPhase) ?? cleanText(persisted.currentPhase);
  const agentCount = countCurrentAgentsOr(agents, snapshot?.agentCount);
  const doneCount = countCurrentAgentsByStatusOr(agents, "done", snapshot?.doneCount);
  const runningCount = countCurrentAgentsByStatusOr(agents, "running", snapshot?.runningCount);
  const errorCount = countCurrentAgentsByStatusOr(agents, "error", snapshot?.errorCount);

  return {
    runId: persisted.runId,
    name: cleanText(snapshot?.name) ?? cleanText(persisted.workflowName) ?? persisted.runId,
    status,
    currentPhase,
    agentCount,
    doneCount,
    runningCount,
    errorCount,
    attention: classifyWorkflowAttention({
      runId: persisted.runId,
      status,
      agents: persisted.agents,
      events: persisted.events,
      runningCount: countAgents(persisted.agents ?? [], "running"),
      errorCount: countAgents(persisted.agents ?? [], "error"),
      snapshot: {
        runningCount,
        errorCount,
        agents,
        events,
      },
    }),
    stageRows: deriveWorkflowStageRows(
      {
        runId: persisted.runId,
        phases: snapshot?.phases ?? persisted.phases,
        currentPhase,
        agents,
        events,
      },
      events,
    ),
    recentEvents: events.slice(-RECENT_EVENT_COUNT),
  };
}

function safeGetRun(source: WorkflowInspectorSource, runId: string): WorkflowInspectorManagedRun | undefined {
  try {
    return source.getRun(runId);
  } catch {
    return undefined;
  }
}

function selectedRunIdFor(runs: RunSummary[], selectedRunId: string | undefined): string | undefined {
  if (selectedRunId && runs.some((run) => run.runId === selectedRunId)) return selectedRunId;
  return runs[0]?.runId;
}

function selectRelative(
  state: WorkflowInspectorState,
  source: WorkflowInspectorSource,
  delta: 1 | -1,
): WorkflowInspectorState {
  const runs = activeRuns(source);
  if (runs.length === 0) {
    const next = { ...state };
    delete next.selectedRunId;
    return next;
  }

  const selectedRunId = selectedRunIdFor(runs, state.selectedRunId);
  const selectedIndex = Math.max(
    0,
    runs.findIndex((run) => run.runId === selectedRunId),
  );
  const nextIndex = (selectedIndex + delta + runs.length) % runs.length;
  return { ...state, selectedRunId: runs[nextIndex]?.runId };
}

function countAgents(agents: WorkflowInspectorAgent[], status: WorkflowInspectorAgent["status"]): number {
  return agents.filter((agent) => agent.status === status).length;
}

function countCurrentAgentsOr(agents: WorkflowInspectorAgent[], ...fallbacks: Array<number | undefined>): number {
  if (agents.length > 0) return agents.length;
  return firstFiniteCount(fallbacks) ?? agents.length;
}

function countCurrentAgentsByStatusOr(
  agents: WorkflowInspectorAgent[],
  status: WorkflowInspectorAgent["status"],
  ...fallbacks: Array<number | undefined>
): number {
  const count = countAgents(agents, status);
  if (agents.length > 0) return count;
  return firstFiniteCount(fallbacks) ?? count;
}

function firstFiniteCount(values: Array<number | undefined>): number | undefined {
  return values.find((value) => typeof value === "number" && Number.isFinite(value));
}

function cleanText(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text ? text : undefined;
}

function normalizeRenderWidth(width: number | undefined): number {
  if (typeof width !== "number" || !Number.isFinite(width)) return DEFAULT_RENDER_WIDTH;
  return Math.max(0, Math.floor(width));
}

function fitLine(line: string, width: number): string {
  if (visibleWidth(line) <= width) return line;
  return truncateToWidth(line, width, "…");
}

function uniqueTexts(values: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const text = cleanText(value);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function uniqueEvents(events: WorkflowInspectorEvent[]): WorkflowInspectorEvent[] {
  const seen = new Set<string>();
  const result: WorkflowInspectorEvent[] = [];
  for (const event of events) {
    const key =
      event.id || `${event.runId}:${event.timestamp}:${event.kind}:${event.phase ?? ""}:${event.agentId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(event);
  }
  return result;
}

function agentStageTitle(agent: WorkflowInspectorAgent): string {
  return cleanText(agent.phase) ?? UNPHASED_STAGE_TITLE;
}

function eventPhaseTitle(
  event: WorkflowInspectorEvent,
  agentsById: Map<number, WorkflowInspectorAgent>,
): string | undefined {
  return (
    cleanText(event.phase) ??
    (typeof event.agentId === "number" ? cleanText(agentsById.get(event.agentId)?.phase) : undefined)
  );
}

function stageId(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "stage"
  );
}

function countStageAgents(agents: WorkflowInspectorAgent[]): WorkflowInspectorStageRow["counts"] {
  return {
    total: agents.length,
    queued: countAgents(agents, "queued"),
    running: countAgents(agents, "running"),
    done: countAgents(agents, "done"),
    error: countAgents(agents, "error"),
    skipped: countAgents(agents, "skipped"),
  };
}

function latestEventTimestamp(events: WorkflowInspectorEvent[]): number | undefined {
  let latest: number | undefined;
  for (const event of events) {
    if (typeof event.timestamp !== "number" || !Number.isFinite(event.timestamp)) continue;
    latest = latest === undefined ? event.timestamp : Math.max(latest, event.timestamp);
  }
  return latest;
}

function agentStatusMarker(status: WorkflowInspectorAgent["status"]): string {
  switch (status) {
    case "done":
      return "✓";
    case "running":
      return "●";
    case "error":
      return "!";
    case "skipped":
      return "↷";
    case "queued":
      return "·";
  }
}

function attention(level: WorkflowInspectorAttentionLevel, reasons: string[]): WorkflowInspectorAttentionSummary {
  return { ...ATTENTION_BY_LEVEL[level], reasons };
}

function isErrorStatus(status: string): boolean {
  return status === "failed" || status === "error";
}

function isCompletedStatus(status: string): boolean {
  return status === "completed" || status === "complete" || status === "done" || status === "success";
}

function isErrorEvent(event: WorkflowInspectorEvent): boolean {
  const severity = cleanText(event.severity)?.toLowerCase();
  const kind = cleanText(event.kind)?.toLowerCase();
  return severity === "error" || kind === "error";
}

function isWarningEvent(event: WorkflowInspectorEvent): boolean {
  const severity = cleanText(event.severity)?.toLowerCase();
  const kind = cleanText(event.kind)?.toLowerCase();
  return severity === "warning" || kind === "warning" || kind === "watchdog";
}

function formatAttention(summary: WorkflowInspectorAttentionSummary): string {
  const reason = summary.reasons[0] ? ` — ${summary.reasons[0]}` : "";
  return `${summary.badge} ${summary.label}${reason}`;
}

function formatStageCounts(counts: WorkflowInspectorStageRow["counts"]): string {
  const details = [`${counts.done}/${counts.total}`];
  if (counts.running > 0) details.push(`${counts.running} running`);
  if (counts.error > 0) details.push(`${counts.error} errors`);
  if (counts.queued > 0) details.push(`${counts.queued} queued`);
  if (counts.skipped > 0) details.push(`${counts.skipped} skipped`);
  return details.join(" · ");
}

function formatAgentCounts(
  run: Pick<WorkflowInspectorRunView, "agentCount" | "doneCount" | "runningCount" | "errorCount">,
): string {
  const details = [`${run.doneCount}/${run.agentCount} done`];
  if (run.runningCount > 0) details.push(`${run.runningCount} running`);
  if (run.errorCount > 0) details.push(`${run.errorCount} errors`);
  return details.join(" · ");
}

function formatWorkflowEvent(event: WorkflowInspectorEvent): string {
  const title = cleanText(event.title) ?? cleanText(event.phase) ?? cleanText(event.kind) ?? "event";
  const severity = event.severity && event.severity !== "info" ? ` ${event.severity}` : "";
  const phase = event.phase && event.phase !== title ? ` [${event.phase}]` : "";
  const message = cleanText(event.message);
  const suffix = message && message !== title ? ` — ${message}` : "";
  return `${title}${severity}${phase}${suffix}`;
}

function latestNarratorEvent(events: WorkflowInspectorEvent[]): WorkflowInspectorEvent | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event && cleanText(event.kind)?.toLowerCase() === "narrator") return event;
  }
  return undefined;
}

function narratorModel(event: WorkflowInspectorEvent): string | undefined {
  return cleanText(narratorData(event).narratorModel);
}

function narratorUsageTotal(event: WorkflowInspectorEvent): number | undefined {
  const usage = narratorData(event).narratorUsage;
  if (!isRecord(usage)) return undefined;
  const total = usage.total;
  return typeof total === "number" && Number.isFinite(total) ? total : undefined;
}

function narratorSpend(event: WorkflowInspectorEvent): string | undefined {
  const cost = narratorData(event).narratorCostUsd;
  return typeof cost === "number" && Number.isFinite(cost) ? String(cost) : undefined;
}

function narratorData(event: WorkflowInspectorEvent): Record<string, unknown> {
  return isRecord(event.data) ? event.data : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function workflowEventIcon(kind: string): string {
  switch (kind) {
    case "phase":
      return "◇";
    case "agent":
      return "●";
    case "finding":
      return "!";
    case "error":
      return "✗";
    default:
      return "•";
  }
}

function statusIcon(status: string): string {
  switch (status) {
    case "running":
      return "◆";
    case "paused":
      return "⏸";
    case "pending":
      return "·";
    default:
      return "•";
  }
}

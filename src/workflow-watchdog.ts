import { type WorkflowEvent, type WorkflowEventInput, workflowEventInputs } from "./workflow-events.js";

export interface WorkflowWatchdogThresholds {
  runIdleInfoMs: number;
  runningAgentIdleWarningMs: number;
}

export interface WorkflowWatchdogState {
  emittedWindowKeys: Set<string>;
  lastHistoryActivityAtByRunAgent: Map<string, number>;
  historySignatureByRunAgent?: Map<string, string>;
}

export interface WorkflowWatchdogManager {
  listRuns(): unknown[];
  getRun(runId: string): unknown;
  appendHostWorkflowEvent?(runId: string, input: WorkflowEventInput): WorkflowEvent | undefined;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface WorkflowWatchdogOptions {
  now?: () => number;
  thresholds?: Partial<WorkflowWatchdogThresholds>;
  intervalMs?: number;
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export const DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS: WorkflowWatchdogThresholds = {
  runIdleInfoMs: 5 * 60_000,
  runningAgentIdleWarningMs: 10 * 60_000,
};

interface RunView {
  runId: string;
  name?: string;
  status?: string;
  currentPhase?: string;
  startedAt?: number;
  updatedAt?: number;
  errorCount?: number;
  events: WorkflowEvent[];
  agents: AgentView[];
}

interface AgentView {
  id?: number;
  label: string;
  phase?: string;
  status?: string;
  error?: string;
  startedAt?: number;
  history?: unknown[];
}

export function createWorkflowWatchdogState(): WorkflowWatchdogState {
  return {
    emittedWindowKeys: new Set<string>(),
    lastHistoryActivityAtByRunAgent: new Map<string, number>(),
    historySignatureByRunAgent: new Map<string, string>(),
  };
}

export function checkWorkflowWatchdog(
  manager: WorkflowWatchdogManager,
  state: WorkflowWatchdogState,
  options: WorkflowWatchdogOptions = {},
): WorkflowEvent[] {
  const appendHostWorkflowEvent = manager.appendHostWorkflowEvent;
  if (typeof appendHostWorkflowEvent !== "function") return [];

  const now = options.now?.() ?? Date.now();
  const thresholds = normalizeThresholds(options.thresholds);
  const emitted: WorkflowEvent[] = [];

  for (const run of collectRunViews(manager)) {
    const errorEvent = buildErrorSignal(run, now);
    if (errorEvent) {
      const event = appendWatchdogEvent(manager, state, run, errorEvent);
      if (event) emitted.push(event);
      continue;
    }

    if (!isRunningStatus(run.status)) continue;

    const lastRunActivityAt = lastRunActivity(run);
    if (lastRunActivityAt !== undefined) {
      const ageMs = Math.max(0, now - lastRunActivityAt);
      if (ageMs > thresholds.runIdleInfoMs) {
        const event = appendWatchdogEvent(
          manager,
          state,
          run,
          buildRunIdleSignal(run, now, lastRunActivityAt, ageMs, thresholds.runIdleInfoMs),
        );
        if (event) emitted.push(event);
      }
    }

    for (const agent of run.agents) {
      if (!isRunningStatus(agent.status)) continue;
      const lastAgentActivityAt = lastAgentActivity(run, agent, state, now);
      if (lastAgentActivityAt === undefined) continue;
      const ageMs = Math.max(0, now - lastAgentActivityAt);
      if (ageMs <= thresholds.runningAgentIdleWarningMs) continue;
      const event = appendWatchdogEvent(
        manager,
        state,
        run,
        buildAgentIdleSignal(run, agent, lastAgentActivityAt, ageMs, thresholds.runningAgentIdleWarningMs),
      );
      if (event) emitted.push(event);
    }
  }

  return emitted;
}

export function installWorkflowWatchdog(
  manager: WorkflowWatchdogManager,
  options: WorkflowWatchdogOptions = {},
): () => void {
  const state = createWorkflowWatchdogState();
  const intervalMs = positiveMs(options.intervalMs, 60_000);
  const setTimer = options.setInterval ?? ((callback, ms) => globalThis.setInterval(callback, ms));
  const clearTimer =
    options.clearInterval ?? ((handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>));
  const tick = () => {
    checkWorkflowWatchdog(manager, state, options);
  };
  const handle = setTimer(tick, intervalMs);
  return () => clearTimer(handle);
}

function collectRunViews(manager: WorkflowWatchdogManager): RunView[] {
  return manager.listRuns().flatMap((rawRun) => {
    const persisted = asRecord(rawRun);
    const runId = asString(persisted?.runId);
    if (!runId) return [];
    const live = asRecord(manager.getRun(runId));
    const snapshot = asRecord(live?.snapshot);
    const persistedAgents = agentsFrom(asArray(persisted?.agents));
    const liveAgents = agentsFrom(asArray(snapshot?.agents));

    return [
      {
        runId,
        name: asString(snapshot?.name) ?? asString(persisted?.workflowName),
        status: asString(live?.status) ?? asString(persisted?.status),
        currentPhase: asString(snapshot?.currentPhase) ?? asString(persisted?.currentPhase),
        startedAt: timestampFrom(live?.startedAt) ?? timestampFrom(persisted?.startedAt),
        updatedAt: timestampFrom(persisted?.updatedAt),
        errorCount: asNumber(snapshot?.errorCount),
        events: mergeEvents(eventsFrom(asArray(persisted?.events)), eventsFrom(asArray(snapshot?.events))),
        agents: mergeAgentViews(persistedAgents, liveAgents),
      },
    ];
  });
}

function mergeAgentViews(persistedAgents: AgentView[], liveAgents: AgentView[]): AgentView[] {
  if (!liveAgents.length) return persistedAgents;
  if (!persistedAgents.length) return liveAgents;
  return liveAgents.map((agent) => {
    const persisted = persistedAgents.find((candidate) => sameAgent(candidate, agent));
    return persisted ? { ...persisted, ...agent } : agent;
  });
}

function agentsFrom(values: unknown[]): AgentView[] {
  return values.flatMap((value) => {
    const input = asRecord(value);
    const label = asString(input?.label) ?? asString(input?.title);
    if (!input || !label) return [];
    return [
      {
        id: asNumber(input.id),
        label,
        phase: asString(input.phase),
        status: asString(input.status),
        error: asString(input.error),
        startedAt: timestampFrom(input.startedAt),
        history: asArray(input.history),
      },
    ];
  });
}

function eventsFrom(values: unknown[]): WorkflowEvent[] {
  return values.flatMap((value) => {
    const event = asRecord(value);
    if (!event) return [];
    const kind = asString(event.kind);
    const message = asString(event.message);
    const timestamp = asNumber(event.timestamp);
    if (!kind || !message || timestamp === undefined) return [];
    return [event as unknown as WorkflowEvent];
  });
}

function mergeEvents(...eventGroups: WorkflowEvent[][]): WorkflowEvent[] {
  const byKey = new Map<string, WorkflowEvent>();
  for (const event of eventGroups.flat()) {
    const key = event.id || `${event.kind}:${event.timestamp}:${event.agentId ?? ""}:${event.message}`;
    byKey.set(key, event);
  }
  return [...byKey.values()].sort((left, right) => left.timestamp - right.timestamp);
}

function buildErrorSignal(run: RunView, now: number): WorkflowEventInput | undefined {
  const status = run.status?.toLowerCase();
  if (status === "failed" || status === "error") {
    const lastErrorAt = latestEventAt(
      run.events.filter((event) => event.severity === "error" || event.kind === "error"),
    );
    const evidenceAt = lastErrorAt ?? run.updatedAt ?? now;
    return workflowEventInputs.watchdog({
      severity: "error",
      title: "Workflow error evidence",
      message: `Workflow status is ${status}; error evidence is present in the run history.`,
      signal: "run-error",
      subject: run.name ?? run.runId,
      lastActivityAt: evidenceAt,
      evidence: [`run status: ${status}`, `error evidence at: ${evidenceAt}`],
      suggestedActions: ["focus-inspector", "open-workflows", "stop-run", "restart-selected-run", "wait"],
      data: { status },
      replayKey: `watchdog:${run.runId}:run-error:error:${status}:${evidenceAt}`,
    });
  }

  const erroredAgent = run.agents.find((agent) => agent.status === "error");
  if (erroredAgent || (run.errorCount ?? 0) > 0) {
    const agent = erroredAgent;
    const subject = agent?.label ?? run.name ?? run.runId;
    const evidenceAt =
      latestEventAt(run.events.filter((event) => event.severity === "error" || event.kind === "error")) ?? now;
    return workflowEventInputs.watchdog({
      severity: "error",
      title: "Agent error evidence",
      message: `Agent ${subject} reports error status in the workflow history.`,
      signal: "agent-error",
      subject,
      agentId: agent?.id,
      phase: agent?.phase ?? run.currentPhase,
      lastActivityAt: evidenceAt,
      evidence: [
        `agent status: error`,
        agent?.error ? `agent error: ${agent.error}` : "snapshot error count is above zero",
      ],
      suggestedActions: ["focus-inspector", "open-workflows", "stop-run", "restart-selected-run", "wait"],
      data: { errorCount: run.errorCount },
      replayKey: `watchdog:${run.runId}:agent-error:error:${agentKey(agent)}:${evidenceAt}`,
    });
  }

  return undefined;
}

function buildRunIdleSignal(
  run: RunView,
  now: number,
  lastActivityAt: number,
  ageMs: number,
  thresholdMs: number,
): WorkflowEventInput {
  const window = thresholdWindow(ageMs, thresholdMs);
  return workflowEventInputs.watchdog({
    severity: "info",
    title: "No recent workflow event activity",
    message: `No non-watchdog workflow event activity for ${formatDuration(ageMs)}; latest workflow activity is older than the ${formatDuration(thresholdMs)} threshold.`,
    signal: "run-idle",
    subject: run.name ?? run.runId,
    ageMs,
    thresholdMs,
    lastActivityAt,
    evidence: [
      `run status: ${run.status ?? "unknown"}`,
      `last non-watchdog workflow event at: ${lastActivityAt}`,
      `checked at: ${now}`,
    ],
    suggestedActions: ["focus-inspector", "open-workflows", "wait"],
    data: { window },
    replayKey: `watchdog:${run.runId}:run-idle:info:${thresholdMs}:${lastActivityAt}:window-${window}`,
  });
}

function buildAgentIdleSignal(
  run: RunView,
  agent: AgentView,
  lastActivityAt: number,
  ageMs: number,
  thresholdMs: number,
): WorkflowEventInput {
  const window = thresholdWindow(ageMs, thresholdMs);
  return workflowEventInputs.watchdog({
    severity: "warning",
    title: "Quiet running agent activity",
    message: `Agent ${agent.label} has no agent event/history activity for ${formatDuration(ageMs)}.`,
    signal: "agent-idle",
    subject: agent.label,
    ageMs,
    thresholdMs,
    lastActivityAt,
    agentId: agent.id,
    phase: agent.phase ?? run.currentPhase,
    evidence: [
      `agent ${agent.label} status: ${agent.status ?? "unknown"}`,
      `last agent event/history activity at: ${lastActivityAt}`,
    ],
    suggestedActions: ["focus-inspector", "open-workflows", "pause-run", "stop-run", "restart-selected-run", "wait"],
    data: { window },
    replayKey: `watchdog:${run.runId}:agent-idle:warning:${agentKey(agent)}:${thresholdMs}:${lastActivityAt}:window-${window}`,
  });
}

function appendWatchdogEvent(
  manager: WorkflowWatchdogManager,
  state: WorkflowWatchdogState,
  run: RunView,
  input: WorkflowEventInput,
): WorkflowEvent | undefined {
  const replayKey = input.replayKey;
  if (replayKey && state.emittedWindowKeys.has(replayKey)) return undefined;
  if (replayKey && run.events.some((event) => event.kind === "watchdog" && event.replayKey === replayKey)) {
    state.emittedWindowKeys.add(replayKey);
    return undefined;
  }

  const event = manager.appendHostWorkflowEvent?.(run.runId, input);
  if (!event) return undefined;
  if (replayKey) state.emittedWindowKeys.add(replayKey);
  return event;
}

function lastRunActivity(run: RunView): number | undefined {
  return latestEventAt(run.events.filter(isWorkflowActivityEvent)) ?? run.startedAt;
}

function lastAgentActivity(
  run: RunView,
  agent: AgentView,
  state: WorkflowWatchdogState,
  now: number,
): number | undefined {
  return maxTimestamp([
    latestEventAt(run.events.filter((event) => isWorkflowActivityEvent(event) && eventMatchesAgent(event, agent))),
    historyActivityAt(run.runId, agent, state, now),
    agent.startedAt,
  ]);
}

function historyActivityAt(
  runId: string,
  agent: AgentView,
  state: WorkflowWatchdogState,
  now: number,
): number | undefined {
  const history = agent.history ?? [];
  const key = `${runId}:${agentKey(agent)}`;
  const explicitTimestamp = latestHistoryTimestamp(history);
  const remembered = state.lastHistoryActivityAtByRunAgent.get(key);
  if (explicitTimestamp !== undefined) {
    const next = maxTimestamp([explicitTimestamp, remembered]) ?? explicitTimestamp;
    state.lastHistoryActivityAtByRunAgent.set(key, next);
    if (history.length) ensureHistorySignatureMap(state).set(key, historySignature(history));
    return next;
  }

  if (!history.length) return remembered;

  const signature = historySignature(history);
  const signatures = ensureHistorySignatureMap(state);
  if (signatures.get(key) !== signature) {
    signatures.set(key, signature);
    state.lastHistoryActivityAtByRunAgent.set(key, now);
    return now;
  }
  return remembered;
}

function latestHistoryTimestamp(history: unknown[]): number | undefined {
  return maxTimestamp(
    history.map((entry) => {
      const record = asRecord(entry);
      return asNumber(record?.timestamp);
    }),
  );
}

function historySignature(history: unknown[]): string {
  return JSON.stringify(
    history.map((entry) => {
      const record = asRecord(entry);
      if (!record) return String(entry);
      return {
        role: asString(record.role),
        kind: asString(record.kind),
        toolName: asString(record.toolName),
        isError: Boolean(record.isError),
        text: asString(record.text),
      };
    }),
  );
}

function ensureHistorySignatureMap(state: WorkflowWatchdogState): Map<string, string> {
  state.historySignatureByRunAgent ??= new Map<string, string>();
  return state.historySignatureByRunAgent;
}

function isWorkflowActivityEvent(event: WorkflowEvent): boolean {
  return event.kind !== "watchdog" && event.kind !== "narrator";
}

function eventMatchesAgent(event: WorkflowEvent, agent: AgentView): boolean {
  if (event.agentId !== undefined && agent.id !== undefined) return event.agentId === agent.id;
  if (event.kind !== "agent") return false;
  return normalizeIdentity(event.title) === normalizeIdentity(agent.label);
}

function sameAgent(left: AgentView, right: AgentView): boolean {
  if (left.id !== undefined && right.id !== undefined) return left.id === right.id;
  return normalizeIdentity(left.label) === normalizeIdentity(right.label);
}

function isRunningStatus(status: string | undefined): boolean {
  return status === "running" || status === "pending" || status === "queued";
}

function latestEventAt(events: WorkflowEvent[]): number | undefined {
  return maxTimestamp(events.map((event) => event.timestamp));
}

function maxTimestamp(values: Array<number | undefined>): number | undefined {
  let max: number | undefined;
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    max = max === undefined ? value : Math.max(max, value);
  }
  return max;
}

function thresholdWindow(ageMs: number, thresholdMs: number): number {
  return Math.max(1, Math.floor(ageMs / thresholdMs));
}

function normalizeThresholds(thresholds: Partial<WorkflowWatchdogThresholds> | undefined): WorkflowWatchdogThresholds {
  return {
    runIdleInfoMs: positiveMs(thresholds?.runIdleInfoMs, DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS.runIdleInfoMs),
    runningAgentIdleWarningMs: positiveMs(
      thresholds?.runningAgentIdleWarningMs,
      DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS.runningAgentIdleWarningMs,
    ),
  };
}

function positiveMs(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function formatDuration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
  return `${Math.round(ms / 1000)}s`;
}

function agentKey(agent: AgentView | undefined): string {
  if (!agent) return "run";
  return agent.id !== undefined ? String(agent.id) : normalizeIdentity(agent.label);
}

function normalizeIdentity(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timestampFrom(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

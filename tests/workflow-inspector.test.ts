import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it, mock } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createWorkflowEvent, workflowEventInputs } from "../src/workflow-events.js";

// Workflow Inspector contracts load the production module lazily so new Slice 3
// tests can pin desired APIs before the implementation exists.
type WorkflowInspectorState = {
  selectedRunId?: string;
  focused: boolean;
  closed: boolean;
};

type AttentionLevel = "error" | "warning" | "active" | "paused" | "completed" | "idle";

type AttentionSummary = {
  level: AttentionLevel;
  rank: number;
  badge: string;
  label: string;
  reasons: string[];
};

type StageRow = {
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
  attention: AttentionSummary;
  lastEventTimestamp?: number;
  agents: Array<{
    id: number;
    label: string;
    status: string;
    marker: string;
    attention: AttentionSummary;
    lastEventTimestamp?: number;
  }>;
};

type StageSnapshotLike = {
  runId?: string;
  phases?: string[];
  currentPhase?: string;
  agents?: AgentLike[];
  events?: WorkflowEventLike[];
};

type AttentionRunLike = {
  runId: string;
  status?: string;
  updatedAt?: string;
  completedAt?: string;
  agents?: AgentLike[];
  events?: WorkflowEventLike[];
  runningCount?: number;
  errorCount?: number;
  snapshot?: {
    runningCount?: number;
    errorCount?: number;
    agents?: AgentLike[];
    events?: WorkflowEventLike[];
  };
};

type WorkflowInspectorModule = {
  createWorkflowInspectorState(input?: Partial<WorkflowInspectorState>): WorkflowInspectorState;
  deriveWorkflowStageRows(snapshot: StageSnapshotLike, events?: WorkflowEventLike[]): StageRow[];
  classifyWorkflowAttention(run: AttentionRunLike, now?: number): AttentionSummary;
  buildWorkflowInspectorView(source: InspectorSource, state: WorkflowInspectorState): InspectorView;
  renderWorkflowInspector(
    source: InspectorSource,
    state: WorkflowInspectorState,
    options?: { width?: number; height?: number; now?: number; theme?: ThemeLike },
  ): string[];
  reduceWorkflowInspectorState(
    state: WorkflowInspectorState,
    action: "focus" | "unfocus" | "close" | "toggleFocus" | "selectNext" | "selectPrevious",
    source: InspectorSource,
  ): WorkflowInspectorState;
  keyToWorkflowInspectorAction(
    keyId: string | undefined,
  ): "focus" | "unfocus" | "close" | "toggleFocus" | "selectNext" | "selectPrevious" | "none";
  shouldShowWorkflowInspector(
    source: InspectorSource,
    state: WorkflowInspectorState,
    size: { columns: number; rows: number },
  ): boolean;
  installWorkflowInspector(pi: FakePi, manager: FakeManager, ui: FakeUi): void;
};

type ThemeLike = {
  fg(color: string, text: string): string;
  bold(text: string): string;
  bg?(color: string, text: string): string;
};

type InspectorSource = {
  listRuns(): PersistedRunLike[];
  getRun(runId: string): ManagedRunLike | undefined;
};

type InspectorView = {
  visible: boolean;
  focused: boolean;
  closed: boolean;
  runs: Array<{
    runId: string;
    name: string;
    status: string;
    selected: boolean;
    currentPhase?: string;
    agentCount: number;
    doneCount: number;
    runningCount: number;
    errorCount: number;
    attention: AttentionSummary;
    stageRows: StageRow[];
    recentEvents: WorkflowEventLike[];
  }>;
  selectedRun?: {
    runId: string;
    name: string;
    currentPhase?: string;
    agentCount: number;
    doneCount: number;
    runningCount: number;
    errorCount: number;
    attention: AttentionSummary;
    stageRows: StageRow[];
    recentEvents: WorkflowEventLike[];
  };
};

type WorkflowEventLike = {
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
};

type AgentLike = {
  id: number;
  label: string;
  phase?: string;
  prompt: string;
  status: "queued" | "running" | "done" | "error" | "skipped";
  resultPreview?: string;
  error?: string;
  tokens?: number;
  model?: string;
};

type PersistedRunLike = {
  runId: string;
  workflowName: string;
  script: string;
  status: string;
  phases: string[];
  currentPhase?: string;
  agents: AgentLike[];
  logs: string[];
  events?: WorkflowEventLike[];
  startedAt: string;
  updatedAt: string;
};

type ManagedRunLike = {
  runId: string;
  status: string;
  snapshot: {
    name: string;
    phases: string[];
    currentPhase?: string;
    logs: string[];
    agents: AgentLike[];
    agentCount: number;
    runningCount: number;
    doneCount: number;
    errorCount: number;
    events?: WorkflowEventLike[];
    runId: string;
  };
};

type FakePi = {
  registerShortcut: (shortcut: string, options: { description?: string; handler: (ctx?: unknown) => unknown }) => void;
};

type FakeUi = {
  custom: (
    factory: (tui: FakeTui, theme: ThemeLike, keybindings: unknown, done: () => void) => FakeComponent,
    options: FakeOverlayOptions,
  ) => FakeOverlayHandle;
};

type FakeOverlayOptions = {
  overlay?: boolean;
  overlayOptions?: {
    anchor?: string;
    width?: string | number;
    minWidth?: number;
    margin?: unknown;
    visible?: (termWidth: number, termHeight: number) => boolean;
  };
  onHandle?: (handle: FakeOverlayHandle) => void;
};

type FakeOverlayHandle = {
  focus: ReturnType<typeof mock.fn>;
  unfocus: ReturnType<typeof mock.fn>;
  setHidden: ReturnType<typeof mock.fn>;
  hide: ReturnType<typeof mock.fn>;
  isFocused: () => boolean;
};

type FakeTui = {
  terminal: { columns: number; rows: number };
  requestRender: ReturnType<typeof mock.fn>;
};

type FakeComponent = {
  render(width: number): string[];
  handleInput?: (data: string) => void;
  dispose?: () => void;
};

const plainTheme: ThemeLike = {
  fg: (_color, text) => text,
  bold: (text) => text,
  bg: (_color, text) => text,
};

async function loadInspector(): Promise<WorkflowInspectorModule> {
  return import("../src/workflow-inspector.js") as Promise<WorkflowInspectorModule>;
}

class FakeManager extends EventEmitter implements InspectorSource {
  constructor(
    private runs: PersistedRunLike[],
    private liveRuns: ManagedRunLike[] = [],
  ) {
    super();
  }

  listRuns(): PersistedRunLike[] {
    return this.runs;
  }

  getRun(runId: string): ManagedRunLike | undefined {
    return this.liveRuns.find((run) => run.runId === runId);
  }
}

function agent(
  id: number,
  label: string,
  status: AgentLike["status"],
  phase?: string,
  opts: { tokens?: number; resultPreview?: string; error?: string } = {},
): AgentLike {
  return {
    id,
    label,
    status,
    phase,
    prompt: `run ${label}`,
    ...opts,
  };
}

function event(
  runId: string,
  sequence: number,
  kind: string,
  title: string,
  message: string,
  opts: { phase?: string; severity?: string; timestamp?: number } = {},
): WorkflowEventLike {
  return {
    id: `${runId}:${String(sequence).padStart(6, "0")}`,
    runId,
    timestamp: opts.timestamp ?? sequence,
    kind,
    severity: opts.severity,
    phase: opts.phase,
    title,
    message,
  };
}

function persistedRun(input: {
  runId: string;
  name: string;
  status?: string;
  currentPhase?: string;
  phases?: string[];
  agents?: AgentLike[];
  events?: WorkflowEventLike[];
}): PersistedRunLike {
  return {
    runId: input.runId,
    workflowName: input.name,
    script: "export const meta = { name: 'test', description: 'test' }",
    status: input.status ?? "running",
    phases: input.phases ?? (input.currentPhase ? [input.currentPhase] : []),
    currentPhase: input.currentPhase,
    agents: input.agents ?? [],
    logs: [],
    events: input.events,
    startedAt: "2026-06-12T20:00:00.000Z",
    updatedAt: "2026-06-12T20:00:01.000Z",
  };
}

function liveRun(input: {
  runId: string;
  name: string;
  status?: string;
  currentPhase?: string;
  phases?: string[];
  agents?: AgentLike[];
  events?: WorkflowEventLike[];
}): ManagedRunLike {
  const agents = input.agents ?? [];
  return {
    runId: input.runId,
    status: input.status ?? "running",
    snapshot: {
      name: input.name,
      phases: input.phases ?? (input.currentPhase ? [input.currentPhase] : []),
      currentPhase: input.currentPhase,
      logs: [],
      agents,
      agentCount: agents.length,
      runningCount: agents.filter((a) => a.status === "running").length,
      doneCount: agents.filter((a) => a.status === "done").length,
      errorCount: agents.filter((a) => a.status === "error").length,
      events: input.events,
      runId: input.runId,
    },
  };
}

function activeManager(): FakeManager {
  const runId = "run-alpha";
  const agents = [
    agent(1, "inventory", "done", "Reconcile", { tokens: 120 }),
    agent(2, "compare findings", "running", "Reconcile"),
  ];
  const events = [
    event(runId, 1, "phase", "Reconcile", "Entered Reconcile", { phase: "Reconcile" }),
    event(runId, 2, "finding", "Auth gap", "Route X lacks an auth guard", {
      phase: "Reconcile",
      severity: "warning",
    }),
  ];
  return new FakeManager(
    [persistedRun({ runId, name: "launch_ultra_goal", currentPhase: "Plan", agents: [], events: [] })],
    [liveRun({ runId, name: "launch_ultra_goal", currentPhase: "Reconcile", agents, events })],
  );
}

describe("Workflow Inspector shell contracts", () => {
  it("derives a stage tree from phases, agents, unphased work, current phase, and events", async () => {
    const { deriveWorkflowStageRows } = await loadInspector();
    const runId = "stage-run";
    const agents = [
      agent(1, "plan inventory", "done", "Plan", { tokens: 50, resultPreview: "inventory complete" }),
      agent(2, "active executor", "running", "Execute"),
      agent(3, "failing verifier", "error", "Execute", { error: "red contract failed" }),
      agent(4, "optional cleanup", "skipped", "Cleanup"),
      agent(5, "intake", "queued"),
    ];
    const events = [
      event(runId, 1, "phase", "Plan", "Planning started", { phase: "Plan", timestamp: 1000 }),
      event(runId, 2, "phase", "Validate", "Validation appeared from an event", {
        phase: "Validate",
        timestamp: 2000,
      }),
      event(runId, 3, "agent", "failing verifier", "failing verifier error", {
        phase: "Execute",
        severity: "error",
        timestamp: 3000,
      }),
    ];

    const rows = deriveWorkflowStageRows(
      {
        runId,
        phases: ["Plan", "Execute"],
        currentPhase: "Execute",
        agents,
        events,
      },
      events,
    );

    assert.deepEqual(
      rows.map((row) => row.title),
      ["Plan", "Execute", "Cleanup", "Validate", "Unphased"],
      "declared phases stay first, then agent-only phases, event-only phases, and unphased agents",
    );

    const execute = rows.find((row) => row.title === "Execute");
    assert.ok(execute, "current phase row should exist");
    assert.equal(execute.current, true);
    assert.deepEqual(execute.counts, { total: 2, queued: 0, running: 1, done: 0, error: 1, skipped: 0 });
    assert.equal(execute.attention.level, "error", "agent errors make the stage need attention");
    assert.equal(execute.lastEventTimestamp, 3000, "stage activity uses existing workflow events");
    assert.deepEqual(
      execute.agents.map((row) => ({ label: row.label, status: row.status, marker: row.marker })),
      [
        { label: "active executor", status: "running", marker: "●" },
        { label: "failing verifier", status: "error", marker: "!" },
      ],
      "agent rows carry status markers for the stage tree renderer",
    );

    const cleanup = rows.find((row) => row.title === "Cleanup");
    assert.equal(cleanup?.counts.skipped, 1, "agent-only phases are appended and keep skipped counts");
    assert.equal(cleanup?.agents[0]?.marker, "↷");

    const validate = rows.find((row) => row.title === "Validate");
    assert.equal(validate?.counts.total, 0, "event-only phases are visible even before agents exist");
    assert.equal(validate?.lastEventTimestamp, 2000);

    const unphased = rows.find((row) => row.title === "Unphased");
    assert.equal(unphased?.counts.queued, 1, "agents without a phase are grouped under Unphased");
    assert.equal(unphased?.agents[0]?.marker, "·");

    const runningOnlyRows = deriveWorkflowStageRows({ runId, agents: [agent(6, "runtime", "running", "Runtime")] }, []);
    assert.equal(
      runningOnlyRows.find((row) => row.title === "Runtime")?.current,
      true,
      "a phase with running agents is current even when currentPhase is absent",
    );
  });

  it("classifies attention from existing status, counts, agents, and event signals only", async () => {
    const { classifyWorkflowAttention } = await loadInspector();
    const now = 60_000;

    const failed = classifyWorkflowAttention({ runId: "failed", status: "failed", events: [] }, now);
    assert.equal(failed.level, "error");
    assert.equal(failed.badge, "!");
    assert.ok(failed.reasons.some((reason) => /status/i.test(reason)));

    const agentError = classifyWorkflowAttention(
      {
        runId: "agent-error",
        status: "running",
        snapshot: { errorCount: 1, agents: [agent(1, "broken", "error", "Execute")] },
      },
      now,
    );
    assert.equal(agentError.level, "error");
    assert.ok(agentError.reasons.some((reason) => /agent/i.test(reason)));

    const warning = classifyWorkflowAttention(
      {
        runId: "warning",
        status: "running",
        events: [event("warning", 1, "watchdog", "No activity", "No event for five minutes", { severity: "warning" })],
      },
      now,
    );
    assert.equal(warning.level, "warning", "existing watchdog data events are consumed but not emitted here");
    assert.equal(warning.badge, "!");
    assert.ok(
      warning.rank < classifyWorkflowAttention({ runId: "active", status: "running", runningCount: 1 }, now).rank,
    );

    const findingWarning = classifyWorkflowAttention(
      {
        runId: "finding-warning",
        status: "running",
        events: [event("finding-warning", 1, "finding", "Risk found", "Needs review", { severity: "warning" })],
      },
      now,
    );
    assert.equal(findingWarning.level, "warning", "existing finding events may raise attention without adding globals");

    assert.equal(
      classifyWorkflowAttention({ runId: "active", status: "running", runningCount: 1 }, now).level,
      "active",
    );
    assert.equal(classifyWorkflowAttention({ runId: "paused", status: "paused" }, now).level, "paused");
    assert.equal(
      classifyWorkflowAttention(
        { runId: "completed", status: "completed", completedAt: "2026-06-12T20:00:00.000Z" },
        now,
      ).level,
      "completed",
    );
  });

  it("classifies finding attention from normalized finding severity", async () => {
    const { classifyWorkflowAttention } = await loadInspector();

    const lowFinding = createWorkflowEvent(
      "finding-low",
      1,
      workflowEventInputs.finding({
        title: "FYI",
        message: "Low severity finding should remain activity only",
        severity: "low",
      }),
      1_000,
    );
    assert.equal(lowFinding.severity, "info", "low finding severity is normalized to info attention");
    assert.equal((lowFinding.data as { severity?: string }).severity, "low", "finding data preserves low severity");
    assert.equal(
      classifyWorkflowAttention({ runId: "finding-low", status: "running", events: [lowFinding] }).level,
      "active",
      "low findings should not raise warning attention",
    );

    for (const severity of ["info", "success"] as const) {
      const runId = `finding-${severity}`;
      assert.equal(
        classifyWorkflowAttention({
          runId,
          status: "running",
          events: [event(runId, 1, "finding", "FYI", "Informational finding", { severity })],
        }).level,
        "active",
        `${severity} findings should remain activity without warning attention`,
      );
    }

    const highFinding = createWorkflowEvent(
      "finding-high",
      1,
      workflowEventInputs.finding({ title: "Risk", message: "High severity finding needs review", severity: "high" }),
      2_000,
    );
    assert.equal(highFinding.severity, "warning", "high finding severity is normalized to warning attention");
    assert.equal(
      classifyWorkflowAttention({ runId: "finding-high", status: "running", events: [highFinding] }).level,
      "warning",
      "high findings still raise warning attention",
    );

    const warningFinding = classifyWorkflowAttention({
      runId: "finding-warning",
      status: "running",
      events: [event("finding-warning", 1, "finding", "Risk", "Needs review", { severity: "warning" })],
    });
    assert.equal(warningFinding.level, "warning", "warning findings still raise warning attention");

    const criticalFinding = createWorkflowEvent(
      "finding-critical",
      1,
      workflowEventInputs.finding({
        title: "Critical risk",
        message: "Critical finding needs intervention",
        severity: "critical",
      }),
      3_000,
    );
    assert.equal(criticalFinding.severity, "error", "critical finding severity is normalized to error attention");
    assert.equal(
      classifyWorkflowAttention({ runId: "finding-critical", status: "running", events: [criticalFinding] }).level,
      "error",
      "critical findings still raise error attention",
    );

    assert.equal(
      classifyWorkflowAttention({
        runId: "finding-error",
        status: "running",
        events: [event("finding-error", 1, "finding", "Failure", "Needs intervention", { severity: "error" })],
      }).level,
      "error",
      "error findings still raise error attention",
    );
  });

  it("keeps low-severity findings visible in inspector activity without warning badges", async () => {
    const { createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const runId = "finding-low-visible";
    const lowFinding = createWorkflowEvent(
      runId,
      1,
      workflowEventInputs.finding({
        title: "Documentation nit",
        message: "Optional wording can improve clarity",
        severity: "low",
        phase: "Review",
      }),
      10_000,
    );
    const manager = new FakeManager([
      persistedRun({
        runId,
        name: "low_noise_workflow",
        currentPhase: "Review",
        agents: [agent(1, "reviewer", "running", "Review")],
        events: [lowFinding],
      }),
    ]);

    const text = renderWorkflowInspector(manager, createWorkflowInspectorState(), {
      width: 88,
      height: 24,
      theme: plainTheme,
    }).join("\n");

    assert.doesNotMatch(text, /! .*low_noise_workflow/, "low findings do not raise an inspector warning badge");
    assert.match(text, /● .*low_noise_workflow/, "the running workflow remains active in the inspector rail");
    assert.match(text, /Documentation nit/, "low findings remain visible in recent workflow activity");
    assert.match(text, /Optional wording can improve clarity/);
  });

  it("is hidden when there are no rail-eligible workflow runs", async () => {
    const {
      buildWorkflowInspectorView,
      createWorkflowInspectorState,
      renderWorkflowInspector,
      shouldShowWorkflowInspector,
    } = await loadInspector();
    const manager = new FakeManager([
      persistedRun({ runId: "failed", name: "old failure", status: "failed" }),
      persistedRun({ runId: "aborted", name: "old aborted", status: "aborted" }),
    ]);
    const state = createWorkflowInspectorState();

    const view = buildWorkflowInspectorView(manager, state);

    assert.equal(view.visible, false, "no active or completed session runs means no pinned side panel");
    assert.deepEqual(view.runs, []);
    assert.equal(view.selectedRun, undefined);
    assert.deepEqual(renderWorkflowInspector(manager, state, { width: 80, theme: plainTheme }), []);
    assert.equal(shouldShowWorkflowInspector(manager, state, { columns: 120, rows: 30 }), false);
  });

  it("derives one active run from the live snapshot, including phase, agent counts, and recent workflow events", async () => {
    const { buildWorkflowInspectorView, createWorkflowInspectorState } = await loadInspector();
    const manager = activeManager();

    const view = buildWorkflowInspectorView(manager, createWorkflowInspectorState());

    assert.equal(view.visible, true);
    assert.equal(view.runs.length, 1);
    assert.equal(view.selectedRun?.runId, "run-alpha");
    assert.equal(view.selectedRun?.name, "launch_ultra_goal");
    assert.equal(view.selectedRun?.currentPhase, "Reconcile", "live snapshot beats older persisted currentPhase");
    assert.equal(view.selectedRun?.doneCount, 1);
    assert.equal(view.selectedRun?.runningCount, 1);
    assert.equal(view.selectedRun?.agentCount, 2);
    assert.equal(
      view.selectedRun?.attention.level,
      "warning",
      "existing warning events surface as selected-run attention",
    );
    assert.deepEqual(
      view.selectedRun?.stageRows.map((row) => row.title),
      ["Reconcile"],
      "selected-run view includes a derived Stage tree",
    );
    assert.deepEqual(
      view.selectedRun?.recentEvents.map((candidate) => candidate.title),
      ["Reconcile", "Auth gap"],
      "activity feed uses the Slice 1 event stream",
    );
  });

  it("recomputes live aggregate counts from snapshot agents when snapshot counters are stale", async () => {
    const { buildWorkflowInspectorView, createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const runId = "run-stale-live-counts";
    const live = liveRun({
      runId,
      name: "stale_count_workflow",
      currentPhase: "Execute",
      agents: [agent(1, "live executor", "running", "Execute")],
    });
    live.snapshot.agentCount = 0;
    live.snapshot.runningCount = 0;
    live.snapshot.doneCount = 0;
    live.snapshot.errorCount = 0;
    const manager = new FakeManager(
      [persistedRun({ runId, name: "stale_count_workflow", currentPhase: "Execute", agents: [] })],
      [live],
    );

    const view = buildWorkflowInspectorView(manager, createWorkflowInspectorState());

    assert.equal(view.runs[0]?.agentCount, 1, "rail summary should count the current live snapshot agents");
    assert.equal(view.runs[0]?.runningCount, 1, "rail summary should count the current running live agent");
    assert.equal(view.selectedRun?.agentCount, 1, "selected-run summary should count the current live snapshot agents");
    assert.equal(view.selectedRun?.runningCount, 1, "selected-run summary should count the current running live agent");
    assert.equal(view.selectedRun?.stageRows[0]?.counts.total, 1, "stage tree already derives counts from agents");
    assert.equal(view.selectedRun?.stageRows[0]?.counts.running, 1, "stage tree keeps the running agent visible");

    const lines = renderWorkflowInspector(manager, createWorkflowInspectorState(), {
      width: 88,
      height: 24,
      theme: plainTheme,
    });

    assert.ok(
      lines.some((line) => line.includes("stale_count_workflow") && line.includes("0/1") && line.includes("1 running")),
      `active-run rail should render 0/1 with one running agent:\n${lines.join("\n")}`,
    );
    assert.ok(
      lines.some((line) => line.trim() === "Agents: 0/1 done · 1 running"),
      `selected-run summary should render 0/1 with one running agent:\n${lines.join("\n")}`,
    );
    assert.equal(
      lines.some((line) => line.includes("0/0")),
      false,
      `stale zero aggregates should not leak into the inspector render:\n${lines.join("\n")}`,
    );
  });

  it("keeps completed current-session runs in the rail after active and paused runs without stealing selection", async () => {
    const { buildWorkflowInspectorView, createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const completedAgents = [agent(1, "final synth", "done", "Synthesize")];
    const manager = new FakeManager(
      [
        persistedRun({
          runId: "run-active",
          name: "active_workflow",
          currentPhase: "Execute",
          agents: [agent(1, "executor", "running", "Execute")],
        }),
        persistedRun({
          runId: "run-completed",
          name: "completed_workflow",
          status: "completed",
          currentPhase: "Synthesize",
          agents: completedAgents,
        }),
        persistedRun({
          runId: "run-paused",
          name: "paused_workflow",
          status: "paused",
          currentPhase: "Wait",
          agents: [agent(1, "paused", "done", "Wait")],
        }),
      ],
      [liveRun({ runId: "run-completed", name: "completed_workflow", status: "completed", agents: completedAgents })],
    );
    const state = createWorkflowInspectorState({ selectedRunId: "run-paused" });

    const view = buildWorkflowInspectorView(manager, state);

    assert.deepEqual(
      view.runs.map((run) => [run.runId, run.attention.level]),
      [
        ["run-active", "active"],
        ["run-paused", "paused"],
        ["run-completed", "completed"],
      ],
      "completed current-session runs stay visible after active and paused attention buckets",
    );
    assert.equal(view.selectedRun?.runId, "run-paused", "a completed run does not steal sticky detail selection");
    assert.equal(view.runs.find((run) => run.runId === "run-completed")?.selected, false);

    const lines = renderWorkflowInspector(manager, state, { width: 96, height: 24, theme: plainTheme });
    const activeIndex = lines.findIndex((line) => line.includes("active_workflow"));
    const pausedIndex = lines.findIndex((line) => line.includes("paused_workflow"));
    const completedIndex = lines.findIndex((line) => line.includes("completed_workflow"));

    assert.ok(completedIndex >= 0, `completed run should render in the rail:\n${lines.join("\n")}`);
    assert.ok(
      activeIndex >= 0 && pausedIndex > activeIndex && completedIndex > pausedIndex,
      `rail should render active, paused, then completed runs:\n${lines.join("\n")}`,
    );
  });

  it("renders the unfocused shell with the active-run rail, selected run detail, and event feed", async () => {
    const { createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const manager = activeManager();

    const text = renderWorkflowInspector(manager, createWorkflowInspectorState(), {
      width: 88,
      height: 24,
      theme: plainTheme,
    }).join("\n");

    assert.match(text, /Workflow Inspector \[live · Alt\+W focus · q close\]/);
    assert.match(text, /Active workflows/);
    assert.match(text, /! .*launch_ultra_goal/, "rail renders an attention badge for the warning run");
    assert.match(text, /Reconcile/);
    assert.match(text, /1\/2/);
    assert.match(text, /Stage tree/);
    assert.match(text, /✓ .*inventory/, "done agents render with status markers in the selected stage");
    assert.match(text, /● .*compare findings/, "running agents render with status markers in the selected stage");
    assert.match(text, /Recent events/);
    assert.match(text, /Auth gap/);
    assert.match(text, /Route X lacks an auth guard/);
  });

  it("surfaces workflow-authored progress and finding events without narrator or watchdog behavior", async () => {
    const { createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const runId = "run-authored-events";
    const manager = new FakeManager([
      persistedRun({
        runId,
        name: "authored_events_workflow",
        currentPhase: "Recon",
        agents: [agent(1, "reviewer", "running", "Recon")],
        events: [
          event(runId, 1, "progress", "Recon", "Comparing 6 worker reports", {
            phase: "Recon",
            severity: "info",
          }),
          event(runId, 2, "finding", "Auth gap", "Route X lacks an auth guard", {
            phase: "Recon",
            severity: "warning",
          }),
        ],
      }),
    ]);

    const text = renderWorkflowInspector(manager, createWorkflowInspectorState(), {
      width: 88,
      height: 24,
      theme: plainTheme,
    }).join("\n");

    assert.match(text, /Recent events/);
    assert.match(text, /Comparing 6 worker reports/);
    assert.match(text, /Auth gap/);
    assert.match(text, /Route X lacks an auth guard/);
    assert.doesNotMatch(text, /narrator|watchdog|idle threshold|restart/i);
  });

  it("renders narrator summaries as a dedicated grounded card with separate model spend labels", async () => {
    const { createWorkflowInspectorState, renderWorkflowInspector } = await loadInspector();
    const runId = "run-narrator-card";
    const narratorEvent: WorkflowEventLike = {
      id: "run-narrator-card:000007",
      runId,
      timestamp: 7_000,
      kind: "narrator",
      severity: "info",
      title: "Narrator summary",
      message: "Synthesize is merging reviewer reports; a watchdog warning is the only idle evidence.",
      data: {
        narratorModel: "fake/small-narrator",
        narratorUsage: { input: 12, output: 8, total: 20 },
        narratorCostUsd: 0.0021,
      },
    };
    const manager = new FakeManager([
      persistedRun({
        runId,
        name: "narrated_workflow",
        currentPhase: "Synthesize",
        agents: [agent(1, "final synth", "running", "Synthesize")],
        events: [
          event(runId, 1, "progress", "Synthesize", "Merging reviewer reports", {
            phase: "Synthesize",
          }),
          narratorEvent,
        ],
      }),
    ]);

    const text = renderWorkflowInspector(manager, createWorkflowInspectorState(), {
      width: 96,
      height: 30,
      theme: plainTheme,
    }).join("\n");

    assert.match(text, /Narrator summary/);
    assert.match(text, /Synthesize is merging reviewer reports/);
    assert.match(text, /Narrator model:\s*fake\/small-narrator/);
    assert.match(text, /Narrator usage:\s*20 tokens/);
    assert.match(text, /Narrator spend:\s*\$0\.0021/);
    assert.doesNotMatch(text, /Workflow usage:\s*20 tokens|Budget spend:\s*\$0\.0021/i);
  });

  it("sorts the rail by attention while preserving sticky selected-run state", async () => {
    const { buildWorkflowInspectorView, createWorkflowInspectorState, reduceWorkflowInspectorState } =
      await loadInspector();
    const manager = new FakeManager([
      persistedRun({
        runId: "run-running",
        name: "running_workflow",
        currentPhase: "Inventory",
        agents: [agent(1, "normal", "running", "Inventory")],
      }),
      persistedRun({
        runId: "run-paused",
        name: "paused_workflow",
        status: "paused",
        currentPhase: "Wait",
        agents: [agent(1, "paused", "done", "Wait")],
      }),
      persistedRun({
        runId: "run-warning",
        name: "warning_workflow",
        currentPhase: "Review",
        agents: [agent(1, "review", "running", "Review")],
        events: [event("run-warning", 1, "finding", "Risk", "Human review needed", { severity: "warning" })],
      }),
      persistedRun({
        runId: "run-error",
        name: "error_workflow",
        currentPhase: "Execute",
        agents: [agent(1, "broken", "error", "Execute", { error: "needs attention" })],
      }),
    ]);
    let state = createWorkflowInspectorState({ selectedRunId: "run-paused" });

    let view = buildWorkflowInspectorView(manager, state);
    assert.deepEqual(
      view.runs.map((run) => [run.runId, run.attention.level]),
      [
        ["run-error", "error"],
        ["run-warning", "warning"],
        ["run-running", "active"],
        ["run-paused", "paused"],
      ],
      "attention sorting outranks manager order but remains stable inside each bucket",
    );
    assert.equal(view.selectedRun?.runId, "run-paused", "selection is sticky even when the selected row sorts last");
    assert.equal(view.runs.find((run) => run.runId === "run-paused")?.selected, true);

    state = reduceWorkflowInspectorState(state, "selectNext", manager);
    view = buildWorkflowInspectorView(manager, state);
    assert.equal(view.selectedRun?.runId, "run-error", "keyboard navigation follows the sorted attention rail");

    const attentionChangedManager = new FakeManager([
      persistedRun({
        runId: "run-running",
        name: "running_workflow",
        currentPhase: "Inventory",
        agents: [agent(1, "now broken", "error", "Inventory", { error: "new attention" })],
      }),
      persistedRun({ runId: "run-paused", name: "paused_workflow", status: "paused", currentPhase: "Wait" }),
      persistedRun({
        runId: "run-warning",
        name: "warning_workflow",
        currentPhase: "Review",
        events: [event("run-warning", 1, "watchdog", "No activity", "No events", { severity: "warning" })],
      }),
      persistedRun({
        runId: "run-error",
        name: "error_workflow",
        currentPhase: "Execute",
        agents: [agent(1, "still broken", "error", "Execute")],
      }),
    ]);
    state = createWorkflowInspectorState({ selectedRunId: "run-warning" });
    view = buildWorkflowInspectorView(attentionChangedManager, state);
    assert.equal(view.selectedRun?.runId, "run-warning", "new attention elsewhere does not auto-switch detail view");
  });

  it("models focus, unfocus, close, and Alt+W reopen state without stealing editor input by default", async () => {
    const {
      buildWorkflowInspectorView,
      createWorkflowInspectorState,
      keyToWorkflowInspectorAction,
      reduceWorkflowInspectorState,
      renderWorkflowInspector,
    } = await loadInspector();
    const manager = activeManager();
    let state = createWorkflowInspectorState();

    assert.equal(state.focused, false);
    assert.equal(state.closed, false);
    assert.equal(buildWorkflowInspectorView(manager, state).focused, false);
    assert.match(
      renderWorkflowInspector(manager, state, { width: 88, theme: plainTheme }).join("\n"),
      /Alt\+W focus/,
      "visible-but-unfocused default exposes focus hint",
    );

    state = reduceWorkflowInspectorState(state, "focus", manager);
    assert.equal(state.focused, true);
    assert.match(
      renderWorkflowInspector(manager, state, { width: 88, theme: plainTheme }).join("\n"),
      /focused: Esc back · Alt\+W unfocus · q close/,
    );

    state = reduceWorkflowInspectorState(state, "unfocus", manager);
    assert.equal(state.focused, false);
    assert.equal(state.closed, false);

    state = reduceWorkflowInspectorState(state, "close", manager);
    assert.equal(state.focused, false);
    assert.equal(state.closed, true);
    assert.equal(buildWorkflowInspectorView(manager, state).visible, false);

    state = reduceWorkflowInspectorState(state, "toggleFocus", manager);
    assert.equal(state.closed, false, "Alt+W reopens a session-closed inspector");
    assert.equal(state.focused, true, "Alt+W focuses after reopening");

    assert.equal(keyToWorkflowInspectorAction("alt+w"), "toggleFocus");
    assert.equal(keyToWorkflowInspectorAction("escape"), "unfocus");
    assert.equal(keyToWorkflowInspectorAction("esc"), "unfocus");
    assert.equal(keyToWorkflowInspectorAction("q"), "close");
  });

  it("keeps every rendered line within the provided width and hides on narrow terminals", async () => {
    const {
      createWorkflowInspectorState,
      renderWorkflowInspector,
      reduceWorkflowInspectorState,
      shouldShowWorkflowInspector,
    } = await loadInspector();
    const manager = activeManager();
    const state = createWorkflowInspectorState();

    const lines = renderWorkflowInspector(manager, state, { width: 42, height: 20, theme: plainTheme });
    assert.ok(lines.length > 0, "active runs render on normal overlay widths");
    for (const [index, line] of lines.entries()) {
      assert.ok(visibleWidth(line) <= 42, `line ${index} exceeds width 42: ${line}`);
    }

    const longManager = new FakeManager([
      persistedRun({
        runId: "long-run",
        name: "workflow_with_a_very_long_name_that_needs_truncation",
        currentPhase: "Stage with a very long label and unicode 🙂🙂🙂",
        agents: [
          agent(
            1,
            "agent with a very long descriptive label that must fit",
            "running",
            "Stage with a very long label and unicode 🙂🙂🙂",
          ),
        ],
        events: [
          event("long-run", 1, "finding", "Very long warning title that should still fit", "x".repeat(100), {
            severity: "warning",
            phase: "Stage with a very long label and unicode 🙂🙂🙂",
          }),
        ],
      }),
    ]);
    const longLines = renderWorkflowInspector(longManager, state, { width: 42, height: 30, theme: plainTheme });
    assert.ok(
      longLines.some((line) => line.includes("Stage tree")),
      "stage rendering participates in width fitting",
    );
    for (const [index, line] of longLines.entries()) {
      assert.ok(visibleWidth(line) <= 42, `long stage line ${index} exceeds width 42: ${line}`);
    }

    assert.equal(shouldShowWorkflowInspector(manager, state, { columns: 120, rows: 30 }), true);
    assert.equal(shouldShowWorkflowInspector(manager, state, { columns: 99, rows: 30 }), false);
    assert.equal(
      shouldShowWorkflowInspector(manager, reduceWorkflowInspectorState(state, "close", manager), {
        columns: 120,
        rows: 30,
      }),
      false,
      "explicit close wins over open-by-default visibility",
    );
  });

  it("installs a right-center unfocused overlay, listens for workflowEvent-only refreshes, and registers global Alt+W", async () => {
    const { installWorkflowInspector } = await loadInspector();
    const manager = activeManager();
    const shortcuts: Array<{
      shortcut: string;
      options: { description?: string; handler: (ctx?: unknown) => unknown };
    }> = [];
    const pi: FakePi = {
      registerShortcut: (shortcut, options) => shortcuts.push({ shortcut: String(shortcut), options }),
    };
    const handle: FakeOverlayHandle = {
      focus: mock.fn(),
      unfocus: mock.fn(),
      setHidden: mock.fn(),
      hide: mock.fn(),
      isFocused: () => false,
    };
    const tui: FakeTui = {
      terminal: { columns: 120, rows: 30 },
      requestRender: mock.fn(),
    };
    const components: FakeComponent[] = [];
    const customCalls: Array<{ options: FakeOverlayOptions }> = [];
    const ui: FakeUi = {
      custom: (factory, options) => {
        customCalls.push({ options });
        components.push(factory(tui, plainTheme, {}, () => undefined));
        options.onHandle?.(handle);
        return handle;
      },
    };

    installWorkflowInspector(pi, manager, ui);

    assert.equal(customCalls.length, 1, "installer creates one pinned overlay");
    const options = customCalls[0].options;
    assert.equal(options.overlay, true);
    assert.equal(options.overlayOptions?.anchor, "right-center");
    assert.equal(options.overlayOptions?.visible?.(120, 30), true);
    assert.equal(
      options.overlayOptions?.visible?.(99, 30),
      false,
      "overlay defers to compact fallback on narrow terminals",
    );
    assert.ok(handle.unfocus.mock.calls.length > 0, "overlay is visible but unfocused by default");

    assert.ok(
      shortcuts.some((entry) => entry.shortcut === "alt+w"),
      "global Alt+W shortcut is registered",
    );
    const altW = shortcuts.find((entry) => entry.shortcut === "alt+w");
    await altW?.options.handler({});
    assert.ok(
      handle.setHidden.mock.calls.some((call) => call.arguments[0] === false),
      "Alt+W reopens a hidden inspector",
    );
    assert.ok(handle.focus.mock.calls.length > 0, "Alt+W focuses the inspector from the editor path");

    assert.ok(manager.listenerCount("workflowEvent") > 0, "event-only workflowEvent updates refresh the shell");
    manager.emit("workflowEvent", event("run-alpha", 3, "finding", "New event", "Updated by event-only refresh"));
    assert.ok(
      tui.requestRender.mock.calls.length > 0,
      "workflowEvent triggers a render without legacy lifecycle events",
    );
    assert.ok(components[0], "installer returns a renderable overlay component");
  });
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createWorkflowEvent, type WorkflowEvent, type WorkflowEventInput } from "../src/workflow-events.js";
import {
  checkWorkflowWatchdog,
  createWorkflowWatchdogState,
  DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS,
  type WorkflowWatchdogThresholds,
} from "../src/workflow-watchdog.js";

type AgentLike = {
  id: number;
  label: string;
  phase?: string;
  prompt?: string;
  status: "queued" | "running" | "done" | "error" | "skipped";
  error?: string;
};

type PersistedRunLike = {
  runId: string;
  workflowName: string;
  status: string;
  phases: string[];
  currentPhase?: string;
  agents: AgentLike[];
  logs: string[];
  events?: WorkflowEvent[];
  startedAt: string;
  updatedAt: string;
};

type LiveRunLike = {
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
    events?: WorkflowEvent[];
    runId: string;
  };
};

type AppendedWatchdogEvent = {
  runId: string;
  input: WorkflowEventInput;
  event: WorkflowEvent;
};

const MINUTE = 60_000;
const RUN_IDLE_MS = 5 * MINUTE;
const AGENT_IDLE_MS = 10 * MINUTE;
const THRESHOLDS: WorkflowWatchdogThresholds = {
  ...DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS,
  runIdleInfoMs: RUN_IDLE_MS,
  runningAgentIdleWarningMs: AGENT_IDLE_MS,
};

class FakeWatchdogManager extends EventEmitter {
  readonly appended: AppendedWatchdogEvent[] = [];
  readonly automaticActionCalls: string[] = [];
  private sequence = 1;

  constructor(
    private readonly runs: PersistedRunLike[],
    private readonly liveRuns: LiveRunLike[],
    private readonly now: () => number,
  ) {
    super();
  }

  listRuns(): PersistedRunLike[] {
    return this.runs;
  }

  getRun(runId: string): LiveRunLike | undefined {
    return this.liveRuns.find((run) => run.runId === runId);
  }

  appendHostWorkflowEvent(runId: string, input: WorkflowEventInput): WorkflowEvent | undefined {
    const live = this.getRun(runId);
    if (!live) return undefined;
    const event = createWorkflowEvent(runId, this.sequence++, input, this.now());
    this.appended.push({ runId, input, event });
    live.snapshot.events = [...(live.snapshot.events ?? []), event];
    const persisted = this.runs.find((run) => run.runId === runId);
    if (persisted) persisted.events = [...(persisted.events ?? []), event];
    this.emit("workflowEvent", event);
    return event;
  }

  pause(): boolean {
    this.automaticActionCalls.push("pause");
    return true;
  }

  stop(): boolean {
    this.automaticActionCalls.push("stop");
    return true;
  }

  resume(): boolean {
    this.automaticActionCalls.push("resume");
    return true;
  }

  restart(): boolean {
    this.automaticActionCalls.push("restart");
    return true;
  }

  startInBackground(): { runId: string } {
    this.automaticActionCalls.push("startInBackground");
    return { runId: "unexpected" };
  }

  deleteRun(): boolean {
    this.automaticActionCalls.push("deleteRun");
    return true;
  }

  steer(): void {
    this.automaticActionCalls.push("steer");
  }

  editFile(): void {
    this.automaticActionCalls.push("editFile");
  }

  runGit(): void {
    this.automaticActionCalls.push("runGit");
  }

  requestNarration(): void {
    this.automaticActionCalls.push("requestNarration");
  }
}

function workflowEvent(runId: string, sequence: number, input: WorkflowEventInput, timestamp: number): WorkflowEvent {
  return createWorkflowEvent(runId, sequence, input, timestamp);
}

function runningAgent(id: number, label: string, phase = "Execute"): AgentLike {
  return { id, label, phase, prompt: `run ${label}`, status: "running" };
}

function erroredAgent(id: number, label: string, phase = "Execute"): AgentLike {
  return { id, label, phase, prompt: `run ${label}`, status: "error", error: "tool failed" };
}

function managerFor(input: {
  now: () => number;
  runId?: string;
  status?: string;
  agents?: AgentLike[];
  events?: WorkflowEvent[];
  startedAt?: number;
  updatedAt?: number;
}): FakeWatchdogManager {
  const runId = input.runId ?? "run-watchdog";
  const agents = input.agents ?? [runningAgent(1, "reviewer")];
  const status = input.status ?? "running";
  const events = input.events ?? [];
  const startedAt = input.startedAt ?? 0;
  const updatedAt = input.updatedAt ?? startedAt;
  const persisted: PersistedRunLike = {
    runId,
    workflowName: "watchdog_demo",
    status,
    phases: ["Execute"],
    currentPhase: "Execute",
    agents,
    logs: [],
    events,
    startedAt: new Date(startedAt).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
  };
  const live: LiveRunLike = {
    runId,
    status,
    snapshot: {
      name: "watchdog_demo",
      phases: ["Execute"],
      currentPhase: "Execute",
      logs: [],
      agents,
      agentCount: agents.length,
      runningCount: agents.filter((agent) => agent.status === "running").length,
      doneCount: agents.filter((agent) => agent.status === "done").length,
      errorCount: agents.filter((agent) => agent.status === "error").length,
      events: [...events],
      runId,
    },
  };
  return new FakeWatchdogManager([persisted], [live], input.now);
}

function check(manager: FakeWatchdogManager, now: () => number): WorkflowEvent[] {
  return checkWorkflowWatchdog(manager, createWorkflowWatchdogState(), {
    now,
    thresholds: THRESHOLDS,
  });
}

function dataOf(input: WorkflowEventInput | undefined): Record<string, unknown> {
  assert.ok(input, "watchdog should append an event input");
  assert.equal(input.kind, "watchdog");
  assert.ok(input.data && typeof input.data === "object", "watchdog event carries evidence data");
  return input.data as Record<string, unknown>;
}

function assertSuggestedActions(data: Record<string, unknown>): void {
  assert.ok(Array.isArray(data.suggestedActions), "watchdog events carry suggested user-controlled actions");
  assert.ok(data.suggestedActions.length > 0, "at least one user-controlled action is suggested");
  assert.ok(
    data.suggestedActions.every((action) => typeof action === "string" && action.length <= 80),
    "suggested actions are bounded strings, not executable callbacks",
  );
  assert.ok(data.suggestedActions.includes("focus-inspector"), "user can choose to focus the inspector");
  assert.ok(data.suggestedActions.includes("open-workflows"), "user can choose to open the full navigator");
}

function assertEvidenceOnlyLanguage(input: WorkflowEventInput): void {
  assert.doesNotMatch(input.message, /\bstuck\b|\beta\b|will finish|guaranteed/i);
  assert.match(input.message, /no|quiet|activity|event|history|status|failed|error/i);
}

test("emits an evidence-based info watchdog event once when an active run has no recent non-watchdog events", () => {
  const now = 1_000_000;
  const lastActivityAt = now - RUN_IDLE_MS - 1_000;
  const manager = managerFor({
    now: () => now,
    events: [
      workflowEvent(
        "run-watchdog",
        1,
        { kind: "progress", severity: "info", title: "Execute", message: "Started implementation" },
        lastActivityAt,
      ),
    ],
  });

  const emitted = check(manager, () => now);

  assert.equal(emitted.length, 1, "one watchdog event is returned for the idle signal");
  assert.equal(manager.appended.length, 1, "the watchdog appends through the manager-owned host event path");
  const input = manager.appended[0]?.input;
  assert.equal(input?.severity, "info");
  assert.match(input?.title ?? "", /workflow events|activity/i);
  assertEvidenceOnlyLanguage(input as WorkflowEventInput);
  const data = dataOf(input);
  assert.equal(data.signal, "run-idle");
  assert.equal(data.ageMs, now - lastActivityAt);
  assert.equal(data.thresholdMs, RUN_IDLE_MS);
  assert.equal(data.lastActivityAt, lastActivityAt);
  assertSuggestedActions(data);
});

test("excludes watchdog and narrator events from activity baselines so the watchdog cannot mask itself", () => {
  const now = 2_000_000;
  const lastRealActivityAt = now - RUN_IDLE_MS - 30_000;
  const manager = managerFor({
    now: () => now,
    events: [
      workflowEvent(
        "run-watchdog",
        1,
        { kind: "progress", severity: "info", message: "Last real workflow progress" },
        lastRealActivityAt,
      ),
      workflowEvent(
        "run-watchdog",
        2,
        { kind: "watchdog", severity: "warning", message: "Prior watchdog warning" },
        now - 10_000,
      ),
      workflowEvent(
        "run-watchdog",
        3,
        { kind: "narrator", severity: "info", message: "Recent narration" },
        now - 5_000,
      ),
    ],
  });

  check(manager, () => now);

  const data = dataOf(manager.appended[0]?.input);
  assert.equal(data.signal, "run-idle");
  assert.equal(
    data.lastActivityAt,
    lastRealActivityAt,
    "recent watchdog/narrator events do not count as real workflow activity",
  );
});

test("emits a warning when a running agent has no agent event or live history activity across the warning threshold", () => {
  const now = 3_000_000;
  const agentActivityAt = now - AGENT_IDLE_MS - 1_000;
  const manager = managerFor({
    now: () => now,
    agents: [runningAgent(7, "final synth", "Synthesize")],
    events: [
      workflowEvent(
        "run-watchdog",
        1,
        {
          kind: "agent",
          severity: "info",
          agentId: 7,
          phase: "Synthesize",
          title: "final synth",
          message: "final synth running",
        },
        agentActivityAt,
      ),
      workflowEvent(
        "run-watchdog",
        2,
        { kind: "progress", severity: "info", phase: "Synthesize", message: "Other run progress stayed recent" },
        now - 30_000,
      ),
    ],
  });

  check(manager, () => now);

  assert.equal(manager.appended.length, 1, "only the quiet running-agent signal crosses a threshold");
  const input = manager.appended[0]?.input;
  assert.equal(input?.severity, "warning");
  assert.match(input?.message ?? "", /final synth|agent|history|activity/i);
  assertEvidenceOnlyLanguage(input as WorkflowEventInput);
  const data = dataOf(input);
  assert.equal(data.signal, "agent-idle");
  assert.equal(data.agentId, 7);
  assert.equal(data.ageMs, now - agentActivityAt);
  assert.equal(data.thresholdMs, AGENT_IDLE_MS);
  assertSuggestedActions(data);
});

test("emits an error watchdog event from failed run or agent error evidence without claiming exact stuckness or ETA", () => {
  const now = 4_000_000;
  const manager = managerFor({
    now: () => now,
    status: "failed",
    agents: [erroredAgent(2, "executor")],
    events: [
      workflowEvent(
        "run-watchdog",
        1,
        { kind: "error", severity: "error", title: "Executor failed", message: "executor failed with tool error" },
        now - 1_000,
      ),
    ],
  });

  check(manager, () => now);

  const input = manager.appended[0]?.input;
  assert.equal(input?.kind, "watchdog");
  assert.equal(input?.severity, "error");
  assert.match(`${input?.title ?? ""} ${input?.message ?? ""}`, /failed|error|status/i);
  assertEvidenceOnlyLanguage(input as WorkflowEventInput);
  const data = dataOf(input);
  assert.ok(data.signal === "run-error" || data.signal === "agent-error");
  assertSuggestedActions(data);
});

test("suppresses duplicate warnings within a signal window and re-emits only when evidence advances", () => {
  let now = RUN_IDLE_MS + 1_000;
  const manager = managerFor({
    now: () => now,
    events: [workflowEvent("run-watchdog", 1, { kind: "progress", severity: "info", message: "Initial activity" }, 0)],
  });
  const state = createWorkflowWatchdogState();

  const first = checkWorkflowWatchdog(manager, state, { now: () => now, thresholds: THRESHOLDS });
  now += 60_000;
  const duplicate = checkWorkflowWatchdog(manager, state, { now: () => now, thresholds: THRESHOLDS });
  now = RUN_IDLE_MS * 2 + 1_000;
  const nextWindow = checkWorkflowWatchdog(manager, state, { now: () => now, thresholds: THRESHOLDS });

  assert.equal(first.length, 1, "the first threshold crossing emits once");
  assert.equal(duplicate.length, 0, "same signal/activity/threshold window is duplicate-suppressed");
  assert.equal(nextWindow.length, 1, "a later threshold window can emit fresh evidence");
  assert.equal(manager.appended.length, 2, "only two persisted watchdog events are appended across the three checks");
  assert.notEqual(
    manager.appended[0]?.input.replayKey,
    manager.appended[1]?.input.replayKey,
    "dedupe/replay keys advance when the evidence window advances",
  );
});

test("watchdog checks never perform automatic workflow mutations, file edits, git operations, model calls, or steering", () => {
  const now = 5_000_000;
  const manager = managerFor({
    now: () => now,
    status: "failed",
    agents: [erroredAgent(3, "executor")],
    events: [workflowEvent("run-watchdog", 1, { kind: "progress", severity: "info", message: "Old progress" }, 0)],
  });

  check(manager, () => now);

  assert.deepEqual(
    manager.automaticActionCalls,
    [],
    "watchdog only appends evidence events; user-controlled actions are suggestions, not automatic calls",
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import type { WorkflowSnapshot } from "../src/display.js";
import { createWorkflowEvent, type WorkflowEventInput, workflowEventInputs } from "../src/workflow-events.js";
import {
  buildWorkflowNarratorContext,
  buildWorkflowNarratorPrompt,
  decideWorkflowNarratorTrigger,
  runWorkflowNarrator,
  type WorkflowNarratorContext,
  type WorkflowNarratorProvider,
  type WorkflowNarratorProviderResult,
} from "../src/workflow-narrator.js";

function event(runId: string, sequence: number, input: WorkflowEventInput, timestamp = sequence * 1_000) {
  return createWorkflowEvent(runId, sequence, input, timestamp);
}

function snapshotFor(runId: string): WorkflowSnapshot {
  return {
    runId,
    name: "narrator_demo",
    description: "grounded narrator test workflow",
    phases: ["Recon", "Synthesize"],
    currentPhase: "Synthesize",
    logs: ["Comparing reports"],
    agents: [
      {
        id: 1,
        label: "scout",
        phase: "Recon",
        prompt: "review the repository",
        status: "done",
        model: "github-copilot/gpt-5.4",
        tokens: 120,
        resultPreview: `safe scout preview ${"x".repeat(600)} token: tok_agent_preview_should_not_leak`,
      },
      {
        id: 2,
        label: "final synth",
        phase: "Synthesize",
        prompt: "merge findings",
        status: "running",
        model: "github-copilot/claude-sonnet-4.5",
      },
    ],
    agentCount: 2,
    runningCount: 1,
    doneCount: 1,
    errorCount: 0,
    tokenUsage: { input: 100, output: 50, total: 150, cost: 0.25 },
  };
}

function usefulEvents(runId: string) {
  return [
    event(runId, 1, workflowEventInputs.progress("Recon", "Initial progress", { artifactPath: "src/old.ts" }), 1_000),
    event(
      runId,
      2,
      workflowEventInputs.finding({
        title: "Auth gap",
        message: "Route X lacks an auth guard",
        severity: "high",
        confidence: "medium",
        artifactPath: "src/routes/x.ts",
        data: {
          evidence: "authorization: Bearer should_not_leak",
          apiKey: "sk_narrator_context_should_not_leak",
        },
      }),
      2_000,
    ),
    event(
      runId,
      3,
      workflowEventInputs.watchdog({
        severity: "warning",
        title: "Possible inactivity",
        message: "Possible stall: final synth has emitted no workflow/history activity for 10m.",
        signal: "agent-idle",
        agentId: 2,
        phase: "Synthesize",
        ageMs: 10 * 60_000,
        thresholdMs: 10 * 60_000,
      }),
      3_000,
    ),
    event(runId, 4, { kind: "narrator", message: "Previous summary should not become self-evidence" }, 4_000),
    event(runId, 5, { kind: "agent", title: "final synth", message: "final synth running", agentId: 2 }, 5_000),
    event(runId, 6, { kind: "checkpoint", title: "User checkpoint", message: "Waiting for user approval" }, 6_000),
  ];
}

function errorEvidenceEvents(runId: string) {
  return [
    event(
      runId,
      1,
      workflowEventInputs.progress("Execute", "Preparing execution", { artifactPath: "src/setup.ts" }),
      1_000,
    ),
    event(
      runId,
      2,
      {
        kind: "error",
        severity: "error",
        phase: "Execute",
        agentId: 2,
        title: "Executor failed",
        message: `Executor failed after tool output ${"M".repeat(
          900,
        )} authorization: Bearer error_message_should_not_leak token: tok_error_message_should_not_leak`,
        data: {
          artifactPath: "src/executor.ts",
          remediation: "retry after fixing the fixture",
          stderr: "D".repeat(1_500),
          nested: {
            authorization: "Bearer error_data_should_not_leak",
            apiKey: "sk_error_data_should_not_leak",
          },
        },
      },
      2_000,
    ),
    event(runId, 3, { kind: "tool", title: "read", message: "read noisy file" }, 3_000),
    event(runId, 4, { kind: "agent", title: "executor", message: "executor still unwinding", agentId: 2 }, 4_000),
    event(runId, 5, { kind: "tool", title: "grep", message: "grep output" }, 5_000),
    event(runId, 6, { kind: "checkpoint", title: "Human checkpoint", message: "User action may be needed" }, 6_000),
  ];
}

class RecordingManager {
  readonly appended: Array<{ runId: string; input: WorkflowEventInput }> = [];

  appendHostWorkflowEvent(runId: string, input: WorkflowEventInput) {
    this.appended.push({ runId, input });
    return event(runId, this.appended.length + 100, input, 99_000 + this.appended.length);
  }
}

function recordingProvider(result: WorkflowNarratorProviderResult): WorkflowNarratorProvider & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async summarize(input) {
      calls.push(input);
      return result;
    },
  };
}

test("buildWorkflowNarratorContext uses scrubbed capped recent events plus current snapshot evidence", () => {
  const runId = "run-narrator-context";
  const context = buildWorkflowNarratorContext({
    snapshot: snapshotFor(runId),
    events: usefulEvents(runId),
    now: 20_000,
    maxEvents: 4,
    previewMaxChars: 160,
    includeAgentResultPreviews: true,
  });

  assert.equal(context.runId, runId);
  assert.equal(context.workflowName, "narrator_demo");
  assert.equal(context.currentPhase, "Synthesize");
  assert.deepEqual(
    context.agents.map((agent) => ({ id: agent.id, label: agent.label, status: agent.status, phase: agent.phase })),
    [
      { id: 1, label: "scout", status: "done", phase: "Recon" },
      { id: 2, label: "final synth", status: "running", phase: "Synthesize" },
    ],
    "phase and agent status are part of the grounded context",
  );
  assert.ok(context.events.length <= 4, "narrator context keeps a capped recent event window");
  assert.ok(
    context.events.some((candidate) => candidate.kind === "finding"),
    "findings are retained as evidence",
  );
  assert.ok(
    context.events.some((candidate) => candidate.kind === "watchdog"),
    "watchdog warnings are retained",
  );
  assert.ok(
    context.events.some((candidate) => candidate.kind === "checkpoint"),
    "checkpoints are retained",
  );
  assert.equal(
    context.events.some((candidate) => candidate.id.endsWith("000001")),
    false,
    "old low-value events can fall out of the capped narrator context",
  );
  assert.equal(
    context.events.some((candidate) => candidate.kind === "narrator"),
    false,
    "previous narrator summaries are not fed back as self-grounding evidence",
  );
  assert.equal(context.latestEventId, `${runId}:000006`);

  const json = JSON.stringify(context);
  assert.match(json, /safe scout preview/, "compact safe agent previews can be included when already available");
  assert.doesNotMatch(
    json,
    /x{200}|tok_agent_preview_should_not_leak|sk_narrator_context_should_not_leak|Bearer should_not_leak/,
  );
  assert.ok(json.length < 3_000, "context is compact enough for a bounded prompt preview");
});

test("buildWorkflowNarratorContext retains error evidence under cap while scrubbing prompt payloads", () => {
  const runId = "run-narrator-error-evidence";
  const context = buildWorkflowNarratorContext({
    snapshot: snapshotFor(runId),
    events: errorEvidenceEvents(runId),
    now: 20_000,
    maxEvents: 3,
    previewMaxChars: 140,
  });

  assert.ok(context.events.length <= 3, "the narrator context still respects the recent-event cap");
  const errorEvidence = context.events.find((candidate) => candidate.kind === "error");
  assert.ok(errorEvidence, "error workflow events are retained as high-value narrator evidence");
  assert.equal(errorEvidence?.severity, "error");
  assert.equal(errorEvidence?.phase, "Execute");
  assert.equal(errorEvidence?.agentId, 2);
  assert.match(errorEvidence?.message ?? "", /Executor failed/);
  assert.ok((errorEvidence?.message ?? "").length <= 140, "error messages are capped for narrator prompts");
  assert.equal(context.latestEventId, `${runId}:000006`);

  const json = JSON.stringify(context);
  assert.match(json, /src\/executor\.ts/, "useful non-secret error data remains available as evidence");
  assert.doesNotMatch(
    json,
    /Bearer error_|tok_error_|sk_error_|M{200}|D{200}/,
    "secret-like and overlong error payload content is scrubbed or capped before prompting",
  );
  assert.ok(json.length < 2_000, "error evidence remains compact enough for a bounded narrator prompt");
});

test("buildWorkflowNarratorPrompt explicitly forbids hidden-progress inference and ETA certainty", () => {
  const context: WorkflowNarratorContext = {
    runId: "run-prompt",
    workflowName: "narrator_demo",
    currentPhase: "Synthesize",
    agents: [{ id: 2, label: "final synth", phase: "Synthesize", status: "running" }],
    events: [
      {
        id: "run-prompt:000003",
        kind: "watchdog",
        timestamp: 3_000,
        severity: "warning",
        phase: "Synthesize",
        agentId: 2,
        title: "Possible inactivity",
        message: "Possible stall: final synth has emitted no workflow/history activity for 10m.",
      },
    ],
    evidence: ["agent final synth is running", "watchdog says no workflow/history activity for 10m"],
    latestEventId: "run-prompt:000003",
    latestEventTimestamp: 3_000,
  };

  const prompt = buildWorkflowNarratorPrompt(context);

  assert.match(prompt, /Use only the events and snapshot below/i);
  assert.match(prompt, /Do not infer hidden progress/i);
  assert.match(prompt, /If the workflow appears idle, say what evidence suggests that/i);
  assert.match(prompt, /suggested user action/i);
  assert.match(prompt, /user-controlled/i);
  assert.match(prompt, /final synth has emitted no workflow\/history activity for 10m/);
  assert.doesNotMatch(prompt, /will finish|guaranteed|exact ETA/i);
});

test("decideWorkflowNarratorTrigger skips empty, unchanged, and not-yet-throttled refreshes", () => {
  const runId = "run-narrator-skip";
  const events = usefulEvents(runId);
  const snapshot = snapshotFor(runId);

  assert.deepEqual(
    decideWorkflowNarratorTrigger({ reason: "manual-refresh", snapshot, events: [], now: 20_000 }),
    { shouldRun: false, reason: "no-useful-evidence" },
    "no useful evidence means no provider call even for manual refresh",
  );
  assert.deepEqual(
    decideWorkflowNarratorTrigger({
      reason: "manual-refresh",
      snapshot,
      events,
      state: { lastSummaryEventId: `${runId}:000006`, lastSummaryAt: 10_000 },
      now: 20_000,
      onlyWhenEventsChanged: true,
    }),
    { shouldRun: false, reason: "unchanged-events", latestEventId: `${runId}:000006` },
    "unchanged event evidence is skipped by default",
  );
  assert.deepEqual(
    decideWorkflowNarratorTrigger({
      reason: "periodic-refresh",
      snapshot,
      events,
      state: { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 19_000 },
      now: 20_000,
      minIntervalMs: 180_000,
    }),
    { shouldRun: false, reason: "throttled", latestEventId: `${runId}:000006` },
    "periodic refreshes respect the narrator throttle",
  );
});

test("decideWorkflowNarratorTrigger skips inspector-focused refresh until the prior summary is stale", () => {
  const runId = "run-narrator-inspector-fresh";
  const events = usefulEvents(runId);
  const snapshot = snapshotFor(runId);

  assert.deepEqual(
    decideWorkflowNarratorTrigger({
      reason: "inspector-focused",
      snapshot,
      events,
      state: { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 18_000 },
      now: 20_000,
      staleAfterMs: 5_000,
    }),
    { shouldRun: false, reason: "not-stale", latestEventId: `${runId}:000006` },
    "focused inspector refresh skips even with changed useful evidence when the previous summary is fresh",
  );
});

test("decideWorkflowNarratorTrigger runs only for conservative changed-evidence triggers", () => {
  const runId = "run-narrator-trigger";
  const events = usefulEvents(runId);
  const snapshot = snapshotFor(runId);
  const state = { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 1_000 };

  for (const reason of ["phase-transition", "important-event", "manual-refresh"] as const) {
    assert.deepEqual(
      decideWorkflowNarratorTrigger({ reason, snapshot, events, state, now: 20_000, minIntervalMs: 180_000 }),
      { shouldRun: true, reason, latestEventId: `${runId}:000006` },
      `${reason} runs when useful evidence changed without inventing extra workflow caps`,
    );
  }

  assert.deepEqual(
    decideWorkflowNarratorTrigger({
      reason: "inspector-focused",
      snapshot,
      events,
      state,
      now: 20_000,
      staleAfterMs: 5_000,
    }),
    { shouldRun: true, reason: "inspector-focused", latestEventId: `${runId}:000006` },
    "focused inspector refresh runs only when the prior summary is stale and events changed",
  );
  assert.deepEqual(
    decideWorkflowNarratorTrigger({
      reason: "periodic-refresh",
      snapshot,
      events,
      state,
      now: 200_000,
      minIntervalMs: 180_000,
    }),
    { shouldRun: true, reason: "periodic-refresh", latestEventId: `${runId}:000006` },
    "periodic refresh runs after the throttle interval when new events arrived",
  );
});

test("runWorkflowNarrator uses only an injected provider and emits separate narrator usage metadata", async () => {
  const runId = "run-narrator-provider";
  const manager = new RecordingManager();
  const provider = recordingProvider({
    text: "Synthesize is merging the latest reports; a watchdog warning says final synth has been quiet for 10m.",
    model: "fake/small-narrator",
    usage: { input: 120, output: 40, total: 160, cacheRead: 12, cacheWrite: 3 },
    costUsd: 0.0042,
  });

  const result = await runWorkflowNarrator({
    runId,
    snapshot: snapshotFor(runId),
    events: usefulEvents(runId),
    state: { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 1_000 },
    reason: "manual-refresh",
    now: 20_000,
    provider,
    manager,
  });

  assert.equal(provider.calls.length, 1, "narration is delegated to the injected fake provider only");
  assert.equal(manager.appended.length, 1, "provider output is emitted through host event plumbing");
  assert.equal(result.status, "emitted");
  const appended = manager.appended[0]?.input;
  assert.equal(appended.kind, "narrator");
  assert.match(appended.message, /Synthesize is merging/);
  assert.doesNotMatch(appended.message, /will finish|guaranteed|exact ETA/i);
  const data = appended.data as Record<string, unknown>;
  assert.equal(data.narratorTrigger, "manual-refresh");
  assert.equal(data.narratorModel, "fake/small-narrator");
  assert.deepEqual(data.narratorUsage, { input: 120, output: 40, total: 160, cacheRead: 12, cacheWrite: 3 });
  assert.equal(data.narratorCostUsd, 0.0042);
  assert.equal(data.tokenUsage, undefined, "narrator usage is not mixed into workflow agent token totals");
  assert.equal(data.workflowBudget, undefined, "narrator spend is separately labeled host-side metadata");
});

test("runWorkflowNarrator skips absent evidence and does not invent usage when provider omits it", async () => {
  const runId = "run-narrator-no-usage";
  const manager = new RecordingManager();
  const skippedProvider = recordingProvider({ text: "should not be called" });

  const skipped = await runWorkflowNarrator({
    runId,
    snapshot: snapshotFor(runId),
    events: [],
    reason: "manual-refresh",
    now: 20_000,
    provider: skippedProvider,
    manager,
  });

  assert.equal(skipped.status, "skipped");
  assert.equal(skippedProvider.calls.length, 0, "empty evidence must not call any model/provider");
  assert.equal(manager.appended.length, 0, "empty evidence emits no narrator event");

  const providerWithoutUsage = recordingProvider({ text: "Recon has one new finding and no provider usage metadata." });
  const emitted = await runWorkflowNarrator({
    runId,
    snapshot: snapshotFor(runId),
    events: usefulEvents(runId),
    state: { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 1_000 },
    reason: "important-event",
    now: 20_000,
    provider: providerWithoutUsage,
    manager,
  });

  assert.equal(emitted.status, "emitted");
  assert.equal(providerWithoutUsage.calls.length, 1);
  const data = manager.appended.at(-1)?.input.data as Record<string, unknown>;
  assert.equal(data.narratorUsage, undefined, "absent provider usage is not invented");
  assert.equal(data.narratorCostUsd, undefined, "absent provider cost is not invented");
});

test("runWorkflowNarrator skips inspector-focused refresh without provider call when the prior summary is fresh", async () => {
  const runId = "run-narrator-inspector-fresh";
  const manager = new RecordingManager();
  const provider = recordingProvider({ text: "should not be called for a fresh inspector summary" });

  const skipped = await runWorkflowNarrator({
    runId,
    snapshot: snapshotFor(runId),
    events: usefulEvents(runId),
    state: { lastSummaryEventId: `${runId}:000003`, lastSummaryAt: 18_000 },
    reason: "inspector-focused",
    now: 20_000,
    staleAfterMs: 5_000,
    provider,
    manager,
  });

  assert.equal(provider.calls.length, 0, "fresh inspector summaries must not call the provider");
  assert.equal(manager.appended.length, 0, "fresh inspector summaries must not append narrator events");
  assert.deepEqual(skipped, { status: "skipped", reason: "not-stale" });
});

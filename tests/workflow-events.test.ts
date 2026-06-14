import assert from "node:assert/strict";
import test from "node:test";
import {
  appendWorkflowEvent,
  createWorkflowEvent,
  createWorkflowReplayKey,
  HIGH_VALUE_WORKFLOW_EVENT_KINDS,
  WORKFLOW_EVENT_DATA_JSON_MAX,
  WORKFLOW_EVENT_MESSAGE_MAX,
  type WorkflowEvent,
  workflowEventInputs,
} from "../src/workflow-events.js";

test("createWorkflowEvent stamps host-owned fields and normalizes phase input", () => {
  const event = createWorkflowEvent(
    "run-abc",
    3,
    workflowEventInputs.phase("  Build  ", { message: "  Entering build  " }),
    1234,
  );

  assert.equal(event.id, "run-abc:000003", "event IDs are monotonic and sortable within a run");
  assert.equal(event.runId, "run-abc", "runId is stamped by the host, not workflow-authored input");
  assert.equal(event.timestamp, 1234, "timestamp is stamped by the host");
  assert.equal(event.kind, "phase");
  assert.equal(event.severity, "info");
  assert.equal(event.phase, "Build", "phase titles are trimmed/normalized before persistence");
  assert.equal(event.title, "Build", "feed title uses the normalized phase title");
  assert.equal(event.message, "Entering build", "messages are trimmed/normalized before persistence");
});

test("createWorkflowEvent caps and scrubs payloads while retaining high-value finding fields", () => {
  const event = createWorkflowEvent(
    "run-sec",
    7,
    workflowEventInputs.finding({
      title: "Auth gap",
      message: `Route X lacks an auth guard. ${"details ".repeat(200)}`,
      severity: "warning",
      phase: "Review",
      agentId: 4,
      data: {
        severity: "high",
        confidence: "medium",
        source: "agent-4",
        artifactPath: "src/routes/x.ts",
        password: "super-secret-password",
        apiToken: "tok_live_should_not_persist",
        authorization: "Bearer abc123",
        privateKey: "-----BEGIN PRIVATE KEY-----abc-----END PRIVATE KEY-----",
        largeToolResult: "Z".repeat(WORKFLOW_EVENT_DATA_JSON_MAX * 2),
      },
    }),
    99,
  );

  assert.equal(event.kind, "finding");
  assert.equal(event.title, "Auth gap");
  assert.equal(event.phase, "Review");
  assert.equal(event.agentId, 4);
  assert.ok(event.message.length <= WORKFLOW_EVENT_MESSAGE_MAX, "message text is capped before persistence");

  const dataJson = JSON.stringify(event.data);
  assert.ok(dataJson.length <= WORKFLOW_EVENT_DATA_JSON_MAX, "data JSON is capped before persistence");
  assert.match(dataJson, /"severity":"high"/, "finding severity remains available for sorting/attention");
  assert.match(dataJson, /"confidence":"medium"/, "finding confidence is retained");
  assert.match(dataJson, /src\/routes\/x\.ts/, "artifact paths are retained as high-value context");
  assert.doesNotMatch(dataJson, /super-secret-password|tok_live_should_not_persist|Bearer abc123|PRIVATE KEY/);
  assert.match(dataJson, /\[REDACTED\]/, "obvious secret-like fields are scrubbed rather than persisted verbatim");
});

test("workflow-authored finding input maps severity, confidence, and source fields into bounded data", () => {
  const event = createWorkflowEvent(
    "run-finding-contract",
    8,
    workflowEventInputs.finding({
      title: "Credential leak",
      message: `A secret-like value appeared in a route. ${"evidence ".repeat(120)}`,
      severity: "critical",
      confidence: "high",
      sourceAgentId: 4,
      source: "agent-4",
      artifactPath: "src/routes/secret.ts",
      data: {
        remediation: "remove the inline token",
        apiKey: "sk_live_should_not_persist",
        evidence: "authorization: Bearer abc123",
        largeTrace: "Z".repeat(WORKFLOW_EVENT_DATA_JSON_MAX * 2),
      },
    } as any),
    100,
  );

  assert.equal(event.kind, "finding");
  assert.equal(event.severity, "error", "critical finding severity maps to error attention");
  assert.ok(event.message.length <= WORKFLOW_EVENT_MESSAGE_MAX, "workflow-authored finding messages are capped");
  const data = event.data as Record<string, unknown>;
  assert.equal(data.severity, "critical", "finding severity remains queryable as finding data");
  assert.equal(data.confidence, "high");
  assert.equal(data.sourceAgentId, 4);
  assert.equal(data.source, "agent-4");
  assert.equal(data.artifactPath, "src/routes/secret.ts");
  const json = JSON.stringify(data);
  assert.ok(json.length <= WORKFLOW_EVENT_DATA_JSON_MAX, "finding data is bounded before persistence");
  assert.doesNotMatch(json, /sk_live_should_not_persist|Bearer abc123/);
  assert.match(json, /\[REDACTED\]/, "obvious secret values are scrubbed from finding data");
});

test("workflow-authored replay keys include normalized high-value data without leaking secrets", () => {
  const base = workflowEventInputs.progress(" Recon ", " Comparing 6 worker reports ", {
    artifactPath: "src/routes/a.ts",
    token: "tok_replay_secret_should_not_leak",
  });
  const equivalentSecretChange = workflowEventInputs.progress("Recon", "Comparing 6 worker reports", {
    artifactPath: "src/routes/a.ts",
    token: "tok_different_secret_should_not_leak",
  });
  const changedArtifact = workflowEventInputs.progress("Recon", "Comparing 6 worker reports", {
    artifactPath: "src/routes/b.ts",
  });

  const baseKey = createWorkflowReplayKey(base);
  assert.equal(
    createWorkflowReplayKey(equivalentSecretChange),
    baseKey,
    "secrets are scrubbed out before event replay-key normalization",
  );
  assert.notEqual(
    createWorkflowReplayKey(changedArtifact),
    baseKey,
    "changed high-value data gets a fresh replay key so resume can append a new event",
  );
  assert.doesNotMatch(baseKey, /tok_replay_secret_should_not_leak|tok_different_secret_should_not_leak|\d{10,}|run-/);
});

test("workflowEventInputs.watchdog carries bounded evidence and suggested user-controlled actions", () => {
  const watchdog = (workflowEventInputs as Record<string, unknown>).watchdog;
  assert.equal(typeof watchdog, "function", "watchdog event helper should be available for host-authored checks");

  const input = (watchdog as (value: unknown) => unknown)({
    severity: "warning",
    title: "Possible agent inactivity",
    message: "Possible stall: final synth has emitted no workflow/history activity for 10m.",
    signal: "agent-idle",
    subject: "final synth",
    ageMs: 10 * 60_000,
    thresholdMs: 10 * 60_000,
    lastActivityAt: 123_000,
    evidence: [
      "agent final synth is running",
      "authorization: Bearer abc123 should not persist",
      "token: tok_watchdog_secret_should_not_persist",
    ],
    suggestedActions: [
      "wait",
      "focus-inspector",
      "open-workflows",
      "pause-run",
      "restart-selected-run",
      "stop-run",
      "extra-action-that-should-be-dropped",
      "another-extra-action-that-should-be-dropped",
      "yet-another-extra-action-that-should-be-dropped",
    ],
    data: {
      apiKey: "sk_watchdog_secret_should_not_persist",
      largeEvidence: "Z".repeat(WORKFLOW_EVENT_DATA_JSON_MAX * 2),
    },
    replayKey: "watchdog:agent-idle:run-a:7:window-1",
  }) as Parameters<typeof createWorkflowEvent>[2];

  const event = createWorkflowEvent("run-watchdog", 11, input, 456_000);

  assert.equal(event.kind, "watchdog");
  assert.equal(event.severity, "warning");
  assert.equal(event.title, "Possible agent inactivity");
  assert.match(event.message, /no workflow\/history activity/i, "message describes evidence");
  assert.doesNotMatch(
    event.message,
    /\bstuck\b|\beta\b|will finish|guaranteed/i,
    "message avoids certainty/ETA claims",
  );
  assert.equal(event.replayKey, "watchdog:agent-idle:run-a:7:window-1");

  const data = event.data as Record<string, unknown>;
  assert.equal(data.signal, "agent-idle");
  assert.equal(data.subject, "final synth");
  assert.equal(data.ageMs, 10 * 60_000);
  assert.equal(data.thresholdMs, 10 * 60_000);
  assert.equal(data.lastActivityAt, 123_000);
  assert.ok(Array.isArray(data.suggestedActions), "suggested actions are persisted as data, not callbacks");
  assert.ok(data.suggestedActions.length <= 6, "suggested actions are bounded to the v1 user-action set");
  assert.ok(data.suggestedActions.includes("focus-inspector"));
  assert.ok(data.suggestedActions.includes("open-workflows"));

  const dataJson = JSON.stringify(data);
  assert.ok(dataJson.length <= WORKFLOW_EVENT_DATA_JSON_MAX, "watchdog evidence data is capped");
  assert.doesNotMatch(
    dataJson,
    /Bearer abc123|tok_watchdog_secret_should_not_persist|sk_watchdog_secret_should_not_persist/,
    "watchdog evidence data is scrubbed",
  );
});

test("workflowEventInputs.narrator carries bounded summary metadata without mixing workflow budget totals", () => {
  const narrator = (workflowEventInputs as Record<string, unknown>).narrator;
  assert.equal(typeof narrator, "function", "narrator event helper should be available for host summaries");

  const input = (narrator as (value: unknown) => unknown)({
    message: `Synthesize is merging reports. ${"details ".repeat(200)}`,
    trigger: "manual-refresh",
    sourceEventIds: ["run-narrator:000002", "run-narrator:000003"],
    model: "fake/small-narrator",
    usage: { input: 120, output: 40, total: 160, cacheRead: 12, cacheWrite: 3 },
    costUsd: 0.0042,
    data: {
      apiKey: "sk_narrator_event_secret_should_not_persist",
      tokenUsage: { total: 999_999 },
      workflowBudget: { spent: 999_999 },
      largeProviderTrace: "Z".repeat(WORKFLOW_EVENT_DATA_JSON_MAX * 2),
    },
  }) as Parameters<typeof createWorkflowEvent>[2];

  const event = createWorkflowEvent("run-narrator", 12, input, 789_000);

  assert.equal(event.kind, "narrator");
  assert.equal(event.severity, "info");
  assert.ok(event.message.length <= WORKFLOW_EVENT_MESSAGE_MAX, "narrator summary text is capped");
  assert.match(event.message, /Synthesize is merging reports/);

  const data = event.data as Record<string, unknown>;
  assert.equal(data.narratorTrigger, "manual-refresh");
  assert.deepEqual(data.sourceEventIds, ["run-narrator:000002", "run-narrator:000003"]);
  assert.equal(data.narratorModel, "fake/small-narrator");
  assert.deepEqual(data.narratorUsage, { input: 120, output: 40, total: 160, cacheRead: 12, cacheWrite: 3 });
  assert.equal(data.narratorCostUsd, 0.0042);
  assert.equal(data.tokenUsage, undefined, "narrator usage is not mixed into workflow token totals");
  assert.equal(data.workflowBudget, undefined, "narrator spend is labeled separately from workflow budget data");

  const dataJson = JSON.stringify(data);
  assert.ok(dataJson.length <= WORKFLOW_EVENT_DATA_JSON_MAX, "narrator metadata is bounded before persistence");
  assert.doesNotMatch(dataJson, /sk_narrator_event_secret_should_not_persist/);
});

test("appendWorkflowEvent caps retention while preserving high-value events over noisy tool events", () => {
  const highValue = HIGH_VALUE_WORKFLOW_EVENT_KINDS.map((kind, index) =>
    createWorkflowEvent("run-ret", index + 1, { kind, message: `${kind} matters`, title: kind }, 100 + index),
  );
  const noisyTools: WorkflowEvent[] = Array.from({ length: 8 }, (_value, index) =>
    createWorkflowEvent("run-ret", 50 + index, { kind: "tool", message: `tool event ${index}` }, 200 + index),
  );
  const newest = createWorkflowEvent("run-ret", 99, { kind: "tool", message: "newest visible tool" }, 999);

  const retained = appendWorkflowEvent([...noisyTools, ...highValue], newest, {
    maxEvents: HIGH_VALUE_WORKFLOW_EVENT_KINDS.length + 1,
  });

  assert.ok(
    retained.length <= HIGH_VALUE_WORKFLOW_EVENT_KINDS.length + 1,
    "retention keeps the event list under its configured cap",
  );
  for (const kind of HIGH_VALUE_WORKFLOW_EVENT_KINDS) {
    assert.ok(
      retained.some((event) => event.kind === kind),
      `${kind} events survive compaction`,
    );
  }
  assert.equal(retained.at(-1)?.id, newest.id, "the newly appended event remains visible at the end of the feed");
  assert.ok(!retained.some((event) => event.message === "tool event 0"), "old noisy tool events are dropped first");
});

test("createWorkflowReplayKey is deterministic from normalized event identity and excludes host/secret data", () => {
  const input = workflowEventInputs.progress(" Reconcile ", " Comparing 6 worker reports ", {
    source: "agent-4",
    token: "secret-token-value",
  });
  const replayKey = createWorkflowReplayKey(input);
  const sameOperationDifferentHost = createWorkflowReplayKey({ ...input, replayKey: undefined });

  assert.equal(replayKey, sameOperationDifferentHost, "same normalized operation produces the same replay key");
  assert.equal(replayKey, "progress:Reconcile:Comparing 6 worker reports");
  assert.doesNotMatch(replayKey, /run-|secret-token-value|\d{10,}/, "host fields and secret-like data are excluded");
});

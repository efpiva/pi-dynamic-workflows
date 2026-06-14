import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { before, describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createWorkflowEvent, workflowEventInputs } from "../src/workflow-events.js";

type TaskPanelModule = {
  installResultDelivery: (pi: ExtensionAPI, manager: unknown) => void;
  installTaskPanel: (pi: ExtensionAPI | null, manager: unknown, ui: unknown) => void;
  renderPanel: (
    manager: unknown,
    theme: { fg(color: string, text: string): string; bold(text: string): string },
    width?: number,
    options?: { now?: number },
  ) => string[];
};

// Loaded once before all tests
let mod: TaskPanelModule;

before(async () => {
  mod = (await import("../src/task-panel.js")) as TaskPanelModule;
});

// ─── Pure-function tests (tested indirectly via installResultDelivery) ─────────

describe("installResultDelivery", () => {
  function createMockManager(run?: unknown) {
    const manager = new EventEmitter() as ReturnType<typeof EventEmitter> & {
      getRun: (...args: unknown[]) => unknown;
      __deliveryInstalled?: boolean;
      listRuns?: () => unknown[];
    };
    manager.getRun = () => run;
    return manager;
  }

  function createMockPi(): ExtensionAPI & { _calls: { content: string; customType?: string }[] } {
    const calls: { content: string; customType?: string }[] = [];
    const obj = {
      sendMessage(msg: unknown, _opts?: unknown) {
        calls.push({
          content: (msg as { content?: string }).content ?? "",
          customType: (msg as { customType?: string }).customType,
        });
      },
      registerTool: () => {},
      on: () => {},
      getActiveTools: () => [],
      setActiveTools: () => {},
      reload: () => Promise.resolve(),
      _calls: calls,
    };
    return obj as unknown as ExtensionAPI & { _calls: { content: string; customType?: string }[] };
  }

  function makeRun(overrides: Record<string, unknown> = {}) {
    return {
      runId: "test-run-1",
      background: true,
      snapshot: {
        name: "test-workflow",
        agentCount: 3,
        agents: [
          { id: "a1", status: "done", step: "agent 1", phase: "phase-1" },
          { id: "a2", status: "done", step: "agent 2", phase: "phase-1" },
          { id: "a3", status: "done", step: "agent 3", phase: "phase-2" },
        ],
        phases: [{ title: "phase-1" }, { title: "phase-2" }],
        currentPhase: "phase-2",
        startedAt: new Date(),
        completedAt: new Date(),
      },
      result: {
        agentCount: 3,
        durationMs: 1500,
        tokenUsage: { total: 50000, input: 25000, output: 25000 },
        result: { verdict: "## All tests passed\n\nEverything looks good!" },
      },
      ...overrides,
    };
  }

  // ── deliverText: verdict path ──

  it("delivers verdict when result.result has verdict", () => {
    const pi = createMockPi();
    const manager = createMockManager(makeRun());

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].customType, "workflow-result");
    assert.ok(calls[0].content.includes("All tests passed"), "should contain All tests passed");
    assert.ok(calls[0].content.includes("test-workflow"), "should contain test-workflow");
    assert.ok(calls[0].content.includes("3 agents"), "should contain 3 agents");
    // locale may format the group separator as ',' / '.' / ' ' / none
    assert.ok(/50[\s,.]?000/.test(calls[0].content), "should contain 50000 tokens formatted");
    assert.ok(calls[0].content.includes("1.5s"), "should contain 1.5s");
  });

  // ── deliverText: fallback chain ──

  it("falls back to report when verdict is absent", () => {
    const pi = createMockPi();
    const run = makeRun({ result: { result: { report: "Report body", verdict: "" } } });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.ok(calls[0].content.includes("Report body"), "should contain Report body");
  });

  it("falls back to summary when verdict and report are absent", () => {
    const pi = createMockPi();
    const run = makeRun({ result: { result: { summary: "Short summary" } } });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.ok(calls[0].content.includes("Short summary"), "should contain Short summary");
  });

  it("falls back to string result when result is a plain string", () => {
    const pi = createMockPi();
    const run = makeRun({ result: { result: "Plain string result" } });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.ok(calls[0].content.includes("Plain string result"), "should contain Plain string result");
  });

  it("falls back to truncated JSON when result is an object with no known key", () => {
    const pi = createMockPi();
    const run = makeRun({ result: { result: { foo: "x".repeat(500), bar: "y".repeat(500) } } });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.ok(calls[0].content.includes("foo"), "should contain foo");
    assert.ok(calls[0].content.includes("…(truncated)"), "should contain …(truncated)");
  });

  it("falls back gracefully when result is nullish", () => {
    const pi = createMockPi();
    const run = makeRun({ result: { result: undefined } });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    // Should not crash; should still deliver a message
    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 1);
    assert.ok(calls[0].content.includes("null"), "should contain null for undefined result");
  });

  // ── installResultDelivery: guard / stale ctx ──

  it("installs delivery only once — second call skips listener registration", () => {
    const pi = createMockPi();
    const manager = createMockManager(makeRun());

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    // Second call: should only refresh holder.pi, not add another listener
    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);

    manager.emit("complete", { runId: "test-run-1" });
    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 1); // exactly once, not twice
  });

  it("does not crash when sendMessage throws (stale ctx after reload)", () => {
    const pi = {
      sendMessage: (_msg: unknown, _opts?: unknown) => {
        throw new Error("This extension ctx is stale");
      },
      registerTool: () => {},
      on: () => {},
      getActiveTools: () => [],
      setActiveTools: () => {},
      reload: () => Promise.resolve(),
    };
    const manager = createMockManager(makeRun());

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    // Should not throw — stale ctx is silently swallowed
    manager.emit("complete", { runId: "test-run-1" });
    assert.ok(true, "should not throw"); // reached without crash
  });

  // ── Only background runs are delivered ──

  it("skips delivery for foreground runs (background=false)", () => {
    const pi = createMockPi();
    const run = makeRun({ background: false });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("complete", { runId: "test-run-1" });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 0);
  });

  // ── Error event ──

  it("delivers error message on error event for background runs", () => {
    const pi = createMockPi();
    const manager = createMockManager(makeRun());

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("error", { runId: "test-run-1", error: { message: "Something went wrong" } });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 1);
    assert.ok(calls[0].content.includes("failed"), "should contain failed");
    assert.ok(calls[0].content.includes("Something went wrong"), "should contain Something went wrong");
  });

  it("skips error delivery for foreground runs", () => {
    const pi = createMockPi();
    const run = makeRun({ background: false });
    const manager = createMockManager(run);

    mod.installResultDelivery(pi as unknown as ExtensionAPI, manager);
    manager.emit("error", { runId: "test-run-1", error: { message: "fail" } });

    const calls = (pi as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls.length, 0);
  });

  // ── Holder refresh on re-call ──

  it("refreshes holder.pi on second call for stale ctx recovery", () => {
    const pi1 = createMockPi();
    const pi2 = createMockPi();
    const manager = createMockManager(makeRun());

    // Install with first pi
    mod.installResultDelivery(pi1 as unknown as ExtensionAPI, manager);
    // Re-call with second pi (fresh after reload)
    mod.installResultDelivery(pi2 as unknown as ExtensionAPI, manager);

    manager.emit("complete", { runId: "test-run-1" });

    const calls1 = (pi1 as unknown as { _calls: { content: string }[] })._calls;
    const calls2 = (pi2 as unknown as { _calls: { content: string }[] })._calls;
    assert.equal(calls1.length, 0, "pi1 should not be used after refresh");
    assert.equal(calls2.length, 1, "pi2 should receive the delivery");
  });
});

// ─── installTaskPanel ─────────────────────────────────────────────────────────

describe("installTaskPanel", () => {
  it("registers a widget named workflow-tasks with belowEditor placement", () => {
    const manager = new EventEmitter() as ReturnType<typeof EventEmitter> & {
      getRun: (...args: unknown[]) => unknown;
      listRuns: () => unknown[];
    };
    manager.getRun = () => null;
    manager.listRuns = () => [];

    let registeredName = "";
    let registeredPlacement = "";
    const ui = {
      setWidget: (name: string, _factory: unknown, opts: { placement?: string }) => {
        registeredName = name;
        registeredPlacement = opts.placement ?? "";
      },
    };

    mod.installTaskPanel(null, manager, ui);
    assert.equal(registeredName, "workflow-tasks");
    assert.equal(registeredPlacement, "belowEditor");
  });

  it("subscribes to workflowEvent so event-only updates refresh the compact panel", () => {
    const manager = new EventEmitter() as ReturnType<typeof EventEmitter> & {
      getRun: (...args: unknown[]) => unknown;
      listRuns: () => unknown[];
    };
    manager.getRun = () => undefined;
    manager.listRuns = () => [
      {
        runId: "a",
        workflowName: "event_only_refresh",
        status: "running",
        agents: [{ status: "running" }],
        logs: [],
        events: [{ runId: "a", timestamp: 1000, kind: "finding", severity: "warning", message: "new event" }],
      },
    ];

    let factory:
      | ((
          tui: { requestRender(): void },
          theme: { fg(color: string, text: string): string; bold(text: string): string },
        ) => { render(width: number): string[]; dispose?: () => void })
      | undefined;
    const ui = {
      setWidget: (_name: string, registeredFactory: typeof factory) => {
        factory = registeredFactory;
      },
    };
    const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
    let renderRequests = 0;

    mod.installTaskPanel(null, manager, ui);
    const component = factory?.({ requestRender: () => renderRequests++ }, theme);

    assert.ok(manager.listenerCount("workflowEvent") > 0, "workflowEvent must be a compact-panel refresh source");
    manager.emit("workflowEvent", { runId: "a" });
    assert.equal(renderRequests, 1, "workflowEvent refreshes without legacy lifecycle events");
    component?.dispose?.();
    assert.equal(manager.listenerCount("workflowEvent"), 0, "dispose removes the workflowEvent listener");
  });

  it("passes the render width through to the task panel", () => {
    const manager = new EventEmitter() as ReturnType<typeof EventEmitter> & {
      getRun: (...args: unknown[]) => unknown;
      listRuns: () => unknown[];
    };
    manager.getRun = () => undefined;
    manager.listRuns = () => [
      {
        runId: "a",
        workflowName: "handle_gh_issues_11_12_with_a_long_suffix",
        status: "running",
        agents: [{ status: "done" }, { status: "running" }],
        logs: [],
      },
    ];

    let factory:
      | ((
          tui: { requestRender(): void },
          theme: { fg(color: string, text: string): string; bold(text: string): string },
        ) => { render(width: number): string[] })
      | undefined;
    const ui = {
      setWidget: (_name: string, registeredFactory: typeof factory) => {
        factory = registeredFactory;
      },
    };
    const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

    mod.installTaskPanel(null, manager, ui);
    const component = factory?.({ requestRender: () => {} }, theme);
    const lines = component?.render(24) ?? [];

    assert.ok(lines.length > 0, "panel should render active runs");
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= 24, `line exceeds width: ${visibleWidth(line)} > 24`);
    }
  });
});

describe("renderPanel", () => {
  const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

  it("shows last event age, attention badge, and Alt+W inspector hint in the compact panel", () => {
    const manager = {
      listRuns: () => [
        {
          runId: "a",
          workflowName: "risky_workflow",
          status: "running",
          agents: [{ status: "done" }, { status: "running" }],
          logs: [],
          events: [{ runId: "a", timestamp: 10_000, kind: "phase", severity: "info", message: "Review" }],
        },
      ],
      getRun: () => ({
        snapshot: {
          currentPhase: "Review",
          agents: [{ status: "done" }, { status: "running" }],
          events: [
            {
              runId: "a",
              timestamp: 15_000,
              kind: "finding",
              severity: "warning",
              title: "Auth gap",
              message: "Needs review",
            },
          ],
        },
      }),
    };

    const lines = mod.renderPanel(manager, theme, 96, { now: 20_000 });
    const text = lines.join("\n");

    assert.match(text, /! .*risky_workflow/, "warning events render as an attention badge");
    assert.match(text, /1\/2 agents/);
    assert.match(text, /Review/);
    assert.match(text, /last 5s/, "last-event age comes from existing workflow events");
    assert.match(text, /Alt\+W focus inspector/);
    assert.match(text, /\/workflows full navigator/);
  });

  it("keeps low, info, and success findings in compact activity without warning badges", () => {
    const cases = [
      {
        label: "low",
        event: createWorkflowEvent(
          "a",
          1,
          workflowEventInputs.finding({ title: "Documentation nit", message: "Optional clarity", severity: "low" }),
          18_000,
        ),
      },
      {
        label: "info",
        event: { runId: "a", timestamp: 18_000, kind: "finding", severity: "info", message: "FYI" },
      },
      {
        label: "success",
        event: { runId: "a", timestamp: 18_000, kind: "finding", severity: "success", message: "Looks good" },
      },
    ];

    for (const { label, event } of cases) {
      const manager = {
        listRuns: () => [
          {
            runId: "a",
            workflowName: `${label}_finding_workflow`,
            status: "running",
            agents: [{ status: "done" }, { status: "running" }],
            logs: [],
            events: [],
          },
        ],
        getRun: () => ({
          snapshot: {
            currentPhase: "Review",
            agents: [{ status: "done" }, { status: "running" }],
            events: [event],
          },
        }),
      };

      const text = mod.renderPanel(manager, theme, 96, { now: 20_000 }).join("\n");

      assert.doesNotMatch(text, /! .*finding_workflow/, `${label} findings should not raise warning attention`);
      assert.match(text, /● .*finding_workflow/, `${label} findings keep the compact row active`);
      assert.match(text, /last 2s/, `${label} findings still drive compact activity age`);
    }
  });

  it("raises compact attention for warning, error, high, and critical findings", () => {
    const cases = [
      {
        label: "warning",
        event: { runId: "a", timestamp: 18_000, kind: "finding", severity: "warning", message: "Risk" },
      },
      {
        label: "error",
        event: { runId: "a", timestamp: 18_000, kind: "finding", severity: "error", message: "Failure" },
      },
      {
        label: "high",
        event: createWorkflowEvent(
          "a",
          1,
          workflowEventInputs.finding({ title: "Risk", message: "High severity finding", severity: "high" }),
          18_000,
        ),
      },
      {
        label: "critical",
        event: createWorkflowEvent(
          "a",
          1,
          workflowEventInputs.finding({ title: "Critical", message: "Critical finding", severity: "critical" }),
          18_000,
        ),
      },
    ];

    for (const { label, event } of cases) {
      const manager = {
        listRuns: () => [
          {
            runId: "a",
            workflowName: `${label}_finding_workflow`,
            status: "running",
            agents: [{ status: "done" }, { status: "running" }],
            logs: [],
            events: [],
          },
        ],
        getRun: () => ({
          snapshot: {
            currentPhase: "Review",
            agents: [{ status: "done" }, { status: "running" }],
            events: [event],
          },
        }),
      };

      const text = mod.renderPanel(manager, theme, 96, { now: 20_000 }).join("\n");

      assert.match(text, /! .*finding_workflow/, `${label} findings should raise compact attention`);
      assert.match(text, /last 2s/, `${label} findings still drive compact activity age`);
    }
  });

  it("uses workflow-authored progress and finding events for compact status without narrator/watchdog behavior", () => {
    const manager = {
      listRuns: () => [
        {
          runId: "a",
          workflowName: "authored_events_workflow",
          status: "running",
          agents: [{ status: "done" }, { status: "running" }],
          logs: [],
          events: [{ runId: "a", timestamp: 12_000, kind: "progress", severity: "info", message: "Comparing reports" }],
        },
      ],
      getRun: () => ({
        snapshot: {
          currentPhase: "Recon",
          agents: [{ status: "done" }, { status: "running" }],
          events: [
            { runId: "a", timestamp: 14_000, kind: "progress", severity: "info", message: "Comparing reports" },
            {
              runId: "a",
              timestamp: 18_000,
              kind: "finding",
              severity: "warning",
              title: "Auth gap",
              message: "Needs review",
            },
          ],
        },
      }),
    };

    const text = mod.renderPanel(manager, theme, 96, { now: 20_000 }).join("\n");

    assert.match(text, /! .*authored_events_workflow/, "workflow-authored findings raise compact attention");
    assert.match(text, /last 2s/, "workflow-authored events drive the last-event age");
    assert.match(text, /Recon/);
    assert.match(text, /Alt\+W focus inspector/);
    assert.doesNotMatch(text, /narrator|watchdog|idle threshold|restart/i);
  });

  it("keeps compact attention and hint lines width-safe", () => {
    const manager = {
      listRuns: () => [
        {
          runId: "a",
          workflowName: "handle_gh_issues_11_12_中文_🙂_very_long_workflow_name",
          status: "running",
          agents: [{ status: "done" }, { status: "running" }],
          logs: [],
          events: [
            {
              runId: "a",
              timestamp: 10_000,
              kind: "watchdog",
              severity: "warning",
              message: "No events for a while",
            },
          ],
        },
      ],
      getRun: () => ({
        snapshot: {
          currentPhase: "Issue implementation phase with a very long suffix",
          agents: [{ status: "done" }, { status: "running" }],
          events: [
            {
              runId: "a",
              timestamp: 15_000,
              kind: "watchdog",
              severity: "warning",
              message: "No events for a while",
            },
          ],
        },
      }),
    };

    const fullLines = mod.renderPanel(manager, theme, 96, { now: 20_000 });
    const fullText = fullLines.join("\n");
    assert.match(fullText, /!/, "full-width compact row includes the attention badge before truncation");
    assert.match(fullText, /last 5s/, "full-width compact row includes last-event age before truncation");
    assert.match(fullText, /Alt\+W focus inspector/, "full-width compact hint includes the inspector shortcut");

    const lines = mod.renderPanel(manager, theme, 42, { now: 20_000 });

    assert.ok(lines.length > 0, "panel should render active runs with attention metadata");
    assert.ok(
      lines.some((line) => line.includes("...")),
      "at least one compact line should be truncated",
    );
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= 42, `line exceeds width: ${visibleWidth(line)} > 42`);
    }
  });

  it("hints that finished runs are kept in /workflows history", async () => {
    const { renderPanel } = await import("../src/task-panel.js");
    const manager = {
      listRuns: () => [
        { runId: "a", workflowName: "live", status: "running", agents: [{ status: "done" }], logs: [] },
        { runId: "b", workflowName: "old", status: "completed", agents: [], logs: [] },
        { runId: "c", workflowName: "older", status: "aborted", agents: [], logs: [] },
      ],
      getRun: () => undefined,
    };
    const lines = renderPanel(manager as never, theme as never);
    assert.ok(
      lines.some((l) => /2 finished kept in history/.test(l)),
      "hint should report the finished-run count",
    );
    assert.ok(
      lines.some((l) => l.includes("/workflows")),
      "hint should point at /workflows",
    );
  });

  it("renders nothing when no run is active", async () => {
    const { renderPanel } = await import("../src/task-panel.js");
    const manager = {
      listRuns: () => [{ runId: "b", workflowName: "old", status: "completed", agents: [], logs: [] }],
      getRun: () => undefined,
    };
    assert.deepEqual(renderPanel(manager as never, theme as never), []);
  });

  it("truncates every rendered line to the requested visible width", async () => {
    const { renderPanel } = await import("../src/task-panel.js");
    const ansiTheme = {
      fg: (_c: string, t: string) => `\x1b[2m${t}\x1b[22m`,
      bold: (t: string) => `\x1b[1m${t}\x1b[22m`,
    };
    const manager = {
      listRuns: () => [
        {
          runId: "a",
          workflowName: "handle_gh_issues_11_12_中文_🙂_very_long_workflow_name",
          status: "running",
          agents: [{ status: "done" }, { status: "running" }],
          logs: [],
        },
        { runId: "b", workflowName: "old", status: "completed", agents: [], logs: [] },
      ],
      getRun: () => ({
        snapshot: {
          currentPhase: "Issue implementation phase with a very long suffix",
          agents: [{ status: "done" }, { status: "running" }],
        },
      }),
    };

    const lines = renderPanel(manager as never, ansiTheme as never, 42);

    assert.ok(lines.length > 0, "panel should render active runs");
    assert.ok(
      lines.some((line) => line.includes("...")),
      "at least one line should be truncated",
    );
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= 42, `line exceeds width: ${visibleWidth(line)} > 42`);
    }
  });
});

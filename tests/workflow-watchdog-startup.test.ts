import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WorkflowWatchdogManager, WorkflowWatchdogOptions, WorkflowWatchdogThresholds } from "../src/index.js";
import { WorkflowManager } from "../src/workflow-manager.js";

type PublicWatchdogTypeSurface = {
  manager: WorkflowWatchdogManager;
  options: WorkflowWatchdogOptions;
  thresholds: WorkflowWatchdogThresholds;
};

const publicWatchdogTypeSurfaceKeys: Array<keyof PublicWatchdogTypeSurface> = ["manager", "options", "thresholds"];
void publicWatchdogTypeSurfaceKeys;

class FakePi {
  readonly tools: unknown[] = [];
  readonly shortcuts: Array<{ key: string; options: unknown }> = [];
  readonly messages: unknown[] = [];
  private readonly commands = new Map<string, unknown>();
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  private activeTools: string[] = [];

  registerTool(tool: unknown): void {
    this.tools.push(tool);
  }

  registerCommand(name: string, command: unknown): void {
    this.commands.set(name, command);
  }

  getCommands(): Array<{ name: string }> {
    return [...this.commands.keys()].map((name) => ({ name }));
  }

  registerShortcut(key: string, options: unknown): void {
    this.shortcuts.push({ key, options });
  }

  on(event: string, listener: (...args: unknown[]) => unknown): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  emit(event: string, ...args: unknown[]): unknown[] {
    return (this.listeners.get(event) ?? []).map((listener) => listener(...args));
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }

  getActiveTools(): string[] {
    return [...this.activeTools];
  }

  setActiveTools(next: string[]): void {
    this.activeTools = [...next];
  }

  sendMessage(...args: unknown[]): void {
    this.messages.push(args);
  }
}

function fakeUi() {
  return {
    custom: () => undefined,
    getEditorComponent: () => undefined,
    notify: () => undefined,
    setEditorComponent: () => undefined,
    setStatus: () => undefined,
    setWidget: () => undefined,
  };
}

test("public index exports the watchdog startup surface", async () => {
  const publicApi = (await import("../src/index.js")) as Record<string, unknown>;

  assert.equal(
    typeof publicApi.installWorkflowWatchdog,
    "function",
    "src/index.ts must re-export installWorkflowWatchdog for extension startup wiring",
  );
  assert.equal(
    typeof publicApi.checkWorkflowWatchdog,
    "function",
    "src/index.ts must expose the deterministic watchdog check for tests and advanced integrations",
  );
  assert.equal(
    typeof publicApi.createWorkflowWatchdogState,
    "function",
    "src/index.ts must expose explicit watchdog state creation for timer-free checks",
  );
  assert.ok(
    publicApi.DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS &&
      typeof publicApi.DEFAULT_WORKFLOW_WATCHDOG_THRESHOLDS === "object",
    "src/index.ts must expose the documented watchdog default thresholds constant",
  );
});

test("workflow extension session startup installs one watchdog timer for the shared manager", async () => {
  const originalCwd = process.cwd();
  const tempCwd = await mkdtemp(join(tmpdir(), "workflow-watchdog-extension-"));
  const timers = globalThis as unknown as {
    setInterval: (callback: () => void, ms?: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
  const originalSetInterval = timers.setInterval;
  const originalClearInterval = timers.clearInterval;
  const originalSetMainModel = WorkflowManager.prototype.setMainModel;
  const originalListRuns = WorkflowManager.prototype.listRuns;
  const scheduled: Array<{ callback: () => void; ms: number | undefined; handle: object }> = [];
  const listRunsReceivers: unknown[] = [];
  let sessionManager: WorkflowManager | undefined;

  timers.setInterval = (callback: () => void, ms?: number) => {
    const handle = { id: scheduled.length + 1 };
    scheduled.push({ callback, ms, handle });
    return handle;
  };
  timers.clearInterval = () => undefined;
  WorkflowManager.prototype.setMainModel = function setMainModelForWatchdogStartupTest(
    this: WorkflowManager,
    model: string | undefined,
  ): void {
    sessionManager = this;
    originalSetMainModel.call(this, model);
  };
  WorkflowManager.prototype.listRuns = function listRunsForWatchdogStartupTest(this: WorkflowManager) {
    listRunsReceivers.push(this);
    return [];
  };

  try {
    process.chdir(tempCwd);
    const { default: extension } = await import("../extensions/workflow.js");
    const pi = new FakePi();
    const ui = fakeUi();

    extension(pi as never);
    assert.equal(pi.listenerCount("session_start"), 1, "extension registers one session_start startup hook");

    const ctx = {
      model: { provider: "test", id: "model" },
      sessionManager: { getSessionId: () => "session-1" },
      ui,
    };
    pi.emit("session_start", {}, ctx);
    pi.emit("session_start", {}, ctx);

    assert.equal(
      scheduled.length,
      1,
      "session_start must install the workflow watchdog exactly once across repeated startup handling",
    );
    assert.ok(sessionManager, "session_start captures the extension-owned shared WorkflowManager");
    assert.equal(typeof scheduled[0]?.callback, "function", "watchdog startup registers a timer callback");

    scheduled[0]?.callback();

    assert.deepEqual(
      listRunsReceivers,
      [sessionManager],
      "the watchdog timer checks the same shared WorkflowManager used by the extension startup path",
    );
    assert.equal(
      pi.getActiveTools().filter((toolName) => toolName === "workflow").length,
      1,
      "repeated session_start handling keeps the workflow tool active without duplicating it",
    );
  } finally {
    WorkflowManager.prototype.setMainModel = originalSetMainModel;
    WorkflowManager.prototype.listRuns = originalListRuns;
    timers.setInterval = originalSetInterval;
    timers.clearInterval = originalClearInterval;
    process.chdir(originalCwd);
    await rm(tempCwd, { recursive: true, force: true });
  }
});

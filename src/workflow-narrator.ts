import type { WorkflowSnapshot } from "./display.js";
import {
  HIGH_VALUE_WORKFLOW_EVENT_KINDS,
  WORKFLOW_EVENT_DATA_JSON_MAX,
  WORKFLOW_EVENT_MESSAGE_MAX,
  type WorkflowEvent,
  type WorkflowEventInput,
  workflowEventInputs,
} from "./workflow-events.js";

export type WorkflowNarratorTriggerReason =
  | "phase-transition"
  | "important-event"
  | "periodic-refresh"
  | "inspector-focused"
  | "manual-refresh";

export interface WorkflowNarratorContextEvent {
  id: string;
  kind: string;
  timestamp: number;
  severity?: string;
  phase?: string;
  agentId?: number;
  title?: string;
  message: string;
  data?: unknown;
}

export interface WorkflowNarratorContext {
  runId?: string;
  workflowName?: string;
  currentPhase?: string;
  agents: Array<{
    id: number;
    label: string;
    phase?: string;
    status: string;
    model?: string;
    tokens?: number;
    resultPreview?: string;
    error?: string;
  }>;
  events: WorkflowNarratorContextEvent[];
  evidence: string[];
  latestEventId?: string;
  latestEventTimestamp?: number;
}

export interface WorkflowNarratorContextOptions {
  snapshot: WorkflowSnapshot;
  events?: WorkflowEvent[];
  now?: number;
  maxEvents?: number;
  previewMaxChars?: number;
  includeAgentResultPreviews?: boolean;
}

export interface WorkflowNarratorTriggerState {
  lastSummaryAt?: number;
  lastSummaryEventId?: string;
}

export interface WorkflowNarratorTriggerOptions {
  reason: WorkflowNarratorTriggerReason;
  snapshot: WorkflowSnapshot;
  events?: WorkflowEvent[];
  state?: WorkflowNarratorTriggerState;
  now?: number;
  minIntervalMs?: number;
  staleAfterMs?: number;
  onlyWhenEventsChanged?: boolean;
}

export interface WorkflowNarratorTriggerDecision {
  shouldRun: boolean;
  reason: WorkflowNarratorTriggerReason | "no-useful-evidence" | "unchanged-events" | "throttled" | "not-stale";
  latestEventId?: string;
}

export interface WorkflowNarratorProviderResult {
  text: string;
  model?: string;
  usage?: {
    input?: number;
    output?: number;
    total?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  costUsd?: number;
}

export interface WorkflowNarratorProvider {
  summarize(input: {
    prompt: string;
    context: WorkflowNarratorContext;
    signal?: AbortSignal;
  }): Promise<WorkflowNarratorProviderResult>;
}

export interface WorkflowNarratorManager {
  appendHostWorkflowEvent?(runId: string, input: WorkflowEventInput): WorkflowEvent | undefined;
}

export interface RunWorkflowNarratorOptions extends WorkflowNarratorTriggerOptions {
  runId: string;
  provider: WorkflowNarratorProvider;
  manager: WorkflowNarratorManager;
  signal?: AbortSignal;
}

export type WorkflowNarratorRunResult =
  | { status: "skipped"; reason: WorkflowNarratorTriggerDecision["reason"] }
  | { status: "emitted"; event: WorkflowEvent; provider: WorkflowNarratorProviderResult };

const USEFUL_EVIDENCE_KINDS = new Set<string>([
  "phase",
  "agent",
  "progress",
  "finding",
  "watchdog",
  "checkpoint",
  "error",
]);
const HIGH_VALUE_CONTEXT_KINDS = new Set<string>(["finding", "watchdog", "checkpoint", "error"]);
const DEFAULT_CONTEXT_EVENT_COUNT = HIGH_VALUE_WORKFLOW_EVENT_KINDS.length;
const SECRET_KEY_PATTERN =
  /(?:authorization|bearer|credential|password|passwd|private[_-]?key|secret|token|api[_-]?key)/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const TOKEN_VALUE_PATTERN = /\b(?:tok|sk|pk|ghp|gho|github_pat)_[A-Za-z0-9_=-]{8,}\b/g;
const SECRET_FIELD_VALUE_PATTERN =
  /(["']?(?:authorization|credential|password|passwd|private[_-]?key|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi;

export function buildWorkflowNarratorContext(options: WorkflowNarratorContextOptions): WorkflowNarratorContext {
  const snapshot = options.snapshot;
  const previewMaxChars = normalizePositiveInteger(options.previewMaxChars, WORKFLOW_EVENT_MESSAGE_MAX);
  const evidenceEvents = usefulNarratorEvents(options.events ?? snapshot.events ?? []);
  const selectedEvents = selectContextEvents(
    evidenceEvents,
    normalizePositiveInteger(options.maxEvents, DEFAULT_CONTEXT_EVENT_COUNT),
  );
  const latestEvent = evidenceEvents.at(-1);

  const context: WorkflowNarratorContext = {
    agents: snapshot.agents.map((agent) => {
      const output: WorkflowNarratorContext["agents"][number] = {
        id: agent.id,
        label: capAndScrubText(agent.label, previewMaxChars) ?? `agent ${agent.id}`,
        status: agent.status,
      };
      const phase = capAndScrubText(agent.phase, previewMaxChars);
      const model = capAndScrubText(agent.model, previewMaxChars);
      const error = capAndScrubText(agent.error, previewMaxChars);
      if (phase) output.phase = phase;
      if (model) output.model = model;
      if (typeof agent.tokens === "number" && Number.isFinite(agent.tokens)) output.tokens = agent.tokens;
      if (error) output.error = error;
      if (options.includeAgentResultPreviews) {
        const resultPreview = capAndScrubText(agent.resultPreview, previewMaxChars);
        if (resultPreview) output.resultPreview = resultPreview;
      }
      return output;
    }),
    events: selectedEvents.map((event) => contextEvent(event, previewMaxChars)),
    evidence: buildEvidenceLines(snapshot, selectedEvents, previewMaxChars),
  };

  const runId = capAndScrubText(snapshot.runId ?? latestEvent?.runId, previewMaxChars);
  const workflowName = capAndScrubText(snapshot.name, previewMaxChars);
  const currentPhase = capAndScrubText(snapshot.currentPhase, previewMaxChars);
  if (runId) context.runId = runId;
  if (workflowName) context.workflowName = workflowName;
  if (currentPhase) context.currentPhase = currentPhase;
  if (latestEvent) {
    context.latestEventId = latestEvent.id;
    context.latestEventTimestamp = latestEvent.timestamp;
  }

  return context;
}

export function buildWorkflowNarratorPrompt(context: WorkflowNarratorContext): string {
  return [
    "You are the Workflow Narrator. Use only the events and snapshot below.",
    "Do not infer hidden progress, unseen tool activity, completion, or risk beyond the supplied evidence.",
    "If the workflow appears idle, say what evidence suggests that and distinguish evidence from uncertainty.",
    "When helpful, include a suggested user action, and make it user-controlled rather than automatic.",
    "Avoid precise completion-time estimates and certainty claims.",
    "Keep the summary concise, grounded, and useful for the Workflow Inspector.",
    "",
    "Grounded context JSON:",
    JSON.stringify(context, null, 2),
  ].join("\n");
}

export function decideWorkflowNarratorTrigger(
  options: WorkflowNarratorTriggerOptions,
): WorkflowNarratorTriggerDecision {
  const evidenceEvents = usefulNarratorEvents(options.events ?? options.snapshot.events ?? []);
  const latestEventId = evidenceEvents.at(-1)?.id;
  if (!latestEventId) return { shouldRun: false, reason: "no-useful-evidence" };

  const onlyWhenEventsChanged = options.onlyWhenEventsChanged ?? true;
  if (onlyWhenEventsChanged && options.state?.lastSummaryEventId === latestEventId) {
    return { shouldRun: false, reason: "unchanged-events", latestEventId };
  }

  const now = options.now ?? Date.now();
  if (options.reason === "inspector-focused" && isFresh(options.state?.lastSummaryAt, now, options.staleAfterMs)) {
    return { shouldRun: false, reason: "not-stale", latestEventId };
  }

  if (options.reason === "periodic-refresh" && isFresh(options.state?.lastSummaryAt, now, options.minIntervalMs)) {
    return { shouldRun: false, reason: "throttled", latestEventId };
  }

  return { shouldRun: true, reason: options.reason, latestEventId };
}

export async function runWorkflowNarrator(options: RunWorkflowNarratorOptions): Promise<WorkflowNarratorRunResult> {
  const decision = decideWorkflowNarratorTrigger(options);
  if (!decision.shouldRun) return { status: "skipped", reason: decision.reason };

  const context = buildWorkflowNarratorContext(options);
  const provider = await options.provider.summarize({
    prompt: buildWorkflowNarratorPrompt(context),
    context,
    signal: options.signal,
  });
  const event = options.manager.appendHostWorkflowEvent?.(
    options.runId,
    workflowEventInputs.narrator({
      message: provider.text,
      trigger: options.reason,
      sourceEventIds: context.events.map((sourceEvent) => sourceEvent.id),
      model: provider.model,
      usage: provider.usage,
      costUsd: provider.costUsd,
    }),
  );

  if (!event) throw new Error("Workflow narrator manager did not append a narrator event");
  return { status: "emitted", event, provider };
}

function usefulNarratorEvents(events: WorkflowEvent[]): WorkflowEvent[] {
  return events.filter((event) => USEFUL_EVIDENCE_KINDS.has(event.kind));
}

function selectContextEvents(events: WorkflowEvent[], maxEvents: number): WorkflowEvent[] {
  if (maxEvents <= 0 || events.length === 0) return [];
  const keep = new Set<WorkflowEvent>();
  const latest = events.at(-1);
  if (latest) keep.add(latest);

  for (let index = events.length - 1; index >= 0 && keep.size < maxEvents; index--) {
    const event = events[index];
    if (event && HIGH_VALUE_CONTEXT_KINDS.has(event.kind)) keep.add(event);
  }

  for (let index = events.length - 1; index >= 0 && keep.size < maxEvents; index--) {
    const event = events[index];
    if (event) keep.add(event);
  }

  return events.filter((event) => keep.has(event));
}

function contextEvent(event: WorkflowEvent, previewMaxChars: number): WorkflowNarratorContextEvent {
  const output: WorkflowNarratorContextEvent = {
    id: event.id,
    kind: event.kind,
    timestamp: event.timestamp,
    message: capAndScrubText(event.message, previewMaxChars) ?? event.kind,
  };
  const severity = capAndScrubText(event.severity, previewMaxChars);
  const phase = capAndScrubText(event.phase, previewMaxChars);
  const title = capAndScrubText(event.title, previewMaxChars);
  if (severity) output.severity = severity;
  if (phase) output.phase = phase;
  if (typeof event.agentId === "number" && Number.isFinite(event.agentId)) output.agentId = event.agentId;
  if (title) output.title = title;
  const data = compactContextData(event.data, previewMaxChars);
  if (data !== undefined) output.data = data;
  return output;
}

function buildEvidenceLines(snapshot: WorkflowSnapshot, events: WorkflowEvent[], previewMaxChars: number): string[] {
  const lines: string[] = [];
  const currentPhase = capAndScrubText(
    snapshot.currentPhase ? `current phase is ${snapshot.currentPhase}` : undefined,
    previewMaxChars,
  );
  if (currentPhase) lines.push(currentPhase);
  for (const agent of snapshot.agents) {
    const line = capAndScrubText(
      `agent ${agent.label} is ${agent.status}${agent.phase ? ` in ${agent.phase}` : ""}`,
      previewMaxChars,
    );
    if (line) lines.push(line);
  }
  for (const event of events) {
    const subject = event.title ?? event.phase ?? event.kind;
    const line = capAndScrubText(`${event.kind}: ${subject} — ${event.message}`, previewMaxChars);
    if (line) lines.push(line);
  }
  return lines;
}

function isFresh(lastSummaryAt: number | undefined, now: number, intervalMs: number | undefined): boolean {
  return (
    typeof lastSummaryAt === "number" &&
    Number.isFinite(lastSummaryAt) &&
    typeof intervalMs === "number" &&
    Number.isFinite(intervalMs) &&
    intervalMs > 0 &&
    now - lastSummaryAt < intervalMs
  );
}

function compactContextData(value: unknown, previewMaxChars: number): unknown {
  const sanitized = sanitizeContextValue(value, previewMaxChars);
  if (sanitized === undefined) return undefined;
  const json = safeJson(sanitized);
  if (json.length <= WORKFLOW_EVENT_DATA_JSON_MAX) return sanitized;
  return { truncated: true, preview: capAndScrubText(json, previewMaxChars) };
}

function sanitizeContextValue(value: unknown, previewMaxChars: number, seen = new WeakSet<object>()): unknown {
  if (value === undefined) return undefined;
  if (value == null) return value;
  if (typeof value === "string") return capAndScrubText(value, previewMaxChars);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol" || typeof value === "function") return `[${typeof value}]`;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return capAndScrubText(String(value), previewMaxChars);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const output = value.map((item) => sanitizeContextValue(item, previewMaxChars, seen));
    seen.delete(value);
    return output;
  }

  const output: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : sanitizeContextValue(entryValue, previewMaxChars, seen);
  }
  seen.delete(value);
  return output;
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function capAndScrubText(value: unknown, max: number): string | undefined {
  if (value == null) return undefined;
  const text = String(value).replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return capString(scrubString(text), max);
}

function capString(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  return `${value.slice(0, max - 1)}…`;
}

function scrubString(value: string): string {
  return value
    .replace(PRIVATE_KEY_PATTERN, "[REDACTED]")
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(TOKEN_VALUE_PATTERN, "[REDACTED]")
    .replace(SECRET_FIELD_VALUE_PATTERN, "$1[REDACTED]");
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return JSON.stringify(String(value));
  }
}

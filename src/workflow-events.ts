export type WorkflowEventKind =
  | "phase"
  | "agent"
  | "tool"
  | "progress"
  | "finding"
  | "watchdog"
  | "narrator"
  | "checkpoint"
  | "error";

export type WorkflowEventSeverity = "info" | "success" | "warning" | "error";
export type WorkflowFindingSeverity = "low" | "medium" | "high" | "critical";

export interface WorkflowEvent {
  id: string;
  runId: string;
  timestamp: number;
  kind: WorkflowEventKind;
  severity?: WorkflowEventSeverity;
  phase?: string;
  agentId?: number;
  title?: string;
  message: string;
  data?: unknown;
  replayKey?: string;
}

export type WorkflowEventInput = Omit<WorkflowEvent, "id" | "runId" | "timestamp">;

export const WORKFLOW_EVENT_MESSAGE_MAX = 500;
export const WORKFLOW_EVENT_DATA_JSON_MAX = 4096;
export const WORKFLOW_EVENT_RETENTION_MAX = 1000;
export const HIGH_VALUE_WORKFLOW_EVENT_KINDS: WorkflowEventKind[] = [
  "progress",
  "finding",
  "watchdog",
  "narrator",
  "error",
  "checkpoint",
];

const DATA_STRING_MAX = 512;
const DATA_ARRAY_MAX = 25;
const DATA_OBJECT_KEYS_MAX = 50;
const DATA_DEPTH_MAX = 5;
const SECRET_KEY_PATTERN =
  /(?:authorization|bearer|credential|password|passwd|private[_-]?key|secret|token|api[_-]?key)/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const TOKEN_VALUE_PATTERN = /\b(?:tok|sk|pk|ghp|gho|github_pat)_[A-Za-z0-9_=-]{8,}\b/g;
const SECRET_FIELD_VALUE_PATTERN =
  /(["']?(?:authorization|credential|password|passwd|private[_-]?key|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi;
const HIGH_VALUE_DATA_KEYS = new Set([
  "agems",
  "agentid",
  "artifact",
  "artifactpath",
  "column",
  "confidence",
  "evidence",
  "file",
  "lastactivityat",
  "line",
  "narratorcostusd",
  "narratormodel",
  "narratortrigger",
  "narratorusage",
  "path",
  "remediation",
  "severity",
  "signal",
  "source",
  "sourceagentid",
  "sourceeventids",
  "status",
  "subject",
  "suggestedactions",
  "thresholdms",
  "title",
  "url",
  "window",
]);
const REPLAY_KEY_DATA_KEYS = new Set([
  "artifact",
  "artifactpath",
  "column",
  "confidence",
  "file",
  "line",
  "path",
  "severity",
  "sourceagentid",
  "url",
]);

interface WatchdogEventInput {
  severity?: WorkflowEventSeverity;
  title?: string;
  message: string;
  signal: string;
  subject?: string;
  ageMs?: number;
  thresholdMs?: number;
  lastActivityAt?: number;
  agentId?: number;
  phase?: string;
  evidence?: unknown[];
  suggestedActions?: string[];
  data?: unknown;
  replayKey?: string;
}

interface NarratorEventInput {
  message: string;
  trigger: string;
  sourceEventIds?: string[];
  model?: string;
  usage?: {
    input?: number;
    output?: number;
    total?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  costUsd?: number;
  data?: unknown;
  replayKey?: string;
}

const WATCHDOG_SUGGESTED_ACTIONS_MAX = 6;
const WATCHDOG_ALLOWED_SUGGESTED_ACTIONS = new Set<string>([
  "wait",
  "focus-inspector",
  "open-workflows",
  "pause-run",
  "restart-selected-run",
  "stop-run",
]);
const WATCHDOG_DEFAULT_SUGGESTED_ACTIONS = ["focus-inspector", "open-workflows", "wait"];

export const workflowEventInputs = {
  phase(title: string, options: { message?: string; data?: unknown; replayKey?: string } = {}): WorkflowEventInput {
    return {
      kind: "phase",
      severity: "info",
      phase: title,
      title,
      message: options.message ?? `Phase: ${title}`,
      data: options.data,
      replayKey: options.replayKey,
    };
  },

  progress(stageOrMessage: string, maybeMessage?: string, data?: unknown): WorkflowEventInput {
    return {
      kind: "progress",
      severity: "info",
      phase: maybeMessage == null ? undefined : stageOrMessage,
      title: maybeMessage == null ? undefined : stageOrMessage,
      message: maybeMessage ?? stageOrMessage,
      data,
    };
  },

  finding(input: {
    title: string;
    message: string;
    severity?: WorkflowEventSeverity | WorkflowFindingSeverity;
    confidence?: "low" | "medium" | "high";
    phase?: string;
    agentId?: number;
    sourceAgentId?: number;
    source?: string;
    artifactPath?: string;
    data?: unknown;
    replayKey?: string;
  }): WorkflowEventInput {
    return {
      kind: "finding",
      severity: findingAttentionSeverity(input.severity),
      phase: input.phase,
      agentId: input.agentId,
      title: input.title,
      message: input.message,
      data: findingData(input),
      replayKey: input.replayKey,
    };
  },

  watchdog(input: WatchdogEventInput): WorkflowEventInput {
    return {
      kind: "watchdog",
      severity: input.severity ?? "info",
      phase: input.phase,
      agentId: input.agentId,
      title: input.title,
      message: input.message,
      data: watchdogData(input),
      replayKey: input.replayKey,
    };
  },

  narrator(input: NarratorEventInput): WorkflowEventInput {
    return {
      kind: "narrator",
      severity: "info",
      title: "Narrator summary",
      message: input.message,
      data: narratorData(input),
      replayKey: input.replayKey,
    };
  },

  agent(input: {
    label: string;
    status: "queued" | "running" | "done" | "error" | "skipped";
    phase?: string;
    agentId?: number;
    prompt?: string;
    model?: string;
    tokens?: number;
    error?: string;
    resultPreview?: string;
    replayKey?: string;
  }): WorkflowEventInput {
    return {
      kind: "agent",
      severity: input.status === "error" ? "error" : input.status === "done" ? "success" : "info",
      phase: input.phase,
      agentId: input.agentId,
      title: input.label,
      message: `${input.label} ${input.status}`,
      data: input,
      replayKey: input.replayKey,
    };
  },
};

export function createWorkflowEvent(
  runId: string,
  sequence: number,
  input: WorkflowEventInput,
  timestamp = Date.now(),
): WorkflowEvent {
  const normalized = normalizeWorkflowEventInput(input);
  return {
    ...normalized,
    id: `${runId}:${String(sequence).padStart(6, "0")}`,
    runId,
    timestamp,
  };
}

export function appendWorkflowEvent(
  existing: WorkflowEvent[] | undefined,
  event: WorkflowEvent,
  options: { maxEvents?: number } = {},
): WorkflowEvent[] {
  const maxEvents = options.maxEvents ?? WORKFLOW_EVENT_RETENTION_MAX;
  if (maxEvents <= 0) return [];

  const combined = [...(existing ?? []), event];
  if (combined.length <= maxEvents) return combined;

  const keep = new Set<WorkflowEvent>();
  keep.add(event);

  for (let index = combined.length - 1; index >= 0 && keep.size < maxEvents; index--) {
    const candidate = combined[index];
    if (!candidate || keep.has(candidate) || !HIGH_VALUE_WORKFLOW_EVENT_KINDS.includes(candidate.kind)) continue;
    keep.add(candidate);
  }

  for (let index = combined.length - 1; index >= 0 && keep.size < maxEvents; index--) {
    const candidate = combined[index];
    if (!candidate || keep.has(candidate)) continue;
    keep.add(candidate);
  }

  return combined.filter((candidate) => keep.has(candidate));
}

export function createWorkflowReplayKey(input: WorkflowEventInput): string {
  const subject = normalizeText(input.title) ?? normalizeText(input.phase);
  const message = normalizeAndCapText(input.message, WORKFLOW_EVENT_MESSAGE_MAX);
  const highValueData = replayKeyData(input.data);
  const dataKey = highValueData === undefined ? undefined : stableStringify(highValueData);
  return [input.kind, subject, message, dataKey].filter((part): part is string => Boolean(part)).join(":");
}

export function normalizeWorkflowEventInput(input: WorkflowEventInput): WorkflowEventInput {
  const phase = normalizeAndCapText(input.phase, WORKFLOW_EVENT_MESSAGE_MAX);
  const title = normalizeAndCapText(input.title, WORKFLOW_EVENT_MESSAGE_MAX);
  const message =
    normalizeAndCapText(input.message, WORKFLOW_EVENT_MESSAGE_MAX) ??
    title ??
    phase ??
    normalizeAndCapText(input.kind) ??
    input.kind;
  const data = capDataJson(sanitizeData(input.data));
  const normalized: WorkflowEventInput = {
    kind: input.kind,
    message,
  };

  if (input.severity) {
    normalized.severity = input.kind === "finding" ? findingAttentionSeverity(input.severity) : input.severity;
  }
  if (phase) normalized.phase = phase;
  if (input.agentId != null) normalized.agentId = input.agentId;
  if (title) normalized.title = title;
  if (data !== undefined) normalized.data = data;
  normalized.replayKey =
    normalizeAndCapText(input.replayKey, WORKFLOW_EVENT_MESSAGE_MAX) ?? createWorkflowReplayKey(normalized);

  return normalized;
}

function findingAttentionSeverity(value: unknown): WorkflowEventSeverity {
  const severity = normalizeText(value)?.toLowerCase();
  switch (severity) {
    case "critical":
    case "error":
      return "error";
    case "high":
    case "medium":
    case "warning":
      return "warning";
    case "success":
      return "success";
    default:
      return "info";
  }
}

function isFindingSeverity(value: string): value is WorkflowFindingSeverity {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}

function findingData(input: {
  severity?: WorkflowEventSeverity | WorkflowFindingSeverity;
  confidence?: "low" | "medium" | "high";
  sourceAgentId?: number;
  source?: string;
  artifactPath?: string;
  data?: unknown;
}): unknown {
  const data = isPlainObject(input.data) ? { ...input.data } : input.data === undefined ? {} : { details: input.data };
  const output = data as Record<string, unknown>;
  const findingSeverity = normalizeText(input.severity)?.toLowerCase();
  if (findingSeverity && (isFindingSeverity(findingSeverity) || output.severity === undefined)) {
    output.severity = findingSeverity;
  }
  if (input.confidence) output.confidence = input.confidence;
  if (input.sourceAgentId != null) output.sourceAgentId = input.sourceAgentId;
  if (input.source) output.source = input.source;
  if (input.artifactPath) output.artifactPath = input.artifactPath;
  return Object.keys(output).length ? output : undefined;
}

function watchdogData(input: WatchdogEventInput): unknown {
  const data = isPlainObject(input.data) ? { ...input.data } : input.data === undefined ? {} : { details: input.data };
  const output = data as Record<string, unknown>;
  output.signal = input.signal;
  if (input.subject) output.subject = input.subject;
  if (typeof input.ageMs === "number" && Number.isFinite(input.ageMs)) output.ageMs = input.ageMs;
  if (typeof input.thresholdMs === "number" && Number.isFinite(input.thresholdMs))
    output.thresholdMs = input.thresholdMs;
  if (typeof input.lastActivityAt === "number" && Number.isFinite(input.lastActivityAt)) {
    output.lastActivityAt = input.lastActivityAt;
  }
  if (typeof input.agentId === "number" && Number.isFinite(input.agentId)) output.agentId = input.agentId;
  if (input.evidence !== undefined) output.evidence = input.evidence;
  output.suggestedActions = normalizeWatchdogSuggestedActions(input.suggestedActions);
  return output;
}

function narratorData(input: NarratorEventInput): unknown {
  const source = isPlainObject(input.data) ? input.data : input.data === undefined ? {} : { details: input.data };
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    const normalizedKey = normalizeDataKey(key);
    if (normalizedKey === "tokenusage" || normalizedKey === "workflowbudget") continue;
    output[key] = value;
  }

  output.narratorTrigger = normalizeText(input.trigger) ?? "unknown";
  const sourceEventIds = normalizeNarratorSourceEventIds(input.sourceEventIds);
  if (sourceEventIds.length > 0) output.sourceEventIds = sourceEventIds;
  const narratorModel = normalizeText(input.model);
  if (narratorModel) output.narratorModel = narratorModel;
  const usage = normalizeNarratorUsage(input.usage);
  if (usage) output.narratorUsage = usage;
  if (typeof input.costUsd === "number" && Number.isFinite(input.costUsd)) output.narratorCostUsd = input.costUsd;

  return output;
}

function normalizeNarratorSourceEventIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const raw of value) {
    const id = normalizeText(raw);
    if (!id || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= DATA_ARRAY_MAX) break;
  }
  return ids;
}

function normalizeNarratorUsage(value: NarratorEventInput["usage"]): Record<string, number> | undefined {
  if (!value) return undefined;
  const output: Record<string, number> = {};
  for (const key of ["input", "output", "total", "cacheRead", "cacheWrite"] as const) {
    const entry = value[key];
    if (typeof entry === "number" && Number.isFinite(entry)) output[key] = entry;
  }
  return Object.keys(output).length ? output : undefined;
}

function normalizeWatchdogSuggestedActions(value: unknown): string[] {
  const source = Array.isArray(value) ? value : WATCHDOG_DEFAULT_SUGGESTED_ACTIONS;
  const actions: string[] = [];
  for (const raw of source) {
    const action = normalizeText(raw);
    if (!action || action.length > 80 || !WATCHDOG_ALLOWED_SUGGESTED_ACTIONS.has(action) || actions.includes(action)) {
      continue;
    }
    actions.push(action);
  }

  for (const required of ["focus-inspector", "open-workflows"]) {
    if (actions.includes(required)) continue;
    while (actions.length >= WATCHDOG_SUGGESTED_ACTIONS_MAX) actions.pop();
    actions.push(required);
  }

  return actions.slice(0, WATCHDOG_SUGGESTED_ACTIONS_MAX);
}

function replayKeyData(value: unknown): unknown {
  const sanitized = sanitizeData(value);
  if (!isPlainObject(sanitized)) return undefined;

  const selected: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(sanitized)) {
    const normalizedKey = normalizeDataKey(key);
    if (!REPLAY_KEY_DATA_KEYS.has(normalizedKey) || SECRET_KEY_PATTERN.test(key) || entryValue == null) continue;
    selected[key] = entryValue;
  }
  return Object.keys(selected).length ? selected : undefined;
}

function stableStringify(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item) ?? "null").join(",")}]`;
  if (isPlainObject(value)) {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue) ?? "null"}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function normalizeText(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text ? text : undefined;
}

function normalizeAndCapText(value: unknown, max = WORKFLOW_EVENT_MESSAGE_MAX): string | undefined {
  const text = normalizeText(value);
  if (!text) return undefined;
  return capString(scrubString(text), max);
}

function capString(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  return `${value.slice(0, max - 1)}…`;
}

function sanitizeData(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value == null) return value;
  if (typeof value === "string") return capString(scrubString(value), DATA_STRING_MAX);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol" || typeof value === "function") return `[${typeof value}]`;
  if (value instanceof Date) return value.toISOString();
  if (depth >= DATA_DEPTH_MAX) return "[TRUNCATED]";
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value.slice(0, DATA_ARRAY_MAX).map((item) => sanitizeData(item, depth + 1, seen));
    if (value.length > DATA_ARRAY_MAX) items.push(`[${value.length - DATA_ARRAY_MAX} more items truncated]`);
    seen.delete(value);
    return items;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  const output: Record<string, unknown> = {};
  for (const [key, entryValue] of entries.slice(0, DATA_OBJECT_KEYS_MAX)) {
    output[key] = SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : sanitizeData(entryValue, depth + 1, seen);
  }
  if (entries.length > DATA_OBJECT_KEYS_MAX) output.truncatedKeys = entries.length - DATA_OBJECT_KEYS_MAX;
  seen.delete(value);
  return output;
}

function scrubString(value: string): string {
  return value
    .replace(PRIVATE_KEY_PATTERN, "[REDACTED]")
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(TOKEN_VALUE_PATTERN, "[REDACTED]")
    .replace(SECRET_FIELD_VALUE_PATTERN, "$1[REDACTED]");
}

function capDataJson(value: unknown): unknown {
  if (value === undefined) return undefined;
  const json = safeJson(value);
  if (json.length <= WORKFLOW_EVENT_DATA_JSON_MAX) return value;

  if (isPlainObject(value)) {
    const compact: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (HIGH_VALUE_DATA_KEYS.has(normalizeDataKey(key)) || SECRET_KEY_PATTERN.test(key)) {
        compact[key] = entryValue;
      }
    }
    compact.truncated = true;
    if (safeJson(compact).length <= WORKFLOW_EVENT_DATA_JSON_MAX) return compact;
  }

  const overhead = '{"truncated":true,"preview":""}'.length;
  return {
    truncated: true,
    preview: capString(json, Math.max(0, WORKFLOW_EVENT_DATA_JSON_MAX - overhead)),
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return JSON.stringify(String(value));
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDataKey(value: string): string {
  return value.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

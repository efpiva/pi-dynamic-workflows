# Workflow Inspector Design

Date: 2026-06-12
Status: Approved design
Project: `pi-dynamic-workflows`

## Goal

Make active dynamic workflows understandable while they run. The current compact panel tells the user that a workflow is running, but not what it is finding, what is actively working, which phase/agent is responsible, or whether the run may be stuck.

The design adds a pinned, closable **Workflow Inspector** with multi-run navigation, a stage tree, activity feed, grounded narrator summary, and watchdog signals. It is backed by a structured event stream so UI, persistence, debugging, and future observability all share the same source of truth.

## Context and research summary

Claude Code dynamic workflows are JavaScript orchestration scripts that run subagents at scale in the background while the main session stays responsive. Claude Code exposes `/workflows` with phase progress, agent counts, token totals, elapsed time, pause/resume/stop, and drilldown into agents. `ultracode` combines `xhigh` reasoning effort with automatic workflow orchestration for substantive tasks.

Relevant Claude Code references:

- Dynamic workflows docs: <https://code.claude.com/docs/en/workflows>
- Dynamic workflows announcement: <https://claude.com/blog/introducing-dynamic-workflows-in-claude-code>
- Agent teams docs, useful contrast for interactive multi-agent UX: <https://code.claude.com/docs/en/agent-teams>

Claude's current model provides useful run management but leaves room for Pi to improve:

- no general mid-run user input, except permission/checkpoint-style pauses
- limited stuck detection
- limited always-visible explanation of what is happening now
- token/cost risk during long workflow runs
- same-session-only workflow resume in Claude Code, while this project already has durable persisted run state

This design intentionally aims to surpass Claude Code's workflow visibility by adding event-grounded progress, narrator summaries, and watchdog warnings.

## Product decisions

1. The inspector is **pinned on by default** whenever active workflows exist.
2. The inspector is **visible but unfocused by default**, so the main Pi editor keeps normal keyboard input.
3. The inspector is **closable** for the current session.
4. `Alt+W` focuses/unfocuses or reopens the inspector.
5. Multiple active workflows are navigated through a left rail.
6. The selected workflow is **sticky**; the panel does not auto-switch away from the user's chosen workflow.
7. Other runs needing attention show badges/strips instead of stealing focus.
8. Narrator summaries are grounded in structured events and snapshots, not free-form guesses.
9. Watchdog signals warn and suggest actions but never stop or restart work automatically.
10. Existing `/workflows` remains the full navigator; the new inspector is an additive live dashboard.

## UX design

### Compact below-editor panel

The existing below-editor task panel remains as a compact index of active runs. It should show enough information to answer “is anything running and does it need attention?” without becoming the primary detail view.

If the full `/workflows` navigator overlay is opened while the inspector is visible, `/workflows` takes focus and visual precedence. When the navigator closes, the inspector may remain visible but should return to its previous focused/unfocused state.

Example:

```text
Workflows running (3):
  ◆ launch_ultra_goal 6/7 · Reconcile · last 42s · idle?
  ◆ auth_audit 12/30 · Review · active
  ⏸ migration_plan 4/10 · Paused
  Alt+W focus inspector · /workflows full navigator
```

`Alt+W` is a global Pi shortcut registered by the extension, not a key handled by this display-only widget.

### Pinned Workflow Inspector

The inspector is a right-side panel shown by default when there are active workflows.

High-level layout:

```text
┌ Active workflows ─────┬ launch_ultra_goal ───────────────┐
│ ! ultra_goal 6/7      │ Narrator summary                  │
│ ● auth_audit 12/30    │ Stage tree      Activity feed     │
│ ⏸ migration 4/10      │ Health/actions                    │
└───────────────────────┴──────────────────────────────────┘
```

Sections:

- **Active workflows rail**: active/completed runs sorted by attention.
- **Narrator summary**: short grounded explanation of current state and risk.
- **Stage tree**: phase/agent hierarchy answering “where are we?”
- **Activity feed**: event timeline answering “what just happened?”
- **Health/actions**: tokens, last event age, attention state, pause/stop/restart/save hints.

### Multi-run behavior

The active-run rail uses the same session-scoped run list as the existing navigator/task panel and sorts runs by attention:

1. blocked, stuck, errored, or approval-needed
2. running
3. paused
4. recently completed

The user's selected run is sticky. If another workflow needs attention, it gets a badge and an attention strip; the detail view does not switch automatically.

### Focus and keyboard model

Default focus stays in the main Pi editor/session. The inspector does not steal keystrokes while merely visible.

Global/proposed keys:

- `Alt+W`: when the main editor owns input, focus or reopen Workflow Inspector via a global Pi shortcut
- `/workflows`: open existing full navigator

When the inspector already owns input, `Alt+W` is handled by the inspector component itself and unfocuses back to the main editor. `Esc` has the same focus-return behavior after backing out of deeper inspector views.

When inspector is focused:

- `Esc`: return focus to main Pi session; within deeper inspector views, go back first
- `q`: close/hide inspector for the current session
- `↑/↓`: select workflow in active-run rail, or move within focused section
- `Tab` / `Shift+Tab`: switch inspector sections
- `Enter`: drill into selected workflow, stage, agent, or event
- `p`: pause selected run
- `r`: restart selected run or selected agent where supported
- `x`: stop selected run only from an explicit run/action selection, ideally with confirmation
- `s`: save completed workflow
- `n`: manually refresh narrator summary, if narrator is enabled

The inspector title/border should clearly show focus state, for example:

```text
Workflow Inspector [focused: Esc back · Alt+W unfocus · q close]
Workflow Inspector [live · Alt+W focus · q close]
```

### Close and reopen behavior

If the user closes the inspector, it remains closed for that session until:

- `Alt+W` reopens it, or
- `/workflows` opens the full navigator, or
- a future setting explicitly allows auto-reopen on high severity.

Default behavior should be conservative: do not auto-reopen after explicit close. Show warnings in the compact panel instead.

### Responsive behavior

On narrow terminals, hide the pinned side panel and fall back to:

- compact below-editor panel
- `/workflows` full navigator
- explicit notification for high-severity attention events

## Event/data model

The inspector is driven by a structured, append-only event stream persisted with each run.

### Core event type

```ts
type WorkflowEvent = {
  id: string;
  runId: string;
  timestamp: number;
  kind:
    | "phase"
    | "agent"
    | "tool"
    | "progress"
    | "finding"
    | "watchdog"
    | "narrator"
    | "checkpoint"
    | "error";
  severity?: "info" | "success" | "warning" | "error";
  phase?: string;
  agentId?: number;
  title?: string;
  message: string;
  data?: unknown;
  replayKey?: string;
};

type WorkflowEventInput = Omit<WorkflowEvent, "id" | "runId" | "timestamp">;
```

Events are host-authored. Workflow scripts and runtime callbacks provide `WorkflowEventInput`; the manager stamps `id`, `runId`, and `timestamp` outside the deterministic VM. Event IDs should be monotonic per run so they do not require `Date.now()` or randomness inside workflow scripts.

`data` must be normalized and bounded by event constructors. Tool argument/result previews and arbitrary workflow-authored payloads should be capped and scrubbed before persistence or narrator prompts.

### Event sources

#### Workflow runtime

Emit events for:

- phase entered
- log/progress messages
- agent queued/running/done/error
- run paused/resumed/stopped/completed
- token/cost updates when useful

#### Agent execution

Emit or derive events for:

- current tool call started/finished when available
- tool name and short args/result preview
- structured output retries/errors when already surfaced
- model, usage, duration

#### Workflow-authored events

Expose workflow script globals:

```js
progress("Reconcile", "Comparing 6 worker reports")
finding({
  title: "Auth gap",
  message: "Route X lacks an auth guard",
  severity: "high",
  confidence: "medium",
  source: "agent-4",
  artifactPath: "src/routes/x.ts",
})
```

These answer the user's core question: “what is it finding?” before final synthesis finishes.

#### Watchdog events

Emit evidence-based warnings for possible stalls or risk conditions.

#### Narrator events

Emit optional summaries generated from recent events and current snapshots.

### Finding event data

```ts
type FindingEventData = {
  severity?: "low" | "medium" | "high" | "critical";
  confidence?: "low" | "medium" | "high";
  sourceAgentId?: number;
  source?: string;
  artifactPath?: string;
};
```

Finding events are interim breadcrumbs, not replacements for final synthesis.

### Derived inspector state

The UI derives:

- active phase from latest phase event
- agent tree from agent events and snapshot
- activity feed from recent events
- attention state from watchdog/error events
- narrator card from latest narrator event
- current tool from latest open tool event per agent, when available

### Persistence, capping, and privacy

Add `events: WorkflowEvent[]` to persisted run state and live snapshots.

Event retention should be capped/compacted:

- keep full event list for recent runs up to a safe limit
- compact old/noisy tool events into summaries
- always preserve high-value events: `progress`, `finding`, `watchdog`, `narrator`, `error`, `checkpoint`
- debounce persistence or batch low-value tool events so high-frequency activity does not rewrite the full run JSON on every small event

Persisted workflow runs already contain prompts/results. Events extend that persisted surface, so event constructors must avoid storing unbounded tool arguments, full tool results, secrets, or large arbitrary `data`. The narrator must use the scrubbed event view, and enabling narrator means workflow event content is sent to the configured model provider.

### Resume semantics for events

Resume must not duplicate events from the replayed prefix.

On resume, the manager seeds the live snapshot from persisted events. The workflow runtime must distinguish replayed cached operations from live operations:

- cached `agent()` results should still update ephemeral UI state as needed, but lifecycle event callbacks must carry a replay marker or be suppressed so the manager does not append duplicate `agent` events
- workflow-authored `progress()` and `finding()` calls must go through a journal-aware event emitter, not a plain fire-and-forget callback
- journal-aware events should have a deterministic `replayKey` derived from operation sequence, kind, phase, message, and bounded data
- if a matching persisted event exists while replaying the unchanged prefix, reuse it and do not append
- once the replay prefix misses, subsequent live operations append fresh events

Changing only a progress/finding message may invalidate the event replay key for that event operation, but it should not force unrelated completed agents to re-run. This keeps observability deterministic without treating progress text as computation.

## Narrator design

The narrator explains “what does this mean?” from event data.

### Grounding rules

The narrator may only use:

- recent structured events
- current run snapshot
- phase/agent status
- recent findings/errors/watchdog events
- optionally compact agent result previews

It must not infer hidden progress.

Suggested prompt shape:

```text
Summarize the current workflow state for the user.
Use only the events and snapshot below.
Do not infer hidden progress.
If the workflow appears idle, say what evidence suggests that.
Return:
- one sentence current status
- what changed recently
- what is waiting/risky
- suggested user action, if any
```

Example summary:

```text
Reconcile is merging six worker reports. Since the last update, two findings were rejected as duplicates and four remain actionable. The final synthesis agent has had no tool/token activity for 7 minutes, so this may be stuck; consider waiting 3 more minutes or restarting that agent.
```

### Narrator triggers

Run the narrator only when useful:

1. phase transition
2. important event: error, watchdog warning, high-severity finding, checkpoint
3. periodic refresh while active, e.g. every 2–5 minutes, only if new events arrived
4. user opens/focuses inspector and summary is stale
5. manual refresh key, likely `n`

### Cost controls

Defaults should be conservative:

- enabled by default for workflow runs launched under the project's high/ultra effort modes, and otherwise configurable
- low frequency
- skip if no new events
- show “last summarized at …”
- setting to disable narrator entirely

The narrator runs outside the deterministic workflow VM, so its model, token usage, and cost must be tracked separately from the workflow's `budget`/agent token totals unless the implementation explicitly wires narrator usage into a separate host-side accounting field. The first implementation should either use the configured small tier or the session main model by explicit setting, and the UI should label narrator spend separately when available.

If implementation size grows, narrator can ship after event/watchdog/inspector foundations.

## Watchdog design

The watchdog emits structured events. It never kills, pauses, restarts, or rewrites work automatically.

### Signals

Initial v1 signals should use instrumentation that exists during a run:

- no event from a running agent for N minutes
- no live history/tool/text activity for N minutes
- tool started without a matching tool-end for N minutes, if available from history snapshots
- phase has running agents but no events across all agents
- repeated recoverable errors/retries
- run failed or entered an unrecoverable error state
- agent count/budget near cap when those counters are available

Token-delta and cost burn-rate warnings require mid-run usage sampling. Current agent usage is primarily finalized when an agent completes, so token-rate watchdogs should be treated as a later enhancement unless instrumentation is added.

### Severity

```text
info      long-running but plausibly normal
warning   suspicious inactivity, high cost, repeated retries
error     agent failed, unrecoverable condition, run cannot progress
```

Watchdog language should describe evidence, not certainty:

```text
Possible stall: final synth has emitted no tool/token events for 7m.
```

not:

```text
Stuck.
```

### Suggested actions

Watchdog/narrator may suggest:

- wait
- focus agent detail
- pause run
- restart selected agent/run if supported
- stop run
- open full `/workflows` navigator

Actions remain user-controlled.

## Implementation architecture

### New `src/workflow-events.ts`

Responsibilities:

- define `WorkflowEvent` and `WorkflowEventInput`
- create monotonic host-authored event IDs
- normalize, cap, and scrub event payloads
- helper constructors for phase, agent, progress, finding, watchdog, narrator, checkpoint, and error events
- provide replay-key helpers for journal-aware `progress()` and `finding()` events

### Extend `src/workflow.ts`

Add `onEvent?: (event: WorkflowEventInput) => void` to `WorkflowRunOptions`.

Emit events at runtime boundaries:

- `phase()` emits phase event
- `log()` emits progress/log event
- `agent()` emits lifecycle events before/after runner
- structured-output failures/retries where already surfaced

Add workflow globals:

- `progress(messageOrStage, maybeMessage, data?)`
- `finding(input)`

`progress()` and `finding()` must route through the journal-aware event emitter described in “Resume semantics for events.” Replayed journal results and replayed workflow-authored events must not append duplicates; live suffix operations append fresh events.

### Extend `src/workflow-manager.ts`

`WorkflowManager` becomes the central append point:

- assign run ID to events
- stamp timestamp/id
- cap and scrub event log
- seed events from persistence on resume
- suppress duplicate appends for replayed-prefix events
- persist events with the run
- emit `workflowEvent` for live UI updates

Existing events like `agentStart`, `phase`, and `log` stay for compatibility.

### Extend `src/run-persistence.ts`

Add optional `events?: WorkflowEvent[]` to `PersistedRunState` with backward-compatible loading.

### Extend `src/display.ts`

Add `events?: WorkflowEvent[]` to `WorkflowSnapshot`.

### New `src/workflow-inspector.ts`

Responsibilities:

- install pinned right-side overlay/panel on session start
- show when active workflows exist
- stay visible but unfocused by default
- support `Alt+W` focus/unfocus and close/hide
- render active-run rail, narrator summary, stage tree, activity feed, and health/actions
- reuse existing `/workflows` run/phase/agent derivation helpers where practical so the inspector and navigator do not drift

Implementation should follow Pi TUI overlay patterns:

- use `ctx.ui.custom({ overlay: true, overlayOptions: { anchor: "right-center", visible: ... }, onHandle })`
- keep the overlay visible but unfocused by default with the overlay handle
- register a global `Alt+W` shortcut through the extension API to focus/reopen when the editor owns input
- handle `Alt+W` inside the focused inspector to unfocus back to the editor
- right-center overlay anchor
- clear focused/unfocused styling
- responsive hidden state on narrow terminals
- line-width-safe rendering

### Update `src/task-panel.ts`

Keep it compact and improve one-line status:

- current phase
- last event age
- attention badge
- hint: `Alt+W focus inspector`

Avoid duplicating the full side-panel UI.

### New `src/workflow-watchdog.ts`

Responsibilities:

- observe manager snapshots/events
- periodically check active runs
- emit watchdog events when thresholds are crossed
- avoid duplicate warnings for the same threshold window
- never act automatically

Initial thresholds can be simple and configurable later:

- no run event for 5 minutes -> info
- no running-agent event for 10 minutes -> warning
- tool start without tool end for 10 minutes -> warning, if available
- run failed/error -> error

### New `src/workflow-narrator.ts`

Responsibilities:

- decide when narration is useful
- build grounded summary prompt from recent events and snapshot
- emit narrator events
- throttle for cost

The narrator may ship after the inspector/watchdog foundations if necessary.

### Extend `src/workflow-settings.ts`

Candidate settings:

```json
{
  "inspector": {
    "enabled": true,
    "openByDefault": true,
    "autoReopenOnHighSeverity": false,
    "keybinding": "alt+w"
  },
  "watchdog": {
    "enabled": true,
    "idleInfoMs": 300000,
    "idleWarningMs": 600000
  },
  "narrator": {
    "enabled": true,
    "model": "small",
    "minIntervalMs": 180000,
    "onlyWhenEventsChanged": true,
    "trackSpendSeparately": true
  }
}
```

## Rollout plan

### Slice 1 — Event stream foundation

- Add `WorkflowEvent`
- Persist events
- Emit lifecycle events
- Render event feed in existing `/workflows` detail

### Slice 2 — Pinned inspector shell

- Right-side pinned panel
- Active-run rail
- Focus/unfocus/close behavior
- Render current snapshot and event feed

### Slice 3 — Stage tree and attention model

- Derive phase/agent tree
- Sort runs by attention
- Add compact panel improvements

### Slice 4 — Workflow-authored progress

- Add `progress()` and `finding()` globals
- Update workflow prompt guidelines so generated workflows use them

### Slice 5 — Watchdog

- Idle/no-event warnings
- Attention badges
- Suggested actions

### Slice 6 — Narrator

- Grounded summary service
- Conservative throttling
- Settings to disable/tune

## Validation strategy

### Pure unit tests

- event constructors normalize data correctly
- event capping keeps high-value events
- stage tree derives correctly from phases/agents/events
- attention sorting works for multiple runs
- watchdog emits warnings only once per threshold window

### Manager/runtime tests

- phase/agent/log events are appended and persisted
- resumed runs do not duplicate replayed lifecycle events from cached agents
- resumed runs do not duplicate replayed-prefix `progress()` or `finding()` events
- `progress()` and `finding()` globals append events during live execution
- persisted runs reload with events intact

### UI render tests

- pinned inspector renders no active runs, one active run, multiple active runs, stuck run, narrator present, narrator absent
- no rendered line exceeds terminal width
- focus state changes border/footer/hints
- narrow terminal fallback hides panel safely

### Manual Pi TUI validation

- start one background workflow and confirm inspector appears unfocused
- type normally in main Pi session while inspector updates
- press `Alt+W`, navigate inspector, `Esc` back to editor
- close inspector and confirm it does not reopen unexpectedly
- run multiple workflows and verify rail navigation/attention badges

### Real workflow validation

- run a small workflow that calls `progress()` and `finding()`
- run a workflow with an intentionally slow agent to trigger watchdog
- run a high/ultra-effort multi-phase workflow and verify narrator summaries are grounded

## Explicitly out of scope for first version

- autonomous restart/stop decisions
- arbitrary mid-run user steering
- exact ETA claims
- forced auto-switch away from user-selected workflow
- broad rewrite of `/workflows`
- narrator summaries when event stream is empty or stale
- replacing final synthesis with interim findings

## Risks and mitigations

### Noise

Too many events can make the feed useless.

Mitigation: cap/compact noisy tool events and preserve meaningful progress, finding, watchdog, narrator, error, and checkpoint events.

### Narrator hallucination

Summaries can overstate progress.

Mitigation: use only event/snapshot JSON, require evidence-based wording, and render raw evidence nearby.

### Privacy and persisted event payloads

Events can include tool previews, paths, findings, and workflow-authored data. Narrator prompts can transmit that event content to a model provider.

Mitigation: scrub and cap payloads in event constructors, avoid full tool results by default, label narrator model/spend, and document that narrator uses event content.

### Panel stealing focus

A pinned panel could interfere with the main editor.

Mitigation: visible-but-unfocused by default; explicit `Alt+W` focus; `Esc` returns to editor.

### Terminal space

The right panel may be too large on narrow terminals.

Mitigation: responsive visibility and fallback to compact panel plus `/workflows`.

### Implementation creep

Narrator, watchdog, and UI together could become too large.

Mitigation: ship slices. Event stream first, narrator last.

## Success criteria

The feature succeeds when a user can look at an active workflow and answer:

1. Which workflow is selected?
2. Which phase/stage is active?
3. Which agent or stage last did work?
4. What has the workflow found so far?
5. Has anything gone quiet long enough to deserve attention?
6. What action, if any, should the user consider?

The answer must be visible without opening a separate full-screen navigator, while preserving normal typing in the main Pi session.

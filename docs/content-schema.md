# Configuration, simulation and replay contracts

Import the public contract from `@traitverse/schema/index`. Each named data type has a Zod schema with the same name and a `Schema` suffix. For example, `ScenarioSchema` validates a scenario and `Scenario` is its inferred TypeScript type. The complete package API is in the [schema entry point](../packages/schema/src/index.ts).

## Import a configuration

Pass unknown JSON text or plain structured-clone data to `parseConfiguration`, `parseReplay`, `parseWorkerRequest` or `parseWorkerResponse` at the corresponding boundary. Each returns typed data or throws a `ZodError`. Its `issues` contain a field path and a reason, such as `characters.0.traits.0.traitId` and `Unknown reference: focus`. Use component schemas for editing individual records. Parse the assembled envelope to resolve references across records.

This example is a complete configuration. Coordinates are world units, rectangles start at their top-left corner, and starts are agent centers. Lowercase IDs are stable within their catalog. Names and descriptions are plain display text. Render them as text.

```json
{
  "kind": "configuration",
  "configVersion": 1,
  "seed": 42,
  "traits": [
    { "id": "focus", "name": "Focus", "description": "Favors planning.", "color": "#6241ae",
      "modifiers": [{ "dimension": "planning", "value": 0.5 }] }
  ],
  "characters": [
    { "id": "ada", "name": "Ada", "color": "#0072b2", "traits": [{ "traitId": "focus", "intensity": 1 }] },
    { "id": "sol", "name": "Sol", "color": "#d55e00", "traits": [{ "traitId": "focus", "intensity": 0.5 }] }
  ],
  "actions": [
    { "id": "walk", "name": "Walk", "handler": "move", "durationTicks": 1, "energyCost": 0,
      "interruptible": true, "precondition": { "op": "always" }, "effects": [] }
  ],
  "scenario": {
    "id": "straight", "name": "Straight course", "width": 100, "height": 50, "tickLimit": 900,
    "starts": [
      { "templateId": "ada", "position": { "x": 10, "y": 15 } },
      { "templateId": "sol", "position": { "x": 10, "y": 35 } }
    ],
    "objects": [
      { "id": "exit", "kind": "goal", "position": { "x": 90, "y": 0 }, "width": 10, "height": 50,
        "active": true, "actionIds": ["walk"] }
    ],
    "objectives": [{ "id": "finish", "name": "Reach the exit", "completeWhen": { "op": "atObject", "objectId": "exit" } }]
  }
}
```

Each character has one start and at least one unique trait. Intensities range from 0 to 1 and dimension modifiers from −1 to 1. Trait IDs, action IDs and authored object references resolve against the bundled catalogs. Set `tickLimit` to `null` for an open-ended scenario. Parsing clones and recursively freezes the configuration. The individual authored schemas also return frozen values, so a handler accepting `ActionDefinition` can take an action directly from `Configuration.actions`. Editors can build a new draft and parse it on commit.

## Rule language

Predicates operate on the current actor. Action preconditions read that actor's available observations and beliefs. The objective evaluator uses authoritative state at the end of a tick. A missing object or unknown observation makes the corresponding leaf false. Rule evaluation has no host callbacks, property paths, script strings or dynamic names.

| Predicate `op` | Operands and meaning |
| --- | --- |
| `always` | True. |
| `all`, `any` | A nonempty `children` array. Evaluate in array order. |
| `not` | Negate one `child`. |
| `compareStat` | Compare actor `stat` with `value` in [0, 1] using `cmp` of `lt`, `lte`, `eq`, `gte` or `gt`. |
| `atObject` | Actor overlaps the rectangle identified by content `objectId`. |
| `objectActive` | Object's active flag equals boolean `value`. |

The four actor stats are `energy`, `morale`, `focus` and `confidence`. An action selects one built-in handler from `move`, `interact`, `rest` and `wait`. On successful execution, apply effects in array order. `changeStat` adds a signed `delta` in [−1, 1] and clamps the result to [0, 1]. `setObjectActive` assigns a boolean `value` to the named `objectId`. Core checks availability and cost against current state before committing an action. An unavailable target fails the action atomically.

Each predicate allows 8 levels counting the root, 64 nodes, 8 children per group, 16 object-reference occurrences and 16 KiB of compact JSON. An action allows 16 effects, each with at most one literal object reference. Adding a new opcode requires a format and engine compatibility decision.

## Core lifecycle and records

`CreateSimulation` is the type of the core factory. `createSimulation(config, runId?)` starts at tick 0. A headless caller may omit the run ID for the deterministic default `run:local`. The worker supplies a fresh ID. V1 maps template `ada` to runtime `agent:ada` and object `exit` to `object:exit`. Qualify runtime IDs with their run ID in UI caches.

| Method | Contract for the implementation |
| --- | --- |
| `dispatch(envelope)` | Stage an edit or stop for the next tick. Check run ID, target tick, increasing positive sequence, and conflicts against previously staged edits. Reject invalid commands without changing state. |
| `step()` | Commit one tick at 1/30 s, applying staged commands in sequence order. An ended run stays at its terminal tick. |
| `snapshot()` | Return a detached view of agents, objects, results and each agent's latest recorded decision. |
| `events()` | Drain detached events emitted since the previous drain, in emission order. Snapshot reads do not drain events. |
| `serialize()` | Return the replay through the last committed tick. Work staged for the next tick enters the recording when applied. Refuse an export that exceeds V1 limits. |
| `restore(replay)` | Atomically replace the run with the recorded run at `throughTick`, rebuilding from the initial config, seed and commands. Clear staged work and drained history. Verify supplied checkpoints during reconstruction. |

The edit vocabulary is `addObject`, `removeObject` and `stop`. Core checks geometry, occupancy and required objectives against live state. A command envelope carries `runId`, target `tick`, `sequence` and `command`. Ticks are nondecreasing and sequences strictly increase within a run, including commands at the same tick. Gaps are permitted. Events have their own increasing sequence. Derive rankings from first `goalCrossed` ticks, preserving ties. The `ended` event records the terminal tick. Snapshots distinguish active, finished and DNF results.

An observation identifies a runtime subject, position, tick, confidence and source (sight or a report from a named agent). A decision records the observations actually used, the deciding agent and tick, the selected action or null, and alternatives. A feasible alternative carries utility and signed component contributions. An infeasible one carries the rejection reason. Inspectors read these values directly.

## Worker transport

Requests and replies use `protocolVersion: 1`, `requestId` and `runId`. Replies also carry the last committed `tick`. On `start` the caller supplies a new run ID and configuration. On `reset` it targets the current run and supplies a distinct, unused `newRunId`. The worker checks freshness, retains the original configuration and acknowledges with the new ID. Clients discard stale frames. A `restore` request targets the recorded run ID. Validate incoming payloads before changing the active run.

`dispatch` carries a bare command. The worker assigns the next tick and sequence and returns the accepted envelope in `queued`. An eventual `commandApplied` event identifies its sequence. Pause, resume, single step and speed (0.5×, 1×, 2×, 5×, 10×) control scheduling. Single step advances one paused tick. `serialize` returns a `replay` reply. Use `ack` for successful controls and `error` with a code, path and message for correlatable failures.

A `frame` bundles a snapshot with up to 256 ordered events through its tick. Unsolicited frames have `requestId: null`. The worker drains all events, splitting large batches across frames with the same snapshot if necessary. The client tracks the last accepted event sequence across frames.

## Replay compatibility and limits

A V1 recording has `kind: "replay"`, `replayVersion: 1`, `engineVersion: "1.0.0"`, `runId`, `throughTick`, `initialConfig`, `commands` and `checkpoints`. The seed lives in the embedded configuration. Empty arrays are valid. Checkpoint ticks strictly increase. Each checkpoint contains a detached snapshot and an eight-digit lowercase hex checksum. For interoperability, use unsigned 32-bit FNV-1a over the UTF-8 encoding of compact JSON for the snapshot, sorting object keys recursively in ascending UTF-16 order and preserving array order. Core compares the checksum with its reconstructed snapshot. This is a determinism check. Exact re-simulation also depends on compatible execution environments.

The four version constants are independent. V1 parsers require exact supported literals. A storage adapter can explicitly migrate a recognized older format before validating the result.

| Resource | V1 limit |
| --- | --- |
| Configuration / replay / worker payload | 256 KiB / 4 MiB / 5 MiB, including nested envelopes' own limits |
| Structural inspection | 40 levels below the root, 250,000 JSON values, 64 properties per object, 8,192 items per array |
| Catalogs | 2–10 characters, 64 traits, 64 actions, 256 objects, 16 objectives |
| World and clock | 16,384 units on each axis, unsigned 32-bit seed, ticks and sequences through 2,147,483,647 |
| Decision | 64 observations, 64 alternatives |
| Recording | 8,192 applied commands, 128 checkpoints, 108,000 committed ticks (one simulated hour) |
| Identifiers and labels | Lowercase content IDs up to 48 ASCII characters, names up to 80 UTF-16 code units, descriptions up to 512 |

Text payload limits count actual UTF-8 bytes including whitespace before JSON parsing. Plain data inputs are measured as compact JSON. Both paths reject unknown fields, non-finite numbers and unsupported discriminators. Object inputs must be ordinary JSON data trees with enumerable data properties and dense arrays. Parse imported bytes as text at the file boundary and structured-clone messages at the worker boundary.

Run the regression suite with `pnpm test packages/schema/src/contracts.test.ts`. The dependency ownership decision is in [ADR 0002](adr/0002-contracts.md).

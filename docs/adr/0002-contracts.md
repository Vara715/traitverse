# 0002 · Share versioned data contracts at the simulation boundary

Accepted for the first obstacle run.

Content authors, the headless core, the worker and the UI need to agree on a run before any of them can produce a playable simulation. The existing workspace exposes TypeScript source subpaths. Use `@traitverse/schema/index` for shared Zod parsers, inferred data types and the synchronous `CreateSimulation` interface.

| Package or owner | Imports and responsibility |
| --- | --- |
| Schema | Imports Zod. Owns wire formats, limits, validation and compatibility identifiers. Its runtime needs only ES2022. |
| Content | Imports schema. Parses complete configurations, including all referenced definitions, before export. |
| Core | Imports schema. Implements the lifecycle, allowlisted handlers, deterministic ticks and state-dependent edit checks. Owns mutable runtime state. |
| Worker | Imports schema and core. Validates both sides of the transport, assigns sequences and schedules ticks. |
| Renderer | Imports schema. Reads detached views and reports input. |
| Web UI and persistence | Use schema and the worker protocol for run controls, inspection and storage. Store the original configuration and each replay as independent documents. |

The configuration envelope versions the authored world. The replay envelope versions the recording and embeds a complete configuration with its own version and seed. The engine version identifies simulation semantics. The protocol version identifies transport semantics. Nesting conveys the applicable version to commands, events and views. A change to scheduling messages can leave saved files readable. A change to decision semantics can invalidate exact re-simulation even when the configuration format stays the same.

Validation at import costs a bounded traversal and a copy. Core can share a deeply frozen configuration across runs and use its component types directly in handlers. Every owner sees the same reference errors and numeric bounds. Structured cloning and JSON storage lose the freeze, so the receiving owner parses again. Runtime observations and decisions belong to the run. On reset the caller proposes a fresh run ID and the worker starts the core from the original configuration.

Replay restoration rebuilds the committed state from seed and accepted commands. Snapshots carry the visible state for rendering and verification. This allows the engine to evolve private state such as PRNG streams and agent memory without making those structures public. Restore time grows with the recorded tick count. V1 caps the number of restore steps. Revisit a versioned full-state checkpoint if measured restore latency calls for one.

The field definitions, ordering guarantees and limits are in the [content and transport guide](../content-schema.md).

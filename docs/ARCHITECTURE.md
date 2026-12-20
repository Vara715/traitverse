# Architecture of the first obstacle run

This is the implementation contract for the first vertical slice. The one-click demo should exercise the same engine and content as a headless test.

## From templates to results

1. **Load.** Validate versioned declarative scenario, character, trait, object and objective data with Zod. Treat the validated templates as deeply readonly. Each new run allocates its own positions, velocities, observations, route, utility scores, memory and finish records. Reset rebuilds those values from the original templates and seed. Test two runs sharing one input for mutation and state leakage.
2. **Simulate.** The headless TypeScript core exposes `createSimulation(config)`, `dispatch(command)`, `step()`, `snapshot()`, `events()`, `serialize()` and `restore()`. It owns all world mutations. One step advances one integer tick of 1/30 s. Apply queued commands in sequence, update timers, perceive, choose intentions, resolve interactions, integrate movement and collisions, update memory, evaluate goals and emit ordered events. Use serializable seeded streams for map generation and agent decisions. Rotate stable-ID priority by tick for simultaneous conflicts. Core can execute in Node with no DOM, worker globals, Phaser, wall clock or network.
3. **Choose and move.** Filter observations by range and occlusion. Score feasible actions from remembered observations, progress and trait biases, retaining the factors behind each choice. Plan through known free space with stable path ties and clearance for the agent radius, and explore frontiers when needed. Steer with bounded acceleration and collision substeps. A goal crossing records the first finish tick. Equal finish ticks tie. The tick limit closes the run with explicit DNF entries.
4. **Cross the worker boundary.** A module worker owns one core instance per active run. React sends typed start, pause, resume, single-step, speed, reset and simulation-command messages. Use versioned, structured-cloneable payloads with run IDs and command sequence numbers. The worker validates commands, reports invalid input, applies accepted world changes at tick boundaries and emits tick-stamped events and detached snapshots. A reset changes the run ID so late replies from the old run can be discarded. Scheduling controls change the number of whole ticks advanced, never the timestep. Headless tests call the same step API directly.
5. **Display.** Phaser owns camera, drawing, labels, input hit testing and interpolation between snapshots. Input becomes a command request. React owns controls, inspector and rankings read from the worker output. Physics, winner selection and decision logic stay in the core. A slow display may skip intermediate drawings without losing ordered finish events.

## Import direction and edit ownership

For this inspection, the integration owner maintains DEVELOPMENT_STATE.md, HANDOFF.md, this architecture and the ADR. The table assigns future implementation work. Each contributor takes one disjoint scope in a separate worktree and owns its package-local tests. The contracts owner publishes the config, command, snapshot and event types first. Consumers request changes there. The integration owner resolves root dependencies, generates the shared lockfile and checks the combined diff.

| Owner | Exclusive write scope | Allowed internal imports |
| --- | --- | --- |
| Contracts and content | `packages/schema/`, `packages/content/`, `content/` | Schema is a leaf and owns wire types. Content imports schema and supplies validated templates. |
| Simulation | `packages/core/` | schema only. The caller injects validated content. |
| Worker | `apps/web/src/worker/` | core and schema. The bridge and worker entry live together. |
| Renderer | `packages/renderer/` | schema only. Accept snapshots and input callbacks. |
| Web UI | `apps/web/` except `src/worker/` | content, schema, renderer and the worker bridge. |
| Integration and verification | Root workspace files, lockfile, CI, `tests/`, project docs | E2E drives the web entry point. Integration tests may compose content and core. Product packages never import the test harness. |

The internal import graph ends at schema on every path. Analytics and optional providers can later consume schema-defined data. A desktop wrapper can consume the built web app. Keep these outside the first run’s dependency chain. See the [decision record](adr/0001-authoritative-core.md).

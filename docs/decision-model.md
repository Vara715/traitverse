# Obstacle-course decisions

The headless simulation senses and chooses on ticks 1, 7, 13 and every six ticks thereafter. All active agents sense the same pre-interaction world. Each agent integrates its own range- and occlusion-limited sensor frame into belief memory. The selector receives the actor, its registered actions and the tick. Its navigation map contains the world bounds and the solid objects among its recorded beliefs. Only physics, sensors, execution and objective evaluation have access to the authoritative world.

## Action registry

`defineAction` builds a typed primitive and a V1 action definition. `createActionRegistry` compiles authored definitions in lexical ID order. The simulation keeps content IDs such as `walk`, `solve_center_puzzle` and `collect_south_resource` in events so an inspector can look up their actual rules.

| Primitive | Feasibility and execution |
| --- | --- |
| Explore | Follow a reachable destination within the known bounds. Retain the existing exploration destination while reachable, then try up to four seeded samples. |
| Navigate | Plan a clearance-aware path to a perceived or remembered destination. Consider up to eight candidates. Nearby switches, puzzles, supplies and low-energy rest stops can take priority over the goal. A crowded goal offers alternate points on its observed rectangle. |
| Inspect | Require contact with an object that advertises the action. Record its inspected state and apply the authored effects. Reinspecting the same state earns no additional information utility. |
| Collect | Require a bound pickup in contact. The generic primitive consumes its resource. Authored pickups apply their declared effects, including stat changes. |
| Rest | Score recovery against the current energy deficit. The factory default restores 0.15 energy with a 12-tick commitment. Course stations declare their own contact rules and effects. |
| Wait | Make a stationary commitment with the configured duration and effects. |
| Replan | After a failed execution or a detected stall, discard the route and give another feasible action a round before retrying. |

For example, this definition can be registered in a configuration whose `supply` resource lists `collect` among its action IDs.

```ts
const pickup = defineAction('collect', {
  targetId: 'supply',
  energyCost: 0.02,
  durationTicks: 4,
  interruptible: false,
})
```

V1 courses with `walk` gain an `explore` variant with the same cost, predicate, effects and duration. Movement registries also gain a recovery action when capacity permits. Explicit entries take precedence. Interactions authored with the V1 `interact` handler use the perceived target kind to distinguish pickups from inspections.

An action starts only if its energy cost, cooldown, commitment lock, predicate and target requirements pass. Object predicates use three-valued belief evaluation. Negating an unknown object state leaves it unknown. An `any` branch with known supporting evidence can still establish feasibility.

## Utility and selection

For each feasible action the kernel records the following signed contributions. Utility is their sum clamped to the interval from 0 to 1.

| Contribution | Computation |
| --- | --- |
| Progress | 0.55 × estimated progress for the primitive and target. Rest uses the current energy deficit. |
| Personality | 0.10 × the intensity-weighted dimension for that primitive. For example, navigation uses planning and exploration uses curiosity. |
| Learned value | 0.07 × bounded experience for the action. Successful starts of stationary actions and measured travel increase experience. Failed attempts decrease it. |
| Social | −0.06 when a remembered or perceived neighbor is within three radii of the target. |
| Information | 0.18 × expected information gain. Exploration gains 0.8 with an unknown goal and 0.25 with a known goal. A new inspection gains 0.35. |
| Cost | −0.12 × (0.8 × energy charge + 0.2 × min(1, commitment ticks / 30)). Continuing an action has zero additional energy charge. |
| Uncertainty | −0.10 × (1 − target belief confidence). |
| Repeated failure | −0.18 × min(1, recorded failures / 3). |
| Noise | 0.008 × (2 × seeded draw − 1). Every agent has its own stream. Rejected actions receive no utility draw. |

The highest score wins, with lexical ID breaking exact ties. A still-feasible incumbent stays selected if the challenger leads by at most 0.025. The decision hook can select any recorded feasible alternative or decline to start an action.

## Tick execution and inspection

Agents resolve proposals in rotating decision-round order. Execution rechecks the live predicate, target and cost, reserves the interaction target and all written objects, and prevents a barrier from closing on a body. A rejected attempt makes no stat or object changes. An accepted start charges once and applies the effects in authored order. Continuing the commitment preserves its remaining ticks. Interrupting it leaves the original cooldown in force until its scheduled expiry.

A movement action issues a route. Its duration governs restarting or interrupting the action. Steering follows the issued route on every physics tick until arrival, replacement, cancellation or a detected stall. Collision sweeps constrain the actual displacement. Failed attempts impose one to three rounds of backoff. Recovery and movement feedback stay local to the agent.

Each V1 decision event and agent snapshot includes the decision tick, observations, selected ID and alternatives. Rejections record `precondition`, `cost`, `cooldown` or `noTarget`. Feasible rows carry the exact contributions and utility. The optional second argument to the decision hook supplies detached tick evidence, including the position, energy, known object states, incumbent, target, destination, cooldown, raw scoring inputs and previous execution failure. Its `proposed` field records the choice before a hook override. The run also retains the latest evidence on each actor.

The course's named `finish` objective is terminal. Checkpoints, unlocking the gate and solving the puzzle count as milestones. Configurations without a named finish retain first-satisfied-objective completion. Swept crossings count even when the final position is outside the crossed object. The run ends when all agents finish, on a stop command, or at the scenario tick limit. Unfinished agents receive DNF.

Restore reconstructs decisions by replaying the seed and commands. A custom selector must make the same choices on restore. Checkpoints recorded under earlier decision semantics can fail the replay consistency check.

# 0001 · Share a fixed-tick core between Node and the browser worker

**Accepted for the first playable slice.** The demo must produce repeatable outcomes while rendering speed and browser load vary. Put simulation state, seeded decisions, collision handling and objectives in a synchronous TypeScript core. Use a worker to schedule whole ticks and send snapshots and events. Give Phaser ownership of presentation and input.

This introduces a message boundary and snapshot-copy cost. It allows the headless test to run the exact obstacle scenario to completion before a renderer exists. Verify the choice by comparing event digests for identical inputs, then comparing results in the browser at different playback speeds. Revisit snapshot frequency if measurement shows copying limits rendering.

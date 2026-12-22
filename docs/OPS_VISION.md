# DarkPhoenix — Nodes & Operations Vision

One clean model, zero shadow systems. Every decision, execution step, and
measurement goes through the same two building blocks: **Nodes** and **Ops**.

## 1. Nodes (the compressed world)
- A **node** compresses raw 50×50 room tiles into meaningful places (spawns,
  sources, controllers, buffers, link/terminal spots, remote hubs) connected
  in a graph with real travel costs on the edges.
- Each tick, the snapshot attaches the **real game handles and stocks**
  (creeps, structures, energy, sites) to their nodes so ops don't have to go
  fishing through `Game.*`.

## 2. Ops (the single contract)
Everything that does work or moves value is an **op** with three parts:

1. **`score(inputs)` — the hypothetical projection**
   Pure function: *"If we had these inputs, what would this op output, what
   would it consume (energy, spawnTime, CPU), and what is it worth?"*
   - Hypotheticals chain directly: e.g. `creepSpawning` projects a creep
     arriving at a source with `1500 − walk` TTL → `sourceMining` projects
     energy/tick at that source → `hauling` projects energy/tick at the hub
     → `upgrading` projects control points/tick at the controller.
   - Chosen estimates (outputs, arrival TTL, energy, spawnTime, CPU) are
     **recorded right on the plan entry**.

2. **`run(inputs)` — execution directly from node inputs**
   Literally takes its inputs as arguments (the creep, source, target, buffer,
   spawn, controller) — minimal direct `Game.*` access. Returns what actually
   happened plus the CPU spent running it.

3. **`reconcile(predicted, actual)` — accountability**
   Every measurement window, compares each op's recorded prediction against
   its measured actuals (output rate, arrival TTL, spawn wait, CPU) and
   prints variances **per op**. Any gap between intent and reality lights up
   where it actually happened.

## 3. Goal & personality
- **Objective:** upgrading controllers (control points over time), with **CPU
  as a real resource** alongside energy and spawn time.
- **Personality:** a relentless 24/7 locust — survival is the floor, not the
  goal. Spread outward whenever a new source, route, room, or terminal chain
  clears the bar.
- **Brute-force where leverage is huge:** rare, permanent placement choices
  (hub/spawn, links, and especially **Terminals** for network energy
  throughput) earn full every-tile scoring instead of weak shortcuts.

## 4. Logistics & spawn capacity (accepting TTL waves)
- **Energy logistics:** size transport from steady flow rate and route
  distance, not twitching buffer levels. Energy stops at node buffers; spawn
  and extension refill always drains first.
- **TTL waves happen:** different body sizes and walk times drift into
  clusters. Keep real `spawnTime` headroom so waves catch up naturally, and
  handle peaks with one strict priority order (**no double-ordering**):
  1. Survival / heartbeat (affordable small body right now if inflow is dead)
  2. Energy inflow (miners, then haulers/tenders feeding the spawn)
  3. Sinks & growth (upgraders, builders, expansion — allowed to dip briefly)
- **One headcount:** `live (outside replacement window) + currently spawning`.
- **Pre-spawn by delivery time:** `creepSpawning` owns delivery (and pays the
  walk in TTL), so replacements start ahead of expiry.

## 5. Escalating dev ladder & A/B loop
1. **Simple chain** — `creepSpawning` → `sourceMining` → `hauling` → `upgrading`
   (plus minimal bootstrap) in one room, with `score` / `run` / `reconcile`.
2. **Stress & waves** — near/far sources, swamps, mazes, and a dedicated
   TTL-wave stress scenario.
3. **Capital & brute-force placement** — `building` (containers, extensions,
   roads, links) scored across every tile where leverage justifies it.
4. **The locust** — multi-room spread using the same ops (real walk TTL).
5. **Terminal logistics network** — full every-tile scoring for optimal
   terminal hubs maximizing network energy throughput.

Every rung is tested on **multiple worlds** (synthetic + captured real
rooms) and raced **Champion vs. Challenger** (CP over time, per-op variance,
and CPU spent). A change only replaces the champion when it measurably wins.

## The anti-shadow rule
If the planner expects it, it is a scored op with real inputs, real outputs,
and a reconciliation line. No side planners, no hidden fees for phantom
creeps, no separate loss ledgers, no executors re-deciding placement.

# World plan: one op graph across rooms

Status: draft for owner review. Steps 0–2 in progress on this branch.

## Problem

The ops loop plans and runs one room at a time. `planRoom(graph)` returns an
`OpPlan` for `graph.roomName`, and `main.ts` loops over owned rooms, each with
its own plan, ledger and cache.

That is the wrong boundary. Three facts show it:

1. **The data is already world-wide.** `buildNodeGraph` reads every visible
   room into one `nodes` map with global IDs. `sourceNodes`, `controllerNodes`
   and `relayNodes` are documented as world-wide. A remote source is already a
   node the planner can see.
2. **Some constraints are global.** CPU is one budget per account. GCL caps
   how many rooms you may run. A per-room planner cannot see either one, so it
   can spend CPU in room A that room B's ops would use better.
3. **Remote work is second-class.** The planner splits "home" from "remote" in
   about 30 places (`graph.roomName` filters). Remote mining, hauling and
   building are the same kind of work as home work, but they are scored by a
   different rule.

## The idea

One plan for the whole account. Rooms stop being loop boundaries; a room is a
property of each op and each spawn node. One loop runs the ops.

```
worldPlan(world):                     // pure: world snapshot -> ops
  for each owned spawn: its crew budget (energy, spawn time)
  for each source/site/controller: which owned spawn crews it
  score every candidate op by value per intent (north star) and per CPU
  pick ops until the spawn budgets and the CPU cap are spent
  return OpPlan (one plan, ops tagged with their room)

loop():
  cleanMemory()
  world = snapshot()                  // the only Game/Memory reader
  plan  = needsReplan(world, cached) ? worldPlan(world) : cached
  assignCreeps(world, plan)
  for op in executionOrder(plan):     // upstream first, along Flow edges
    ledger.book(op, runOp(op, ctx))
  spawnQueues(world, plan)            // one ordered queue per spawn
  ledger.reconcileIfDue()
```

## What is global and what is per room

| Thing | Scope | Why |
| --- | --- | --- |
| Node graph (sources, controllers, relays, sites) | World | Already world-wide in the data. |
| CPU budget | World | One account-wide limit. |
| GCL / number of rooms | World | Account-wide cap. |
| Crew (creeps, their walks) | World, born per spawn | A creep is born in one spawn and walks from it. |
| Spawn energy and spawn queue | Per spawn | Energy and spawn time belong to one spawn. |
| RCL, controller progress | Per room | Owned by one room. |
| Placement (storage spot, stockpile) | Per room | Geometry of one room; a placement input to the plan. |
| Ledger | Per op, summed per room for display | Fidelity line stays op by op. |

The current `NodeGraph` mixes these. Its node map is world-wide, but
`roomName`, `rcl`, `energyAvailable`, `creeps` and `openSites` describe one
room. The first code change splits those scalars out per room.

## Decisions for the owner

**D1. Which spawn crews a remote op?** Recommendation: the owned spawn with the
cheapest walk to the op's station, using the walk metric the planner already
has (`walkTo`). This keeps the cost model unchanged and makes a remote source
belong to a home room by cost, not by name.

**D2. How is CPU divided?** Recommendation: the plan takes ops in value-per-CPU
order until a world cap is reached, where the cap is a fixed fraction of the
account limit. Per-room CPU goes away as a concept. The cap is a number the
owner sets.

**D3. What happens to ops in rooms we cannot see?** Options:
- (a) Skip them: no vision, no run, crew stays put. Simple, but a remote op
  stalls every time its room drops out of view.
- (b) Keep running on cached world data for up to N ticks. Better throughput,
  more risk of acting on stale data.
Recommendation: (a) first; measure how often remote rooms drop out before
choosing (b).

**D4. Does spawn stay its own phase?** Spawn is upstream of every creep op
through its `crew` flow, so it can sit in `executionOrder` like any op. The
queue's per-tick state (hires made, energy left) stays per spawn. Recommendation:
spawn ops go into the order; the queue runs inside `spawn.run`, one per spawn.

## Migration, one step at a time

Each step has a failing test first (op-scenario skill). Each keeps the
single-room result identical until the step that changes it.

0. **Multi-room scenario.** One bot account owning two rooms, each with a
   controller and a spawn. *Done in FastSim:* `test/unit/ops-two-rooms.test.ts`
   runs 1,500 ticks; both rooms gain controller progress and both have creeps;
   the bot logs no loop errors. *Not done:* the mock-server scenario harness
   (`loadScenario`) takes one bot room, so the mock server path is still
   unverified for two owned rooms.
1. **Split the scalars.** `NodeGraph` gets `rooms[name]` for RCL, energy and
   creeps. Single-room plans must match the old plans exactly (golden test:
   same ops, same order, same expected e/t).
   *Done (uncommitted):* `rooms[name]: RoomFacts` replaces the top-level
   `rcl`, `rclProgress`, `rclProgressTotal`, `energyAvailable`,
   `energyCapacityAvailable` and `creeps`; about 80 reads moved. Check: the
   two-room FastSim log is identical to the pre-change log once CPU timings
   are removed, and the unit suite is unchanged (148 passing, the same
   pre-existing `ops build` failure). Still top-level for step 2–3:
   `openSites`, `sitesById`, `extensionCount`, `linkCount`, `hasStorage`,
   and the position sets.
2. **Replace the home filter.** Each `graph.roomName` check becomes D1's
   ownership rule. Single-room plans still identical; a new two-room test
   checks that a remote source is crewed by the cheaper spawn.
   *Done (merged to master):* the spike's `isHome` was wrong. It made every
   owned room's sources "home" to every other owned room, so each source was
   planned twice (sources 2, 3 and 6 were in both rooms' logs). The spike's
   nine checks are back to the original same-room tests.
   Ownership is D1 as ruled: a source in an owned room that has a spawn is
   that room's own; any other source goes to the owned spawn with the
   cheapest walk, measured with `walkPath` (through room exits, the same
   measure the graph's edges use). A source no owned spawn can walk to has no
   owner. Ties go to the lower room name. `miningOwners` in `nodes.ts`
   computes the owner of every source once per tick into
   `graph.miningRoomOf`, and `mineableSources(graph)` is the one filter the
   planner uses.
   Checks: "mines each source from one owned room only" (red before, green
   after); "gives a remote source to the owned spawn with the cheapest walk"
   (the two owned rooms are the same distance away by room, so room distance
   ties and the name rule picks W1N1; the walk to W3N1's spawn is shorter;
   red on the previous commit, green now); single-room bot output matches
   master once CPU timings are removed; fast tier 52 passing; central tier
   119 passing and 3 failing. The 3 failures are master's ten-room throughput
   test (rooms 8–10), which fails the same way on master before this merge.
   `sites.ts`: no code change. Its two source loops already skip sources
   outside this room, and its remote-road and relay strategies read this
   room's own op list. Once each source has one owner, only that owner's plan
   has the haul ops, so remote roads and relays are planned once.
3. **One world plan.** `planRoom` becomes `worldPlan`; `Memory.opsPlans` gets
   one key; replan triggers become one function.
4. **One run loop.** Links and spawn leave their special blocks and go into
   `executionOrder`. The ordering facts (fullest link first, spawn before
   creeps) become sort keys in the plan.
5. **Ledger per op.** Reconcile per op; sum per room only for the log line.

## Risks

- **The planner is large.** `planRoom` is about 1,100 lines. Steps 1–2 are
  where most of the work is, and I have not counted the exact number of
  places that need a rule.
- **CPU.** Planning once for the world is cheaper than N room plans only if the
  world plan's cost grows less than linearly. Unverified; measure at step 3.
- **Ledger continuity.** Changing the ledger key breaks comparisons with
  existing `records/`. Keep the old keys until step 5.

## Not in this design

- Placement geometry (stays per room).
- Any change to sizing (the sizing module stays the one site).
- Tuning from variance (owner ruling 2026-12-24: the bot does not tune itself).
- Pushing to any remote (CLAUDE.md: no `push-*` from this branch).

## Spike result (step 2, mechanics only)

Uncommitted on `claude/nifty-johnson-k2yw6h`:

- `NodeGraph` gains `ownedRooms`. `buildNodeGraph` fills it from owned rooms in view.
- Nine "is this node in a home room?" checks in `planner.ts` now call `isHome(graph, room)`.
  Op tags (`room: graph.roomName`) are unchanged.
- With one owned room the behaviour is identical:
  - Unit suite: 147 passing, 1 failing. The failure, `ops build: a standing site gains at least half the progress...`, was already there before the spike.
  - Scenario sweeps (`generic`, `traffic`, 514 files): pass.
- What this does not show: any two-owned-room behaviour. No test has two owned rooms, and `planRoom` is not called directly by any unit test. The planner is covered through the scenario sweeps only.
- Still per-room, found by the spike:
  - `homeRoom = Game.rooms[graph.roomName]` (the relay exit lookup) needs the room that owns the op, not the graph's room.
  - About 20 op tags use `graph.roomName`. They become the op's own room in step 3.

## Open questions

1. Does the mockup run two owned bots at once? (Step 0 answers it.)
2. What CPU cap fraction should D2 use?
3. Is D1's "cheapest walk" the right owner rule, or should ownership be
   sticky so crews do not switch spawns?

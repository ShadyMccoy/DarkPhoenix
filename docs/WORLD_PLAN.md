# World plan: one op graph across rooms

Status: draft for owner review. Steps 0–2 done; step 3's search is built and read real rooms, but is not wired in.
What is left is under [Open work](#open-work).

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
   *Done:* `rooms[name]: RoomFacts` replaces the top-level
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

## Step 3: the shape, and the search that fits it

Status: built and tested on plain data (`src/ops/offers.ts`, `src/ops/search.ts`,
`test/unit/ops-search.test.ts`). **Not wired into the bot.** It replaces parts
1, 3 and 4 of the outline below: the greedy ranking is gone.

**Shape.** Each room is a funnel. However its sources are worked, the sinks
only see four numbers: energy at the spawn, energy at the controller, spawn
time used, CPU used. With one owner per source (D1), rooms share only CPU.

**Search.**
1. *Brute force the small knots.* Sources under one controller share a
   reserver, so every mix of them is listed as one choice. Mixes that are no
   better in any of the four numbers are dropped.
2. *Walk the room.* Add one choice at a time. Two part-plans with about the
   same CPU, spawn time and controller energy are the same place, so only the
   one with more spawn energy is kept.
3. *Try every sink* on what is left. That gives each room a curve: best
   control per tick at each CPU allowance.
4. *Split the CPU* across the rooms' curves, by exact allocation on a 0.125 grid.

**No game.** The input is `World`: ids, distances, budgets. It calls the real
score and sizing functions and nothing from `Game`.

**Measured** on made-up open maps (5 per row, straight-line distances, paper
scores). 100 is a ceiling that allows fractions of a creep, so it cannot be reached.

| Rooms | CPU per room | Today's rule (stand-in) | Search | Search, spawn hauls only |
| --- | --- | --- | --- | --- |
| 1 | 2 | 63 | 75 | 65 |
| 1 | 4 | 77 | 88 | 81 |
| 1 | 8 | 78 | 97 | 84 |
| 4 | 2 | 62 | 87 | 77 |
| 4 | 4 | 65 | 91 | 80 |
| 4 | 8 | 73 | 97 | 83 |

- Against exact brute force on 36 small two-room cases: never more than 5%
  short, under 1.5% on average (pinned in the unit test).
- The stand-in never hauls straight to the controller; `planRoom` sometimes
  does. The last column takes that away from the search too.
- D1's cost: letting any spawn work any source lifts the ceiling by 1.5% at most.
- Time: roughly 5 to 20 ms per room in a dev container. Not measured in game.

**Tried and dropped.** One generic best-first search over all ops, guided by
linear-programming prices (A* with a bounded frontier). Energy must balance at
every node, so most branches died, and with several rooms it lost to the greedy rule.

**Not covered yet.** Build and repair sinks, filler and teller, relay links,
the RCL1 sprint and recovery, ramp-up staffing, and keeping a plan stable
between replans.

### On real rooms

`src/ops/world.ts` reads the bot's own room graphs into the plain-data world.
The search was compared with the sources `planRoom` picks, paper scores, same
sinks, on captured rooms (shard1 W42-44 N22-24, shard3 W1-3 N4-6; 7 setups at
RCL 3, 4 and 6):

- Same CPU: about 10% more on average (range -1% to +38%). Far less than on
  the made-up maps.
- Build, repair and filler are not in the comparison.

**The plan is not what holds these rooms back; hiring is.** From a cold start
W43N23 planned 63 e/t and mined 9.4: all its reservers (1,300 energy each) were
bought before the miners of the rooms they reserve.

### Hiring one chain at a time

Master's G1 ("buy no reserver until a miner works its room") fixes this, and with
the rules already there it gives the whole order: miner, first hauler, reserver,
then the haulers its doubling needs, one chain before the next
(`test/unit/ops-spawn-queue.test.ts`, `test/world/ops-chain-order.test.ts`). Four
real rooms at RCL4, 4,000 ticks from a cold start, one draw each, master before G1
(`5f80fb3`) against after; progress is upgrading plus building, e/t:

| room | mined | progress |
|---|---|---|
| W43N23 | 9.4 > 33.1 | 0.4 > 11.7 |
| W1N4 | 7.5 > 13.9 | 1.3 > 3.9 |
| W3N5 | 8.3 > 12.9 | 0.5 > 2.1 |
| W2N6 | 23.7 > 25.5 | 6.7 > 7.8 |

A separate rule putting the reserver in its source's chain was written and dropped:
the same results in those rooms, and +0.2% productive over the nine 3x3 draws of
`scripts/decay-board.js`, with single draws swinging both ways by 7-9%.

Also tried and dropped: opening the next chain whenever a sink is too dear to pay
for. It cost 6-8% of productive energy on the 3x3 grids, the same lesson as backlog
Q01: waiting wins. Master's `bebafb0` (a sink waits only while a source is left to
open and nothing is banked) is a narrower form of the same idea; not raced here
on the grids. With it (`132a5e0`), progress in the four rooms is 15.8, 4.4, 0.1 and 8.3
(`node scripts/real-rooms.js`, 20 seconds).

**Open: W3N5 stalls on `132a5e0`** (progress 2.1 > 0.1). At tick 503 its only
delivering hauler is moved to a source nobody mines, and the spawn waits for a miner
it can never afford. Small repro and cause: backlog B07 (`test/backlog/stall.test.ts`).

## Step 3, joint version: outline

Status: outline only. Owner has chosen the joint planner over the simple union.

**Idea.** One selector sees every candidate op from every owned room and
picks the set that gives the most value under budgets shared across rooms.

**1. Split generation from selection.** Generation stays per room: each room
lists the chains it could build, with costs and output taken from the existing
`Score` values (`energyEt`, `spawnPartsEt`, `cpuPerBody`, `gives`). Selection is
new and world-wide. Today `planRoom` does both in one ~1,100-line function, so
this split is the main work.

**2. Budgets.**
- CPU per tick: world (one account limit).
- Spawn time (parts per tick) and spawn energy: per spawn (a creep is born in one spawn, paid from its room).
- Energy and control landing at sinks: per node, summed by good. Flows are the shared currency across rooms.

**3. The unit is a chain, not an op.** A mine is worth nothing without its
haul. Candidates are chains (source → haul → sink) with combined cost and
output. The selector takes whole chains or none. The planner already builds
chains per source, so this is a grouping change.

**4. Hard rules first, then value.**
1. The heartbeat (spawn's own income) is always selected.
2. Each budget is a limit; a candidate that would break one is skipped.
3. Remaining chains are ranked by value per intent (value ÷ cost on the binding budget) and taken in order until budgets run out.
Ranking is greedy: explainable and fast, not optimal. A repair pass may swap in
a better chain if it fits.

**5. Stability.** Replanning every 25 ticks can flip choices and reassign
creeps back and forth. Use hysteresis: a selected chain stays unless a
replacement is clearly better.

**6. Build order.**
1. Selector with one room. Must match today's single-room plan exactly.
2. Two rooms, no shared links: rooms compete only for the global CPU cap.
3. Cross-room chains (a remote mine feeding the home spawn). Value accounting matters here.
4. Hysteresis and the repair pass.

**7. Tests.**
- Economic oracle: selected CPU ≤ cap; each spawn's parts and energy within its budget; no partial chains.
- Every body within what the sizing module derives (recomputed in the test).
- Plan-vs-actual inside a band from multi-run baselines.
- Two-room world: the cheaper remote source wins under a tight CPU cap and loses when CPU is free.

**8. Risks.** Splitting `planRoom` is the largest and hardest-to-verify part.
Scoring all rooms together costs more CPU per tick (measure at step 1). Greedy
loses some value against an exact search (measure before claiming a gain).
Without hysteresis, creeps switch jobs often.

**9. Owner decisions.**
- CPU cap fraction (D2).
- Is a unit of control in a remote room worth the same as one at home?
- Is value per intent the ranking key, or is there a tie-break rule?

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
- Pushing to any remote (CLAUDE.md: `push-*` only when the owner asks).

## Spike result (step 2, mechanics only)

First tried on `claude/nifty-johnson-k2yw6h`; step 2 above records what replaced its `isHome` rule:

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

## Open work

As of 2026-12-25, with W8 and the size question updated 2026-12-28. In the order I would take it: hiring first, because it moved the
real rooms far more than the plan did.

### Hiring

| # | What | Known | Done when |
|---|---|---|---|
| H1 | **B07**: the only hauler is sent to a source nobody mines and the room stops dead | **Fixed (`a625f46`)**: hauler goes where energy waits and heartbeat requires a mined source | Done |
| H2 | W43N23 still mines 42 of the 63 e/t it plans | Cold start over 4,000 ticks, so part of the gap is ramp-up. How much is not measured | The gap is split into ramp-up and loss |
| H3 | 5 to 8.5 e/t rots on the ground in all four real rooms | Measured, not investigated. May overlap decay gyms D2 and S2 | Attributed to a place and a cause |
| H4 | `bebafb0` (sinks wait while a source is unopened) was not raced here on the 3x3 grids | The wider form of the idea cost 6-8% there | Three draws a grid against its parent |

### Wiring in the search (step 3)

| # | What | Known |
|---|---|---|
| W1 | Turn a search `Plan` into ops | Nothing calls `src/ops/search.ts` yet. The hard part is taking source choice out of `planRoom` |
| W2 | Cover what the search leaves out: build and repair, filler and teller, relay links, RCL1 sprint and recovery | Until then its worth is an upper bound on what a room would get |
| W3 | Keep a plan stable between replans | B07 is what a flip costs: one replan moved one hauler and stopped the room |
| W4 | CPU cost in game | 5 to 20 ms a room in a dev container, up to 58 ms on the real rooms; never measured in game |
| W5 | Race it against the champion | Only paper scores so far: about +10%. The script behind that figure was a throwaway and is not in the repo |
| W6 | Shadow mode: the live bot feeds the search real numbers and logs `cpuPrice` and what it would pick, without acting on it | Parked by the owner 2026-12-26. `src/ops/cpu.ts` turns the ledger's measured CPU into `World.cpuRatios` and the CPU left for ops; nothing calls it yet. Answers W4 too. Going live needs a push the owner asks for |
| W7 | Mining rounds in real rooms: one miner for up to three sources | `offers.ts` offers them (`test/unit/ops-rounds.test.ts`). Missing: source-to-source edges in `nodes.ts`, and a runner that walks the round |
| W8 | Keeper rooms as offers | From RCL7 the bot prices every keeper room it has seen within two rooms of a home that can buy the hunter, strongholds left out, like any other source (owner 2026-12-29: no hand-set list). If the plan takes one of its sources, the `hunt` op holds the room and the ordinary `mine` and `haul` ops work it; its hunter is charged to the first source taken, and with no source worth it there is no hunter and the room stays shut to everyone. Trade crosses a held keeper room only to and from its own sources and the centre room. Everyone else keeps out of a keeper's reach through `src/ops/perils.ts`. Measured 2026-12-28 (RCL7 near, 3 draws, ticks 4,500 to 9,000): +20 e/t (W6S25) and +22 e/t (W6S26) after bodies and CPU. The centre room behind it (three 4,000 sources, no keepers) is found and mined once the keeper room is held: +9 e/t more behind W6S25 (W5S25, same measure), at 85% of both spawns' time. Still open: the minerals are not dug, the price leaves out the centre room behind (`KEEPER-CENTRE` in the backlog), and raids there are waited out, not fought (see "Invader raids in keeper and centre rooms"). The centre room's mineral needs no hunter (W5S25: 35,000 O; live, its extractor has no owner). Calculated, not simulated: about 1.15 energy a unit to bring home over 120 tiles, CPU included, so at the hand-set worth of 1.5 it adds 0.2 e/t over a dig and its 50,000-tick rest. Worth it when O sells for more than about 1.4 times energy (10 rooms of shipping), or for the labs. Test world `test/sim/keeperCrew.ts`; `npm run gym:keeper` measures what a keeper room adds. Old design: `b137c63:docs/specs/28-source-keeper-mining.md` |

### Tests and tools

- Spawn throughput row 8 (RCL6 total wipe) fails on master. Rows 9 and 10 passed at
  `5f80fb3` and since, so decay gym G2 is down to one row.
- The mock server path is still unverified for two owned rooms (step 0). FastSim covers it.
- `scripts/real-rooms.js` takes one draw a room. It needs jittered draws, as
  `decay-board.js` has, before a small difference there means anything.

### For the owner

1. What CPU cap fraction should D2 use? W1 needs it.
2. Is a unit of control in a remote room worth the same as one at home?
3. Should ownership (D1) be sticky, so crews do not switch spawns?
4. The size budget says about 3k lines. `src` is now about 18,100 lines (`ad9426f`), about 570 of them
   `search.ts`, `offers.ts`, `world.ts` and `cpu.ts`, which the bot does not use. Is the budget still the rule, and should the search stay in `src` until W1?

## Horizon spike: which op to fund next

Lab code, not in the bot: `test/sim/horizon.ts`, gyms in `test/unit/horizon.test.ts`.
The owner's metric (2026-12-28) is total energy by a 200k-tick horizon.

A virtual op has a room, an energy cost, a gain in e/t, a required level, spawn
parts, CPU and optionally a node it claims. Each room funds one op at a time,
time jumps to the next completion, and a best-first search picks the order.
Energy sent to another room pays the terminal's cost or the haulers' bodies.

### Measured inputs

`test/fixtures/3x3v2-rcl{6,7}-ss.json`, 500 ticks warm-up then 3,000 ticks, one
draw, code of `4b1f753`. Parts and energy are the plan's promises; the rest is
counted by the sim.

| | RCL6 | RCL7 |
|---|---|---|
| Spawns busy | 91% | 89% |
| Spawn parts/t: hauling | 0.152 | 0.347 |
| mining | 0.042 | 0.078 |
| upgrading | 0.058 | 0.075 |
| all else | 0.052 | 0.089 |
| Upgraded + built, e/t | 57.0 | 83.3 |

So at RCL6 a room has about 57 e/t to spend and a spawn with room to upgrade
with about 23 e/t more. RCL7 is worth about 26 e/t by itself in this world.

### Findings

With those inputs, two RCL6 rooms one room apart, both with terminals, one
keeper node: pooling gains 4.0%, 7.4% and 3.2% at horizons of 100k, 200k and 400k.

### Not covered

- The keeper op's killer body is assumed, never fought, and dearer ones may be
  needed (see W8). At RCL7 it does not fit beside this world's remotes.
- RCL8 has no gain, spawn crew or 15 e/t upgrade cap of its own.
- CPU is limited only for ops the search adds.
- Roads, decay, raids and ramp-up after a completion are left out.
- The exact search tries every room's choice at once, so it grows as k^n:
  three rooms about 4 s, four did not finish in 8 minutes.

### Searching orders instead

`test/sim/horizonOrder.ts` searches one priority list of ops. Each room's
energy flows down the list, and a plan is improved by moving an op (with what
it needs) earlier or later.

| Rooms | 2 | 4 | 8 | 16 |
|---|---|---|---|---|
| From nothing | 14 ms | 65 ms | 0.5 s | 10 s |
| From the last plan | 1 ms | 7 ms | 20 ms | 0.3 s |
| Before the speed-up, from nothing | 0.1 s | 1.2 s | 29 s | 640 s |

The speed-up changes no plan. What each set of finished ops allows is worked
out once; a changed list is simulated only from the first moment the change
shows; a run stops when even using all energy could not beat the best.

Climbing with short moves first was up to 3 times faster again, but moved
results by up to 0.8% either way, so it is not used.

Against the exact search on 100 random two-room worlds (mixed levels,
terminals and lending) 98 are within 0.3%, and the worst is 4.8% short. It is
not proven optimal. With level 8 in the list the exact search cannot finish
three rooms, so there it is checked only up to level 7.

Owner, 2026-12-28: think in nodes, not rooms. RCL is a room property, to be
sidestepped where we can.


### Nodes propose the ops

`test/sim/horizonNodes.ts`, gyms in `test/unit/horizon-nodes.test.ts`. The menu
is no longer written by hand. A source offers to be mined by each controller
within 150 tiles, a keeper node the same, and a controller offers its next
levels and a terminal. Each offer is priced by distance with the bot's miner
and hauler sizing. A level has no gain of its own: it is worth the node ops the
extra spawn then has room for.

Price check (2026-12-28, `3x3v2-rcl6-ss.json`, nine sources): miner and hauler
spawn parts total 0.209/t in the bot's plan and 0.221/t as proposed, one plan.
Reservers cost the bot 5.0 e/t over 12,000 ticks for five rooms. The proposal
first charged twice that, ignoring that a 2 CLAIM reserver is needed half the
time.

Still standing in for a room: a controller node holds the energy pool and the
spawns. Checked in one world only: the source prices. Not modelled:
terrain (distance is straight-line), reserving shared by real room, sources
that need a level to be affordable.

### Prices come from the op scores

Owner, 2026-12-28: the search uses the ops' own scoring, never a second model.
Sources are priced by `veinOffers` and transfers by `trips` (`offers.ts`),
reserving by `scoreReserve`, upgrading by `scoreUpgrade`. This replaced the
hand pricing described above.

Still not from a score: the keeper guard (`hunt` has one, but no offer reads it, so node proposals leave
keeper nodes out), the 0.05 parts/t of other crew, and the structure costs.
`planRoom` assembles the same scores into chains its own way, so the two can
still differ.


### Putting the search into the bot: agreed tests

Agreed by the owner, 2026-12-28 ("I think we can start with that").

1. In a two-room test where pooling should pay, the bot chooses it by itself
   and reaches the next level at least 15% sooner than with sharing off.
2. It does not reverse a choice unless something in the world changed,
   including after a memory wipe between two near-equal options. A new plan
   replaces the old only if it earns clearly more (start at 2%).
3. Every price in the search comes from an op's score.
4. With one room, the bot behaves as it does today.
5. The search is spread across ticks and uses at most 2 CPU in any tick.

No rule names a room to focus on.

### Lab statistics: credit for deliveries

Owner, 2026-12-28, for lab scoring and hill climbing only: a room is credited
for energy it lands in another room and the receiver is debited the same, so a
donor still scores well and a receiver's progress is not counted as its own.
`orderSearch` returns `credits`; they sum to zero.

A fed room may switch local sources off and spend the spawn time on upgrading
(an `Ambition` marked `lean`; the exact search cannot). Gym, level 8 donor with
150 e/t spare into a level 6 room: level 7 at 34k ticks keeping its sources,
19k dropping far ones. Not modelled: the cost of stopping and restarting a
source. Whether `planRoom` does this when fed is unchecked.

### What scores, and the search's choices

Owner, 2026-12-28. Energy scores only when used: funding an op, or upgrading a
maxed controller (15 a tick). A maxed room's own upgrading is one more entry in
the priority list, not a rule. With `lending`, a neighbour's idle spawn builds
upgraders for the room it feeds, cut by the walk. `test/world/ops-full-storage.test.ts`
measures the real bot: 900k banked buys 679k points at RCL6, 661k at RCL7 and
73k at RCL8 in 5,000 ticks, so the model's limit of about 107 e/t for a fed
RCL6 room is below what the bot already does.

Under this score, eight equal rooms gain almost nothing by pooling.

### Planning by node: step 1, one graph (2026-12-28)

Owner: plan by node, not by room. `src/ops/nodes.ts` now builds each place once
per tick (`worldNodes()`), and `buildNodeGraph(room)` copies its view out of that
set. Old and new bots end four sim worlds in identical states. Edges are still
computed per view, and the planner still plans one room at a time.

Next: spawns and banks as their own nodes, then hauling as offer and ask.

Owner, same day: a level only grants the right to build. Pooling for RCL 7 or 6
should run on through the second spawn or the terminal, and the gyms decide how
far. The spike builds terminals as their own op; it still grants the second
spawn with the level.



### Sending stored energy (2026-12-28)

`planSend` in the planner hauls stored energy to other owned rooms: to the storage (`bank:<room>`), or to the spawn
of a room that has none yet.

- **What a room keeps.** Waiting costs a unit its share of the 200k horizon, a trip costs it the haul's loss, so a room
  keeps `burn x loss x horizon` (`keepStock` in `src/ops/stock.ts`). Building counts as burn unless the controller is
  capped, because it only puts upgrading off. Rooms without a cap burn all they have, so they send nothing.
- **What a fed room plans with.** The living crews bringing it energy count as income (`inflowEt`, in `bankFlow`).
- **Several donors.** Each takes off what the others already plan to send.
- **No storage.** The donor only tops up a pile of 20k (`PILE_FLOAT`): more rots.

Tests: `test/world/ops-{pooling,pingpong,feed}.test.ts`. Placeholder left: a fed storage is filled toward 200k.

### When sending energy to another room pays (model, 2026-12-28)

Worked out on paper with a small simulation; **nothing here was raced or run in the sim**. All rates are net.

**Rule.** One energy moves a room that uses `r` a tick `1/r` ticks ahead, so it is worth `m` = net rate later / net rate
now. Send if `share that lands x m(receiver) > m(sender)`. A capped level 8 room with no other use for its energy
has `m` near 0, so it sends at almost any loss.

- **Distance to the next level** does not change whether to send, only who goes first: lowest
  `left / total income + left / net gain`, so the closest room when gains are equal. It also matters near the end: a
  level that comes too late never pays back its loss.
- **Two equal rooms taking turns** send energy both ways, so the share that lands must beat `1 / sqrt(m)`.
- **No new energy, no gain.** Unlocking pays only if there are unmined sources. The 2x2 has seven and no keepers, so
  there only the level 8 dump should help.

**Where there is always more to mine, spawn time is the limit.** A source 50 tiles away nets 7.3 e/t, or 86 for a whole
spawn doing only that; at 100 tiles 6.3 and 43; at 200 tiles 4.1 and 15.

| Level | 6 | 7 | 8 |
|---|---:|---:|---:|
| Model, four sources a room | 75 | 136 | 187 |
| Measured, `3x3-rcl5-8` at `f3e7792` | 74 | 126 | 133, idle at the storage cap |
| Model, 1.56 sources a room | 59 | 103 | 140 |

At 1.56 sources a room and a sender with no growth left, helping 6->7 pays below a 43% loss and 7->8 below 26%.

**Best of the orders tried:** every room to 7, closest first, then every room to 8, closest first. Four level 6 rooms at
0, 25, 50 and 75% of the level, 1.56 sources a room, thousand ticks until all are level 8:

| Loss | Turns all the way | Turns to 7, then alone | Alone, level 8 rooms share | One room to 8 at a time |
|---|---:|---:|---:|---:|
| 3.3% | 126 | 135 | 141 | 143 |
| 10% | 133 | 137 | 142 | 150 |

**Terminals.** One room over, a terminal loses 3%. Haulers on roads lose 10%, and about 35% if the sender's spawns are
busy, because 50 e/t takes 30% of a spawn that could mine. A pair costs 200k and pays back after about 0.7M sent
(spawns busy) or 3M (idle). The plan above sends about 43M: 128k ticks with four terminals paid for, 161k with
haulers at a 30% loss. By loss alone, 7->8 stops paying at about 13 rooms and 6->7 at about 42.

- **To test:** `terminalSite` skips most neighbours that can be reached by land. That was measured on the 2x2, where terminals at level 6
  cost one room 12-15k ticks (`TERMINAL-PAYBACK-GATE`). With more to mine the rule could be: build when expected energy sent x saving per
  unit exceeds the build cost.

**Keeper room, estimated:** three sources give 40 e/t gross, about 25 net, for about half a spawn. The test crew's guard
costs 6,000 and level 7 can spawn 5,600.

**Left out:** CPU (probably the limit with many rooms), rooms competing for sources, and whether a fed room can spend
all it gets.

### Invader raids in keeper and centre rooms (note, 2026-12-28)

Nothing here is built. The game rules are read from the open-source server (`backend/lib/cronjobs.js`, `genInvaders`);
the live server may differ.

**When.** A room is raided once about 100,000 energy has been dug in it (70,000 to 130,000, at random), if a stronghold
stands anywhere in its sector. At 40 e/t that is every 2,500 ticks, for each room by itself. Our sector has one: level 5
in W5S24, next to the centre room W5S25 (live map, 2026-12-28). W5S25 already counts 104,000, W6S25 55,000.

**What.** The nine middle rooms of a sector always get a party: 2 to 5 small invaders, at least one shooter, the rest
shooters or healers. Each is boosted with the best boosts half the time, which makes it four times as strong. They live
1,500 ticks. On average a party shoots for 120 a tick and heals 280; the worst shoot 360 or heal 960.

**What the bot does now** (from reading the code, not tested):

- Miners and haulers leave a raided room. The hunter does not, and lost ones are replaced into the raid.
- Haulers of the centre room still walk through a raided keeper room: only the two ends of a trip are checked.
- `readRaid` ignores boosts, so guards are sent to 94% of these raids and win about 11% by `guardCrew`'s own sums.
  Read rightly, two of the biggest guards an RCL7 room can buy win about 37%.

**What waiting costs.** 1,500 ticks shut after every 2,500 open is about 37% of what the two rooms bring in: some
11 of 29 e/t.

**Proposed order:** first leave and wait properly, then fight only what we surely beat. Proposed checks, not yet agreed:

1. During a raid nobody enters or crosses the raided room, the hunter included, and whoever is inside leaves.
2. A raid is read at its boosted strength, and guards go only where they win.
3. After a raid both rooms dig at least 38 e/t again, within a time set from a first measurement.
4. With raids at the real rate, the two rooms still earn clearly more than the home alone.
5. A home without raids behaves exactly as before.

## Where this stands (2026-12-28, tie-off)

**Goal (owner):** long-range planning by node, not by room, over a 200k horizon:
pool resources where it pays, unlock what is worth unlocking, price everything
with the ops' own scores, and stick to a choice unless the world changes.

**Agreed acceptance tests for the search in the bot**

| # | Test | State |
|---|---|---|
| 1 | two rooms: pools by itself, next level at least 15% sooner | passes, by placeholder rules rather than the search (`test/world/ops-pooling.test.ts`) |
| 2 | no flip-flopping; a new plan must earn 2% more | equal rooms no longer trade (`ops-pingpong.test.ts`); the 2% rule waits for the search |
| 3 | every price comes from an op's score | partly: hauls yes; level worth and search figures no |
| 4 | one room behaves as before | holds so far |
| 5 | search spread over ticks, at most 2 CPU | not started; the spike's search can be paused between simulations |

**In the bot (branch only, not live):** one world graph with per-room views; a
neighbour's storage as a node; idle stored energy hauled to it.

**In tests only:** the horizon search (`test/sim/horizon*.ts`), and imagined
rooms that ask the real planner in milliseconds (`test/sim/imagine.ts`).

**Ranking rooms** (owner 2026-12-29): `npm run rank:rooms` makes the plan each room would have at level 8, keeper
rooms and the home mineral included, and ranks by the mean of what it earns alone (our other rooms given up) and what
it adds to them. The bot does not use it yet: it still picks by sources over walk (`landWorth`). Bringing it into the bot is `ROOM-RANK` in `test/backlog/README.md`. Checked: a keeper
room comes to +19 to +21 e/t at level 7, against +20 and +22 measured (W8). Left out: roads, links, raids, the
minerals of keeper and centre rooms (`docs/MARKET.md`, "Minerals of the keeper core"), what a level 8 room can use (15 e/t of upgrading), and that two rooms may want the
same sources, so rank again after each claim.

**Settled since the tie-off**

- `6535b0a` is reverted: it cost over half of the pooling gain in `gym:feed`.
- Ping-pong is fixed at its cause (see "Sending stored energy") and guarded.
- `master` (`80ccd36`, the single-room champion) is merged in. One room plays as on master: `board:v2` RCL5-8 is
  identical on all 12 draws.

**Open ends**

- Over 20,000 ticks (one draw each, against `master`): `multi-high-expand` 53.6 -> 59.7 net/t, `rcl8-expand` 58.0 -> 60.7,
  `open-sprint` the same. The first number spends 29/t more of the bank; upgrading and building got 44% of it.
- Only 44% of the extra energy pooling spends turns into upgrading or building. See the active track in
  `test/backlog/README.md`.
- Level 8 planned below level 7 in the saved worlds. In imagined rooms the gap is only its bigger miners, which pay in
  less energy lost on the ground (`MINER-5W5C-R8`); the plan does not count that gain.
- Level 5 upgrading below level 4 (`L5-UPGRADE`): **resolved** (`01824d1` / `089185f`).
- A level's gains arrive only once built (second spawn, terminal).
- Keeper mining (`hunt`, `2a968b8` / `c023304`), terminal building (`f200b52` / `48a87f2`), and terminal sends (`6d6b0fa` / `10bacb7`) have since landed; spawn lending still exists only in the spike, and keeper raid evacuation/auto-selection remain open (`W8`).
- The fast search can be 4.8% short of the exhaustive one.

**Next steps, in order**

1. Level worth from the planner itself (energy, spawn time, CPU).
2. Use that worth to choose who gets energy first.
3. Put the search in the bot, against acceptance tests 2, 3 and 5.

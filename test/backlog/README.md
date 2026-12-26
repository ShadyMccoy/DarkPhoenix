# Backlog: failing tests to farm out

Every test here is red on purpose. Take one, make it pass, leave the normal
suites green, and check the long run (`npm run audit:3x3`; 520,510 CP + construction when written; 883,185–890,464 CP + construction, RCL5 @ t=17,000, 12.48 e/t pile decay after Wave 5 at `a89c4fd`; 1,802,632 productive / 469,175 pile decay on `decay-11w-12k`).

    npm run test:backlog -- -g Q01

Goals are proposals, not agreed acceptance criteria. All runs are single
deterministic draws, and small changes can swing a 3x3 window a lot.

## Opening leads (RCL1-2, from the `OPENING` work, 2026-12-26)

Measured with `scripts/opening.js` and per-job body counts: home sources only,
one draw a room, spawn on the `best` tile of `scripts/spawn-spots.js`.
Four rooms traced to tick 7,000: W37N29, W43N24, W23N3, W21N9.

| Id | Lead | Mechanism & seam | How sure |
|---|---|---|---|
| OPEN-1 | **W21N9 jams at the spawn: 34% of what it mines rots** | Spawn, controller and near source stand within 3 tiles in a small pocket. By tick 7,000, 43,188 of 128,094 mined rotted. In ticks 3,000-4,000 loaded haulers of the far source (10 planned) stood on the tiles round the spawn, builders stood empty beside their site, and about 3,200 lay at the far source. **Suspects, not separated:** haulers wait for a full spawn instead of dropping; builders cannot reach the energy the haulers hold; the plan hires for a flow the spot cannot unload; `spawn-spots.js` should charge for a cramped pocket. **Claim to write first:** under 15% of mined energy rots by tick 4,000 | Jam and rot measured; cause not isolated |
| OPEN-2 | **Three fillers for five to ten extensions** | In three rooms 2.5-2.9 fillers lived on average over ticks 2,000-7,000, each standing still about 37% of the time, for 4,500-5,500e of bodies (about 1 e/t). Seam: `fillerCount` (`src/sizing.ts`). `Filler-idle` raised the count for big estates: keep its F01-F10 strip green | Counts measured; one filler not tried |
| OPEN-3 | **Upgraders stand still about half the time at RCL2** | 13-14 bought in ticks 2,000-7,000 in the same three rooms (about 6,000e), still 42-52% of it. Either too many for the energy that arrives, or it arrives in bursts. Builders are similar (38-67%) | Idle time measured; cause a guess |
| OPEN-4 | **Hand-feeding stops at five extensions** | `HAND_FEED_BELOW = 550` (`src/ops/planner.ts`). Prototype without the limit, used energy at tick 6,000: W37N29 +3%, W12N42 +5%, W13N8 +3%, W43N24 **-15%**; bodies 750-2,750e cheaper in all four. Find what breaks W43N24 first | Measured, four rooms, one draw each; W43N24 not explained |
| OPEN-5 | **Rooms with far sources start slowly** | Energy used by tick 1,000: W3N5 746, W23N3 about 2,000, W7N3 2,672, W2N6 2,773, against 5,720 on average. RCL2 at tick 558-905. `scripts/opening-bound.js` has not been run on these rooms, so how much is reachable is unknown: do that first | Gap to the average measured; gap to the ceiling not |
| OPEN-6 | **The ceiling is 27% away at tick 1,000** | `opening-bound.js` finds 11,488 against 8,353 reached, mean of six rooms. It ignores jams, decay and extensions, so part is out of reach. Compare its purchase order with the bot's | Both measured; the split is unknown |
| OPEN-7 | **No test of the opening on the real engine** | All of `OPENING` was measured in FastSim. Run `npm run setup:test-env`, then `npm run test-integration` before it goes live | Not run |

**DO-NOT-CHASE (opening):**
- **Building less at RCL2 for an earlier RCL3:** RCL3 comes at tick 3,896 instead of 7,276 with nothing built, but 3x3-20k loses 6.7%. Owner 2026-12-26: RCL3 is not a goal for its own sake.
- **Upgraders without MOVE at the spawn:** under 2% in the ceiling model, beside a source.
- **`STUCK_TICKS` at 2 or 4 (`src/ops/traffic.ts`):** 2 costs `K01` 9 of 82 cp/t, 4 costs 1.4; 6 costs nothing and still frees W3N5.

## Wave 7 Leads (from `ms-rcl58` RCL5-8 Mad Scientist burst, `#31`)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| MS-RCL78-1 | **`spawnDeliveredEt` greedy-prefix starvation (freezes `ext=40` for `16,000t` across RCL7–8)** | **Merged** (`7b661b2`). Uses `activePriorSpawnBillEt - bankedEt` in `spawnReserveTarget` (branching cleanly on `openSites > 0 ? spawnBodyNeedEt + 14 : Math.max(totalBodyEnergyEt + 6, Math.max(0, activePriorSpawnBillEt - bankedEt) + 2)`). `371/371` green, `3x3-20k` **`922,273` (`46.1/t`, rot `11.0/t` low)**, RCL7 `cp_sust` **`56.8 -> 79.7/t` (+40.3%)**, `ext=43`, `spawns=2`. | Merged (`7b661b2`) |
| MS-RCL8-2 | **RCL8 `15 CP/t` upstream routing blindness (`103.2 e/t` rot = 64% of harvest, `Storage 0k->0k`)** | **Merged** (`7b661b2`). Gates `allowDirectCtrl`, `extraUpSpawn`, and bridge cost at RCL8 `15 CP/t` cap with Storage banking. RCL8 `cp_sust` **`17.8 -> 137.3/t` (7.7×)**, `harvest=211.9/t`, `rot 103.2 -> 20.3/t` (-80.3%), `ext=60/60`, `links=5`, `spawns=3/3`, **`storage 221k -> 834k` (`+122.4 e/t`)**, `eff` **`57.1 -> 72.8 cp/t`**, `0->RCL8 = 237.0k`. | Merged (`7b661b2`) |
| MS-LINK-3 | **Unbuilt core `spawnLink` (`gainEt: 0.3`) & `relay(47,10)` `r=24` bandwidth over-subscription (`51%` of RCL7 rot)** | (a) `src/ops/sites.ts:192-193` hardcodes `spawnLink` to `gainEt: 0.3` (`16,667t` payback). **Parked at Strike 2 (`docs/attempts/w7-core-link-site.patch`, `8541910`)**: `spawnLink` finishes all 4 links before `t=2000` (`3x3-20k +188`), but `ops-relay-link:90` hit `0.5861 < 0.6` (`416e` short) strictly because `[2000,3000]` builds 9 plain roads (`3,381e`, `buildFirst`) + banks `+2,464e` (78.1% productive!). Re-open now that `MS-RCL78-1` landed & `ops-relay-link` measures `[3000,4000]`. (b) **Merged (`7b661b2`)**: locks each relay link to one destination and caps redirected flow at `0.8 * (800/r)` (`ops-rcl78-routing` 3/3). *(Do NOT gate `ops.ts:700` `depositLink` on `free > 0`: drops rot on unstaffed border tile.)* | (a) Parked; (b) Merged (`7b661b2`) |
| MS-ROADHAUL-4 | **Zero-margin `roadHaul` sizing overflows existing home containers (`-4.8%` 3x3 rot)** | **Merged** (`96f8a53`). Scoped `sizeDist = effDist + 1` in `scoreEnergyLegs` (`planner.ts:596-642`) to roaded home sources with a container or `bufferedEnergy >= 200` (both `hBody` and `rBody`, keeping `effDist` in scorers/contract). `ops-roadhaul-container-drain` (`1800->10`, `maxGround=0`), `368/368` green, 3x3-20k **`907,702` (`45.4/t`, new high!)**, rot `231,739` (`11.6/t` low), worst post-opening wait `36t`. | Merged (`96f8a53`) |

**DO-NOT-CHASE (from `ms-rcl58` negative payback proofs, `#31`):**
- **Removing OR early-promoting `W6-4` home-source containers (or normal remote containers):** Removing `sourceContainers` regressed `3x3-20k` **`894,240 -> 881,990` (`-12,250`)**, pre-RCL4 promotion (`d2-home`/`d2-sym`) loses `-17%` on opening extensions, and non-relayed remotes rot `0.70–1.14 e/t` (`>15,000t` payback on `5,000e` + `0.68 e/t` upkeep).
- **Global `carryPartsFor(dist + 2)` across unroaded remote hauls:** Blew spawn/extension capacity and regressed RCL6 (`56.1 -> 39.1 cp/t`) and RCL7 (`57.5 -> 35.6 cp/t`). Scope turnaround margin strictly to `roadHaul` (`MS-ROADHAUL-4`).

## Wave 6 Leads (start here next)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| W6-1 | **Hybrid `link + supplemental bridge haul` at RCL5–7** | **Merged** (`5625e52`). Scores hybrid core `spawn->ctrl` wire + supplemental bridge haul together; gates BOTH `to.linkFed` and `besideLink` strictly on active `from.kind === "spawn"` link ops (preserving buffer deposits for unfed & `source/relay->ctrl` links). `RCL5 300k r=20` `58.7->73.6 cp/t` (+25.4%), `RCL7 300k r=20` `69.8->82.3 cp/t` (+17.9%), `359/359` green, `3x3-20k=894,240` (0 diverged), `RCL5-8` exact match `57.10 cp/t`. *(Note: unlocks once `MS-LINK-3` builds `spawnLink` in `3x3`!)* | Merged (`5625e52`) |
| W6-2 | **Pre-storage bare-bank builder raid & scrap-load filler trips** | **Merged** (`6ce849c`). Fixed same-tick builder draw accounting in `runBuilding`, partial bare-bank filler departure (`minLoad` / `urgentSpawn >= 50e` / `carried >= need`) + `<50e` spawn detour skip while extensions need energy, `sacs[0].mouth` idle park (avoiding `path[0]` storage-ring congestion), and empty-bank `fill` `wait` classification. `ops-bare-bank` 0/7->9/9, `K01` `84.14 cp/t` (`65.97%`), 328/328 green, 3x3-20k **894,240** (`CP 741,285`, `rot 12.4/t`). | Merged (`6ce849c`) |
| W6-3 | **Hauler end-of-life tombstone strand (`50.8k` born on haulers)** | **Merged** (`1314292`). Exact `loadedTripTicks` retirement gated strictly to empty haulers inside `fromNode`'s pickup ring (`range <= 2`) plus part-loaded early departure. `ops-hauler-ttl` 8/8, `367/367` green, 3x3-20k **`905,444` (+11,204, `45.3/t`, new high!)**, rot `235,625` (`11.8/t`, -4.9% low), `159t` stall gone. | Merged (`1314292`) |
| W6-4 | **Home-source container decay (`40.8%` of 11-world rot; skip normal remotes)** | **Triaged by `ms-rcl58` (`#31`).** Home-source containers already exist at RCL4 (`sites.ts:95`) and sit `2000/2000` full because `roadHaul` at `d=14` has zero turnaround margin (`planner.ts:616`). Removing or pre-RCL4 promoting them is **DO-NOT-CHASE** (`-12,250` CP+B / `-17%` opening). Real seam tracked as **`MS-ROADHAUL-4`** above (`effDist + 1` strictly on `roadHaul`, `-4.8%` 3x3 rot). | Triaged -> `MS-ROADHAUL-4` |
| W6-5 | **RCL5 -> RCL8 Rung-Warp + 5,000t Steady-State Projection benchmark** | **Merged** (`61e57cd`). `npm run audit:rungs` runs 3,000t transition + 5,000t steady-state per rung from `test/fixtures/3x3-t20000.json`, tracks RCL8 CP via `sim.users[userId].gcl` (verified 15 CP/t cap), saves `3x3-rcl{5,6,7,8}.json`, and logs to `## 3x3-rcl5-8` via `profit-graph.js record-rungs`. Baseline (`b50083b`): eff `51.53` cp/t (`0->RCL8=326.5k`), sust `57.0/58.9/48.6/17.5`, avg rot `20.96/t`. Current (`7b661b2`): eff **`72.8` cp/t (`0->RCL8=237.0k`)**, sust **`60.0/60.7/79.7/137.3`**. | Merged (`61e57cd`) |
| W6-6 | **Size-budget simplification pass (`src/ops/planner.ts`, `src/ops/ops.ts`)** | **`ops.ts` merged (`1ef8e19`, `1,600 -> 1,446`, `-154` net, 0 diverged windows, 368/368 green).** `planner.ts` (`~2,165` lines) queued for part 2. | `ops.ts` merged; `planner.ts` queued |
| W6-7 | **`STRUCTURE_SPAWN` #2 (RCL7) & #3 (RCL8) placement & payback strategy** | **Merged** (`73bafed`). Reserves sac/core-safe `Spawn2`/`Spawn3` spots in `placement.ts`, offers `spawn: 15000` under `>=70%` saturation in `sites.ts`, passes unique spawn name in `kinds.ts:build.prepare`, preserves primary spawn in `nodes.ts`. 348/348 green. `3x3` RCL5-8 eff **`51.53->57.10 cp/t`** (`0->RCL8`: `326.5k->296.6k`), RCL7 harv `92.3->127.8` (`spawns=2`, cp `48.6->56.8`, rot `12.3->31.3`), RCL8 harv `93.2->161.6` (`rot=103.2/t`, `ext=40` stuck!). | Merged (`73bafed`) |
| W6-8 | **Repairer churn: road repair starts and stops at the same level** | `damagedRoads` (`src/ops/nodes.ts:619`) lists a road below 50% and drops it at 50%, so one repair tick clears it and it is back within about 2 decay steps; while a site stands the same happens at 30% (`urgentRepair`, `src/ops/planner.ts:1408`). A 500e repairer is bought again and again. **Suggested:** start at 50%, continue to about 95%. **Claim to write first:** over 15,000 ticks, repairer body energy does not exceed the energy put into roads. | Measured in FastSim, single draws, RCL4 home room: 2,500e of bodies for 326e repaired (roads from 52%), 4,000e for 607e (from 20%), 15,000 ticks each. The fix is not tried |
| W6-9 | **Remote roads are built but never repaired** | `remoteRoads` (`src/ops/sites.ts`) paves remote swamp; `damagedRoads` comes from the home room's `FIND_STRUCTURES` only (`src/ops/nodes.ts:253`). Options: let the W6-8 repairer travel, or 1 WORK + 1 MOVE on one hauler of the route (repairs while walking home loaded). | Verified in code and FastSim: remote roads 20% -> 2% over 9,000 ticks with two tiles gone, a repairer alive for 7,589 of them |
| W6-10 | **Road upkeep is charged once per hauler** | `scoreRoadHaul` (`src/ops/ops.ts`) puts the whole corridor's upkeep on each hauler and the planner multiplies by count. Three haulers on 100 tiles are charged 0.3 e/t for 0.1. Sibling of the 10x wear price fixed with `test/unit/road-haul-score.test.ts`, which has not been raced. | Verified in code; effect on runs unmeasured |
| W6-11 | **Empty haulers off the road** (owner idea 2026-12-25) | Empty CARRY weighs nothing, so an empty hauler with no WORK part walks at full speed on any ground, swamp included. Today `roadMoveOpts` (`src/ops/ops.ts:196`) leaves empty haulers on default pathing, which prefers roads and avoids swamp. Saves half the hauler wear (0.02-0.03 e/t a route) and perhaps jams and detours. A hauler with one WORK part needs 5 MOVE to do so on swamp; with fewer it should keep to the road there. | Speeds measured in FastSim (empty 5C5M and 5C1M: 1 tick a swamp tile; full 5C5M: 5; empty 1W5C4M: 2); jam and detour gain is a guess |
| W6-12 | **Remote miner that holds one hauler load** (owner discussion 2026-12-25) | 5W plus CARRY for one load of about 250-400, handed straight to the hauler, instead of a pile that loses 1 e/t at any size up to 1000. Promises about +0.7-0.8 e/t a reserved source, roughly neutral per spawn tick, for more haulers and so more CPU. Keep plain 5W1M where spawn time binds and the source is close. A burst miner is worth only about +0.1 e/t when haulers are on time: do not chase it for energy, only for CPU. Numbers: `docs/ROUTE_TABLE.md`. | Arithmetic only; not simulated or raced |
| W6-13 | **Road score uses the plain rate on swamp** | `scoreRoadHaul` (`src/ops/ops.ts`) charges upkeep and wear at 0.001 for every tile. A swamp road tile costs 0.005 e/t of age and 0.005 per part-step, so a swamp corridor is undercharged 5x. It needs the corridor's swamp share, not only `tileCount`. Same function as W6-10: take them together. | Rates measured in FastSim over 10,000 ticks (plain 0.001000, swamp 0.005000 per part-step); effect on choices unmeasured |
| W6-14 | **FastSim starts placed swamp roads at 5,000 hits, not 25,000** | `case "road"` in `test/sim/fastSim.js` sets `C.ROAD_HITS` whatever the ground, and ignores a `hits` given in the spec. They die after 10,000 idle ticks instead of 50,000. Roads on walls would need 750,000. Roads the bot builds itself are right (engine code). Fix before any long run that places swamp roads. | Verified: a swamp road row placed that way was gone by tick 10,000 |
| W6-15 | **Tunnels through walls: rare, but good where a thin wall forces a long detour** (owner 2026-12-25) | A wall road tile costs 45,000 to build and about 0.26 e/t to keep on a busy 25-tile route (0.15 age, 0.11 traffic). Rule of thumb for one source on energy alone: each wall tile must save about 11 tiles to cover upkeep, about 50 with the build spread over 50,000 ticks. Good case: one wall tile turns a 75-tile road into 25, which nets +1.2 e/t for one source and +2.5 for two, and frees about 8% of a spawn a source. Look for one or two wall tiles, a detour of 50 or more, several sources behind it, or a swampy detour. `src/ops/sites.ts` never offers a wall tile. **Suggested:** compare the walked distance with the distance through walls for each source, and offer a tunnel by `paybackTicks` only when the wall is 1-2 tiles. The gain adds up over the sources behind the wall: one tile that turns 125 tiles into 25 nets +2.9 e/t for one source and +12 for four, which one spawn could barely staff the long way (24% of a spawn each, against 7%). Price it as a shared tile (W6-16). Low priority until a real room shows the case. | Arithmetic only (`docs/ROUTE_TABLE.md`, 75 against 25 tiles); no room surveyed |
| W6-16 | **Price a road tile by every route that would use it** (owner 2026-12-25) | `roads` and `remoteRoads` (`src/ops/sites.ts`) make one offer per haul route, each with that route's saving alone, and `bestSite` compares the offers one by one. Two routes over the same tile never add up, so a shared trunk (or tunnel) looks worse than it is. Build and age are fixed costs; wear is the only cost per use, and a 400e round trip by an 8C4M hauler wears 0.024e on plain, 0.12e on swamp, 3.6e on a wall tile, under 1% of the load even there. **Suggested:** sum `gainEt` over all routes crossing a tile before `paybackTicks`, and let corridors bend to share tiles. **Claim to write first:** with two sources behind one stretch, the shared tiles are paved before either branch. | Per-route pricing verified in code; the gain is arithmetic, not raced |

### Phased Roadmap: New Buildings, Ops & Multi-Room Expansion

- **Trigger rule for new buildings/ops (`CLAUDE.md` op contract):** Add a new building strategy or op kind only when **(1)** existing ops hold `>90%` ledger parity (so new mechanics don't mask leaks) AND **(2)** the colony hits a hard Screeps physics ceiling (`1`-spawn `0.333 parts/t` cap, `15 cp/t` RCL8 controller cap, `GCL > ownedRooms`, or live NPC invaders).
- **Phase 1 (~2 swarm sessions — Single-Colony RCL1 → RCL8 Mastery):** Land `W6-1..W6-7` with the `5,000t` Rung-Warp RCL5→8 benchmark: unlock `Spawn2`/`Spawn3`, multi-spawn sac refilling, 4–6 link/teller/relay networks, and RCL8's `15 cp/t` cap transition (banking surplus / shedding marginal high-loss remotes). *(Optional live-server guard for `W8S26`: 1 home `STRUCTURE_TOWER` + minimal invader fire.)* Finish single-colony RCL1→8 before expanding because `src/ops/main.ts:60-66` runs every owned room through the same single-colony planner once `Spawn1` stands.
- **Phase 2 (Next 2–5 swarm sessions — Multi-Room Expansion, GCL 2+):** Unlocks around `~1M` cumulative CP (mid-RCL6); `src/ops/main.ts:65` already tolerates a spawnless claimed room:
  1. *Colony scoring + `claim` op (`src/ops/kinds.ts`):* dispatch `1 CLAIM` when `GCL > ownedRooms` and mother room is RCL5+ stable.
  2. *Spawnless-room `bootstrap` + empire remote de-confliction:* mother room funds pioneer `work`/`build` into the claimed room only until `Spawn1` (`15,000e`) stands (then `main.ts` takes over natively), with shared remote assignment so adjacent owned rooms don't contest border remotes.
  3. *`STRUCTURE_TERMINAL` (RCL6+) + `terminalSend` op:* `RoomPlacement.terminal` is already reserved on the teller diamond (`src/ops/placement.ts:36`); lets RCL8 capped rooms beam surplus energy into RCL6+ sister rooms.
  4. *Expansion telescope:* `4x4`/`5x5` multi-colony FastSim world with `GCL` progression enabled, grading **Total Empire CP/t + Colony Count**.

## Isolated (start here)

| Id | Gap | Cause | How sure |
|---|---|---|---|
| B01 | Plan asks for a 6th container at RCL3, which allows 5. `createConstructionSite` returns -14 every tick and the job stays, with a promise and 3 wanted builders | `bestSite` / `planBuild` do not check the level's structure limit; `prepare` ignores the return code | Verified in the run. **Fixed** (master, gym merge): late 4.4 -> 33.8 CP+construction a tick |
| Q01 | An unaffordable zero-staffed sink blocks every other sink | The "one of each sink" rule offers only the zero-staffed ones | Verified in code and test. **Kept red (owner call):** skipping the dear builder starves late building (L01 33.8 -> 14.2), so waiting wins; the gym's goal may be wrong |
| Q02 | Waiting to afford a reserver blocks an affordable upgrader | `reserve` is in the wait list | Verified; whether to wait is a design call. **Fixed** |
| Q03 | Living haulers smaller than a new design count as none | 75% carry filter, same shape as the upgrader bug already fixed | Verified in test; effect on runs unmeasured. **Fixed** |
| Q04 | Same for miners | 75% work filter | Same. **Fixed** |
| Q05 | A bridge hauler is bought while the living one stands empty | `needMoreBridge` reads planned inflow, not what is there | Test verified; link to the 76% idle reading is a guess. **Fixed** |
| B02 | About 13,700 energy piles up beside the spawn in the slump | Unknown. Suspect the bridge haulers are bought too late | Not investigated |
| B03 | About 9,600 stays piled at the controller | Partly B01 (phantom builders take energy out of the upgrade plan) | Guess |
| B04 | The slump: 7.6 CP + construction a tick over ticks 7801-8801, against 25 | Likely the sum of B01-B03 | Guess |
| B05 | With the first chain alive at RCL2, the first extension stands ~780 ticks after placement against the 270 its build op promises (`opening.test.ts`) | The planned build rate is the steady-state residual; while the spawn still buys the second chain, upgraders and a bridge, the builders share a trickle | Measured in the small room. **Fixed**: upgraders and bridges wait for what builders leave while a site stands (502 ticks) |
| B06 | A builder at that extension gains 42% of the progress promised it over 600 ticks, waiting empty two thirds of the time | As B05: it draws only what the spawn cannot spend, split with the other builders, bridges and upgraders | Measured (master 40%). **Fixed** with B05 |
| B07 | A room stops dead with its crew alive: the only hauler serves a source nobody mines, and the spawn waits for a 550 miner it can never pay for, since undelivered it refills to 300 only (`stall.test.ts`) | The plan drops the hauler's old haul op (its source is no longer first), and `assignCreeps` gives it the first haul by priority, whether or not that source has a miner. `hasLiveHaul` counts any creep with a haul job as feeding the spawn, so the survival heartbeat stays silent | Verified in the test; with the unmined source removed it passes. Shrunk from real room W3N5 (shard3) at RCL4, stuck from tick 503 to about 1,800. The planners of `5f80fb3` and `85d9e88` fail it too. **Fixed**: a hauler goes first where energy waits, and the heartbeat counts only a haul whose source is mined |
| B08 | After the first extension stands in that small room (`opening.test.ts`), more upgrade WORK lives than the plan's upgrade target: master t1143, 11 WORK against a target of 0 (headcount 5 against 0). Restated in WORK: a design that grows leaves smaller upgraders alive, so headcount over target is not waste | Two causes. (1) `upgradeStaff` rounded living WORK down: four 2W upgraders against a 3x3W design counted as two, and rule `expand` bought a fifth (t1118, 11 of 9 WORK). (2) `planBuild` took a full design crew's draw out of the residual while the living builders were the smaller older design, so the upgrade target fell to 1 (t851) and then the upgrade op vanished (t1142-1387) with five upgraders alive, idle, and the controller frozen. Every other upgrader order was within target when placed | Verified. **Fixed**: round to the nearest body; price a build op's draw at its counted crew (`ops-build-draw.test.ts`). Controller at t1500 in that room 3202 -> 4766; gym: S21 red -> green, S01 26.18 -> 26.23, O01 and L01 unchanged |
| B09 | In the Rung 5i 13-world audit on `fb6a674`, `rcl7:3src-haul` regressed sharply to CP 34.1% (`10.24 cp/t`), unmined 29.2%, spawning 25.8%, build 11.2% (`b230953` was CP 69.1%, unmined 1.5%, spawning 18.4%, build 7.5%). The three link RCL7 worlds remain healthy (CP 76.9%-80.7%, unmined 0.1%-0.5%, spawning 16.5%-18.7%, decay 0.4%-0.8%) | `sites.ts` (`relayLegs`) priced home-room hauls as remote relay candidates even though `planner.ts` only relays cross-room hauls; once `b01ce52` (`spotHeld`) kept `haul:src4->ctrl` alive after `src4`'s link stood (`41,34`) until the old 0-CARRY miner died, `relayLegs` placed two more links (`43,35`, `42,35`) around `src4`, exhausting RCL7's 4-link cap and blocking `runSourceMining`'s range-1 tile search (`ops.ts`, which only checked terrain walls) so the replacement 5W1C1M miner stood at `(43,34)` forever | Verified (`ops-contract.test.ts`, `ops-relay-link.test.ts`). **Fixed**: `relayLegs` offers relays only for cross-room hauls, `computeBestRelaySpot` clears node link-attachment radii (`3` spawn/ctrl, `2` home sources), and `runSourceMining` skips obstacle structures/sites. `rcl7:3src-haul`: CP `34.1% -> 67.4%` (`20.23 cp/t`; steady `[2000,3000]` `70.3%`), unmined `29.2% -> 0.1%`, build `11.2% -> 7.4%`; 13-world steady aggregate CP `67.88% -> 76.20%` |

B01 is the best first pick: it is verified, and it distorts both the promise
and the upgrader target. B02 and B03 may turn green once it is fixed.

## Stock (`stock.test.ts`, `npm run gym:stock`)

Storage is unfinished work (owner 2026-12-25): a crew is sized to spend the
bank, or 80% of it, in one creep life. `test/sim/strip.js` holds two 1x10
strips, ten rooms for upgrading and ten for building. The rooms that meet the
mark are guards in `test/world/ops-stock.test.ts`; these do not yet:

| Id | Room | Spent in 2,000 ticks | Seen |
|---|---|---|---|
| K01 | RCL4, 300k | 64% (was 38%, 54% after filler-idle) | **Planner fixed** (`fix/k01-ratchet`, guarded in `ops-stock.test.ts` at >=62%, >=75 cp/t, >=80% CP yield): three planner bugs — `assignCreeps` orphaned living bridge haulers on `haul<->roadHaul` flips, bridge mode selection ignored shared `spareSpawn` (picking 7x13C13M `haul` over 6x16C8M `roadHaul` and capping upgraders at 12), and bridge `bought` divided flow-capped `outputEt/count` instead of `haulRate`. Now 64.3% spent, 82.2 cp/t, 85.3% CP/drained, 93% spawn busy through ramp-up. Kept red at 80% in `stock.test.ts` for owner ruling (80% exceeds 1-spawn reach; remaining ~6pp to ~70% ceiling is single-container crowding + `ops.ts:takeEnergyAt` pulling 12W1C1M upgraders off a full container toward ground piles) |

K01's bar sits above one spawn's reach. The planned crew (15 x 12W1C1M parked,
6 x 16C8M roadHaul bridge) hits ~93% spawn utilization through the t1-1070
ramp-up and drains 64.3% (193k, 82.2 cp/t, 85.3% CP/drained) over 2,000 ticks;
a 1-spawn back-of-the-envelope upper bound ignoring 72t upgrader walk time and
single-container crowding is ~70% (~211k). The 80% claim stays in `stock.test.ts`
for owner ruling.

K02 (now 85%) walked 1-CARRY upgraders because the bridge was only scored 4+
tiles from the spawn, and a bridge 3 tiles long hauled in a loop: the controller
container sat within 4 of the spawn, so it was the spawn's store too. K03 (now
84%) bought builders for a controller link the strip deleted every tick; the
upgrade strip now lets the bot's own sites stand.

Next gym: late in the 3x3 the spawn stands idle 28% of the time with a stocked
bank, waiting for one filler to refill the extensions. (**Fixed**: `Filler-idle`, `PLANNER-MS12` `42dec26`, `FILLER-PINGPONG` `d1b1637`; see `W6-2` for remaining pre-storage bare-bank raid.)

## Window claims (`claims.ts`)

57 narrow measures over three stretches: `O` opening (ticks 0-2000), `S` slump
(7801-8801), `L` late (13201-15201). 42 were red when written; the green ones
are guards. Many share a cause, so two workers may collide:

| Theme | Ids | Likely root |
|---|---|---|
| Building promised, not done | S17, L17, S18, L18 | B01 |
| Energy rotting | S03-S05, L03, L04, L06 | B02, B03 |
| Upgrading short | S14-S16, L16 | B01, B02 |
| Mining and hauling short | O04, O05, S08, S10, S11, L08, L09, L11, L13 | replacement timing; Q03, Q04 |
| Spawn and reserve | S21-S23, L21-L23 | Q01, Q02 |
| Slow opening | O01-O03, O06-O09 | O01, O02 fixed (opening gates); B05-B08 fixed; O04-O07 fixed by booking an op at the crew on station (owner: a repeating op is promised its full rate while covered; a cover gap is the spawn op's miss). Cover guard landed (green); bridge promise fixed (supply-capped, accounting). **Agent working O08** (opening builder time lost 0.58) (Opus orchestrator). Chain-first hiring and the reserver chain turned S08, S21, S22, S23 red (measured on master without the B05 fix). Note for the decay lane: L04 went 1.18 -> 2.08 after the reserver gate merged with the opening gates |

## Rung 5i 13-world audit re-check (`eb7911c` -> `b230953` -> `fb6a674`)

Measured with `b230953:scripts/audit-all.js` (plus `repro-relay-tiebreak.js` and `repro-remote-miner-stall.js`). All 13 worlds ran with `Res=0`, `Err=0`.

| Item | `eb7911c` | `b230953` | `fb6a674` | Status |
|---|---|---|---|---|
| Relay tie-break (`planner.ts`) | `link@(2,2)` | `link@(2,12)` | `link@(2,12)`, `offY=0 chebFromIdeal=0` | **Resolved** |
| Remote miner stall (`W2N1`) | `stuckHome`, `0.00/10.00` | `stuckHome=0` | `stuckHome=0` (`bare`: 1540e, `cont`: 1324e; `cont` still logs `maxJam=100` while parked at `W2N1(43,10)` with `arr=true`) | **Resolved** |
| `rcl7:3src-links` pile decay | 7.6% (6,836e) | 1.0% (919e) | 0.5% (steady agg 0.58% / 2,097e; all 4 RCL7 worlds 0.4%-0.8%) | **Resolved** |
| `rcl7:3src-haul` spawn jump | Spn 27.1% | Spn 18.4%, Unm 1.5%, Bld 7.5%, CP 69.1% | Spn 25.8%, Unm 29.2%, Bld 11.2%, CP 34.1% | **Fixed** (`fix/b09-3src-haul`: CP 67.4% / `20.23 cp/t`, Unm 0.1%, Spn 21.0%, Bld 7.4%; see **B09**) |
| Cold creep spawning (agg, 450k pot) | 29.22% (131,500e) | 27.93% (125,700e) | 23.36% (105,100e) | **Improved -5.86pp** (worst: `W21N9` 31.4%, `three-chamber` 29.6%, `swamp-barrier` 29.2%) |
| Cold unmined source gap (agg) | 26.51% (119,314e) | 30.32% (136,454e) | 28.21% (126,966e) | **Open** (worst: `W1N6` 51.6%, `swamp-barrier` 38.8%, `three-chamber` 30.6%, `4src-open` 29.9%) |
| Cold ground pile decay (agg) | 10.96% (49,324e) | 11.58% (52,115e) | 13.48% (60,658e) | **Worse +2.52pp** (worst: `three-chamber` 16.5%, `4src-open` 16.2%, `two-source` 15.8%, `W12N42` 15.8%) |

Cold productive note: CP alone fell `22.39% -> 18.04% -> 15.16%`, while build capex rose to `20.02%` (90,070e) on `fb6a674`; combined CP + Build rose from `31.07%` (`b230953`) to `35.18%` (158,308e).


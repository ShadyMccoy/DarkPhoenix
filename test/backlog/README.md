# Backlog: failing tests to farm out

Every test here is red on purpose. Take one, make it pass, leave the normal
suites green, and check the long run (`npm run audit:3x3`; 520,510 CP + construction when written; 883,185–890,464 CP + construction, RCL5 @ t=17,000, 12.48 e/t pile decay after Wave 5 at `a89c4fd`; 1,802,632 productive / 469,175 pile decay on `decay-11w-12k`).

    npm run test:backlog -- -g Q01

Goals are proposals, not agreed acceptance criteria. All runs are single
deterministic draws, and small changes can swing a 3x3 window a lot.

## Runtime, Harness & Swarm Hygiene Leads (`PERF-1..PERF-7`, 2026-12-26)

Full surface-locked worker briefs, wave order, and `9224c64` V8/runtime baselines live in [`docs/PERF_SWARM_PLAN.md`](../../docs/PERF_SWARM_PLAN.md). Wave 1 (`PERF-1..PERF-4`) is 100% file-disjoint for parallel `/swarm` or `/teamwork` execution; Wave 2 (`PERF-5..PERF-7`) runs after Wave 1 merges to local `master` (one commit per workstream).

| Id | Wave | Surface Lock | Lead & Measured Impact (`9224c64`, 4-vCPU VM) | Status |
|---|---|---|---|---|
| PERF-1 | Wave 1 | `src/ops/nodes.ts`, `src/ops/paths.ts`, `src/ops/main.ts` | **Steady-state `measureRoad`/`countLineRoads` (46.7% of 3×3/RCL5–8) + tick-1 `walkPath` (10.5s) + `O(R²)` 10-room strips (15.4×):** cache static exit/terrain geometry, gate road rescans to planning cadence, short-circuit unreachable `walkPath` + reuse scratch buffers, hoist shared per-tick room scans. | Ready |
| PERF-2 | Wave 1 | `src/ops/labSite.ts`, `src/ops/sacs.ts`, `src/ops/placement.ts` | **`planLabSite` (~4.5s/open RCL6+ room) + tick-1 `planSacs` (~1.0s/room):** tighten `planLabSite` branch-and-bound + anchor order (<50ms/room); sort `planSacs` tiles by ascending `dist[m]` with flat arrays (cuts unit layout tests 3.8s → ~1s & tick-1 scenarios 5–10×). | Ready |
| PERF-3 | Wave 1 | `test/sim/{fastSim,runLog}.js`, `opsWorld.ts`, `test/mocha*.opts`, `package.json`, `scripts/run-world-tests.js`, `test/unit/ops-scenarios.test.ts`, `scripts/scenario-kit/`, `ops-spawn-throughput`, `ops-two-rooms` | **Test & sim harness bloat (`test:fast` 55.8s, 56-file `test/world` 31.6 CPU-min / >10m 3-sharded):** hoist `creeps/tick.js` `require()` (5.6% sim), lazy `audit.bufEnd`, single-pass `runLog`; `transpile-only` Mocha, `build:ops:fast`, memoized `opsBot`; decouple `ops-scenarios.test.ts` from `test:fast` & fix `makeTrafficRoom` walls + batched creep name collisions; add tiered LPT `scripts/run-world-tests.js`; fix `ops-spawn-throughput` (51 scans/tick → 1) & `ops-two-rooms` duplicate sim. | Ready |
| PERF-4 | Wave 1 | `scripts/audit-rungs.js`, `scripts/drill-3x3.js`, `scripts/probe-*.js`, `docs/SWARM.md`, `INVESTIGATE.md`, `CLAUDE.md` | **Swarm script bugs & doc drift:** stop `audit-rungs.js` from loading stale `3x3-rcl5.json` or dirtying git-tracked fixtures (write `records/rungs-<sha>-rcl*.json`, add `--from`); fix Windows scratchpad paths & `o.store.energy` in drill/probe scripts; sync `SWARM.md` (56-file LPT tiers, 4-vCPU worker cap), `INVESTIGATE.md`, `CLAUDE.md`. | Ready |
| PERF-5 | Wave 2 | `src/**/*.ts` (formatting/lint only) | **Restore green Stage 1 `npm run lint`:** clear 111 ESLint errors on `master` after Wave 1 merges, with zero behavioral change. | Blocked by Wave 1 |
| PERF-6 | Wave 2 | `test/world/ops-rcl78-routing.test.ts` + root-cause seam | **Triage & fix `ops-rcl78-routing.test.ts` failure on `master`:** isolate which non-`MS-RCL78-1` assertion fails and fix at the plan/primitive seam (or flag for owner ruling). | Blocked by Wave 1 |
| PERF-7 | Wave 2 | Read-only (`evaluator`) | **Final gate & before/after scorecard:** run `typecheck`, `lint`, `test:fast`, `test:scenarios`, full 56-file LPT `test/world` (0 fails), and `audit:3x3` / RCL5–8 spot-check vs `9224c64` baseline. | Blocked by PERF-5..6 |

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
| MS-LINK-3 | **Unbuilt core `spawnLink` (`gainEt: 0.3`) & `relay(47,10)` `r=24` bandwidth over-subscription (`51%` of RCL7 rot)** | (a) **Merged (`33e3496`).** Re-opened `w7-core-link-site.patch` v2 post-`MS-RCL78-1`: prices `spawnLink` from replaced bridge + linked home source hauls (`if (!src.link) continue;`) minus teller upkeep. `core-link-site` 5/5, `ops-relay-link` 2/2 (`0.6751`), `test:fast` 134/134, `test/world` 250/250. **3x3-20k `921,584` (`+0`, 0/200 diverged); RCL5-8 eff `69.18->78.82` (+9.64, `0->RCL8=220.4k`), RCL7 `73.95->91.46` (+23.7%), avg rot `15.11->12.63/t`!** (b) **Merged (`7b661b2`)**: locks each relay link to one destination and caps redirected flow at `0.8 * (800/r)` (`ops-rcl78-routing` 3/3). *(Do NOT gate `ops.ts:700` `depositLink` on `free > 0`: drops rot on unstaffed border tile.)* | (a) Merged (`33e3496`); (b) Merged (`7b661b2`) |
| MS-ROADHAUL-4 | **Zero-margin `roadHaul` sizing overflows existing home containers (`-4.8%` 3x3 rot)** | **Merged** (`96f8a53`). Scoped `sizeDist = effDist + 1` in `scoreEnergyLegs` (`planner.ts:596-642`) to roaded home sources with a container or `bufferedEnergy >= 200` (both `hBody` and `rBody`, keeping `effDist` in scorers/contract). `ops-roadhaul-container-drain` (`1800->10`, `maxGround=0`), `368/368` green, 3x3-20k **`907,702` (`45.4/t`, new high!)**, rot `231,739` (`11.6/t` low), worst post-opening wait `36t`. | Merged (`96f8a53`) |

**DO-NOT-CHASE (from `ms-rcl58` negative payback proofs, `#31`):**
- **Removing OR early-promoting `W6-4` home-source containers (or normal remote containers):** Removing `sourceContainers` regressed `3x3-20k` **`894,240 -> 881,990` (`-12,250`)**, pre-RCL4 promotion (`d2-home`/`d2-sym`) loses `-17%` on opening extensions, and non-relayed remotes rot `0.70–1.14 e/t` (`>15,000t` payback on `5,000e` + `0.68 e/t` upkeep).
- **Global `carryPartsFor(dist + 2)` across unroaded remote hauls:** Blew spawn/extension capacity and regressed RCL6 (`56.1 -> 39.1 cp/t`) and RCL7 (`57.5 -> 35.6 cp/t`). Scope turnaround margin strictly to `roadHaul` (`MS-ROADHAUL-4`).

## Wave 8 Leads (from `ms-burst` Mad Scientist burst, `#12`)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| MS-STORE-DIST | **`edge.dist` uses `source->spawn` instead of `roadGoal(a)->roadGoal(b)` (`~2.2 e/t` RCL4–5 rot)** | **Merged (`bccca6d`).** Scoped to `planner.ts` `scoreEnergyLegs`: adds standing `container->storage` Chebyshev excess over `source->spawn` and drops `edge.roaded` gate on `bufferedSource` strictly when a home source has a standing container. `ops-store-haul-dist` `4/4` (`0019` `2000->726`, `0016` `2000->40`, `0017` `1089->233`, `maxGround=0`), `ops-haul-distance` `10/10`, `ops-stock` `13/13`, `test:fast` `140/140`, `test/world` `266/266` (`406/406`). Stage 2 eval queued. | Merged (`bccca6d`) |
| MS-W612-FAR | **`5W+6C+1M` carrying remote miner (strictly `spawns>=2` & `d>=25` ONLY)** | **Parked at Strike 2 (`docs/attempts/ms-w612-far.patch`, `26aec93`).** Strong steady wins (`d=25` `+0.85 e/t`, rot `-87%`; `d=40` `+0.77 e/t`, rot `-85%`; steady `MS-RCL8-2` `[1000,2000]` `bankEt 40.98->47.20`, `remRotEt 5.63->0.36`; `test:fast` `146/146`, `test/world` `273/274`), but `ops-rcl78-routing:263` (`[400,1000]` cold start) hit `cpEt=11.03 < 12.0` because `upgrade_1` spawned before remote miners so cold-start guard passed immediately. Re-open with a steady-state/banked-energy gate (or confirm `MS-RCL8-2` warmup window + RCL7–8 `audit-rungs`). | Parked (`ms-w612-far.patch`) |
| MS-REPAIR-WAIT | **`runRepair` bare-bank stall (`ops.ts:1001-1008`, low `3x3` impact)** | `takeEnergyAt(creep, supplyNode, 50)` has no reserve/priority over fillers/builders/upgraders and parks `r1@(25,24) e=0` for 15+ ticks when `stores<50` (with `pile=30`, repairs immediately). Only ran once in `3x3-fbeac9e.jsonl` (`t=19419..19501`, `took=100, put=16`). | Verified (repro'd; low impact) |

**DO-NOT-CHASE (from `ms-burst` negative payback proofs, `#12`):**
- **`W6-12` at `d <= 15` or `spawns === 1` / RCL1–6:** At `d=15`, `5W8C1M` wins only `+0.29 e/t` while cutting `n/sp` `212->146 (-31%)` (`spP 4.0%->6.0%`); `rung-5/6-fbeac9e.json` is already `80.4%–83.6%` spawn-busy (`cpSust 60.44->59.88` on 1 spawn).
- **`W6-15` (wall tunnels) for `3x3` / near-term:** `3x3` has `0` interior walls & `0` swamp across all 9 rooms (`wall=4` corners only). Payback on 1 wall tile (`45k` + `0.15` age + `0.09/src` wear) vs plain-road detour is negative at `1src/10t`, `112k t` (`1src/25t`), `33k t` (`1src/50t`), clearing `<10k t` only at `4src/50t` (`8.2k t`), `2src/100t` (`3.8k t`), or unroaded swamp (`1src/100t`: `5.8k t`).
- **Pre-link `W1N1 controller` rot (`63.7k`, 28.8% of 20k):** Already collapsed `3.17->0.06->0.00->0.01 e/t` at `t=19001` once `links>=1` built (covered by `MS-LINK-3a` `33e3496`).


## Wave 6 Leads (start here next)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| W6-1 | **Hybrid `link + supplemental bridge haul` at RCL5–7** | **Merged** (`5625e52`). Scores hybrid core `spawn->ctrl` wire + supplemental bridge haul together; gates BOTH `to.linkFed` and `besideLink` strictly on active `from.kind === "spawn"` link ops (preserving buffer deposits for unfed & `source/relay->ctrl` links). `RCL5 300k r=20` `58.7->73.6 cp/t` (+25.4%), `RCL7 300k r=20` `69.8->82.3 cp/t` (+17.9%), `359/359` green, `3x3-20k=894,240` (0 diverged), `RCL5-8` exact match `57.10 cp/t`. *(Note: unlocks once `MS-LINK-3` builds `spawnLink` in `3x3`!)* | Merged (`5625e52`) |
| W6-2 | **Pre-storage bare-bank builder raid & scrap-load filler trips** | **Merged** (`6ce849c`). Fixed same-tick builder draw accounting in `runBuilding`, partial bare-bank filler departure (`minLoad` / `urgentSpawn >= 50e` / `carried >= need`) + `<50e` spawn detour skip while extensions need energy, `sacs[0].mouth` idle park (avoiding `path[0]` storage-ring congestion), and empty-bank `fill` `wait` classification. `ops-bare-bank` 0/7->9/9, `K01` `84.14 cp/t` (`65.97%`), 328/328 green, 3x3-20k **894,240** (`CP 741,285`, `rot 12.4/t`). | Merged (`6ce849c`) |
| W6-3 | **Hauler end-of-life tombstone strand (`50.8k` born on haulers)** | **Merged** (`1314292`). Exact `loadedTripTicks` retirement gated strictly to empty haulers inside `fromNode`'s pickup ring (`range <= 2`) plus part-loaded early departure. `ops-hauler-ttl` 8/8, `367/367` green, 3x3-20k **`905,444` (+11,204, `45.3/t`, new high!)**, rot `235,625` (`11.8/t`, -4.9% low), `159t` stall gone. | Merged (`1314292`) |
| W6-4 | **Home-source container decay (`40.8%` of 11-world rot; skip normal remotes)** | **Triaged by `ms-rcl58` (`#31`).** Home-source containers already exist at RCL4 (`sites.ts:95`) and sit `2000/2000` full because `roadHaul` at `d=14` has zero turnaround margin (`planner.ts:616`). Removing or pre-RCL4 promoting them is **DO-NOT-CHASE** (`-12,250` CP+B / `-17%` opening). Real seam tracked as **`MS-ROADHAUL-4`** above (`effDist + 1` strictly on `roadHaul`, `-4.8%` 3x3 rot). | Triaged -> `MS-ROADHAUL-4` |
| W6-5 | **RCL5 -> RCL8 Rung-Warp + 5,000t Steady-State Projection benchmark** | **Merged** (`61e57cd`). `npm run audit:rungs` runs 3,000t transition + 5,000t steady-state per rung from `test/fixtures/3x3-t20000.json`, tracks RCL8 CP via `sim.users[userId].gcl` (verified 15 CP/t cap), saves `3x3-rcl{5,6,7,8}.json`, and logs to `## 3x3-rcl5-8` via `profit-graph.js record-rungs`. Baseline (`b50083b`): eff `51.53` cp/t (`0->RCL8=326.5k`), sust `57.0/58.9/48.6/17.5`, avg rot `20.96/t`. Current (`7b661b2`): eff **`72.8` cp/t (`0->RCL8=237.0k`)**, sust **`60.0/60.7/79.7/137.3`**. | Merged (`61e57cd`) |
| W6-6 | **Size-budget simplification pass (`src/ops/planner.ts`, `src/ops/ops.ts`)** | **Merged (`ops.ts` `1ef8e19` `1,600->1,446`, `-154`; `planner.ts` `70c1192` `2,175->2,028`, `-147`, `dist 108.0->104.6kb`, `1,600t` byte-identical `objHash`, `390/390` green).** Stage 2 eval queued. | Merged (`1ef8e19`, `70c1192`) |
| W6-7 | **`STRUCTURE_SPAWN` #2 (RCL7) & #3 (RCL8) placement & payback strategy** | **Merged** (`73bafed`). Reserves sac/core-safe `Spawn2`/`Spawn3` spots in `placement.ts`, offers `spawn: 15000` under `>=70%` saturation in `sites.ts`, passes unique spawn name in `kinds.ts:build.prepare`, preserves primary spawn in `nodes.ts`. 348/348 green. `3x3` RCL5-8 eff **`51.53->57.10 cp/t`** (`0->RCL8`: `326.5k->296.6k`), RCL7 harv `92.3->127.8` (`spawns=2`, cp `48.6->56.8`, rot `12.3->31.3`), RCL8 harv `93.2->161.6` (`rot=103.2/t`, `ext=40` stuck!). | Merged (`73bafed`) |
| W6-8 | **Repairer churn: road repair starts and stops at the same level** | **Merged (`39e0a1f`).** Stateless 50%->95% hysteresis in `nodes.ts` (`repairCeiling`) + `planner.ts` (`urgentRepair` `<50%` while active, `pickSpawn` filters unneeded `repair` when no road `<50%`). `ops-repair` 6/6; 15k `52%`: bodies `3000e->1500e` (-50%), repaired `232e->556e`; 15k `20%`: bodies `2500e->2000e`, repaired `390e->925e`. *(Note: single 500e repairer body still exceeds ~192e damage of 1 hot tile beside Spawn1; bonus seam: `repair_14322` sat empty at `(25,24)` for 600+ ticks while `(26,24)` decayed `48%->26%`.)* Stage 2 eval queued. | Merged (`39e0a1f`) |
| W6-9 | **Remote roads are built but never repaired** | **Merged (`37d0f65`).** Reuses `roomStructures` in `nodes.ts` to scan visible `remoteRooms` under W6-8 `repairCeiling`, and switches `runRepair` (`ops.ts`) to cross-room `moveToward` on both outbound and empty-return legs (fixing same-`(x,y)` cross-room freeze). `ops-remote-repair` `4/4`, `ops-repair` `6/6`, `test:fast` `134/134`, `test/world` `266/266` (`400/400`). *(Follow-up: `planner.ts` `rDist` still uses Chebyshev `(x,y)` diff without room offset.)* Stage 2 eval queued. | Merged (`37d0f65`) |
| W6-10 | **Road upkeep is charged once per hauler** | **Merged (`9fcb11f`).** `scoreRoadHaul` (`ops.ts`) now splits corridor age upkeep by `upkeepCount` across `planner.ts`/`offers.ts`/`kinds.ts`, preserving `upkeepCount = 1` default. `road-haul-score` `8/8`, `test:fast` `145/145`, `test/world` `270/270` (`415/415`). `3x3-20k` `935,689` (`0/200` diverged), `RCL5-8` `eff=80.65` (`+0`). | Merged (`9fcb11f`) |
| W6-11 | **Empty haulers off the road** (owner idea 2026-12-25) | **Merged (`6f1abf6`).** `roadMoveOpts` returns `{ reusePath, ignoreRoads: true, plainCost: 2, swampCost: 2 }` when `used===0 && move>0 && work*5<=move` (preserving `traffic.ts` `2:1` cost ratio) and forwards through `runHauling`/`takeEnergyAt`. Empty `8C4M` swamp shortcut: `29t->15t` (-48%), road `29->2` (-93%), `fat 0`; `ops-empty-hauler-offroad` 6/6, `test:fast` 129/129, `test/world` 256/256. Batched in `44a7be9` (`935k`, `eff=81.56`). | Merged (`6f1abf6`) |
| W6-12 | **Remote miner that holds one hauler load** (owner discussion 2026-12-25) | See **`MS-W612-FAR`** above (parked at Strike 2 in `docs/attempts/ms-w612-far.patch`: steady `+0.77..+0.85 e/t` & `remRotEt -93.6%` at `d>=25, spawns>=2`, cold-start `MS-RCL8-2` `11.03 < 12.0`). DO-NOT-CHASE at `d<=15` or `spawns=1`. | Parked -> `MS-W612-FAR` |
| W6-13 | **Road score uses the plain rate on swamp** | **Merged (`9fcb11f`).** `measureRoad` (`nodes.ts`) counts `swampTiles` on home and cross-room corridors, propagating via `NodeEdge` (`types.ts`) and `Inputs.roadHaul` (`contract.ts`) into `scoreRoadHaul` (`ops.ts`), scaling swamp road decay upkeep and per-part wear by `5x`. `road-haul-score` `8/8`, `test:fast` `145/145`, `test/world` `270/270` (`415/415`). `3x3-20k` `935,689` (`0/200` diverged; `3x3` has 0 swamp), `RCL5-8` `eff=80.65` (`+0`). | Merged (`9fcb11f`) |
| W6-14 | **FastSim starts placed swamp roads at 5,000 hits, not 25,000** | **Merged (`02f271e`).** Terrain-scales `hitsMax` (`5k` plain, `25k` swamp, `750k` wall) and honors `spec.hits`/`spec.hitsMax` overrides in `test/sim/fastSim.js` `makeRoomObject`. `fastsim-physics` 6/6, `test:fast` 129/129, `test/world` 253/253. | Merged (`02f271e`) |
| W6-15 | **Tunnels through walls: rare, but good where a thin wall forces a long detour** (owner 2026-12-25) | A wall road tile costs 45,000 to build and about 0.26 e/t to keep on a busy 25-tile route (0.15 age, 0.11 traffic). Rule of thumb for one source on energy alone: each wall tile must save about 11 tiles to cover upkeep, about 50 with the build spread over 50,000 ticks. Good case: one wall tile turns a 75-tile road into 25, which nets +1.2 e/t for one source and +2.5 for two, and frees about 8% of a spawn a source. Look for one or two wall tiles, a detour of 50 or more, several sources behind it, or a swampy detour. `src/ops/sites.ts` never offers a wall tile. **Suggested:** compare the walked distance with the distance through walls for each source, and offer a tunnel by `paybackTicks` only when the wall is 1-2 tiles. The gain adds up over the sources behind the wall: one tile that turns 125 tiles into 25 nets +2.9 e/t for one source and +12 for four, which one spawn could barely staff the long way (24% of a spawn each, against 7%). Price it as a shared tile (W6-16). Low priority until a real room shows the case. | Arithmetic only (`docs/ROUTE_TABLE.md`, 75 against 25 tiles); no room surveyed |
| W6-16 | **Price a road tile by every route that would use it** (owner 2026-12-25) | **Merged (`44a7be9`).** Aggregates shared `STRUCTURE_ROAD` tile `gainEt` via `opHaulCost` (avoiding transition double-counting), `addRoadOffer` inside `roads`/`remoteRoads`, and `roadsById` in `bestSite`. `shared-road-pricing` `6/6`, `test:fast` `140/140`, `test/world` `253/253`. Batched in `44a7be9` (`935k`, `eff=81.56`). | Merged (`44a7be9`) |
| W6-17 | **Relay link sends small shots and its haulers stand full** (do before W6-18) | At RCL5 with `SPAWN_HEADROOM` at 1.0, the relay at `(47,10)` sent about 280e a shot (526e at today's 0.85) of a possible 800, and pays the same 24-tick cooldown whatever it sends. The controller link stayed 560e full on average, and `runLink` (`src/ops/ops.ts:1042`) does not send while the controller link has under 400 free. The two relay haulers (13C13M each, about 10% of the 500 parts one spawn keeps alive) were jammed about 95% of the last ledger window, and pile rot, nearly all remote, went from 7.4 to 15.6 e/t. **Suspects, not separated:** (a) `takeEnergyAt` (`ops.ts:255`) lets upgraders take any controller pile of 1e or more before the link, so the link stays full; (b) too few upgraders for the energy arriving; (c) relay routing should fall back to `haul->ctrl` when the link backs up. **Claim to write first:** with two remote sources on one relay, mean shot is at least 600e and relay haulers are jammed under 20% of ticks. See MS-LINK-3b for the flow cap already in place. | Symptom measured (RCL5 fixture, one draw); cause not isolated |
| W6-18 | **The planner budgets only 85% of spawn time** (after W6-17) | `SPAWN_HEADROOM = 0.85` (`src/ops/planner.ts:41`) stops RCL5 at 9 of 36 sources with the spawn 81% busy. **Raced, only this constant changed:** `3x3-20k` 921,584 at 0.85, 992,456 at 0.95 (+7.7%), 996,059 at 1.0 (+8.1%). RCL5 (from `3x3-rcl5.json`, 2,000t settle + 3,000t window): mined 90 / 99 / 109 e/t, 60.6 / 63.6 / 69.3 cp/t, rot 7.4 / 11.6 / 15.6. **Not a clean win:** RCL6 at 1.0 mined 98 against 88 but fell from 52.9 to 48.4 cp/t, with fewer upgraders alive (65 WORK against 81). 0.95 is untested there. With spawning 1.5x faster at 0.85, mining reached 126 and cp/t only 68.6, so controller delivery is the next wall. **Suggested:** 0.95 once W6-17 lands, then the rungs for RCL5-8. | Measured, single draws; RCL7-8 not run |
| W6-19 | **Hauling is 47% of the parts the spawn makes at RCL5** (idea) | Parts by job at 0.85: hauling 47%, upgrading 27%, mining 13%, filling 8%, reserving and repair 6%. Remote haulers run 1C:1M with no road: on a road the same CARRY needs 25% fewer parts, but `remoteRoads` (`src/ops/sites.ts`) paves swamp only. Weigh the freed spawn time, not only the energy saved, when spawn time binds. Remote roads also need repair (W6-9) and shared-tile pricing (W6-16). **For scale:** a paper ceiling on the 3x3 (perfect bodies, full loads, no waiting; good to about 10%) is 105 cp/t at RCL5, 172 at RCL7 and 282 at RCL8 with banking; the bot makes 60, 78 and 137. | Shares measured; the saving is arithmetic, not raced |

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

## Expansion (`node scripts/expand.js 3x3~1 20000 9`)

Claiming is on (owner 2026-12-25). `Memory.claimRooms = false` turns it off, and
the grid worlds set that unless a test asks for claims. A room already claimed is settled either way.
None of these has a failing test yet; write it first.

Open for live claiming:

| Id | Gap | Seen |
|---|---|---|
| X01 | Done: the `scout` op sees every room within two exits (`ops-scout.test.ts`). `new FastSim({ fog: true })` shows the bot only what the live server would | Fogged 3x3, 6,000 ticks: 182k CP + construction against 120k without a scout |
| X02 | Partly done: keeper rooms, strongholds, rooms another player holds and raided rooms are never mined, claimed or walked through; invaders are met by towers and guards (`ops-defense.test.ts`). Still open: a target is ranked by sources and walk alone, safe mode is never used, and guards do not fight players | Fogged 3x3 with 7 raids in 10,000 ticks: 327k against 366k without raids |
| X03 | CPU: the bot took 40-80 ms a tick at 9 rooms and 75-155 ms at 16 | Wall time on a busy PC, other races running. Measure alone, then against the account's limit |
| X04 | Every race seeds the GCL to own the whole map. Nobody has raced with a GCL that starts at 1 and is earned | Assumption in `expand.js`; it decides whether upgrading or claiming should come first |

Faster and richer:

| Id | Gap | Seen |
|---|---|---|
| X05 | The first claim comes at tick 3,921-5,081. The home needs RCL3 (~2,950) and then 650 energy capacity | Three 3x3 draws. Everything after waits for it |
| X06 | 14-15% of mined energy rots on the ground over 20,000 ticks | Three 3x3 draws (631k-703k) and one 4x4 (1.11M) |
| X07 | Each home settles one room at a time | Tried two: rooms claimed sooner, CP + construction over 8,000 ticks +6%, +11%, -17% against one; three was clearly worse over 3,000. A tie, so not merged: `docs/attempts/several-colonies.patch`, base `f9d83ce` |
| X08 | Feeding a new spawn from up to four sources, and bot time per tick, have no test that would catch a step back | Raced only: first new spawn up at 4,881 against 5,771 on the plain draw |

Where it stands (ticks 0-20,000, before the merge with `179685c`): 9 of 9 rooms with a spawn by
11,661-12,541 and 2.63-2.77M CP + construction on three 3x3 draws; 16 of 16 by
12,871 and 4.41M on one 4x4 draw.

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


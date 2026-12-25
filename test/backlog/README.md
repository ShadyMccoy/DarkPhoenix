# Backlog: failing tests to farm out

Every test here is red on purpose. Take one, make it pass, leave the normal
suites green, and check the long run (`npm run audit:3x3`; 520,510 CP + construction when written; 883,185–890,464 CP + construction, RCL5 @ t=17,000, 12.48 e/t pile decay after Wave 5 at `a89c4fd`; 1,802,632 productive / 469,175 pile decay on `decay-11w-12k`).

    npm run test:backlog -- -g Q01

Goals are proposals, not agreed acceptance criteria. All runs are single
deterministic draws, and small changes can swing a 3x3 window a lot.

## Wave 6 Leads (start here next)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| W6-1 | **Hybrid `link + supplemental bridge haul` at RCL5–7** | At long link range (`r=20`, `20t` cooldown), one core->ctrl link wires only `38.8 e/t`, stranding storage surplus when 1 spawn can burn `60+ cp/t`. Wave 5 proved hybrid `link + bridge haul` lifts `RCL5 100k` (`43.1 -> 45.5 cp/t`) and `RCL5 300k r=20` (`58.7 -> 63.4 cp/t`, rot `5.2 -> 0.6`), **except** `ctrlLink` froze at `800/800` (`0` fires after `t=1200`) once a pile formed: supplemental haulers transfer into `toNode.link` (`depositLink` in `src/ops/ops.ts:679-695`) and drop overflow on the ground, then `pileRotsAtController` (`src/ops/ops.ts:160-169`) makes every upgrader skip `node.link`. **Fix:** never `depositLink` into a destination `controller` link from a hauler, let link-adjacent upgraders drain `ctrlNode.link` when `link.store.energy >= 400` even with a ground pile, and allow supplemental `haul`/`roadHaul` for `spawnResidualEt - link.outputEt` in `planRoom` (`src/ops/planner.ts:1409-1454`). | Verified in Wave 5 ablation (`#109`) |
| W6-2 | **Pre-storage bare-bank builder raid & scrap-load filler trips** | In `3x3-20k` RCL4 (`t=9,889..9,983`, `95t` spawn stall, `24.0/t` dip), before `storage` stands, `spawnNode` has only a bare ground pile. Waiting builders raid `1,700e` (`57%` of spawn inflow), stripping the bank to `0`, and `400e`-capacity fillers walk extension sacs carrying `38e`/`82e` scraps; empty-bank `fill` also logs `67% jam`. **Seam:** (a) `runBuilding` (`src/ops/ops.ts:970-985`) checks `supplyNode.bufferedEnergy <= refillNeed` independently per builder on the same tick so 3 builders grab one `300e` drop simultaneously; (b) `runFilling` (`src/ops/ops.ts:1453`) sets `(!pile && !store && carried > 0) -> d = true`, and `walkToRefill` (`src/ops/ops.ts:1333-1366`) detours 4t off-sac for `2e` spawn top-ups; (c) `loop` (`src/ops/main.ts:132-135`) classifies `!c.memory.d` empty-bank `fill` ticks as `jam` instead of `wait`. | Verified in `3x3` drill (`#105`) |
| W6-3 | **Hauler end-of-life tombstone strand (`50.8k` born on haulers)** | In the 11-world `decay-board.js` audit (`469,175` pile decay), `tombstone @ home:road` is `25.1k` (`5.4%`) with `tombBorn.haul = 50,793` energy dropped mid-road when loaded haulers expire. **Seam:** `runHauling` (`src/ops/ops.ts`) starts a new pickup leg even when `ticksToLive` cannot complete pickup + delivery. | Measured on `decay-11w-12k` (`#106`) |
| W6-4 | **Home-source container decay (`40.8%` of 11-world rot; skip normal remotes)** | `mine:no-container @ home:source` is `191.5k` (`40.8%`) of remaining 11-world decay (`remote:source` `25.0%`, `drop:haul @ home:ctrl` `14.2%`). **Proven traps to avoid:** (1) Do **not** build containers on normal well-hauled remotes — post-`CROSS-ROOM-EXIT` (`787e3f4`), remote sources rot `0.56–0.96 e/t` vs a `0.68 e/t` container upkeep+body floor (`18,000t..inf` payback; remote containers only pay back with `>=6W` miners like `6W1C3M` when sustained pile `> 1,700e`). (2) Home-source containers gated after `550e` (`docs/attempts/d2-sym.patch`) must avoid obstructing extension sac paths (`test/world/ops-filler.test.ts:134`). | Measured (`#105`, `#106`) |
| W6-5 | **RCL5 -> RCL8 Rung-Warp + 5,000t Steady-State Projection benchmark** | `3x3-20k` reaches **RCL5 at `t=17,000`** and finishes the controller link at `t=19,430` (`647a554`), cutting off ~570t after links activate, while RCL5→8 takes `15.8M` CP (27× early game). Build `scripts/audit-rungs.js` starting from a saved RCL5 snapshot (`test/fixtures/3x3-t20000.json`): for each rung `L=5..8`, run a `2,500–3,000t` organic transition window (real builds/sites/body resize) + a **`5,000t` steady-state window** (NOT `1,500t`: pre-spawned ops have `<1,500t` useful on-station TTL and `600t` reservers beat against `1,280–1,460t` work/haul cycles, causing multi-thousand-tick replacement waves plus slow container/road decay drift). Measure `harvest_ss`, `cp_ss`, `rot_ss`, `spawn_ss`, `repaired_ss`, and `bufDelta_ss`; clamp against bank-drain mirages with `cp_sust = cp_ss + min(0, bufDelta_ss)` (`0` credit for `bufDelta_ss > 0` at RCL5–7; RCL8: `min(15, cp_ss) + max(0, bufDelta_ss)`). Project `T_proj_L = T_trans_L + 5000 + max(0, remCP_L) / cp_sust`, warp `controller.progress = CONTROLLER_LEVELS[L] - 100` to enter `L+1` organically, save `test/fixtures/3x3-rcl{5,6,7,8}.json` checkpoints, and wire a separate high-RCL track into `scripts/profit-graph.js` / `docs/CHAMPIONS.md`. See `docs/SWARM.md` §3. | Verified on `647a554` / `df5d13b` |
| W6-6 | **Size-budget simplification pass (`src/ops/planner.ts`, `src/ops/ops.ts`)** | `src/` is ~`7,670` lines (`planner.ts` `2,016`, `ops.ts` `1,543`). Dedicate one behavior-preserving deduplication branch (e.g. unifying leg-scoring and `haul<->roadHaul` route-migration helpers in `planner.ts`) with zero metric regression (`CLAUDE.md` Law #6). | Codebase health |
| W6-7 | **`STRUCTURE_SPAWN` #2 (RCL7) & #3 (RCL8) placement & payback strategy** | `planner.ts` and `nodes.ts` already scale `spawnCapPartsEt` across multiple spawns, **but `STRATEGIES` in `src/ops/sites.ts:321-330` never offers `STRUCTURE_SPAWN`**, trapping RCL7–8 colonies at 1 spawn (`0.333 parts/t`). Once `W6-5` (`audit-rungs.js`) opens RCL7–8, reserve sac/core-safe `Spawn2`/`Spawn3` spots in `src/ops/placement.ts` and offer them in `src/ops/sites.ts` (`cost: 15000`, priced by `paybackTicks` when `expectedSpawnLoad` saturates active spawns) to unlock `2x`/`3x` spawn throughput (`8 -> 18+` mined sources). | Verified in `sites.ts` |
| W6-8 | **Repairer churn: road repair starts and stops at the same level** | `damagedRoads` (`src/ops/nodes.ts:616`) lists a road below 50% and drops it at 50%, so one repair tick clears it and it is back within about 2 decay steps; while a site stands the same happens at 30% (`urgentRepair`, `src/ops/planner.ts:1310`). A 500e repairer is bought again and again. **Suggested:** start at 50%, continue to about 95%. **Claim to write first:** over 15,000 ticks, repairer body energy does not exceed the energy put into roads. | Measured in FastSim, single draws, RCL4 home room: 2,500e of bodies for 326e repaired (roads from 52%), 4,000e for 607e (from 20%), 15,000 ticks each. The fix is not tried |
| W6-9 | **Remote roads are built but never repaired** | `remoteRoads` (`src/ops/sites.ts`) paves remote swamp; `damagedRoads` comes from the home room's `FIND_STRUCTURES` only (`src/ops/nodes.ts:250`). Options: let the W6-8 repairer travel, or 1 WORK + 1 MOVE on one hauler of the route (repairs while walking home loaded). | Verified in code and FastSim: remote roads 20% -> 2% over 9,000 ticks with two tiles gone, a repairer alive for 7,589 of them |
| W6-10 | **Road upkeep is charged once per hauler** | `scoreRoadHaul` (`src/ops/ops.ts`) puts the whole corridor's upkeep on each hauler and the planner multiplies by count. Three haulers on 100 tiles are charged 0.3 e/t for 0.1. Sibling of the 10x wear price fixed with `test/unit/road-haul-score.test.ts`, which has not been raced. | Verified in code; effect on runs unmeasured |
| W6-11 | **Empty haulers off the road** (owner idea 2026-12-25) | Empty CARRY weighs nothing, so an empty hauler with no WORK part walks at full speed on any ground, swamp included. Today `roadMoveOpts` (`src/ops/ops.ts:94`) leaves empty haulers on default pathing, which prefers roads and avoids swamp. Saves half the hauler wear (0.02-0.03 e/t a route) and perhaps jams and detours. A hauler with one WORK part needs 5 MOVE to do so on swamp; with fewer it should keep to the road there. | Speeds measured in FastSim (empty 5C5M and 5C1M: 1 tick a swamp tile; full 5C5M: 5; empty 1W5C4M: 2); jam and detour gain is a guess |
| W6-12 | **Remote miner that holds one hauler load** (owner discussion 2026-12-25) | 5W plus CARRY for one load of about 250-400, handed straight to the hauler, instead of a pile that loses 1 e/t at any size up to 1000. Promises about +0.7-0.8 e/t a reserved source, roughly neutral per spawn tick, for more haulers and so more CPU. Keep plain 5W1M where spawn time binds and the source is close. A burst miner is worth only about +0.1 e/t when haulers are on time: do not chase it for energy, only for CPU. Numbers: `docs/ROUTE_TABLE.md`. | Arithmetic only; not simulated or raced |
| W6-13 | **Road score uses the plain rate on swamp** | `scoreRoadHaul` (`src/ops/ops.ts`) charges upkeep and wear at 0.001 for every tile. A swamp road tile costs 0.005 e/t of age and 0.005 per part-step, so a swamp corridor is undercharged 5x. It needs the corridor's swamp share, not only `tileCount`. Same function as W6-10: take them together. | Rates measured in FastSim over 10,000 ticks (plain 0.001000, swamp 0.005000 per part-step); effect on choices unmeasured |
| W6-14 | **FastSim starts placed swamp roads at 5,000 hits, not 25,000** | `case "road"` in `test/sim/fastSim.js` sets `C.ROAD_HITS` whatever the ground, and ignores a `hits` given in the spec. They die after 10,000 idle ticks instead of 50,000. Roads on walls would need 750,000. Roads the bot builds itself are right (engine code). Fix before any long run that places swamp roads. | Verified: a swamp road row placed that way was gone by tick 10,000 |
| W6-15 | **Tunnels through walls: rare, but good where a thin wall forces a long detour** (owner 2026-12-25) | A wall road tile costs 45,000 to build and about 0.26 e/t to keep on a busy 25-tile route (0.15 age, 0.11 traffic). Rule of thumb for one source on energy alone: each wall tile must save about 11 tiles to cover upkeep, about 50 with the build spread over 50,000 ticks. Good case: one wall tile turns a 75-tile road into 25, which nets +1.2 e/t for one source and +2.5 for two, and frees about 8% of a spawn a source. Look for one or two wall tiles, a detour of 50 or more, several sources behind it, or a swampy detour. `src/ops/sites.ts` never offers a wall tile. **Suggested:** compare the walked distance with the distance through walls for each source, and offer a tunnel by `paybackTicks` only when the wall is 1-2 tiles. Low priority until a real room shows the case. | Arithmetic only (`docs/ROUTE_TABLE.md`, 75 against 25 tiles); no room surveyed |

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


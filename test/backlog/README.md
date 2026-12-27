# Backlog: failing tests to farm out

Every test here is red on purpose. Take one, make it pass, leave the normal
suites green, and check the long run (`npm run audit:3x3`; 520,510 CP + construction when written; 883,185–890,464 CP + construction, RCL5 @ t=17,000, 12.48 e/t pile decay after Wave 5 at `a89c4fd`; 1,802,632 productive / 469,175 pile decay on `decay-11w-12k`).

    npm run test:backlog -- -g Q01

Goals are proposals, not agreed acceptance criteria. All runs are single
deterministic draws, and small changes can swing a 3x3 window a lot.

## Minerals, labs and market (2026-12-27)

**Goal (owner):** get mining, labs, terminal and market to work properly, every resource valued in one unit (energy).

**Done, each to criteria the owner agreed:**

| Gym | Claim | Test | Commit |
|---|---|---|---|
| 0 | the simulator digs like the engine | `test/world/mineral-physics.test.ts` | `63cfd01` |
| 1 | one digger, sized to pay, delivers what the plan says | `test/world/ops-dig.test.ts` | `63cfd01` |
| 3 | sells only when it beats keeping, never with the spawn's energy | `test/world/ops-sell.test.ts`, `market-physics.test.ts` | `ee5f7e1` |
| 2 | labs make what gains, are not idle, never delay the spawn queue | `test/world/ops-react.test.ts` | `6bcc726` |
| 4 | dig, react and sell together: worth more than the same room without minerals, harvest no lower | `test/world/ops-chain.test.ts` | the commit that adds this line |

Not live, and not run on the mockup server (`npm run test-integration`). The bot builds the
extractor (`V2-MINERAL-HARVEST`), but not the terminal or labs (MIN-BUILD).

Two crews can work the home mineral; `minesInPair` in `src/ops/sites.ts` picks one. A grown room (RCL8, or two spawns
and all extensions) without a terminal uses `mineMineral` with `haulMineral`; every other room uses `dig`, the only one
that supplies a terminal.

**Open, in suggested order.** Only the goal above is agreed; the criteria below are proposals.

| Id | Lead | What is known | Passes when (proposed) |
|---|---|---|---|
| MIN-CHAIN-MERGE | Gym 4 is red after the merge with `master` | Work given up against what the mineral crew cost, by starting bank: 20,000: 7,330 of 10,986 allowed; 12,000: 8,701 of 8,320; 5,000: 17,562 of 11,013. Energy still held at the end is not counted: 6,200 more than the twin at 12,000, 3,000 at 5,000. At 5,000 the digger delays construction by 1,000 ticks and the room buys 4,150 more of builders | owner to rule: hold the digger back in a poor room, or allow the delay |
| MIN-BUILD | A strategy in `src/ops/sites.ts` that offers the terminal and labs | Tiles for terminal and labs exist (`labSite.ts`); costs are 100,000 and 50,000 a lab. Needs a `gainEt` from `worth.ts` and `chemistry.ts` | they are built when their payback is the shortest, and not before |
| MIN-DIGSIZE | Size the digger to what is used or sold, not to the most it can dig | In gym 4 it digs about 2.4 O a tick, the labs use 0.4 and nobody buys the rest: about 8,000 O of 12,000 lie unsold after 6,000 ticks. Diggers cost 9,200 of the crew's 10,400 energy | gym 4 gains more, with less ore left over |
| MIN-HAUL | Bring minerals from the storage to the terminal, and shipping energy, without a digger | Only the digger does either. It brings shipping energy for anything that would sell, but only its own ore. A room with labs and no digger cannot ship, and labs cannot see minerals kept in the storage | such a room sells and reacts what its storage holds |
| MIN-BUY | Buy ingredients, and post our own orders | Only standing buy orders are served. Posting costs a 5% fee | buys only when the compound still gains after price and shipping |
| MIN-BOOST | Use compounds on our own creeps | Not counted in what a compound is worth. Estimate, not measured: 30 XGH2O on one WORK of an upgrader is about +1,500 CP over a full life, at best 50 energy a unit | a compound is worth the better of selling and using it |
| MIN-POOR | A poor room hardly sells | Empty bank at the start: about 780 of 8,900 ore sold in 3,000 ticks, because shipping energy waits for the spawn | decide first whether this matters |
| MIN-BUSY | A spawn without gaps leaves the labs unstaffed | Follows from the rule that a tender never delays the queue (`pickSpawn`, rule `gap`); how often it happens in a real room is not measured | measure first |
| MIN-PRICE | A product counts at its usual market price, before shipping | Nobody may be buying at that price, and a dear product can pile up. Raw minerals fall back to a hand-set price without a market | the labs stop when what they make does not sell |
| MIN-LABS10 | Labs in a working room are tested with 3 and 6 | 10 labs (RCL8) are untested there, and the tender's body for them is extrapolated from up to 8 | the gym 2 claims hold with 10 labs |

**Related, for every room: TELLER-RESERVE.** `runTeller` (`src/ops/ops.ts`) feeds the controller link without keeping
back a refill, which `runHubKeeper` does (`reserved = filler ? refillNeed : 0`). Adding it raised upgrading from 88k to
127k in one 9,000-tick run. Gym 4 showed the harm: the extensions sat at 597 energy for 200 ticks, 3 short of a miner,
while every link burst went to the upgraders. `savesEnergy` now stops that, but only in a room with a mineral crew. The
gym's room without minerals still stalls after tick 6,100, when its fillers die at 350 energy; the likely cause is the
same, not confirmed. Holding the bank until the extensions are *full* is too much: gym 3 fell from 93% to 71% sold. Race
it over several starts before merging.

## Next Thread Handoff (post-`3d44055`, 2026-12-26)
## Active Track: RCL 5–8 Single-Colony Steady-State Mastery (updated 2026-12-26, HEAD `ecbda4d`)

This block controls the active `/swarm` session (see `docs/SWARM.md` §6). Edit this section to steer focus without editing the swarm prompt.

- **Owner Priority (2026-12-26):** Maximize **single-colony RCL 5–8 steady-state economy** first (`3x3-v2` CPU-priced realistic terrain + `3x3-rcl5-8` sustained CP/t & `0->RCL8`), then pivot to **Phase 2 multi-room expansion (`GCL2+`)** and other advanced features (Invaders, etc.). Treat `3x3-20k` (`1,163,857`, rot `9.98/t` on `ecbda4d`) as a healthy early-stage non-regression baseline rather than chasing RCL 1–4 micro-swings.
- **Telescopes & cadence (`evaluator`):**
  - **Primary per-merge (Stage 2):** `node scripts/audit-v2.js --board --rungs 5,6,7,8 --compare <baseline>` (~3 min on 4 cores; 3 jittered draws × 3,500t per rung, `P_cpu = 3.0`). Defeats single-draw variance across all four RCL 5–8 rungs.
  - **Milestone / major-merge recording:** `npm run audit:v2` + `node scripts/profit-graph.js record-v2 records/v2-<sha>.json "<short note>"` (updates `## 3x3-v2` in `docs/CHAMPIONS.md`), plus per-rung `scripts/audit-rungs.js --rung 5..8` + `--merge` + `record-rungs` on milestones (`3x3-rcl5-8` 26-source stress guard; `ecbda4d` is `eff=99.03`, `0->RCL8=179.5k`, `73.75 / 73.01 / 117.87 / 147.47`).
  - **Regression guard:** run `npm run audit:3x3` only when a change touches shared RCL 1–4 paths (early `planner.ts` / `sites.ts` / `sizing.ts`) or on milestones.
  - **Startup baseline action:** `docs/CHAMPIONS.md`'s `3x3-v2` row is still `d6f3a3f` (before `0b12683`, `012be6b`, and `ecbda4d`'s `OPEN-7` + `B_H1H2_F1` + `b103d90`). Have `evaluator` run `npm run audit:v2` + `record-v2` AND `node scripts/audit-v2.js --board --rungs 5,6,7,8` on `HEAD` as the session baseline.
- **Pre-`ecbda4d` `3x3-v2` 3-draw steady reference (`3fe7a65`, `P_cpu = 3.0`, `182.6s` wall, `0` errors; vs `d6f3a3f`):**
  - **RCL5:** `NetVal@3 = 24.65 (±0.47)` (`-0.68`), `CP_sust = 41.56`, `iCPU = 5.64/t`, `rot = 12.12/t`, `busy = 84%`
  - **RCL6:** **`NetVal@3 = 25.81 (±1.23)` (`-5.44`!)**, `CP_sust = 42.63`, `iCPU = 5.61/t`, `rot = 11.95/t`, `busy = 92%` *(live `V2-R6-CTRL-LINK-JAM` regression after `0b12683` freed spawn parts to admit a 9th source on 1 spawn — re-check after `B_H1H2_F1`!)*
  - **RCL7:** **`NetVal@3 = 35.13 (±1.34)` (`+10.79`!)**, `CP_sust = 62.98`, `iCPU = 9.28/t`, `rot = 15.34/t`, `busy = 96%`
  - **RCL8:** `NetVal@3 = 47.93 (±0.48)` (`+1.19`), `CP_sust = 72.05`, `iCPU = 8.04/t`, `rot = 23.34/t`, `busy = 54%`
- **Deferred / Out of Scope (do NOT pull until RCL 5–8 track completes):**
  - **Phase 2 multi-room expansion / GCL** (`audit:gcl`, `expand.test.ts`, `feed.test.ts`, `claim`/`bootstrap`/`terminalSend`/`CLAIM-MINE`/`GCL-PLUS1-COORD`) — overrides older Wave 10/11 "pivot to Phase 2" notes below.
  - **Invaders / Defense** (`V01–V07`, `invaders.test.ts`, `gym:invaders`).
  - **RCL 1–4 Opening** (`OPEN-*`, `O01–O09`) unless a regression appears.
  - **Owner-gated planner rewrites** (`HIRE-1`, `PLAN-OPT`) — design and acceptance checks are not agreed yet.

### Active RCL 5–8 Queue (ordered; respect surface locks)

Launch up to 3 orthogonal slots immediately (e.g., **Slot 1: `V2-R8-HUB-TELLER` (`planner.ts`+`sizing.ts`+`ops.ts`)**, **Slot 2: `V2-RELAY-CAP-SYNC` (`placement.ts`+`sites.ts`)** or **`V2-R6-REMOTE-ROADS` (`sites.ts`)**, **Slot 3: `R7-STATES` (read-only Investigator)**), then serialize `planner.ts` leads one at a time.

| Order | Id | Surface Lock | Goal & Expected Gain | Mode |
|---|---|---|---|---|
| 1 | **`V2-R8-HUB-TELLER`** | `src/ops/planner.ts`, `src/sizing.ts`, `src/ops/ops.ts` | **Merged (`af40b16`):** Flow-sized `tellerBody` (`16C` at `inflow>20`, `6C` cold-recovery fallback), `noteLinkInflow` collision guard (`partialShots 45->0`), `hasInboundLinks`-gated `runTeller` cooldown & exact-need withdraw. `board:v2` **R6 `27.57->30.09 (+2.52, 3/3 up)`**, **R8 `48.50->52.84 (+4.34, 3/3 up, rot -4.50/t)`**, R7 `-0.03`, R5 `+0.00`, Err 0. | **Merged (`af40b16`)** |
| 2 | **`V2-R6-CTRL-LINK-JAM` (Part A: `SINK-HIRE`)** | `src/ops/planner.ts` (`pickSpawn`) | **Merged (`50539f9`, `80/80` world green!):** `ctrlLink`/`relay` backpressure priority + retiring drain wire for stranded relays. `board:v2` **R5 `+0.29`**, **R6 `+0.22` (`rot 12.77->8.49`, `spr ±2.20->±0.87`)**, **R7 `+0.12` (`rot -1.07`)**, R8 `+0.00`, Err 0. | **Merged (`50539f9`)** |
| 3 | **`V2-RELAY-CAP-SYNC`** | `src/ops/placement.ts:648-718` | **Merged (`e4eaa11`):** Aligned `0.8*(800/r)` whole-leg admission + `cheb>6` relay separation + uncovered-corridor preference. `board:v2` RCL7 **`35.01->35.31` (`+0.30`, `iCPU 9.41->9.34`, `busy 96->95%`)**, R5/R6/R8 `+0.00`, Err 0. | **Merged (`e4eaa11`)** |
| 4 | **`V2-R6-REMOTE-ROADS`** *(Part B of `V2-R6-CTRL-LINK-JAM`)* | `src/ops/sites.ts:520-562` (`remoteRoads`) | **Merged (`0d255ec`):** Replaced straight Chebyshev loop with `corridorTiles` (cuts `W0N1` `13.5k->0`, `W43N24` `3k->0`, `W43N22` `6k->3k`). `board:v2` **R6 `26.03->27.57 (+1.54)`**, **R7 `35.31->36.21 (+0.90)`**, R5/R8 `+0.00`, Err 0. | **Merged (`0d255ec`)** |
| 5 | **`RES-EARLY`** | `src/ops/planner.ts` (`reserve` target & `pickSpawn`) | **Merged (`429938e`, `82/82` world green!):** Deferred cushioned reserves (`>1500t`) behind peaks + `reserve-early` idle-valley top-up within `5000t` cap. `board:v2` **R5 `+2.05 (3/3 up)`**, **R6 `+2.57 (3/3 up)`**, **R7 `+0.39`**, R8 `-2.22` (3.5kt battery pre-charge — watch w/ `3C3M`), Err 0. | **Merged (`429938e`)** |
| 6 | **`V2-R8-SINGLE-UPGRADER` + `2C` + `POST-SPAWN-GUARD`** | `src/ops/{upgradeScore,planner,main}.ts`, `src/sizing.ts` | **Merged (`2986aa8`, `85/85` world green!):** `1x15W2C1M` + `chooseSpawn` + `maxWalkTo` `replaceLead`. `board:v2` vs `65284d0`: R5 `28.02` (`-0.17`), R6 `32.90` (`-0.03`), **R7 `39.27 (+1.45, 3/3 up, iCPU -0.35)`**, **R8 `56.08 (+1.34, 3/3 up, iCPU -0.23, ±0.09)`**, Err 0. Active board ref: `records/v2-board-steady-2986aa8.json`. | **Merged (`2986aa8`)** |
| 7 | **`SAME-TICK` follow-up (`B1/B3`, `W1-W4`, `R1-R3`)** | `src/ops/ops.ts` | **Merged (`b514964`, `94/94` world green!):** Strike 2 `BnoB2` (`B2` dropped). `board:v2` vs `6ef934d`: **R5 `29.47 (+0.07, rot 7.22, NEW HIGH!)`**, R6 `32.89 (-0.92, ±2.61 stale RCL6-ss)`, **R7 `41.23 (+0.39, CP 67.30, rot 12.53, NEW HIGH >41!)`**, R8 `62.94 (-0.09, ±0.17)`, Err 0. Active board ref: `records/v2-board-steady-b514964.json`. | **Merged (`b514964`)** |
| 8 | **`R7-STATES`** | `src/ops/sites.ts:238-273` (`spawnLinkGainEt`) | **Merged (`65284d0`, `84/84` world green!):** Caps `steadyBridgeFlow` by `max(0, ctrlLinkSharedCapEt - linkToCtrl - projectedRelayCtrl)`. `board:v2` vs `23a25ef`: R5/6/7/8 exact **`+0.00`** (eliminates v1 `-2.89` RCL7 regression while fixing `3x3-rcl7`!), Err 0 (`records/v2-board-steady-65284d0.json`). | **Merged (`65284d0`)** |
| 9 | **`W6-18b` v2** | `src/ops/planner.ts` (`CONTROLLER_SHARE`, `reservedUpSpawn`) | **Merged (`6ef934d`, `93/93` world green, `349/349` fast!):** Removed `CONTROLLER_SHARE=0.04`, split `upSpawnReserve` from `estFillSpawn`, capped RCL8 non-spawn `planBuild` at `maxPhysSpawn()-heldForUp` (`3x3-rcl8 +12.63 NetVal`). `board:v2` vs `ad0eb4a`: exact **`+0.00`** (`29.40 / 33.81 / 40.84 / 63.03`, Err 0). Active board ref: `records/v2-board-steady-6ef934d.json`. | **Merged (`6ef934d`)** |
| 10 | **`V2-MINERAL-HARVEST`** | `src/ops/{nodes,sites,ops,planner,kinds,contract,flow,types,main}.ts`, `src/sizing.ts`, `src/primitives.ts` | **Merged (`23a25ef`, `83/83` world green!):** Post-capex steady verified (`#144`, `49513..51012`): **`cpSust=79.52, minCredit=+9.90/t` (100% of `40/6` ceiling!), `upkeep=3.40/t, iCPU=+0.152/t, NV@3=66.30` (`+6.04 NV@3/t` net!)**. 3.5kt cold-capex `-7.84 cpSust` = `10k` build (`2.86`) + `10.2k` spawns (`2.91`) + `3x10W10C20M` builders (`2.14`). | **Merged (`23a25ef`)** |
| 11 | **`V2-FILLER-IDLE-CAP`** | `src/ops/ops.ts:1964-1977`, `src/sizing.ts:216` | **Merged (`96a3f54`, `81/81` world green!):** Skip occupied `sacs[0]` mouth `followPath` + RCL8 `fillerCount` `4->2` (`spawns>=3`, `1.5x`). `board:v2` **R5 `+1.10`**, **R6 `+0.05`**, **R7 `+1.13`**, **R8 `+4.99` (`3/3 up`, `iCPU -0.63/t`)**, Err 0. | **Merged (`96a3f54`)** |
| 12 | **`V2-RES-3C-CUSHION` + `RCL8-GATE`** | `src/ops/planner.ts:1396`, `src/ops/ops.ts:1634` | **Merged (`57231d4` + `479a8a7`, `87/87` world green!):** `3C3M` RCL8-only (`budget>=10000`) + `cap-skip >=4996`. `board:v2` vs `2986aa8` (w/ `CORE-FILLER-TRUNK`): **R5 `28.49 (+0.47, 3/3)`**, **R6 `33.60 (+0.70, 2/3, NEW HIGH!)`**, R7 `38.51 (-0.76, ±1.96)`, **R8 `60.47 (+4.39, 3/3, NEW HIGH!)`**, Err 0. Active board ref: `records/v2-board-steady-479a8a7.json`. | **Merged (`479a8a7`)** |
| 13 | **`REPAIR-STICKY-SCOPED`** | `src/ops/{nodes,kinds,ops}.ts` (`1462-1499`), `src/sizing.ts:83` | **Reverted & Parked (`527cbed`, `docs/attempts/repair-sticky-scoped.patch`):** `95/95` world green, `board:v2` vs `b514964`: **R5 `-1.58 (0/3)`**, R6 `+0.02 (1/3)`, **R7 `-2.26 (0/3)`**, **R8 `-4.62 (0/3)`**. Root cause: Tier-1 elevation of `50%..95%` `25k`-hit swamp roads drained energy/CPU. Active board ref remains `records/v2-board-steady-b514964.json`. | **Reverted & Parked** |
| 14 | **`UPGRADE-WITHDRAW-CADENCE`** | `src/ops/ops.ts:1220-1255` | **Merged (`63ff70a`, `91/91` world green!):** `<= spend` off rotting piles. `board:v2` vs `8376518`: **R5 `29.45 (+0.67, 3/3, iCPU -0.12, NEW HIGH!)`**, **R6 `33.32 (+0.10, ±0.57)`**, **R7 `39.70 (+0.25, 2/3, iCPU -0.08, NEW HIGH!)`**, R8 `62.60 (-0.06)`, Err 0. Active board ref: `records/v2-board-steady-63ff70a.json`. | **Merged (`63ff70a`)** |
| 15 | **`CORE-FILLER-TRUNK`** | `src/ops/sacs.ts`, `src/ops/ops.ts:1960-1985` | **Merged (`ac7680b`, `87/87` world green!):** Off-road idle filler park. `board:v2` vs `57231d4`: **R5 `28.49 (+0.47, 3/3)`**, R6 `29.54 (-0.81, ±2.05 w/ 3C3M)`, **R7 `38.39 (+0.77, 2/3)`**, **R8 `60.47 (+0.70, 3/3, broke 60!)`**, Err 0 (`records/v2-board-steady-ac7680b.json`). | **Merged (`ac7680b`)** |
| 16 | **`RELAY-OVERCAP-HOTPOTATO`** | `src/ops/planner.ts:1218`, `src/ops/ops.ts:1557` | **Merged (`aff4ca5`, `88/88` world green!):** `linkFed=rcl>=8` + `relayReady>=600`. `board:v2` vs `479a8a7`: R5 `28.14 (-0.35)`, R6 `33.49 (-0.11)`, **R7 `38.97 (+0.46, 2/3)`**, **R8 `61.70 (+1.23, 3/3, CP +4.26, rot -3.38/t, NEW HIGH!)`**, Err 0. Active board ref: `records/v2-board-steady-aff4ca5.json`. | **Merged (`aff4ca5`)** |
| 17 | **`FILL-TELLER-TTL-RETIRE`** | `src/ops/ops.ts:1935,2026-2049` | **Merged (`6d044f1`, `89/89` world green!):** TTL-retirement + flush guards. `board:v2` vs `aff4ca5`: R5 `28.11 (-0.03)`, **R6 `33.87 (+0.38, NEW HIGH!)`**, **R7 `39.45 (+0.48, 3/3, NEW HIGH!)`**, **R8 `62.03 (+0.33, 3/3, rot 12.27, NEW HIGH!)`**, Err 0. Active board ref: `records/v2-board-steady-6d044f1.json`. | **Merged (`6d044f1`)** |
| 18 | **`R56-SPAWN-WAIT-GUARD`** | `src/ops/planner.ts:2887-2889,3013-3022,3044`, `src/ops/main.ts` | **Merged (`8376518`, `90/90` world green!):** Exclude deferred producers from reserve, drop cap gate on `vital-early`, clear stale `ready:true`. `board:v2` vs `1147a99`: **R5 `28.78 (+0.67, 2/3, NEW HIGH!)`**, R6 `33.22 (-0.65, 2/3 up, 1 outlier)`, R7/8 **`+0.00`**, Err 0. Active board ref: `records/v2-board-steady-8376518.json`. | **Merged (`8376518`)** |
| 19 | **`CTRLLINK-DRIBBLE-STALL`** | `src/ops/ops.ts:936,1203-1220` | **Reverted & Parked (`d3ce4ce`, `docs/attempts/ctrllink-dribble-stall.patch`):** `95/95` world green, `board:v2` vs `b514964`: R5 `+0.38 (2/3)`, R6 `+0.27 (2/3)`, **R7 `-2.08 (0/3 up, CP_sust -1.86, rot +0.82)`**, R8 `+0.00`. Active board ref restored to `records/v2-board-steady-b514964.json`. Follow-up: only retry gated on `!toNode.linkWired` / `rcl <= 6` if it beats higher-ROI leads. | **Reverted & Parked** |
| 20 | **`BUILD-REUSE-GUARD`** | `src/ops/planner.ts:686,1942-1980` | **Merged (`1147a99`, `89/89` world green!):** Reuse live `build:*`, cap mineral sites at `1`, stop stealing `15W2C1M` upgraders. `board:v2` vs `6d044f1`: R5/6/7 **`+0.00`**, **R8 `62.66 (+0.63, 2/3, CP=80.00 ±0.18, rot 12.11, NEW HIGH!)`**, Err 0. Active board ref: `records/v2-board-steady-1147a99.json`. | **Merged (`1147a99`)** |
| 21 | **`TRAFFIC-STUCK-FAST`** | `src/ops/traffic.ts:44` | **Merged (`7fbd480`, `93/93` world green!):** `STUCK_TICKS=10->2`. `board:v2` vs `9af0e91`: R5 `29.40 (+0.10)`, R6 `33.81 (-0.82, iCPU -0.13, rot -0.48)`, **R7 `40.84 (+1.15, ±0.37, iCPU -0.22, NEW HIGH >40!)`**, **R8 `63.03 (+0.14, CP 80.30, rot 11.80, NEW HIGH >63!)`**, Err 0. Active board ref: `records/v2-board-steady-7fbd480.json`. | **Merged (`7fbd480`)** |
| 22 | **`SPLIT-PILE-GUARD`** | `src/ops/ops.ts:331,345,395,771` | **Merged (`9af0e91`, `92/92` world green!):** `ORPHAN_PILE_MIN=100` + step onto `mainPile`. `board:v2` vs `63ff70a`: R5 `29.30 (-0.15, rot 7.29)`, **R6 `34.63 (+1.31, 2/3, NEW HIGH!)`**, R7 `39.69 (-0.01, rot -0.39)`, **R8 `62.89 (+0.29, 3/3, CP 80.19 ±0.05, rot <12!, NEW HIGH!)`**, Err 0. Active board ref: `records/v2-board-steady-9af0e91.json`. | **Merged (`9af0e91`)** |
| 23 | **`HAUL-TOPUP-BATCH-RCL78`** | `src/ops/ops.ts:330,358,1062` | **Parked (`#217`, `docs/attempts/haul-topup-batch-rcl78.patch`):** 3-draw A/B at `P_cpu=3.0` regressed **R7 `-2.92` (`1/3`)** and **R8 `-1.38` (`0/3`)** (`harvest` before `pickup`: `N=2` `0.80` vs `N=25` `0.984` e-eq/t; breaks even only at `P_cpu>=5.0`!). *(Follow-up hypothesis: `N=1` pickup every tick = `0.00` decay + `0.60` iCPU@3 = **`0.60 e-eq/t`**!)* | **Parked (`#217`)** |
| 24 | **`PLACEMENT-SPAWN-LANES`** | `src/ops/placement.ts:265-320` | **Merged (`ad0eb4a`, `93/93` world green!):** Exclude `graph.roadPositions` from `roadGrid` + penalize `-adjRoad*0.3` (48 spawns: on-road `11->0`, adj-road `33->14`; organic `3x3v2-rcl7.json` `+0.93`). `board:v2` vs `7fbd480`: exact **`+0.00`** (`29.40 / 33.81 / 40.84 / 63.03`, Err 0; expected on `-ss.json`). Active board ref: `records/v2-board-steady-ad0eb4a.json`. | **Merged (`ad0eb4a`)** |
| 25 | **`R6-RELAY-PIN-HYST`** | `src/ops/planner.ts:1458-1595` | **Merged (`cc631b5`, `94/94` world green, `352/352` fast!):** RCL6 `viaPinnedRelay` + normalized multi-claim `reserve` duty cycle + `-2 e/t` `r6UnlinkedCtrl` hyst. `board:v2` vs `b514964`: R5 `29.47 (+0.00)`, **R6 `37.03 (+4.14, 3/3 up!, ±0.23, rot 7.95, NEW HIGH >37!)`**, R7 `41.23 (+0.00)`, R8 `62.94 (+0.00)`, Err 0. Active board ref: `records/v2-board-steady-cc631b5.json`. | **Merged (`cc631b5`)** |
| 26 | **`R7-SPAWN-UNCLOG` + `R56-FILLCAP-RES1500`** | `src/ops/planner.ts:1585,1978`, `src/sizing.ts:217,231` | **Merged (`5e09fbe`, `95/95` world green, `356/356` fast!):** `RESERVE_CUSHION` 1500 (`claim<=2`), `fillerCount<=2`, `maxBuilders=1` non-ext/spawn, `15W2C1M >=5k`. `board:v2` vs `cc631b5`: **R5 `29.56 (+0.09)`**, **R6 `39.12 (+2.09, 3/3!, NEW HIGH >39!)`**, **R7 `44.15 (+2.92, 3/3!, CP >70, NEW HIGH >44!)`**, R8 `62.94 (+0.00)`. Active board ref: `records/v2-board-steady-5e09fbe.json`. | **Merged (`5e09fbe`)** |
| 27 | **`R8-RELAY-16C-HYBRID`** | `src/ops/planner.ts:1221`, `src/ops/ops.ts:43,1633` | **Parked (`docs/attempts/r8-relay-16c-hybrid.patch`, `#275`):** RCL8 `400e/200e` drain breaks `ops-r8-hub-teller.test.ts:162` (`8 partial relay shots wasted cooldown`), drops `cpSust -0.54` / `rot +0.74`, while `cap16` alone is `-0.04 NV@3`. Do not chase. | **Parked (`#275`)** |
| 28 | **`R8-STORAGE-CAP-IDLE`** | `src/ops/main.ts:155-180`, `src/ops/planner.ts:671-674` | **Merged (`fab513f`, `95/95` world green!):** `3x3-rcl5-8` RCL8 5kt: **`rot 57.51->18.86/t (-67.2%!)`**, **`iCPU 12.86->10.82/t (-2.04/t, +6.12 NV@3/t!)`**, **`lt10k bankPile 81,100->650`**, `cp=15.00` rock solid (`+0.00` on `3x3-v2`). Confirm on Milestone #3 `audit-rungs`! | **Merged (`fab513f`)** |
| 29 | **`R6-DEAD-SPAWN-RELAY-FIX`** | `src/ops/sites.ts:212-213,392-399` | **Merged (`94/94` world green, `356/356` fast!):** Organic `3x3v2-rcl5 -> RCL6`: **RCL5 `47.61 CP / 30.39 NV@3`**, **RCL6 `85.3 harv / 51.63 CP (+8.08!) / 34.72 NV@3 (+5.93!) / (23,14),(24,47),(47,12) / mines=9`** (`+0.00` expected on stale `-ss.json`). Verify in Milestone #3 `audit-v2`! | **Merged** |
| 30 | **`W6-19` (`R5-CROSS-ROOM-ROADHAUL`)** | `src/ops/sites.ts:576-646`, `src/ops/nodes.ts:775-825` | **DO-NOT-CHASE (`#310`, reverted clean):** Cold `500+3500t` R5 **`-11.48 NV@3`** (`~35.5k`), R6 **`-12.60 NV@3`** (`~31.5k`), R7 `-0.15`; Post-buildout `4000+3500t` R5 **`+0.14 NV@3`** (`~40.8kt` payback!), R6 **`-2.25 NV@3`** (never pays back!), R8 `30-60kt` payback. Do not pave plain cross-room roads in `3x3-v2`. | **DO-NOT-CHASE (`#310`)** |
| 31 | **`MOVE-EXIT-ROUTE` + `HAUL-ROUNDTRIP-RETIRE`** | `src/ops/ops.ts:219-292,956-957`, `src/ops/kinds.ts:442-444` | **`r7-rot-icpu-diag` (`#311`, 3d `500+3500t` on `5e09fbe`):** (a) `nextExitToward` ignores `(x,y)` and routes `W0N2->W1N1` via `W1N2` (`+17..22` tiles) & `W2N0->W1N1(2,21)` via `W1N0` (`+24` tiles); (b) `lastTrip` checks `1*tripTicks` even when `carried===0` at `toNode` (dying haulers walk out empty & die loaded). **R7 `44.15->44.92 (+0.77, 3/3, iCPU -0.218, rot -1.68)`**, **R8 `62.94->64.65 (+1.71, 3/3, CP +1.19, iCPU -0.175, rot -1.33)`**. | Queued (next session) |
| 32 | **`RESERVE-CLAIM-SCALING` + `RESERVE_CUSHION=1500`** | `src/ops/planner.ts:1461-1468,1778-1780` | **Merged (`556c240`, `55ff6b3` + `09aff09`, pending Stage 2 `board:v2`):** scaled `resBody` to `3C3M @ >=2500` (RCL7; R5/6 stay `2C2M`) and `6C6M @ >=10000` (RCL8) with uniform `RESERVE_CUSHION=1500`. `ops-multi-spawn` updated to count active `o.spawning` fabrication ticks (active busy ticks `2047->2054`, R8 single `+3.55 e/t`!). | **Merged (`556c240`)** |
| 33 | **`TRAFFIC-MINERAL-ANCHOR`** | `src/ops/traffic.ts:47` | **`STA-AUDIT-A89` (`#17`, `#23`):** `isMiner` checks `mine:` only, missing `mineMineral:` so parked `40W10M` mineral miners get cost `24` and can be displaced by haulers. Fix on `fix/traffic-mineral-anchor` (`e900710`), awaiting Stage 1. | **Stage 1 queued (`e900710`)** |
| 34 | **`OPS-MINERAL-ANCHOR` (follow-up)** | `src/ops/ops.ts:114,1042,1241,2264` | **`#23` follow-up:** `ops.ts` also checks `job.startsWith("mine:")` without `mineMineral:`. Latent `stock.ts`/`planner.ts:3607` `savesEnergy` note from `#17` only affects terminal/lab rooms. | Queued (after `afd8a3d`) |

**DO-NOT-CHASE (from `ms-rcl58-v2` `#63`, `ms-rcl58-v3` `#124`, `ms-rcl58-v4` `#187`):**
- **`MS-W612-FAR` at `P_cpu=3.0` (`docs/attempts/ms-w612-far.patch`):** `5W6C1M` + `6C6M` haulers across 12 remotes raises creeps `25->54`, `iCPU 6.25->13.75/t` (`+22.50 e-eq/t`) -> **`-26.06 e-eq/t`** before rot (`~-12.3 NetVal@3/t` even at 0 remote rot).
- **`BANK-1` (`planner.ts:1472`):** `3x3-v2` RCL8 (`105k->~415k` in 5kt) never nears `storageFree<10k`; forced `@988k`, `keepCrews` prevents `3->22->1` oscillation.
- **Naive `4C4M` reserve without `RES-EARLY` burst smoothing:** `-15.83 NetVal@3/t` (RCL7) / `-4.33` (RCL8) in 1.5kt A/B.
- **Remote miner `5W2M`/`5W3M`:** saves only `-0.02 e/t` energy and `<0.1 iCPU/t` (`~+0.25 NetVal/t`).
- **Blind `HAUL-PICKUP-BATCH` `minPick=200`+`waitMin=200` (`ops.ts:328,356,1055`, `#124`):** regressed **R5 `-3.74` (`rot +1.23`), R6 `-4.15` (`rot +2.19`), R7 `-0.03` (`rot +2.32`)** (only `adjMin=50` when miner live is safe).
- **Ungating RCL6/7 mineral `H` (`sites.ts:650`, `#124`):** RCL6 `18W5M` nets **`~-6.0 NV@3/t`** (`5kt` payback + `-8 e/t` CP eviction); RCL7 (`storage=0`, `94-98%` busy) evicts `75W` upgraders. Keep `rcl>=8 || (spawns>=2 && exts && storage>=6k)`.
- **`10W1M` miners (`#124`):** saves `0.10 iCPU/t` (`+0.30 e-eq/t`) vs `+0.345 e/t` body + `+5` spawn parts -> **`< -0.05 NV@3/t`**.
- **`traffic.ts` `fillerYield` (`#124`):** **RCL8 `-7.93 NV@3`, `iCPU +0.280`** + cycle risk; `reusePath: 2` around `storage`: **RCL6 `-4.85 NV@3`**.
- **`RCL7-FILLER-CAP2` (`sizing.ts:216` `3->2`, `#187`):** RCL7 **`-3.15 NV@3` (`cpSust -3.29, rot +0.68`)** — 2 fillers starve 2 spawns on 100e ext.
- **`MINER-REPLACELEAD-10` (`planner.ts:1628` `35->10`, `#187`):** RCL6 **`-7.38 NV@3`**, RCL7 **`-4.05`**.
- **`HAUL-TOPUP-BATCH` at RCL5–6 (`min=250` on `carried>0`, `#187`):** RCL5 **`-4.42`**, RCL6 **`-2.59`**.
- **`REMOTE-SWAMP-EXIT-MATCH` R5–6 (`sites.ts:624`, `#187`):** `0.00` diff (`corridorTiles` `swampCost=5` already detours).
- **RCL8 `labs`/`terminal`/`boosts` in `3x3-v2` (`#187`):** only `H` mineral exists, terminal costs `100k`, `up=15.00/t` already at cap.
- **RCL7 `spawnLink` vs 3rd relay (`sites.ts:376`, `#187`):** `0.00` diff on `3x3v2-rcl7.json`.
- **`N1-PICKUP-ZERO-DECAY` (`ops.ts:350`, `adjMin=15->10|1`, `#229`):** achieves 0 tick-1 decay in FastSim (`R8 dRotB -1.49, dCP +1.45, diCPU +0.385, dNV3 +0.30, dNV6 -0.86`), **but** R5 `-0.60`, R6 `-0.19`, R7 `-1.38`, mean **`-0.47 NV@3`** (`adj1 -0.42`, all 4 neg at `P_cpu=6` `-0.57..-2.91`). Keep `adjMin=15`.
- **`REPAIR-TIER1-SWAMP` (`nodes.ts:967`, `kinds.ts:340`, `527cbed` reverted):** elevating `hitsMax>5000` swamp roads at `50%..95%` into Tier 1 above `<50%` plain roads (Tier 2) regressed **R5 `-1.58 (0/3)`**, **R7 `-2.26 (0/3)`**, **R8 `-4.62 (0/3)`** (`docs/attempts/repair-sticky-scoped.patch`). Do not elevate `50%..95%` swamp roads above `<50%` plain roads.
- **`ms-rcl58-v5` (`#259`) DO-NOT-CHASE:** R8 `v4_r400` (`linkFed=false`+`RELAY_SHOT_MIN=400`, `-0.02 NV@3`, `-2.67 NV@0`); R8 `1x23C->spawn` (`-2.44/-1.90 NV@3`); R8 `rawNeed<=20` uncapped (`-0.80 NV@3`); R8 `cap16` alone without `400/200` (`-0.04`); R8 `res1500` alone (`-0.12`); R7 `maxb1_stor`/`res1500`/`combo_no_res` alone (`-1.56/-0.66/-0.15` — MUST ship together); R7 `up_scale85` (`-6.99 NV@3`); R5/6 `up2c` alone (`-0.23/-3.77 NV@3` — gate `2C` at `budget>=5000`!); R5/6 `relay400_only` (`-0.06/-0.20`).
- **`CTRLLINK-DRIBBLE-R56` (`!toNode.linkWired` gate, `#278`):** strict no-op at R5–R8 steady state (`unwiredNearSmall: 0` on R5/R6/R7, exact `+0.00` on all 4 rungs). Do not retry `!linkWired` gating.
- **`r5-source-admit-diag` (`#299`) DO-NOT-CHASE:** `UPNET_SS` (subtracting `~5.5 e/t` upgrader body cost from `combinedCtrlEt` at `planner.ts:2471`: `NV@3 -0.01`, `rot +1.21`); `upSpawnReserve` (`0.0688` is accurate); `src9` unpaved `1C:1M` (`~104.5%` of 1-spawn); `admitSpawnCap 0.98->1.00` (`+0.0067 p/t` only, still short & risks RCL6 flip).
- **`r7-rot-icpu-diag` (`#311`) DO-NOT-CHASE:** `REPAIR-LOCAL-STICKY` (within-tier sticky/nearest: R7 `-0.01`, R8 **`-2.37 NV@3`**); `R7-UPGRADER-CARRY-CPU` (`2C` @ `work>=10`: R7 **`-1.05 NV@3`**); `R8 4C4M` reserve (`+0.14`, dominated by `6C6M`); `HAUL-PICKUP <50e` (confirmed `adjMin=15` physics floor).

---

## 3x3-v2 High-RCL Leads (from `3x3-v2` realistic 14-source benchmark on `d6f3a3f` / `0caafef`, 2026-12-26)

Original baseline (`base-d6f3a3f`, 3-draw steady-state board `records/v2-board-steady-base-d6f3a3f.json`, `P_cpu = 3`; see `Active Track` above for `3fe7a65` numbers & `ecbda4d` refresh):
- **RCL5:** `NetVal@3 = 25.33 (±1.00)`, `CP_sust = 41.70`, `iCPU = 5.46/t`, `rot = 11.76/t`, `busy = 90%`
- **RCL6:** `NetVal@3 = 31.25 (±0.23)`, `CP_sust = 48.67`, `iCPU = 5.81/t`, `rot = 7.63/t`, `busy = 88%`
- **RCL7:** **`NetVal@3 = 24.34 (±0.96)`** (drops below RCL5 & RCL6!), `CP_sust = 48.49`, `iCPU = 8.05/t`, `rot = 16.85/t`, `busy = 97%`
- **RCL8:** `NetVal@3 = 46.74 (±0.84)`, `CP_sust = 70.76` (`cp = 12.56 / 15.0`!), `iCPU = 8.00/t`, `rot = 23.85/t`, `busy = 56%`
- Organic `@200k`: `9.12M` raw / `5.13M` CPU-net, `0->RCL8 = 343.2k`.

| Id | Surface | Mechanism & Exact Seam | Measured Gap | Status |
|---|---|---|---|---|
| V2-HAUL-SPLIT | `src/sizing.ts`, `src/ops/planner.ts`, `src/ops/sites.ts`, `src/ops/offers.ts` | When `flowEt` exceeds one max-sized hauler (`25C25M` at `d >= 63` or budget-capped at RCL2-6), `pushHaulCand` (`planner.ts:892`), `scoreRelayLeg` (`planner.ts:1136`), `haulCostFor` (`sites.ts:230`), and `trips` (`offers.ts:112`) clone `count` copies of the max body (`2x25C25M = 50C` / 100 parts for `d=64/65` needing `26C`, and `d=79` needing `32C`). **Fix:** `haulerFleetFor` in `src/sizing.ts` splits carry evenly across `count` bodies (`2x13C13M`, `2x16C16M`, `2x19C19M`) while preserving `sizeDist` headroom on `count === 1`. | Organic `3x3-v2`: **RCL7 `+9.92 CP/t` / `+7.52 NetVal@3`** (`26.29->33.81`, `50/50 ext, 4/4 links`!), **RCL5 `+0.98 NetVal@3`** (`rot -2.98`), **RCL8 `+1.31 NetVal@3`** (`rot -1.61`); 3-draw board on `3fe7a65`: RCL7 **`+10.79`** (`24.34->35.13`), RCL8 **`+1.19`** (`46.74->47.93`) | **Merged (`0b12683`)** (bundled with `V2-REMOTE-WORK-FALLBACK` & `V2-UNMINED-REMOTE-BUILD`) |
| V2-REMOTE-WORK-FALLBACK | `src/ops/planner.ts` (`workmanBody` fallback) | **Remote generalist `2xWork(5W5C)` trap:** When a remote source's specialized `mine+haul` chain exceeds `maxSpawnLeft`, `evalSourceChain` returns `null`, falling through to `workmanBody` (checking `spawnCapPartsEt` instead of `admitSpawnCap`) and spawning `2xWork(5W5C10M)` (`40` parts for `3.4 e/t` across 50–95 tiles) at RCL5, RCL6, and RCL7. **Fix:** gate `work` fallback on `src.room === roomName`. | Eliminates `40`-part remote `work` drain across RCL5–7 (recovered `+1.84 NetVal` RCL5 + unblocked RCL6) | **Merged (`0b12683`)** (`hauler-fleet-split.test.ts` regression test) |
| V2-UNMINED-REMOTE-BUILD | `src/ops/planner.ts` (`buildSupply`) | **Unmined remote `buildSupply` gets `availEt = Infinity`:** When a remote road's source (`site.forNodeId`) has no active haul op (`tapOf(beside.id) === undefined`), `feedFrom(site, beside, residualEt, undefined)` defaults `availEt = Infinity` (`61 e/t`), hiring `3xB(5W6C11M)` (`66` parts) to sit forever at an unmined remote source and starving RCL6 upgraders (`5x15W -> 1x15W`, `-14.43 NetVal`). **Fix:** return `null` from `buildSupply` when `site.room !== roomName` has no active `tap`. | Recovered **`+9.0 NetVal@3`** on RCL6 (`16.82 -> 25.81`) | **Merged (`0b12683`)** (`hauler-fleet-split.test.ts` regression test) |
| V2-R6-CTRL-LINK-JAM | `src/ops/planner.ts` (`pickSpawn` / `SINK-HIRE`), `src/ops/sites.ts:520-562` (`remoteRoads`) | **1-spawn RCL6 `ctrlLink` jam at `mines=9` + low-ROI remote swamp roads:** Admitting a 9th remote source (`src9@W0N1`, `2x12C`) on 1 spawn at RCL6 pushes `spawnBusy` to `92%`, where `keep-producers-alive` starves `upgrade` renewals down to `20W` (`1x15W + 1x5W` reassigned builder). Once live upgrader WORK drops below the `29 e/t` relay inflow, `ctrlLink` fills (`770/800`), both relays jam (`800/800`), 3 relay haulers stall full, and remote rot spikes (`7.63 -> 11.95/t` on `3fe7a65`, `NetVal@3 31.25 -> 25.81`). Separately, `remoteRoads` (`sites.ts:520-562`) draws a straight Chebyshev line ignoring walls and opens `13,500e` (`20,455t` payback!) swamp roads on marginal 9th sources. **Fix:** split into **Part A (`planner.ts`)** prioritizing `upgraders-for-direct-drop` when `ctrlLink >= 400` / relays back up (`SINK-HIRE` seam), and **Part B (`V2-R6-REMOTE-ROADS`, `sites.ts`)** requiring walked paths + tighter payback cap. | **`+5.4+ NetVal@3/t` at RCL6** (verified on `3fe7a65`; re-check on `ecbda4d`) | **Open — Active Queue #2 & #4** (verified on `3fe7a65` board & `3x3v2-rcl6-ss.json`) |
| V2-RELAY-CAP-SYNC | `src/ops/placement.ts:648-718`, `src/ops/planner.ts`, `src/ops/sites.ts:195-223` | **Relay placement vs admission mismatch + duplicate adjacent relays:** `computeBestRelaySpot` (`placement.ts:696`) budgets `linkCapEt = 800 / linkRange` (no `0.8` factor) and has no exclusion radius against existing `graph.relayNodes`, while `scoreRelayLeg` enforces `maxRelayEt = 0.8 * (800 / linkRange)`. On `3x3-v2`, `placement.ts` placed `southRelay(24,47)` at `r=33` expecting `24.24 e/t` (2 south sources), then `planner.ts` capped it at `19.39 e/t < 20` and rejected `W1N0(34,28)` (forcing a `d=79` direct haul at RCL7). Because that leg stayed un-relayed past `(24,49)`, RCL8 then built a duplicate adjacent relay at `(23,47)` right next to `(24,47)` (and `(47,12)` + `(47,18)` east) instead of covering west remotes (`W2N1`/`W2N2` `d=95`). **Fix:** align relay capacity factor (`0.8 * 800 / r`) between `placement.ts` and `planner.ts` (places `southRelay` at `y=46`, `r=32`, `20.0 e/t` -> admits both south sources on 1 link at RCL7) and enforce minimum separation / existing-relay coverage in `computeBestRelaySpot`. | Unblocks 2nd south relay source at RCL7 (`d=79 -> d=58`), frees a full RCL8 relay slot for west choke | **Open — Active Queue #3** (verified on `3x3v2-rcl7-ss.json` & `3x3v2-rcl8-ss.json`) |
| V2-R8-HUB-TELLER | `src/ops/planner.ts` (`spawnNode.post` teller), `src/sizing.ts`, `src/ops/ops.ts` | **RCL8 `spawn.link` teller throat bottleneck & 4-relay hub overload:** On `3x3v2-rcl8-ss.json`, all 4 relay links route to `spawn.link` (`29.1 + 19.4 + 29.1 + 19.4 = 97.0 e/t`) while `spawn.link` must also send `15 e/t` outbound to `ctrl.link` — all behind a single hardcoded `1x6C` (`300e`) post teller (`spawnNode.post ? { work: 0, carry: 6, move: 0 }`). Draining an `800e` volley takes 3 ticks while 4 relays fire every ~3 ticks, blocking both incoming relays and outbound `ctrl.link` refills. Result: **`23.34 e/t` rot** on `3fe7a65` (`W0N2: 5.84`, `W1N1: 4.71`, `W0N1: 2.52`) and **`12.56 / 15.0 CP/t`** despite `399k` banked and `54%` spawn busy. **Fix:** (a) size hub teller to `spawn.link` throughput (e.g. `16C` / `portTenderBody(linkFlowEt)` for 1-tick `800e` drain) and/or (b) route 1 relay (`<=15 e/t`) directly to `ctrl.link` at RCL8 so `spawn.link` isn't both 4-way sink and `ctrl` sender. | **`+2.4 CP/t` + `-10..15 e/t` RCL8 rot** (`+12..17 NetVal@3/t` at RCL8!) | **Open — Active Queue #1** (verified on `3fe7a65` board & `3x3v2-rcl8-ss.json`) |
| V2-R7-BUILDOUT-SPILL | `src/ops/sites.ts`, `src/ops/planner.ts` | **RCL7 buildout spillover (`10.55 e/t` in steady state) & late `spawnLink`:** On `d6f3a3f`, `W1N1` still had only `45/50` extensions and `3` links at `t=39,510`. With `V2-HAUL-SPLIT`, organic RCL7 now finishes **`50/50` extensions and `4/4` links** inside the 3,000t transition (`NetVal@3 26.29 -> 33.81`). | Resolved by `V2-HAUL-SPLIT` (keep watching swamp road priority in `sites.ts`) | **Merged (`0b12683`)** |
| V2-R8-SINGLE-UPGRADER | `src/ops/ops.ts` (`planUpgraders`), `src/ops/planner.ts` | **RCL8 spawns `2xU(8W1C)` instead of `1xU(15W1C)`:** On `3x3v2-rcl8-ss.json`, `sink(parked)` hires `2xU(8W1C @ ctrl)` (`0.50` intent CPU/t) instead of a single `15W1C` (`0.25` intent CPU/t, exact `15 CP/t` cap). Verify whether `15W1C` (or `15W2C` for 6-tick link buffer) sustains `15.0 CP/t` on `ctrl.link` while saving `~0.25 iCPU/t` (`+0.75 NetVal@3/t`) and 1 creep. | **`-0.25 iCPU/t` (`+0.75 NetVal@3/t`)** at RCL8 | **Open — Active Queue #6** (verify `1C` vs `2C` withdraw cadence) |

## Archived Handoff (post-`3d44055`, 2026-12-26 — superseded by `Active Track` above)

- **Historical note:** Items 1–6 below (`audit-rungs`, `EB-3`, `OPEN-6a`, `OPEN-4`, `L2`, `OPEN-7`) are all **merged**; `HEAD` is now `ecbda4d` (`3x3-20k` `1,163,857`, `3x3-rcl5-8` `eff=99.03`). Keep only the parked watchlist below for reference.
- **Historical `3d44055` state:** `typecheck` 0 errors, `lint` 0 errors / 25 warnings, `build:ops` pass, `test:fast` `169/169`, `60/60` world suites (`3x3-20k` `996,974` on `6535af8`; `3x3-rcl5-8` `79.38` eff on `f55aa32`).
- **Extra bodies snapshot (`9224c64` → `6535af8`):** overall lost body-ticks `25.2% → 23.5%`, `bodies/wanted` `1.02 → 0.95`, RCL3 fillers `2.34 → 0.97` (lost `49.2% → 33.9%`), RCL4 fillers `1.94 → 1.73` (`34.1% → 20.3%`), RCL5 fillers lost `24.1% → 16.1%`, `t13001` orphan ticks `2,128 → 452` (`-79%`, cargo `-90.4%`).

**Historical items (all merged except parked watchlist):**
1. ~~Run `scripts/audit-rungs.js` on `3d44055`~~ — Done (`0498601`..`ecbda4d`).
2. ~~`EB-3` (`OPEN-3b`, `src/ops/planner.ts`)~~ — Merged (`a66e31e`).
3. ~~`OPEN-6a`~~ — Merged (`0b55106`); `OPEN-6b` deferred with RCL 1–4 Opening.
4. ~~`OPEN-4` (`src/ops/planner.ts`)~~ — Merged (`7769f52`).
5. ~~`L2` measure-only (`src/ops/nodes.ts`, `src/ops/paths.ts`)~~ — Merged (`82194cd`).
6. ~~`OPEN-7` (real-engine cold-start bridge starvation)~~ — Merged (`7cb572c` / `5058daa`; real-engine `v2-cold-start` PASS at `RCL2=573`).
7. **Watchlist / parked patches (do not blindly re-apply):** `docs/attempts/l1-dropedge.patch` (`-20.6k` `7C→9C` spawn contention), `docs/attempts/l2-corridor.patch` (`-5.5k` / `-1.65 eff`), `docs/attempts/perf6-filler-spread.patch` (`-9.79 cp/t` RCL6, `-5.75 cp/t` RCL5; fix slot/goHome without starving RCL5–6 upgraders if revisited), `docs/attempts/w6-18b-reserve.patch` (`-33.4k` `3x3-20k` / `-3.21` eff; see `W6-18b` v2 guidance).

## Plan vs reality leads (measured on `8f63534`, 2026-12-26)

**Goal (owner 2026-12-26):** upgrading and building is the only goal; everything else is there to support it.

Per tick, one run per window. *Possible* is what the plan mines less its bodies; *real* is upgraded + built.

| World | Ticks | Possible | Real | Rot at hub | Upgraders staffed | Spawn booked / busy |
|---|---|---:|---:|---:|---:|---:|
| `W43N23` | 2,000-4,000 | 41 | 17 | 13 | 61% | 102% / 89% |
| `W43N23` | 5,000-8,000 | 46 | **6** | **27** | **10%** | 99% / 77% |
| `W3N5` | 2,000-4,000 | 35 | 13 | 6 | 73% | 98% / 89% |
| `W3N5` | 5,000-8,000 | 36 | 23 | 1 | 78% | 95% / 81% |
| 3x3, 4 stages (`t7601`, `t13001`, `rcl5`, `rcl6`) | +1,500-4,500 | 81 | 66 | 0-3 | 78-94% | 94-98% / 86-91% |

Miners are 94-100% staffed everywhere. Upgraders and builders get what spawn time is left.
Judge real rooms on several starts: over four, two equal bots differed by up to 13 on the four-room total at 8,000 ticks.

| Id | Lead | Mechanism & seam | How sure |
|---|---|---|---|
| SINK-HIRE | **Hire who spends the pile before who adds to it** | `pickSpawn` (`src/ops/planner.ts`) ranks replacing producers above new builders and upgraders, so in `W43N23` energy piles up at the hub while the crew to spend it waits. **Idea:** while the hub holds more than one refill (`bankFlow > 0`), the next hire is a builder or upgrader the plan wants, and a producer's replacement waits. Changes who is hired next, not the plan. Overlaps HIRE-1, W6-18b, and `V2-R6-CTRL-LINK-JAM`: same function, same spawn time; do not run them in parallel. **Proposed checks:** a failing `W43N23` / `3x3v2-rcl6-ss` case first; `board:v2` RCL6 recovered (`>= 31 NetVal@3`); real rooms better over 4 starts; `3x3-20k` no worse over 4 starts | **Open — Active Queue #2** (gap measured; fix not tried) |
| PLAN-OPT | **Draft the whole plan per number of sources and keep the one that upgrades and builds most** | Tried on the old base in `ccfdeb0`, reverted in `3c53dae` (`3x3-20k` 1,006k against 1,031k, mean of 4 starts). It picked the right number of sources (9-10 at `3x3-t13001`), but the plans promised about 72 e/t where 56 arrived. Retry once creeps follow the plan (SINK-HIRE). Red test: `plan-balance.test.ts`, plans book 101% of the spawn | Deferred (retry after SINK-HIRE) |
| MS-RCL78-1b | **`MS-RCL78-1` is red again** | `ops-rcl78-routing`: 2 new extensions in 2,000 ticks, needs 3. Red on `76db8f6` too; green in `8649c3b`, which held master up to `622e204`. | **Resolved** (verified `test/world/ops-rcl78-routing.test.ts` 3/3 passing on `3fe7a65`, 53s) |

**DO-NOT-CHASE:**
- **Reserving the builders' spawn time while energy is banked:** real rooms gained (4,000 ticks: 38.2 against 31.6), but `3x3-20k` lost 3.5% (mean of 4 starts), and it broke `ops-multi-spawn` and `ops-spawn-headroom`.
- **Lowering `SPAWN_HEADROOM` for small rooms:** real rooms gained, `3x3-20k` lost about 3.5%.

## Wave 10 Leads (from `ms-post-w618` burst on `0498601`, 2026-12-26)

Regime summary: RCL5 (`69.8`, 66.2% yield), RCL6 (`70.4`, 66.8%), RCL8 (`147.5`, 64.1%) are tight; **RCL7 (`99.8`, 54.0% yield, `rot=25.73/t`, `build=6.62/t`)** is the lone leaky rung. Finish this final surgical Phase 1 wave (`3x3-20k > 1M`, `RCL5-8 eff ~95-100`, `0->RCL8 ~180k`), then evaluate pivoting to Phase 2 (GCL2+ `claim`/`bootstrap`/`STRUCTURE_TERMINAL`+`terminalSend` + `4x4` empire telescope).

| Id | Surface | Mechanism & Exact Seam | Measured Gap | Status |
|---|---|---|---|---|
| MS-CTRL-SPOT | `src/ops/placement.ts`, `nodes.ts`, `kinds.ts`, `ops.ts` | (1) `placement.ts:374-390` `rangeBonus=0.5 < 1.0` always loses to `-d_r3`, landing `controllerContainer` on 3-slot `r=3` corner `(22,13)` instead of 8-9 slot `r=2` `(25,12)`. (2) `nodes.ts:884`, `kinds.ts:307`, `ops.ts:1103` skip home `STRUCTURE_CONTAINER` repair (`250k->0` in RCL7 -> `15k` rebuilds + dead `controllerContainer` -> 16-tile pile scatter `6.90 e/t` = 86.5% of W1N1 rot!). (3) `ops.ts:838-845` drops overflow on any `nodeRange<=2` tile instead of one fixed tile. | **`+5..8 e/t` (`+5..7 CP/t` RCL7)**; cuts `W1N1` RCL4 rot (`4.72/t`) & `K01` crowding | **Merged (`17d30f3` + `e8dde74`)** (`W1N1 ctrl` rot `85.3k->51.5k`!, `K01` `5.51->3.05`) |
| MS-SIZING-R7 | `src/sizing.ts` | (1) `upgraderBody` (`sizing.ts:201-206`) hardcodes `1M`, so `15W1C1M` crawls `16.4%` of life (`fat=24..30`); `15W1C2M` yields `1,142 vs 1,106 CP/part` (`+3.2% CP/part`, `+5.9% CP/e` at `d=15..16`). (2) `builderBodyFor` (`sizing.ts:227-251`) caps at `5W6C` (`1,350e` of `5,600e`), taking `1,160t` for `Spawn2` & spilling `20k` into RCL7 steady state. | **`+3.4 CP/t` RCL7** + clears `~700t` `Spawn2` delay (`~24k CP`) | `builderBodyFor` **Merged (`dc0c213`)** (`R7 builtSs 6.6->3.24`, `rot 25.73->20.27`); `upgraderBody` `2M` deferred to `planner.ts` |
| MS-LINK-WASTE | `src/ops/sites.ts` (+ `planner.ts:252-274,1370-1438`) | (1) `sites.ts:242` clamps `sourceLinks` `gainEt` up to `Math.max(0.4, ...)` (10x true `+0.04 e/t`), letting `src:0016` (9 parts) steal link slot #3 at RCL6 and lock out West relay `(2,25)` (106 parts) until RCL8. (2) `sites.ts:150` drops diagonal rooms from `relayLegs`. (3) **`rehireHaul` / multi-hop relay fix (`planner.ts`, `RELAY-RESIZE`):** **Merged (`efff8da`)** (`R5-8 eff=94.26`, `0->RCL8=187.6k`). (4) **`sites.ts` (`LINK-WASTE-V3`):** **Merged (`f76625c`)** (`3x3-20k` **`1,080,195`**, `+32,277`, CP `900,095`, `W1N1 ctrl 48.3k`). | **`+10..20 CP/t` RCL6-8** (~60+ freed spawn parts!) | **Merged (`efff8da` + `f76625c`)** |

**DO-NOT-CHASE (from `ms-post-w618` burst):**
- **RCL8 1M Storage Cap Overflow (`270k->936k`):** Already solved (`planner.ts:1024,1084-1091` `canBankChain`; 400t probe at `999,500e` -> `0` bank ground piles).
- **RCL7/8 Remote Rot (`15.76/t` RCL7, `18.37/t` RCL8):** Physics floor (`ceil(e/1000)>=1 e/t` across ~18 bare remote sources = `0.73-1.06/t` each).
- **Reviving `W1N1(22,13)` container WITHOUT fixing `placement.ts:384`:** Falsified (`upgraded 104.60->99.96/t`, `contFullT=93%`, 3-slot `r=3` corner).
- **`3x3-20k` `W1N2 10,40` (`001e`) `41,959` rot (`peak 6,269@t14301`):** `planner.ts` RCL4 `spawn<->ctrl` flip-flop (`t11.1k..13.8k`) + `wantedBodies=0` drops; handle inside `planner.ts` after `eb3-sink`.

## Wave 11 Leads (final surgical Phase 1 wave from `ms-post-w10` burst on `7769f52`, 2026-12-26)

Regime summary: `3x3-20k` **`1,080,195`** (CP `900,095`, rot `11.5/t`), `3x3-rcl5-8` **`eff=94.26`** (`0->RCL8=187.6k`, sust `67.51/67.64/114.89/148.37`, rot `14.53/t`). Finish these 3 surgical leads to cross `>1.13M` (`3x3-20k`) and `eff ~100` (`0->RCL8 ~178k`), then pivot to **Phase 2** (`GCL2+` `claim`, spawnless `bootstrap`, `STRUCTURE_TERMINAL` + `terminalSend`, `4x4` empire telescope — ~60% of plumbing already exists in `nodes.ts:443`, `placement.ts:36`, `main.ts:77-94`, `fastSim.js:920`).

| Id | Surface | Mechanism & Exact Seam | Measured Gap | Status |
|---|---|---|---|---|
| ROAD-BLOCKS-CTRLLINK | `src/ops/sites.ts:384` (and `:274,277`, `nodes.ts:872-873`) | **CRITICAL (hidden by stale `test/fixtures/3x3-t20000.json`):** `roads` `kept` omits `placement.controllerLink` and `placement.sourceLinks`. In `3x3-7769f52.jsonl`, `build:W1N1:23,12:road@t12001` permanently bricks `ctrlLink` (`link:0019->spawn` fires 3/30 windows = `0.12 e/t`, `W1N1 ctrl` rots `8,683e` in `t17k..20k`, `peakAvg=11,787@t17601`). Will brick every Phase 2 colony that paves roads before RCL5. | Unblocks RCL5+ `ctrlLink` & relays (`W1N1:23,12:link` @ `t16282`, `link 1.99 e/t`) | **Merged (`62c7ffd`)** |
| RCL4-DEAD-MINER-STARVE | `src/ops/planner.ts:1194-1198,1292,2369-2376` | Evicting `0027` (`t6850..7850`) and `000e` (`t7701..7801`) during ext/storage bursts kills live miners; then `keep-producers-alive` checks `staffOf(op,0) > x.have` (`0 > 0 === false` once dead!), dropping a `550e`/`10 e/t` miner to priority #5 `rule=expand` behind `one-of-each-sink` (20 reserves=`22.1k e`), `upgraders-for-direct-drop`, `build` `have=2/3`, and its own expiring `1300e` hauler. | `3x3-20k` **`+58,862` (`1,124,612`)**; 5-way ablation (`#136`) proved all 3 parts net-positive on `964eaec` | **Merged (`9849701`)** |
| RELAY-POST-ADMIT | `src/ops/planner.ts:1185-1398,1319,1432-1537` | Inline `scoreRelayLeg` in `evalSourceChain` (`-18 net LOC`, real `graph` dist) + `ctrlLinkRelayCapEt = ctrlLinkSharedCapEt - SOURCE_RATE` (`50` vs `30` at RCL7). | **`3x3-20k 1,148,539` (`+23,927`); `R5-8 eff 98.47` (`0->RCL8=180.4k`, R7 `121.17`)** | **Merged (`964eaec`)** |
| RELAY-CTRL-DRAIN | `src/ops/{ops,kinds,types}.ts` | `+7 LOC`: per-tick `linkInflowEt` + `linkUnderstaffed` target `Math.max(30, Math.ceil((inflowEt ?? 30) * 1.15))` + `!storeRingFull(link.room, link)` guard (`!linkWired` in `depositLink` & drain-to-0 falsified by ablation). | **`R5-8 eff 98.97` (`+0.50`, `0->RCL8=179.6k`, rot `19.18->17.89/t`, R7 trans `66.92`)** | **Merged (`cdf4543`)** |

**DO-NOT-CHASE (from `ms-post-w10` burst):**
- **`upgraderBody 2M` (`15W1C2M`) at RCL7/8:** On 18-tile spine road from `Spawn2`, `14W1C1M` commute is `64..71t` (`arrivalTtl=1,428..1,435`, NOT `225t` off-road); `+1M` saves `~32t` (`+2.2%` TTL) for `+6.25%` parts -> **`-3.8%` CP/part & `-1.1%` CP/e** (even from `Spawn1` road `d=15`: `1,217.6` vs `1,200.0 CP/part`, `-1.4%`).
- **RCL7 `18.68/t` & RCL8 `20.22/t` rot:** 600t RCL7 SS probe splits `W1N1=3.64/t`, `Remotes=17.03/t` (`82.4%`, `0.81..1.57/t` across 17+ bare remotes = `ceil(e/1000)>=1` physics floor).
- **Larger RCL7 `resBody` (`4C4M` vs `2C2M`):** Energy & parts per reserve-tick are strictly linear in `CLAIM` (`650/arrivalTtl`), saving `0.0 e/t`.
- **RCL5 dip `69.59->67.51`:** Caused by `CTRL-SPOT-2` container repair (`repairedSs +0.28`, `1.6%` spawn -> `harv -1.12`) + `bufDeltaSs -0.62` (`storageStart 0 vs 2062`), needed to stop RCL6-7 container decay.

## Explorations / Spikes

| Id | Surface | Idea & Hypotheses to Test | Status |
|---|---|---|---|
| MS-SOURCE-ROT | `src/ops/{nodes,planner,sites,main}.ts` (`spike/source-rot-history` @ `9c1751a`) | **User idea (2026-12-26), spiked (`#150`):** Baseline source rot is 81% of 3x3 rot (96–99% RCL5–8), bare floor `0.8–1.1 e/t`, outliers `1.5–3.1 e/t` (`W2N4 16,29 = 2.27 e/t`). 4-lever ablation (`1.5k/5k/15k` + topoReset, `~41 B/src`, ~0 CPU): **A1** ranking inversion/churn (`-4.01..-20.63`), **A2** 1-spawn knee (`R6 -6.06..-7.36`, `R7 +1.44`), **B_REM** 25k+0.5/t payback lag (`R5 -2.30`), **C** discrete-upgrader cliff (`-1.09..-2.78`), **15k** stale inertia (`-12.57` vs `1.5k -10.23`, `+1.05` w/ topoReset). Only **passive telemetry (5k EWMA + topoReset)** and **`B_SAFE`** (home floor `>=1.0`) are regression-free (`0.00` delta). | **Spike done (`9c1751a`, DO-NOT-CHASE closed-loop)** |
| SAME-TICK | `src/ops/{ops,kinds}.ts` | **`B_H1H2_F1` merged (`ff71bd7`, `554273d`; full `B1-B3`/`R1-R3`/`W1-W4` kept on `fix/same-tick-ops` `4f80ad7`):** `H1+H2` hauling + `F1` filling + `roadMoveOpts(expectedEnergy)` + `noteIncomingLinkShot` + `chokedByStationary`. **`3x3-20k = 1,163,857` (+15,318, rot `9.98/t`)**, **`R5-8 eff = 99.03` (`0->RCL8=179.5k`, rot `16.00/t` low, R5 `73.75`, R6 `73.01`, R7 `117.87`, R8 `147.47`)**. Follow-up: isolate `B1-B3` vs `W1-W4` on RCL5–7 (`A_F1_B_W` showed `R7 123.05`). | **Merged (`ff71bd7`)** |
| RES-EARLY | `src/ops/planner.ts:1393-1410,2438-2450,2541-2561` | **User idea (2026-12-26):** Remote room reservation (`5,000t` cap) acts as a **spawn-time battery** because a `2C 2M` reserver (`12` spawn ticks, `600t` TTL) banks the exact same `+(claim - 1) * arrivalTtl` (~`+550` net ticks) with **zero wasted energy** whenever `remTicks + netGain <= 5000` (e.g. `<= 4,400t`). Currently `planner.ts:1394` uses a rigid `remTicks >= 3500 ? 0 : 1` cliff and `pickSpawn` treats `reserve` as rule-2 urgent regardless of bank height. **Two complementary levers:** (1) **Opportunistic early spawn in idle valleys:** when `pickSpawn` would otherwise return `null` (spawn idle + energy full, like `earlyVital` at `:2558`) and an active remote controller has `remTicks + netGain <= 5000` with no live reserver, spawn its reserver early to recover otherwise-lost idle spawn ticks; (2) **Peak-deferral:** when `remTicks` is comfortably cushioned (e.g., `> 1,500–2,000t`), drop `reserve` behind busy-peak miners/haulers/upgraders so reservers naturally fill spawn troughs instead of colliding with renewal bursts. **Guard:** only top up remotes currently in the plan (not dropped/marginal remotes) and never waste ticks past the `5,000t` cap. | Queued (ready after W6-18b) |
| CLAIM-MINE | `src/ops/{main,nodes,planner,ops,kinds,offers,search}.ts` | **User idea (2026-12-26 — Phase 2 / spare GCL):** **Opportunistic claim-mining + ops-scored `controller.unclaim()` shedding (`claim-shed-gcl3` in `test/sim/expandGyms.js`, `npm run test:backlog -- -g claim-shed-gcl3`).** Reserving at walk `d = 50` (`arrivalTtl = 550t`) costs **`1.18 e/t`** (`650 / 550`), **`0.00364 parts/t`** (`1.09%` of 1 spawn per room), and **`0.10–0.20 iCPU/t`** (`2C2M` active half-time = `0.10 iCPU/t` -> `0.30 NetVal@3/t` per room). By contrast, a single `1C1M` (`650e`, `2` parts) calling `claimController` once (`1` intent total!) lifts sources to `3,000` cap (`10 e/t`) and starts RCL 1's **`20,000`-tick** `CONTROLLER_DOWNGRADE[1]` timer with zero upgrading (`0.0325 e/t`, `0.00010 parts/t` = `0.03%` spawn, `0.00001 iCPU/t` — **~36× cheaper in energy & spawn time, ~0 intent CPU, netting `+1.45..1.85 NetVal@3/t` + `+1.06%` freed spawn per spare GCL slot**; plus 5× slower owned container decay and immunity to lesser `invaderCore` reservation `V05`). **Why ops planning & scoring is the key for shedding (`claim-shed-gcl3`):** `controller.unclaim()` is an instant, 0-energy, 0-creep intent (`fastsim-physics.test.ts:176`), and `planner.ts`/`nodes.ts` already claim-mine spawnless owned rooms passively (`cNode.owned === true`). Naive heuristics fail: in `claim-shed-gcl3` (`gclLevel: 3`, 4 rooms, 3 claimed: `W1N1` RCL4 mother, `W0N1` plain, `W2N1` behind vertical swamp, `W1N2` unclaimed north), **all 4 rooms have 2 sources** (source-counting ties!), and if both remotes were reserved whenever unclaimed, swapping claims would barely move steady state. Instead, toggling `v.unowned = !S.has(v.room)` across candidate GCL subsets `S` (keeping `Spawn1+` rooms) and evaluating `solve(offers(world), cpuCap)` (`worth - P_cpu * cpu`) prices the whole downstream plan (swamp haul parts/CPU, spawn saturation dropping `W2N1` to unreserved `5 e/t`, and `0` reservers needed on `{W1N1, W0N1, W1N2}`: **`34.35` vs `31.73 NetVal@3/t`** uncapped, **`45.33` vs `42.62 cp/t`** at `cpu<=4.5`). Shed `worst.unclaim()` only when `best.netVal - current.netVal` clears a hysteresis margin (`> 650e` switching cost), and `unclaim() + re-claim` when `ticksToDowngrade <= walkDist + 50`. **Two guards:** (1) `main.ts:79` must skip `Spawn1` placement on passive `claim-mine` rooms (distinguishing them from Phase 2 `bootstrap` targets); (2) keep un-towered `claim-mine` rooms `< RCL 4` so NPC raids stay `"small"` (`test/sim/raids.js:29`). | Red gym ready (`claim-shed-gcl3`; Phase 2) |
| GCL-PLUS1-COORD | `src/ops/{world,offers,search,planner,kinds}.ts`, `test/sim/{profit,expandGyms}.js` | **User idea (2026-12-26 — Phase 2 `R+1` claim slot & `<RCL8` vs `RCL8` CP weighting):** **When `1` claim slot opens (`gclLevel = R + 1` via GCL level-up or `unclaim()` shedding) beside 2–3 RCL8-capped rooms in a 3×3, coordinate nearby nodes to pump the new `< RCL 8` room as fast as possible (`plus1-1x8-3x3`, `plus1-2x8-3x3`, `plus1-3x8-3x3`, `plus1-shed-2x8-3x3` in `test/sim/expandGyms.js`, `node scripts/gym-expand.js --case plus1`).** **Core scoring & planner law (`DEFAULT_RCL8_CP_WEIGHT = 0.5`, tunable via `--rcl8-weight`):** value `< RCL 8` control points at **`1.0`** (they unlock spawns, extensions, links, storage, terminals, and uncapped upgrade sinks) and capped `RCL 8` GCL points at **`0.5`** — both in training/eval (`colonyWeightedGcl` / `colonyNetWeightedGcl` in `test/sim/profit.js`) and in the multi-room planner (`RCL8_CP_WEIGHT = 0.5` on `Home.cpWeight` in `src/ops/world.ts` & `src/ops/offers.ts`). With `w_8 = 0.5`, sending energy from RCL 8 donors into a `< RCL 8` sister room (`1.0` worth/CP) beats burning or hoarding at RCL 8 (`0.5` worth/CP) even after 15–35% pioneer walk or terminal transfer tax, and naturally yields shared border remotes + scarce CPU to the growing room (`ops-world.test.ts`). **Coordination bonus checks (`test/backlog/expand.test.ts`):** `3× RCL8` (`GCL 4`) pumps strictly more `< RCL 8` CP into the new 2-source room than `2× RCL8` (`GCL 3`), which pumps strictly more than `1× RCL8` (`GCL 2`), while `plus1-shed-2x8-3x3` sheds weak 1-source `W2N0` to free the 1 slot and coordinate `2× RCL8` pumping into a 2-source room. | Red gyms ready (`plus1-*-3x3`; planner `cpWeight=0.5` wired in `world.ts`/`offers.ts`) |

## Runtime, Harness & Swarm Hygiene Leads (`PERF-1..PERF-7`, 2026-12-26)

Full surface-locked worker briefs, wave order, and `9224c64` V8/runtime baselines live in [`docs/PERF_SWARM_PLAN.md`](../../docs/PERF_SWARM_PLAN.md). Wave 1 (`PERF-1..PERF-4`) is 100% file-disjoint for parallel `/swarm` or `/teamwork` execution; Wave 2 (`PERF-5..PERF-7`) runs after Wave 1 merges to local `master` (one commit per workstream).

| Id | Wave | Surface Lock | Lead & Measured Impact (`9224c64`, 4-vCPU VM) | Status |
|---|---|---|---|---|
| PERF-1 | Wave 1 | `src/ops/nodes.ts`, `src/ops/paths.ts`, `src/ops/main.ts` | **Steady-state `measureRoad`/`countLineRoads` (46.7% of 3×3/RCL5–8) + tick-1 `walkPath` (10.5s) + `O(R²)` 10-room strips (15.4×):** cache static exit/terrain geometry, gate road rescans to planning cadence, short-circuit unreachable `walkPath` + reuse scratch buffers, hoist shared per-tick room scans. | Merged (`fe2e345`, `4f512c7`) |
| PERF-2 | Wave 1 | `src/ops/labSite.ts`, `src/ops/sacs.ts`, `src/ops/placement.ts` | **`planLabSite` (~4.5s/open RCL6+ room) + tick-1 `planSacs` (~1.0s/room):** tighten `planLabSite` branch-and-bound + anchor order (<50ms/room); sort `planSacs` tiles by ascending `dist[m]` with flat arrays (cuts unit layout tests 3.8s → ~1s & tick-1 scenarios 5–10×). | Merged (`bf2b4c5`, `4f512c7`) |
| PERF-3 | Wave 1 | `test/sim/{fastSim,runLog}.js`, `opsWorld.ts`, `test/mocha*.opts`, `package.json`, `scripts/run-world-tests.js`, `test/unit/ops-scenarios.test.ts`, `scripts/scenario-kit/`, `ops-spawn-throughput`, `ops-two-rooms` | **Test & sim harness bloat (`test:fast` 55.8s, 56-file `test/world` 31.6 CPU-min / >10m 3-sharded):** hoist `creeps/tick.js` `require()` (5.6% sim), lazy `audit.bufEnd`, single-pass `runLog`; `transpile-only` Mocha, `build:ops:fast`, memoized `opsBot`; decouple `ops-scenarios.test.ts` from `test:fast` & fix `makeTrafficRoom` walls + batched creep name collisions; add tiered LPT `scripts/run-world-tests.js`; fix `ops-spawn-throughput` (51 scans/tick → 1) & `ops-two-rooms` duplicate sim. | Merged (`7e21904`, `4f512c7`) |
| PERF-4 | Wave 1 | `scripts/audit-rungs.js`, `scripts/drill-3x3.js`, `scripts/probe-*.js`, `docs/SWARM.md`, `INVESTIGATE.md`, `CLAUDE.md` | **Swarm script bugs & doc drift:** stop `audit-rungs.js` from loading stale `3x3-rcl5.json` or dirtying git-tracked fixtures (write `records/rungs-<sha>-rcl*.json`, add `--from`); fix Windows scratchpad paths & `o.store.energy` in drill/probe scripts; sync `SWARM.md` (56-file LPT tiers, 4-vCPU worker cap), `INVESTIGATE.md`, `CLAUDE.md`. | Merged (`8d3f6a8`, `4f512c7`) |
| PERF-5 | Wave 2 | `src/**/*.ts` (formatting/lint only) | **Restore green Stage 1 `npm run lint`:** clear 111 ESLint errors on `master` after Wave 1 merges, with zero behavioral change. | Merged (`e481002`, `4f512c7`) |
| PERF-6 | Wave 2 | `src/ops/ops.ts` | **Idle full filler sac slot spreading (`946e4d4`):** regressed `ops-spawn-headroom.test.ts` on `4f512c7` (`RCL6 56.02 -> 46.23 cp/t, upW 87.7 -> 58.4`; `RCL5 69.61 -> 63.86 cp/t`). | Reverted (`c5361df`, `docs/attempts/perf6-filler-spread.patch`) |
| PERF-7 | Wave 2 | Read-only (`evaluator`) | **Final gate & before/after scorecard (`0498601`):** `typecheck`/`lint` PASS, `test:fast` `169/169`, `test:world` `60/60`, `3x3-20k` `996,974` (exact match w/ `6535af8`), **`RCL5-8 eff=88.08`** (`69.78/70.37/99.76/147.52`, `0->RCL8=199.3k`). | Done (`0498601`) |

## Opening leads (RCL1-2, from the `OPENING` work, 2026-12-26)

Measured with `scripts/opening.js` and per-job body counts: home sources only,
one draw a room, spawn on the `best` tile of `scripts/spawn-spots.js`.
Four rooms traced to tick 7,000: W37N29, W43N24, W23N3, W21N9.

| Id | Lead | Mechanism & seam | How sure |
|---|---|---|---|
| OPEN-1 | **W21N9 jams at the spawn: 34% of what it mines rots** | **Merged** (`81ead9d` `OPEN-1a` `placement.ts` avoids home-source range-1 ring for `storage`/`bank`; `0a6fbe5` `OPEN-1b` `ops.ts:796` pre-filler drop beside blocked bank tile). `ops-opening-jam.test.ts`: `30.3%` / `ext5=null` -> **`14.0%` / `ext5=2,844`**. | Merged (`81ead9d`, `0a6fbe5`) |
| OPEN-2 | **Three fillers for five to ten extensions** | **Merged** (`2e1d365`). `fillerCount` (`src/sizing.ts`) compares extension-only `extEstate <= 2 * tripEnergy` for 1 spawn (`5..10 ext`: `3,1,3,1,2,1 -> 1,1,1,1,1,1`; `opening.js` avg fillers `2.58-2.87 -> 0.87-0.97`, `use@4000 +9.7%`). | Merged (`2e1d365`) |
| OPEN-3 | **Upgraders stand still about half the time at RCL2** | Pure `H1` (halving upgraders) **FALSIFIED** (`bodies-audit` #18, CP -10..-26%, rot +2.3..9.0k). Energy arrives bursty (CV 0.67-0.73, p90=2x mean) + `build<->upgrade` flip-flop + oversized builder cap (see `EB-2`/`EB-3`). | Diagnosed (`EB-3` next) |
| OPEN-4 | **Hand-feeding stops at five extensions** | **Merged (`9037041` + `4a46514` + `7769f52`).** Fixed `fillerSupply` fallback + anchored-miner avoidance (`open4-ops`), sac post-tile avoidance (`sacs-post`), and removed `HAND_FEED_BELOW = 550` + fixed no-filler budget deadlock + single-post renewal + storage `bankFlow` (`open4-planner`): 12/12 post-source rooms RCL3, 10/12 improved, mean `+1.73%` (`-887e` bodies, `-685` rot, 0 deadlocks). | Merged (`7769f52`) |
| OPEN-5 | **Rooms with far sources start slowly** | Measured (`open5-bound` #49, `80c7444`): `W3N5` ceil `3,261` vs bot `1,316` (gap `1,945`, RCL2 `872/689`); `W23N3` `5,463` vs `2,182` (gap `3,281`, `823/552`); `W7N3` `6,014` vs `2,492` (gap `3,522`, `569/377`, `fullIdle=524`, `1,143e` rot = `OPEN-1b` family); `W2N6` `6,434` vs `2,991` (gap `3,443`, `697/600`). | Measured (`OPEN-6a`/`6b` below) |
| OPEN-6 | **The ceiling is 27% away at tick 1,000** | **`OPEN-6a` Merged (`0b55106`)** (`rot 9.8/t` low, `R8 150.3 +1.9`, 6-room mid `u1k +5.6%`, `W3N5 +49%`, `W23N3 +26%`, `haul@1k -9.6%`). **`OPEN-6b`** (`planner.ts:877,1981-1984,2029-2035`) `pickSpawn` buys `3x2W=6W/src` (`12W` for `20 e/t`) before first upgrader (verify post-t1000 payback before throttling). | `OPEN-6a` merged (`0b55106`) |
| OPEN-7 | **The opening fails on the real engine** | **Merged (`5058daa`, `7cb572c`):** `+11/-2` LOC in `src/ops/planner.ts` (`idleUpgrade` guard in `pickSpawn`). Real engine `v2-cold-start.test.ts` **PASS (`firstUp=509`, `RCL2=573`, `-108t`)**; FastSim `ops-opening-bridge` **PASS (`RCL2=589`, `totalCp@1000=2800`)**; verified in `68/68` world suites. | **Merged (`7cb572c`)** |

**DO-NOT-CHASE (opening):**
- **Building less at RCL2 for an earlier RCL3:** RCL3 comes at tick 3,896 instead of 7,276 with nothing built, but 3x3-20k loses 6.7%. Owner 2026-12-26: RCL3 is not a goal for its own sake.
- **Upgraders without MOVE at the spawn:** under 2% in the ceiling model, beside a source.
- **`STUCK_TICKS` at 2 or 4 (`src/ops/traffic.ts`):** 2 costs `K01` 9 of 82 cp/t, 4 costs 1.4; 6 costs nothing and still frees W3N5.

## Wave 9 Leads (from `bodies-audit` #18 & `ms-w619` burst #26, 2026-12-26)

| Id | Lead | Mechanism & Exact Seam | How sure |
|---|---|---|---|
| EB-1 | **Frozen orphan creeps whose op left the plan (6/37 at `3x3-t13001`)** | **Merged (`db5ce2b`).** Pure-carry orphans reassigned over target; loaded orphans finish haul after 30t grace. `t13001` orphan ticks `2128->452` (-79%), cargo `372k->35.6k` (-90.4%), `3x3-20k` `953,863` (`rot 10.0/t`!). | Merged (`db5ce2b`) |
| EB-2 | **Loaded fillers/haulers standing adjacent to empty upgraders/builders (`OPEN-3a`)** | **Skipped (`ops-w10` #50).** Full handoff regressed 6 suites; pre-filler haul-only worsened `upAdj 25->28%`. | Skipped |
| EB-3 | **Bursty sink inflow + `build<->upgrade` flip-flop + oversized builder cap (`OPEN-3b`)** | **Merged (`a66e31e`).** Fixed `useCtrlSupply` overflow deduction, `!storage` lookahead `queuedProg` & `priorSiteBuilt` rollback, and `liveOnly` `staffedFrac` ramp-up builder cap. `ops-build-upgrade-sink` 4/4, `3x3-rcl5` `69.61->71.44 cp/t`, **`3x3-20k` `1,050,510` (+24,737, rot `11.3/t`)!** | Merged (`a66e31e`) |
| L1 | **`REMOTE-SLACK`: 102k remote rot in `3x3-9224c64.jsonl`** | **Parked (`docs/attempts/l1-dropedge.patch`).** 102k remote rot is mostly `ceil(amount/1000)>=1 e/t` decay floor (`5x20k`); factual `dropEdge` regressed `3x3-20k` `-20.6k` (`7C->9C` spawn contention at 94-97% busy). | Parked (`l1-dropedge.patch`) |
| L2 | **`W6-19` done right = walked-path corridor** | **Reverted & Parked (`docs/attempts/l2-corridor.patch`).** Paving plain corridors regressed `3x3-20k -5.5k` and `R5-8 eff -1.65` (builders starved CP). Retry measure-only fix separately if needed. | Reverted (`39a711e`) |
| L3 | **RCL4 controller-pile rot (53k) & RCL3 reserver burst (`3x650e` at `t=5002-5074`)** | `t=8-16k` spawn is already 97-99% actually busy; freeing spawn parts via `L1`/`L2`/`OPEN-2`/`EB-1` converts directly into upgrader WORK. | Measured in `9224c64` |
| MS-RCL8-2-RUNLINK | **`runLink` refuses to fire to empty `ctrlLink` (`free===800`)** | **Merged (`a25a3ce`, `0a6fbe5`).** `runLink` sends `>= cap/2` to empty or non-relay-fitting `ctrlLink`. `MS-RCL8-2` `11.73->12.04 CP/t`. | Merged (`0a6fbe5`) |

**DO-NOT-CHASE (from `ms-w619` #26 & `bodies-audit` #18):**
- **`W6-19` as written (plain tiles in `remoteRoads` only):** `nodes.ts:528-557` requires >=80% coverage across `legA + legB`, and `sites.ts:340` skips non-home sources (`29-50%` coverage -> `0%` benefit, pure cost). Also `exitA`/`exitB` are unaligned, so hauling runs off-road anyway.
- **`W6-19` short 1-source corridors (e.g. `W1N2` `d=16`) or RCL7-8 (2-3 spawns / 15 cp/t cap):** energy-only payback is `35-90k t` (DO-NOT-CHASE even with walked-path rewrite).
- **Halving RCL2 upgrader count (`OPEN-3` pure `H1`):** CP drops `-10%` to `-26%` (`W37N29`/`W43N24`/`W23N3`) and pile rot spikes `+2.3k` to `+9.0k`.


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
| W6-17 | **Relay link sends small shots and its haulers stand full** (do before W6-18) | **Merged (`94f36f0`, `f55aa32`).** Added relay-origin `linkWired` + `RELAY_SHOT_MIN=600` (`ops-relay-drain` green, 22 shots, mean `616.2e`, jam `9.4%`), plus `W6-17-R7` `linkUnderstaffed` (`WORK>=30`) keeping RCL7 upgraders on controller piles (`R7 75.89->92.82`, `rot 32.58->16.36`, `eff 79.38`, avg rot `11.59/t` low). | Merged (`f55aa32`) |
| W6-18 | **The planner budgets only 85% of spawn time** (after W6-17) | **Merged (`6535af8`).** Raised `SPAWN_HEADROOM` `0.85->0.98` (exported) + fixed RCL6 period-2 route-flip oscillator (`admitSpawnCap`, `directCtrlTarget`, `justFinishedExt`, `emitUpgrade` `fitCount` clamp, `minMaxBodies` TTL guard). `ops-spawn-headroom` 2/2 (`RCL5 69.61`, `RCL6 56.02`), `3x3-20k` **`957,126->996,974` (+39,848, last 1k `75.5 CP/t`)**, RCL5 rung **`69.78 cpSust`**. | Merged (`6535af8`) |
| W6-18b | **Upgraders' reserved spawn time is not honoured: replace the fixed 4%** | **v1 reverted & parked (`45af888`, `docs/attempts/w6-18b-reserve.patch`):** Stage 1 passed (`226/226`, `66/66`, RCL8 `14.68 cp/t`, `0/192` short, `R8 150.46->151.24`), but Stage 2 regressed `3x3-20k` (`1,148,539->1,115,140`, `-33,399`, `t=5101` & `t=17501..17901` dips, rot `11.3->13.3/t`) and `R5-8 eff` (`98.97->95.76`, `-3.21`, `R7 harv 198.7->189.2`, `cp_sust -6.32`). **Cause:** adding `estKeeperSpawn` + `bankedForUp*bridgeSpawnPerEt` into `reservedSpawn()` dropped 1 RCL7 remote (`-9.5 e/t`), and `capexSpawnLimit` downscaling slowed RCL3–5 builds. **v2 guidance:** keep `estKeeperSpawn`/`bridgeSpawnPerEt` out of source admission; guard RCL8/capex without slowing RCL3–5 builds. | **Parked (`w6-18b-reserve.patch`)** |
| BANK-1 | **Mining as one-off 1,500-tick jobs, sent when the bank has room** (owner idea 2026-12-26) | At RCL8 `canBankChain` (`src/ops/planner.ts`) switches mining off under 10k free storage and on again at 50k. From the RCL8 fixture with 995k banked, the plan went 3 -> 22 -> 1 mines within 3,600 ticks, with 57 creeps alive at the last drop. Settled full, 3 mines hold 15 cp/t on 2.6 action CPU against about 12 with room to bank. **Owner's model:** the bank asks for its free space over 1,500 ticks and supplies its stock over 1,500 ticks (the supply half is `stockFlow`, `src/ops/stock.ts`); a source need not be mined all the time. **Proposed test at hiring:** free space + use over the next 1,500 ticks - what living crews will still bring >= one crew's yield (about 15,000; half for an unreserved remote source). A hired crew finishes its life, and only its replacement is decided again. Miner and haulers are hired as one job; the source feeding the spawn stays continuous. **Proposed checks:** with room to bank, output as today; planned mines step down as the bank fills; when full, upgraders keep 15 cp/t near 2.6 CPU; a small dip never rehires the whole fleet | Switching measured, one draw at 0.85 headroom; design not tried, checks not agreed |
| HIRE-1 | **The planner decides only the next hire: the CPU saving, and the end of job thrash** (owner 2026-12-26) | Follows JOB-LOCK-1, which locks a crew to its source but saves no CPU: action CPU rose about 4%, as more creeps were working. Replanning is cheap; the cost is what runs every tick. Measured at RCL7 on `991b040`: of 4.1 ms bot time a tick, `buildNodeGraph` takes 1.35 and `pickSpawn` 0.7, so about half goes on facts a creep with a settled job does not need. Actions cost another 6-7.5 CPU a tick (0.2 each) and are not part of this saving. In the RCL8 fixture, path search inside `buildNodeGraph` took 6.5 of 14.6 ms. **Design (proposed, `docs/JOB_LOCK.md`):** each hire is a contract for one creep's life, valued as part of its mining chain; planning starts from the living contracts and decides only the next hire or renewal; it runs on events (a spawn is free, a contract nears its end, a level or building changes, danger), and between events jobs just run. Takes in BANK-1: a hire looks a whole creep life ahead. **Open:** contract per creep or per chain; when a hauler's destination may change; whether builders and upgraders hold contracts. **Proposed checks:** bot time a tick at RCL7 well under 4.1 ms on ticks with no event; no loss on `3x3-20k` or `3x3-rcl5-8`; a global reset changes nothing | CPU split measured, one run per level; design and checks not agreed |
| R7-STATES | **RCL7 settles into a good or a bad state and stays there** (found 2026-12-26) | 12,000 ticks from the RCL7 fixture, creep ages shifted per start: runs end near 122 cp/t with 21 e/t pile rot, or near 101 with 35, and do not cross over. Good from 3 of 4 starts with JOB-LOCK-1, 1 of 4 on `3190bb9`. Find which piles rot in the bad state and what holds it there. Always reaching the good state is worth about 20 cp/t at RCL7, 70% of the RCL5-8 points | Measured, cause unknown (`docs/JOB_LOCK.md`) |
| W6-19 | **Hauling is 47% of the parts the spawn makes at RCL5** (idea) | Parts by job at 0.85: hauling 47%, upgrading 27%, mining 13%, filling 8%, reserving and repair 6%. Remote haulers run 1C:1M with no road: on a road the same CARRY needs 25% fewer parts, but `remoteRoads` (`src/ops/sites.ts`) paves swamp only. Weigh the freed spawn time, not only the energy saved, when spawn time binds. Remote roads also need repair (W6-9) and shared-tile pricing (W6-16). **For scale:** a paper ceiling on the 3x3 (perfect bodies, full loads, no waiting; good to about 10%) is 105 cp/t at RCL5, 172 at RCL7 and 282 at RCL8 with banking; the bot makes 60, 78 and 137. | Shares measured; the saving is arithmetic, not raced |

### Phased Roadmap: New Buildings, Ops & Multi-Room Expansion

- **Trigger rule for new buildings/ops (`CLAUDE.md` op contract):** Add a new building strategy or op kind only when **(1)** existing ops hold `>90%` ledger parity (so new mechanics don't mask leaks) AND **(2)** the colony hits a hard Screeps physics ceiling (`1`-spawn `0.333 parts/t` cap, `15 cp/t` RCL8 controller cap, `GCL > ownedRooms`, or live NPC invaders).
- **Phase 1 (~2 swarm sessions — Single-Colony RCL1 → RCL8 Mastery):** Land `W6-1..W6-7` with the `5,000t` Rung-Warp RCL5→8 benchmark: unlock `Spawn2`/`Spawn3`, multi-spawn sac refilling, 4–6 link/teller/relay networks, and RCL8's `15 cp/t` cap transition (banking surplus / shedding marginal high-loss remotes). *(Optional live-server guard for `W8S26`: 1 home `STRUCTURE_TOWER` + minimal invader fire.)* Finish single-colony RCL1→8 before expanding because `src/ops/main.ts:60-66` runs every owned room through the same single-colony planner once `Spawn1` stands.
- **Phase 2 (Next 2–5 swarm sessions — Multi-Room Expansion, GCL 2+):** Unlocks around `~1M` cumulative CP (mid-RCL6); `src/ops/main.ts:65` already tolerates a spawnless claimed room:
  1. *Colony scoring + `claim` op (`src/ops/kinds.ts`):* dispatch `1 CLAIM` when `GCL > ownedRooms` and mother room is RCL5+ stable.
  2. *Spawnless-room `bootstrap` + empire remote de-confliction:* mother room funds pioneer `work`/`build` into the claimed room only until `Spawn1` (`15,000e`) stands (then `main.ts` takes over natively), with shared remote assignment so adjacent owned rooms don't contest border remotes.
  3. *`STRUCTURE_TERMINAL` (RCL6+) + `terminalSend` op:* `RoomPlacement.terminal` is already reserved on the teller diamond (`src/ops/placement.ts:36`); lets RCL8 capped rooms beam surplus energy into RCL6+ sister rooms.
  4. *Expansion telescope:* `4x4`/`5x5` multi-colony FastSim world with `GCL` progression enabled, grading **Total Empire CP/t + Colony Count**.
  5. *Opportunistic `CLAIM-MINE` + `controller.unclaim()` shedding:* spend spare GCL slots claiming active remotes (`~36×` cheaper energy/spawn than `reserve`, `~0` intent CPU) and shed weakest claims via instant `unclaim()` whenever a full `Spawn1` colony or higher-value remote needs the GCL slot (see `CLAIM-MINE` in `Explorations / Spikes` above).
  6. *`R+1` claim-slot multi-node coordination & `0.5×` RCL 8 CP discount (`GCL-PLUS1-COORD`):* value `< RCL 8` CP at `1.0` and capped `RCL 8` CP at `0.5` (`DEFAULT_RCL8_CP_WEIGHT` / `RCL8_CP_WEIGHT`, tunable via `--rcl8-weight`) across both planner (`world.ts`/`offers.ts`) and training gyms (`plus1-{1,2,3}x8-3x3`, `plus1-shed-2x8-3x3`) so 2–3 RCL 8 neighbors coordinate to bootstrap and pump a newly claimed room faster than a lone mother.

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

## Invaders (`invaders.test.ts`, `npm run gym:invaders`)

What one raid costs over the next 1,600 ticks, against the same colony left alone: points made, plus the change in
stored energy and in the unused life of the creeps. Mean of three starts (`--starts 3`, about 3 minutes a bot).
Over 100% means the colony ends poorer than it began. *Drift* is how far two undisturbed runs end apart, so a loss
no bigger than that says nothing. `ops-defense-scout` is the unmerged branch with towers and guards, at `519fed7`.

| Raid | master `0caafef` | `ops-defense-scout` | its worst start | drift |
|---|---:|---:|---:|---:|
| home RCL2: melee | 81% | 4% | 5% | 1% |
| home RCL3: melee | 100% | 0% | 1% | 2% |
| home RCL3: boosted melee | 83% | 0% | 1% | 2% |
| home RCL4: big melee | 88% | 3% | 7% | 6% |
| home RCL4: boosted big melee | 85% | 2% | 4% | 6% |
| home RCL4: big melee, healer | 88% | 10% | 18% | 6% |
| home RCL7: boosted melee, 2 healers | 45% | 16% | 19% | 1% |
| home RCL8: boosted party of five | 38% | 26% | 35% | 1% |
| remote: melee | 97% | 5% | 9% | 6% |
| remote: boosted melee | 92% | 14% | 15% | 6% |
| remote: melee, healer | 97% | 60% | 62% | 6% |
| remote: party of five | 84% | 60% | 62% | 6% |
| remote: lesser core | 48% | 38% | 44% | 6% |
| far remote: melee | 88% | 12% | 16% | 3% |
| far remote: melee in the room on the way | 95% | 7% | 9% | 3% |

With master's crash fix (`0b12683`, one start) the losses are much the same: 43-127% at home, 51-101% in a remote.

`--long` runs 6,000 ticks of raids drawn as the server draws them, four times as often: master loses 59-60% to 3
raids, the branch 8-12% to 3-4 (one start, three seeds).

A raid comes per ~105k energy mined in a room; nine in ten are one melee raider, half of them boosted.

| Id | Gap | Seen |
|---|---|---|
| V01 | Done in `89ca8a2`: an invader in sight no longer stops the whole bot. That alone does not save a home: the bot then keeps hiring creeps into the raider | Guard in `ops-traffic.test.ts` |
| V02 | Towers are never built or fired | Fixed on the branch |
| V03 | Nobody fights in a remote | Fixed on the branch |
| V04 | A raider with a healer outlasts the guards, and the remote stands idle for the raid's 1,500 ticks | Red on the branch too. One remote raid in twenty brings a healer |
| V05 | A lesser core reserves a remote and nobody can mine it until the core is destroyed and the reservation runs out. No test yet | A third of the energy goes unmined with and without the branch |
| V06 | One throw in the middle of a tick can stop the loop again long after its cause is gone. `bookRun` leaves a ledger row with nothing promised or given, `reconcile` (`src/ops/ledger.ts`) throws on it before the ledger is reset, and so it throws every tick | master, `home RCL4: big melee`, third start: 944 more ticks after the raider left. Same code on the branch, not seen there. No test yet |
| V07 | Boosted groups at RCL7-8 are beaten, but at 16-26% of the colony's income. Rare: under one raid in fifty | Only a few creeps die and almost all sources stay mined, so look at tower energy first. Not investigated |

## Live rooms (`live.test.ts`, about 2 s)

    npm run test:backlog -- -g "live rooms"

Seen on shard0 on 2026-12-27 while the bot settled its eighth and ninth room. Repros only: nothing is fixed.
Green rows are controls: the same world without the fault.

| Id | Gap | Seen live |
|---|---|---|
| L01 | `minerBody` and `upgraderBody` are never told how far the creep will walk, so they always buy one MOVE. `scoreSpawn` and `scoreMine` do charge for the walk, but only score the one body they are given. `builderBodyFor` already takes the `walk`. The tests pass it as the last argument, which is a proposal | W7S25 kept 5-6 miners alive for one far source: each walked over 1,000 of its 1,500 ticks. A new room also waits that long for its first miner |
| L02 | `moveToward` goes around closed rooms, but `moveOrPickup` and other plain `moveTo` calls do not. A builder that can see a pile in the far room takes the shortest way, through source keepers | Builders for W4S27 crossed W6S26 and W5S26. W7S27 hired one every ~90 ticks and none reached the site for 500 ticks. No death was watched, so keepers as the cause is likely, not proven |
| L03 | A miner holds its spot until it dies, even when it digs less than the full one waiting beside it, or cannot dig at all after a raid | W5S27: a 3 WORK miner kept a 5 WORK one waiting, 6 energy a tick instead of 10. The raid case is `home RCL7: boosted melee, 2 healers`, first start |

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


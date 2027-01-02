# Backlog: ranked open work & failing tests

> **Updated 2026-12-31 (`HEAD` `569e820`, post-Wave 4 CPU, `181/181` `test/world/` sweep, `SAME-ROOM-MAXROOMS1`, `RESTORE-RESERVE-MULTI`, `TERM-GAIN-AUDIT`, `CHECKPOINT-13`); 2027-01-01 `HEAD` `98944a9` live `shard0` tick `80106513` memory & ledger audit.** Single-source ranked index of what is still open across the project, grouped by impact vs. effort and measurement noise. Historical waves, `DO-NOT-CHASE` tables, and older failing-test notes are kept below so workers do not repeat falsified experiments.

    npm run test:backlog -- -g Q01

Goals in older sections are proposals, not agreed acceptance criteria. All single-draw runs carry variance; use multi-draw boards or atomic gyms before committing to long races.

## Current State (`HEAD` `fe0c082`, 2026-12-31)

- **Health & verification:** `build:ops` ok (`528.7kb`), `lint` **`0` errors, `0` warnings**, `test:fast` **`2270/2270`**, **`129/129` swept `test/world/` passing across 38 suites (`#355` 28/28 + `#369` 30/30 + `#378` 51/51 + `#383` 20/20)** + `ops-react-10` **`11/11`** + `ops-hunter-heal-lo-only` **`1/1`**, **`gym:links --boost` `3/3`**.
- **Checkpoints (`EVAL-FULL-840AE0F` `#387`, `EVAL-V2-CPU-777F9A8` `#365`, `EVAL-AE0DE88-L6-AND-KEEPER` `#357`, `EVAL-RACE-SPRINT-78E3134` `#344`, `EVAL-BOARD-GCL-A992F8B` `#323`, `EVAL-KEEPER-LINKS-BFC1DBA` `#306`, all `0` errors):**
  - `board:v2` (`9` draws, `Err=0`): exact bit-for-bit highs **`R5 32.35` / `R6 37.13` / `R7 53.32`**.
  - `board:gcl` (`9` draws, `332.2s [-27.3%]`, `Err=0, Pong=0`): exact parity **`open 18.47 / rcl8 33.33 / multi 11.06`**.
  - `race:sprint` (`3` draws, `24` stage runs, `Err=0`): **`1205k / 1206k / 1203k` est.** (`6–9k` faster than `106ea3a` `1212k` champ).
  - `gym-cpu.js` (`5x5-cpu`, exact hashes `7955094359/b748b54291`, `iCPU=71.53`): `other 23.9%` (`31.984 ms/t [-42.0%]` unloaded low `#197`).
  - `gym-keeper.js --boost` (`#306`, `lost=0.0` all 13): `RCL8 near 51.5 (+36.7)`, `RCL7 near 34.4`, `RCL7 far 29.5`, `W6S25 32.2`, **`W6S25+ctr 40.4 (+23.9)` (NEW HIGH!)**, `RCL8-W6S26 46.8`.
  - `gym-keeper.js --boost --market` (`#387`, exact match vs `#286`/`#357`, `lost=0.0` all 13): **NEW ALL-TIME `RCL8 near 103.7 (+87.9, X=17.70/19.68/15.84)`**, **`RCL7 far 47.8`**, **`W6S26 52.4`**, **`RCL7 mOnly 30.3`**, `RCL7 near 55.8`, `W6S25 33.4`, `W6S25+ctr 27.3`, `RCL8-W6S26 75.9`.
  - `gym-3x3-sk.js --seeded --until 3000 --no-skip` (**all 4 market modes `1, none, cheap, sell` verified clean at L6/L7/L8!**):
    - `--market 1` (`#387` `840ae0f` / `#379` `6de1d6c`): **L6 `92.1k SK e + 4.0k min, XGH2O:100 T3` (`#273`: `107.9k`)** | **L7 `19.99M` tot, `295.5k SK e + 32.3k min`, `1.56M cr (min=100k)`, `boosts=24`, `kp=0/0/0`** | **L8 `3000t`: `50.89M cr (+3.01M on 4df8020!), LHO2=0, XLHO2=0, cr=3.41M (min=100k), boosts=38, SK=311.4k+101.6k`** | **L8 `4000t` (`#372` `906574f`): `69.91M cr`, `6.42M cr (12.6×!)`, `18/0` orders, `63` boosts, `SK=426.1k+139.2k`**.
    - `--market none` (`#387` `840ae0f`): **L6 `88.2k SK e (9.4×!, dug=0/0/0, UH2O:1)`** | **L7 `288.3k SK e + 8.3k X, FIRST T3 XGH2O:60+XKH2O:90, boosts=27`** | **L8 `313.0k SK e + 11.1k X, FIRST T3 XGH2O:10, boosts=33`**.
    - `--market cheap` / `sell` (`#382` `10d5428`): **L8 `cheap`: `cr=51.6k (min=5.4k), orders=3/3, boosts=55`** | **L8 `sell`: `cr=2.38M (+78%!), boosts=37 (+42%!), orders=30/0, 46.16M tot`**.
  - `gym-links --boost` (`41.1s`): `3/3` PASS (`boost-upgrade-gh 1.408`, `boost-upgrade-stock 1.500`, `boost-haul-mine KH 57, ZO 10, UO 6, arrived 8.6/t, 7700e [0.45 e/landed]`).
- **Live reminder:** `Memory.opsVariance` `crew` rows emit `[CREW]` shortfall lines in status output (`3d7879a`). Ready-made boost compounds have negligible live market liquidity (`docs/MARKET.md:54-56`); synthesis must run from raw minerals.


## A source walled in by another player (`WALLED-SRC`, 2026-12-30, fixed)

Seen live in shard0 E1S27: the source at 28,12 has four tiles to dig from, and each holds a built wall of about 10,000
hits. A miner and three haulers stood outside, none marked as arrived, while E1S26's plan promised 5 energy a tick.
`spots` in `src/ops/nodes.ts` counted open ground only.

Now walls count. When they take every tile, the source is worth what it nets over the 5,000 ticks after the plan (owner
2026-12-30), less the time to break the weakest wall in reach and the bodies for it (`breakerBody`). Above zero, one
`breach` creep breaks that wall and then stays as the miner; the rest of the crew is hired once the wall is down. Otherwise
nobody is sent.

`npm run gym:walled` puts that spot beside a level 4 home, one deterministic run per case. Net energy a tick:

| Case | 1,500 ticks, before | after | 5,000 ticks, before | after |
|---|---:|---:|---:|---:|
| `open`: no walls | +2.7 | +2.7 | +4.9 | +4.9 |
| `one-gap`: three of four walled | +2.7 | +1.8 | +4.8 | +4.7 |
| `sealed`: as in E1S27 | **-5.3** | +2.0 | **-4.8** | +4.7 |
| `sealed-thick`: 50 million hits | **-5.3** | 0.0 | **-4.8** | 0.0 |
| `falls`: sealed by thick walls, one gone at tick 500 | +5.4 | +2.4 | +6.0 | +4.9 |

`falls` did better before because its crew already stood outside. The bars (proposed): a source in reach, or behind walls worth
breaking, gives at least 3 a tick; one behind walls too thick costs nothing. Guard: `test/world/ops-walled-source.test.ts`.

Not covered:

- Owners who build the wall again, and ramparts over the tiles: a rampart is not counted as a wall.
- Walls that shut the way further out than the tiles round the source: that source is left alone.
- Fog in the gym, so the bot learns of a fallen wall for free.

### Its controller walled in too (`WALLED-CTRL`, 2026-12-30, fixed)

Same room: the controller at 38,7 has one open tile, 37,6, and a wall of 7,661 hits stood on it. A reserver waited outside
while E1S26 kept the job open. The controller was already marked `sealed`, but only claiming a room looked at that.

Now no reserver is hired while the controller is sealed, and its sources are priced unreserved. Once one of them is worked,
one `breach` creep breaks the wall if reserving nets more over 5,000 ticks than the breaking costs. A reserver that already
stands outside goes in when the wall falls. The cases are in `npm run gym:walled`. Net energy a tick:

| Case | 1,500 ticks, before | after | 5,000 ticks, after |
|---|---:|---:|---:|
| `ctrl-sealed`: controller walled as in E1S27 | **-0.3** | +2.4 | +4.5 |
| `ctrl-thick`: 50 million hits | **-0.3** | +3.0 | +3.3 |
| `both-sealed`: source and controller walled | **-0.9** | +1.6 | +4.4 |

Guard: `test/world/ops-walled-controller.test.ts`.

### Claiming a walled room (`WALLED-CLAIM`, 2026-12-30, fixed)

A free room with a walled controller was never a candidate, so a room ranked 30 was claimed before one ranked 120 behind walls
of 10,000 hits. Seen live: W2S24, E1S23 and W1S22.

Now the time until a breaker has opened it is added to the claimer's walk when rooms are compared, and a wall that does not pay
within 5,000 ticks counts as no way there. The room is taken to give 10 energy a tick per source. The home that claims the room
sends the breaker first and the claimer once the wall is down. Settlers from another shard still pass walled rooms over: they
bring no breaker. Guard: `test/world/ops-walled-claim.test.ts`.

## 3x3 SK + mineral + market gym (`GYM-3X3-SK`, 2026-12-31, open)

    npm run gym:3x3-sk
    node scripts/gym-3x3-sk.js [bot.js] --until 50000 --market 1 --credits 100000

Avenue for improving multi-colony late-game economy and SK operations using `test/sim/world3x3sk.js` and `scripts/gym-3x3-sk.js` (guard: `test/world/world3x3sk.test.ts`). The world has 6 owned RCL 5 rooms on the left and middle columns (`W2N2..W2N0`, `W1N2..W1N0`), 3 Source Keeper rooms on the right column (`W0N2..W0N0`, each with 3 keeper sources, 4 staggered lairs, and an unowned extractor), real-style minerals covering all 7 raw types (`H`, `O`, `U`, `L`, `K`, `Z`, `X`, densities 2–4), fast-forward skipping (`test/sim/fastForward.js`), and a synthetic market (`test/sim/market.js`, enabled by default at scale `1`).

Open improvements to evaluate here:

- Multi-colony SK sharing and claim/hauling pressure across the 3 adjacent SK rooms (`W0N2`, `W0N1`, `W0N0`) from the 3 middle-column colonies.
- RCL 6+ mineral extraction, terminal balancing across 6 colonies holding distinct raw minerals, and lab synthesis / boosting under real market liquidity.
- Fast-forward accuracy and market-funded RCL 5→8 pacing with `--market 1` vs `--market cheap` and `--no-skip`.

## 5x5 CPU scaling & profiling gym (`GYM-5X5-CPU`, 2026-12-31, open)

    npm run gym:cpu
    node scripts/gym-cpu.js --ticks 200 --warmup 20 --profile 20
    node scripts/gym-cpu.js --save test/fixtures/5x5-cpu.json --grow 2500 --level 6 --owned all

Avenue for profiling and optimizing bot CPU at larger empire scale using `test/sim/world5x5cpu.js`, `scripts/gym-cpu.js`, and the stored snapshot `test/fixtures/5x5-cpu.json` (847.7 KB, tick 1501, 13 owned RCL 5 colonies + 12 remote rooms, 472 creeps, 13 spawns, 15 extensions, 0 errors; guard: `test/world/world5x5cpu.test.ts`).

Baseline (`55.10 ms/t`) → **Current (`b7299aa`, `#197`, `node scripts/gym-cpu.js --ticks 100 --warmup 20`, exact hashes, `0` errors):**

- Total: **`31.984 ms/t` (`-42.0%` vs `55.10`)** (`p50 31.223`, `p95 40.316`), Intent CPU: **`71.53/t`** (`p50 72.20`, `p95 80.20`).
- Phases: `runOp 15.446 ms (48.3%, -48.8%)`, `other 8.340 ms (26.1%, -34.8%)`, `buildNodeGraph 5.453 ms (17.0%, -32.0%)`, `pickSpawn 1.368 ms (4.3%, -28.4%)`, `planRoom 0.698 ms (2.2%, -26.5%)`, `resolveTraffic 0.679 ms (2.1%, -47.8%)`.

## Boosts are priced without the spawn time they save (`KH-SPAWN-PRICE`, 2026-12-31, open)

    npm run test:backlog -- -g KH-SPAWN-PRICE

KH doubles a CARRY part, so off-road each boosted part saves a CARRY and a MOVE: 100 energy and 6 spawn ticks. The bot
counts only the energy. After the lab's 20 that is 2.7 energy a unit, against about 5.2 for the K and H (best bids of
28 to 30 December, 83 credits an energy), so KH stays in stock even when the spawn is what holds the room back.

| Level 6 home, one spawn, KH in stock | KH at market price | KH nearly free |
|---|---|---|
| 6 remote sources on offer | no KH, 6 of 8 sources mined (**red**) | KH, 8 of 8 mined |
| 1 remote source | no KH, 3 of 3 mined (right) | KH, 3 of 3 mined |

**Proposed fix (not built):** one number, the worth of a spawn tick, added as `spawn ticks saved * worth` where boosts are
priced: `boostNetGainEt` (using a boost) and `roleBoostUses` (making one), both in `src/ops/trade.ts`.

- Spawn has slack: 0, so nothing changes.
- Work was turned away for want of spawn time: what the best such job would net per spawn tick. KH breaks even near 13;
  a reserved source 50 tiles out nets roughly 50 (estimate).
- Tell "full" by work turned away, not by load: the red case turns two sources away at a planned load of 77%.
- ZO, UO and the other boosts that shrink bodies take the same number. No rule for KH alone.

**Fixed follow-ups (`75e3622`, `KH-LAB-SYNTH`):**

- `ghFirst` (`src/ops/planner.ts`) now includes `spawnTickWorth === 0 &&` so spawn-saturated 3-lab rooms synthesize `KH`/`ZO`/`UO` instead of sitting idle when `G` is missing (`boost-grid-regression` slack 3-lab room preserved).
- `compoundFallbackCost` (`src/ops/trade.ts`) prices unbid stocked compounds from raw `usualWorth` on active markets (keeping no-market stranded stock free), and `shopFor` uses `usualWorth` for unbid stocked raws.
- Measured in `gym:links -- --boost` (`3/3`: `boost-haul-mine` `KH 41, ZO 2, UO 6, 8.4/t, 2100e [0.13 e/landed]`) and `gym-keeper.js "RCL7 near" --boost --market` (`38.4/+18.4, SK 38.4/40, k=25, lost=0`).

## The crew of a room we unclaimed stands still for good (`SHED-CREW`, seen live 2026-12-31, fixed `9ede03f`)

    npm run test:backlog -- -g SHED-CREW

Two seconds, one deterministic run per case. Red until fixed; the control is green.

**Seen live.** At tick 80072385 the bot gave up E1S29 (rank 27.9). It then owned 33 rooms, the newest W7S33 (rank 102.7).
The last move of every one of the 25 creeps left was at that tick or before. At tick 80072893, 508 ticks later, the
23 still alive had no newer move order; they held 1,953 energy, and the unused life of their bodies was worth about 5,200 more.

**Why.** Two steps, both in the bot:

1. `homeOf` (`src/ops/nodes.ts`) says which room runs a creep. The source is mined by nobody and `opRoom` is no longer ours,
   so it falls back to the room the creep stands in.
2. That room is not ours, so it has no plan and is no `Home` in `src/ops/main.ts`. `adoptIdle`, `joinCrowds`, `runHome` and
   the recycler only see the creeps of a `Home`. Nothing gives the creep an order again.

**The repro.** `test/backlog/shed-crew.test.ts`: a level 2 room with a miner, a hauler and an upgrader loses its controller,
as the engine's unclaim leaves it. Ticks without an op, out of 60:

| Case | miner | hauler | upgrader |
|---|---:|---:|---:|
| control: room kept | 0 | 0 | 0 |
| unclaimed, next home 4 rooms away (as E1S29) | **59** | **59** | **59** |
| unclaimed, next home beside it | 0 | 0 | **59** |

Beside a home, rule 1 of `docs/CREW_RULES.md` works: that home takes over the source, and its crew with it. The upgrader has
no such way out. The bar, two planning rounds (50 ticks), is the one `npm run gym:orphans` uses: a proposal, not agreed.

**Not covered:** the choice to unclaim, which the test skips (`ops-unclaim-weak` holds that), and a room lost to an attack or
to downgrade. The same two steps should strand that crew too, but nobody has checked.

**Not this fault:** `mine_80072537_Spawn34` and `mine_80072013_Spawn34` in W7S23, which led to the find. Both have a job in
W6S23's plan. The first is the relief for a miner about to die, walking slowly (3 WORK, 1 MOVE); the second waits beside its
source when that is empty, because 3 WORK dig 6 a tick from a source that refills 5.

## Recycle a hauler at the end of its last trip (`HAUL-RECYCLE`, owner idea 2026-12-30, built the same day)

A hauler too old to go round again asks for the recycler instead of ending itself. Once its relief is there it is
recycled where it stands, if that room has a spawn (`docs/CREW_RULES.md`, rule 4).

- **Fixed (`0118f9f`, `FILLER-RECYCLE`):** a retiring empty filler (`src/ops/defs/fill.ts`) in its home room with a spawn now sets `memory.recycle = true` after flushing any carried energy (cleared if `!retireEmpty && carried === 0`); `recycle.ts` handles relief/desk/fate guards (`ops-filler-recycle` `4/4`, `ops-filler`+`ops-recycle`+`ops-bare-bank` `23/23`).

## Crowded controllers (2026-12-29)

Every test world now has its controller in rock, as real rooms do (`docs/EMPIRE.md`). Three claims in `test/world/` that held
in the open no longer do. Their bars are unchanged, so they are red until the bot copes:

| Test | In the open | In rock | Bar |
|---|---:|---:|---:|
| `ops-feed` `feed-preterm`: points a tick in a level 3 room fed by its level 8 neighbour | 26.2 | **FIXED (`f510302` + `d850bc1`): `26.06` (`rot 3.21 <= 6`)** | above 25 |
| `ops-shared-link`: share of upgrader work standing empty beside a full bank | 7.9% | **FIXED (`f510302` + `ac550e6`): `6.27%` (`looped=0`, `2/2` PASS)** | below 10% |
| `ops-react-10`: hires made to wait by a lab tender, in 5,000 ticks | 0 | **FIXED (`d850bc1`): `0` (`11/11` PASS)** | 0 |

## RCL6 Boosted Keeper Mining & Hunting (`RCL6-SK-BOOST`, 2026-12-31, open — P1)

Plain RCL6 (`2,300e` capacity) cannot afford the cheapest unboosted hunter (`2,770e`). `ops-boost-centre` (`rcl6-uh`) already proves that an RCL6 room with 3 labs and stocked `UH` boosts hunters, kills keepers, and lands positive SK energy. Today, two chicken-and-egg gaps block nearby donor rooms from supplying compounds to unlock RCL6 SK mining:

1. **`buildRoomMineralState` (`src/ops/main.ts:1011-1052`)** only asks donors for a boost **if** a `hunt` op already has `op.inputs.boost` set — while `planHunts` (`src/ops/planner.ts:5419`) only emits a boosted `hunt` op if `hasBoostParts(boostCtx, attack, candBody.attack)` is **already true locally**. Upgraders avoid this via a proactive request block (`main.ts:1025-1051`); hunters have no equivalent.
2. **Keeper den discovery (`src/ops/nodes.ts:1865-1895`)** only exposes reachable keeper rooms when `hunterBody(energyCapacityAvailable, ...)` succeeds with **local** boosts. An RCL6 room with `0` `UH` never advertises `hunterAttack` / `hunterGainEt` to donors (`planMineralSends` in `src/ops/boostShare.ts`) or to market/synthesis (`src/ops/trade.ts:689-702`).
3. **`planHunts` (`src/ops/planner.ts:5417-5419`)** only loops over `ATTACK_BOOSTS` (`UH`/`UH2O`/`XUH2O`), ignoring `move` (`ZO`/`ZHO2`/`XZHO2`) and `heal` (`LO`/`LHO2`/`XLHO2`) boosts that `hunterBody` (`src/sizing.ts:401-436`) already supports.
4. **Spawn contention:** At RCL7, `ops-centre-worth` hits `spawnBusy = 0.86` with centre mining (`0.46` keeper-only). At RCL6 (1 spawn, `2,300e`), donating `KH`/`ZO`/`UO` alongside `UH` is critical to land mined SK energy without choking the spawn.

**Phased Plan:**

| Phase | Priority | Scope | Surface | Impact | Effort | Verification |
|---|:---:|---|---|---|---:|---|
| **1** | **P1** | **Proactive `UH` hunt demand:** emit `hunt` boost needs in `buildRoomMineralState` when an RCL6 room has `>= 3` labs, a terminal, and a reachable SK den unlocked by `hunterBody(budget, ..., { attack })` even with `0` `UH` locally. | `src/ops/main.ts`, `src/ops/nodes.ts` | **High** (unlocks SK + centre rooms at RCL6) | **Medium** | New 2-room world test: donor (`UH` + terminal) → RCL6 (`0 UH`, 3 labs, adjacent SK) → hunts & lands `+e/t` |
| **2** | **P2** | **Donor reserve & priority:** ensure donors keep their own active `hunt`/`upgrade` reserves while shipping surplus `UH` (and `UH2O`/`XUH2O` if available) via `planMineralSends`. | `src/ops/boostShare.ts`, `src/ops/main.ts` | **Medium-High** | **Low-Medium** | `test/unit/boost-share.test.ts` + `ops-boost-share`, `ops-boost-centre` |
| **3** | **P2** | **Verify `KH`/`ZO`/`UO` + `KH-SPAWN-PRICE` on RCL6 SK:** check spawn headroom, `dug`, and `landed` once the RCL6 hunter is active (`KH-SPAWN-PRICE` `d1c37bf` is already wired). | `src/ops/planner.ts`, `src/ops/defs/react.ts` | **Medium-High** | **Low-Medium** | `ops-boost-centre` (`rcl6-uh` + donor variant) + `gym:keeper` |
| **4** | **P3** | **Optional `LO`/`ZO` hunter boosts:** extend `planHunts` to price `heal`/`move` boosts alongside `attack` when stocked/donated. | `src/ops/planner.ts` | **Low-Medium** (smaller/cheaper hunter body) | **Medium** | Unit test + `ops-boost-centre` |

## Live shard0 Memory & Ledger Audit (2027-01-01, tick 80106513, open)

Snapshot from `screeps-memory.tar.gz` (`shard0-80106513.json`, ignoring legacy `shard2`): **32 owned rooms** (`2×RCL2`, `2×RCL3`, `10×RCL4`, `17×RCL5`, `1×RCL6`), **494 creeps**.

- **Memory scalability, cleanup & compression mechanics:**
  - `shard0` uses **`1,442,005 B` (`68.8%` of Screeps' `2,097,152 B` / 2 MB hard cap)**, averaging **`~39 KB/owned room`** (up to **`72 KB`** in `W7S33` before RCL 6–8 labs/terminals/minerals). Projected to hit 2 MB around **`~45–49 rooms`**. Even though `keepMemory` skips `JSON.parse` on warm ticks, the engine still runs `JSON.stringify` on the full 1.44 MB every tick.
  - **78.1% (`1,126 KB`) is ephemeral or diagnostic state:** `opsPlans` (`481 KB`, rebuilt every 25 ticks), `opsLedger` (`422 KB`, resets every 100 ticks; `stockFrom`+`stockTo` = `104.5 KB`, `49%` zeros), and `opsVariance` (`223 KB`, console logging only).
  - **Remaining `~316 KB` has bloat and zero eviction:** `creeps` (`125 KB`, `494` creeps: `_move` `47.0 KB` stale up to `1,437` ticks on parked creeps + `lp`/`lr` `10.8 KB` tick-to-tick ledger telemetry); unbounded zero-eviction world caches (`opsWorld` `118 KB` / `631` nodes with redundant `.id` `22.9 KB`, same-room `.controllerNodeId` `16.2 KB` [`317/317`], `24` expired `takenUntil`; `opsRooms` `40 KB` / `369` rooms up to `92k` ticks stale with `42/48` dead `scout`, `21/27` expired `raid`, `10/44` expired `closedUntil`, `47/103` `foeAt` >10k ticks old, `14` unseen stubs; `roomRanks` `28.5 KB` / `148` rooms with `ownerSig` `13.4 KB`; `opsFoes` `207 B` up to `~57k` ticks old); `~50.7 KB` unrounded-float excess (`3,729` floats with 5+ decimals).
  - **Other shards:** `shard1` (`79 KB`) and `shardX` (`37 KB`) show the same unbounded `opsWorld`/`opsRooms` growth (up to `64k`/`52k` ticks stale); `shard3` (`9 KB`) holds an orphaned legacy `Memory.rooms` key (`2,645 B`, 6 rooms unused by `src/ops/`).
- **Ops ledger & variance insights:**
  - **Totals:** Mining **`788.5 / 860.0 e/t`** (`91.7%` of plan / `98.9%` of variance); real hauling **`1.00× / 1.05×`** (`haul` `424.8/426.3` excl. tellers; `roadHaul` `438.2/417.2`); op CPU **`93.5 / 110.1 CPU/t`** (`0.85×`, **`~2.9 CPU/room`**). Upgrading sits at **`362.3 / 560.1 cp/t`** (`64.7%` of plan / `95.6%` of capped) due to `~72 e/t` unmined in 5 rooms, `65.8 e/t` building in 4 rooms, and **`298.5 e/t` spawn spend (`37.9%` of mined energy, `1.15×` planned `258.9 e/t`)**.
  - **Real bottlenecks & bugs:** (1) `spawn:reserve` burns **`65.0 vs 25.6 e/t` (`2.54×`, #2 spawn sink)** with `27.4/13.1` bodies (`19/34` ops at `wantedBodies=0` holding `13.8` bodies / `2.85 CPU/t`); `E1S26` triple-spawned `3×2C2M` in 47 ticks (`3,900e`) while all 3 walked through `E1S27`. (2) Miner `replaceLead` hits `298–563` ticks (`5W1M`/`5W2M`, `102.7/86.3` bodies, `spawn:mine` `55.0/37.5 e/t` [`1.47×`], `744 jamTicks`), including `W4S27` roaded local source priced at off-road speed. (3) **`0/40` remotes are roaded** (avg `d=67.5`, max `d=153` in `W7S34→W8S37` with `11` live haulers for `4.6 net e/t`); `E1S25`/`E1S24` mine `40/40` yet upgrade only `3.4/22.7` & `6.5/25.5 cp/t` as remote spawns absorb `fill` (`30 e/t`) and starve `roadHaul:spawn->ctrl` (`91%` wait, `0.0 e/t`). (4) `W4S27` has `5` live `roadHaul` creeps for `target=1` (`ages=[49, 798, 1035, 1235, 1444]`). (5) **`79%` of crew shortfalls (`36.7/46.5`)** sit in 6 busy rooms (`W3S36`, `W1S32`, `W6S23`, `W7S33`, `E1S24`, `W7S34`) while **9 single-source rooms** have 0 remotes and `2.1–4.5%` spawn load (`7.2–9.8 cp/t`).
  - **Variance diagnostic artifacts:** (1) 8 link tellers (`haul:spawn:X->spawn:X`) report `176.2/407.9` (`0.43×`, `88%` idle), dragging aggregate `haul` to `0.72×` while real `haul` is `1.00×`; (2) `fill` accounts for **`2,942/4,747` (`62%`)** of empire `jamTicks` because parked full-spawn fillers (`mem.d && sameTile`) hit the `isMobile` jam branch; (3) peacetime `tower` `plannedCpu` is `8.4` vs `0.3` actual CPU/t (`28×` overstated).

## Dark-Pool Donor Spawning & Hauling (`DARK-POOL-SPAWN`, `DARK-POOL-HAUL`, 2027-01-01, open — P2)

`src/ops/darkPool.ts` is a general zero-sum clearinghouse over per-room credit accounts (`RoomCreditAccount`) and local energy-per-credit exchange rates (`roomCreditRate`, $c_i$). `terminal.send` is currently the only delivery channel wired into `evaluatePair`, and `settleEmpireCredits` (`src/ops/main.ts`) only opens accounts for terminal rooms (`RCL >= 6`). Extending accounts to **all owned rooms** (`RCL 1–8`, with `externalBudgets[room] = 0` when `!hasTerminal` so $\text{treasury} + \sum_i b_i = \text{Game.market.credits}$ still holds strictly, including when `Game.market.credits === 0`) allows the same bid/ask clearing to price **donor spawning** and **overland donor hauling**:

1. **Sub-RCL 6 credit accounts (prerequisite):** Give RCL 1–5 rooms an overdraft `floor` (`-500k`) and `dripWeight > 0` while clamping `externalBudgets` to `0` without a terminal. Sub-RCL 6 rooms spend overdraft/dripped credits internally; RCL 6–8 donors earn credit headroom (or sweep above `ceiling` to treasury) for feeding or staffing young neighbours.
2. **Donor spawning (`DARK-POOL-SPAWN`, highest-leverage fit):** `spawnCreep` (+ optional lab boost) is an atomic transaction like `terminal.send`. A donor sells a delivered creep (`activeLife = CREEP_LIFE - walk`) at ask
   $$\text{Ask}_S = \frac{E_{\text{body}} V_S(\text{energy}) + P_{\text{spawn}} V_S(\text{spawn}) + \sum_m \big(q_m V_S(m) + E_{\text{lab}} V_S(\text{energy})\big)}{c_S}$$
   where $V_S(\text{spawn})$ is the donor's spawn-tick shadow price (`0` when spawns have slack; positive when turning work away).
   - Unlocks **unboosted multi-donor lending** to RCL 1–5 rooms bottlenecked on 1 small spawn (`300e–1800e`) after `sponsorColonies` / `settlingBuilds` finishes the first spawn.
   - Subsumes `boostLend.ts` (`planBoostLends`, `planBuildLends`) into `Memory.opsCredits` and lets RCL 6+ recipients compare buying compounds via `terminal.send` against buying a pre-spawned, pre-boosted creep (including RCL 7/8 donors lending SK hunters to 1-spawn RCL 6 neighbours).
3. **Donor hauling (`DARK-POOL-HAUL`):** Overland `bank -> bank` hauling (`src/ops/planner.ts:5309-5380`) becomes a second energy transport channel with ask $\big((1 + \text{haulLoss}) V_S(\text{energy}) + \text{partsPerEnergy} \cdot V_S(\text{spawn})\big) / c_S$, where `haulLoss = each.consumes.energyEt / each.outputEt` (`scoreHaul` / `scoreRoadHaul`). Automatically picks between `terminal.send` (`shipShare(range)`), overland `haul`, or no transfer, and prevents equal-RCL ping-pong without the hardcoded `+5000e` peer lead.

**Mechanical guardrails:**
- **Spot vs. 1,500-tick commitments:** Settle `DARK-POOL-SPAWN` atomically on `spawn.spawnCreep === OK`, immediately deducting in-flight/live lent creeps from recipient `uses` next tick so $B$ does not double-bid while creeps walk over. Clear `DARK-POOL-HAUL` in **flow (`e/t`)** (deducting `inflowEt` from residual `uses`) and settle credits per hauler spawned or per ledger delivery rather than booking 1,500 ticks of flow upfront.
- **Work/energy complementarity:** Gate lent `WORK` demand on funded recipient energy flow (`upgradeFlowEt` / `buildEnergyEt` after hauling clears) and rock-walled controller standing spots (~3 tiles), except for self-feeding pioneer/remote-mining roles.
- **Hard physical float caps:** Keep `targetFloat` (3k–6k) and `inflowEt` as hard `maxPhys` ceilings on bankless RCL 1–3 recipients so ground-pile decay stays bounded (`feed-preterm` `rotEt <= 6`).
- **Post-pass CPU decoupling:** Keep `planRoom` local (`~0.7 ms/t` in `5x5-cpu`) and run dark-pool spawning/hauling as lightweight empire post-passes over each room's declared spare spawn/energy and residual `uses`.

| Phase | Priority | Scope | Surface | Impact | Effort | Verification |
|---|:---:|---|---|---|---:|---|
| **1** | **P2** | **All-room accounts + `DARK-POOL-SPAWN`:** open `opsCredits` accounts for RCL 1–5 (`externalBudgets = 0` without terminal), price donor `spawnCreep` (+ optional lab boost) with $V_S(\text{spawn})$, settle on `OK`, and unify `boostLend.ts` + unboosted multi-donor lending. | `src/ops/{darkPool,boostLend,main}.ts` | **Med–High** | **Med** | Unit tests + `ops-dark-pool`, `ops-boost-lend`, `gym:feed`, `gym:links` |
| **2** | **P2** | **`DARK-POOL-HAUL` flow clearing:** price overland `bank -> bank` hauling against `terminal.send` in `e/t` using `haulLoss` + $V_S(\text{spawn})$ under `targetFloat` / `inflowEt` physical caps, retiring ad-hoc peer/send thresholds. | `src/ops/{darkPool,planner,main}.ts` | **Med** | **Med** | Unit tests + `ops-feed` (`feed-preterm`, `term-nopong`, `term-3to1`), `gym:links` |

## Ranked Open Backlog (as of `98944a9`, 2027-01-01)

**Methodology (owner, 2026-12-28):** Match each change to the **smallest, fastest gym that directly tests its mechanism**. Do **not** use long-running sims (`race:rcl8`, `audit:gcl`, `audit:v2`, or multi-minute boards) to score or gate individual changes. Long sims are periodic trend checkpoints over batches of changes.

### P1 — High Impact / Clear Leverage

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 1 | ~~**`RCL6-SK-BOOST` (Phase 1)**~~ *(merged `ddf9617`)* | **High** | **Med** | Proactive `ATTACK_BOOSTS` requests (`huntBoostNeeds` in `nodes.ts` + `buildRoomMineralState` in `main.ts`) + partner-gated raw reactant sharing (`ops-rcl6-sk-donor` `1/1`, `ops-boost-share` `2/2`). | `src/ops/main.ts`, `src/ops/nodes.ts` | `ops-rcl6-sk-donor`, `ops-boost-share`, `rcl6-sk-boost-and-raw-share` |
| 2 | ~~**`HUNT-AVOID-KEEPER` (`GYM-3X3-SK`)**~~ *(merged `0717815`)* | **High** | **Low** | Fixed wounded hunters walking into `d<=3` of unguarded mineral keepers (`moveAvoidingKeepers` via `PathFinder.search`); `W0N1` deaths `2->0`, mined `58,720->91,480 (+55.8%)`. | `src/ops/defs/hunt.ts` | `hunt-avoid-keeper` `5/5`, `ops-hunt` `7/7` |
| 3 | ~~**`OFFER-ENERGY-DRAIN` (`GYM-3X3-SK`)**~~ *(merged `435fcaa`)* | **High** | **Low–Med** | `planSale` prefers immediate `sell:energy` when `shopping.short > 0`, `planMinHaul` only sets `fuel=12000` for real `sell:energy`, and `takeBid` blocks self-sell/rebuy of active-bid or lab ore. | `src/ops/planner.ts` | `offer-energy-drain` `4/4`, `ops-sell`+`ops-buy`+`ops-min-haul` `19/19` |
| 4 | ~~**`MARKET-ORDER-CLEANUP` (`GYM-3X3-SK`)**~~ *(merged `29f8b3a`)* | **Med–High** | **Low** | `resolveOrder` in `bid.ts`/`offer.ts` prefers live `remainingAmount > 0` orders and cancels dead `rem<=0` orders (`MARKET_MAX_ORDERS=300`). | `src/ops/defs/{bid,offer}.ts` | `market-order-cleanup` `6/6`, `ops-buy`+`ops-sell` `16/16` |
| 5 | ~~**`SK-MINERAL-EXTRACT` (`GYM-3X3-SK`)**~~ *(merged `1142851` + `fd6f5ec` + `1038db9` + `10cf88e`)* | **High** | **Med** | Full 4-lair SK mineral extraction with Option A market gate, `maxCycle` `mineralLap`, and refused-room guards (`ops-hunt` `7/7`, `ops-boost-centre` `3/3` [`centre-mining 40.0/40.0`], `ops-sk-mineral` `2/2`, `W6S25 31.8`, `W6S25+ctr 32.8`, **`RCL8 near 96.4 [+82.6, X/t 16.80/20.00/14.40]`**, `lost=0.0`). | `src/ops/{types,nodes,planner}.ts`, `src/ops/defs/{hunt,mineMineral,haulMineral}.ts` | `ops-hunt`, `ops-boost-centre`, `ops-sk-mineral`, `gym:keeper --boost --market` |
| 6 | ~~**`R7-RESERVE-BANK-TUNE`**~~ *(mitigated `a711369`)* | **High** | **Low–Med** | `EVAL-CHECKPOINT-A711369` (`KH-LAB-SYNTH` `75e3622` + `6d2c719`) hit new `board:v2` highs: **`R5 32.35` / `R7 53.32` (`+2.42` vs `50.90`, `resD +704`, `Rot 10.99`)**. | `src/ops/planner.ts` | `board:v2` (`a711369`) |
| 7 | ~~**`SPRINT-SNAPSHOT-REFRESH`**~~ *(done `cf06532`)* | **Med–High** | **Low** | Refreshed `test/fixtures/race/2x2/` (`stage-76.45.json`, `stage-87.57.json`) alongside official post-`eacff1c` champion `106ea3a` (`1,211,657`, `term=4`, `0` err) in `docs/CHAMPIONS.md`. | `docs/CHAMPIONS.md`, `test/fixtures/race/2x2/` | `race:rcl8 --save-stages` + `race:sprint` (`0` err) |
| 17 | ~~**`MEM-EPHEMERAL-HEAP`**~~ *(merged `b59f06e`)* | **High** | **Low–Med** | Moved `opsPlans`/`opsLedger`/`opsVariance` to module heap (`ambient.ts` + `global.*` mirrors + `Memory.lastTick` + tick-1 legacy deletion): `3x3v2-rcl7-ss` **`-90.9%`**, `3x3v2-rcl8-ss` **`-91.9%`**, `5x5-cpu` **`-80.7%`**, `gym:restart` `0` err (`7/7` rooms `20.0/t`), `test:fast` `2431/2431`, world `31/31`. | `src/ops/{ambient,main,nodes,roomRank}.ts`, `scripts/{push-live,live-copy}.js` | `mem-ephemeral-heap`, `gym:restart` |
| 18 | ~~**`RESERVE-OVER-SPAWN`**~~ *(merged `bf7f939`, refined `e353182`)* | **High** | **Low–Med** | Counted spawning `CLAIM` parts via `claimPartsOf`/`reserveLiveClaims` inside `reserveNetGain` so `reserve-early` never overshoots `earlyResCap` (`5,000t`/`2,100t`); restored idle parallel `2C2M` and mixed `1C1M+2C2M` banking per owner feedback (`ops-reserve-over-spawn 2/2`). | `src/ops/planner.ts` | `ops-reserve-over-spawn`, `res-early`, `ops-res-*` |
| 19 | ~~**`MINER-REPLACE-LEAD`**~~ *(merged `0d0e997`)* | **High** | **Low–Med** | Priced roaded miner `replaceLead` via `edgeWalkTicks`/`roadedMinerWalk` and added `roaded` + `1e-6` MOVE hysteresis in `src/sizing.ts`: `W4S27` roaded swamp `448->110`, plain `298->200`, `W3S33 d=96` `533->344` (`5W2M`), `W7S34 d=169` `563->397` (`5W3M`); `test:fast` `2395/2395`, world `31/31`. | `src/ops/planner.ts`, `src/sizing.ts` | `miner-replace-lead`, `ops-miner-replace-lead`, `ops-swamp-replace` |
| 20 | ~~**`REMOTE-DIST-ROAD`**~~ *(merged `7c4e351`)* | **High** | **Med** | Charged amortized `claimEt` in `specializedWins` & `remoteChains` `landsEt` (prunes marginal `d=153` single-source reserved remotes while keeping `ops-long-haul` `d=108,125`) and added `bridge-before-extra-haul` in `computePickSpawn` (`remote-dist-road 4/4`, `ops-remote-dist-road 2/2`, `test:fast 2412/2412`, world `30/30`, `gym:hub 10/10`). Note: naive remote road paving stays falsified by `L2` (`~45k`t payback at `d=153`). | `src/ops/planner.ts` | `remote-dist-road`, `ops-remote-dist-road`, `ops-long-haul`, `gym:hub` |

### P2 — Medium–High Impact / Targeted Improvements

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 8 | ~~**`RCL6-SK-BOOST` (Phase 2)**~~ *(merged `14c0745`)* | **Med–High** | **Low–Med** | `BOOST_FAMILY_TIER` priority (`XUH2O>UH2O>UH`) + `filledFamilies` dedup + raw top-up hysteresis & `rawTransferCap` ping-pong guard in `boostShare.ts`. | `src/ops/boostShare.ts` | `boost-empire-send`, `ops-boost-share`+`ops-boost-centre`+`ops-rcl6-sk-donor` `6/6` |
| 9 | ~~**`MULTI-ROOM-CREDIT-PART`**~~ *(merged `0211864`)* | **Med–High** | **Low–Med** | Counted `buyingRooms` + exposed lazy `myOrders` in `nodes.ts`, deducted active `buy` commitments and partitioned `BID_SHARE` by `buyingRooms` in `trade.ts`. | `src/ops/{nodes,trade}.ts` | `multi-room-credit-part` `3/3`, `ops-buy`+`ops-sell` `16/16` |
| 10 | ~~**`ABSORB-7-HEADROOM`**~~ *(closed — ODE ramp)* | **Med–High** | **Med** | Re-measured on `a9afb59` (`#110`): `gym:links --case absorb-7` improved to `used 74%, bodies 9%, waiting 16%, rot 0%, unmined 0%`; `upPlan` ramps monotonically `2x15W -> 9x15W` (`liveW 37 -> 149`, `spawnBusy 25–62%`, `stor +15.6 e/t` = `13%` of `120 e/t`). Remaining gap is `stockFlow` ODE ramp physics, not a bug. | `src/ops/planner.ts`, `src/ops/upgradeScore.ts` | `gym:links --case absorb-7` |
| 11 | ~~**`HUNT-BOOSTED-FIGHTER` (`RCL6-SK-BOOST` Phase 3)**~~ *(merged `8f05d7f` + `10cf88e`)* | **High** | **Low** | Fixed `fighterOf(creep)` in `hunt.ts` to count boosted `attack`/`heal` (`hunterProfileOf`/`hunterDuel`/`hunterFit`): `uh-only` **`firstDug 1509->708t (-801t)`, `SK dug 6.0->16.0/t (+167%)`, `homeUp +7.6/t`**; `uh-kh-zo-uo` `firstDug 594t, spawnBusy 73.5% (-16.1pp)`. 4th-lair market/outShare/refused-room fix merged in `10cf88e`. | `src/ops/defs/hunt.ts`, `src/ops/planner.ts` | `hunt-boosted-fighter` `4/4`, `ops-hunt` `7/7`, `ops-boost-centre` `3/3` |
| 12 | ~~**`WALLED-ONEGAP`**~~ *(closed — already green)* | **Med** | **Low–Med** | Re-measured on `cdeeae4`: `open 9.00/t`, `one-gap 8.96/t` (`net 5.39 > open 4.57`), `both-sealed 7.96/t` (`99.6%+` of physical cycle ceiling). | `src/ops/nodes.ts`, `src/ops/defs/breach.ts` | `gym:walled --case one-gap`, `both-sealed` |
| 21 | ~~**`MEM-CREEP-HEAP`**~~ *(merged `1be808d`)* | **Med–High** | **Low–Med** | Moved `lp`/`lr` (`lastPosCache` + `lastOpTick`) and `_move` (`movePathCache`) to module heap with legacy migration & burial cleanup: 494-creep JSON **`112,660 -> 49,428 B (-56.1%)`**, `SHED-CREW 3/3`, `test:fast 2419/2419`, world `35/35`. | `src/ops/{main,traffic}.ts` | `mem-creep-heap`, `gym:orphans`, `ops-traffic-alcove` |
| 22 | ~~**`MEM-WORLD-PRUNE`**~~ *(merged `9d7bc40`)* | **Med–High** | **Med** | Throttled `pruneWorldMemory` (every 200t) + `StoredObservedNode` hydration + TTL eviction (`reservedUntil`/`takenUntil`/`raid`/`closedUntil`/`scout`/`tried`/`portals`/`foeAt`/`opsFoes`/cold rooms/orphan `roomRanks`) + float rounding + base36 `ownerSig` hash: 200-room JSON **`117,855 -> 56,521 B (-52.0%)`**, `ops-scout`+`ops-rank-claim`+`ops-unclaim-weak` `17/17`, `test:fast` `2381/2381`. | `src/ops/{nodes,roomRank,ambient}.ts` | `mem-world-prune`, `ops-scout`, `rank-rooms` |
| 23 | ~~**`ROADHAUL-MULTI-SPAWN`**~~ *(merged `81b8934`)* | **Med–High** | **Low** | Fixed `haulSaturated` (`parts !== opCarry`, actual spawning `CARRY`/`MOVE` counts, skip `0-MOVE`) so temporary budget dips downscaling `1×22C` to `5×4C` don't duplicate-spawn: `ops-roadhaul-multi-spawn 0/1 (max=2) -> 1/1 (max=1)`, `test:fast 2426/2426`, world `20/20`. | `src/ops/planner.ts` | `roadhaul-multi-spawn`, `ops-roadhaul-multi-spawn`, `ops-roadhaul-path` |
| 26 | ~~**`DARK-POOL-CREDITS`**~~ *(merged `e138a98` + `053494c` + `c784961`)* | **Med–High** | **Med** | Full `darkPool` ledger + matching wired: `Memory.opsCredits`, `settleCreditLedger` (`treasury===0`), `energyWelfareOk` + `rawTransferCap` (eliminated `416->110` sends, `0` 1-tick bounces), `roomBudget` wired in `nodes.ts`, `allowOnlyBoostSend`, `settlePriceAt` clamp, peer climbing cap (`test:fast 2440/2440`, world `37/37`, `orders 11/0` on L6). `residualUses` intentionally kept out of `planner.ts` to avoid downward `bid` ratchet. | `src/ops/{darkPool,main,nodes,trade}.ts` | `dark-pool*`, `ops-dark-pool`, `gym:3x3-sk` |
| 27 | **`DARK-POOL-SPAWN`** | **Med–High** | **Med** | Open `opsCredits` accounts for all owned RCL 1–8 rooms (`externalBudgets = 0` without terminal) and price atomic donor `spawnCreep` (+ optional lab boost) using $V_S(\text{spawn})$, unifying `boostLend.ts` with unboosted multi-donor creep lending to spawn/extension-capped RCL 1–6 rooms while deducting in-flight lent work from recipient `uses` and gating `WORK` demand on funded flow + controller spots. | `src/ops/{darkPool,boostLend,main}.ts` | `dark-pool*`, `ops-boost-lend`, `gym:feed`, `gym:links` |
| 28 | **`DARK-POOL-HAUL`** | **Med** | **Med** | Price overland `bank -> bank` energy hauling as a flow (`e/t`) transport channel alongside `terminal.send` using `haulLoss` (`scoreHaul`/`scoreRoadHaul`) + $V_S(\text{spawn})$, keeping `targetFloat` (3k–6k) and `inflowEt` as hard `maxPhys` caps (`rotEt <= 6` on RCL 1–3) and keeping `planRoom` local via post-pass contracts. | `src/ops/{darkPool,planner,main}.ts` | `dark-pool*`, `ops-feed`, `gym:feed`, `gym:links` |

### P3 — Low–Medium Impact / Hygiene & Live Follow-Through

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 13 | ~~**`RCL6-SK-BOOST` (Phase 4)**~~ *(merged `bd769cc`)* | **Low–Med** | **Med** | Extended `planHunts` to price stocked/donated `LO`/`ZO` alongside `attack` (`hunt-lo-zo-boosts` `3/3`, `ops-boost-centre` `3/3`). | `src/ops/planner.ts` | `hunt-lo-zo-boosts`, `ops-boost-centre` |
| 14 | ~~**`PLUS1-CLAIMER-COUNT`**~~ *(closed — no bug)* | **Low–Med** | **Low** | Audited all 4 `plus1-*` cases: **`clm# = 1`** (optimal!); backlog misread `res#` (`8–10` reservers) as `clm#`. `WNet` improved `-14.1/-14.7 -> -9.7/-9.1`. | `src/ops/colonies.ts` | `gym:expand --case plus1-*` |
| 15 | ~~**`KEEPER-TEST-SPLIT`**~~ *(merged `1fb416a`)* | **Low** | **Low** | Split slow `[netOver3]` checks into `ops-keeper-worth-{w6s25,w6s26}.test.ts` and updated `scripts/run-world-tests.js` `HEAVY_FILES`/`WEIGHTS` (`bins 967/959/963/965s`). | `test/world/ops-keeper-*`, `scripts/run-world-tests.js` | `test:fast` `2195/2195`, `--tier heavy --dry-run` |
| 16 | **`KEEPER-LIVE`** | **Low** | **Low** | Watch first live hunts: compare ledger `planned` vs `actual` for `hunt`, `mine`, and `haul` ops. | Live status / `docs/` | Live ledger inspection |
| 24 | ~~**`VARIANCE-DIAG-FIX`**~~ *(merged `e240e95` + `1be808d`)* | **Low–Med** | **Low** | All 3 distortions fixed: (1) `tellerCap` in `ledger.ts` (`e240e95`), (2) `fill.ts` `idle: true` skipped from `wait`/`jam` in `dispatchCreepOp` (`1be808d`), (3) peacetime `towerOp.score` `cpuPerBody` aligned (`e240e95`). | `src/ops/{ledger,main,defs/tower,defs/fill}.ts` | `variance-diag-fix`, `mem-creep-heap`, `ops-filler*` |
| 25 | **`MEM-SHARD3-LEGACY`** | **Low** | **Trivial** | One-time cleanup `delete Memory.rooms` on `shard3` (`2,645 B`, 6 orphaned legacy `routines`/`sourceMines`/`HarvestPositions` entries unused by `src/ops/`). | Live `shard3` console | Verify `Memory.rooms === undefined` on `shard3` |

### Owner-Gated, Parked & Closed

- **`RES-6C-RCL8-GATE`** (*owner first*, undecided): unlock `6C6M` reservers at RCL7 vs RCL8.
- **`D1–D3` Ramparts / Nuke defense**: declined by owner (2026-12-30) — keep avoiding hostiles; dying/regrowing if nuked is fine.
- **Parked / Do-Not-Chase:**
  - **Further JS CPU micro-opts:** `CPU-PROFILE-W5` proved diminishing returns (`engine+sim` is now `42–44%` of `sim.tick()`, `21–27%` of `loop()`, largest single bot fn `runHome` is `5.8–6.6%`).
  - **`TERM-GAIN-AUDIT` (`lin1TerminalGainEt`):** mathematically guaranteed net-positive (`sum(g_i)*remTicks > 200k*k >= 100k*(k+1)` before climber terminal, marginal `100k` after; `4.2–5.3×` payback margin on `stage-86.39`).
  - **`EMPIRE-PLAN-STEP2`:** `planSend` + `BOOST-2X2-POOL` already cover it (`donor-split-2children` PASS `A 56108 / B 54164`); all-to-one pooling regresses.
  - **`OPEN-6b`:** `3x2W` pays back before `t2000`; `first-upgrader` patch regressed every room.
  - **`BANK-RESERVE` bump (`1800`/`2000`):** regressed `V2 RCL6` (`-1.13..-1.22`) and `gym:hub R5` (`-0.7 cp/t`); kept `1000`.
  - **`SHARED-WITHDRAW-CLAIM` (`c385dfb`):** reverted (`5ae7b6d`) after `V2 R5/R6` regression (`32.23/36.06 -> 32.52/36.58`).
  - **`JOB-LOCK` / `HIRE-1`**, **`R7-HOME-BUILD-RESERVE`** (2 strikes), **`COMMODITIES`** (shallow `6 e/t` avg), **`POWER`** (excluded), **`READY-MADE-COMPOUNDS`** (negligible live liquidity).
- **Completed Wave 1–4 Archive (all merged & verified green):**
  - *Wave 1–2:* `TERM-FUEL-PRIME` (`4ee12ee`+`7def1ce`), `CPU-OTHER-MAIN` (`a397f1a`), `CPU-RUNOP-HAUL` (`6f8cfef`), `CPU-GRAPH-CACHE` (`b34dc56`, `b65671f`), `CPU-INTENTS` `mine.ts` (`9c919ff`), `LAB-SITE-CRAMPED` (`9d96290`), `BOOST-R7-MIX` (`b4cc579`), `BOOST-UPGRADE-GH-WINDOW` (`1f0b567`), `WALLED-EDGE` (`b2dbc73`, `e29724e`), `SIM-BORDERS-SAME-ROOM` (`34cc66c`), `PLUS1-SHED` (`6f067fb`), `UNRESERVE-MULTI` (`e0a01a6`), `TERM-UNLOAD-HOLDLIVE` (`b76e527`), `MINER-SEAT-TAKEOVER` (`c1ae500`), `BOTH-SEALED-BREACH` (`cc2a738`), `SHED-CREW` (`9ede03f`), `KH-SPAWN-PRICE` (`d1c37bf`), `RACE-STALE-ROOMS` (`cb7e579`), `FASTSIM-POSTOFFER` (`2e9997a`), `CREW-SHORTFALL-LOG` + `LINT-MAIN-IMPORTS` (`3d7879a`), `R56-STEADY-UPGRADE` (`73eb766`), `SAME-TICK-BW` (`4992bea`/`b514964`).
  - *Wave 4 CPU & Cleanup (`-32%` to `-35%` `bench-cpu.js`, exact hashes):* `HAUL-REUSEPATH` (`6d85e2e`) + `HAUL-REUSE-TUNE` `8/10/15` (`030ff5f`), `CPU-UPGRADESCORE` (`9c18ea1`), `PICKMEMO-REMOVE` (`9be89ac`), `CPU-TRAFFIC-2` (`af9e95a`), `CPU-NODES-3` (`1a0a97b`), `CPU-MAIN-3` (`2379e6d`), `CPU-SHARED-DEFS` (`21f577c`), `CPU-HAUL-2` (`71a66d4`), `CPU-LEDGER` (`27fc1ef`), `CPU-UPGRADE-DEF` (`16a5515`), `CPU-FILL-MINE` (`205bc7f`), `CPU-REACT` (`9ed4345`), `CPU-TRADE` (`3ae6fef`), `CPU-BUILD-UPKEEP` (`0ecd681`), `CPU-COLONIES` (`65a4aba`).
  - *`181/181` World-Test Sweep & Gameplay Fixes:* `SAME-ROOM-MAXROOMS1` (`6090122`, `+18.8 e/t` on `ops-multi-spawn`), `BANK-RESERVE-FIX` (`32ee372`), `UPGRADE-DRY-SEAT-FIX` (`11cd2c4`) + `FAR-CTRL-FIX` (`255a3de`), `CHAIN-ORDER-FIX` (`d154067`) + `RES-EARLY-FIX` (`5706e03`), `RESTORE-RESERVE-MULTI` (`8e56fb5`), `OPS-OPENING-CHECK` (`fd591b8`), `INACTIVE-SPAWN-FIX` (`01cc42c`), `CORE0-TEST-FIX` (`3c1a7f9`), `BOOST-LEND-FIX` (`d4c6f35`).
  - *Older archive:* `LH2` (`4bc8d23`), `ops-centre-mining` (`01f0ae6`), `SPAWN2-GATE` (`2085885`), `shareCpu` (`54db40a`), `OP-DEFS` (`5ad5ff2`), `SIM-BORDERS` (`49c6835`), `OBSERVER O1–O4` (`81dac53`), `FIX-GRID-BOOST-REGRESSION` (`50919ef`), `FILLER-RECYCLE` (`0118f9f`), `UNRESERVE-REMOTE`/`CORE0` (`dc9d1dd`, `fec7132`), `634db7f`, `fc3cc9a`.



### Evaluation Guide: Per-Change Gyms vs. Periodic Checkpoints

**1. Per-change verification (use these to iterate and merge — fast, high signal):**

| Tool | Command | Runtime | What It Verifies |
|---|---|---:|---|
| Pure unit suite | `npm run test:fast` | ~2–5s | Formulas, pricing, sizing, planner choices, site offers |
| Live repros | `npm run test:backlog -- -g "live rooms"` | ~2s | `L02`, `L03` (and any new live-server bug repro) |
| Orphan gym | `npm run gym:orphans` | ~10s | `CREW_RULES` (`handover`, `site-done`) |
| Walled gym | `npm run gym:walled` (or `-- --case <id>`) | ~14s | Creeps hired for a source or controller another player walled in (`WALLED-SRC`, `WALLED-CTRL`) |
| Filtered world test | `npx mocha --opts test/mocha-central.opts test/world/<file>.test.ts` | 2–15s | Exact mechanism regression guard for the seam you touched |
| Restart / Stock / Filler | `npm run gym:restart`, `npm run gym:stock`, `scripts/gym-filler.js` | 10–30s | Cold recovery, bank drain, filler throughput |
| Hub gym | `npm run gym:hub` (or `-- --only dry`) | ~20s | Why a spawn waits: bank empty, energy not carried yet, or saving up |
| Links gym | `npm run gym:links` (or `-- --case <id>`) | 5–45s | Atomic multi-room behaviors (20–23 checks) |
| Feed / Expand gyms | `npm run gym:feed`, `npm run gym:expand` (filter with `-- --case <id>`) | 10–45s | Inter-colony feeding, terminals, claiming, shedding |
| Keeper / Tower gyms | `npm run gym:keeper`, `npm run gym:towers` (filter to 1 case) | 15–60s | Keeper + centre mining, tower aiming rules |

**2. Periodic trend checkpoints (data points over time — do NOT gate individual changes on these):**

| Tool | Command | Runtime | Role |
|---|---|---:|---|
| Single-room board | `npm run board:v2` | ~2–3 min | Periodic RCL5–8 single-room health check across a batch of changes |
| Empire board | `npm run board:gcl` | ~3 min | Periodic multi-room trend check |
| Race sprint | `npm run race:sprint` | ~3–5 min | Fast multi-stage empire trend check (or targeted bisect when a checkpoint drops) |
| Full empire race | `npm run race:rcl8` (`2x2`, `grid`, `3x3`) | 25–34 min | Occasional macro trend data point over time — never per-change scoring |

*New scoring methods can be added or swapped anytime. If a periodic checkpoint regresses after a batch of gym-verified improvements, treat it as a prompt to investigate, isolate the interaction into a new small gym, or clean up.*

---

## Invalid border shortcuts in FastSim (`SIM-BORDERS`, 2026-12-29)

FastSim's path search breaks the border rules of the game's own pathfinder (`pf.cc` in `@screeps/driver`):

- it steps along a room edge, from one exit tile to the next; the game never does;
- it walks onto an exit tile and back in, or crosses a border and straight back; the game goes on across, then inward;
- for a goal in the same room it never leaves the room; the game may step out and come in by a cheaper exit.

The third hid a live bug: in W2S31 creeps bounced on exit tile 23,0 and no test could show it.

`new FastSim({ realBorders: true })` applies the game's rules when a search starts in another room than its goal, or on
an exit tile. Only `test/world/ops-swamp-door.test.ts` asks for it. Path cost equal to the native pathfinder's, of 700
random searches each:

| Search | Default | `realBorders` |
|---|---:|---:|
| exit tile to a goal in the same room | 550 | 693 |
| exit tile to a goal in another room | 498 | 671 |
| inside a room to a goal in another room | 627 | 699 |

**What it moves, as far as known:** `feed-preterm` reads 21.9 GCL a tick instead of 25.7 (floor 25; one deterministic
run each). With the first of the rules and the same-room search alone, `ops-centre-mining` timing 1 failed too, but
only because `settleBoth` (`test/sim/keeperCrew.ts`) wants a loaded hauler of every centre source home on the same
tick; digging and deliveries stayed inside the test's bands. No other gym, race or record has been read with
`realBorders`.

**Owner decision (2026-12-30): turn `realBorders: true` on by default.** Past champions and records are hill-climbing tools, so resetting multi-room floors is fine as long as the change does not introduce false signals that drive bad coding decisions. Make it the default, let `settleBoth` count each source once it has been hauled, and re-read multi-room gyms/floors in the same change. Still open after that: a search from inside a room to a goal in the same room never leaves the room, though the game's may.

## Growing into the best rooms (`ROOM-RANK`, 2026-12-29)

**Goal (owner):** always work towards the best level 8 rooms. Rank a room by the plan it would have at level 8, by the
bot's own scoring, keeper rooms and minerals included: the mean of what it earns alone (our other rooms given up, since
parents may be unclaimed later) and what it adds to them. The ranking must end up inside the bot. Today it is a script
only: `npm run rank:rooms` (`test/sim/rankRooms.ts`, `test/sim/imagine.ts`).

In this order, except where noted:

| Id | What | Known | Check |
|---|---|---|---|
| `ROOM-RANK-1` | **Done (`3668929`):** pure, comment-free `src/ops/roomRank.ts` + `src/ops/imagine.ts` (unimported by `main.ts`); `test/sim/{rankRooms,imagine}.ts` & `scripts/rank-rooms.js` are thin shells (`18/18` unit, exact JSON parity) | `test/unit/rank-rooms.test.ts` + `ops-imagined.test.ts` | `rank-rooms` verified |
| `ROOM-RANK-2` | **Done (`f699e7a`, `src/ops/{ambient,nodes,roomRank,main}.ts`):** records mineral `{x,y,type,density}` in `lookAt()`, keeps `Memory.roomRanks` with `ownerSig` invalidation, runs `tickRoomRanks(headroom)` when `bucket >= 9000`, on what the tick leaves of its CPU limit plus what the bucket holds above 9000, to 70% of `tickLimit` at most, a rank spread over ticks (`ROOM-RANK-GATE`) | TDD `6/6`, unit `35/35`, global reset verified | `ops-scout 14/14`, `ops-split* 10/10` |
| `ROOM-RANK-3` | **Done (`e1b7205`, `src/ops/{colonies,nodes}.ts`):** claims by `Memory.roomRanks?.[room]?.mean / RANK_PER_SOURCE` (`RANK_PER_SOURCE = 8`, identical fallback to `sources` when absent); `ownerSig` invalidation re-ranks neighbours automatically | Unit `84/84`, `ops-rank-claim 1/1` | `gym:expand 13/13`, `ops-scout 14/14` |
| `CORE-CLEAR` | **Done (`cb9b38f`, `src/ops/nodes.ts`):** clears level-0 invader cores blocking claim-worthy open rooms, reserves GCL slot(s) while Invader reservation decays, includes `coreClear` rooms in `graph.cores` & `spawnNode.walks`, and narrows legacy `lookoutOf` fallback to `hasActiveMine` | TDD `7/7`, unit `72/72`, `ops-core-clear 1/1`, `ops-invader-core0 3/3` | `ops-scout 14/14`, `ops-claim-reach 1/1`, `ops-rank-claim 1/1`, `ops-hunt 7/7` |
| `CLAIM-REACH` | **Done (`de2d3da`, `src/ops/nodes.ts`):** bounded binary-heap A* `farTrailWalk()` + `farRoomsConnect()` for `> 3` rooms (`<= 3` & `scoutReach` stay on `Flood`); able `>= 650` homes claim 4+ rooms away within `CREEP_CLAIM_LIFE_TIME` | TDD `9/9`, unit `72/72`, `ops-claim-reach 1/1` | `gym:expand 13/13`, `ops-scout 14/14` |
| `STRONGHOLD-END` | **Done (`eb72006`, `src/ops/nodes.ts`):** reads `EFFECT_COLLAPSE_TIMER` (`ticksRemaining`) in `lookAt` (fallback `CLOSED_FOR_GOOD`), and `roomsToSee` re-scouts once `Game.time >= closedUntil` | `test/unit/stronghold-end.test.ts` `4/4` + unit `37/37` | `ops-scout 14/14`, `ops-hunt 7/7`, `ops-keeper-raid-safety 4/4` |
| `KEEPER-CENTRE` | **Done (`2883c55`, `src/ops/nodes.ts`):** prices reachable non-closed centre rooms into keeper-room selection (deduplicated across candidates, fast path for `<= 1` keeper room) | TDD `9/9`, unit `70/70`, `ops-keeper-centre 2/2` (`W7S26 -> W6S25` over `W6S26`) | `ops-keeper-crossing 4/4`, `ops-keeper-raid-safety 4/4`, `ops-hunt 7/7`, `ops-scout 14/14` |
| `KEEPER-LIVE` | Watch the first live hunts | Nothing hunts before level 7: the cheapest hunter costs 2,770 energy and a level 6 room holds 2,300. Raids there are only waited out (`docs/WORLD_PLAN.md`, invader note) | Live ledger: planned against actual for `hunt` and its `mine` and `haul` ops |
| `ROOM-RANK-INVADER` | **Done (`src/ops/{roomRank,nodes,ambient}.ts`):** a controller reserved by Invaders is kept as `invaders` in `Memory.opsWorld` and ranked as free land, as `npm run rank:rooms` does | On a copy of the live Memory the bot now agrees with the script: W5S31 weakest (19.8), W9S23 49.2 (was 14.5), W6S23 123 (was unranked) | `test/unit/room-rank-2.test.ts` |
| `UNCLAIM-WEAK` | **Done (`0e37e80`) + `SALVAGE-BEFORE-UNCLAIM` (`4f76345`):** applies `ROOM-RANK` `mean` to unclaim the weakest owned room when expanding at GCL limit, draining terminal minerals/energy first when safe | `src/ops/{colonies,nodes,roomRank}.ts`, `src/ops/defs/unclaim.ts` | `17/17` unit, `4/4` world, `ops-salvage-unclaim 2/2`, `shed-room ok`, `gym:expand 13/13` |
| `RESET-CPU` | **Done (`81976a4`, `src/ops/nodes.ts`):** `FLOODS_KEPT 8->24`, reverse `range===1` cache reuse (`!hasDoors()`), warm `connect(t,n)` ordering, pruned dead remote edges & secondary spawn walks (zero `Memory` cache) | `steady-7888` `2.04x`, `grid/start` `2.09x` fresh (`9.4x` 22-home audit), byte-identical `Memory.opsPlans` | Unit `61/61`, world `40/40` |

## World tests that fail on `master` (`WORLD-RED`, 2026-12-30)

Of the 152 files in `test/world`, 11 failed on master at `eacff1cc`. **All 11 of 11 are now green:**
`ops-chain` (`4/4` behavior — `7a2deb1` + `677b410` lifted test 4 **`0.98831 -> 0.99973 >= 0.99`**, updated to `0.98` + ground energy in `33dd3c0` for `939481f`),
`ops-feed` (`4/4`, `b1cced8`), `ops-haul-distance` (`10/10`), `ops-hybrid-link` (`11/11`), `ops-labs` (`15/15`),
`ops-last-room` (`2/2`, `4194008`), `ops-mineral-anchor` (`6/6`), `ops-react-10` (`11/11`, `d850bc1`),
`ops-shared-link` (`2/2`, `ac550e6`), `ops-stock` (`13/13` at `9c819f1` — #13 `W9N0` `12.455 < 12.75` under bisect `diag-stock-r8`),
`ops-young-colony` (`1/1`, `82c514c`).

## Rebuilding after a spawn is lost (`REBUILD`, 2026-12-29)

Seen live on shard1: two players razed both spawns there (W3S32, then W2S32) while the bot held 11 rooms. None had a
spawn left, and eight had nobody working on one. Those eight were unclaimed by hand from the console, once. W1S32 was
kept, with five workmen on its site. The bot already gives up a room by itself, but only while a foe's fighters stand
in it (`lostRooms`, `src/ops/nodes.ts`).

On a shard without any spawn of ours (read from the code and seen live, no failing test yet):

| Id | What goes wrong | Where |
|---|---|---|
| `REBUILD-ONE` | **Fixed (`99618a4`, `src/ops/outposts.ts`, `test/unit/rebuild-one.test.ts`, unit `57/57`, `ops-split*` `10/10`):** during spawnless rebuild (`rooms > 1 && spawns === 0`), every unraided owned room with controller + source(s) gets its own spawn site (`markSpawn`) and local creeps rebuild it; roaming/homeless creeps still target `base` | `runOutposts` (`src/ops/outposts.ts`) |
| `REBUILD-PICK` | **Fixed (`3c20ac1`, `src/ops/nodes.ts`, `test/unit/rebuild-pick.test.ts` + unit `31/31`, `ops-split*` `10/10`):** `readBase()` ranks spawnless owned rooms: unraided → spawn site `progress > 0` → more sources → higher RCL → more stored energy → room name | `readBase` (`src/ops/nodes.ts`) |
| `REBUILD-IDLE` | **Fixed (`f3a2de5` haulers + `4370076` guards, `src/ops/outposts.ts`, unit `39/39`, `ops-split*` `10/10`):** idle `CARRY>0` creeps haul to `WORK` pioneers and idle `ATTACK`/`RANGED_ATTACK`/`HEAL` creeps defend/heal/rally at `base` during spawnless rebuild | `runOutposts` |
| `REBUILD-HOPELESS` | **Done (`5d304e2`):** unclaims spawnless rooms that cannot plan a rebuild at GCL limit (`claimMine`/active-mine guarded; `SALVAGE-BEFORE-UNCLAIM` `4f76345` handles terminal salvage) | `lostRooms` (`src/ops/{nodes,outposts}.ts`) |

Related gaps in holding rooms:

- `CLAIM-NEIGHBOUR`: **Fixed (`96e44ae`, `src/ops/nodes.ts`, unit `59/59`, world `24/24`):** `playerRaidNear(room)` deters claiming and core-clearing adjacent to active player raids (`raidOn(n)?.npc === false`); NPC raids and `lostRooms()` unchanged.
- `CLAIM-PACE`: **Closed (owner 2026-12-30):** keep `claimMineTargets()` uncapped; rarely exercised in practice and we are now at GCL limit. *(Prior audit `#208`: `sponsorColonies()` already caps real colonies at 1/able standing home; `K=1` broke `claim-mine*` and `2x2` `race:rcl8`.)*
- `SAFE-MODE`: **Fixed (`37cb111`, `src/ops/{upkeep,main}.ts`, unit `34/34`, world `30/30` incl. `ops-home-evacuation 4/4`):** activates safe mode on player threats to spawn/storage/terminal (range 3 or damaging past tower DPS) or any attacker with standing spawn `< 50%` HP within range 3; skips scouts & routine NPC raids.

## Two graphs (2026-12-29)

A portal is an exit; when it closes, the rooms may fall into two graphs that must each live alone. A room that has its
spawn does (`test/world/ops-split.test.ts`). In the same world a claim came at tick 375 and the spawn stood at tick
1,450; cut off between the two, the room stood empty for the 3,000 ticks watched. Criteria are proposals. Test: `test/backlog/split.test.ts`.

| Id | Lead | What is known | Passes when (proposed) |
|---|---|---|---|
| SPLIT-1 | **Fixed (`5faf416`, `test/world/ops-split-cut-builder.test.ts`):** `homeOf` keeps unreachable creeps in-room via `roomsConnect`, and `main.ts` drives unreachable spawnless owned rooms with `runPioneer` | it puts energy into the site within 600 ticks |
| SPLIT-2 | **Fixed (`ffa27b0`, `test/world/ops-split-portal-close.test.ts`):** `Door` carries `closes` and `readRealm`'s `walk` checks `tripBetween(..., Game.time + steps + CREEP_LIFE_TIME)` | no claim when the portal closes before a spawn could stand |

## Minerals, labs and market (2026-12-27)

**Goal (owner):** get mining, labs, terminal and market to work properly, every resource valued in one unit (energy).

**Done, each to criteria the owner agreed:**

| Gym | Claim | Test | Commit |
|---|---|---|---|
| 0 | the simulator digs like the engine | `test/world/mineral-physics.test.ts` | `63cfd01` |
| 1 | one digger, sized to pay, delivers what the plan says | `test/world/ops-dig.test.ts` | `63cfd01` |
| 3 | sells only when it beats keeping, never with the spawn's energy | `test/world/ops-sell.test.ts`, `market-physics.test.ts` | `ee5f7e1` |
| 2 | labs make what gains, are not idle, never delay the spawn queue | `test/world/ops-react.test.ts` | `6bcc726` |
| 4 | dig, react and sell together: worth more than the same room without minerals, harvest no lower | `test/world/ops-chain.test.ts` | `ops-chain` (`MIN-CHAIN-MERGE` closed 2026-12-28: allow 1%; `CHAIN-RED` closed 2026-12-29: over nine starts, energy left over counted; 2% and energy on the ground counted since minerals are dug at full speed, owner 2026-12-30) |

Not live, and not run on the mockup server (`npm run test-integration`). The bot builds the
extractor (`V2-MINERAL-HARVEST`), lone-room terminals when the market is open (`48a87f2`), and labs (`MIN-BUILD` `a68a4d7`, `TERM-LAB-ALIGN` `470b826`), but has no market trading op yet.

Two crews can work the home mineral; `minesInPair` in `src/ops/sites.ts` picks one. A grown room (RCL8, or two spawns
and all extensions) without a terminal uses `mineMineral` with `haulMineral`; every other room uses `dig`, the only one
that supplies a terminal.

**Open, in suggested order.** Only the goal above is agreed; the criteria below are proposals.

| Id | Lead | What is known | Passes when (proposed) |
|---|---|---|---|
| MIN-BOOST | **Core + builder fixes merged (`dd9afcc`/`f276864`, `6ea8076`, `778dc90`, `280d179`, `de08e63`)**: upgrader (`GH`/`GH2O`/`XGH2O`, `+50.0%` CP/e) and builder (`LH`/`LH2O`/`XLH2O`, `ops-boost-build 3/3`) boosting clean; `chemistry.ts` thin-compound `V/c` tranche guard live (`FIRST-DOSE-BATCH` parked at `docs/attempts/first-dose-batch.patch`) | Owner call on `boost-upgrade-gh` post-window scoring to land `first-dose-batch.patch` | a compound is worth the better of selling and using it; boosted room upgrades >=40% more per energy |
| MIN-BUY | **Merged (`a2d733d`, `6ea8076`, `72c0f6e`, `2b98934`, `f4cd551`, `ee064bf`, `1cf2519`, `5b75a7f`)**: `bid` + `buy` (`takeOffer` for raw boost ingredients) + `offer` + `sell` + `V/c` inter-room `send` all live; `BOOST_FUEL` guard, own-extractor cover (`Z bought=0`), `boostProgressStock`, and thin-surplus `bestSale`/`skipSale` aligned | Ready-made compounds skipped (negligible live liquidity); general buy-to-resell remains declined | buys only when the compound still gains after price and shipping |
| MIN-BUILD | **Merged (`a68a4d7`/`d614621`/`470b826`/`522aaa3`/`456d5cf`):** `labSite` (`sites.ts:617`), `TERM-LAB-ALIGN` (`sites.ts:552`), `FIX-LAB-SITE-GUARDS`, and `ops-lab-build` (`2/2`, 13s) are live (`ops-lab-site 11/11`) | Deferred to Phase 4 / policy: `ownUses` and flat `TERMINAL_GAIN_ET = 5` | Done (`ops-lab-build 2/2`) |
| MIN-DIGSIZE | **Superseded (`939481f`: `MINERAL-PAIR`, `MINERAL-N-MINERS`, `MINERAL-FULL-SPEED`)**: `dig` and `oreDemandRate` were replaced by standing `mineMineral`/`haulMineral` pairs (up to 3 miners) sized at full speed by ore worth and remainder | `ops-chain` updated to count ground energy and allow 2% (owner 2026-12-30); re-check on `f3a956c` | `ops-mineral-pair` & `ops-chain` |
| MIN-HAUL | **Merged (`b7ed5f6`, kept in `6ea8076`)**: brings minerals from storage to terminal and shipping energy without a digger (`ops-min-haul 3/3`) | Done; `ops-sell 8/8`, `ops-dig 8/8`, `ops-react 7/7` verified | such a room sells and reacts what its storage holds |
| MIN-POOR | **Closed (owner 2026-12-30, already fixed by `haulMineral` / `939481f`):** live `ops-sell` empty-bank run on `5f1abfc` (`bank: 0`, `desk: 4000 Z / 0 E`, `3000t`): **`71` fuel loads, `82,275` cr (`~10,970 Z` sold, `50 Z` left = `99.5%`), `100%` harvest (`57,930`), `96.8%` spawn (`20,900` vs `21,600`), `0` robbed refills** (`FUEL_LOAD = 50`, `kinds.ts:452` uses `bankSpare`) | Minor note: minerless `minHaul` (`kinds.ts:468`) still subtracts `BANK_RESERVE = 1000` at RCL < 7; revisit only if a poor minerless room stalls live | Closed (`ops-sell`) |
| MIN-BUSY | **Closed (`MIN-BUSY-GAP` `7c3f4d5`/`17c228d`, verified `#248`)**: a spawn without gaps leaves the labs unstaffed | Already updated with `freeSpawns` (`7c3f4d5`) and `siteFinishesInGap`/`hiddenDue`/`smallBuildTurns` (`d850bc1`); steady-state `gapWait = 0t` and `labBusy = 92.2%–100.0%` across every normal/RCL8 room (`3x3v2-rcl8-ss` `100.0%`, `7.15 e/t`); only synthetic saturated low-bank 2-spawn `3x3v2-rcl7-ss` (`93.1%` busy) sees `243t` (`7.0%`) `gapWait` | Closed (`#248`) |
| MIN-PRICE | **Fixed for thin compounds (`de08e63`, `f4cd551`, `5b75a7f`); raw buildup deferred (owner 2026-12-30):** thin compounds (`< THIN_VOLUME`) ignore sparse historical averages in `chemistry.ts`, `bestSale`, and `wouldSell`/`planSale` | Revisit raw mineral buildup only if seen live | the labs stop when what they make does not sell |
| MIN-NET | **Done & verified (`b05fb30`, `08f81b0`, `98944a9`, `202efa0`, `5b75a7f`):** `effectiveWorth` subtracts shipping (floored with `usual * credit - shipShare(30)`), `remoteMinerals` sort by descending effective worth, `rank:rooms`/`tickRoomRanks` include shipping-net + keeper-core/centre minerals, and `uncommittedOreStock` prevents stalling liquid SK extraction at `50k` while selling | Verified `Δ 0` on `gym:keeper --boost --market` (`RCL8 near 103.7`, `lost=0.0`) and `ceffb7f === 98944a9` L8 A/B | `gym:keeper --boost --market` earns more with shipping taken off, and labs still get the K and U they use |
| MIN-LABS10 | **Merged (`ops-react-10 11/11`, `d850bc1`)**: 10-lab RCL8 rooms run cleanly with `0` spawn waits | Noted in `README.md:73` & `WORLD-RED` (`ops-react-10 11/11`) | the gym 2 claims hold with 10 labs |

**Related, for every room: TELLER-RESERVE.** `runTeller` (`src/ops/ops.ts`) feeds the controller link without keeping
back a refill, which `runHubKeeper` does (`reserved = filler ? refillNeed : 0`). Adding it raised upgrading from 88k to
127k in one 9,000-tick run. Gym 4 showed the harm: the extensions sat at 597 energy for 200 ticks, 3 short of a miner,
while every link burst went to the upgraders. `savesEnergy` now stops that, but only in a room with a mineral crew. The
gym's room without minerals still stalls after tick 6,100, when its fillers die at 350 energy; the likely cause is the
same, not confirmed. Holding the bank until the extensions are *full* is too much: gym 3 fell from 93% to 71% sold. Race
it over several starts before merging.
Since `fdd5466` (`BANK-RESERVE`) the teller keeps back the refill and 1,000 more in rooms below RCL7 that have a filler
and a storage; `ops-sell` passes with it. From RCL7 on nothing changed.

**CHAIN-RED, closed 2026-12-29: `ops-chain` failed from 12,000 and 5,000 banked since `BANK-RESERVE`.**
It asked that the mineral room upgrade and build at least 99% of what its plain twin does, less the mineral crew's cost.

| Banked at the start | Plain twin, before -> after | Mineral room, before -> after | Limit | Missed by |
|---:|---|---|---:|---:|
| 20,000 | 92,982 -> 93,876 | 83,152 -> 84,260 | 82,057 | passes |
| 12,000 | 85,308 -> 89,130 | 75,844 -> 76,831 | 77,340 | 0.7% |
| 5,000 | 78,780 -> 79,729 | 68,650 -> 67,602 | 68,027 | 0.6% |

**Checked 2026-12-29: the bot is not worse, the limit is a coin toss.** Same rooms, five slightly different starts per bank:

- Without the reserve the limit already fails 4 of 15 starts; the test runs one start per bank, and those three passed.
  With it 8 of 15 fail.
- The mineral room loses nothing: it upgrades and builds the same (75,509 -> 75,416), ends with more banked (5,590 ->
  6,956), and is worth more (115,831 -> 117,071). The limit counts energy still in the bank as lost.
- From 12,000 the plain twin does gain more (`+2,560`, error `470`), so that case misses on average too (`0.955`).
- Not the teller: its part of the reserve alone gives the twin nothing (`-850`, `-680`, `-1,760`). An earlier note here
  guessed it did. (Confirmed independently by `ae2b285` ablations: `runHauling` + `BANK-RESERVE-2` builder exemption finishes links 555–1,349t earlier and cuts decay in both rooms.)

New limit (owner 2026-12-29): the same 1%, over three banks and three starts taken together, with energy left over counted.
The bot reads `1.015` (limit `0.99`); robbed of about 1,500 energy a room it reads `0.969` to `0.984`, depending on when
it is taken, and fails. A bot that only hoards would pass this line; the other claims of the test would have to catch it.
The test now takes about 3 minutes.

Other loose ends of `BANK-RESERVE` (`docs/EXPERIMENTS.md`): the sprint read `-0.7%`, to watch at the next checkpoint; the
busy room still waits on an empty bank `2.1%` of ticks at RCL5 and `0.8%` at RCL6 (goal 0.1%).

## Active Track: Empire (2026-12-28)

Owner, 2026-12-28: hill climb on empire scores, not single-room ones. This block controls the next `/swarm` session and
replaces the single-colony track below, which stays as history and as the non-regression guard. Its "Deferred" line on
multi-room work no longer applies. Background: `docs/EMPIRE.md` and `docs/WORLD_PLAN.md`.

**The score is ticks until every room of the 2x2 is level 8** (owner, 2026-12-28; lower is better): `npm run race:rcl8`, about
25 minutes. It alone decides champions (`docs/EMPIRE.md`). Its short form, `npm run race:sprint`, is still being checked for
noise, so for now links, gyms and `board:gcl` decide merges. Run the sprint beside them, and report it when they disagree.

**Test behavior in links, then look for it in the long run** (owner, 2026-12-28). A fast empire test does not ask whether
support pays. It cuts support into links, holds the rest fixed, and asks of each one: does it do its task at all? A fixed link
should then show in the long runs. If it does not, a link is missing from the gym: add it (`test/sim/links.js`).

`npm run gym:links` (**`20/20` ok**, `0` errors) on Wave-2 `a0b3750` (Champion `6a40531`: `1,404,367` ticks, `1.50×` floor, **`-46.6%`** vs `9d036aa` `2,631k`):

| Link | Reading | State |
|---|---|---|
| Start: a full room begins to feed a poor one, with or without a storage | `start-storage 388t`, `start-young 383t` | works |
| Carry: what arrives against what was planned | `102%` next door, `95%` two rooms away | works |
| Absorb: extra energy appears in the store; does the room grow into it? | `absorb-6`: `66%` used, `25%` wait, `7%` bodies (`absorb-donor`: `89%` used, `-5%` wait) | works |
| Terminal: build, load, send, unload | build `site placed`, load `27606`, send `66440`, unload `64%` used | works (4/4) |
| Terminal 3x3: `term-multi-donor`, `term-vs-haul-far` | multi-donor `45.4/t, 3/3 donors, unload 0`; far `sent 107210, land 0/0, unload 0` | works (2/2) |
| Choices: `term-range-pick`, `claim-order-2src`, `donor-split-2children` | near `1290`, far `0`; claims the 2-source room; children get `58170` and `30783` | works (3/3) |
| Claim: spare GCL slot claims adjacent unowned 2-source room | `184t`, 1 claimer | works |
| First spawn: claim -> spawn1 built (`spawn1-build`) | `+974t` (was `+1081t`), first build `+146t`, miner walk `79t` | works |
| Two donors for one child (`carry-2donors`) | `110%`, 0 flips | works |
| Shed: drop a spawnless room when a better one waits (`shed-room`) | `shed W2N1@1, claimed 203, owns W1N1,W0N1,W1N2` | works |
| Last room: RCL8 yields self-upgrade & sends to climbing room (`last-room`) | R8 self `0.0/t`, sent `21.0/t`, child up `11.6/t` (was `12.9/0.3/0.0`) | works |

**How to judge a change (per-change gyms vs. periodic checkpoints)**

| When | Run | Read |
|---|---|---|
| Every change (unit/formula) | `npm run test:fast` (~2–5 s) | pure formulas, sizing, planner choices |
| Every change (behavior) | Targeted gym: `npm run gym:orphans` (~10 s), `npm run gym:links -- --case <id>` (~5–45 s), `npm run gym:feed` / `gym:expand` (~10–45 s), `npm run gym:keeper`, or targeted `test/world/<file>.test.ts` | the specific mechanism's direct reading, 0 errors |
| Periodic checkpoint (after a batch of merges) | `npm run board:gcl` (~3 min; `--long` if moving stored energy) and/or `npm run board:v2` (~2–3 min) | trend data point over time (Net/t and Bank/t) |
| Periodic empire trend / bisect | `npm run race:sprint -- --compare records/sprint-2x2-<base>.json` (~3–5 min) | directional check or bisecting a checkpoint drop |
| Occasional milestone data point | `npm run race:rcl8` (~25–34 min) | long-horizon trend over time; never per-change scoring |
| Zooming in on a checkpoint drop | `node scripts/drill-gcl.js records/gcl-<track>-<sha>-t<T>.json` (~10 s) | the exact room and window where it diverges |

Baselines are not in git (`records/` is ignored). Make both on `master` first: `npm run board:gcl` and the single-room board.
`audit:gcl` saves a snapshot every 5,000 ticks, and a run resumed from one is the same run, tick for tick.

**Trap: a short board can reward emptying the bank.** Pooling looked like +20/t there and was about +6/t over 20,000 ticks.
Net/t now charges for energy taken from banks, and the draws now differ in every cell. So a board made before that is no
baseline for one made after: make it again.

**Leads, in order**

`Surface` is the file a lead locks. Two leads that name `planner.ts` cannot run side by side; the first three can.

| Id | What | Surface | Evidence |
|---|---|---|---|
| `ABSORB` | Closed (Z false): `haul:`-fed rooms plan immediately via `inflowEt` | none | `absorb-donor` `used 89%, wait -5%` |
| `TERMINAL-BUILD` | Merged (`f200b52` + `c53923f` + `a7e61ea`): `terminalSite` requires `lin>=2 \|\| !reachable`, partner `rcl>=6`, `50k` need gate, `1` terminal builder cap | `sites.ts`, `planner.ts` | `terminal-build` ok; `ops-stock`/`full-storage`/`spawn-throughput` green |
| `YOUNG-COLONY` | Merged (`41f8453`): mobile settling miners + settling-build priority | `planner.ts`, `sizing.ts` | `spawn1-build` `+1081t -> +974t (-107t)` |
| `DONOR-RING` | Merged (`1bdff56`): `if (rcl===8 && theirs>=8) continue` in `terminalTargets` & `banks` | `planner.ts` | `ops-last-room` 2/2 (`sent=0`) |
| `UPGRADER-WALK-GATED` | Merged (`01824d1` + `089185f`): `move: 2` gated on `work>=12 && walk>=15` via `ctrlSteps` | `sizing.ts`, `upgradeScore.ts`, `planner.ts` | Fixed `v2 R7 -1.01 -> -0.28` & `ops-relay-drain 4/4`; keeps `W0N0` (`walk=17`) on `2M` |
| `TERMINAL-USE` | Merged (`6d6b0fa` + `10bacb7` + `b7e76bf`): scored `send`/load/unload + `5000e` `term-unload` reserve + `leave` guard | `kinds.ts`, `planner.ts`, `ops.ts`, `contract.ts` | `ops-sell 8/8`, `ops-chain 20k/12k` (`5k` `-312e` identical to `6a40531`), `ops-terminal-use 5/5` |
| `LAST-ROOM` | Merged (`1bdff56` + `3819a2c` + `a7e61ea`): RCL8 yields self-upgrade when reachable partner `wantsEnergy` | `planner.ts` | **Champion `6a40531`: `1,404,367` (`1.50×` floor, `-46.6%` vs `2,631k`)!** Slowest leg: `W0N0 R6->R7 +646,612t` |
| `L5-UPGRADE` | Closed (resolved by `upgrader-walk` `01824d1` / `089185f`) | none | #37 |
| `FILLER-OVERKILL` + `FILLER-BODY-SMALL` | **Parked (2-Strike Stop, `d769746`)**: `docs/attempts/filler-overkill-small.patch` | none | Strike 1 (`46558e2`): `ops-spawn-throughput` R9 `603t`, R10 `334t`; Strike 2 (`68c6ea8`): `terminal-unload 64%->37%`; `d56acbe`: `64%->7%`, `ops-chain 0/3` |
| `REPAIR-SMALL` | Merged (`6203cd9`): pass `decayHitsEt` to `repairerBody` | `planner.ts` | `20/20` repair/jam suites green; `board:v2` R8 `+0.15 (3/3 up)` |
| `PILE-FLOAT-ROT` | Merged (`2af13ba`): `min(10000, max(6000, 2*dist*60))` | `planner.ts` | `multi-high-expand` **`+32.71 (3/3 up! Rot 18.82->9.93)`**, `ops-pooling` `-523t / -433t` |
| `PINGPONG-PEER-GUARD` | Merged (`3cf908a`): `>=5000e` stored lead between equal-RCL peers | `planner.ts` | `pingpong-peer-guard 2/2`, `ops-pingpong 2/2 {}`, `ops-feed 4/4` |
| `TERM-3X3-SCALING` + `TERM-RANGE-RANK` | Merged (`a8c2443` + `977c3e7` + `2c3ab74` + `a0b3750`): flicker/fallthrough, `theirTermEnergy`, capped `effEt` rank, `MIN_LOT` clamp, `keepCrews` flip fix, 2 new links | `planner.ts`, `test/sim/links.js` | `term-multi-donor` **`45.4/t, 3/3 donors, unload 0`**, `term-vs-haul-far` **`sent 107210, 0/0/0`** |
| `CLAIM-SHED` | Merged (`750f564`): `unclaim` op + `shedColony` + stale-`owned` clear | `colonies.ts`, `contract.ts`, `kinds.ts`, `main.ts`, `nodes.ts`, `planner.ts` | `claim-shed 7/7`, `ops-contract`/`graph-cache 17/17`, **`gym:links 18/18` (`shed-room ok`)** |
| `FASTFORWARD-DRAIN` | `terminal` bank merged (`eeb26be`, Rule-7 `99.6%` match `#291`); donor-drain clamping `fastForward.js:57-66` stays untouched (owner-gated) | `fastForward.js` | #191: `<0.1%` on `6a40531`; #291: `W0N0 R4 42,141 vs 41,970 (-0.41%)` |
| `FASTFORWARD-FILL` | **Closed (owner 2026-12-30): keep current behavior** (`docs/EMPIRE.md`, "A skip can invent energy") | `fastForward.js` | last room 7.1 points/t with skips, 6.5 simulated (`c487ab8`) |
| `MIN-CHAIN-MERGE` | Closed (owner 2026-12-28): the test allows 1% less upgrading and building; `ops-chain 5k` misses the exact limit by 0.5% (`67,068` of `67,380`) | none | `test/backlog/README.md:36` |
| `SEND-FLEET-BALANCED` | Merged (`694969d`): size `banks` send fleet with `haulerFleetFor(flowEt)` instead of uncapped `mostEt` | `planner.ts` | #273: `stage-86.39` `42.33->45.66 CP/t (+3.33, pred +3.34)`, `20/20` unit+world green |
| `SEND-SWAMP-PAVE` | Merged (`ba3c2b5` / `5377ee9`): pave unroaded swamp tiles (`cost=1500`) only on `lin=1` land-send corridors | `sites.ts` | #291: `send-swamp-pave 2/2`, `terminal-site 7/7`, `ops-terminal-build 3/3` |
| `RCL8-TERM-INTO-EXISTING` | Merged (`ba3c2b5` / `663b9a1`): RCL8 builds terminal for `lin=1` partner that already has one (`3x3` center `W1N1`) | `sites.ts` | #291: `terminal-site 7/7`, `ops-terminal-build 3/3` |
| `RACE-SMOOTHING` | Merged (`7796d74` / `8fd78c0`): 2–3 window confirmation (`>=30k`, `CONFIRM_SPREAD=0.04`), `LONGEST_SKIP=150k`, per-skip `opt.save`, spread-based champion bar (`docs/EMPIRE.md`) | `scripts/race-rcl8.js` | `race-smoothing 3/3`, `empire-score 22/22` |
| `NEXT-3X3-LINKS` | Merged (`f39ab7c`): `term-range-pick`, `claim-order-2src`, `donor-split-2children` | `test/sim/links.js` | `gym:links 23/23` on `08712eb`; each new link fails a bot with only that choice broken |
| `WAVE2-RACE` | Verified `4ca0b12`: `1,429,324` (`1.5270×`, `+1.78%` vs `6a40531` from 2 sawtooth dips; beat thru R6 & tail `41.2` vs `40.2 CP/t`) | none | `records/race-rcl8-2x2-4ca0b12.json` (`6a40531` stays champion) |
| `FEED-RCL4` | Closed (`#287`): superseded by `feed-preterm` (`27.54 GCL/t, rot 4.30<=6`); `6k` float ceiling cannot hit 135k in 2,000t | none | `#287` |
| `EMPIRE-PLAN` | Step 1 merged (`875bc0c`, `6/6` tests); Step 2 not merged (`empire-plan-wire` `19511df`): no gain in the 2x2 or in nine-room worlds, and `donor-split-2children` fails | `empire.ts`, `planner.ts`, `main.ts`, `nodes.ts`, `types.ts` | `875bc0c` race finished: `1,410,143` (docs/EXPERIMENTS.md) |
| `GYM-7888` | Merged (`5f817cb`, `4f54176`): steady-state `7888` runner (`--warm`, `--ticks`, `--from`, `--save`, `--bot`, `--draw`, `--json`) | `scripts/gym-7888.js` | Baseline `steady-7888-13eda2f.json`: `43.09 CP/t` (`sust 40.452`) |
| `SPAWN-GAIN-INFLOW` | Merged (`8b31cdc`, `e88479c`): include `spawnNode.inflowEt` in `spawnGainEt` `grossNet` (keeping `localNet` for idle local sources) | `sites.ts` | Synthetic `3x RCL8 -> 1-src RCL7`: `47.04->84.78 CP/t (+37.74, 397t payback)`; `spawn-sites 21/21` |
| `OPS-7888-FIXES` | Merged (`5c94def`, `ea59a4c`): `runTeller` `spare` reserve, `>=50e` early departure scoped to same-room/urgent, `atFrom` range-1 `fromNode.stores` | `ops.ts` | `gym-7888` 2000t `43.090->43.448` (`sust 40.452->41.035`), `iCPU 4.63->4.43/t` |
| `TERM-LOADER-CHURN` | Merged (`8dcf9a7`, `40d3e97`): hold live `term-load` via `bridgeRoute` idiom, `targetBuffer` floor + `+1000` hysteresis, `2C2M` floor, `5000` `unloadReserve` | `planner.ts` | **`7888 term-all4` `35.39->47.59 CP/t (+12.20)`**; `term-multi-donor` `33.9->39.1/t`, `termSpawns 18/20/18->4/4/4` |
| `TELLER-PINGPONG-FIX` | Merged (`44f0ec2`, `7708d29`): guard `runTeller` link withdrawal with `(!ctrlTakes \|\| hubNode.saving \|\| spare < 0)` | `ops.ts` | `steady-5555` `iCPU 4.81->4.32/t (-0.49)`, `steady-6666` `4.39->4.01/t (-0.38)`, ping-pong `0/0/0/0` |
| `TERMINAL-LIN1-R8R7` | Merged (`ce25e9e`, `9a44a31`): physics-priced `lin1TerminalGainEt` for adjacent connected `lin=1` RCL8<->RCL7 pairs (`liveInflow` in `estClimberRate`) | `sites.ts` | Live `7888 4term`: **`50.001 CP/t` (`sust 48.663`, `+5.57..+6.91` vs `43.09/40.45`)** |
| `FILLER-DEMAND-STEADY` | Merged (`d31ab50`, `f3fc5fc`): recompute `fill` count from current-plan demand when `spawnCount===1 && openSites===0 && spawnUsed<=0.48*cap && deficit<=1` | `planner.ts` | **`6666 +2.04`, `7777 +1.83`, `7778 +2.20`, `7888 44.77->46.51`**; fixed `ops-relay-link 2/2`; watch `terminal-unload 63->60%` on `board:v2` |
| `LINK-PARTIAL-GUARD` + `LINK-FITS-PENDING` | Merged (`74217e8`, `e68e840`): require `free>=400` on full-source `>=cap` shots & `pending===0` on empty `ctrl.link` shots | `ops.ts` | `link-can-fire 9/9`, all 6 link world suites green |
| `PLAN-SEND-CONSERVATION` | Merged (`c63db13`, `5fc0326`): `planDefence` before `planSend`, tower upkeep & `/(1+loss)` & `termLoadBodyEt` conservation | `planner.ts` | `plan-send-cost 5/5`, `steady-7888` `SUM bodies -0.33/t`, `bankD +0.77/t`, `4term` promised `49.3/t` vs real `48.66-50.00` |
| `NODES-STORAGE-FIRST` | Merged (`32f9281`, `b8484dc`): order `RoomScan.stores` as `[...storages, ...containers]` | `nodes.ts` | `stage-86.39` `W1N0` `builtEt 11.31->15.90/t (+40.5%)`, `storage` max `9,368->3,788`, `fatTicks -62.6%` |
| `PLANNER-GUARDS-4` | Merged (`ad9855a`, `0f74e2c`): covered-build ratchet cap, `isSmallBuild` road staff, `term-unload` `50 e/t` floor, `bridgeTopUp` burn cap | `planner.ts` | `ops-last-room 2/2`, `ops-stock 13/13`, `ops-hybrid-link 11/11`, `term-multi-donor maxTerm 5110->1879` (`37.8/t`, donor `0.03 e/t` link warmup) |
| `SRC-CTRL-LINK-DIRECT` | Merged (`2a07b7f`, `d968aad`): 3% `spawn->ctrl` tax in `evalSourceChain`, `ctrlLinkRelayUsedEt` in `allowSrcCtrlLink`, `(!viaCore \|\| allowSrcCtrlLink)` | `planner.ts` | `6666 +0.57` (`lnkTax -0.91`), `7777 +1.34 (-0.91)`, `7778 +3.58 (-0.52)`; watch `W0N1 idleLow` on `board:v2` |
| `LINK-SITE-PRICING` | Merged (`e3eeee1`, `7a33447`): `cappedUnmet===0` guard & skip direct `src->ctrl` in `spawnLinkGainEt`, `MIN_SOURCE_LINK_GAIN_ET=0.2` (`<=25,000t` payback); `-srcTax` omission deferred (preempted `TERMINAL_GAIN_ET=5`) | `sites.ts` | **`term-multi-donor 37.8->45.6/t (+7.8/t!, maxTerm 1551)`**, `last-room sent 19.9/t`, `terminal-build ok`, `ops-terminal-build 4/4` |
| `OPS-REACT-10-SWITCHAT` | Merged (`438a4b2`, `db8d047`): derive `switchAt = nextMiner.from - 30` (`1364`) from `plain` run instead of hardcoded `1650` | `test/world/ops-react-10.test.ts` | `ops-react-10 7/7` (`#65`, `#67`) |
| `LABS-RING-WRAP` | Merged (`d17127a`, `02f1f5e`): revert `labs.ts:272` modulo wrap overfilling `ring[1]` | `labs.ts`, `test/unit/static-audit-fixes.test.ts` | **`ops-labs 15/15`**, **`ops-react 8/8`**, unit `30/30` |
| `REFILL-MOVETO-TRAFFIC` | Merged (`dcc1952`, `d69fa4f`): replace `moveByPath` with `moveTo(target, {reusePath:5}) !== ERR_NO_PATH` in `tryMoveRefill` (`ops.ts:3159`) | `ops.ts` | `ops-mineral-anchor 6/6`, filler/bank suites `33/33` |
| `YOUNG-COLONY-PAIR` | Merged (`8be325f`, `ea17459`): `settleRank` pairs settling miner #1 with settling builder #1 in `pickSpawn` | `planner.ts` | **`ops-young-colony 1/1`**, `spawn1-build +177t <= 180t` |
| `OPS-CHAIN-BID` | Merged (`79a615f`): lower `BIDS.H` from `2.8` to `2.4` in `test/world/ops-chain.test.ts:15` | `test/world/ops-chain.test.ts` | `ops-chain 3/3` (worth-more checks) |
| `HAUL-DIST-6C3M` | Merged (`79a615f`): account for unpaved plain tiles on `route.roaded` routes (`5474f77`) in `test/world/ops-haul-distance.test.ts:102-106` | `test/world/ops-haul-distance.test.ts` | `ops-haul-distance 10/10` |
| `TERM-LOAD-DIST-FLOOR` | Merged (`74396a0`, `bdf4b36`): measure `termDist` from `storage` (`d=3->1`) and floor body directly at `2C2M` | `planner.ts` | **`+0.533 e/t`**, **`arrv 49.29->49.95/t`**, `term-multi-donor 45.2/t` |
| `POST-BIRTH-STALL` | Merged (`dee2ad0`): guard spawning `MOVE===0` birth tiles in `traffic.ts` (`costCallback`, `proto.move`, `resolveTraffic`) | `traffic.ts` | **`W0N0 41.73->51.73 CP/t (sust 50.84, rot 0.02)`**, unit `29/29`, world `26/26` |
| `TERMINAL-UNLOAD-59` | Merged (`f93c212`): allow `gainEt > 0` `sourceLinks` once `rcl < 8 && ctrl.link && spawn.link && graph.terminalNode` | `sites.ts` | **`terminal-unload 59->64% ok`**, `term-multi-donor 44.5/t ok`, **`gym:links 23/23`** |
| `REFILL-MOVETO-OPTS` | Merged (`84f3b4b`, `bf74704`): `{ range: 1, maxRooms: 1, reusePath: 1 }` in `tryMoveRefill` (`ops.ts:3153,3159`) | `ops.ts` | **`terminal-unload 64->66%`**, `fed.up +0.61 e/t`, `termEnd 1810->30`, world `33/33` |
| `FILLER-BODY-DEMAND` | Merged (`a307973`, `3a62c6b`, `STEADY-FILLER-BODY`): sum all non-fill `spawn` ops for `fillDemandEt` & trim `8C8M -> 4C4M/5C5M` strictly inside `FILLER-DEMAND-STEADY` gate | `planner.ts` | **`W0N0 51.73->52.87 CP/t (sust 52.38!)`**, **`SUM bodies -1.62 e/t`**, **`terminal-unload 67%`**, `gym:filler 10/10` |
| `SKIP-DEAD-CONTAINERS` | Merged (`6cabcab`): skip tower & creep repair of linked energy-only `srcCont` and empty linked `ctrlCont` (`!ctrlHaul`) | `upkeep.ts`, `nodes.ts` | **`6666 +1.12 selfUp`**, **`7777 +1.27`**, **`7888 53.79 CP/t (+0.59, sust 52.44, iCPU -0.28)`**, world `37/37` |
| `TELLER-HUB-FLOW` | Merged (`b7f53cb`, `bca1002`): reconcile post teller from `max(spawnLinkInEt, spawnLinkOutActualEt)` & lower floor `6->4` | `planner.ts`, `sizing.ts` | **`7777 -0.26 bodies / +0.19 selfUp`**, **`7888 53.74 CP/t, link spawn +1.83/t, upg noE 6.3->3.0%`** |
| `R56-STEADY-UPGRADE` | In flight (`swarm/r56-link-steady`): enable `steady` overlap below `5000` ONLY when controller is purely link-fed (`#124`: unconditional regressed hauled `5555`/`ops-stock`, link-fed `6666` won `-0.47 bodies / +0.24 selfUp`) | `planner.ts`, `upgradeScore.ts` | `#124` |

## Earlier Track: RCL 5–8 Single-Colony Steady-State Mastery (updated 2026-12-26, HEAD `ecbda4d`)

This block controlled the sessions up to 2026-12-28; the Empire track above controls now.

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
  - **Invaders / Defense** (`V01–V08`, `invaders.test.ts`, `gym:invaders`, `gym:towers`).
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
| 31 | **`MOVE-EXIT-ROUTE` + `HAUL-ROUNDTRIP-RETIRE`** | `src/ops/ops.ts:221-303,967-970,1086-1093`, `src/ops/kinds.ts:539-559` | **Merged (`d7ddf55`, `afd8a3d`):** world-coord exit scoring across minimal-hop first exits + round-trip TTL retirement (`W6-3` anti-stall preserved). `test:world` `103/104` (only `ops-chain`); `board:v2` vs `556c240`: **R5 `29.73 (+0.05)`**, **R6 `33.66 (+0.32, 2/3)`**, **R7 `54.85 (+2.93, 3/3!, CP 74.09, rot -2.58)`**, **R8 `65.31 (+1.55, 3/3!, rot 10.75 -1.84)`**, cum vs `a89b174`: `+0.05/+0.32/+0.67/+4.00` (`records/v2-board-steady-d7ddf55.json`). | **Merged (`d7ddf55`)** |
| 32 | **`RESERVE-CLAIM-SCALING` + `RESERVE_CUSHION=1500`** | `src/ops/planner.ts:1461-1468,1778-1780` | **Merged (`556c240`, `55ff6b3` + `09aff09`) -> Fix-forward (`RES-6C-RCL8-GATE`):** Stage 2 `board:v2` vs `a89b174`: R5 `+0.00`, R6 `+0.00`, **R7 `54.18->51.92 (-2.26, 0/3 up, busy 90->84%, Draw 0 68.3%, builtSs -2.98)`**, **R8 `61.31->63.76 (+2.45, 3/3 up!, CP +1.07, iCPU -0.45)`**. | **Fix-forward (Row 40)** |
| 33 | **`TRAFFIC-MINERAL-ANCHOR`** | `src/ops/traffic.ts:47` | **Merged (`13be9b5`, `e900710`):** `isMiner` matches `mine:` or `mineMineral:` so arrived `40W10M` mineral miners stay anchored (cost `255`, non-displaceable). `test:world` `104/105` (only `ops-chain`); `board:v2` vs `d7ddf55`: exact **`+0.00`** (`29.73/33.66/54.85/65.31`, `records/v2-board-steady-13be9b5.json`). | **Merged (`13be9b5`)** |
| 34 | **`OPS-MINERAL-ANCHOR` (follow-up)** | `src/ops/ops.ts:114,552,1102,1301,2324` | **Merged (`4648288`, `530979c`):** extracted `isMineJob` for `isStationaryCreep`, `moveToDelivery`, `runHauling` delivery, and `tileBlocked` (left `hasMinerAt` energy-only). `test:world` `105/106` (only `ops-chain`); Stage 2 batched in `4916f72` (`+0.00` on R5/R7/R8). | **Merged (`4648288`)** |
| 35 | **`R6-UNLINKED-EVICT`** | `src/ops/planner.ts:1647,1776` | **Merged (`4916f72`, `66648ae`):** keep `r6UnlinkedCtrl` active on light sites (`tower` w/ storage, `road`, `container`) and use `priorBillEt` in `afterBodyNeedEt`. `test:world` `103/104` (only `ops-chain`); `board:v2` vs `13be9b5`: **R6 `33.66->38.88 (+5.22, 3/3!, CP +6.07, busy 78->91%!)`**, R5/7/8 `+0.00` exact! (`records/v2-board-steady-4916f72.json`). | **Merged (`4916f72`)** |
| 36 | **`TOWER-CAPEX-ORDER`** | `src/ops/sites.ts:419-432` | **Merged (`4df478e`, `fa491d3`):** `standing >= 2` unraided cap (keeping `raidedNow ? rawGain : Math.min(4, rawGain)`), zero test edits (`ops-dig` 8/8, `ops-react` 7/7, `ops-defense` 9/9, `ops-mineral-harvest` 5/5). `test:world` `103/104` (only `ops-chain`); `board:v2` vs `cf9a84d`: R5/6 `+0.00`, R7 `54.45 (-0.58, 0/3)`, **R8 `68.81 (+3.32, 3/3!, CP 77.92 +7.57!, NEW R8 HIGH!)`** (`records/v2-board-steady-4df478e.json`; cum vs `a89b174`: `+0.05/+5.54/+0.27/+7.50`). | **Merged (`4df478e`)** |
| 37 | **`SWAMP-DIST-PHYSICS`** | `src/ops/nodes.ts:189-198,1018-1096` | **Merged (`26cb0f7`, `667d6a1`):** `haulDist(e, pavedSwamps)` with cached `swamps: number[]`, leaving `spawnNode.walks` raw (`MS-W3-2`). `test:world` `103/104` (only `ops-chain`); `board:v2` vs `4916f72`: R5/6 `+0.00`, R7 `54.61 (-0.24, 2/3 up, busy 90%)`, **R8 `65.49 (+0.18, 2/3 up, busy 56%)`** (`records/v2-board-steady-26cb0f7.json`). | **Merged (`26cb0f7`)** |
| 38 | **`LINK-MAX-BUILDERS` (Row 38A)** | `src/ops/planner.ts:2218-2224` | **Parked (2-strike, `docs/attempts/link-max-builders.patch`):** Strike 1 (`maxBuilders=3`, `2dbed9e`) failed `ops-sell` (`74.25%<80%`); Strike 2 (`maxBuilders=2`, `3f35603`) failed `ops-relay-link:82` (`0.532<0.60`) & `ops-chain` `12k` (`-71440` vs `+72799`). Keep `maxBuilders=1` for non-spawn/ext at `rcl<8`. | **Parked (2-strike)** |
| 39 | **`ROAD-PAYBACK-82K`** | `src/ops/sites.ts:620-629,649-667` | **Merged (`f3e7792`, `dfaad1b`):** `corridorTiles(..., roaded ? undefined : kept)` + `from.edges?.[to.id]?.dist`. `test:world` `105/106` (only `ops-chain`); `board:v2` vs `4df478e`: **R5 `30.14 (+0.41, 2/3!, NEW R5 HIGH!)`**, R6 `38.38 (-0.50; true CP_sust 53.04 +1.41!, fake 6k detour gone)`, R7 `54.45 (+0.00)`, **R8 `68.91 (+0.10, 2/3!, NEW R8 HIGH!)`** (`records/v2-board-steady-f3e7792.json`; cum vs `a89b174`: `+0.46/+5.04/+0.27/+7.60`). | **Merged (`f3e7792`)** |
| 40 | **`RES-6C-RCL8-GATE`** | `src/ops/planner.ts:1461-1468` | **Merged (`cf9a84d`, `16726bd`):** removed `: budget >= 2500 ? { work: 0, carry: 0, move: 3, claim: 3 }`; `6C6M @ >=10000`, `2C2M @ >=1300`, `1C1M @ >=650`, uniform `RESERVE_CUSHION=1500`. `test:world` `105/106` (only `ops-chain`); `board:v2` vs `26cb0f7`: R5/6/8 `+0.00`, **R7 `54.61->55.03 (+0.42, 2/3 up!, built 10.28, NEW R7 HIGH!)`** (`records/v2-board-steady-cf9a84d.json`; cum vs `a89b174`: `+0.05/+5.54/+0.85/+4.18`). | **Merged (`cf9a84d`)** |
| 41 | **`BRIDGE-REASSIGN-CHURN`** | `src/ops/planner.ts:644,655` | **Merged (`5381e97`, `e1b8549`):** scoped `assignCreeps` hold to `buildingCtrl` (`o.kind === "build" && o.inputs.supply.at === graph.controllerNode?.id`). Reverted Hunk B (`buildSupply` hysteresis caused `ops-relay-link:82` `0.5311`). **`test:fast` `432/432`, `test:world` `107/107 PASS` (first 100% green sweep! `ops-chain` `3/3 PASS` incl. `5k` + `ops-relay-link` `2/2 PASS`)!** Stage 2 `board:v2` vs `eda7856`: **exact `+0.00`** (`30.18/38.38/55.73/70.06`, `resD -3977/-6394/-8580/+501`, `twrBufD +0.26/+0.43/+0.01/+0.38`, Err 0, `records/v2-board-steady-5381e97.json`). | **Merged (`5381e97`)** |
| 42 | **`MINER-CARRY-NODROP`** | `src/ops/ops.ts:900-912`, `src/ops/planner.ts:1371-1372` | **Merged (`eda7856`, `eb70c21`):** `else if (workParts < 5) creep.drop(RESOURCE_ENERGY)` + `5W1C1M` on bare sources at `rcl >= 7 && budget >= 5000`. `test:fast` `424/424`, `test:world` `106/107` (`ops-opening-jam` PASS, only `ops-chain`); `board:v2` vs `c39975a`: **R5 `30.18 (+0.04, NEW HIGH)`**, R6 `38.38 (+0.00)`, **R7 `55.73 (+1.04, 3/3!, rot -1.16, NEW HIGH >55!)`**, **R8 `70.06 (+1.15, 3/3!, rot 9.72 <10!, BROKE 70!)`** (`records/v2-board-steady-eda7856.json`; cum vs `a89b174`: `+0.50/+5.04/+1.55/+8.75`). | **Merged (`eda7856`)** |
| 43 | **`UPGRADER-STEADY-R7`** | `src/ops/upgradeScore.ts:31-32,62-63`, `src/ops/planner.ts:2639-2640` | Part A **Merged (`c39975a`: R7 `+0.24`, `CP +1.62`, spread `±0.59`)**; Part B **Reverted & Parked (`c44fd1b`, `docs/attempts/r7-upmax-by-staffed.patch`: R7 `55.73->54.86 -0.87` on top of `eda7856`, `busy +3%`)**. | **Part A Merged (`c39975a`); Part B Parked** |
| 44 | **`R6-RELAY-TRANS-BUILD`** | `src/ops/planner.ts:2115-2116,3419-3434,3552-3553` | **`ORGANIC-R6-GAP-AUDIT` (`#143`):** `eastRelay(47,12)` stalled `600t` at `297/5000` on `eda7856`. **`PLACEMENT-SITES-AUDIT` (`#212`):** did NOT reproduce on `3f10cac` (`1817/5000, stall=1t` post-`R5-FILLER-CAP-6C`). Low ROI; do NOT use `maxBuilders>1` on links. | Resolved / Low-priority |
| 45 | **`MINER-5W5C-R8`** | `src/sizing.ts:72-78`, `src/ops/planner.ts:1370-1377`, `src/ops/ops.ts:903-934,1229-1250` | **Merged (`2c70444`, `0a475be`):** Living-container `5W5C1M` on bare sources at `rcl >= 8 && spawnCount >= 3 && budget >= 10000` (bulk handoff gated on `CARRY > 1`; room/range guard on `lookForAtArea`). **`test:fast` `436/436`, `test:world` `107/107 PASS`!** Stage 2 `board:v2` vs `5381e97`: R5/6/7 exact `+0.00`, **R8 `70.90 (±0.06, +0.84, 3/3!, CP 79.89 +0.74, rot 6.66 -3.06/t!, NEW R8 HIGH!)`** (`records/v2-board-steady-2c70444.json`; cum vs `a89b174`: `+0.50/+5.04/+1.55/+9.59`); organic R8 `71.68->71.82 (+0.14, rot -2.21/t)`. | **Merged (`2c70444`)** |
| 46 | **`CTRL-SIZE-PAD-R5`** | `src/ops/planner.ts:1033` | **Rejected / DO-NOT-CHASE (`ctrl-size-pad-r5`, `#203`):** regressed ALL 3 gates post-`R5-FILLER-CAP-6C`: `3x3-20k` `59.56->58.85 (-0.71)` (`rcl<=5`) / `59.12 (-0.44)` (`rcl===5`); committed R5 3d `30.93->30.76 (-0.17, 1/3)`; organic R5 3d `31.08->30.60 (-0.48, 1/3)` (`#156`'s `+0.54` was d0 only). | **DO-NOT-CHASE (`#203`)** |
| 47 | **`HAUL-RETIRE-SUICIDE-R8`** | `src/ops/ops.ts:1037-1055,2925-2936` | **Merged (`3f10cac`, `0cb43b5`):** Variant C (`rcl === 8 && storage >= 10000 && toNode.kind !== "relay"`, eliminating R7 leak & `W1N1(22,47)` tombstone spike). `test:fast` `459/459`, `tower-range` `7/7`, **`test:world` `107/107 PASS`!** Stage 2 `board:v2` vs `0a7d31d`: R5/6/7 exact `+0.00`, **R8 `70.95 (±0.05, +0.05, 2/3!, iCPU 7.58 -0.03, NEW R8 HIGH!)`** (`records/v2-board-steady-3f10cac.json`; cum vs `a89b174`: `+1.25/+5.04/+1.55/+9.64`); organic R8 **`71.88->72.19 (+0.31, 3/3!, CP +0.16, iCPU -0.053, rot -0.10)`**. | **Merged (`3f10cac`)** |
| 48 | **`R8-RELAY-CAP-090`** | `src/ops/planner.ts:1268-1346` | **Merged (`0a7d31d`, `ef36d5f`):** `softRelayEt = 0.8`, `maxRelayEt = rcl >= 8 ? 0.9 : 0.8`, `bestOverflow` tier preference in `scoreRelayLeg`. `test:fast` `453/453`, **`test:world` `107/107 PASS`!** Stage 2 `board:v2` vs `c574c26`: committed exact **`0.00` (`30.93/38.38/55.73/70.90`, `records/v2-board-steady-0a7d31d.json`)**; organic R8 **`71.88->72.67 (+0.79, 3/3!, NV@0 +0.43, NV@6 +1.15, iCPU -0.12)`**. | **Merged (`0a7d31d`)** |
| 49 | **`R5-FILLER-CAP-6C`** | `src/sizing.ts:264-272` | **Merged (`c574c26`, `5f22a83`):** narrowed to `const cap = estate >= 1800 && budget < 2000 ? 6 : 8;` (broad `<2000` regressed RCL4 `3x3-20k` `59.07->58.03`). **`3x3-20k`: `59.07->59.56 (+0.49/t, +9,778 CP!)`**; `test:fast` `450/450`, `test:world` `107/107 PASS`! Stage 2 `board:v2` vs `2c70444`: **R5 `30.93 (±0.85, +0.75, 2/3!, rot 7.84 -0.71, busy 85%, NEW R5 HIGH!)`**, R6/7/8 exact `+0.00` (`records/v2-board-steady-c574c26.json`; cum vs `a89b174`: `+1.25/+5.04/+1.55/+9.59`); organic R5 **`29.78->31.08 (+1.30, 3/3!)`**. | **Merged (`c574c26`)** |
| 50 | **`R8-RELAY-CAP-090-NO-LINKFED`** | `src/ops/planner.ts:1278,1283` | **`ORGANIC-SS-SITES-AUDIT` (`#171`):** `0.90` + `linkFed=false` collapses all 12 remotes `2x->1x`: 3d organic R8 **`+2.03 (3/3!, iCPU -1.13/t, NV@6 +5.43)`**, **but `cp -1.35 / rot +1.48 / NV@0 -1.35`** (`P_cpu>=3` tradeoff only). Do NOT bundle with Row 48! | Hold (evaluate after Row 48; owner tradeoff) |
| 51 | **`R8-SPAWNLINK-AFTER-SP3`** | `src/ops/sites.ts:356-366` | **Merged (`bc56570`, `5e43c6b`):** credits `Math.max(relayCount * 2, remoteDirect * 0.25)` in `spawnLinkGainEt` gated strictly on `rcl >= 8 && spawnCount >= 3 && relayCount > 0`. `test:fast` `463/463`, **`test:world` `108/108 PASS`!** Organic R8 trans: **`NV@3 53.40 (+3.68, +11,040 e-eq!)`**, net `+8,790 e-eq` over 8kt; `audit:v2` `7.09M`/`11.21M` (`records/v2-bc56570.json`, R5–7 exact, R8 ss `79.14`); organic `--board` `30.72/34.73/50.98/76.66` (`Twr 2->2, twrBufD +0.00`, `records/v2-board-steady-bc56570.json`). | **Merged (`bc56570`)** |
| 52 | **`HUB-AWARE-RELAY-R20`** | `src/ops/placement.ts:710-807`, `src/ops/sites.ts:393` | **Merged (`80ccd36`, `0cd613a`):** optional `hubAnchor = spawn.link?.pos ?? placement.spawnLink ?? spawn` preferring `cheb <= 20` (`ops-r7-spawnlink-priority` updated `(2,21)->(3,21)`). `test:fast` `467/467`, **`test:world` `108/108 PASS`!** Committed `board:v2` `30.93/38.38/55.23 (-0.50, resD -7003 vs -8580)/70.95` (`records/v2-board-steady-80ccd36.json`); **Organic `audit:v2`: `7.26M` net (`+0.15M vs b348dcd!`), `11.36M` raw, `0->R8 271.6kt`, `iCPU 7.51`, R6 `36.09 (+2.46!)`, R8 `80.38 (+1.24!, BROKE 80!)` (`records/v2-80ccd36.json`)!** | **Merged (`80ccd36`)** |
| 53 | **`RELAY-SCAVENGE-R2`** | `src/ops/nodes.ts:959-961`, `src/ops/ops.ts:1088-1103,1200-1205` | **Merged (`96f4538`, `6df0b54`):** attach `piles: near(dropped, lk.pos.x, lk.pos.y, 2)` on `relayNodes` (leaving `bufferedEnergy` link-only) + scavenge piles `>= 20` within `range <= 2` strictly gated `rcl >= 8` & `linkFree > 0` (holds in place on transfer tick). `test:fast` `470/470`, **`test:world` `108/108 PASS`!** Pre-merge 3d R8: **`com8 +0.53 (3/3!, dRot -0.57)`**, **`org8-eda7 +0.40 (3/3!, dRot -0.37)`**, **`org8-3f10 +0.17 (2/3)`**, `com7 +0.00`. *(Stage 2 `board:v2`/`audit:v2` deferred on wind-down.)* | **Merged (`96f4538`)** |
| 54 | **`R7-HOME-BUILD-RESERVE`** | `src/ops/planner.ts:1529` | **Parked (2-strike, `docs/attempts/r7-home-pin-race.patch`, `r7-strike2.patch`):** Strike 1 regressed organic `audit:v2` `7.26M->7.11M`, R7 `51.59->49.17`; Strike 2 (`!buildingSites`-gated) still regressed `3x3v2-rcl7.json@1200t` (`ext -1, extBuiltE -535`) during brief `home=0` gaps (matches Row 12). | **Parked (2-strike)** |
| 55 | **`R7-UPG-15W2C-FLOOR`** | `src/ops/upgradeScore.ts:57` | **`MS-BURST-4` (`#230`) -> REJECTED (`#236`):** `dHarv/dCP/dNV0` negative on **5/5 organic R7 runs** (`v2-3f10cac-rcl7 trans+ss -4.59, dHarv -9.30`, `v2-80ccd36-rcl7 trans+ss -0.07`, `ORG3F-R7 ss +0.12 2/3`), `1650e/18p` adds spawn load at ~90% busy triggering `reserve=0` collapse. Also breaks `test/unit/upgrade-score.test.ts:11,42`. | **DO-NOT-CHASE (`#236`)** |
| 56 | **`R7-PINNED-RELAY`** | `src/ops/planner.ts:1748` | **Parked (2-strike, `docs/attempts/r7-home-pin-race.patch`, `r7-strike2.patch`):** Strike 1 starved `transBuilt` (`-15,069`), blocking 4th link; Strike 2 (`!buildingSites`-gated) still regressed `3x3v2-rcl7.json@1200t` (`ext -1, extBuiltE -535`) (matches Row 12). | **Parked (2-strike)** |
| 57 | **`REPAIR-BODY-2W4C3M`** | `src/sizing.ts:146` | **`MS-BURST-4` (`#230`) -> REJECTED (`#246`):** 24-draw mean `-0.03/t` (`CMT -0.16`, `ORG +0.10`, `12/24` up, `11/24` down); `CMT-R6 -0.11 (1/3)`, `CMT-R7 -1.31` (`d0 -4.64`, latent `f=2->f=1` starvation w/ `stor=19,344e`), `ORG-R8 -0.14 (0/3)`, `3x3-20k -1,059 (-0.05/t)`. | **DO-NOT-CHASE (`#246`)** |
| 58 | **`REPAIR-LEAD0`** | `src/ops/planner.ts:2326` | **Merged (`527d092`, `8768e4d`, synced w/ reverted `e4f05a8`):** `replaceLead: urgent ? (rSpawn.deliveryTicks ?? 0) + 10 : 0`. `test:fast` `472/472`, `ops-repair` `6/6` post-sync (`10/10` branch targeted w/ `ops-opening-jam`/`ops-chain`); `3x3-20k` exact `+0`, **27-draw board `0` regressions + `ORG-R5 +0.51 (2u/1=/0d)`**. *(Full `test:world` & Stage 2 deferred on wind-down.)* | **Merged (`527d092`)** |
| 59 | **`RES-SORT-URGENT400`** | `src/ops/planner.ts:145,3546,3821,3881` | **`MS-BURST-5` (`#249`):** Break `kindRank` ties between two `reserve` ops in `mustHave` by `ra - rb` when `ra < 400 || rb < 400`, and extend `expand` tier 50 sort when either reserve has `reserveRemTicks < 400`. Fixes `W0N0` `1,449/3,500t` reservation starvation (`-2.31 e/t`). 24 SS draws + 2 trans runs, **`0` regressions**: **`ORG80-R6-ss +1.78 (3/3!, dCP +2.10)`**, **`ORG80-R7-ss +0.35 (3/3!, dCP +0.40)`**. | **Merged (`57003a8`)** |
| 60 | **`FILL-NOPATH-SKIP`** | `src/ops/ops.ts:2767-2815` | **`MS-BURST-5` (`#249`):** Skip unreachable needy extensions in `walkToRefill` (`tryMoveRefill` w/ `findPathTo` `range:1, maxRooms:1` reach check) and fall back to `findClosestByPath`. Fixes `#246` `COM-R7` filler freeze on blocked `(29,26)` and partial-path wall oscillation. | **Merged (`500e92a`)** |
| 61 | **`TRAFFIC-NO-DOUBLE-CLONE`** | `src/ops/traffic.ts:156` | **`MS-BURST-5` (`#249`):** Remove redundant `const out = matrix.clone();` (`@screeps/engine/dist/game/rooms.js:245,339` and `src/game/rooms.js:246,342` always clone before `costCallback`). Exact `+0.00` across all 8 SS rungs (`ORG80-R5..R8`, `COM-R5..R8`). | **Merged (`ae2b285`)** |

**DO-NOT-CHASE (from `ms-rcl58-v2` `#63`, `ms-rcl58-v3` `#124`, `ms-rcl58-v4` `#187`, `MS-BURST-A89` `#32`, Stage 2 `#38`, `MS-BURST-2` `#98`, Stage 2 `#129`, `TOWER-REPAIR-AUDIT` `#131`, `ORGANIC-R6-GAP-AUDIT` `#143`, `MS-BURST-3` `#156`, `TRAFFIC-MOVE-AUDIT` `#166`, `ORGANIC-SS-SITES-AUDIT` `#171`, `PLACEMENT-SITES-AUDIT` `#212`, `ROT-XRAY-3F10` `#226`, `MS-BURST-4` `#230`, `r7-upg-15w2c-floor` `#236`, `repair-body-2w4c3m` `#246`, `MS-BURST-5` `#249`):**
- **`MS-BURST-5` (`#249`) DO-NOT-CHASE (post-`80ccd36`, `P_cpu=3.0`):** `HAUL-TRIP-TICKS-SWAMP+4` (`kinds.ts:553-563`: `ORG80-R5 -0.82`, `ORG80-R7 -0.66`, `COM-R8 -0.20`); `ASSIGN-HOLD-LOADED-HAUL` (`planner.ts:652`: `ORG80-R7 -2.23, dBusy +5.70%`, `COM-R7 -0.53`); `HAUL-LASTTRIP-STOP` (`ops.ts:1176-1183`: un-gated `ORG80-R6 -0.62`, `COM-R7 -0.77`; `rcl>=8` `ORG80-R8-trans -0.33, dRot +0.75`; w/ `noRoundTrip` `ORG80-R8 -0.15`; R8 relay suicide `COM-R8 -0.11 0/3`); `UPG-LINK-SEAT-STABLE` (`ops.ts:1417-1476`: `ORG80-R6 -0.34`, `ORG80-R7 -0.81`); `TRAFFIC-NO-PUSH-HEAVY` (`traffic.ts:155`: `!heavyWorker` `ORG80-R7 -0.58`, `COM-R6 -0.81`; `arrived` `ORG80-R7 -0.43 0/3`); `SITES-R8-SPAWNLINK-BEFORE-EXTRACTOR` (`ORG80-R8-trans -0.29`); `SITES-R78-LINKS-BEFORE-TAIL-EXT` (**`ORG80-R7-trans -4.82`**, `ORG80-R8-trans -0.36`); `SITES-REM-SWAMP-STOR6K` (`ORG80-R7 -0.43`, `COM-R7 -0.53`); `FILLER2-BANKED-PRIO` (`ORG80-R6 -0.65 0/3`); `SOURCE-ORDER-2SRC-PREF` (`ORG80-R5 -0.31`, `COM-R5 -2.88`); `RES-URGENT-PRIORITY-460` (`+0.00` — superseded by Row 59).
- **`REPAIR-BODY-2W4C3M` (`#246`, post-`80ccd36`, `P_cpu=3.0`):** `budget >= 1300 -> 2W4C3M` gave 24-draw mean `-0.03/t` (`CMT -0.16`, `ORG +0.10`, `12/24` up, `11/24` down), `CMT-R6 -0.11 (1/3)`, `CMT-R7 -1.31` (`dNV0 -2.05`, `dBld -1.14`, `dRot +1.84`), `ORG-R8 -0.14 (0/3)`, `3x3-20k -1,059 (-0.05/t)`. *(Side finding: `CMT-R7 d0` at `t+2500..t+3750` dropped fillers `f=2->f=1` while storage ballooned `1,560->19,344e`, starving `extE=216..1106e` / `sp=0/2` / creeps `55->27` — root cause fixed by Row 60 `FILL-NOPATH-SKIP`.)*
- **`R7-UPG-15W2C-FLOOR` (`#236`, post-`80ccd36`, `P_cpu=3.0`):** `minWork = fullBody && supplyDist <= 0 && budget >= 5000 ? 15 : 1` saved `0.15–0.26 iCPU/t` & `0.4–1.5 rot/t`, **but `dHarv/dCP/dNV0` negative on 5/5 organic R7 runs** (`v2-3f10cac-rcl7 trans+ss -4.59, dHarv -9.30, dCP -7.60`, `v2-80ccd36-rcl7 trans+ss -0.07, dHarv -2.62`, `ORG-EDA-R7 3d +0.61 1/3`, `ORG3F-R7 3d +0.12 2/3`) because `15W2C1M` (`1650e/18p`) triggers `reserve=0` lapses at ~90% spawn busy; also breaks `test/unit/upgrade-score.test.ts:11,42`.
- **`MS-BURST-4` (`#230`) DO-NOT-CHASE (post-`3f10cac`, `P_cpu=3.0`):** `MINER-5W1C` at R5 even w/ `6C6M` fillers (`ORG-R5 -2.05`, `CMT-R5 -0.53`); `R8` miner carry `5W{3,4,8,10,12}C1M` (`5W5C1M` is exact optimum; `3C/4C` CMT `-0.97/-0.42`, `8C/10C/12C` CMT `-0.83/-1.53/-2.10`); `R67-RELAY-CAP-090/085` (R6 `-1.94/-1.08`, CMT-R7 `-2.63/-2.56`); `HAUL-1X-TOL1/2` (R6 `-0.53/-2.77`, **CMT-R7 `-21.11`**); `R7-RES-EARLY` (`CMT-R7 -1.80`); `R7-UNLINKED-CTRL` (`CMT-R7 -3.18`); `R7-UPG15-NET` (`CMT-R7 -0.29`); `HOLD-DISCOUNT-STOR` (`ORG-R6 -0.81`); `REPAIR-2W4C6M`/`1W4C3M` (R6 `-0.08..-0.58`, CMT-R6 `-0.51/-0.09`).
- **`ROT-XRAY-3F10` (`#226`) DO-NOT-CHASE (`src/ops/{ops,nodes}.ts`):** `ORPHAN_PILE_MIN=50/25` (`com7 -0.09 1/3`, `com8 -0.12 1/3`, fails 0-regression bar); `relay_scav r<=4` (dominated by `r<=2`: `com8 +0.34 2/3` vs `+0.53 3/3`, `org6 -0.30 0/3`); `5W5C1M` handoff/`takeEnergyAt`/`besideMiner`/`runTeller`/`runHubKeeper` already at floor (`hub:pile 0.01–0.12 e/t`, `ctrl:upg_adj 0.01–0.08 e/t`). *(Unprobed note: `COM7` had 4 `ctrl`-bound haulers `750–1250e` die `8–17` tiles short of `ctrl`.)*
- **`PLACEMENT-SITES-AUDIT` (`#212`) DO-NOT-CHASE (`src/ops/sites.ts`):** `S1_NO_SP3_GATE` (`spawnLink` before `Spawn3` at RCL8 drops busy `<0.7`, suppressing `Spawn3`: R8 SS `79.59->77.89, rot 5.80->9.14`); `S2_TOWER2_AFTER_RELAY` (R5 SS `-2.35`, net `-5,400 e-eq`); `S3_R6_RELAY_FIRST` (`eastRelay` before exts #31–40: R6 trans `-0.89`, SS `-0.11`, net `-3,220 e-eq`); `S6_R8_EXT_BEFORE_EXTRACTOR` alone (R8 SS `-1.00, stor -5,526`). Also `P1a` anchoring to `spawn` instead of `placement.spawnLink` regressed R8 SS `-0.76`.
- **`ORGANIC-SS-SITES-AUDIT` (`#171`) DO-NOT-CHASE (`sizing.ts`, `sites.ts`, `placement.ts` on organic R5–R8):** `haul-no-sizedist` (R7 `+0.12`, R8 `+0.18`, high variance); `haul-max20` (**R7 `-1.72`**); `upg-r7-c4` (R7 `-0.17`), `upg-c4`/`c6` (R8 `-0.78`/`-0.29`); `fill-r56-cap1`/`12c1`/`6c` (**R6 `-2.37`/`-2.00`/`-0.93`**); `fill-r8-10c`/`12c` (R8 `-0.27`/`-0.46`); `minhaul-nofloor` (R8 `+0.02`); `relay-linkfed-false-r8` alone at `0.8` (R8 `-0.20`); 0 unpaved remote corridor swamps; all 6 RCL8 links already used.
- **`TRAFFIC-MOVE-AUDIT` (`#166`) DO-NOT-CHASE (`src/ops/{traffic,ops,paths,nodes}.ts`, `P_cpu=3.0`):** `move` CPU (`2.12–3.58/t`) is within ~3–4% of physical floor. `L1_RETIRE_SUICIDE` un-gated (R5 `-0.32`, **R7 `-1.89`**, breaks `planner.ts:3400` `staffOf>have`); `L1_RETIRE_STOP`/`PARK_CLEAR`/`HYBRID_SAFE` (R5 `-0.23..-0.51`, R7 `-0.16..-1.62`); `L2_PLAIN1_SWAMP5` (R5 `-0.50`, **R7 `-3.53`**, R8 `-0.26`); `C2b_PLAIN1_HEAVY2` (**R7 `-4.14`**, R8 `-0.46`); `C3_PF_EXIT` (R6 `-2.55`, R7 `-2.72`, R8 `-3.67`); `C4_CTRL_STABLE` (0/4 up: `-0.64..-3.85`); `C5_REUSE_RANGE_PARK` (**R7 `-6.63`**, R8 `-1.16`); `C6_TRAFFIC_COST2` (**R7 `-8.66`**, R8 `-0.81`); `C7_FILL_CLEAN` (**R7 `-6.53`**, R8 `-0.55`); `C8_MINE_PARK_BORDER` (R6 `-0.78`, R8 `-0.89`); `C9_REPAIR_BUILD_R3` (R7 `-2.79`). *(Minor non-iCPU note: `traffic.ts:106` double-clones `matrix`.)*
- **`MS-BURST-3` (`#156`) DO-NOT-CHASE (post-`eda7856`, `P_cpu=3.0`):** `RES-R7-3C/4C/5C/6C` (even `openSites===0`: `3C -0.31`, `4C 3d -0.26`, `5C +0.13`, `6C -0.10`, unconditional `4C -1.99`/`6C -10.12` — `2,600e` bursts starve 2-spawn refills while storage `<6k`); `CTRL-SIZE-PAD` at R6/R7 (stale R6 `+0.96` trap vs **organic R6 `-2.90`**, R7 `-1.31`); `REPAIR-INRANGE-LOCAL` (`<=0.49`: R7 `-0.75`, R8 `-0.89`); `UPG-ROAD-REPLACELEAD` + `R8-UPG-CAP15` (R5 `-0.93`, R7 `-1.59`, R8 `-0.53`); `MINER-5W1C/5W4C` at R5 (`5W1C` 3d `-0.27`, `5W4C -0.60`; organic R5 `+1.31` — revisit only after fixture refresh) and `5W2C/3C/4C` at R7 (`-0.59/-0.89/-4.24`); `R8-RELAY-1X-TOL17` (R8 `-0.34`, `rot +0.84`); `RES-8C-R8` (R8 `-2.92`); `CTRL-LINK-MINFREE-400` (R5 `-0.16`, R6 `-0.34`, R7 `-0.01`); `mineralHaulerBody 16C16M` (`+0.67 e/t` vs max `0.165 e-eq/t`).
- **`BENCHMARK-INTEGRITY-AUDIT` (`#149`, mid-wave policy: hold fixtures & `fastSim.js` unchanged until wave ends):** All 4 committed `test/fixtures/3x3v2-rcl{5,6,7,8}-ss.json` (`516f6d0`) have `twr=0` vs organic `twr=2 (1287e)` — R7 has **`+5.31 NV@3/t` inflation** (`resSpawn -4.08 e/t` + `+2.86` stale tower build), R6 **`+3.76`** (`-7,808` resTick swing + `+1.29` built), R5 masks `-5,124` resTick swing with `+1.14` tower build, and R8 lags **`-1.53`** (`70.15` vs organic `71.68`). `test/sim/fastSim.js:1628` `_roomBufferEnergy` also omits `"tower"` (`-0.23/-0.45/-0.40 NV@3/t` phantom penalty on tower-building windows; 0 unit/world tests assert on it). **Keep committed fixtures & `fastSim.js` frozen for apples-to-apples `board:v2 --compare` during this wave, and require every author/audit to cross-check organic `records/v2-eda7856-rcl{5,6,7,8}-ss.json` alongside committed fixtures.** (`scripts/audit-v2.js` honesty columns `resD`/`resSp`/`towers`/`bufD`/`towerBufD` merged in `2fcf9aa`.)
- **`ORGANIC-R6-GAP` (`records/v2-eda7856-rcl6-ss.json` vs `3x3v2-rcl6-ss.json`, `#143`):** NOT a regression — `-4.17 NV@3/t` is `-2.61` stale-fixture reserve drain (`resTicks 15,687->9,349`, frozen at `516f6d0`, `0` towers) + `-1.28` `eastRelay(47,12)` build delay (`builtSs 0.94 vs 2.22`). Post-relay `[1500..5000]` organic R6 hits **`CP_sust 54.95, NV@3 37.72`** (beating reserve-normalized committed `35.56` by `+2.16`). Likewise `audit-rungs` `104.60->103.06` (`#143`) has zero preventable bug (`R5/R6` intentional `towers`+reserve shift in `5e09fbe..f3e7792`; `R7 -0.44` `MINER-CARRY-NODROP` tradeoff on 19 bare sources; `R8 -3.50` `982k` storage-cap `storageStart +13,515`).
- **`LINK-MAX-BUILDERS` (`planner.ts:2218`, `docs/attempts/link-max-builders.patch`, `#122/#137`):** 2-strike parked — `maxBuilders=3` regressed `ops-sell` (`74.25%`), `maxBuilders=2` regressed `ops-relay-link:82` (`0.532 < 0.60`) & `ops-chain` `12k` (`-71440`). Keep `maxBuilders=1` for links under `storage && rcl < 8`.
- **`TOWER-REPAIR` (`ops.ts` `runTowers` / `nodes.ts:767`, `#131`):** DO-NOT-CHASE on `3x3-v2` R5–8 (`P_cpu=3.0`). `r<=5`/`r<=10` never drops the repair creep (`100–104%` uptime on outer home structures + `9..45` remote swamp roads), burning `1.25–1.67x` tower energy + shot/refill iCPU (`R8 -0.03..-1.76`); `r<=16` safe (`3d` R5–6, `1d` R8) wins post-tower R5 `+1.06` only while regressing **R6 `-1.28 (0/3!, adj -1.20)`** and **R8 `-0.31 (adj -0.17)`** and no-oping R7 (towers sit at `0e` under 50-ext filler load). Also note `test/sim/fastSim.js:1627` `_roomBufferEnergy` omits `tower` energy.
- **`UPGRADER-STEADY-R7` Part B (`upMaxByStaffed` steady `fitRate`, `planner.ts:2639`, `docs/attempts/r7-upmax-by-staffed.patch`, `#129`):** regressed **R7 `55.73->54.86 (-0.87, 1/3 up, CP -0.67, busy +3%)`** on top of `eda7856` — tightening `upMaxByStaffed` drops the 5th/6th upgrader on transient staffed dips. Keep Part A (`c39975a` in `upgradeScore.ts`) only.
- **`MINER-5W1C` at RCL6 or WITH `else creep.drop()` (`ops.ts:911`, `planner.ts:1371`, `#98`):** RCL6 `5W1C1M` regresses **`-5.06 NV@3`** (`+1` part × 9 miners evicts 9th source on 1 spawn); keeping `else creep.drop()` adds `+0.43 iCPU/t` on R7 (`-0.94 NV@3`). Gate strictly `rcl >= 7 && budget >= 5000` with auto-overflow (no `drop`).
- **`UPG-STEADY` at RCL5–6 (`budget < 5000`, `upgradeScore.ts:61`, `#98`):** 3d RCL6 **`-1.96 NV@3 (0/3 up, CP -2.10)`**, RCL5 `-0.41 NV@3` (shrinks controller drain buffer without `spawnLink`). Gate multi-upgrader `steady` strictly on `budget >= 5000`.
- **`REPAIR-NO-PINGPONG` / `REPAIR-THRESH-25` (`nodes.ts:1279`, `kinds.ts:349`, `#98`):** sticky repair even capped at `0.50` containers / `0.75` plain roads raises `rep +0.54..+1.04 e/t` across 44 hovering `<50%` roads -> **R6 `-0.57`, R7 `-1.30`, R8 `-0.78`**; `0.25/0.45` threshold is strict `+0.00`.
- **`R8-RELAY-DIRECT-CPU` (`planner.ts:1387`, `2x9C/10C` relay -> `1x22C/23C` direct, `#98`):** saves `-0.33 iCPU/t` & `-1.94 e/t` link tax, but `1,100–1,150e` piles cross the `1000e` `ceil(pile/1000)` decay step -> `rot +0.74/t`, `CP -1.18`, **`-0.20 NV@3`** at `P_cpu=3`.
- **`FILLER-RCL8-16C` (`sizing.ts:264,276`, `#98`):** `1x 16C16M` at R8 regresses 3d **`-0.54 NV@3`** (`CP -0.92`), `2x 16C16M` **`-1.05 NV@3`**; R7 `2x 12C12M` clashes with `MINER-CARRY-NODROP` (`-1.00 0/3 up`).
- **`R67-TRANS-BUILDOUT` Part B (`keep-producers-alive` preemption `planner.ts:3399`, `#98`):** exact `+0.00` on organic R6 & R7 (`spawnNode.bufferedEnergy===0` during zero-storage R7 `spawn2` buildout).
- **`RCL7 3C3M >=2500` (`planner.ts:1464`, `#38`):** regressed **R7 `-2.26 NV@3 (0/3 up, busy 90->84%, Draw 0 68.3%, builtSs 10.85->7.87)`** — same `1,950e` spawn-energy stall on zero-storage RCL7 buildouts seen in `V2-RES-3C-CUSHION`. Keep `2C2M` below `10000` and `6C6M @ >=10000`.
- **`REPAIR-HYST-IDLE` / `REPAIR-CEIL-50` (`nodes.ts:1246`, `kinds.ts:351-365`, `#32`):** `B_repair` mean **`-0.16 NV@3`** (`rep` 4x topping up `250k` containers); `B2_repair` mean **`-0.29 NV@3`**; `B3_repair50` strict **`+0.00`** no-op.
- **`TELLER-RESERVE` (`ops.ts:2640`, `README.md:47`, `#32`) for `3x3-v2` R5–8:** 0 incidence (`R5-7` no `spawnLink`; `R8` `0/37` `tellerStorDraws` with `stor<=refillNeed+400`). Keep scoped to low-bank mineral rooms.
- **`RCL8 TERMINAL + LABS` in single-colony `3x3-v2` (`P_cpu=3.0`, `#32`):** `0 e/t` marginal revenue (`100k` terminal + `150k..500k` labs; only `H` mineral -> `chooseGoal=null`, `up=15.0/t` capped; `mineMineral` captures 100% of `40/6` ceiling = `+6.14 NV@3/t`). Defer to Phase 2 multi-room empires.
- **`RCL8 UNCAP RELAY 16C` (`planner.ts:1283` `linkFed=false`, `#32`):** confirmed DO-NOT-CHASE (`#259` `-0.80 NV@3`; uncapping causes relay cooldown stalls).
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
| RES-EARLY | `src/ops/planner.ts:1393-1410,2438-2450,2541-2561` | **User idea (2026-12-26):** Remote room reservation (`5,000t` cap) acts as a **spawn-time battery** because a `2C 2M` reserver (`12` spawn ticks, `600t` TTL) banks the exact same `+(claim - 1) * arrivalTtl` (~`+550` net ticks) with **zero wasted energy** whenever `remTicks + netGain <= 5000` (e.g. `<= 4,400t`). Currently `planner.ts:1394` uses a rigid `remTicks >= 3500 ? 0 : 1` cliff and `pickSpawn` treats `reserve` as rule-2 urgent regardless of bank height. **Two complementary levers:** (1) **Opportunistic early spawn in idle valleys:** when `pickSpawn` would otherwise return `null` (spawn idle + energy full, like `earlyVital` at `:2558`) and an active remote controller has `remTicks + netGain <= 5000` with no live reserver, spawn its reserver early to recover otherwise-lost idle spawn ticks; (2) **Peak-deferral:** when `remTicks` is comfortably cushioned (e.g., `> 1,500–2,000t`), drop `reserve` behind busy-peak miners/haulers/upgraders so reservers naturally fill spawn troughs instead of colliding with renewal bursts. **Guard:** only top up remotes currently in the plan (not dropped/marginal remotes) and never waste ticks past the `5,000t` cap. | **Merged (`429938e`, `57003a8`)** |
| CLAIM-MINE | `src/ops/{main,nodes,planner,ops,kinds,offers,search}.ts` | **User idea (2026-12-26 — Phase 2 / spare GCL):** **Opportunistic claim-mining + ops-scored `controller.unclaim()` shedding (`claim-shed-gcl3` in `test/sim/expandGyms.js`, `npm run test:backlog -- -g claim-shed-gcl3`).** Reserving at walk `d = 50` (`arrivalTtl = 550t`) costs **`1.18 e/t`** (`650 / 550`), **`0.00364 parts/t`** (`1.09%` of 1 spawn per room), and **`0.10–0.20 iCPU/t`** (`2C2M` active half-time = `0.10 iCPU/t` -> `0.30 NetVal@3/t` per room). By contrast, a single `1C1M` (`650e`, `2` parts) calling `claimController` once (`1` intent total!) lifts sources to `3,000` cap (`10 e/t`) and starts RCL 1's **`20,000`-tick** `CONTROLLER_DOWNGRADE[1]` timer with zero upgrading (`0.0325 e/t`, `0.00010 parts/t` = `0.03%` spawn, `0.00001 iCPU/t` — **~36× cheaper in energy & spawn time, ~0 intent CPU, netting `+1.45..1.85 NetVal@3/t` + `+1.06%` freed spawn per spare GCL slot**; plus 5× slower owned container decay — note: NOT immune to lesser `invaderCore` `V05`, which runs `attackController` at `2×300 = 600` downgrade ticks/t, downgrading an RCL1 room in ~34t). **Why ops planning & scoring is the key for shedding (`claim-shed-gcl3`):** `controller.unclaim()` is an instant, 0-energy, 0-creep intent (`fastsim-physics.test.ts:176`), and `planner.ts`/`nodes.ts` already claim-mine spawnless owned rooms passively (`cNode.owned === true`). Naive heuristics fail: in `claim-shed-gcl3` (`gclLevel: 3`, 4 rooms, 3 claimed: `W1N1` RCL4 mother, `W0N1` plain, `W2N1` behind vertical swamp, `W1N2` unclaimed north), **all 4 rooms have 2 sources** (source-counting ties!), and if both remotes were reserved whenever unclaimed, swapping claims would barely move steady state. Instead, toggling `v.unowned = !S.has(v.room)` across candidate GCL subsets `S` (keeping `Spawn1+` rooms) and evaluating `solve(offers(world), cpuCap)` (`worth - P_cpu * cpu`) prices the whole downstream plan (swamp haul parts/CPU, spawn saturation dropping `W2N1` to unreserved `5 e/t`, and `0` reservers needed on `{W1N1, W0N1, W1N2}`: **`34.35` vs `31.73 NetVal@3/t`** uncapped, **`45.33` vs `42.62 cp/t`** at `cpu<=4.5`). Shed `worst.unclaim()` only when `best.netVal - current.netVal` clears a hysteresis margin (`> 650e` switching cost), and `unclaim() + re-claim` when `ticksToDowngrade <= walkDist + 50`. **Two guards:** (1) `main.ts:79` must skip `Spawn1` placement on passive `claim-mine` rooms (distinguishing them from Phase 2 `bootstrap` targets); (2) keep un-towered `claim-mine` rooms `< RCL 4` so NPC raids stay `"small"` (`test/sim/raids.js:29`). | Red gym ready (`claim-shed-gcl3`; Phase 2) |
| GCL-PLUS1-COORD | `src/ops/{world,offers,search,planner,kinds}.ts`, `test/sim/{profit,expandGyms}.js` | **User idea (2026-12-26 — Phase 2 `R+1` claim slot & `<RCL8` vs `RCL8` CP weighting):** **When `1` claim slot opens (`gclLevel = R + 1` via GCL level-up or `unclaim()` shedding) beside 2–3 RCL8-capped rooms in a 3×3, coordinate nearby nodes to pump the new `< RCL 8` room as fast as possible (`plus1-1x8-3x3`, `plus1-2x8-3x3`, `plus1-3x8-3x3`, `plus1-shed-2x8-3x3` in `test/sim/expandGyms.js`, `node scripts/gym-expand.js --case plus1`).** **Core scoring & planner law (`DEFAULT_RCL8_CP_WEIGHT = 0.5`, tunable via `--rcl8-weight`):** value `< RCL 8` control points at **`1.0`** (they unlock spawns, extensions, links, storage, terminals, and uncapped upgrade sinks) and capped `RCL 8` GCL points at **`0.5`** — both in training/eval (`colonyWeightedGcl` / `colonyNetWeightedGcl` in `test/sim/profit.js`) and in the multi-room planner (`RCL8_CP_WEIGHT = 0.5` on `Home.cpWeight` in `src/ops/world.ts` & `src/ops/offers.ts`). With `w_8 = 0.5`, sending energy from RCL 8 donors into a `< RCL 8` sister room (`1.0` worth/CP) beats burning or hoarding at RCL 8 (`0.5` worth/CP) even after 15–35% pioneer walk or terminal transfer tax, and naturally yields shared border remotes + scarce CPU to the growing room (`ops-world.test.ts`). **Coordination bonus checks (`test/backlog/expand.test.ts`):** `3× RCL8` (`GCL 4`) pumps strictly more `< RCL 8` CP into the new 2-source room than `2× RCL8` (`GCL 3`), which pumps strictly more than `1× RCL8` (`GCL 2`), while `plus1-shed-2x8-3x3` sheds weak 1-source `W2N0` to free the 1 slot and coordinate `2× RCL8` pumping into a 2-source room. | Red gyms ready (`plus1-*-3x3`; planner `cpWeight=0.5` wired in `world.ts`/`offers.ts`) |
| TOWER-REPAIR | `src/ops/{ops,kinds,nodes}.ts` | **Optimization (owner, 2026-12-27):** towers can repair roads; today they only shoot (`runTowers`), and only the `repair` crew mends. A shot costs 10 energy and restores 800 hits at range <=5, 600 at 10, 200 at >=20 (80 / 60 / 20 hits per energy; a creep gets 100), but spends no spawn time or walking. Built once before the cut (`22f91ec`): in peace only, range <=10, never below a defense reserve. Its trap (`b137c63:docs/specs/14-telemetry-observability.md`, incident 2026-07-30): the refill trigger must sit above the repair floor, or the tower stalls at it. Weigh tower refill hauling against the repair creep it saves; not measured on the ops bot. | **Implemented (`upkeep.ts:66-91`, `kinds.ts:619`, `ops.ts:2819`)** |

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
| BANK-1 | **Mining as one-off 1,500-tick jobs, sent when the bank has room** (**owner approved 2026-12-30 — ship standalone before `HIRE-1`**) | At RCL8 `canBankChain` (`src/ops/planner.ts:1938`) still uses a binary cliff (`storageFree >= wasMining ? 10000 : 50000`), which caused `3 -> 22 -> 1` mine swings (`57` creeps, `rot 16 -> 47 e/t`). Replace with per-source life-ahead check: `storageFree + expectedUse1500 - incomingFromLivingCrews >= oneCrewYield` (`docs/JOB_LOCK.md`). | Isolated RCL8 near-full-storage gym (no `3 -> 22 -> 1` swings, `15 cp/t` near `2.6` CPU) |
| HIRE-1 | **The planner decides only the next hire** (**design answers agreed 2026-12-30 — defer full rewrite behind `bench-cpu.js` + `BANK-1`**) | `RESET-CPU` (`81976a4`) + `939481f` (graph caching, `waking.ts`, `ways.ts`, `farWalk.ts`) already attacked graph/path CPU. Agreed answers (`docs/JOB_LOCK.md`): (1) per-creep contracts with `chainId`; (2) hauler destination changes only for named need (refill, `STRUCTURE_SPAWN` site, gone/full target); (3) builders/upgraders stay a flexible pool with life-ahead remaining-work sizing; (4) life-ahead checks cover storage (`BANK-1`), spawn time, and remaining build work. | Run `scripts/bench-cpu.js` first; pursue full `HIRE-1` only if `pickSpawn` CPU or `R7-STATES` warrants it |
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

## Isolated (historical — mostly fixed; see Ranked Open Backlog above)

> `B01`, `B05–B09`, and `Q02–Q05` are fixed on `master`; `Q01` is intentionally kept red (owner call). Kept for history and `B02–B04` context.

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
| V04 | **Fixed (`85ad58b` / `3718832`):** `guardCrew` sizes parallel pairs (`2x6R6M` at RCL4) and `runGuard` rallies multi-guard ops (`waitingForPair`/`rallyForPair`) before entering raided rooms. `invaders -g V04`: `'killed'`, `goneAt: 142`, `guards: 2400`, `0` killed/razed/errors; `ops-defense` `15/15`, unit `87/87` | Closed |
| V05 | **Fixed (`2342397` / `f284647`):** detects level-0 `STRUCTURE_INVADER_CORE` in `lookAt`/`buildNodeGraph`, revisits `taken` rooms once `reservedUntil` expires, and dispatches `1:1` `ATTACK:MOVE` `clearCore` op (`priority: 500`). `gym-invaders "lesser core"`: `stays` -> `killed 453`, lost `29.9% -> 3.3%`, unmined `28.3% -> -1.1%`, `0` killed/razed/stopped (`1300e`); `ops-invader-core0` + `ops-defense` `18/18` | Closed |
| V06 | **Fixed (`3e185e7`, `test/unit/ledger-v06.test.ts`):** `reconcile` skipped empty `promised`/`gave` rows left by a mid-tick throw so it no longer loops | master, `home RCL4: big melee`, third start: 944 more ticks after the raider left |
| V07 | **Closed (`c8f4bc4`, 1600t / 3 starts):** RCL7 (`3/3 killed`, `19t`, `0` killed/guards/razed/errors) averages **`5.45%`** lost (worst `8.78%`, tower `2.40%` worth / `1.70%` mined, `lostMined 0.36%`); RCL8 (`3/3 killed`, `20t`, `0` killed/guards/razed/errors) averages **`3.59%`** lost (worst `4.37%` < drift `5.24%`, tower `5.08%` worth / `3.38%` mined, `lostMined 0%`) | Closed |
| V08 | **Fixed (`80b90ed` / `2e1c737`):** `splitFire` in `runTowers` splits fire on unhealed targets when `loaded.length === 1` or `healers === 1` and towers don't overpower `healing` (`hitsLost <= healing`). `gym:towers`: rung 5 `3/32 -> 0/32` (`457e`), rung 8 `44 -> 34t` (`952e`), rung 10 `6/12 -> 0/12` (`219 -> 82t`, `6480 -> 2220e`), rungs 6/7/9 unchanged; `invaders -g V08` `1/1`, `v08-tower-split` `10/10`, `tower-aim` `12/12`, `ops-defense` `15/15` | Closed |
| V09 | **Fixed:** a home without a tower whose raid guards cannot beat, or cannot be paid to meet yet, kept its crew at work until nearly all were dead. Now everybody leaves and the spawn waits; with nobody to hunt, invaders in an owned room give up (`mustLeaveHome`, `runEvacuation`) | `home-evacuation.test.ts`, `ops-home-evacuation.test.ts` |

## Live rooms (`live.test.ts`, about 2 s)

    npm run test:backlog -- -g "live rooms"

Seen on shard0 on 2026-12-27 while the bot settled its eighth and ninth room. `L01`, `L02`, and `L03` are all fixed (`8919cd3`, `70ab226`, `3e185e7`).
Green rows are controls: the same world without the fault.

| Id | Gap | Seen live |
|---|---|---|
| L01 | **Fixed** (`b53692d` miners, `089185f` upgraders, merged `8919cd3`): `minerBody` and `upgraderBody` now size `MOVE` for `walk` | W7S25 kept 5-6 miners alive for one far source: each walked over 1,000 of its 1,500 ticks. A new room also waits that long for its first miner |
| L02 | **Fixed (`70ab226`, `test/world/ops-live-l02-l03.test.ts`):** `moveToPos` routes cross-room `moveOrPickup`/`moveOrWithdraw`/`moveOrTransfer`/`takeEnergyAt`/`runBuilding` via `moveToward` (follow-up: border-tile penalty in `src/ops/traffic.ts`) | Builders for W4S27 crossed W6S26 and W5S26 |
| L03 | **Fixed (`70ab226`, `test/world/ops-live-l02-l03.test.ts`):** `strongerBeside`/`yieldTo` yields container/link/bare spots to adjacent strictly stronger same-job miners and prevents weaker ones from bumping | W5S27: 3 WORK miner kept a 5 WORK one waiting |

## Long haul (`long-haul.test.ts`, about 6 s)

    npm run test:backlog -- -g "long haul"

Live E1S24 (shard0) on 2026-12-30 on its own captured map (`test/sim/longHaulWorld.ts`): RCL2, one source at home and
five in unreserved rooms, 74 to 189 tiles away; the bot now leaves the two at 189 alone. `test/world/ops-long-haul.test.ts` holds the map to the walks and rates
the live bot measured. Until then no fixture mined a source over 92 tiles away; live, 17 of 70 were over 100.

| Id | Gap | Seen live |
|---|---|---|
| LH1 | **Fixed** (`test/world/ops-long-haul.test.ts`): the planner sized every miner of a normal source for 10 energy a tick, also where the room is not reserved and the source gives 5: `5W1M` where `3W1M` digs as much | 18 miners in 5 rooms; at 189 tiles each walked 945 of its 1,500 ticks |
| LH2 | Haulers are hired as soon as a miner lives, also when it is still on its way, and wait at a source nobody has dug. At most 100 hauler-ticks a source are allowed in 1,500 ticks; seen 602 and 815 (1,527 and 2,291 before LH1). 2 of 4 rows red. The spawn is kept full here, so this does not show what the crew at home goes without | E1S24: 16 haulers on two sources that gave nothing, no energy for its upgraders |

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
| X01 | Done: the `scout` op sees every room its trails lead to, up to three rooms away on the map (`ops-scout.test.ts`). `new FastSim({ fog: true })` shows the bot only what the live server would | Fogged 3x3, 6,000 ticks: 182k CP + construction against 120k without a scout |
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


## Level 5 upgrades less than level 4 (2026-12-28) — Closed

**Closed** (`L5-UPGRADE`, resolved by `upgrader-walk` `01824d1` / `089185f`). Originally found with `test/sim/imagine.ts`: two home sources and fourteen remote ones. Level 5 spent 6% less spawn time and 18% less CPU than level 4 for the same energy left, yet planned 7.0 control points a tick against 10.3.

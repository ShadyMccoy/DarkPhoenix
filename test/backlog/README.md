# Backlog: ranked open work & failing tests

> **Groomed 2027-01-01 (`HEAD` `ba55c12` + backlog test promotion/pruning).** Single-source ranked index of open work across the project. Completed historical waves (Dec 24 – Jan 1), full `DO-NOT-CHASE` tables, and past audit logs live in [`docs/BACKLOG_ARCHIVE.md`](../../docs/BACKLOG_ARCHIVE.md) so workers do not repeat falsified experiments.

    npm run test:backlog -- -g Q01

Goals in `test/backlog/` are proposals until agreed with the owner (`CLAUDE.md`). All single-draw runs carry variance; use multi-draw boards or atomic gyms before committing to long races.

---

## Current State (2027-01-01, post-sync `07638c4` + `a422196`)

- **Health & verification:** `build:ops` ok, `test:fast` **`2456/2456`** (after promoting `kh-spawn-price` + `Q02–Q05` and adding `term-nopong` + `subtle-aid-drip` tests), `lint` **`0` errors / `0` warnings** (`src/ops/defs/tower.ts:3` fixed in `7c4e351`), promoted world suite **`17/17`**, `test/backlog/` trimmed from `17` → `7` failing/aspirational files (7 promoted to `test/unit/` & `test/world/`, 3 duplicates pruned).
- **Recent Jan 1 batch landed & evaluated (`EVAL-FINAL-SWARM-C784961` `88a795a`, plus post-eval merges):**
  - **Memory & diagnostics:** `MEM-EPHEMERAL-HEAP` (`b59f06e`, `-80.7%` to `-91.9%` snapshot `Memory`), `EPHEMERAL-READERS` (`b35619b`, 43 test/script readers updated), `MEM-CREEP-HEAP` (`1be808d`, `-56.1%` creep JSON), `MEM-WORLD-PRUNE` (`9d7bc40`, `-52.0%` world/room/rank JSON), `VARIANCE-DIAG-FIX` (`e240e95` + `1be808d`).
  - **Economy, spawning & subtle aid:** `DARK-POOL-CREDITS` Phases 1–2 (`e138a98` + `053494c` + `c784961`), `TERM-NOPONG-FIX` (`58c883f`, `smoothEnergyWorth` stops `200k` cliff sends `5->0`), `FEED-GYMS-RCL56` (`a6bae01`, 6 pre-terminal subtle-aid cases + land-haul telemetry), `SUBTLE-AID-DRIP` (`a422196`, general surplus-drip aid for poorer climbing neighbors + `:5314` peer-guard parity; `ops-feed`+`ops-feed-rcl56` `10/10`), `RESERVE-OVER-SPAWN` (`bf7f939` + `e353182`), `MINER-REPLACE-LEAD` (`0d0e997`), `REMOTE-DIST-ROAD` (`7c4e351`), `ROADHAUL-MULTI-SPAWN` (`81b8934`).
  - **Latest verified checkpoint (`88a795a`, 12/12 runs, `0` errors; `808853e` confirmed bit-for-bit on `board:v2` R5 & `board:gcl` `rcl8-expand`):**
    - `gym:links --boost`: `3/3` (`1.410 / 1.254 / 18,203 cr`).
    - `gym:keeper --boost --market`: `lost=0.0` all 13 (**3 new highs:** `RCL8 near 104.2`, `RCL7 near 58.3`, `RCL8-W6S26 78.2`).
    - `race:sprint` (`3` draws): **`1202k / 1204k / 1203k` est. (new all-time record, `-8..10k` vs `106ea3a`)**.
    - `gym:cpu` (`5x5-cpu`): **`27.535 ms/t`** (`-13.9%` vs `31.984`, **`-50.0%` vs `55.10`**), `Memory 380,203 -> 71,243 B (-80.9%)`.
    - `board:v2` (`9` draws): **`R5 31.17`** (`0d0e997` + `e353182` idle-spawn reserve banking `#103`) / **`R6 38.22 (+1.09 new high)`** / `R7 53.54`.
    - `board:gcl` (`9` draws): **`open 19.64 (+1.17 new high)`** / `rcl8 27.42 ±6.24` (`GCL/t 39.14`; `81b8934` + `b59f06e` bank->built+GCL compressed `minCr` `#103`) / **`multi 11.33 (+0.27 new high)`**.
    - `gym:3x3-sk --seeded --until 3000 --no-skip`: L6 `mkt=1` `tot 3.44M, cr 276.6k, sends 110 (-73.6%), bounces<=2t=0, treasury=0, orders 11/0` (`W0N1 20.4k/kp=4`, `buy:U:60.0x244` unfilled 800t `#101`); L7 `mkt=1` **`tot 20.39M, cr 1.71M (new high), orders 19/1`**; L8 `mkt=1` `45.19M, cr 3.58M, SK 312.3k+94.5k (X 36.04k new high), boosts 40`; L8 `none` `boosts 29, XGH2O:1`; L8 `cheap` `cr 50.8k, boosts 55`; L8 `sell` `44.88M, boosts 46, orders 33/0` (`cr/stock` split benign `tot Δ = +$195` `#101`).
- **Live reminder:** `Memory.opsVariance` `crew` rows emit `[CREW]` shortfall lines in status output (`3d7879a`). Ready-made boost compounds have negligible live market liquidity (`docs/MARKET.md:54-56`); synthesis must run from raw minerals. Live `shard0` still needs an owner-requested push (`npm run push-live`) to pick up the Jan 1 Memory/Dark-Pool/subtle-aid batch.

---

## Active Track: Empire Hygiene & Dark-Pool Lending (2027-01-01)

**Methodology (`CLAUDE.md` & `docs/SWARM.md`):** Match each change to the **smallest, fastest gym that directly tests its mechanism**. Do **not** use long-running sims (`race:rcl8`, `audit:gcl`, `audit:v2`, or multi-minute boards) to score or gate individual changes. Long sims are periodic trend checkpoints over batches of changes.

**Current wave order:** clear **P1 hygiene** (`OPS-LEFTOVER-JOB-LATER` and `BUY-U-STALL-L6`), then build the **Dark Pool lending wave** (`DARK-POOL-SPAWN` → `DARK-POOL-HAUL`, extending `SUBTLE-AID-DRIP` `a422196` into unified credit clearing) and verify live `shard0` room-load balance.

**Hill-climbing gym strategy (owner 2027-01-01):**
- **Primary inner-loop hill-climb gyms (Dark Pool lending wave):** `npm run gym:expand` (`boot-high-r8`, `boot-multi-3x8`, `plus1-2x8-3x3`, `plus1-3x8-3x3`, `plus1-shed-2x8-3x3`) + `npm run gym:feed` (`13` cases incl. `term-3to1`, `feed-preterm`, `rcl5-aid-by-r7/r6/r5`, `rcl4-aid-by-r6`, `rcl5-nopong`, `rcl5-2hop-r8`). Add 2–3 targeted cases (`lend-unboosted-r4`, `lend-sk-hunter-r6`, `haul-vs-term-d2`) in `test/sim/links.js` or `test/sim/expandGyms.js` alongside `DARK-POOL-SPAWN` / `DARK-POOL-HAUL`.
- **Primary integrated empire scorecard:** `npm run gym:3x3-sk` (`--seeded --until 3000 --no-skip` across `L6`/`L7`/`L8` under `--market 1` & `none`, plus unseeded `L5 -> L8` pacing) to verify Dark Pool clearing, SK extraction, lab synthesis, and market orders compound together.
- **Regression guards / periodic checkpoints (not primary hill-climb targets):** `board:v2` (single-room RCL 5–8 near ceiling), `gym:cpu` (`-50.0%`, JS micro-opts at diminishing returns), `gym:keeper` (`lost = 0.0` all 13), and `race:sprint` / `race:rcl8` (step up to `--world 3x3 --market 1` for macro trend checks after the lending wave lands).

---

## Ranked Open Backlog

### P1 — Hygiene & Regression Fixes (Clear First)

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 1 | ~~`OPS-LEFTOVER-JOB-LATER`~~ | — | — | **Merged (`1f2ff35`, 2027-01-02):** unified `buildDesignStaff` with pooled `0.25` slack for non-small builds + borrow TTL guard; `ops-leftover` `3/3`, `gym:orphans` `6/6`, `test:fast` `2462/2462`. | `src/ops/planner.ts`, `test/unit/ops-leftover-staff.test.ts` | Done |
| 2 | ~~`BUY-U-STALL-L6`~~ | — | — | **Merged (`4abea33` + `d3c9706`, 2027-01-02):** sub-lot `rawTransferCap` + `electRawMineralBuyers` (`1.2x` hysteresis) + dropped raw `bid` `ownReserve` + protected unsatisfied SK attack boosts + `termOps` raw-buyer gate; `test:fast` **`2541/2541`**, world **`25/25`**; L6 `mkt=1 --credits 100000`: **`W0N1 38,940 / 2,120 H / kp=2`**, **`UH:6`**, **`cr 651,785`**, `1` live `buy:U`, `err=0`. | `src/ops/{darkPool,main}.ts`, `test/unit/buy-u-empire.test.ts` | Done |

### P2 — Next Feature Wave (Dark Pool & Empire Load Balancing)

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 3 | ~~`DARK-POOL-SPAWN`~~ | — | — | **Merged (`9aed451`, `10fff20`, `7c56e02`, `e590628`, `3268036`, `84df3ef`, 2027-01-02):** sub-RCL 6 accounts + unboosted/boosted upgrade/build lends (`ops-feed-rcl56 6/6`, `lend-unboosted-r4 R<8/t 22.0->26.4`, `plus1-2x8-3x3 7.1->8.5`, `plus1-3x8-3x3 7.9->9.5`) + Ph 2B `LEND-SK-HUNTER` (`lend-sk-hunter-r6 lentHunters=1, skKills=2, donorBusy 98.9%->88.9%, R<8/t 14.2->14.6, iCPU 3.11->2.72, err=0`; `test:fast 2567/2567`, world `18/18`). | `src/ops/{darkPool,boostLend,main,planner,nodes,ambient,types,defs/hunt}.ts` | Done |
| 4 | **`DARK-POOL-HAUL`** | **Med** | **Med** | **Ph 1 (`aee9f1c`) + gym (`126dfd1`) + Ph 2 prep (`f45fd98`) merged.** **Ph 2 wire in flight (`feat/dark-pool-haul-wire`):** `planner.ts:5411-5639` (incl. not setting `sentByTerm` when full so `haul-full-term-d2` falls back), `main.ts:1974-1986,2623-2745,2999-3020`, `nodes.ts:5289-5290`. | `src/ops/{darkPool,planner,main,nodes}.ts`, `test/sim/{links,expandGyms}.js` | `gym:feed`, `gym:links`, `gym:3x3-sk`, `dark-pool*`, `ops-feed`, `ops-feed-rcl56` |
| 5 | **`SHARD0-ROOM-BALANCE`** | **Med** | **Low–Med** | **Code fix merged (`e728a33`, 2027-01-02):** `OpPlan.declinedSources` + sticky `bestActive ?? bestOpen ?? bestAny` spillover in `miningOwners`/`nearestTo` (`remote-room-balance 10/10`, `test:fast 2538/2538`, `ops-remote-balance 1/1 flips=0`, `ops-sk-partition 1/1`, `ops-feed 4/4`). **Remaining:** re-verify live `shard0` room load & `Memory` shrink (`1.44 MB` → `<190 KB`) after next owner-requested live push. | Live snapshot audit | Live snapshot |
| 6 | **`EMPIRE-DARKPOOL-CONSOLIDATION`** | **Med** | **Med** | Resolve overlaps, split brains, and dead code across `empire.ts` (`758` lines, unwired in production), `darkPool.ts` (`3,253` lines), superseded planners in `boostShare.ts` (`planMineralSends`, `426` lines) and `boostLend.ts` (`planBoostLends`/`planBuildLends`, `668` lines), greedy per-room `planner.ts:planSend` (`:5309-5721`), and per-room external market planning (`planSale`/`planBuy`/`planBids`) vs. empire dark-pool clearing (including unused `residualUses` bridge). Sequence right after `DARK-POOL-HAUL` Ph 2 lands. See Active Spec below. | `src/ops/{empire,darkPool,boostShare,boostLend,trade,worth,planner,main,nodes}.ts` | `test:fast`, `lint` (`0e/0w`), `gym:feed`, `gym:expand`, `gym:links --boost`, `gym:3x3-sk`, `ops-feed*`, `ops-boost-*`, `ops-dark-pool-*` |

### P3 — Low–Medium Impact / Hygiene & Live Follow-Through

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 7 | **`KEEPER-LIVE`** | **Low** | **Low** | Watch first live hunts on `shard0`: compare ledger `planned` vs `actual` for `hunt`, `mine`, and `haul` ops. | Live status / `docs/` | Live ledger inspection |
| 8 | **`MEM-SHARD3-LEGACY`** | **Low** | **Trivial** | One-time console cleanup `delete Memory.rooms` on `shard3` (`2,645 B`, 6 orphaned legacy `routines`/`sourceMines`/`HarvestPositions` entries unused by `src/ops/`). | Live `shard3` console | Verify `Memory.rooms === undefined` on `shard3` |
| 9 | ~~`B05-OPENING-EXT`~~ | — | — | **Merged (`3d957d5`, 2027-01-02):** `hasPendingExt` in `buildingSites` + `spawnResidualEt` on spawn-supplied builds; **`B05` `941t -> 489t`**, `opening.test.ts` **`3/3`**, `ops-opening-*` `11/11`, `test:fast` `2480/2480`. | `src/ops/planner.ts`, `test/unit/b05-opening-ext.test.ts` | Done |
| 10 | **`MINERAL-BOOTSTRAP`** | **Low** | **Low–Med** | **Diagnosed (2027-01-02, owner-gated):** no pricing bug in `sites.ts` — `isGrown(graph)` gates extractors (`PROBE-RCL6-EXTRACTOR`), and `255k` (`100k` term + `5k` ext + `150k` 3 labs) exceeds the `3,000t` lone-RCL6 window (gross ceiling `110k`, floor `>=10,250t`). See Owner-Gated Decisions. | `src/ops/sites.ts`, `test/backlog/ops-mineral-bootstrap.test.ts` | Owner decision |
| 11 | ~~`OPS-ORPHANS-MINE-TTL`~~ | — | — | **Merged (`ee6399f`, 2027-01-02):** reconstructed locked `mine` + paired `haul`/`roadHaul` ops in `keepCrews` on cold reset (`!prior`) and aligned `ops-job-lock #1` with `docs/JOB_LOCK.md:9` / `haulSupplied`; `ops-orphans` **`141 -> 34`**, `ops-job-lock` `2/2`, `ops-leftover` `3/3`, `test:fast` **`2514/2514`**. | `src/ops/planner.ts`, `test/unit/ops-keep-crews-cold.test.ts`, `test/world/ops-job-lock.test.ts` | Done |
| 12 | ~~`BUILD-LAB-TAIL-SUPPLY`~~ | — | — | **Merged (`b5d9bcb`, 2027-01-02):** added finishing home lab to `afterStanding.labPositions` in `nextInLine` (`planner.ts:3262`) + updated stale test #9 coords/`ohBid`; `ops-build-upgrade-sink` **`9/9`**, `ops-lab-build` `2/2`, `test:fast` `2503/2503`. | `src/ops/planner.ts`, `test/world/ops-build-upgrade-sink.test.ts` | Done |
| 13 | ~~`OPS-ADOPTION-REHOME`~~ | — | — | **Merged (`d79c43f`, 2027-01-02):** added heap-only `OpPlan.energyCap?: number` + `needsReplan` check & stamp (`main.ts:429,495`); **`ops-adoption` `4/4`**, `ops-site-cadence` `3/3`, `ops-leftover` `3/3`, `test:fast` **`2528/2528`**. | `src/ops/{main,types}.ts`, `test/unit/ops-replan-energycap.test.ts` | Done |
| 14 | ~~`DRILL-GCL-SNAPSHOT-HEAP`~~ | — | — | **Merged (`15a2c5d`, 2027-01-02):** updated `drill-gcl.test.ts` `#1` (+ `scripts/drill-gcl.js:3`) to assert exact resume-vs-resume determinism (`cpu` diff `0`) + bounded cold-reset parity (`0.00%` `gclEt`/`mined`, `-0.53%` `built`, `+0.08%` `cpu`); **`drill-gcl` `2/2`**, `test:fast` **`2538/2538`**. | `test/world/drill-gcl.test.ts`, `scripts/drill-gcl.js` | Done |
| 15 | **`RELAY-TERRAIN-COST`** | **Low** | **Low–Med** | `computeBestRelaySpot` (`src/ops/placement.ts:1182`) scores candidates using `cheb(entry, dest)` instead of terrain/swamp-weighted path distance, so it will not automatically spot detours or swamp belts between the spawn and the exit. Useful alongside outbound vassal border relay links (`relayLegs` in `src/ops/sites.ts`). | `src/ops/{placement,sites}.ts` | `test:fast`, `gym:links` |
| 16 | ~~`RELAY-OUTBOUND-LEGS`~~ | — | — | **Implemented (2027-01-02):** `relayLegs` (`src/ops/sites.ts:335-396`) now emits outbound vassal `spawnNode` (with link) -> foreign `bank`/`spawn` legs toward the hub exit for border relay placement. Covered by `test/unit/relay-outbound-legs.test.ts`. | `src/ops/sites.ts`, `test/unit/relay-outbound-legs.test.ts` | Done |


---

## Active Specs

### Dark-Pool Donor Spawning & Hauling (`DARK-POOL-SPAWN`, `DARK-POOL-HAUL`)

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

### Empire vs. Dark-Pool / Market / Terminal Consolidation (`EMPIRE-DARKPOOL-CONSOLIDATION`)

**Current-state consolidation map (audit 2027-01-02):**
- **Already consolidated:**
  - **Pricing & public-market outside options:** `src/ops/darkPool.ts` (`3,253` lines) imports `src/ops/worth.ts` (`311` lines) + `src/ops/trade.ts` (`1,051` lines) and clears internal transfers only when beating live `Game.market` bids/asks.
  - **Credit conservation & external market gating:** `settleCreditLedger` (`darkPool.ts:1068`) / `settleEmpireCredits` (`main.ts:1777`) strictly conserve $\text{treasury} + \sum_i b_i = \text{Game.market.credits}$; `darkPool` publishes `externalBudgets` → `nodes.ts:marketFor` (`:4167`) and `electRawMineralBuyers` (`darkPool.ts:3182`) → `main.ts:finishHomeRun` (`:830`) to cap/gate external `bid`/`buy` ops.
  - **Terminal/market action executors:** both `planner.ts` and `main.ts:runMineralSharing` (`:1847`) execute sends through `defs/send.ts:runSending` (`:18`), alongside sibling executors in `defs/{sell,buy,bid,offer}.ts` (`320` lines combined).
- **Not yet consolidated (tensions & overlaps to resolve):**
  - **`empire.ts` (`758` lines: `stepEmpireSearch`, `feedsFromPlan`, `EmpireOrder`) vs `darkPool.ts`:** unwired in production (3 unit tests only); single-recipient `sendTo` regressed `donor-split-2children` (`19511df`); only its multi-horizon `focus`/`dripWeight`/`yieldUpgrade` idea is distinct from `darkPool`'s spot clearing.
  - **Dual terminal-send planners:** per-room greedy `planner.ts:planSend` (`:5309-5721`) vs empire-wide `darkPool.ts:planDarkPool` (`:851`), bridged via `allowSend`/`allowOnlyBoostSend`/`energyReserve` flags.
  - **Split internal dark-pool vs per-room external market planning:** `planner.ts:planSale`/`planBuy`/`planBids` (`:4565-4795`) run locally while internal clearing runs empire-wide, bridged by heap maps (`externalBudgets`, `rawBuyers`, plus unread `residualUses` published at `main.ts:1996`).
  - **Legacy planners kept alive by a few shared helpers:** `boostShare.ts` (`426` lines; dead `planMineralSends:245`, live `DEFAULT_ENERGY_RESERVE`/`maxMineralSendable`/`mineralSendCost`/`roomLinearDistance` + types) and `boostLend.ts` (`668` lines; dead `planBoostLends:395`/`planBuildLends:534`, live boost constants/body/reserve helpers).

**Target separation of concerns (best-of-breed boundaries):**
1. **Shared valuation & market book (`src/ops/worth.ts`, `src/ops/trade.ts`):** single source of truth for `Market`, `Use` curves, `shipShare`, `creditRate`, and public-book outside options (`takeBidNet`, `energyBidNet`, `bestSale`, `bestRawOfferBuy`).
2. **Empire clearinghouse (`src/ops/darkPool.ts` + thin `src/ops/defs/{send,sell,buy,bid,offer}.ts` executors):** single empire-wide allocator for internal transfers (`terminal.send` energy & minerals, overland `haul`, donor `spawn`), credit ledger conservation (`settleCreditLedger`), and external-market coordination (`externalBudgets`, `rawBuyers`).
3. **Local room planner (`src/ops/planner.ts`):** plans local room operations and declares supply/demand (`Use[]`, spare spawn/energy) without duplicating greedy inter-room `planSend` logic once `DARK-POOL-HAUL` Ph 2 lands.

**Concrete retirements & deduplication work:**
1. **Retire/decide `src/ops/empire.ts` (`758` lines):** currently dead in production (imported only by 3 unit tests); `empire-plan-wire` regressed `donor-split-2children` due to single-recipient `EmpireOrder.sendTo`. Either delete `empire.ts` + dead tests outright, or (only if a multi-room milestone gym proves gain) extract just a tiny macro horizon advisor (`focus` / `dripWeight` / `yieldUpgrade`) feeding `darkPool` account parameters (`dripWeight` / `floor` / `ceiling`).
2. **Retire superseded legacy planners in `src/ops/boostShare.ts` & `src/ops/boostLend.ts`:** remove dead `planMineralSends` (`boostShare.ts:245`), `planBoostLends` (`boostLend.ts:395`), and `planBuildLends` (`boostLend.ts:534`) once no production path calls them; fold the handful of live shared helpers/types (`DEFAULT_ENERGY_RESERVE`, `maxMineralSendable`, `mineralSendCost`, `roomLinearDistance`, `RoomMineralState`, `MineralSendPlan`, lend body/reserve helpers) into crisp helper modules or `darkPool.ts` / `worth.ts`.
3. **Collapse dual terminal-send & haul planning (`planner.ts:planSend` vs `darkPool.ts`):** after `DARK-POOL-HAUL` Ph 2 wires batched terminal sends and overland hauling through `darkPool.ts`, fold `src/ops/energyDemand.ts` (`roomEnergyDemand` / `roomOwnEnergyValue` RCL 1–7 milestone + lab valuation, which replaced `pickPreRcl6Hub`) directly into each room's `energyUseCurve` (`Use[]`), and remove overlapping greedy energy-send / overland-haul / `demandAid` code and `allowSend`/`allowOnlyBoostSend`/`energyReserve` workarounds from `planner.ts:planSend`.
4. **Consolidate internal dark-pool vs. external market boundary:** evaluate unifying (or cleanly layering) empire-wide `darkPool` clearing with per-room external `sell`/`buy`/`bid`/`offer` (`planner.ts:planSale`/`planBuy`/`planBids`) and remove dead/unused heap bridges (e.g. `residualUses`, which is published in `main.ts:1996` but unread by `planner.ts`).

**Suggested phased order:**
1. Prune dead/superseded planners in `boostShare.ts`/`boostLend.ts` and extract their live shared helpers/types.
2. Collapse `planner.ts:planSend` overlap once `DARK-POOL-HAUL` Ph 2 lands.
3. Retire `src/ops/empire.ts` (or extract and test a minimal horizon `dripWeight` hook if justified by a multi-room milestone gym).
4. Clean up the internal dark-pool vs. external market bridge and remove unused `residualUses` wiring.

---

## Remaining `test/backlog/` Suites (`6` files)

After auditing all 17 files on `ba55c12` (8 promoted to `test/unit/` & `test/world/`, `Q02–Q05` promoted to `test/unit/ops-spawn-queue.test.ts`, 3 duplicates removed), only legitimately red / owner-gated / aspirational suites remain here:

| File | Pass / Fail | Status & Linked Item |
|---|---:|---|
| `expand.test.ts` | `7 / 5` | Red on `boot-high-r8`, `boot-multi-3x8`, `plus1-*` — directly tracks **`DARK-POOL-SPAWN`** multi-donor lending (single-sponsor lock confirmed `2027-01-02`). |
| `feed.test.ts` | `2 / 3` | Aspirational targets (`feed-preterm` RCL4, `term-build`, `term-3to1 > 75`); active guards live in `test/world/ops-feed.test.ts` & `ops-terminal-use.test.ts`. Reference for **`DARK-POOL-HAUL`**. |
| ~~`opening.test.ts`~~ | `3 / 0` | **Promoted to `test/world/ops-opening-backlog.test.ts` (`3d957d5`):** `B05` fixed (`941t -> 489t`), `B06`/`B08` pass. |
| `ops-mineral-bootstrap.test.ts` | `0 / 1` | Red (`terminal` built before `extractor` in 3,000t; owner-gated **`MINERAL-BOOTSTRAP`**). |
| `spawn-queue.test.ts` | `0 / 1` | **`Q01`** only — intentionally kept red (owner call). |
| `stock.test.ts` | `0 / 1` | **`K01`** only (`64.0%` vs `80%`, above 1-spawn ~70% ceiling) — owner-gated; guarded at `>= 62%` in `test/world/ops-stock.test.ts`. |
| `ops-3x3-backlog.test.ts` (`claims.ts`, `windows.ts`) | `35 / 22` | Historical Dec-24 3x3 window suite (`O`/`S`/`L` stretches). |

---

## Owner-Gated, Backburner & Do-Not-Chase

### Owner-Gated Decisions (Undecided)
- **`MINERAL-BOOTSTRAP` (`test/backlog/ops-mineral-bootstrap.test.ts`):** `isGrown(graph)` gates extractors (`PROBE-RCL6-EXTRACTOR`), and `255k` build cost cannot finish in `3,000t` on a lone RCL6 room (ceiling `110k`). Re-scope test to RCL7+ / progress-jump / `>=20k` window, or relax `isGrown`?
- **`RES-6C-RCL8-GATE`:** unlock `6C6M` reservers at RCL 7 vs RCL 8 (`src/ops/planner.ts`).
- **`K01` (`test/backlog/stock.test.ts`):** lower/close 80% RCL 4 300k drain bar (exceeds 1-spawn ~70% physical ceiling; currently `64.0%`, guarded at `>= 62%` in `test/world/ops-stock.test.ts`).
- **`Q01` (`test/backlog/spawn-queue.test.ts`):** intentionally kept red — waiting for a dear builder beats skipping it (`L01 33.8 -> 14.2`). Close/delete test?
- **`FIRST-DOSE-BATCH` (`docs/attempts/first-dose-batch.patch`):** parked awaiting owner call on `boost-upgrade-gh` post-window scoring.

### Backburner & Declined
- **Wartime Economy & Phalanx ([`docs/WAR_ECONOMY.md`](../../docs/WAR_ECONOMY.md)):** *Backburner* — standalone `src/ops/flowField.ts` + `src/ops/phalanx.ts` + `13/13` drills (`npm run gym:phalanx`) are built and green; the 4-step Economic Integration Sequence (Boost Bar, wartime sizing/boosts, theater intel, wartime empire allocation) and Flash-FOB / FOB-renew addendum stay parked until activated.
- **`D1–D3` Ramparts / Nuke defense:** declined by owner (2026-12-30) — keep avoiding hostiles; dying/regrowing if nuked is fine.

### Do-Not-Chase (Summary — Full Proof Tables in [`docs/BACKLOG_ARCHIVE.md`](../../docs/BACKLOG_ARCHIVE.md))
- **Further JS CPU micro-opts (`CPU-PROFILE-W5`):** diminishing returns (`engine+sim` is `42–44%` of `sim.tick()`; largest single bot fn `runHome` is `~6%`).
- **`TERM-GAIN-AUDIT` (`lin1TerminalGainEt`):** mathematically guaranteed net-positive (`4.2–5.3×` payback margin on `stage-86.39`).
- **`EMPIRE-PLAN-STEP2`:** `planSend` + `BOOST-2X2-POOL` already cover it (`donor-split-2children` PASS); all-to-one pooling regresses.
- **Naive remote plain-road paving (`W6-19` / `L2`):** `~30–60kt` payback (`~45kt` at `d=153`), regresses R5/R6.
- **`BANK-RESERVE` bump (`1800`/`2000`):** regressed `V2 RCL6` and `gym:hub R5`; keep `1000`.
- **`SHARED-WITHDRAW-CLAIM` (`c385dfb`):** reverted (`5ae7b6d`) after `V2 R5/R6` regression.
- **`OPEN-6b`**, **`JOB-LOCK` / `HIRE-1`**, **`R7-HOME-BUILD-RESERVE` / `R7-PINNED-RELAY`** (2 strikes), **`FILLER-OVERKILL` / `FILLER-BODY-SMALL`** (2 strikes), **`LINK-MAX-BUILDERS`** (2 strikes), **`COMMODITIES`** (shallow `6 e/t` avg), **`POWER`** (excluded), **`READY-MADE-COMPOUNDS`** (negligible live liquidity).

---

## Evaluation Guide: Per-Change Gyms vs. Periodic Checkpoints

### 1. Per-change verification (fast, high signal — use to iterate and merge)

| Tool | Command | Runtime | What It Verifies |
|---|---|---:|---|
| Pure unit suite | `npm run test:fast` | ~2–5s | Formulas, pricing, sizing, planner choices, site offers, `KH-SPAWN-PRICE`, `Q02–Q05` |
| Filtered world test | `npx mocha --opts test/mocha-central.opts test/world/<file>.test.ts` | 2–15s | Exact mechanism regression guard for the seam you touched |
| Orphan gym | `npm run gym:orphans` | ~10s | `CREW_RULES` (`handover`, `site-done`, `job-later`) |
| Walled gym | `npm run gym:walled` (or `-- --case <id>`) | ~14s | Creeps hired for a walled source or controller (`WALLED-SRC`, `WALLED-CTRL`) |
| Restart / Stock / Filler | `npm run gym:restart`, `npm run gym:stock`, `scripts/gym-filler.js` | 10–30s | Cold recovery, bank drain, filler throughput |
| Hub gym | `npm run gym:hub` (or `-- --only dry`) | ~20s | Why a spawn waits: bank empty, energy not carried yet, or saving up |
| Links gym | `npm run gym:links` (or `-- --case <id>`) | 5–45s | Atomic multi-room behaviors (20–23 checks; `--boost` for boost links) |
| Feed / Expand gyms | `npm run gym:feed`, `npm run gym:expand` (filter with `-- --case <id>`) | 10–45s | Inter-colony feeding, terminals, claiming, shedding |
| Keeper / Tower gyms | `npm run gym:keeper`, `npm run gym:towers` (filter to 1 case) | 15–60s | Keeper + centre mining, tower aiming rules |
| 3x3 SK + market gym (`GYM-3X3-SK`) | `npm run gym:3x3-sk` (`--seeded --until 3000 --no-skip --market 1\|none\|cheap\|sell`) | 30–90s | 6 owned rooms + 3 SK rooms, minerals, terminal balancing, lab boosting |
| 5x5 CPU gym (`GYM-5X5-CPU`) | `npm run gym:cpu` (`--ticks 100 --warmup 20 --profile 20`) | 20–40s | Empire CPU scaling & phase breakdown on `test/fixtures/5x5-cpu.json` |

### 2. Periodic trend checkpoints (data points over time — do NOT gate individual changes on these)

| Tool | Command | Runtime | Role |
|---|---|---:|---|
| Single-room board | `npm run board:v2` | ~2–3 min | Periodic RCL5–8 single-room health check across a batch of changes |
| Empire board | `npm run board:gcl` | ~3 min | Periodic multi-room trend check |
| Race sprint | `npm run race:sprint` | ~3–5 min | Fast multi-stage empire trend check (or targeted bisect when a checkpoint drops) |
| Full empire race | `npm run race:rcl8` (`2x2`, `grid`, `3x3`) | 25–34 min | Occasional long-horizon trend checkpoint (`docs/CHAMPIONS.md`) |

*If a periodic checkpoint regresses after a batch of gym-verified improvements, treat it as a prompt to investigate, isolate the interaction into a new small gym, or clean up.*

# Backlog: ranked open work & failing tests

> **Groomed 2027-01-01 (`HEAD` `ba55c12` + backlog test promotion/pruning).** Single-source ranked index of open work across the project. Completed historical waves (Dec 24 – Jan 1), full `DO-NOT-CHASE` tables, and past audit logs live in [`docs/BACKLOG_ARCHIVE.md`](../../docs/BACKLOG_ARCHIVE.md) so workers do not repeat falsified experiments.

    npm run test:backlog -- -g Q01

Goals in `test/backlog/` are proposals until agreed with the owner (`CLAUDE.md`). All single-draw runs carry variance; use multi-draw boards or atomic gyms before committing to long races.

---

## Current State (2027-01-01, post-`ba55c12`)

- **Health & verification:** `build:ops` ok (`565.2kb`), `test:fast` **`2447/2447`** (after promoting `kh-spawn-price` + `Q02–Q05`), `lint` `0` errors / `1` warning (`src/ops/defs/tower.ts:3` `sort-imports`), `test/backlog/` trimmed from `17` → `7` failing/aspirational files (7 promoted to `test/unit/` & `test/world/`, 3 duplicates pruned).
- **Recent Jan 1 batch landed (awaiting post-batch checkpoint `POST-BATCH-EVAL-W0N1`):**
  - **Memory & diagnostics:** `MEM-EPHEMERAL-HEAP` (`b59f06e`, `-80.7%` to `-91.9%` snapshot `Memory`), `EPHEMERAL-READERS` (`b35619b`, 43 test/script readers updated), `MEM-CREEP-HEAP` (`1be808d`, `-56.1%` creep JSON), `MEM-WORLD-PRUNE` (`9d7bc40`, `-52.0%` world/room/rank JSON), `VARIANCE-DIAG-FIX` (`e240e95` + `1be808d`).
  - **Economy & spawning:** `DARK-POOL-CREDITS` Phases 1–2 (`e138a98` + `053494c` + `c784961`: `Memory.opsCredits`, `treasury === 0`, `energyWelfareOk`, `rawTransferCap`, `roomBudget`, `allowOnlyBoostSend`, `settlePriceAt` clamp), `RESERVE-OVER-SPAWN` (`bf7f939` + `e353182`), `MINER-REPLACE-LEAD` (`0d0e997`), `REMOTE-DIST-ROAD` (`7c4e351`), `ROADHAUL-MULTI-SPAWN` (`81b8934`).
  - **Prior verified checkpoints (`bcab6e5` mid-batch / `840ae0f` full eval, `0` errors):**
    - `gym-cpu` (`5x5-cpu`, exact hashes): **`28.241 ms/t`** (`-11.7%` vs `31.984`, `-48.7%` vs `55.10` baseline).
    - `board:v2` (`9` draws, `840ae0f`): `R5 32.35` / `R6 37.13` / `R7 53.32`.
    - `board:gcl` (`9` draws, `a992f8b`): `open 18.47 / rcl8 33.33 / multi 11.06`.
    - `race:sprint` (`3` draws, `78e3134`): `1205k / 1206k / 1203k` est. (`106ea3a` champion `1,211,657`).
    - `gym:keeper --boost --market` (`bcab6e5`, `lost=0.0` all 13): `RCL8 near 103.7`, `RCL7 far 47.8`, `W6S26 52.4`.
    - `gym:3x3-sk --seeded --until 3000 --no-skip` (`bcab6e5` / `c784961`): L6 `mkt=1` `cr 276.6k, orders 11/0, XGH2O:135` (`W0N1 20.4k/kp=4` flagged for watch); L7 `mkt=1` `SK 296.3k+32.4k`; L8 `mkt=1` `boosts 50, cr 4.09M`; L8 `none` `SK e 316.1k, XGH2O:710`.
- **Live reminder:** `Memory.opsVariance` `crew` rows emit `[CREW]` shortfall lines in status output (`3d7879a`). Ready-made boost compounds have negligible live market liquidity (`docs/MARKET.md:54-56`); synthesis must run from raw minerals. Live `shard0` still needs an owner-requested push (`npm run push-live`) to pick up the Jan 1 Memory/Dark-Pool batch.

---

## Active Track: Empire Hygiene & Dark-Pool Lending (2027-01-01)

**Methodology (`CLAUDE.md` & `docs/SWARM.md`):** Match each change to the **smallest, fastest gym that directly tests its mechanism**. Do **not** use long-running sims (`race:rcl8`, `audit:gcl`, `audit:v2`, or multi-minute boards) to score or gate individual changes. Long sims are periodic trend checkpoints over batches of changes.

**Current wave order:** clear **P1 hygiene** (`OPS-LEFTOVER-JOB-LATER` and `POST-BATCH-EVAL-W0N1`) first, then build the **Dark Pool lending wave** (`DARK-POOL-SPAWN` → `DARK-POOL-HAUL`) and verify live `shard0` room-load balance.

**Hill-climbing gym strategy (owner 2027-01-01):**
- **Primary inner-loop hill-climb gyms (Dark Pool lending wave):** `npm run gym:expand` (`boot-high-r8`, `boot-multi-3x8`, `plus1-2x8-3x3`, `plus1-3x8-3x3`, `plus1-shed-2x8-3x3`) + `npm run gym:feed` (`term-3to1`, `feed-preterm`). Add 2–3 targeted cases (`lend-unboosted-r4`, `lend-sk-hunter-r6`, `haul-vs-term-d2`) in `test/sim/links.js` or `test/sim/expandGyms.js` alongside `DARK-POOL-SPAWN` / `DARK-POOL-HAUL`.
- **Primary integrated empire scorecard:** `npm run gym:3x3-sk` (`--seeded --until 3000 --no-skip` across `L6`/`L7`/`L8` under `--market 1` & `none`, plus unseeded `L5 -> L8` pacing) to verify Dark Pool clearing, SK extraction, lab synthesis, and market orders compound together.
- **Regression guards / periodic checkpoints (not primary hill-climb targets):** `board:v2` (single-room RCL 5–8 near ceiling), `gym:cpu` (`-48.7%`, JS micro-opts at diminishing returns), `gym:keeper` (`lost = 0.0` all 13), and `race:sprint` / `race:rcl8` (step up to `--world 3x3 --market 1` for macro trend checks after the lending wave lands).

---

## Ranked Open Backlog

### P1 — Hygiene & Regression Fixes (Clear First)

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 1 | **`OPS-LEFTOVER-JOB-LATER`** | **High** | **Low–Med** | Pre-existing red world test in `test/world/ops-leftover.test.ts` #2 (`job-later`): fails with `builders hired all the same: expected 0, actual 1` (reproduced on `ba55c12`; surfaced in `b35619b`). A leftover builder working at home should take a newly opened job next door without the spawn hiring a duplicate builder. | `src/ops/{main,planner}.ts`, `test/world/ops-leftover.test.ts` | `ops-leftover`, `gym:orphans` |
| 2 | **`POST-BATCH-EVAL-W0N1`** | **Med–High** | **Low** | Run post-Jan-1 periodic checkpoint (`board:v2`, `board:gcl`, `gym:3x3-sk`, `gym:cpu`) after `MEM-EPHEMERAL-HEAP` + `DARK-POOL-CREDITS` Ph 2 (`c784961`), refresh `Current State`, and diagnose `W0N1` L6 `mkt=1` SK drop (`38.16k/kp=2` on `053494c` → `20.4k/kp=4` on `c784961`). | `src/ops/{darkPool,main,nodes}.ts` (if bug confirmed) | `gym:3x3-sk`, `board:v2`, `board:gcl`, `gym:cpu` |

### P2 — Next Feature Wave (Dark Pool & Empire Load Balancing)

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 3 | **`DARK-POOL-SPAWN`** | **Med–High** | **Med** | Open `opsCredits` accounts for all owned RCL 1–8 rooms (`externalBudgets = 0` without terminal) and price atomic donor `spawnCreep` (+ optional lab boost) using $V_S(\text{spawn})$, unifying `boostLend.ts` with unboosted multi-donor creep lending to spawn/extension-capped RCL 1–6 rooms while deducting in-flight lent work from recipient `uses` and gating `WORK` demand on funded flow + controller spots. Primary hill-climb target: 5 red multi-donor cases in `gym:expand` / `test/backlog/expand.test.ts` (`boot-high-r8`, `boot-multi-3x8`, `plus1-*`) + new targeted cases (`lend-unboosted-r4`, `lend-sk-hunter-r6`). | `src/ops/{darkPool,boostLend,main}.ts`, `test/sim/{links,expandGyms}.js` | `gym:expand`, `gym:links`, `gym:3x3-sk`, `dark-pool*`, `ops-boost-lend` |
| 4 | **`DARK-POOL-HAUL`** | **Med** | **Med** | Price overland `bank -> bank` energy hauling as a flow (`e/t`) transport channel alongside `terminal.send` using `haulLoss` (`scoreHaul`/`scoreRoadHaul`) + $V_S(\text{spawn})$, keeping `targetFloat` (3k–6k) and `inflowEt` as hard `maxPhys` caps (`rotEt <= 6` on RCL 1–3) and keeping `planRoom` local via post-pass contracts. Add targeted `haul-vs-term-d2` gym case alongside `gym:feed` (`feed-preterm`, `term-3to1`). | `src/ops/{darkPool,planner,main}.ts`, `test/sim/{links,expandGyms}.js` | `gym:feed`, `gym:links`, `gym:3x3-sk`, `dark-pool*`, `ops-feed` |
| 5 | **`SHARD0-ROOM-BALANCE`** | **Med** | **Low–Med** | From live `shard0` tick `80106513` audit (`docs/BACKLOG_ARCHIVE.md`): 6 busy rooms (`W3S36`, `W1S32`, `W6S23`, `W7S33`, `E1S24`, `W7S34`) carry `79%` of crew shortfalls (`36.7/46.5`) while 9 single-source rooms sit at `2.1–4.5%` spawn load (`0` remotes, `7.2–9.8 cp/t`). Measure how much `DARK-POOL-SPAWN` absorbs vs. remote-assignment rebalancing, and re-verify live `Memory` shrink (`1.44 MB` → `<190 KB`) after the next owner-requested live push. | `src/ops/{nodes,colonies,darkPool}.ts` | Live snapshot audit + targeted world test |

### P3 — Low–Medium Impact / Hygiene & Live Follow-Through

| Rank | Id | Impact | Effort | Focus & Evidence | Surface | Per-Change Verification |
|---:|---|:---:|:---:|---|---|---|
| 6 | **`KEEPER-LIVE`** | **Low** | **Low** | Watch first live hunts on `shard0`: compare ledger `planned` vs `actual` for `hunt`, `mine`, and `haul` ops. | Live status / `docs/` | Live ledger inspection |
| 7 | **`MEM-SHARD3-LEGACY`** | **Low** | **Trivial** | One-time console cleanup `delete Memory.rooms` on `shard3` (`2,645 B`, 6 orphaned legacy `routines`/`sourceMines`/`HarvestPositions` entries unused by `src/ops/`). | Live `shard3` console | Verify `Memory.rooms === undefined` on `shard3` |
| 8 | **`B05-OPENING-EXT`** | **Low** | **Low–Med** | `test/backlog/opening.test.ts` `B05` regressed: first extension promised `406t`, not standing at `812t` (`B06` & `B08` still green). Check whether opening builder starvation or `promised` calculation drifted. | `src/ops/planner.ts`, `test/backlog/opening.test.ts` | `test:backlog -- -g "opening"`, `ops-opening*` |
| 9 | **`MINERAL-BOOTSTRAP`** | **Low** | **Low–Med** | `test/backlog/ops-mineral-bootstrap.test.ts` fails: lone RCL6 under `market=1` places 100k `terminal` (`6650/100000` at t3000) before `extractor`/`labs`, so 0 mineral is dug in 3,000t. Decide whether build order or 3,000t window should change. | `src/ops/sites.ts`, `test/backlog/ops-mineral-bootstrap.test.ts` | `test:backlog -- -g "cold mineral"` |
| 10 | **`LINT-TOWER-IMPORTS`** | **Low** | **Trivial** | Sort imports in `src/ops/defs/tower.ts:3` (`1` eslint `sort-imports` warning). | `src/ops/defs/tower.ts` | `npm run lint` (`0` errors, `0` warnings) |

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

---

## Remaining `test/backlog/` Suites (`7` files)

After auditing all 17 files on `ba55c12` (7 promoted to `test/unit/` & `test/world/`, `Q02–Q05` promoted to `test/unit/ops-spawn-queue.test.ts`, 3 duplicates removed), only legitimately red / owner-gated / aspirational suites remain here:

| File | Pass / Fail | Status & Linked Item |
|---|---:|---|
| `expand.test.ts` | `7 / 5` | Red on `boot-high-r8`, `boot-multi-3x8`, `plus1-*` — directly tracks **`DARK-POOL-SPAWN`** multi-donor lending. |
| `feed.test.ts` | `2 / 3` | Aspirational targets (`feed-preterm` RCL4, `term-build`, `term-3to1 > 75`); active guards live in `test/world/ops-feed.test.ts` & `ops-terminal-use.test.ts`. Reference for **`DARK-POOL-HAUL`**. |
| `opening.test.ts` | `2 / 1` | `B05` red (`812t` vs promised `406t`, tracked as **`B05-OPENING-EXT`**); `B06`/`B08` pass. |
| `ops-mineral-bootstrap.test.ts` | `0 / 1` | Red (`terminal` built before `extractor` in 3,000t; tracked as **`MINERAL-BOOTSTRAP`**). |
| `spawn-queue.test.ts` | `0 / 1` | **`Q01`** only — intentionally kept red (owner call). |
| `stock.test.ts` | `0 / 1` | **`K01`** only (`64.0%` vs `80%`, above 1-spawn ~70% ceiling) — owner-gated; guarded at `>= 62%` in `test/world/ops-stock.test.ts`. |
| `ops-3x3-backlog.test.ts` (`claims.ts`, `windows.ts`) | `35 / 22` | Historical Dec-24 3x3 window suite (`O`/`S`/`L` stretches). |

---

## Owner-Gated, Backburner & Do-Not-Chase

### Owner-Gated Decisions (Undecided)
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

# Runtime, Test Harness & Swarm Hygiene — Multi-Agent Plan (`PERF-1..PERF-7`)

Measured on `master` (`9224c64`) on a 4-vCPU / 15 GiB Linux VM (Node 22.23, npm 12.2, 2026-12-26).

This document defines **7 surface-locked workstreams** across **2 waves** so a `/swarm` or `/teamwork` Coordinator can farm out the entire cleanup in parallel without file collisions, landing **one clean commit per workstream directly onto local `master`** (never push unless the owner explicitly asks).

---

## Baseline Measurements (`9224c64`, 4-vCPU VM)

Use these numbers as the before/after yardstick in `PERF-7`:

| Gate / Suite / Sim | Baseline (`9224c64`) | Notes |
| --- | ---: | --- |
| `npm run typecheck` | **4.3s** | Passes |
| `npm run build:ops` | **4.6s** | 4.56s `tsc --noEmit` + 25ms `esbuild` |
| `npm run lint` | **13.1s** | **FAILS (111 errors, 30 warnings)** |
| `npm run test:fast` (23 files, 160 tests) | **55.8s** | 47s is `ops-scenarios.test.ts` (4.5s pure unit mocha) |
| `npm run test:scenarios` (516 scenarios, 4 cores) | **28.0s** | 4.9s build + 23.0s run |
| `scripts/record.js` (2 worlds × 3k ticks) | **26.2s** | Excluding `build:ops` |
| `test/world` (56 files, 3 shards contiguous) | **>600s** | Killed at 10m timeout (shard 2 unfinished) |
| `test/world` (56 files, 4-worker LPT, transpile-only) | **530.2s** | **1,896.2s** CPU (303 tests, **2 fails**: `ops-filler-throughput` >120s timeout, `ops-rcl78-routing` 1 fail) |
| `npm run audit:3x3` (20,000 ticks + `runLog`) | **403.1s** | 49.6 t/s (`bot` 70.1%, `_processRooms` 21.0%, `init` 5.9%, `runLog` 2.8%) |
| `audit-rungs` RCL5 / 6 / 7 / 8 (8k ticks/rung proj.) | **~28m total** | RCL5: 23.1 t/s (~5.8m), RCL6: 21.9 t/s (~6.1m), RCL7: 20.6 t/s (~6.5m), RCL8: **14.1 t/s (~9.5m)**; **85–87% bot JS** |
| 1×10 upgrade strip (200 ticks) | **29.4s** | 1 room = 1.91s, 5 rooms = 10.59s (5.6×), 10 rooms = 29.37s (**15.4×**) |

Top 10 slowest `test/world` files on `9224c64` (62.8% of the 1,896s CPU total):
`ops-spawn-throughput` (**284.5s**), `ops-multi-spawn` (**168.6s**), `ops-stock` (**157.6s**), `ops-filler-throughput` (**148.5s**, timed out), `ops-labs` (**111.0s**), `ops-rcl78-routing` (**71.0s**, 1 fail), `ops-upgrade` (**63.4s**), `ops-filler` (**62.9s**), `ops-bank` (**62.0s**), `ops-3x3-breakdowns` (**61.0s**).

---

## Coordinator Operating Rules

1. **Single writer to local `master`:** Only the Coordinator merges branches into local `master` (one clean commit per workstream, e.g. squash-merge or fast-forward merge). **Never push to any remote** unless explicitly instructed.
2. **Worktree isolation (`docs/SWARM.md` §2.6):** Put each worker in `/home/antigravity/worktrees/<id>` branched from current `master` with symlinked `node_modules` (`ln -s /home/antigravity/ShadyMccoy/DarkPhoenix/node_modules ...`).
3. **4-vCPU contention discipline:** Workers run **only their targeted verification tests** listed in their brief — never a full 56-file `test/world` sweep while sibling workers are running. Reserve full sweeps for `PERF-7` (`evaluator`).
4. **Wave order (zero merge conflicts):**
   - **Wave 1 (parallel):** Spawn `PERF-1`, `PERF-2`, `PERF-3`, `PERF-4` together. Their file surface locks are **100% disjoint**. Merge each to local `master` as soon as it passes its gate, then kill the finished worker.
   - **Wave 2 (after all of Wave 1 is merged to `master`):**
     - Spawn `PERF-5` (ESLint cleanup across `src/**/*.ts`) first, OR run `PERF-6` (`ops-rcl78-routing` triage) in read-only investigation mode in parallel with `PERF-5` so their edits to `src/` never collide. Merge `PERF-5`, then land `PERF-6` (if a fix rather than owner ruling).
     - Finish with `PERF-7` (`evaluator`): run the complete gate & before/after benchmark table on merged `master` and clean up worktrees.

### Copy-Paste Coordinator Prompt (`/swarm` or `/teamwork`)

> Execute `docs/PERF_SWARM_PLAN.md` (`PERF-1` through `PERF-7`) following `docs/SWARM.md`.
>
> - Launch **Wave 1** (`PERF-1`, `PERF-2`, `PERF-3`, `PERF-4`) in parallel using isolated git worktrees under `/home/antigravity/worktrees/<id>` with symlinked `node_modules`. Enforce each worker's exclusive surface lock so no files overlap.
> - Merge each completed Wave 1 branch onto local `master` (one commit per workstream; **do not push**) as it finishes its targeted verification gate.
> - Once Wave 1 is merged, run **Wave 2**: `PERF-5` (ESLint cleanup) and `PERF-6` (`ops-rcl78-routing` triage/fix; hold any `src/` edit from `PERF-6` until `PERF-5` lands to avoid conflicts).
> - Finally run `PERF-7` (full gate + before/after runtime comparison against the `9224c64` baseline table in `docs/PERF_SWARM_PLAN.md`), clean up temporary worktrees, and post the final scorecard.

---

## Wave 1 Briefs (Parallel, Strictly Disjoint Surfaces)

### `PERF-1` — Bot Graph & Pathing Hot Paths (`nodes.ts`, `paths.ts`, `main.ts`)

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-1` (`perf/graph-path`)
- **Exclusive Surface Lock:** `src/ops/nodes.ts`, `src/ops/paths.ts`, `src/ops/main.ts` (plus unit tests you add under `test/unit/` if needed — pick a new filename like `test/unit/ops-graph-cache.test.ts` so it cannot collide).
- **Measured Root Causes:**
  1. **`measureRoad` / `countLineRoads` (`src/ops/nodes.ts:492-586`) = 46.7% of steady-state 3×3 & RCL5–8 sim time.** Commit `f1bdc0b` queries `terrainOf(a.room)` + `terrain(cx, cy)` on ~15,000 tiles/tick across ~300+ cross-room `(node, keyTarget)` pairs every single tick, even though terrain, exits, and node coordinates are static and road coverage is only consumed during planning (`PLAN_INTERVAL = 25`).
  2. **`walkPath` (`src/ops/paths.ts:44-116`) = 10.5s on tick 1 of `3x3-rcl5` and 82% of tick-1 traffic batches.** Allocates `Float64Array` + `Uint32Array` up to 45,000 entries (~540 KB/call) and floods all 2,304 open tiles of walled-off rooms before returning `null` for unreachable cross-room pairs.
  3. **`O(R²)` multi-room `buildNodeGraph` (`src/ops/nodes.ts:220-620`, called per room in `src/ops/main.ts`).** On 10-room strips (`W0N0..W9N0`), `main.ts` calls `buildNodeGraph` 10×/tick and each call scans all 10 rooms (`Memory.opsWorld`, `room.find()`×4, `FIND_MY_SPAWNS`), making 10 rooms **15.4×** slower than 1 room.
- **Required Changes:**
  1. Cache static per-pair geometry in heap memory (exit tiles, room-route legs, line tile coordinates, plain/swamp counts) keyed by `(a.room, a.x, a.y, b.room, b.x, b.y)` (or room/node keys, invalidated cleanly if room layout/exits ever change or scoped to `Game.time` / tick-safe heap cache). Gate dynamic road-tile hit counting in `measureRoad` so it only runs when road structures changed or on planning cadence (while preserving exact `roaded`, `roadTiles`, `swampTiles` semantics for planning, `ops-relay-link`, `ops-core-link`, and `road-haul-score`).
  2. In `walkPath`, fast-reject unreachable cross-room pairs (e.g. `Game.map.findRoute` / exit check before room flood) and reuse module-level typed-array scratch buffers (growing only when needed) instead of allocating `Float64Array`/`Uint32Array` per call.
  3. Hoist per-tick shared world/room scans (`FIND_MY_SPAWNS`, per-room structures/sources/sites) once per tick in `main.ts` / `nodes.ts` (keyed by `Game.time`) so multi-room worlds scale linearly `O(R)` instead of `O(R²)`.
- **Invariants & Constraints:**
  - Zero behavioral drift in `NodeGraph` outputs on planning ticks; `scripts/record.js` and `ops-3x3-breakdowns` must stay green with identical/equivalent economy behavior.
  - Keep `src/` clean and consistent with `CLAUDE.md` (and make sure your touched files pass `npx eslint` with 0 new errors).
- **Targeted Verification Gate:**
  - `npm run typecheck`
  - `TS_NODE_TRANSPILE_ONLY=1 npx mocha --opts test/mocha-central.opts test/unit/road-haul-score.test.ts test/world/ops-core-link.test.ts test/world/ops-relay-link.test.ts test/world/ops-hybrid-link.test.ts test/world/ops-3x3-breakdowns.test.ts`
  - `npm run build:ops && node scripts/record.js`
  - Measure and report before/after timing on 300 steady-state ticks of `test/fixtures/3x3-rcl5.json` (plus tick-1 time) and a 200-tick 1×10 upgrade strip (`UPGRADE_ROOMS`).
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-1` with measured speedup numbers in the handoff message.

---

### `PERF-2` — Placement Hot Paths (`labSite.ts`, `sacs.ts`, `placement.ts`)

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-2` (`perf/placement`)
- **Exclusive Surface Lock:** `src/ops/labSite.ts`, `src/ops/sacs.ts`, `src/ops/placement.ts`
- **Measured Root Causes:**
  1. **`computeLabSite` / `planLabSite` (`src/ops/labSite.ts:184-257`, commit `dcad270`) = ~4,500ms per open RCL6+ room** (58.4% of a 150-tick 1×10 upgrade strip!). The branch-and-bound upper bound `MAX_LABS * LAB_WORTH + NEAR_BANK - WALK_WORTH * walk` (`112 - walk`) exceeds the achievable 10-lab score at `walk=3` (`100`) for every tile with `walk <= 12` (~500+ open tiles), causing ~84,000 `O(spots³)` calls to `arrange()` (~75M `range2` calls).
  2. **`planSacs` (`src/ops/sacs.ts:113-190`) = 200–1,000ms per room on tick 1** (70.9% of tick-1 generic scenarios, 3.8s of the 4.5s pure unit suite). Iterates `m = 0..2499` in `(x,y)` raster order instead of ascending `dist[m]` order, defeating its own `(2 * dist[m] + SAC_LIMIT) / SAC_LIMIT >= bestCost` pruning, while allocating `Set`s and `{x,y}` objects in the inner loop.
- **Required Changes:**
  1. Tighten `planLabSite` (`src/ops/labSite.ts`) search/pruning so open rooms complete in **<50ms** (while keeping real-room quality and passing every case in `ops-lab-site.test.ts`!). Specifically:
     - Check exact tight upper bound for each candidate (e.g. account for actual reachable spots / near-bank bonus; if a tile cannot earn `NEAR_BANK` bonus, don't add `NEAR_BANK` to its upper bound!).
     - Visit candidates in descending upper-bound / ascending `walk` order and tighten `arrange()` (precompute bitmasks/adjacency tables or flat arrays instead of repeated `range2` scans over `Tile` objects).
     - Also check `placement.ts` / `sites.ts` (note: do not edit `sites.ts`; if `computeLabSite` is called repeatedly across ticks in `placement.ts`, memoize it on `RoomPlacement` or heap cache keyed by room terrain + core placement).
  2. In `planSacs` (`src/ops/sacs.ts`), pre-sort candidate indices by ascending `dist[m]` (or bucket-sort by integer `dist[m]` in `O(2500)`!) so branch-and-bound prunes immediately, and replace inner-loop `Set` / `{x,y}` allocations with flat `Uint8Array` / integer tile indices (`y * 50 + x`).
- **Invariants & Constraints:**
  - All existing layout claims must pass without relaxing assertions: `ops-core-layout.test.ts`, `spawn-sites.test.ts`, `ops-sacs.test.ts`, `ops-lab-site.test.ts`.
  - Keep `src/` clean (`npx eslint` 0 new errors on touched files).
- **Targeted Verification Gate:**
  - `npm run typecheck`
  - `TS_NODE_TRANSPILE_ONLY=1 npx mocha --opts test/mocha-central.opts test/unit/ops-core-layout.test.ts test/unit/spawn-sites.test.ts test/unit/ops-sacs.test.ts test/world/ops-lab-site.test.ts`
  - Measure and report before/after ms for: (a) `computeLabSite` on an open RCL7/8 bordered room, (b) `ops-lab-site.test.ts` total wall time (baseline 53.3s), and (c) `ops-core-layout + spawn-sites + ops-sacs` combined unit time (baseline ~3.8s).
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-2` with measured speedup numbers.

---

### `PERF-3` — FastSim, Mocha/Build Harness, LPT World Runner & Scenario-Kit Fixes

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-3` (`perf/test-harness`)
- **Exclusive Surface Lock:**
  - `test/sim/fastSim.js`, `test/sim/opsWorld.ts`, `test/sim/runLog.js`
  - `test/mocha.opts`, `test/mocha-central.opts`, `package.json`
  - `scripts/run-world-tests.js` (new)
  - `test/unit/ops-scenarios.test.ts`
  - `scripts/scenario-kit/rooms.js`, `scripts/scenario-kit/topics.js`, `scripts/scenario-kit/batch-runner.js`
  - `test/world/ops-spawn-throughput.test.ts`, `test/world/ops-two-rooms.test.ts`
- **Measured Root Causes:**
  1. `node_modules/@screeps/engine/src/processor/intents/creeps/tick.js:108,142` calls `require('./_add-fatigue')` and `require('./_recalc-body')` per creep per tick (**5.6%** of steady-state sim time). `fastSim.js:1022-1034` computes `audit.bufEnd` in `O(R·N)` every tick even when `getEnergyAudit` isn't called; `runLog.js:113-130` rescans `Object.values(sim.roomObjects)` inside per-pile loops (11.2s / 2.8% of `audit:3x3`).
  2. `opsBot()` (`test/sim/opsWorld.ts:33-59`) rebuilds `src/ops/main.ts` ~55× across `test/world`; Mocha opts load full `ts-node/register` instead of `ts-node/register/transpile-only`; `package.json` `build:ops` always pays 4.56s `tsc --noEmit` before 25ms `esbuild`.
  3. `test/unit/ops-scenarios.test.ts` runs all 516 YAML scenarios single-threaded inside `npm run test:fast` (**47s of 55.8s**), duplicating parallel `npm run test:scenarios`. Meanwhile, `makeTrafficRoom` (`scripts/scenario-kit/rooms.js:62-93`) writes `"."` onto `borderedTerrainArray()` (so corridor walls are never created!), and `batch-runner.js` + `topics.js` reuse identical creep names (`worker0..4`, `hauler`) across all 10 batched rooms, overwriting `sim.memoryData.creeps[name].goalRoom` for 9 of 10 rooms.
  4. Contiguous alphabetical 3-sharding of the 56 `test/world` files clusters heavy files together and exceeds 600s; `ops-spawn-throughput.test.ts:166-183` scans `Object.values(sim.roomObjects)` 51×/tick (284.5s!); `ops-two-rooms.test.ts:42` runs its 1,500t sim twice instead of sharing it in `before()` (44.0s).
- **Required Changes:**
  1. **FastSim & `runLog`:** Patch/hoist `require('./_add-fatigue')` and `require('./_recalc-body')` in `test/sim/fastSim.js` (same `Module._load` / source-patch pattern used for `game.js:58-85`); compute `audit.bufEnd` lazily inside `getEnergyAudit` (or maintain incrementally without `O(R·N)` full copies every tick); refactor `runLog.js` `observe()` to group `sim.roomObjects` in one pass per tick.
  2. **Mocha & build speed:** Switch `test/mocha.opts` and `test/mocha-central.opts` to `--require ts-node/register/transpile-only`; add `build:ops:fast` in `package.json` (`esbuild` only, 25ms) while keeping `build:ops` safe (`tsc --noEmit && npm run build:ops:fast` or documented clearly); memoize `opsBot()` once per entry/process in `test/sim/opsWorld.ts` (still cleaning up on exit, or safely reusing a single temp bundle per process).
  3. **Scenarios & `test:fast`:** Remove `test/unit/ops-scenarios.test.ts` from `test:fast` (move to `test/scenarios/ops-scenarios.test.ts` or exclude from `test:fast` so `npm run test:fast` runs pure unit tests in <10s and `npm run test:scenarios` is the parallel scenario gate). Fix `makeTrafficRoom` in `scripts/scenario-kit/rooms.js` so corridor walls (`"#"`) are actually placed outside the corridor, and namespace creep names by `roomName` (e.g. `${roomName}_worker0`) across `makeTrafficRoom` + `trafficMemoryFor` so all 10 batched rooms keep distinct `Memory.creeps` entries. Verify `npm run test:scenarios` passes cleanly after the fix!
  4. **Tiered LPT `test/world` runner:** Create `scripts/run-world-tests.js` using duration-weighted LPT scheduling (with a static weight table for known heavy files so heavy files start first), supporting `--tier fast|heavy|all` and `--workers N` (default `Math.min(3, os.cpus().length)` or `Math.max(1, os.cpus().length - 1)`). Wire `test:world`, `test:world:fast`, and `test:world:heavy` scripts in `package.json`. Put the heavy endurance/strip suites (`ops-spawn-throughput`, `ops-multi-spawn`, `ops-stock`, `ops-filler-throughput`, `ops-labs`, `ops-rcl78-routing`, `ops-3x3-breakdowns`, `ops-lab-site`) in the `heavy` tier (clearly documented in the runner).
  5. **Test hot-loop cleanup:** Refactor `ops-spawn-throughput.test.ts` `observe()` + `holdSteady()` to do a single room-indexed pass per tick instead of 51 `Object.values()` scans/tick. Refactor `ops-two-rooms.test.ts` to run `runTwoRooms()` once in `before()` and share results across its `it()` blocks (preserving all assertions).
- **Targeted Verification Gate:**
  - `npm run typecheck`
  - `npm run test:fast` (verify wall time drops from 55.8s to <10s!)
  - `npm run test:scenarios` (verify traffic corridor walls + unique creep names pass)
  - `TS_NODE_TRANSPILE_ONLY=1 npx mocha --opts test/mocha-central.opts test/world/fastsim-physics.test.ts test/world/keeper-physics.test.ts test/world/ops-run-log.test.ts test/world/ops-two-rooms.test.ts`
  - Smoke-test `node scripts/run-world-tests.js --dry-run` (or `--tier fast --workers 2` on a small subset / full fast tier).
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-3` with measured `test:fast`, `test:scenarios`, and `ops-two-rooms` timings.

---

### `PERF-4` — Operational Scripts & Swarm Playbook Sync

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-4` (`chore/swarm-ops-docs`)
- **Exclusive Surface Lock:**
  - `scripts/audit-rungs.js`, `scripts/drill-3x3.js`, `scripts/probe-fidelity.js`, `scripts/probe-spawnstall.js`, `scripts/probe-fillwait.js`
  - `docs/SWARM.md`, `INVESTIGATE.md`, `CLAUDE.md`
  - *(Note: do NOT edit `package.json` — `PERF-3` owns `package.json`. Coordinate script names: `npm run test:world:fast`, `npm run test:world:heavy`, `npm run test:world`, `npm run build:ops:fast`.)*
- **Measured Root Causes / Drift:**
  1. `scripts/audit-rungs.js:495-506`: `--rung 5` checks `!fs.existsSync("test/fixtures/3x3-rcl5.json")`, so because `3x3-rcl5.json` is committed in git, `--rung 5` silently loads the stale committed `3x3-rcl5.json` instead of `3x3-t20000.json`, and overwrites git-tracked `test/fixtures/3x3-rcl*.json` in place (dirtying `evaluator`'s worktree).
  2. `scripts/drill-3x3.js`, `scripts/probe-fidelity.js`, `scripts/probe-spawnstall.js` hardcode an old Windows Claude scratchpad path (`claude/d--repo-DarkPhoenix/1f036c89-b6d6-4c55-b5fd-5316a2216c0e/scratchpad`), and `drill-3x3.js:74-75`, `probe-fillwait.js:43`, `probe-spawnstall.js:34-35` read `o.energy` instead of `o.store.energy` on spawns/extensions.
  3. Doc drift: `docs/SWARM.md` still cites "43-file `test/world` sweep in 3 shards" (now 56 files, >10m) and 4–6 concurrent workers on a 4-vCPU VM; `INVESTIGATE.md` cites removed `npm run audit-all` / `test/grid/GridCell.ts` and stale 5s/94 scen/s timing; `CLAUDE.md` cites a ~3k line budget (`src/` is now 9,105 lines) and doesn't clarify `build:ops` vs `build`.
- **Required Changes:**
  1. Fix `scripts/audit-rungs.js`:
     - Write per-run rung checkpoints to `records/rungs-<sha>-rcl{5,6,7,8}.json` (git-ignored `records/`) by default so git-tracked `test/fixtures/3x3-rcl*.json` are never mutated unless an explicit `--update-fixtures` flag is passed.
     - Always start `--rung 5` from `test/fixtures/3x3-t20000.json` (or `--from <path>` if provided), and have `--rung 6/7/8` read the current SHA's `records/rungs-<sha>-rcl{L-1}.json` first (falling back to `test/fixtures/3x3-rcl{L-1}.json` with a clear log warning if missing).
  2. Fix `scripts/drill-3x3.js` and `scripts/probe-{fidelity,spawnstall,fillwait}.js`: replace hardcoded Windows scratchpad paths with repo-relative / `os.tmpdir()` / CLI arg defaults, and read `(o.store && o.store.energy) || o.energy || 0` on spawns/extensions.
  3. Update `docs/SWARM.md`:
     - Replace "43-file 3-shard sweep" with the 56-file tiered LPT runner (`npm run test:world:fast` for fast worker/PR checks, `npm run test:world` / `test:world:heavy` via `evaluator`).
     - Document 4-vCPU concurrency budget (**1 persistent `evaluator` + 2–3 active authors**, never running full `test/world` sweeps concurrently across workers).
     - Document `npm run build:ops:fast` (25ms, inner loop) vs `npm run typecheck` + `npm run lint` (Stage 1 gate) and the fixed `audit-rungs.js` checkpoint flow (`records/rungs-<sha>-rcl*.json`, `--from`, `--update-fixtures`).
  4. Update `INVESTIGATE.md` (remove references to deleted `audit-all` and `test/grid/GridCell.ts`; note realistic timings) and `CLAUDE.md` (clarify `npm run build:ops` for FastSim vs `npm run build` for mockup, and update the stale ~3k line-budget note without changing core architecture rules).
- **Targeted Verification Gate:**
  - `node -c scripts/audit-rungs.js scripts/drill-3x3.js scripts/probe-fidelity.js scripts/probe-spawnstall.js scripts/probe-fillwait.js`
  - Quick CLI help/smoke check on `scripts/audit-rungs.js` (verify no mutation of `test/fixtures/3x3-rcl*.json` via `git status`).
  - Proofread all command names and file paths referenced in `docs/SWARM.md`, `INVESTIGATE.md`, `CLAUDE.md`.
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-4`.

---

## Wave 2 Briefs (Run After Wave 1 Merges to Local `master`)

### `PERF-5` — Restore Green `npm run lint` Across `src/**/*.ts`

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-5` (`chore/eslint-green`) — **branch AFTER `PERF-1` and `PERF-2` merge to `master`**.
- **Exclusive Surface Lock:** `src/**/*.ts` (formatting and lint fixes only — **zero behavioral changes**).
- **Baseline:** `npm run lint` fails with **111 errors, 30 warnings** across `planner.ts` (36), `ops.ts` (27), `traffic.ts` (25), `nodes.ts` (12), `placement.ts` (5), `sacs.ts` (5), `sites.ts` (1) (mostly `prettier/prettier` 47, `no-unsafe-*` 25, `no-use-before-define` 23).
- **Required Changes:**
  - Run `npx eslint "src/**/*.ts" --fix` first to clear mechanical Prettier/formatting errors, then cleanly resolve remaining type-safety / `no-use-before-define` lint errors without altering runtime logic or adding unnecessary comments.
  - Ensure `npm run lint` exits `0` (0 errors).
- **Targeted Verification Gate:**
  - `npm run lint` (0 errors)
  - `npm run typecheck`
  - `npm run test:fast`
  - `npm run build:ops && node scripts/record.js` (confirm identical ledger/CP output vs pre-lint commit).
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-5`.

---

### `PERF-6` — Triage & Fix `test/world/ops-rcl78-routing.test.ts` Failure

- **Worktree / Branch:** `/home/antigravity/worktrees/perf-6` (`fix/ops-rcl78-routing`) — investigation may start in parallel with `PERF-5`, but rebase/branch on top of `PERF-5` before committing any `src/` edits.
- **Exclusive Surface Lock:** `test/world/ops-rcl78-routing.test.ts` + the specific root-cause seam in `src/` (only after `PERF-5` merges).
- **Baseline:** In the `9224c64` 4-worker sweep, `ops-rcl78-routing.test.ts` had **1 failure** (`MS-RCL78-1` passed in isolation in 29.9s; failure is in one of the other 2 tests, e.g. `MS-RCL8-2` or relay cap test).
- **Required Changes:**
  1. Run `TS_NODE_TRANSPILE_ONLY=1 npx mocha --opts test/mocha-central.opts test/world/ops-rcl78-routing.test.ts` to capture the exact failing assertion and determine which recent merge introduced it (`git bisect` or inspection of `dcad270` / `c8bb5f6` / `0305722`).
  2. Follow `docs/SWARM.md` §2: isolate root cause via `plan(sim, room).ops` / ledger, fix cleanly at the plan/primitive seam (never a runner valve), or if the assertion reflects an intentional behavior change requiring an owner ruling, report exact evidence instead of weakening the test.
- **Targeted Verification Gate:**
  - `npm run typecheck && npm run lint`
  - `ops-rcl78-routing.test.ts` passing cleanly (3/3) + `ops-relay-link.test.ts`, `ops-core-link.test.ts`, `ops-multi-spawn.test.ts`.
- **Done Condition:** Clean commit-ready branch on `/home/antigravity/worktrees/perf-6` (or clear root-cause report if owner ruling needed).

---

### `PERF-7` — Final Evaluator Gate & Before/After Runtime Scorecard

- **Worktree:** `/home/antigravity/worktrees/eval` (read-only detached checkout of final local `master` after `PERF-1..PERF-6` land).
- **Tasks:**
  1. Run every gate cleanly on the final merged local `master`:
     - `npm run typecheck`
     - `npm run lint`
     - `npm run build:ops` and `npm run build:ops:fast`
     - `npm run test:fast`
     - `npm run test:scenarios`
     - Full 56-file `npm run test:world` (LPT runner, verifying 0 failures — including `ops-filler-throughput` and `ops-rcl78-routing`!)
     - `npm run audit:3x3` (20,000 ticks — verify speedup AND no CP+build / rot regression vs champion)
     - 2,000-tick throughput spot-check on `3x3-rcl5.json` and `3x3-rcl8.json` (or full `audit-rungs` per rung using the new `records/rungs-<sha>-rcl*.json` checkpoints).
  2. Post a concise **Before (`9224c64`) vs After** runtime & parity table to the Coordinator.
  3. Coordinator removes temporary worktrees under `/home/antigravity/worktrees/perf-*` and verifies `git status` on local `master` is clean (with nothing pushed).

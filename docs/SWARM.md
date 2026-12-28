# DarkPhoenix — Long-Running Swarm Playbook

> **Where things are:** the score and the champion rule in `docs/EMPIRE.md`, the leads and the merge checks in `## Active Track`
> of `test/backlog/README.md`, the prompt that starts a swarm in section 6 below, the way of working in the rest of this file.

How to run a continuous `/swarm` that steadily improves the ops bot across every dimension without getting bogged down in slow macro-sim hill climbing.

## The core spirit

Repo history gave us a clear contrast:

- **Long-sim hill climbing** (`docs/DECAY_LOG.md`, 11 worlds × 12k–30k ticks): 4 of 6 attempts failed to merge, and even after minutes of simulation still ended with *"cause unknown"* (`D2`) or *"suspects, not measured"* (`remote-container-2`).
- **Isolate-then-fix** (`test/backlog/README.md`, `test/sim/strip.js`, `test/fixtures/3x3-t*.json`): 6+ consecutive clean merges (`B01`, `Q02–Q05`, `B05/B06`, `B07`, `B08`, `O04–O07`, `1x10 stock gyms`), each pinning a concrete root cause.

**The spirit, stated plainly:**
1. **Use long sims as a telescope and a merge check, not as an edit-and-pray inner loop.** Run them to *discover* leaks, inefficiencies, ledger variances, slumps, or stalls — and to verify that landed fixes don't regress the whole colony.
2. **Isolate at the smallest, fastest scale that faithfully reproduces the dynamic.** Prefer `<1ms` pure tests (`test/unit/`) and fast synthetic rooms or 1×10 strips (`test/sim/gymStrip.js`) when they capture the mechanism — **and get creative with synthetic setups or bend the "1 room" rule whenever the dynamic needs more:**
   - *Synthetic stress rooms (break map-gen limits):* a single-source room rarely saturates a spawn, so put **1–20 sources along the edge of one room**, or seed a 300k bank (`K01`), to push spawn time, filler throughput, and turnover to their limits in seconds without needing a 3×3 world.
   - *Multi-room & snapshot windows:* when cross-room mechanics themselves matter, use a small 2–3 room cluster or **start from a frozen 3×3 snapshot** (`scripts/snapshot-3x3.js`) and run just the 300–1,500 ticks where the bottleneck occurs instead of replaying from tick 0.
   - *Parameterized discovery matrices (temporary, for learning):* once you have a fast repro or stress axis (e.g., `1..20` sources, or a 2D matrix of `sources × distance` or `sources × RCL`), parameterize it with `test/sim/gymStrip.js` (`runGymStrip` + `printTable` / `printMatrix`) to **map the curve and find inflection points / cliffs** — where marginal CP/t flattens or drops, `rot` spikes, or spawn stalls. **Harvest only the inflection-point cases** into permanent guards (`test/unit/` or `test/world/`); keep the broad matrix as an ephemeral learning/evidence tool, not permanent test bloat.
3. **Reason from physics and the ledger before editing.** Look at `plan(sim, room).ops`, ledger promised-vs-actual, and `src/primitives.ts` / `src/sizing.ts` so every change tests a real hypothesis rather than tweaking constants against single-draw noise (±20–30%).
4. **Compound 1% wins alongside big breakthroughs.** A single 3×3 draw swings ±20–30%, so macro sims *cannot* reliably measure a real 1% improvement — **fast, deterministic, information-rich gyms can.** One hundred clean 1% improvements compound to ~2.7×. When a change proves a real, deterministic gain in a fast gym (less walk waste, tighter cover, fewer idle ticks, less rot, cleaner sizing) and does **not** regress the merge gate, land it — don't require every fix to move `audit:3x3` by 10% on its own.

---

## 1. How the swarm is organized (flexible roles)

Keep the structure light. Roles describe **phases of work**, not rigid silos — keep the Coordinator responsive as the control plane and sole writer to `master`, offloading slow test/sim runs to a persistent `evaluator` worker.

### Coordinator (Orchestrator)
- **Follows the Active Track in `test/backlog/README.md`:** reads the `## Active Track` control block at the top of `test/backlog/README.md` to pick scope, primary/milestone telescopes, and deferred areas so track changes happen in the backlog rather than rewriting the swarm prompt.
- **Directs the telescope via `evaluator`:** delegates long runs (`npm run board:gcl`, `npm run audit:gcl`, `npm run board:v2`, `npm run audit:v2`, `npm run audit:3x3`, `scripts/audit-rungs.js`, `npm run record`, `scripts/decay-board.js`, `scripts/drill-3x3.js`) and log triage to the persistent `evaluator` worker so coordination never blocks inside slow shell commands.
- **Shares the champion log & scene:** posts the latest champion `records/gcl-*.json`, `records/3x3-<hash>.jsonl` or `records/v2-board-*.json` path to the board whenever a merge meaningfully moves the active benchmark, freezes/hands off snapshots (`node scripts/snapshot-3x3.js <T>`, `test/fixtures/3x3v2-rcl*.json`) or exact window/ledger symptoms to workers, and mines triage output without re-running long sims.
- **Runs a continuous WIP-capped pool with surface locks:** size active concurrency to the 4-vCPU VM (**1 persistent `evaluator` + 2–3 active orthogonal author/investigator slots**, never running full `test/world` sweeps concurrently across workers) with **no wave barrier** — merges or parks each worker as soon as it reports ready, `kill`s it, and immediately backfills the freed slot from `test/backlog/README.md` onto the latest `master`. Holds an explicit **surface lock** per active file/area (`src/ops/planner.ts`, `ops.ts`, `sites.ts`, `nodes.ts`, `traffic.ts`, `sizing.ts`, `scripts/`) so two author workers never collide, releasing a surface to the next queued lead the moment its current worker merges or parks. When every open lead wants the same file, fill the other slots with investigators, not a second author.
- **No idle workers.** A worker that reports in gets its next lead in the same turn: a fresh worker if the surface or topic changes, the same one if its context still helps. Nobody waits for another worker, the `evaluator`, or the owner. If no lead has a free file, hand out read-only work: cut an uncovered behavior into links, build the missing gym, drill the latest champion run for its worst room, or check a queued lead's evidence. If the queue itself runs low, refill it (Mad Scientist burst).
- **Picks models by the work:** fast models (e.g. Gemini Helium) for the `evaluator`, gym builders and straightforward fixes; heavier reasoning models for the Mad Scientist and subtle planner or ledger work.

### Persistent Evaluator (`workspace: inherit`, detached worktree `/home/antigravity/worktrees/eval`, read-only wrt `master`)
- Runs on a fast/cheap model (e.g. Gemini Helium) and stays alive across the session (0 tokens while `waiting` on the board).
- **Its first job each session is the baseline:** `records/` is not in git, so it runs the active track's per-merge boards, then the race, on `master` before anything is compared.
- Never edits `src/` or commits to `master`. Checks out any candidate branch or newly merged `master` SHA detached in `/home/antigravity/worktrees/eval` (with symlinked `node_modules`) so its `npm run build:ops` / `npm run build:ops:fast`, full tiered LPT `test/world` (`npm run test:world` / `npm run test:world:heavy`), `board:gcl` (`--compare`, `--long`), `audit:gcl`, `board:v2` (`--rungs 5,6,7,8 --compare`), `audit:v2`, `audit:3x3`, `decay-board.js`, `audit-rungs.js`, and `drill-3x3.js` runs never collide with `master` or author worktrees.
- Runs `npm run log:triage` and `npm run log:diff` against the previous champion `.jsonl` (or `--compare` against the baseline `v2-board-*.json`), captures requested snapshots (`scripts/snapshot-3x3.js`), and posts a compact `EVAL` scorecard + record file path back to the Coordinator.

### Optional Mad Scientist (`workspace: inherit`, no-fix explorer — burst, not always-on)
- Has **zero pressure to merge code** — exists to break realism bias and discover surprising cliffs.
- Treats FastSim as a **wind tunnel**, not a Screeps map: builds absurd or extreme stress rooms (20 sources on the rim, 500k bank, 3 spawns vs. 1 extension, 1-tile choke corridors, oracle rooms with magic auto-refilling extensions or immortal creeps, or snapshot surgery mutating one object in `3x3-t*.json` / `3x3v2-rcl*-ss.json`).
- Measures the bot against **physics ceilings** (e.g., 500 parts / 1,500 ticks per spawn, 10 e/t per source, 15 CP/t at RCL8), maps a temporary matrix to find the sharpest inflection point, and hands the cliff + evidence back to the Coordinator's backlog (`test/backlog/README.md`).
- **When to spawn (single-pass burst):** Spawn only when **(a) Lead queue is thin** (`< 3` verified, ready-to-fix seams in `test/backlog/README.md` / active board), **(b) Progress plateaus** (recent merges stall or hit repeated 2-strike parks), **(c) A new regime opens** (new RCL rung, multi-spawn, or telescope horizon not yet probed), or **(d) Capex pre-mortem** (10-minute physics payback check before assigning an author worker to a high-cost or previously parked bet).
- **When to stay off / kill:** Keep off while `>= 3` verified seams are already queued against shared merge surfaces (`planner.ts`, `ops.ts`). After a burst records **2–3 physics-bounded leads** (ceiling gap + cliff repro + suspect seam) and any **"do-not-chase" negative payback proofs** into `test/backlog/README.md`, `kill` the slot and put worker capacity back on Mechanics.

### Investigator / Gym Builder (`workspace: share`)
- Checks `docs/EXPERIMENTS.md` first so it doesn't repeat a falsified approach, then takes a snapshot, cliff, or symptom from the Coordinator and **isolates the root cause** into the cheapest repro that faithfully captures the dynamic:
  - **Tier 0 (`<1ms`)**: pure scoring, sizing, pricing, or plan-selection test (`test/unit/`).
  - **Tier 1 (`1–5s`)**: handcrafted FastSim room (`test/sim/opsWorld.ts`), a 1×10 diagnostic strip (`test/sim/gymStrip.js`), a small multi-room cluster (for spawn saturation / cross-room routing), **one link of an empire behavior** (`test/sim/links.js`, §3b), or a **short window on a saved snapshot** (`scripts/drill-gcl.js` for an empire run, `test/fixtures/3x3-t*.json`, `test/fixtures/3x3v2-rcl*-ss.json`).
- Posts **2–3 competing hypotheses** and designs a **discriminating experiment** that separates them before writing fix code.
- Confirms the repro fails *for the right reason* (not a crash or timeout) and surfaces diagnostic metrics (`plan`, `bodies`, `spawnBusy`, `spawnIdleFull`, `rot`, ledger gap).
- Can either hand off the failing gym or continue directly into fixing it if the root cause is clear and isolated.

### Mechanic (`workspace: share`)
- Fixes the root cause in `src/` against the isolated repro + `npm run test:fast` + `npm run test:world:fast` (plus targeted `test/world/*.test.ts` files for the seam being fixed).
- Obeys `CLAUDE.md`: fix in the plan/primitives/contract (never a runner valve), recompute expected values from the bot's own modules, keep `src/` lean and comment-free, and rebuild with `npm run build:ops:fast` (~25ms, `esbuild` only) during tight inner-loop script runs (running `npm run typecheck` + `npm run lint` for the Stage 1 gate).
- Avoids iterating on full 20k–30k-tick sims; if a new dynamic appears, expands the fast gym or snapshot window instead.

### Merge & Scorekeeping (Coordinator — sole writer to `master`)
- **Single-writer rule:** only the Coordinator commits to `master` (merges, gym promotions from `test/backlog/`, `docs/EXPERIMENTS.md`, `docs/CHAMPIONS.md`, `docs/champions.jsonl`, `test/backlog/README.md`) so git state never races.
- **Stage 1 — Pre-merge deterministic gate (streaming FIFO):** verify `npm run typecheck`, `npm run lint`, `npm run test:fast`, and the tiered LPT runner (`npm run test:world:fast` for quick worker/PR checks; full `npm run test:world` / `npm run test:world:heavy` via `evaluator` — never concurrently across workers), merge one winning branch at a time into `master`, promote solved gyms into permanent guards (`test/world/` or `test/unit/`), `kill` the worker, and backfill the freed slot immediately.
- **Stage 2 — Post-merge async telescope:** hand the exact newly merged `master` commit SHA to `evaluator` to run the **primary telescope specified in `test/backlog/README.md`'s `## Active Track`** (e.g., `npm run board:gcl -- --compare <base>` for empire work, with `--long` for anything that moves stored energy, `node scripts/audit-v2.js --board --rungs 5,6,7,8 --compare <base>` for fast multi-draw RCL5–8 signal, `npm run audit:v2` for organic `3x3-v2` checkpoints, `audit:3x3` + `log:diff` for `0->20k` changes, and per-rung `scripts/audit-rungs.js --rung 5..8` + `--merge` on milestones — checkpoints land in git-ignored `records/`, never touching `test/fixtures/` unless `--update-fixtures` is passed). Because `scripts/profit-graph.js` stamps `commit` from `meta.version` in `records/*.json(l)`, evaluating the merged `master` SHA guarantees exact champion SHAs without stalling the merge queue.
- **New champion: commit it and push `master` at once** (owner, 2026-12-28), without asking. `docs/EMPIRE.md` says what counts as one. If the push is rejected, `git merge --no-ff origin/master`, re-check, and push again; never force. This is the git push only: `npm run push-*` puts a bot in the live game and stays the owner's call.
- **Scorekeeping & rollback:** when `evaluator` posts the compact `EVAL` scorecard, the Coordinator runs the `<100ms` `scripts/profit-graph.js` recorder matching the telescope (`record records/3x3-<sha>.jsonl`, `record-gcl records/gcl-<track>-<sha>.json`, `record-rungs records/rungs-<sha>.json`, and/or `record-v2 records/v2-<sha>.json` to update `docs/CHAMPIONS.md` / `docs/champions.jsonl`) and appends one row to `docs/EXPERIMENTS.md` — or `git revert`s and parks the patch in `docs/attempts/` if an unexpected regression slipped past the world suites.

---

## 2. Guardrails that keep it compounding

1. **Isolate before you iterate.** Don't tune code against a 20,000-tick run. Get a fast repro first (Tier 0 unit test, synthetic room/strip, or a 300–1,500-tick snapshot window).
2. **When a macro check regresses, isolate the regression too.** If a fix passes its gym but hurts the active macro telescope (`board:v2` / `audit:3x3` / `audit:rungs`), don't blindly tweak constants and re-run it. Snapshot the tick where the regression starts, drill it, and add a fast repro for the side effect — or park the patch in `docs/attempts/` with the evidence.
3. **2-Strike Stop Rule.** If two grounded hypotheses fail to solve an issue (or keep regressing the macro gate), stop, save `git diff > docs/attempts/<name>.patch` with what was measured, and move on to the next high-leverage gap.
4. **Surface locks & continuous backfill.** Hold one active author worker per independent surface (`src/ops/stock.ts`, `src/ops/sites.ts`, `src/ops/ledger.ts`, `src/ops/traffic.ts`, `src/primitives.ts`, `src/sizing.ts`, `scripts/`) rather than stacking workers on the same file. Release a surface and backfill the freed slot immediately on merge or park (no wave barriers), and nudge any worker still running across 3+ intervening `master` merges to checkpoint or rebase onto fresh `master` so branches don't go stale silently.
5. **Live Rule.** Never run `npm run push-*` unless the owner explicitly asks for a live deploy.
6. **Per-worker git worktrees on shared VMs.** When `workspace: "share"` shares the repository checkout, isolate each author worker in `/home/antigravity/worktrees/<worker>` (`git worktree add -b <branch> /home/antigravity/worktrees/<worker> master && ln -s <repo>/node_modules /home/antigravity/worktrees/<worker>/node_modules`) so `master` stays clean and parallel builds never collide. The persistent `evaluator` likewise keeps its own detached worktree at `/home/antigravity/worktrees/eval` (with symlinked `node_modules`) so its `build:ops` and sim runs stay isolated from `master` and author worktrees.
7. **Full `test/world` sweep via tiered LPT runner.** Use `npm run test:world:fast` for quick worker/PR checks and run full `npm run test:world` / `npm run test:world:heavy` (`scripts/run-world-tests.js`, duration-weighted LPT) via `evaluator` before merging so cross-system guards (`ops-stock`, `ops-relay-link`, `ops-traffic-alcove`, `ops-filler`, `ops-spawn-throughput`, etc.) finish without contiguous-shard timeouts. Never run full `test/world` sweeps concurrently across workers on a 4-vCPU VM.
8. **Preserve recorded commit SHAs (`--no-ff`, never rebase).** Once a commit hash is recorded in `docs/CHAMPIONS.md` / `docs/champions.jsonl`, always integrate upstream updates with `git merge --no-ff origin/master` rather than `git pull --rebase`. Bootstrap fresh npm 12 VMs with `npm_config_allow_git=all npm ci --ignore-scripts --no-audit --no-fund`.

---

## 3. High-RCL Telescope: Rung-Warp + 5,000-Tick Steady-State Projection

Raw 20,000-tick runs stop scaling as a telescope once the early game is fast: `0 -> RCL5` requires `585,200` CP (reached by `t=17,000` in `audit:3x3`), while `RCL5 -> RCL8` requires **`15,795,000` CP** (`1.215M` at RCL5 + `3.645M` at RCL6 + `10.935M` at RCL7 — 27× early game), over 90% of which is repetitive steady-state grinding.

Instead of simulating millions of middle ticks, grade RCL 5–8 with the **Rung-Warp + Steady-State Projection** runner (`scripts/audit-rungs.js` / `npm run audit:rungs`) starting from `test/fixtures/3x3-t20000.json` (or `--from <path>`). Run rungs **sequentially per rung** (`--rung 5`, `--rung 6`, `--rung 7`, `--rung 8`, then `--merge`) so no single command hits a timeout under parallel CPU load: `--rung 5` always loads `test/fixtures/3x3-t20000.json` (unless `--from` is passed), writes `records/rungs-<sha>-rcl5.json`, warps into RCL6, and writes `records/rungs-<sha>-rcl6.json`; `--rung 6/7/8` load the current SHA's `records/rungs-<sha>-rcl{L}.json` first (falling back to committed `test/fixtures/3x3-rcl{L}.json` with a warning only if missing).

1. **Two windows per rung (`L = 5, 6, 7, 8`):**
   - **Transition window (`2,500–3,000` ticks after crossing into RCL `L`):** let the bot organically place and build RCL `L`'s structures (`sites.ts` extensions, terminal, 2nd/3rd spawn, links/relays) and turn over creep body sizes. Record actual transition CP, build, and ticks `T_trans_L`.
   - **Steady-state window (`5,000` ticks — never `1,500`):** most ops have `< 1,500` useful on-station TTL once spawn time and walk time are pre-spawned (`~1,280–1,460t`), and `CLAIM` reservers cycle every `~500–550t` (`600t` lifetime). Those mismatched lifetimes beat against each other in multi-thousand-tick spawn/haul replacement waves (alongside slow container/road decay drift). A `5,000`-tick window averages across ~3.5–4 work/haul generations and ~9–10 reserver cycles while staying well below the `1.215M` / `3.645M` / `10.935M` level-up bars.
2. **Anti-mirage sustainable rate & RCL8 rule:**
   Measure `harvest_ss`, `cp_ss`, `rot_ss`, `spawn_ss`, `repaired_ss`, and `bufDelta_ss` across the `5,000`-tick steady-state window.
   - **RCL 5–7:** `cp_sust = cp_ss + min(0, bufDelta_ss)`. Draining pre-existing `Storage` cannot inflate long-horizon projected `CP/t`, and `bufDelta_ss > 0` gets `0` credit because unburned storage is unfinished work.
   - **RCL 8 (`15 cp/t` upgrade cap):** `min(15, cp_ss) + max(0, bufDelta_ss)` (sustained `15 cp/t` cap plus net banked surplus `e/t`).
3. **Projection, organic warp & saved checkpoints:**
   - Project `T_proj_L = T_trans_L + 5000 + max(0, remCP_L) / cp_sust_L`.
   - Warp `controller.progress = CONTROLLER_LEVELS[L] - 100` so the next ticks cross organically into RCL `L+1` with the real built 3×3 estate intact.
   - Save per-run checkpoints to git-ignored `records/rungs-<sha>-rcl{5,6,7,8}.json` by default so `evaluator`'s worktree stays clean; committed `test/fixtures/3x3-rcl{5,6,7,8}.json` are only updated when `--update-fixtures` is explicitly passed. Pass `--from <path>` to start from an explicit snapshot.
   - Record **Effective RCL5→8 CP/t** (`15,795,000 / T_proj_5_to_8`), **Projected Ticks `0 -> RCL8`**, and per-rung **`RCL5/6/7/8 cp_sust`** in `docs/CHAMPIONS.md` / `docs/champions.jsonl` via `node scripts/profit-graph.js record-rungs records/rungs-<sha>.json "<short note>"` alongside `3x3-20k` and `decay-11w-12k`.
4. **Realistic CPU-priced RCL5–8 telescope (`3x3-v2`, `scripts/audit-v2.js`):**
   Applies the same rung-warp + steady-state projection on the realistic 14-source terrain world (`test/sim/world3x3v2.js`, walls/swamps/chokepoints + priced `intentCpu` at `P_cpu = 3.0` + minerals). Use `node scripts/audit-v2.js --board --rungs 5,6,7,8 --compare <base>` (~3 min on 4 cores for 4 rungs × 3 jittered draws × 3,500t) for variance-controlled per-merge checks, and `npm run audit:v2` + `node scripts/profit-graph.js record-v2 records/v2-<sha>.json "<short note>"` to record full organic `3x3-v2` milestones in `docs/CHAMPIONS.md`.
5. **When to add a building or an op kind:** only when a link or a gym shows the bot cannot do its task without it. Multi-room work no longer waits for single-room work (owner, 2026-12-28).

---

## 3b. Empire work: links first, then the long run

1. **Cut the behavior into links and test each alone.** Supporting another room is: it starts at all, the energy arrives as planned, the terminal loads, sends and unloads, and the fed room grows into what it gets. Each case in `test/sim/links.js` holds everything else fixed (the donor never runs dry, the child never fills, energy appears from nowhere) and asks one question: **does this link do its task?** Whether it pays is not this test's question.
2. **Add the missing link before fixing the code.** A behavior with no link of its own cannot be debugged in a 20,000-tick run.
3. **Then it should show in the long run.** A fixed link that does not move `board:gcl` means another link limits it, or one is missing. Find that one; do not tune.
4. **A short empire board can reward emptying the bank.** Net/t charges for energy taken from banks, but not for a burst that cannot last. Judge anything that moves stored energy on `npm run board:gcl -- --long`, and read Bank/t beside Net/t. This rule is the Coordinator's to enforce at every merge.
5. **Zoom in with `scripts/drill-gcl.js`.** `audit:gcl` saves a snapshot every 5,000 ticks. The drill starts from one and prints, for each room and window, what was mined, used, hauled in and lost. `--bot` runs another bundle from the same moment; `--save` freezes a later start.

---

## 4. Troubleshooting & creative experiment toolkit

When a result is confusing, a gym won't budge, or a macro check regresses, reach for these concrete moves instead of guessing and re-running 20k-tick sims:

1. **Pit 2–3 competing hypotheses against one discriminating experiment.**
   Don't try to confirm your first guess. Ask: *"What single fast experiment predicts X under Hypothesis A and Y under Hypothesis B?"* (e.g., if topping up extensions every tick jumps CP/t, it's filler lag; if it doesn't move, it's spawn time).
2. **Use FastSim as a wind tunnel (break realism).**
   - *Overdrive:* 1–20 sources on the rim, 500k bank, or multiple spawns to hit saturation cliffs in seconds.
   - *Oracle / counterfactual:* magic auto-refilling extensions, zero walk distance, frozen decay, or immortal creeps — the gap between the oracle world and the normal world measures the exact cost of a subsystem against its **physics ceiling**.
   - *Snapshot surgery:* load a frozen `3x3-t*.json`, mutate one thing (delete a pile, add a filler, remove a remote source), and run 500 ticks to see if the slump disappears.
   - *Adversarial geometry:* 1-tile choke corridors, cramped corners, or asymmetric two-spawn tug-of-wars.
3. **Read the plan before watching creeps (`plan(sim, room).ops`).**
   Separate *planner intent* from *runner execution*. Dump `sim.memoryData.opsPlans[room]` at the suspect tick: did the planner even ask for the op/body/site, or did it ask and the crew failed to carry it out?
4. **Trace the ledger backward along `Flow` edges.**
   Read promised vs. actual (`npm run record` or the `audit:3x3` run log). Work upstream: `upgrade/build` short → was `haul` short? → was `mine` short? → was `spawn` short on crew on station? Fix the first broken seam upstream, never a valve downstream.
5. **Freeze and drill the inflection tick.**
   Never guess from 20k-tick totals. For an empire run use `scripts/drill-gcl.js` (§3b). Find the first window where CP/t flattens or rot jumps, freeze right before it (`node scripts/snapshot-3x3.js <tick>`), and run `node scripts/drill-3x3.js --from <T> --to <T+500>` to see tick-by-tick who died, who spawned, and where energy went.
6. **Ablate by pinning dependencies.**
   When several things look broken at once, pin everything *except* the mechanism under test: top up extensions every tick (like `ops-teller.test.ts`), freeze decay + keep a finished estate (`keepSites` in `test/sim/gymStrip.js`), or pre-seed a 5,000e pile. If pinning X makes the symptom vanish, X is the real culprit.
7. **Sweep one axis to locate the cliff (`BODIES=1`).**
   If a bug only appears under load or at certain distances/RCLs, run a quick 1D strip or 2D matrix with `test/sim/gymStrip.js` (`runGymStrip` + `printTable` / `printMatrix`) — e.g. `1..20` edge sources or `sources × distance` — and inspect the exact adjacent pair where the curve bends, with `BODIES=1` to catch body-sizing or headcount shifts.
8. **Check for measurement & simulator mirages before blaming the bot.**
   - *Stale bundle:* `npm run build` does **not** update `dist/ops-main.js`; use `npm run build:ops:fast` (~25ms, `esbuild` only) for tight inner-loop FastSim runs and `npm run typecheck` + `npm run lint` (or `npm run build:ops`) for the Stage 1 gate.
   - *Metric mirage:* Check `upgraded`, `built`, `harvested`, `pileDecay`, and `unmined regen` separately (e.g. un-repaired containers decaying and being rebuilt inflated `built` in `45f09a5`).
   - *Single-draw noise:* One 3×3 draw swings ±20–30%; don't chase small macro deltas without a deterministic gym proving the mechanism.
   - *Sim fidelity:* If physics look impossible, suspect `FastSim` and check `test/world/fastsim-physics.test.ts` or `scripts/probe-fidelity.js` (a FastSim cross-room pathfinding bug distorted several early remote-container races).
9. **Split bundled changes.**
   If a multi-part change regresses (like `D2` bundling home, remote, bank, and controller containers), isolate each sub-claim on its own so a flaw in one part doesn't mask a win in another.

---

## 5. Compact board handoffs

Keep board posts short, concrete, and evidence-backed:

- **Finding / Handoff (Coordinator, Evaluator, or Mad Scientist → Worker):**
  `ISSUE <id> | SURFACE: <file/area> | SNAPSHOT/CMD: <fixture or command> | SYMPTOM: <exact ledger gap / cliff / tick>`
- **Isolated Repro:**
  `REPRO <id> | HYPOTHESES: <A vs B> | CMD: <fast command> | RED: <exact failing claim + key diagnostics>`
- **Fix Ready:**
  `FIX <id> | BRANCH: <branch> | CAUSE: <1 sentence> | CHECKS: <gym before->after, test:fast, test:world:fast>`
- **Eval Scorecard (Evaluator → Coordinator):**
  `EVAL <id> | SHA: <sha> | TESTS: <unit+world> [| V2-BOARD: R5/6/7/8 NetVal <v5>/<v6>/<v7>/<v8> (<deltas>, draws up) | records/v2-board-steady-<sha>.json] [| GCL-BOARD: open/rcl8/multi Net/t <a>/<b>/<c> (<deltas>, draws up, Bank/t <x>/<y>/<z>, long yes/no) | records/gcl-board-<sha>.json] [| V2: net200k=<m>M R5-7=<nv>/t iCPU=<c>/t | records/v2-<sha>.json] [| 3x3: <cp+b> (<delta>, rot <r>/t) | DIFF: <first divergence or none> | LOG: records/3x3-<sha>.jsonl] [| RUNGS: eff=<e> (5/6/7/8: <s5>/<s6>/<s7>/<s8>, rot <r>/t) | records/rungs-<sha>.json]`
- **Landed / Parked:**
  `LANDED <id> (<hash>)` or `PARKED <id> (docs/attempts/<name>.patch) | MACRO CHECK: <delta> | NEXT: <new signal>`

---

## 6. `/swarm` kickoff prompt

The prompt only says who is in charge and where the rules are. Scope, leads and telescopes belong in `## Active Track` (`test/backlog/README.md`), and the way of working in this file. Do not copy either into the prompt: the copies go stale.

> You are the Orchestrator of a long-running improvement swarm for DarkPhoenix (`src/ops`), and the **sole writer to `master`**.
>
> Goal: fewer ticks until every room of the 2x2 is level 8.
>
> Read `CLAUDE.md`, `docs/EMPIRE.md` (the score), `## Active Track` in `test/backlog/README.md` (the leads and how a change is judged) and `docs/SWARM.md` (roles, merge gate, guardrails). Skim `docs/CHAMPIONS.md` and `docs/EXPERIMENTS.md`, so nobody repeats a failed idea. If the files disagree, the score comes first, then the active track.
>
> Work like this:
> 1. Start the persistent `evaluator` and have it make the baselines on `master`, the race included.
> 2. Read the race: which leg takes the most ticks, and what limits it there? Prefer leads that shorten it. Give each worker one claim: "change X makes leg Y faster because Z". Put 2-3 workers on the top leads that do not share a file. If they all do, use the spare slots to investigate and build missing links.
> 3. Every worker first isolates its problem in the smallest fast test: does this one part do its task? Then it fixes it. Long runs find problems and confirm gains; nobody tunes against them.
> 4. Merge one green branch at a time, then have the `evaluator` check that the gain shows on the track's board. If it does not, find out why before stacking more on top. Revert and park what makes it worse.
> 5. Log every merged or parked attempt in `docs/EXPERIMENTS.md`, and keep the active track's leads and readings current.
> 6. Never leave a worker idle. The moment one finishes, start one on the next lead; if every file is taken, give it something to investigate or a missing link to build.
> 7. Race after about five merges, or one large one. If it is a new champion, record it, commit, and push `master` to origin right away. No need to ask.
>
> Two failed attempts on one idea: park it with its evidence and move on. Never run `npm run push-*`: that is the live game. Ask the owner before starting a lead marked "owner first", or changing the score, the world or the fast-forward.

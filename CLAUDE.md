# DarkPhoenix — agent playbook (ops line)

This branch is the **ops bot only**. `src/ops` is the whole bot; everything
older was removed in one cut. The pre-cut tree (v1, the v2 spine, the grid,
the lab, the fiscal archive, every spec) is commit `b137c63`: look there with
`git show b137c63:<path>`, never re-add it to this branch. In a shallow clone
fetch it first: `git fetch origin b137c633221d225d690de1060d5921fd97de5642`.

REBOOT.md (at `b137c63:docs/REBOOT.md`) is the constitution — the why, the
architecture bet, the milestone ladder. OPS_VISION.md (at `b137c63:docs/OPS_VISION.md`)
is the ops design. When a formula a past version hardened is needed, port it
from `b137c63` (or v1's `src/economy/primitives.ts`, on branch
`claude/income-statement-budget-feedback-pt0iil`) and pin it with a test
named for its lesson; the lesson's story lands in REBOOT.md's ledger, never in
src (owner 2026-08-24, queue ruling A6: no-comments style — code clear enough
to need none; a lesson lives once). Never re-derive from memory what a past
version already paid to verify.

`master` is this ops line. v1 is not on it. The ops bot is live since
2026-12-24; see the live rule under Workflow.

## The law (structural, not checklist)

The text below was written for the removed v2 spine (`src/world.ts`,
`src/corps/`, `src/plan.ts`). Its intent carries over to the ops line: the
one `Game.*` reader is `src/ops/nodes.ts`, and the ops loop in
`src/ops/main.ts` is the only place decisions and verbs meet.

1. **One snapshot.** `src/world.ts` is the only module that reads `Game.*`
   or raw `Memory`. Planner and executors read only the `World` value. A
   second lens on the same fact is the v1 disease — don't write one.
2. **The plan is the only state — and the plan IS the corps.** One
   representation per thing (owner 2026-08-18): a corp instance is a
   plain data record in the plan (`Plan = { corps: Corp[] }`), never an
   object with a lifecycle; demand = target − (live + in-spawn), computed
   in one place. No mirror objects, no derived caches in Memory. A global
   reset must be a non-event.
3. **Every game verb has one owner** (owner 2026-08-18: "harvest corp
   harvests, spawn corp spawns"). A verb with one corporate user lives in
   that corp kind's vertical (`corps/<kind>.ts` — pricing, runner, and
   the codebase's only call site); universal verbs (move/transfer/
   withdraw/pickup) live in the one shared desk. Every chokepoint stamps
   through one counter (intents + same-tick clobber), lint-enforced.
   Rows never gain methods; an economic decision inside a runner belongs
   in the planner. REBOOT.md "The planning concept" holds the full
   shaped design.
4. **Fidelity line from tick one:** the plan prints expected e/t next to
   measured actual. A gap is a P0 at the seam — never valve around it.
5. **Sizing is solved once** (owner 2026-08-18). Bodies are derived by ONE
   pure module that every job kind calls; a second sizing site anywhere is
   the v1 thrash coming back. Its unit suite is the exhaustive one.
6. **Size budget:** the original ~3k-line v2 budget is stale (`src/**/*.ts`
   is now ~15.2k lines, counted 2026-12-28). Keep growing the planner's
   vocabulary, not new mechanisms. A change that needs a trap-list entry to be
   safe is the wrong change.
7. **Tests assert outcomes WITH an economic oracle** — survival alone is
   the v1 failure (wrong bodies don't fail, they waste). Milestone cells
   also assert: no body exceeding what the sizing module derives for its
   job (recomputed in the test), and plan-vs-actual inside a band pinned
   from a multi-draw baseline. Never pin internal shapes.

Carried doctrine (see REBOOT.md "what was never the problem"): production
over consumption; the tender heartbeat is an axiom; the sink ladder moves
only as a list; measured-not-vibes (±20-30% single-draw variance is real —
multi-draw any tempo claim); value-per-intent is the north star.

## The op contract (owner 2026-12-24)

`src/ops` is the active bot. A job type exists only if it provides **score,
run and measure** (`src/ops/contract.ts`, bound in `src/ops/kinds.ts`). Ops
are built only by `makeOp`, so none exists without its score; one generic
loop runs them and one ledger (`src/ops/ledger.ts`) compares planned with
actual. Add a kind by filling the table, never by a new path in the loop.
The types come first, even when that breaks current behavior. Placement
belongs to the build op (owner 2026-12-24): a strategy in `src/ops/sites.ts`
offers a tile only with its `cost` and claimed `gainEt`, the shortest payback
wins, and the op places and builds it. Remote-room paving stays.

A score promises `Flow`s (good, place, rate) and a run reports `Amount`s of the
same goods (`src/ops/flow.ts`, `Yields` in the contract); a downstream op takes
the upstream `Flow` as its `supply`, and every creep op takes its `Crew` from a
spawn op (`makeCrewedOp`). `npm run record` keeps promised against
given per commit in `records/`; `node scripts/record.js --diff a b` compares.

The bot does not tune itself from variance (owner 2026-12-24, for now). The
data is harvested for an agent to reason against, prototype a change, and race
it against the champion; a winner becomes the new live bot.

## The score (owner 2026-12-28)

Long-horizon trend checkpoint: ticks until every room of a 2x2 is level 8, from one spawn (`npm run race:rcl8`; lower is better, 3x3 later). **Do not use long sims to score individual changes** — they are periodic data points to track how the bot evolves over time (and scoring methods can be added or changed anytime). Individual changes are verified with pure tests (`npm run test:fast`) and fast, targeted gyms (`docs/EMPIRE.md`, `test/backlog/README.md`). If a batch of gym-verified improvements makes a long checkpoint worse, re-evaluate, isolate the interaction, or clean up.

## Workflow

- **ALWAYS rebuild the right bundle before running tests/scripts:**
  - `npm run build:ops` (`tsc --noEmit` + `esbuild` → `dist/ops-main.js`) or
    `npm run build:ops:fast` (~25ms `esbuild`-only inner loop) before FastSim
    CLI scripts and scenario runs.
  - `npm run build` (`webpack` → `dist/main.js`) before mockup/integration
    runs — it does **not** update `dist/ops-main.js`.
- **Fresh clone/sandbox: `npm run setup:test-env` first**, then
  `npm run probe:mockup` (30s). If bots produce zero console output and
  cells time out, the driver's `runtime.bundle.js` is missing — a broken
  ENVIRONMENT, not a broken bot (the script's header documents it).
- **`@screeps/engine` is pinned to 4.3.4** (package.json `overrides`): on
  4.4.3 nothing spawns in the mockup. Install with `npm ci` so the committed
  lockfile holds every version.
- **Watching a sim** (experimental, opt-in): `node scripts/watch.js <scenario | test <name> | gym <name>> --no-open`
  records a replay into `replays/` (`test/sim/recorder.js`). Tests and gyms never record on their own; record only
  when someone wants to look.
- Gate: `npm run test-unit` + `npm run test-integration` (harness
  self-tests + the v2 milestone tests).
- **Milestones are owner-gated** (REBOOT.md working agreement): acceptance
  criteria are agreed with the owner BEFORE code is written toward them.
  Rulings recorded in REBOOT.md are the record; don't act on inferred ones.
- **Where we are:** the ops bot is the only bot on this branch. The v2
  spine and its port-anatomy arc (REBOOT.md Addenda 4–6) are in `b137c63`
  only. Next is the owner's ruling session over REBOOT.md **"The backlog
  and the ruling queue"**.
- Write the failing test first; acceptance criteria live in tests only.
- `test/mocha.opts` has `--bail`: a red run shows only the FIRST failure.
- **The live rule: run `push-*` only when the owner asks for that push.** The
  owner put the ops bot live on 2026-12-24 (`4487549`), into the existing room
  E7S17 (shard0) rather than by M7's respawn. The owner respawned on
  2026-12-25, so the live room is now W8S26 (shard0); `179685c` was pushed
  there the same day. The live code is the Screeps branch `main`; the old bot
  is still on the Screeps branch `master`. `capture:rooms` reads the live map
  and is safe.
- **How to push live:** `npm run push-live` (README.md, "Push to live", has the
  steps, the dry run and the rollback). Not `push-main` in a cloud session: it
  cannot get through the proxy.

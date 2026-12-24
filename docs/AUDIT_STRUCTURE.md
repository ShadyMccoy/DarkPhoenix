# Structure audit (2026-12-24)

The yardstick: **the planner scores operations → the plan is a chain of
operations → runners execute it → actuals are recorded against the original
score → the variance drives the next change.**

Read from the source; nothing was run. Line numbers are as of `2f86c0b`.

## Status

The op contract is in place (`contract.ts`, `kinds.ts`, `flow.ts`,
`ledger.ts`), spawning is an op, and `npm run record` keeps local history.
That closes 1.1 to 1.5 and 1.7, both bugs in section 4, and the reassignment
rows of section 2.

The build op now owns placement: every strategy in `sites.ts` states cost and
gain, and the best payback is built, in remote rooms too.

Accepted (owner 2026-12-24): variance is read by an agent, not fed back in the
bot (1.6).

Still open: `nextSpawnOrder`, hand-written bodies, `Game.*` in the planner, and
lines A and B. The text below describes the code before the change.

## 0. There are three bots

| Line | Files | Runs in game? | Score | Plan | Actuals vs score |
|---|---|---|---|---|---|
| A | `src/main.ts`, `plan.ts`, `execute.ts`, `ledger.ts`, `world.ts` | Yes: `npm run build`, `deploy` | no per-operation score | one job kind | one colony-wide ratio |
| B | `src/engine/`, `src/corps/` | No: lab and unit tests only | yes (market) | yes | none, no runners |
| C | `src/ops/` | Only via `build:ops` and scripts/tests | yes | yes | yes, partial |

Only C has the whole loop. A is what ships. No single bot has both the good
planner and the loop. `CLAUDE.md` and `REBOOT.md` do not mention C.
`src/` is about 9,000 lines against a budget of about 3,000.

**C is the active line.** All recent work is in `src/ops`, and it is on
`master`. A and B have not changed since 2026-12-22. `CLAUDE.md` is out of date
on this. The rest of this audit is about C.

Recent fixes were mostly found with outside repro scripts and pile maps, not the
in-game variance report. That report is the part to repair.

## 1. The loop is broken (measurement)

1. **Unstaffed operations vanish.** An op with no creeps has no actuals and is
   skipped (`ops/main.ts:394`). The biggest possible miss prints nothing.
2. **The target shrinks to fit.** Predicted rate is `per body × live bodies`
   (`ops/ops.ts:1346-1357`). Half-staffed and working well reads 1.0x.
3. **The score compared is not the original.** The plan is rebuilt every 25
   ticks, the window is 100. Up to four plans' actuals are judged against the
   last one. Ops dropped mid-window are never reported.
4. **Cost is never checked.** `OpPrediction` has no energy cost and no net
   value. Spawning has no actual at all. So "was this chain worth its bodies?"
   cannot be answered.
5. **Plan totals are never checked.** `expectedCpEt`, `expectedMinedEt` and
   `expectedSpawnLoad` are printed, never compared with controller progress,
   energy mined or spawn busy time.
6. **Nothing feeds back.** Variance goes to `console.log`, then the window is
   erased (`ops/main.ts:414`). No history, nothing the planner reads.
7. **Output can count energy that did not arrive.** A hauler's refill at the
   pickup end and a drop on the ground both count as delivered
   (`ops/ops.ts:520-535`, `623-640`).
8. **Some ops have no score.** Construction site placement, traffic moves and
   the orphan `work` creeps are not planned operations.

## 2. Decisions made outside the planner

| Where | Decision |
|---|---|
| `ops/main.ts:181-236` | Reassigns idle creeps with its own job ranking |
| `ops/main.ts:238-254` | Moves upgraders to building |
| `ops/main.ts:267-278` | Runs a `work` op that is not in the plan |
| `ops/main.ts:272, 321` | RCL1: hides refill targets from the runner |
| `ops/main.ts:104-115` | Picks the bank tile and whether a filler is live |
| `ops/planner.ts:1411-1607` | `nextSpawnOrder`: a second planner that re-ranks the plan with its own rules |
| `ops/ops.ts` `runHauling` | Chooses refill, link, store or ground per tick |
| `ops/ops.ts` `runLink` | Chooses when to fire |

`nextSpawnOrder` also reads meaning from priority numbers (`200` = controller
haul, `500` = first miner), so changing a priority changes behaviour elsewhere.

## 3. Decisions made without a score

- Construction order is a fixed ladder: extensions, bank, containers, links,
  storage, roads (`ops/planner.ts:1058-1258`). No return on capital is compared.
- Bodies are written by hand at `ops/planner.ts:127, 414-416, 482, 770-775,
  1267-1283, 1354`. The law says one sizing module.
- Early exits for RCL1 and survival skip the chain competition
  (`ops/planner.ts:112-208`).
- Rejected alternatives are not recorded, so you cannot see why a chain won.

## 4. Bugs that follow from the structure

Found by reading; none reproduced in a run.

1. **Relay rewrite after scoring** (`ops/planner.ts:722-728`). A haul is
   retargeted to a relay link but keeps the fleet size, rate and travel time
   scored for the full trip.
2. **Relayed energy counts as zero inflow.** Those hauls no longer point at
   spawn or controller, and the relay link looks for a `mine:<relay>` creep that
   cannot exist (`ops/planner.ts:856-869`, `1518-1530`). This can starve
   upgraders.

## 5. Other law breaks

- **One world reader:** `Game.*` is also read in `ops/planner.ts` (698, 1110,
  1182, 1228), `ops/ops.ts` and `ops/main.ts`. The planner is not pure.
- **One verb, one owner:** `transfer`, `withdraw`, `pickup` and `moveTo` are
  called across many runners, with no shared counter.
- **Tests:** no test calls `planRoom` or `reconcileOp` directly, and the
  integration gate builds line A.

## 6. Suggested order

1. Retire lines A and B, and update `CLAUDE.md` to name `src/ops`.
2. Make the ledger honest (1.1 to 1.5): freeze each op's score when it is
   issued, keep it until the window closes, report planned against staffed
   against delivered, and add cost.
3. Fix the two relay bugs, with a failing test first.
4. Move section 2 into the planner, so the plan states assignments and spawn
   order and runners only obey.
5. Then iterate on the largest variance.

Step 2 comes before the refactor on purpose: it is how you tell whether the
refactor made things worse.

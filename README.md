# DarkPhoenix — Screeps AI (ops line)

The ops bot: `src/ops` is the whole bot. A job type exists only if it provides
score, run and measure; one loop runs them and one ledger compares what was
promised with what happened.

- **[CLAUDE.md](CLAUDE.md)** — the working playbook.
- **REBOOT.md** (at `b137c63:docs/REBOOT.md`) — the constitution: why, the architecture
  bet, the milestone ladder.
- **OPS_VISION.md** (at `b137c63:docs/OPS_VISION.md`) — the nodes-and-ops design.

Everything older (v1, the v2 spine, the grid, the lab, the fiscal archive, the
specs) was removed in one cut. It is all in commit `b137c63`
(`git show b137c63:<path>`). v1's code survives on older branches,
such as `claude/income-statement-budget-feedback-pt0iil`.

## Quickstart

```bash
npm ci                   # exactly the locked versions
npm run typecheck        # tsc on src/
npm run build            # webpack → dist/main.js (the ops bot)
npm run build:ops        # esbuild → dist/ops-main.js (what record.js races)
npm run test:fast        # feature-branch gate: pure tier + fast sweep (seconds)
npm run test:central     # handcrafted worlds (test/world), run centrally, ~100s
npm run setup:test-env   # fresh sandbox: the mockup's native/webpack artifacts
npm run probe:mockup     # 30s: prove the mockup executes bot scripts
npm run rank:rooms       # 40s, reads the live map: what each room near ours would earn as a level 8 base
npm run test-integration # build + mockup milestones
node scripts/real-rooms.js # 20s: dist/ops-main.js from a cold start in four captured real rooms
```

## Watch a sim

Experimental. Recording happens only through this command; ordinary test and gym runs do not record.

`npm run watch` lists the ready-made scenarios and opens the page of replays. `npm run watch coldstart` runs one,
records it and opens it in the browser. Any gym or world test can be watched as well:

```
node scripts/watch.js test ops-two-rooms
node scripts/watch.js gym links -- --case carry-1
node scripts/watch.js coldstart --bot other-bundle.js --name coldstart-other
```

Click a creep to follow it, scroll to zoom. Red marks under the timeline are bot errors. The options are at the top of
`scripts/watch.js`; replays are single files in `replays/` (not in git), and a run replaces the last one of its name.

## Layout

| Path | What |
|---|---|
| `src/ops/` | the bot |
| `src/sizing.ts`, `src/primitives.ts` | the one sizing module and the economic formulas it uses |
| `test/unit/` | fast tier: pure formulas, layout, and the scenario sweep (`test:fast`) |
| `test/world/` | handcrafted FastSim worlds (`test:central`, run by the central runner, not per branch) |
| `test/integration/` | mockup harness and milestone tests (runs `dist/main.js`) |
| `test/sim/` | FastSim, the in-process driver the ops units use |
| `test/fixtures/` | captured real rooms (`real-rooms/`) and the simple-mining layout |
| `scripts/` | `record.js` (promised vs given), `audit-3x3.js` (20k-tick CP and energy audit), `gym-stock.js` (1x10 strips: what banked energy becomes), `gym-invaders.js` (what each kind of NPC raid costs, 1 min), `gym-towers.js` (which way of aiming towers clears a raid soonest, half a minute), `gym-orphans.js` (does every creep still have work when the plan changes, 10 seconds), `opening.js` (cold start in the captured rooms, per spawn placement), `opening-bound.js` (the ceiling for that start), `spawn-spots.js` (where to put the first spawn), `live-copy.js` (copies the live world, read-only) and `bench-cpu.js` (ms per tick on that copy, from a restart on), mockup probe and setup, `capture-rooms.ts` |
| `docs/` | empty; the constitution and the ops design are at `b137c63:docs/` |

## The live rule

The ops bot is live since 2026-12-24, and in room W8S26 on shard0 since the
respawn of 2026-12-25 (before that, E7S17). Run `push-*` only when the owner
asks for that push. The live code is the Screeps branch `main`; the Screeps
branch `master` holds the old bot.

## Push to live

Needs `SCREEPS_TOKEN` in the environment. From a fresh clone, about a minute:

```bash
npm ci --ignore-scripts      # 6s; the full npm ci compiles the mockup for 2+ minutes
npm run test:fast            # 17s
npm run push-live -- --dry   # 3s: builds, says whether live differs, uploads nothing
npm run push-live            # 40s: uploads, reads the code back, checks the bot ticks
```

- `push-live` uploads the commit you are on, and refuses if anything is
  uncommitted. For the latest bot, be on an up-to-date `master` first.
- The full gate (`npm run test-integration`) needs the full `npm ci`.
- `ticking: W8S26` at the end means the bot ran on the server after the push. It
  says nothing about how well it plays.
- `push-main` uploads the same build, but fails in a Claude cloud session: its
  old axios cannot use the proxy there. It also needs a `screeps.json`.

To roll back, put the last good source on top and push that:

```bash
git checkout <good commit> -- src
git commit -m "roll back src to <good commit>"
npm run push-live
```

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
npm run test-integration # build + mockup milestones
node scripts/real-rooms.js # 20s: dist/ops-main.js from a cold start in four captured real rooms
```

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
| `scripts/` | `record.js` (promised vs given), `audit-3x3.js` (20k-tick CP and energy audit), `gym-stock.js` (1x10 strips: what banked energy becomes), mockup probe and setup, `capture-rooms.ts` |
| `docs/` | empty; the constitution and the ops design are at `b137c63:docs/` |

## The live rule

The ops bot is live since 2026-12-24, and in room W8S26 on shard0 since the
respawn of 2026-12-25 (before that, E7S17). Run `push-*` only when the owner asks for that push. The live code is the Screeps branch
`main`; to roll back, make the Screeps branch `master` (the old bot) active.

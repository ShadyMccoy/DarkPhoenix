# Swarm Experiment Journal

Append-only record across swarm waves so later waves don't repeat falsified hypotheses. Check this file (and `docs/DECAY_ATTEMPTS.md`) before starting a new experiment on the same surface.

| Date | Id | Surface | Hypothesis / Change | Gym signal | Macro check | Verdict |
|---|---|---|---|---|---|---|
| 2026-12-24 | D1 | `src/ops/planner.ts` | Cap controller haul by staffed burn rate + count existing pile as supply | Controller pile bounded in micro-world | 11w CP+B +14.3%, rot -16% | **Merged** (`64d794d`) |
| 2026-12-24 | B05/B06 | `src/ops/planner.ts` | While a spawn-supplied site stands, upgraders/bridges wait for banked energy | First ext 780 -> 502t in opening gym | S01/L01 unchanged, O01 -1.2% | **Merged** (`69f86a6`) |
| 2026-12-24 | B07 | `src/ops/ops.ts`, `planner.ts` | Hauler goes where energy waits; heartbeat requires mined source | W3N5 stall repro green | Clean | **Merged** (`a625f46`) |
| 2026-12-24 | B08 | `src/ops/planner.ts` | Round living upgrader WORK to nearest body; price build draw at living crew | Opening t1500 CP 3202 -> 4766 | S21 red -> green | **Merged** (`930c563`) |
| 2026-12-24 | O04–O07 | `src/ops/ledger.ts` | Promise crew ops at crew on station; cover guard + supply-capped bridge | Opening & cover gyms green | Clean | **Merged** (`d71acf1`, `cdaaf17`) |
| 2026-12-25 | Stock | `src/ops/stock.ts` | Treat banked energy as a flow spent within one creep life | 1×10 stock strip: 5/8 upgrade rooms >=80% spent (`K01–K03` remain) | Clean | **Merged** (`fb6a674`) |
| 2026-12-24 | D2 | `src/ops/sites.ts` | Decay-priced containers (home + remote + bank + ctrl bundled) | Not isolated; home-only untested | 11w -23% (remote drag) | **Parked** (`docs/attempts/d2.patch`) |
| 2026-12-24 | D3 | `src/ops/planner.ts` | Count spawn pile as supply (living haulers still kept delivering) | Spawn pile still grew | 11w -0.7%, rot +3% | **Parked** (`docs/attempts/d3.patch`) |
| 2026-12-24 | D4 | `src/ops/ops.ts` | Hauler skips loading if TTL < trip (builders were larger tombstone source) | Hauler tombstones -67% | 11w -1% CP+B | **Parked** (`docs/attempts/d4.patch`) |
| 2026-12-25 | S2 | `src/ops/sites.ts`, `ops.ts` | Remote containers built & repaired by 7W1C1M miner | Not isolated in micro-gym | 30k 3×3 -5% CP+B, -24% rot | **Parked** (`docs/attempts/remote-container-2.patch`) |
| 2026-12-25 | D2-home | `src/ops/sites.ts`, `src/primitives.ts` | Home-only decay-priced source containers (split from D2) | 10-room strip: `1src-open` CP+B -17.2% (ext5 +1555t), `2src-open` rot +14% (jumps bank), `rcl4-pile4k` rot -11% once bank/ctrl/550e exist | Not run (parked in Tier 1) | **Parked** (`docs/attempts/d2-home.patch`) |
| 2026-12-25 | K02/K03 | `src/ops/planner.ts`, `nodes.ts`, `stock.ts`, `test/sim/strip.js` | Drop `ctrlDist>=4` bridge gate; partition overlapping spawn/ctrl store radii (`nearer`); let K03 link site build | K02 53%->85% (25.3->44.2 cp/t, 46->16 creeps); K03 75%->84%; K01 1-spawn ceiling ~70% | 3x3-20k 658,164 (+0.0, 0 diverged windows) | **Merged** (`5be3560`) |
| 2026-12-25 | Filler-idle | `src/sizing.ts`, `src/ops/planner.ts`, `kinds.ts`, `ops.ts` | Physics-derived `fillerCount` (1->2-4), stateless sac deconfliction, `blocksVital` `<1` guard, hauler-to-fill guard | F01-F10 drain strip: sac `idLow` 13-59%->3-10%; 2sp/3sp fill/t 38-49->74-123 e/t | 3x3-20k 658,164->668,253 (+10,089, +1.5%); avgBusy 78.1%->82.7% | **Merged** (`b8c2574`) |
| 2026-12-25 | B09 | `src/ops/sites.ts`, `placement.ts`, `ops.ts` | Restrict `relayLegs` to cross-room hauls; align relay exclusion radii with `findLink`; skip obstacle structures/sites in `runSourceMining` | `rcl7:3src-haul` CP 34.1%->67.4% (steady 30.8%->70.3%, unmined 33.2%->0.0%); 13w agg CP 67.9%->76.2% | 3x3-20k 668,253 (+0.0, 0 diverged windows) | **Merged** (`a9871e9`) |

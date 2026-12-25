# Decay work log

The orchestrator's record. Prompts live in DECAY_PROMPTS.md. Score with
`node scripts/decay-board.js run <out.json> <bot.js>` then `diff` (~2 min, deterministic).

## Baseline (master 5072882, after the remote-source change)

Productive 1,404,873. Pile decay 766,272. No bot errors.

| world | productive | pile decay |
|---|---|---|
| grid-a | 311,592 | 237,902 |
| grid-b | 299,957 | 299,973 |
| grid-c | 274,830 | 173,487 |
| rcl2–5 (8 worlds) | 59–70k each | 4.7–11k each |

Previous (b41187f): productive 948,849, decay 1,019,327. The gain is all 3×3.

Gate: fast 52/52. Central 125 pass, 3 fail before any change
(`ops spawn throughput` rows 8, 9, 10).

Other sessions also push to master, and `test/backlog/README.md` holds their
claims (B01–B04, Q01–Q05). Check it before opening a gym.

## Races (11 worlds x 3 jittered draws)

| master | candidate | productive | pile decay |
|---|---|---|---|
| 35567ae | D1 | 1,381,303 > 1,579,295 | 800,729 > 676,134 |
| 35567ae | D2 | 1,381,303 > 1,302,816 | 800,729 > 863,524 |
| aecbf14 | D3 | 1,579,295 > 1,567,896 | 676,134 > 698,542 |
| 4487549 | G1 | 1,588,185 > 1,595,328 | 680,094 > 666,254 |
| 4487549 | D2 A, remote containers only (`6f4bf55`) | 1,588,185 > 1,219,223 | 680,094 > 1,043,435 |
| 4487549 | D2 A+B (`b6a52f5`) | 1,588,185 > 1,229,367 | 680,094 > 1,015,682 |
| 26116a6 | remote containers + cross-room build fix (`3167e2e`) | 1,595,328 > 1,369,516 | 666,254 > 875,132 |
| 26116a6 | cross-room build fix alone | 1,595,328 > 1,592,379 | 666,254 > 652,830 |

Salvage (`9f0c5d4`, a cleanup crew for source piles) against 132a5e0, sums over draws, not means:

| variant | draws | productive | pile decay |
|---|---|---|---|
| A: pile over 1,000 and twice the body cost, hub hungry | 9 of 3x3 | +0.8% (5 of 9 up) | -1.5% |
| A | 24 single rooms | +0.1% (23 unchanged) | -1.2% |
| B: as A, but hired after the sinks | 9 of 3x3 | +0.3% | 0.0% |
| C: pile over 500 and the body cost | 9 of 3x3 | -2.7% | +1.7% |
| D: as C, hub hungry or not | 9 of 3x3 | -5.8% | +12.5% |

## Retrospective: b41187f to 4487549

Cumulative CP+B (upgraded + built) per world, mean of three draws.

| tick | 3x3 before | 3x3 now |
|---|---|---|
| 3,000 | 51,780 | 56,616 |
| 6,000 | 94,913 | 151,304 |
| 9,000 | 122,032 | 239,427 |
| 12,000 | 140,645 | 351,696 |

Single rooms (RCL2-5, 6,000 ticks) are flat, within about 2% at every checkpoint.
All 11 worlds: about 956k before, 1,381k after other sessions' remote-source and
structure-limit work, 1,579k with D1, 1,588k with their backlog fixes.

## Gyms (targeted micro-behaviours)

| id | what | state |
|---|---|---|
| D1 | controller pile: deliveries exceed burn | **merged** `64d794d`: productive +14.3%, decay -16% |
| D2 | source and bank containers priced from decay | not merged; offering remote-source containers alone loses 23% in 3x3, cause unknown |
| D4 | haulers die of old age carrying | not merged: -1% productive, tombstone energy falls but buys nothing |
| D3 | spawn-side pile | `gym/d3` not merged: productive -0.7%, decay +3% |
| D6 | salvage op: haul energy already on the ground, no miner | `9f0c5d4` prototype, neutral; 62% of 3x3 decay is in piles under 500, too small to send a crew for |
| D5 | stall: mining goes on, productive flat | queued, needs a saved world |
| G1 | 3x3 leaves a quarter of source regen unmined | **merged** `b733283` (owner): +0.4% productive, decay -2% |
| G2 | spawn throughput rows 8–10 fail on master | to triage |
| G3 | `drop:upgrade @ home:ctrl` 128k in grid-a: the label is "creep adjacent at birth", so it may be D1's pile | to triage |
| S1 | FastSim `PathFinder` searches one room, so a direct cross-room `moveTo` fails with no error (`test/sim/fastDriver.js`); the real engine does not | open; skews any remote-room result |
| S2 | remote containers: the stuck builder explained only a little of the loss (-23% to -21% in 3x3); one site slot held by a 5,000 build is the next suspect | open |

## Backlog gyms (`test/backlog`, second orchestrator, one agent at a time)

| id | what | state |
|---|---|---|
| B01 | plan asks for a structure the level does not allow | agent |
| Q01–Q05 | spawn-queue picks (pure) | queued |
| O02 | no extension stands in the first 2000 ticks | queued |

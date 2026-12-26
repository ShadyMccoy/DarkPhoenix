# Job lock: spike result and design questions

Status: the first version (source lock) is in `src/ops/planner.ts` (`keepCrews`), 2026-12-26.
The spike it came from is `docs/attempts/job-lock.patch`; the design below is not agreed yet.

## What is in the code

**A crew keeps its source until it dies; the plan decides where the energy goes.** The lock
opens when the source is gone, when a hauler's source has no miner and no energy, or when
the room is in recovery. Tests: `test/world/ops-job-lock.test.ts`, `test/unit/ops-haul-supply.test.ts`.

| Check | Master | Source lock |
|---|---:|---:|
| 20,000 ticks from a cold start, mean of 3 | 993,649 | 1,070,508 (+7.7%) |
| RCL5, points per tick, mean of 5 | 66.7 | 65.1 (noise: 60.7 - 68.9) |
| RCL6, points per tick, mean of 5 | 52.8 | 54.7 |
| RCL8, 12 sources, 3 spawns: mined per tick, ticks 1,100 - 2,400 | 88.9 | 83.5 |
| the same, ticks 1,100 - 4,100 | 105.5 | 103.7 (9% less spawn time) |

Four captured real rooms, 4,000 ticks, one start each: level or slightly better.

RCL5-8 benchmark (`audit:rungs`), one full climb each, plus three jittered starts at RCL6 and RCL7.
Points per tick once settled:

| Level | Master | Source lock |
|---|---:|---:|
| RCL5, one run | 69.8 | 65.9 |
| RCL6, mean of 4 | 67.1 (64.5 - 70.4) | 70.2 (69.2 - 71.1) |
| RCL7, mean of 4 | 107.3 (99.8 - 112.2) | 113.9 (111.7 - 115.6) |
| RCL8, one run, with banked surplus | 148.4 | 147.9 |
| Full climb, RCL5 to RCL8 | 179,324 ticks | 165,589 ticks |

Master's full climb drew its worst RCL7 run. With the means above for RCL6 and RCL7 the gain is
about 4%, not 8%.

Tried and dropped: locking the destination too, with a way out when the spawn needs money
(a new spawn, or a generation coming due). It scored +11% from a cold start but lost 8% at
RCL6: haulers could turn to the spawn and never back.

# The spike

**Idea (owner):** a hired creep keeps its job until it dies, so a changed plan
cannot strand it. A dropped job with a living crew stays as `retiring`: it runs, and
is never rehired.

## Result

Full 20,000 ticks from a cold start on the 3x3 world, three starts each (spawn
energy 300, 290, 270). Profit is control points + construction + bank credit.

| Variant | Mean profit | Against champion | Range |
|---|---:|---:|---|
| Champion | 993,649 | | 977,555 - 1,006,418 |
| Champion, replan every 100 ticks (now 25) | 1,018,339 | +2.5% | 996,744 - 1,042,635 |
| Source lock | 1,079,756 | +8.7% | 1,064,037 - 1,090,946 |
| Full lock | 1,080,595 | +8.8% | 1,073,061 - 1,095,095 |
| Source lock, replan every 100 | 1,086,154 | +9.3% | 1,080,425 - 1,089,663 |
| Full lock, replan every 100 | 1,115,329 | +12.2% | 1,113,318 - 1,119,195 |

- **Full lock:** a hauler keeps its source and its destination.
- **Source lock:** a hauler keeps its source; the plan may still change where it delivers.

From saved worlds, 2,500 ticks, four starts each, points + construction + stored energy per tick:

| World | Champion | Full lock | Source lock |
|---|---:|---:|---:|
| tick 13,001 | 43.3 | 50.6 | 46.0 |
| tick 20,000 | 61.1 | 61.3 | 60.5 |
| RCL6 | 62.8 | 65.6 | 63.6 |
| RCL7 | 70.3 | **63.8** | 71.2 |

## Lessons

- **RCL7 breaks the full lock.** The planner pays for the second spawn by turning
  haulers from the controller to the spawn. With destinations locked, the spawn was
  still unbuilt at tick 1,500, against about 1,100.
- **A lock does not stop over-hiring.** RCL8 with a nearly full bank (one start): dropped
  crewed jobs fell from 30 to 3-5 and orphans from 7.7 creeps to under 1, but locked
  crews went on mining with nowhere to store it, and rot rose from 16 to 47 e/t.
  Hiring has to look a whole creep life ahead (BANK-1).
- **CPU did not fall.** Action CPU rose 3-4%, as more creeps were working. Replanning
  is cheap. At RCL7, of 4.1 ms bot time a tick, the world graph takes 1.35 and choosing
  the next hire 0.7, both every tick. A locked job needs neither, so that is where a
  saving would come from. At RCL8 path search was the largest part (6.5 of 14.6 ms).

## Not checked

The lock with two owned rooms beyond the existing tests.

## Proposed design

Today the planner rewrites every job each time and creeps are then matched to the result.
Turn that around:

1. **A job is a contract**, made at hiring, lasting one creep life: which source or
   sink, which body, what it promised.
2. **Planning starts from the living contracts.** Their cost is spent and their output
   is counted. It decides only the next hire, or the renewal of one that is ending.
3. **Planning runs on events:** a spawn is free, a contract nears its end, a level or
   building changes, a room becomes dangerous. Between events jobs just run.
4. **Few ways to break a contract:** the target is gone, the room is unsafe, or
   the spawn has no income.

## Open questions

1. Is the contract per creep, or per chain (miner and its haulers together)?
2. When may a hauler's destination change? The full lock wins early and the source lock
   wins at RCL7. A likely rule: only for a named need, such as a spawn under construction.
3. Do builders and upgraders hold contracts, or stay a flexible pool?
4. What does a hire check a life ahead: storage room, spawn time, CPU?

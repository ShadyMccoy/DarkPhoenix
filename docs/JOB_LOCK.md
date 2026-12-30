# Job lock: spike result and design questions

Status: the first version (source lock) is in `src/ops/planner.ts` (`keepCrews`), 2026-12-26.
The spike it came from is `docs/attempts/job-lock.patch`; the design below is not agreed yet.

## What is in the code

**A crew keeps its source until it dies; the plan decides where the energy goes.** The lock
opens when the source is gone, when a hauler's source has no miner and no energy, when the
room is in recovery, or when a build has nobody at all: then one dropped miner that can
carry becomes the first builder. Tests: `test/world/ops-job-lock.test.ts`,
`test/unit/ops-haul-supply.test.ts`.

Against master `622e204`, same starts for both:

| Check | Master | Source lock |
|---|---:|---:|
| 20,000 ticks from a cold start, mean of 5 | 1,141,667 | 1,171,792 (+2.6%) |
| RCL6 settled, points per tick, mean of 4 | 69.8 | 71.9 |
| RCL7 settled, points per tick, mean of 4 | 108.3 (95.2 - 121.2) | 115.8 (103.3 - 121.3) |
| RCL8 with banked surplus, one run | 153.5 | 162.1 |
| Full climb RCL5 to RCL8, one run | 160,409 ticks | 159,032 ticks |
| RCL7 fixture: second spawn built, mean of 5 | tick 1,158 | tick 1,254 |
| the same, points per tick over 3,500 ticks | 57.3 | 62.7 |

Against the older master `991b040` the cold start gained 7.7%: the lock and the newer
planner fixes overlap.

Without the first-builder exception the second spawn came at tick 1,438: master turns a
laid-off miner into the builder, and the lock kept that miner at its source.

Two world floors failed on their single start with the lock (43rd extension at tick 2,001
of 2,000; RCL6 upgrader WORK 70.5 against 78). Both tests now average three starts.

Long runs, 12,000 ticks from the level's fixture, 4 starts, settled last 9,000 ticks:

| Per tick | Master | Source lock |
|---|---:|---:|
| RCL7 points | 106.0 (100.8, 122.2, 101.3, 99.7) | 117.7 (123.0, 122.6, 102.4, 122.6) |
| RCL7 pile rot | 31.6 | 24.4 |
| RCL8 points + banked | 157.7 | 157.6 |

RCL7 settles into one of two states and stays there: about 122 points with 21 rot, or about
101 with 35. The lock reached the good one from 3 starts of 4, master from 1. **Open:** what
makes the bad state, and why it does not heal. At RCL8 both mine all the 12 sources they can
and upgrading is capped at 15, so the lock has nothing to add.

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

## Owner decisions (2026-12-30)

1. **Contract per creep** (tagged with a `chainId`). Chain-wide contracts fight staggered TTL replacements and Rule 2 (`bestAdoption`).
2. **Hauler destination changes only for a named need:** keep destinations locked unless a standing spawn/extension refill or `STRUCTURE_SPAWN` site needs energy, or the target is gone/full.
3. **Builders and upgraders stay a flexible pool** (covered by `CREW_RULES` Rule 3 + `spare`), paired with **life-ahead remaining-work sizing at hire time** (same principle as `FIX-ROAD-FINISHER`).
4. **Life-ahead checks at hire time:** storage headroom (`BANK-1`), spawn time, and remaining build work — leave CPU gating to empire/room caps (`UNCLAIM-WEAK`).

**Sequencing:** run `scripts/bench-cpu.js` after `RESET-CPU` (`81976a4`) and `939481f` (graph caching, `waking.ts`, `ways.ts`, `farWalk.ts`), ship **`BANK-1` standalone** on `canBankChain` (`src/ops/planner.ts:1938`) with an isolated RCL8 near-full-storage gym, and only pursue full event-driven **`HIRE-1`** contracts if `pickSpawn` CPU or `R7-STATES` still warrants it.

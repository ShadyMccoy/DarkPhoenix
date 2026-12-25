# Backlog: failing tests to farm out

Every test here is red on purpose. Take one, make it pass, leave the normal
suites green, and check the long run (`npm run audit:3x3`; at the time of
writing 520,510 CP + construction at 20,000 ticks).

    npm run test:backlog -- -g Q01

Goals are proposals, not agreed acceptance criteria. All runs are single
deterministic draws, and small changes can swing a 3x3 window a lot.

## Isolated (start here)

| Id | Gap | Cause | How sure |
|---|---|---|---|
| B01 | Plan asks for a 6th container at RCL3, which allows 5. `createConstructionSite` returns -14 every tick and the job stays, with a promise and 3 wanted builders | `bestSite` / `planBuild` do not check the level's structure limit; `prepare` ignores the return code | Verified in the run. **Fixed** (master, gym merge): late 4.4 -> 33.8 CP+construction a tick |
| Q01 | An unaffordable zero-staffed sink blocks every other sink | The "one of each sink" rule offers only the zero-staffed ones | Verified in code and test. **Kept red (owner call):** skipping the dear builder starves late building (L01 33.8 -> 14.2), so waiting wins; the gym's goal may be wrong |
| Q02 | Waiting to afford a reserver blocks an affordable upgrader | `reserve` is in the wait list | Verified; whether to wait is a design call. **Fixed** |
| Q03 | Living haulers smaller than a new design count as none | 75% carry filter, same shape as the upgrader bug already fixed | Verified in test; effect on runs unmeasured. **Fixed** |
| Q04 | Same for miners | 75% work filter | Same. **Fixed** |
| Q05 | A bridge hauler is bought while the living one stands empty | `needMoreBridge` reads planned inflow, not what is there | Test verified; link to the 76% idle reading is a guess. **Fixed** |
| B02 | About 13,700 energy piles up beside the spawn in the slump | Unknown. Suspect the bridge haulers are bought too late | Not investigated |
| B03 | About 9,600 stays piled at the controller | Partly B01 (phantom builders take energy out of the upgrade plan) | Guess |
| B04 | The slump: 7.6 CP + construction a tick over ticks 7801-8801, against 25 | Likely the sum of B01-B03 | Guess |
| B05 | With the first chain alive at RCL2, the first extension stands ~780 ticks after placement against the 270 its build op promises (`opening.test.ts`) | The planned build rate is the steady-state residual; while the spawn still buys the second chain, upgraders and a bridge, the builders share a trickle | Measured in the small room. **Fixed**: upgraders and bridges wait for what builders leave while a site stands (502 ticks) |
| B06 | A builder at that extension gains 42% of the progress promised it over 600 ticks, waiting empty two thirds of the time | As B05: it draws only what the spawn cannot spend, split with the other builders, bridges and upgraders | Measured (master 40%). **Fixed** with B05 |
| B07 | A room stops dead with its crew alive: the only hauler serves a source nobody mines, and the spawn waits for a 550 miner it can never pay for, since undelivered it refills to 300 only (`stall.test.ts`) | The plan drops the hauler's old haul op (its source is no longer first), and `assignCreeps` gives it the first haul by priority, whether or not that source has a miner. `hasLiveHaul` counts any creep with a haul job as feeding the spawn, so the survival heartbeat stays silent | Verified in the test; with the unmined source removed it passes. Shrunk from real room W3N5 (shard3) at RCL4, stuck from tick 503 to about 1,800. The planners of `5f80fb3` and `85d9e88` fail it too. **Fixed**: a hauler goes first where energy waits, and the heartbeat counts only a haul whose source is mined |
| B08 | After the first extension stands in that small room (`opening.test.ts`), more upgrade WORK lives than the plan's upgrade target: master t1143, 11 WORK against a target of 0 (headcount 5 against 0). Restated in WORK: a design that grows leaves smaller upgraders alive, so headcount over target is not waste | Two causes. (1) `upgradeStaff` rounded living WORK down: four 2W upgraders against a 3x3W design counted as two, and rule `expand` bought a fifth (t1118, 11 of 9 WORK). (2) `planBuild` took a full design crew's draw out of the residual while the living builders were the smaller older design, so the upgrade target fell to 1 (t851) and then the upgrade op vanished (t1142-1387) with five upgraders alive, idle, and the controller frozen. Every other upgrader order was within target when placed | Verified. **Fixed**: round to the nearest body; price a build op's draw at its counted crew (`ops-build-draw.test.ts`). Controller at t1500 in that room 3202 -> 4766; gym: S21 red -> green, S01 26.18 -> 26.23, O01 and L01 unchanged |
| B09 | In the Rung 5i 13-world audit on `fb6a674`, `rcl7:3src-haul` regressed sharply to CP 34.1% (`10.24 cp/t`), unmined 29.2%, spawning 25.8%, build 11.2% (`b230953` was CP 69.1%, unmined 1.5%, spawning 18.4%, build 7.5%). The three link RCL7 worlds remain healthy (CP 76.9%-80.7%, unmined 0.1%-0.5%, spawning 16.5%-18.7%, decay 0.4%-0.8%) | `sites.ts` (`relayLegs`) priced home-room hauls as remote relay candidates even though `planner.ts` only relays cross-room hauls; once `b01ce52` (`spotHeld`) kept `haul:src4->ctrl` alive after `src4`'s link stood (`41,34`) until the old 0-CARRY miner died, `relayLegs` placed two more links (`43,35`, `42,35`) around `src4`, exhausting RCL7's 4-link cap and blocking `runSourceMining`'s range-1 tile search (`ops.ts`, which only checked terrain walls) so the replacement 5W1C1M miner stood at `(43,34)` forever | Verified (`ops-contract.test.ts`, `ops-relay-link.test.ts`). **Fixed**: `relayLegs` offers relays only for cross-room hauls, `computeBestRelaySpot` clears node link-attachment radii (`3` spawn/ctrl, `2` home sources), and `runSourceMining` skips obstacle structures/sites. `rcl7:3src-haul`: CP `34.1% -> 67.4%` (`20.23 cp/t`; steady `[2000,3000]` `70.3%`), unmined `29.2% -> 0.1%`, build `11.2% -> 7.4%`; 13-world steady aggregate CP `67.88% -> 76.20%` |

B01 is the best first pick: it is verified, and it distorts both the promise
and the upgrader target. B02 and B03 may turn green once it is fixed.

## Stock (`stock.test.ts`, `npm run gym:stock`)

Storage is unfinished work (owner 2026-12-25): a crew is sized to spend the
bank, or 80% of it, in one creep life. `test/sim/strip.js` holds two 1x10
strips, ten rooms for upgrading and ten for building. The rooms that meet the
mark are guards in `test/world/ops-stock.test.ts`; these do not yet:

| Id | Room | Spent in 2,000 ticks | Seen |
|---|---|---|---|
| K01 | RCL4, 300k | 38% | Not the spawn: it idles 32%. At t1200 the controller container is full with 3.6k rotting beside it while 9 of the 13 planned 12W upgraders stand; bridge and upgrader hires wait on each other's staffed rate |

K01's bar sits above one spawn's reach. The planned crew (13 x 12W1C1M parked,
7 x 13C13M bridge, 141 cp/t) is 364 parts, 1,092 spawn ticks a life. Hired
back to back from tick 0 it drains about 0.5 x 141 x 1,092 + 141 x 908 + bodies
(~26k) - source (~20k) = ~211k, 70% of the bank. A real target is ~70%; the 38%
is the ratchet, not physics.

K02 (now 85%) walked 1-CARRY upgraders because the bridge was only scored 4+
tiles from the spawn, and a bridge 3 tiles long hauled in a loop: the controller
container sat within 4 of the spawn, so it was the spawn's store too. K03 (now
84%) bought builders for a controller link the strip deleted every tick; the
upgrade strip now lets the bot's own sites stand.

Next gym: late in the 3x3 the spawn stands idle 28% of the time with a stocked
bank, waiting for one filler to refill the extensions.

## Expansion (`node scripts/expand.js 3x3~1 20000 9`)

Claiming is off unless `Memory.claimRooms = true` (owner 2026-12-25: testing
generally goes on without it). A room already claimed is settled either way.
None of these has a failing test yet; write it first.

Before claiming goes live:

| Id | Gap | Seen |
|---|---|---|
| X01 | No scout. The bot only knows rooms it can see, and the live server shows only rooms holding something of ours. The simulator shows every room | By design of the sim; a scout op is needed before live claiming |
| X02 | A target is ranked by sources and walk alone. Hostiles, towers, and a neighbour's reservation or remote mines do not count, and a new colony has no defence. Only controllers another player owns are skipped | Read in code; the sim has no other players |
| X03 | CPU: the bot took 40-80 ms a tick at 9 rooms and 75-155 ms at 16 | Wall time on a busy PC, other races running. Measure alone, then against the account's limit |
| X04 | Every race seeds the GCL to own the whole map. Nobody has raced with a GCL that starts at 1 and is earned | Assumption in `expand.js`; it decides whether upgrading or claiming should come first |

Faster and richer:

| Id | Gap | Seen |
|---|---|---|
| X05 | The first claim comes at tick 3,921-5,081. The home needs RCL3 (~2,950) and then 650 energy capacity | Three 3x3 draws. Everything after waits for it |
| X06 | 14-15% of mined energy rots on the ground over 20,000 ticks | Three 3x3 draws (631k-703k) and one 4x4 (1.11M) |
| X07 | Each home settles one room at a time | Tried two: rooms claimed sooner, CP + construction over 8,000 ticks +6%, +11%, -17% against one; three was clearly worse over 3,000. A tie, so not merged: `docs/attempts/several-colonies.patch`, base `f9d83ce` |
| X08 | Feeding a new spawn from up to four sources, and bot time per tick, have no test that would catch a step back | Raced only: first new spawn up at 4,881 against 5,771 on the plain draw |

Where it stands (ticks 0-20,000, before the merge with `179685c`): 9 of 9 rooms with a spawn by
11,661-12,541 and 2.63-2.77M CP + construction on three 3x3 draws; 16 of 16 by
12,871 and 4.41M on one 4x4 draw.

## Window claims (`claims.ts`)

57 narrow measures over three stretches: `O` opening (ticks 0-2000), `S` slump
(7801-8801), `L` late (13201-15201). 42 were red when written; the green ones
are guards. Many share a cause, so two workers may collide:

| Theme | Ids | Likely root |
|---|---|---|
| Building promised, not done | S17, L17, S18, L18 | B01 |
| Energy rotting | S03-S05, L03, L04, L06 | B02, B03 |
| Upgrading short | S14-S16, L16 | B01, B02 |
| Mining and hauling short | O04, O05, S08, S10, S11, L08, L09, L11, L13 | replacement timing; Q03, Q04 |
| Spawn and reserve | S21-S23, L21-L23 | Q01, Q02 |
| Slow opening | O01-O03, O06-O09 | O01, O02 fixed (opening gates); B05-B08 fixed; O04-O07 fixed by booking an op at the crew on station (owner: a repeating op is promised its full rate while covered; a cover gap is the spawn op's miss). Cover guard landed (green); bridge promise fixed (supply-capped, accounting). **Agent working O08** (opening builder time lost 0.58) (Opus orchestrator). Chain-first hiring and the reserver chain turned S08, S21, S22, S23 red (measured on master without the B05 fix). Note for the decay lane: L04 went 1.18 -> 2.08 after the reserver gate merged with the opening gates |

## Rung 5i 13-world audit re-check (`eb7911c` -> `b230953` -> `fb6a674`)

Measured with `b230953:scripts/audit-all.js` (plus `repro-relay-tiebreak.js` and `repro-remote-miner-stall.js`). All 13 worlds ran with `Res=0`, `Err=0`.

| Item | `eb7911c` | `b230953` | `fb6a674` | Status |
|---|---|---|---|---|
| Relay tie-break (`planner.ts`) | `link@(2,2)` | `link@(2,12)` | `link@(2,12)`, `offY=0 chebFromIdeal=0` | **Resolved** |
| Remote miner stall (`W2N1`) | `stuckHome`, `0.00/10.00` | `stuckHome=0` | `stuckHome=0` (`bare`: 1540e, `cont`: 1324e; `cont` still logs `maxJam=100` while parked at `W2N1(43,10)` with `arr=true`) | **Resolved** |
| `rcl7:3src-links` pile decay | 7.6% (6,836e) | 1.0% (919e) | 0.5% (steady agg 0.58% / 2,097e; all 4 RCL7 worlds 0.4%-0.8%) | **Resolved** |
| `rcl7:3src-haul` spawn jump | Spn 27.1% | Spn 18.4%, Unm 1.5%, Bld 7.5%, CP 69.1% | Spn 25.8%, Unm 29.2%, Bld 11.2%, CP 34.1% | **Fixed** (`fix/b09-3src-haul`: CP 67.4% / `20.23 cp/t`, Unm 0.1%, Spn 21.0%, Bld 7.4%; see **B09**) |
| Cold creep spawning (agg, 450k pot) | 29.22% (131,500e) | 27.93% (125,700e) | 23.36% (105,100e) | **Improved -5.86pp** (worst: `W21N9` 31.4%, `three-chamber` 29.6%, `swamp-barrier` 29.2%) |
| Cold unmined source gap (agg) | 26.51% (119,314e) | 30.32% (136,454e) | 28.21% (126,966e) | **Open** (worst: `W1N6` 51.6%, `swamp-barrier` 38.8%, `three-chamber` 30.6%, `4src-open` 29.9%) |
| Cold ground pile decay (agg) | 10.96% (49,324e) | 11.58% (52,115e) | 13.48% (60,658e) | **Worse +2.52pp** (worst: `three-chamber` 16.5%, `4src-open` 16.2%, `two-source` 15.8%, `W12N42` 15.8%) |

Cold productive note: CP alone fell `22.39% -> 18.04% -> 15.16%`, while build capex rose to `20.02%` (90,070e) on `fb6a674`; combined CP + Build rose from `31.07%` (`b230953`) to `35.18%` (158,308e).


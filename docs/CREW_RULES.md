# Crew rules: a plan change never wastes a living creep

Status: **rule 1 is approved and built** (2026-12-29). **Rules 2 and 3 are approved and built** (2026-12-29).
**Rule 4, recycling, was asked for by the owner and built on 2026-12-30.**
The problem, the root cause and the gym are in `docs/HANDOVER_ORPHANS.md`.

A creep is paid for when it spawns. From then on every tick it spends without work is lost, and every hire that
an idle creep could have replaced is paid twice.

## Rule 1. The crew goes with the job

**The room whose plan holds a job runs every creep on that job.** One answer to "whose creep is this?", for every kind.

- `homeOf` (`src/ops/nodes.ts`) gives it: a creep on a source, or building a colony on that source's energy, works for
  the room that mines the source now; a hunter for the room that hunts there; a reserver for a room that mines there.
- A handover then moves the job and its crew together. The new room counts them, and hires only when one is due
  to be replaced.
- It reads who owns the source, not the plans. A plan is up to 25 ticks old, so in the tick of a handover the new
  room would not see the crew yet, and would hire.
- This is why no price on switching sponsor is proposed: when the crew comes along, nothing is wasted.

Measured in the `handover` case of `npm run gym:orphans`, 300 ticks after the change, one deterministic run each:

| | Builders hired for the colony | Energy into its spawn site | Creeps stranded |
|---|---:|---:|---:|
| before | 2 | 2,220 | 4 |
| rule 1 | 0 | 2,945 | 0 |
| no handover at all | 0 | 2,945 | 0 |

**Passes when:** in `handover` nobody is stranded, no colony builder is hired, and the site gains at least 95% of what
it gains without a handover. `test/world/ops-handover.test.ts` holds this, and the same for a reserver and a hunter.

**Not covered:** a road to a remote source is named after the room it leads to, so a handover makes it a different job.
Its builders are left over, which is rule 3. A guard stays with the room that sent it.

**Race: a tie.** `race:rcl8` in the 2x2, ticks until every room is level 8, two draws each:

| | Draw 0 | Draw 1 | Mean |
|---|---:|---:|---:|
| master `a3b692a` | 1,338,780 | 1,337,796 | 1,338,288 |
| rule 1 | 1,338,407 | 1,329,935 | 1,334,171 (0.3% fewer) |

No colony changed sponsor while the 2x2 was being settled (draw 0, checked for both bots), so the race shows that the
rule does no harm, not what it gains. The gain is shown only in the gym.

## Rule 2. Fill an open job from idle creeps before spawning

**Before a room spawns for a job, an idle creep in another of our rooms may take it.**

An idle creep costs nothing more, so it is worth what it saves on a new body:

    worth = price of the new body x fit x (life left - walk) / (life of a new creep on arrival)

- `fit` is the share of the job's WORK, CARRY and CLAIM that its body has, at most 1. The walk is timed for its own body,
  loaded as it is.
- Any worth above zero beats leaving it idle. The number decides **who goes where**: best pairing first.
- It counts as `fit` of a creep, not a whole one, so a weak body never blocks a proper hire. The rooms already pool miners
  and haulers this way: three quarters of a body or more is a whole creep, smaller shares add up.
- A creep too old to count as staff today (`replaceLead`) does not stop the hire of its successor.
- A creep that has work is never taken. Nor is one still spawning, one that cannot walk, one that carries ore, or a hauler
  that waits at the bridge for the pile to drain.

Example: a new builder costs 1,300 energy and arrives with 1,400 ticks to live. An idle builder with the same body has
800 ticks left and 100 to walk. It saves 1,300 x 700 / 1,400 = 650 energy.

**How it works** (`bestAdoption` in `src/ops/planner.ts`). Every room first plans and gives work to its own creeps. Then
all open jobs and all creeps left over are compared at once. The best pair is matched, the creep moves to the new
room's list, and the search starts again until nothing is worth more than zero. Only then do creeps work and spawns hire.
So one creep goes to one room, and that room counts it before it can spawn. Rule 1 keeps it there.

**A creep's own room is left out.** The first version also offered leftovers to their own room. In one room with labs it
sent an upgrader with 10 WORK and 1 CARRY to haul, and then had to hire a new upgrader, so another job waited for
the spawn (`test/world/ops-react.test.ts`). The room had already had its pick; "any worth beats idle" is wrong when the
creep's old job comes back a moment later.

Measured with `npm run gym:orphans`, 300 ticks after the change, one deterministic run each. One room loses a builder
while an idle builder stands in the next room:

| Case | The idle builder | Before | Rule 2 |
|---|---|---|---|
| `next-door` | same body, 1,000 ticks left | stays idle for all 300 ticks, 1 hired | takes the job, 0 hired |
| `too-old` | same body, 60 ticks left | stays, 1 hired | stays, 1 hired |
| `too-small` | 1 WORK and 1 CARRY instead of 3 and 4 | stays idle, 1 hired | goes to help, 1 hired |

The gym can fail: a bot that ignores the life left fails `too-old`, and one that counts a weak builder as a whole one
fails `too-small`. `test/world/ops-adoption.test.ts` and `test/unit/ops-adoption.test.ts` hold the rule.

**It is rarely needed in healthy rooms.** Over 3,000 ticks from four saved race worlds, 5 idle creeps changed rooms: all
small repairers near the end of their life. No creep went back and forth.

**CPU: too small to see in the whole tick.** Bot time per tick over 3,000 ticks, two runs each, order swapped:

| World | Before | Rule 2 |
|---|---:|---:|
| `grid`, 4 rooms of ours | 8.89 / 8.74 ms | 8.66 / 8.49 ms |
| 2x2, 4 rooms of ours | 4.97 / 5.02 ms | 4.79 / 4.70 ms |

Timed alone, the step takes 0.003 ms when nobody is idle, and 0.3 ms with 12 creeps held idle in four rooms (10 ms at
most, probably when it first measures a walk). So rule 2 does not make the bot faster; the gap in the table is noise.

**Not covered:** jobs done in a whole room rather than at one spot (guard, hunt) and lab tenders. And the same loss can
still happen between rooms: a creep idle for a moment may leave, and its old room then hires again.

## Rule 3. Nobody is left over

**A creep that no open job wants joins the least crowded job its body can do, and stays on offer.** Haulers already
crowded in; this adds workers with WORK and CARRY parts, on a build or upgrade job in their own room.

- It is the fallback, after rule 2 (`crowdedJob` in `src/ops/planner.ts`, `joinCrowds` in `src/ops/main.ts`).
- **Staying on offer matters.** The creep is marked `spare`. While its crew is over target, any job that opens, at home
  or in another room, may still have it. Without the mark it would count as busy, and rule 2 would never find it.
- It keeps the job it joined while that lasts. It never joins a job that wants nobody (target 0).
- Only a builder-shaped body (2 CARRY or more, and not slow) joins a build job. Without this, an upgrader with 1 MOVE
  walked off loaded when its job left the plan for a moment (`ops-parked-withdraw`). It now waits at the controller.
- It never joins a road. A road wants one builder on purpose: in `feed-preterm` leftovers on one took the energy the
  upgraders needed, 22.1 GCL a tick against 25.7 without rule 3. Kept off roads: 26.2 (one run each).
- So some are still left without work: that upgrader while its job is gone, and a miner without CARRY.
- Whoever is still without work after that is recycled: rule 4.

**Passes when** (`test/world/ops-leftover.test.ts`): in `site-done` nobody is without work for more than 50 ticks in a row,
and in `job-later` a leftover works at home until a job opens next door, then takes it, and nobody is hired.

| 300 ticks, one deterministic run each | `site-done`: stranded / longest | `job-later`: longest without work / hired |
|---|---|---|
| before | 2 / 232 ticks | 100 ticks / 0 |
| crowding without the `spare` mark | 0 / 38 | 1 tick / 1 |
| rule 3 | 0 / 38 | 0 ticks / 0 |

**What it costs.** Nothing where nobody is left over: ten worlds gave identical numbers, 1,000 ticks each. With three jobless
builders put into six of them, four starts each, points + construction + stored energy per tick:

| World | Before | Rule 3 | Change per start |
|---|---:|---:|---|
| `3x3-rcl5` | 60.6 | 65.0 | +5.2, +3.7, +1.8, +7.0 |
| `3x3-t7601` | 47.9 | 48.3 | -0.6, +0.1, +0.3, +1.6 |
| `3x3v2-rcl5` | 44.0 | 44.2 | -0.6, +1.0, +0.6, -0.2 |
| the other three | | | identical: all three builders had found an open job anyway |

Too few starts to claim a gain. Crowding can cost, though: see the road above, found only by `ops-feed`.

**Tests that differ from master `704bd592`**, which has ten red world test files of its own:

- `ops-react-10`: the old lab tender died with 545 units of cargo. It hands over to its replacement, but the order went
  to the terminal, out of reach. Master had the same bug whenever the two overlapped for 12 ticks or more. **Fixed**
  (`runTending`, LAB-HANDOVER in `docs/EXPERIMENTS.md`).
- `ops-hauler-ttl`: a hauler dies with 150 energy. Over 24 other starts this happened in 2 on master, 1 with rule 3.

## Rule 4. Whoever stays without work goes back to the spawn

**A creep that no op has run for 50 ticks (a hauler: 400) is recycled, if what it gives back beats the walk.**

A spawn pays back the price for the share of life that is left:

    refund = sum over parts of min(125, price of the part x life left on arrival / whole life)
    worth  = refund - 3 energy per CPU x 0.2 CPU x steps to the spawn

**Why not wait for a job instead?** Taking a job later saves about the same share of a new body's price (rule 2), and that
share shrinks every tick it waits. So waiting costs price / 1,500 a tick, and all it can win is the spawn time.

- The `recycle` op (`src/ops/defs/recycle.ts`) is offered with each new plan, so a creep goes up to 24 ticks after its limit.
- It stays on offer while it walks: a job that opens takes it back.
- Its load comes home with it. One that carries minerals stays.
- Nobody goes while the room recovers (there may be no hands left to carry the energy), or while the storage is full.
- The energy lands in a tombstone, which becomes a pile 5 ticks per part later, where haulers and fillers already look.

**Passes when** (`test/world/ops-recycle.test.ts`): a leftover miner and a leftover claimer die beside the spawn, give
back what the formula says, and the energy is used; one too old to give anything back does not walk.

**Whoever is done asks; the recycler decides** (owner, 2026-12-30). A hauler too old for another round, a mineral hauler
too old for another trip and a worn-out lab tender used to end themselves (the haulers only in a rich level 8 room; elsewhere
they stood until they died). Now each only sets `memory.recycle`. The recycler answers every tick, without the idle limit:

- **Not yet**, while its job would be short of a creep without it. Its job then runs it as before. The plan has a
  replacement ready for the tick a creep dies, so one that goes earlier leaves a gap: a poor room bought an emergency worker
  to fill it (`ops-turnover`). One in the spawn counts as there.
- **Recycle**, walking there first, while the spawn still gives back more than the corpse: `worth > 0.2 x refund where it stands`.
- **End it on the spot** when it does not, or when the storage is full.

The spawn is that of the room the creep stands in, else the one at home, so a load between rooms can end at the destination.
From then on `recycle:ROOM` is its job. The walk is judged as the crow flies, again each tick. What it gives back is
booked but not promised: the plan does not know who will ask in the next 25 ticks.

**What it changes.** Saved worlds, points + construction + stored energy per tick, against the bot without rule 4:

| World | Before (1,500 ticks) | Change, three starts | Change over 5,000 ticks, one start | Creeps without work (1,500) |
|---|---:|---|---:|---|
| `3x3-t13001` | 42.7 | -0.41, +0.93, +0.86 | -1.75 | 1.08 -> 0.75 |
| `3x3v2-rcl7` | 35.1 | +0.11, +0.11, -1.13 | -1.54 | 1.33 -> 0.62 |
| `3x3-rcl6` | 69.3 | +0.09, +0.09, +0.09 | +2.93 | 0.53 -> 0.22 |
| `3x3v2-rcl6` | 49.2 | -0.50, +0.04, +0.85 | | 0.60 -> 0.55 |
| `3x3v2-rcl8` | 57.7 | -1.30, 0.00, -0.01 | +0.76 | 0.39 -> 0.31 |

Fewer creeps stand idle everywhere. The income goes both ways and averages out near zero: no gain is shown.

**Watch:** `ops-centre-mining` was red before in 2 of its 6 timings and is now in 4. Its centre room lands 33.9 energy a tick
instead of 34.8, mean of the six; single timings move by up to 3 either way, so this may be chance. The bar (0.85 of 40) is unchanged.

**Why haulers wait longer.** The first version gave them 50 ticks too, and `ops-ctrl-container-repair` went red: a hauler with
1,359 ticks left was sold, and the room was short of it. A hauler between the spawn and the controller waits for piles to
drain and fill. On the bot before this rule, in six saved worlds, about half of those idle for 62 ticks were wanted again,
most of them within 375 ticks, and often then worked for 80 to 300. Of the few wanted after 400 ticks, one did more than 15
ticks of work. The 400 is fitted to those worlds.

**Not covered:** guards and core breakers. Their job stays in the plan, wanting nobody, for as long as they live.

## What this does not cover

- **Hiring too many in the first place.** `site-done` starts with more builders than the next site wants. A hire should
  check that there is work for its whole life; that is an open question in `docs/JOB_LOCK.md`.
- **Dropping a job that is still worth finishing.** `keepCrews` holds mining and hauling crews to their source. Locking
  more than that has been tried: locking where haulers deliver lost about 9% at level 7.

## Order, and the check on each

One rule per change, in the order above, each with its gym case failing first. After each, the unit tests and the world
tests stay green. Single changes are not raced (owner, 2026-12-28, `docs/EMPIRE.md`); the next long run over a batch
of changes will include them.

The gym shows that creeps have work, not that the work pays.

## Owner decisions (2026-12-30)

1. **50 ticks (two planning rounds)** stays the idle limit (tightening risks churn).
2. **Keep crowding; skip recycling.** *(Recycling: replaced the same day by rule 4, for creeps that crowding leaves without work. Crowding itself stays.)* Recycling is not proposed now — leftover workers still produce CP/progress, while recycling only recoups partial spawn cost and spends walk/spawn ticks. *(Over-hiring belongs to `BANK-1` / life-ahead hiring in `docs/JOB_LOCK.md`.)*

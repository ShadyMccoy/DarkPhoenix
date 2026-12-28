# Crew rules: a plan change never wastes a living creep

Status: **draft for the owner to approve. No bot code follows it yet.** Drafted 2026-12-28.
The problem, the root cause and the gym are in `docs/HANDOVER_ORPHANS.md`.

A creep is paid for when it spawns. From then on every tick it spends without work is lost, and every hire that
an idle creep could have replaced is paid twice.

## Rule 1. The crew goes with the job

**The room whose plan holds a job runs every creep on that job.** One answer to "whose creep is this?", for every kind.

- Today miners and haulers follow their source, but builders of a colony stay with the room that hired them (`homeOf`).
- A handover then moves the job and its builders together. The new room counts them, and hires only when one is due
  to be replaced.
- This is why no price on switching sponsor is proposed: when the crew comes along, nothing is wasted.

Measured with a throwaway patch, in the `handover` case, 300 ticks after the change, one deterministic run each:

| | Builders hired for the colony | Energy into its spawn site |
|---|---:|---:|
| master | 2 | 2,220 |
| crew goes with the job | 0 | 2,945 |
| no handover at all | 0 | 2,945 |

**Passes when:** in `handover` nobody is stranded, no colony builder is hired, and the site gains at least 95% of what
it gains without a handover.

## Rule 2. Fill an open job from idle creeps before spawning

**Before a room spawns for a job, any idle creep in any of our rooms may take it.**

An idle creep costs nothing more, so it is worth what it saves on a new body:

    worth = price of the new body x fit x (life left - walk) / (life of a new creep on arrival)

- `fit` is the share of the job its body can do, at most 1. The walk is timed for its own body, loaded as it is.
- Any worth above zero beats leaving it idle. The number decides **who goes where**: best pairing first.
- It counts as `fit` of a creep, not a whole one, so a weak body never blocks a proper hire.
- A creep too old to count as staff today (`replaceLead`) does not stop the hire of its successor.
- A creep that has work is never taken.

Example, W2S28 at tick 80027072: three builders of 650 energy with 699, 770 and 815 ticks left, no walk. If a new
builder arrives with about 1,380 ticks (an estimate), they are worth 330 + 360 + 380, about 1,070 energy.

Rule 1 already covers that case. Rule 2 is for creeps whose job is truly gone while another room is hiring.

**Passes when** (new gym case, `next-door`): an idle builder takes an open build job in the next room and nobody is
spawned for it. In a second version it has too little life left to get there: it stays, and the room spawns.

## Rule 3. Nobody is left over

**A creep that no open job wants joins the least crowded job its body can do.** Haulers already do this.

- Only builders and upgraders are missing: WORK and CARRY parts, joining a build or upgrade job in their own room.
- This is the fallback, after rule 2.
- It gives work, not always useful work. Too many builders share the same energy.
- The alternative, recycling at a spawn for part of the price, does not exist in the ops bot. Not proposed now.

**Passes when:** in `site-done` nobody is without work for more than 50 ticks in a row. A throwaway patch does this:
the longest wait fell from 232 ticks to 38.

## What this does not cover

- **Hiring too many in the first place.** `site-done` starts with more builders than the next site wants. A hire should
  check that there is work for its whole life; that is an open question in `docs/JOB_LOCK.md`.
- **Dropping a job that is still worth finishing.** `keepCrews` holds mining and hauling crews to their source. Locking
  more than that has been tried: locking where haulers deliver lost about 9% at level 7.

## Order, and the check on each

One rule per change, in the order above, each with its gym case failing first. After each: the world tests stay green
and `npm run race:rcl8` is no worse. The gym shows that creeps have work; only the race shows that it pays.

Rules 1 and 3 together, as throwaway patches, pass both gym cases. Neither has been raced.

## For the owner to decide

1. Are these the right three rules, in this order?
2. Is 50 ticks (two planning rounds) the right limit for being without work?
3. Rule 3: is crowding good enough for now, or should leftovers be recycled?

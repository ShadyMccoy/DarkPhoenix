# Crew rules: a plan change never wastes a living creep

Status: **rule 1 is approved and built** (`fdd5466`, 2026-12-29). **Rule 2 is approved and built** (`171651d`, 2026-12-29). **Rule 3 is a draft**: no bot code follows it.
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

One rule per change, in the order above, each with its gym case failing first. After each, the unit tests and the world
tests stay green. Single changes are not raced (owner, 2026-12-28, `docs/EMPIRE.md`); the next long run over a batch
of changes will include them.

The gym shows that creeps have work, not that the work pays. Rules 1 and 3 together, as throwaway patches, pass both
of the gym's first two cases.

## For the owner to decide

1. Rule 3: build it after rule 2?
2. Is 50 ticks (two planning rounds) the right limit for being without work?
3. Rule 3: is crowding good enough for now, or should leftovers be recycled?

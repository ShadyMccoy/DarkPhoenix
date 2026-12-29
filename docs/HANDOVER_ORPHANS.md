# Builders freeze when a colony changes hands

Observed live in W2S28 (shard0), ticks 80025800 - 80027307, 2026-12-28. Status: **the handover is
fixed by rule 1 of `docs/CREW_RULES.md` (2026-12-29), and builders left over inside one room by rule 3. Not live yet.**

W2S28 is a new colony: controller level 1, no spawn yet, its first spawn under construction at 23,24.
A richer room nearby (its *sponsor*) sends the miners and builders.

## Root cause: the plan can drop a job without answering for its crew

The frozen builders are a symptom. The planner decides which **jobs** exist, and creeps are matched to them
afterwards. Nothing requires that every living creep comes out with work. That has two halves:

1. **No rule for leftovers.** A creep whose job is gone gets a free slot in another job, or nothing. The exceptions were added
   one kind at a time: `keepCrews` keeps mining and hauling crews, `finishLoad` rescues loaded upgraders and haulers,
   `assignCreeps` lets spare haulers crowd in. Builders were in none of them, until rules 2 and 3.
2. **Two answers to "whose creep is this?"** The plan says which room has the job; `homeOf` separately worked out which
   room has the creep, and for a colony's builders it said the old one. The new room then hired again. Rule 1 ended this.

The rules are in `docs/CREW_RULES.md`: all three are built. `docs/JOB_LOCK.md` has a wider idea: start
planning from the living creeps, then decide only the next hire.

## The gym

`npm run gym:orphans` (about 25 seconds; `-- --who` names the creeps). It exits 1 while a creep goes more than 50 ticks
in a row without work. That limit is two planning rounds: a proposal, not agreed. `handover` also fails if a builder is
hired for the colony, or if its site gets less than 95% of the energy it gets without a handover.

| Case | What changes | Which half |
|---|---|---|
| `handover` | a nearer room takes over the colony | both |
| `site-done` | in one room, a site finishes and the next wants fewer builders (two builders are added by hand, to copy W1S27) | leftovers only |
| `next-door` | a room loses a builder while an idle one stands in the next room | leftovers only |
| `job-later` | the same, but the job opens 100 ticks after the builder went idle: it must work at home first, then go | leftovers only |
| `too-old` | the same, but the idle builder would die on the way: it must stay | leftovers only |
| `too-small` | the same, but the idle builder has a far smaller body: it must go, and a whole one is still hired | leftovers only |

All six pass with the three rules. The numbers for rules 2 and 3 are in `docs/CREW_RULES.md`.

The first two at the time of rule 1, one deterministic run each, 300 ticks. Bot B was a throwaway patch, a first sketch of rule 3:

| Bot | `handover`: stranded / longest / colony builders hired | `site-done`: stranded / longest | Verdict |
|---|---|---|---|
| before rule 1 (`d1fc3c1`) | 4 / 125 ticks / 2 | 2 / 232 ticks | FAIL, FAIL |
| rule 1: the crew goes with the job | 0 / 25 / 0 | 2 / 232 | pass, FAIL |
| B: a spare builder joins the least crowded build or upgrade job | 0 / 25 / 2 | 0 / 38 | FAIL, pass |

- **Rule 1 does not fix the first half.** The same freeze stays in a room that has no colony at all.
- **B gives everyone work but still hires twice**, because it leaves the second half alone.
- **Orphans push others out.** Before rule 1 4 creeps were stranded, not 2: the old colony builders take the home crew's next
  job, and that crew was then left without one.

The gym checks that creeps have work, not that the work is worth doing. What crowding costs is
measured in `docs/CREW_RULES.md`.

## What happened

| Tick | Event |
|---|---|
| to 80027071 | Sponsor is W3S28. Its three builders raise the spawn site about 6 energy a tick. |
| 80027070 | W2S27, which is nearer, finishes its 7th extension. Its spawn capacity goes from 600 to 650, exactly the price of a claimer (`CLAIMER_COST`), so it may now sponsor. |
| 80027071 | The last energy goes into the site: 11,316 of 15,000. |
| 80027072 | All three W3S28 builders stop, one of them in the middle of building. |
| 80027096 | W2S27 starts spawning a replacement builder. |
| 80027199 | Site still at 11,316 (end of the saved history). |
| 80027246 | Site at 11,421: the replacements have begun. |
| 80027307 | The three are still frozen, holding 610 energy between them. |

| Frozen creep | Holds | Where it stopped | Dies at |
|---|---:|---|---:|
| `build_80026239_Spawn13` | 250 | 33,34 | 80027771 |
| `build_80026310_Spawn13` | 110 | 25,27, in build range of the site | 80027842 |
| `build_80026355_Spawn13` | 250 | 44,33 | 80027887 |

They do shift a tile now and then. That is other creeps swapping places with them, not work.

## Why these three

This is the code as it was then, before rule 1.

After the handover each builder belongs to one room and its job to another.

1. `homeOf` (`src/ops/nodes.ts`) decides which room runs a creep. A **miner** follows its source, so it moves to
   the new sponsor. A **builder** follows its site only if the site's room already has a spawn. A colony does not,
   so the builder stays with `opRoom`, the old sponsor.
2. The old sponsor's plan no longer has that build job, so no op runs the creep.
3. `assignCreeps` (`src/ops/planner.ts`) could give it other work, but W3S28's only build job was full (2 of 2).
   A creep with WORK parts then gets nothing.
4. `finishLoad` (`src/ops/main.ts`) rescues loaded upgraders and haulers from dropped jobs, but not builders.

Meanwhile the new sponsor does not count them, and hires its own crew.

## Did deploying master fix it, before rule 1?

**No.** Live is behind master: it lacks `2f72bab`, "replan both rooms the tick a colony changes hands". That commit
stops a second *miner* being hired. It does not touch `homeOf`, which is the same in both.

Checked on master `78c54c8` in FastSim: three rooms in a row, handover forced by giving the nearer room 7 extensions
at level 3, against the same start without a handover. One run each.

| | Handover | No handover |
|---|---:|---:|
| Ticks the two old builders had no job | 40 each | 0 |
| Site progress gained after 50 ticks | 0 | 485 |
| Site progress gained after 300 ticks | 2,210 | 2,960 |

They recovered there only because the old sponsor opened a build job of its own, and they walked home to it. Live,
no such job had opened after 235 ticks.

## Also seen in W2S28: a crowded source

Separate from the orphans. These creeps have a job but cannot do it.

- W2S27's plan wants 2 miners on the source at 45,27 and has 4. One is mining.
- `build_80025991_Spawn13` and `build_80026662_Spawn13` were builders and now hold the mining job. They shuffle
  between 43,25 and 43,26, on the far side of a wall from the source, holding 57 and 200 energy.
- `upgrade_80025968_Spawn13` (5 WORK, 1 MOVE) is crawling there from the far side of the room, about one tile
  every 4 ticks.
- Likely reason, read from the terrain and not tested: the source counts 2 `spots`, but the second is reachable only
  through 46,28, where the working miner stands, and paths treat a working miner as a wall.

One miner takes the full 10 energy a tick, so no mining is lost, only bodies. About 4,300 energy lies on the
ground beside it.

## Elsewhere

Short samples of the other rooms' memory showed builders with no job in W1S27 and W3S27 too. Those are inside their
own room, after one site finished and the next already had a full crew. So steps 3 and 4 also bite without a handover.
Not followed up.

## Not checked

- Whether earlier handovers of W2S28 stranded builders too. The miners' names show earlier sponsors.
- How often this happens across all colonies, or its total cost.

## Looking again

- Positions: `https://screeps.com/api/game/room-objects?room=W2S28&shard=shard0`
- Past ticks, in files of 100: `https://screeps.com/room-history/shard0/W2S28/80027000.json`
- A creep is orphaned when `Memory.creeps[name].job` is not an op id in `Memory.opsPlans[home].ops`. `home` must follow
  `homeOf`; using `opRoom` alone wrongly flags miners that were handed over correctly.

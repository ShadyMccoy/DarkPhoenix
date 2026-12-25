# Decay attempts that were not merged

Kept so a later try starts from the evidence. None of these is a verdict on the
idea, only on that implementation at that time. Full race log: DECAY_LOG.md.

Each patch holds the source and tests of one attempt:

```
git apply --3way docs/attempts/<name>.patch
```

If master has moved too far, apply it on its base commit in a worktree.
Numbers are 11 worlds x 3 jittered draws, against the master of that day.

## Remote containers built by their miner (`remote-container-2.patch`, base b069b31)

Owner's ruling: remote containers are worth it if the energy comes from the
source itself; a loss is an execution fault.

What it does: offers a container once the source pile passes 1,000; a 7W1C
(reserved) or 4W1C miner builds it, alternating harvest and build; a CARRY miner
is hired to repair it below half hits.

| run | CP+B | pile decay |
|---|---|---|
| 12,000 ticks, all worlds | +0.4% | -13% |
| 30,000 ticks, 3x3 | -5% | -24% |
| 30,000 ticks, 3x3, upgraded only | -10% | |

At 30,000 ticks less was mined (unmined regen 954k > 1,198k) and more energy
ended neither spent nor decayed.

Try next (suspected, not measured):
- the 7W body has 1 MOVE at 800 capacity, about 7 ticks a tile;
- containers sit full and overflow (`mine:on-container` piles): hauling from them;
- haulers are sized for full source output while the miner spends it on building.

Without repair (`45f09a5`) 12,000 ticks read +2.8%, but containers die and are
rebuilt and rebuilding counts as built, so do not trust that number.

Earlier forms: a home builder doing the job read about -21% to -23%. The first
reading was also distorted by FastSim not pathing across rooms (fixed).

## Container pricing for home, bank and controller (`d2.patch`, base 4487549)

Prices containers from the decay they stop, not a flat `gainEt: 1`. The first
version read -6%. The narrowed versions carried the remote offer above and read
about -23%, so the home part alone (commit B) was never raced by itself.
Try next: race only the home source claim.

## Spawn-side pile (`d3.patch`, base aecbf14)

A pile at the spawn counts as supply, so no more haul into the spawn is bought.
-0.7% CP+B, decay +3%. Likely limit: living haulers keep delivering until they
expire. Try next: idle or reassign them.

## Haulers dying with energy (`d4.patch`, base 35567ae)

A hauler that cannot finish a loaded trip does not load. Tombstone energy fell by
two thirds; CP+B -1%. Checked: the replacement is already hired on time. Idling
removes capacity a dying hauler used to give. Try next: a tighter trip estimate.
Builders are the larger source of loaded tombstones.

## Seen, not attempted

- At tick 12,000 of one large world no upgrader was alive (`scripts/shot.js`).
- Backlog claims live in `test/backlog/README.md`.

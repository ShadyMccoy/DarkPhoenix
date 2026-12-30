# Labs: every lab reacts, none is a permanent feeder

`src/ops/labs.ts` plans the reactions (pure, no `Game`), `src/ops/labSite.ts` the
tiles. `src/ops/chemistry.ts` picks what to make, and the `react` op runs it with one tender
from the real spawn queue. From RCL6 roads and links keep off those tiles; **no strategy
builds a terminal or a lab yet**. `npm run sim:labs` runs it with real creeps on the real engine code in
FastSim (`--target XGH2O|all --labs 3,8 --batch 1000 --phases`); the claims are
pinned in `test/world/ops-labs.test.ts`.

## Why it works

- A reaction puts only the producing lab on cooldown. A cooling lab can still be
  emptied, loaded and read. So a lab can be the feeder during its own cooldown.
- The tightest hand-over is fire, withdraw, load, next lab fires: 3 ticks.
- One reaction runs at a time, in batches; intermediates rest in the terminal.
- A **ring** of labs takes turns: the lab about to fire is empty, the next two
  hold the ingredients. Each load is sized to hit zero on the last firing before
  that lab's own turn. The other labs (the **crowd**) fire with the ring.
- Reaction time 10 or more: ring of 3. The 5-tick reactions: ring of up to 5,
  one lab firing every tick.

## What they make, and who serves them

- Everything is priced in energy (`src/ops/worth.ts`). The target is the compound that
  gains most per tick of lab time over what its ingredients are worth kept or sold.
  Without a market price for the product nothing is made.
- When nothing gains more than the tender costs, the tender empties the labs into the
  terminal and is let go.
- The tender is small: 4 CARRY for 3 labs, 2 a lab for more.
- It is hired only into a gap: nobody else may come due before the spawn is free again
  and its price is earned back. A spawn without such gaps leaves the labs unstaffed.
- `test/world/ops-react.test.ts` holds these claims in a working room.

## Where they go

Two neighbouring tiles for the tender have up to 12 tiles around them: 10 labs
(the RCL8 cap), the terminal and one way in. There is no fixed stamp. The search
tries every such pair around a terminal tile and keeps the one with most labs.

- **Labs go last**, on ground the extensions, spawns, links and lanes leave over,
  so nothing else in the base moves for them. Putting them beside the core first
  was tried: it pushed extensions out and failed 5 economy tests (less banked at
  RCL8, less upgrading, more rot).
- The terminal goes with the labs, as near the bank as that allows. The price is
  a longer haul between bank and terminal.
- The search runs once per room, from RCL6 (first terminal). It costs about 80 ms.
- The first two labs feed all the others, so every lab is within range 2 of both.
- A site is dropped if it blocks the way to a source, the controller or an exit,
  or makes that walk more than 4 tiles longer.

`node scripts/lab-layouts.js [--map W2N6]` surveys the captured rooms and draws them.
In 33 rooms all 10 labs fit; the terminal is 2 to 21 tiles from the bank, 7
typically. With the spawn on 165 random spots, 162 fit 10 labs, two fit 9 and 7,
and one pocket fits none.

## Limits

With one reaction at a time, 3 labs cannot fire more than once per 3 ticks, and
the 4-lab pattern needs a 6-tick period. This only binds on 5-tick reactions.

## Lessons

- Work a small remainder off step by step. Waiting for a full round of every lab
  deadlocks a chain whose raw minerals ran short.
- Load the ring strictly in order. Loading a later lab first livelocks.
- Clear a lab stuck with old contents before serving the ring. A stuck lab idles
  for the whole reaction; serving it costs one tick.
- Fetch the next reaction's minerals before the change.
- Small batches cost lab time at each change; 1000 or more per batch is cheap.
- A tender can die out of the terminal's reach. It hands its cargo to its relief.
- Keep the tender's two tiles off swamp when that costs no lab.
- Leaving useful leftovers in crowd labs as extra feeders measured as noise.

## Not covered

Buying minerals, bringing them from the storage to the terminal (`minHaul`, and the
mineral hauler between loads), building the terminal and labs, and boosting creeps.
The open work is in `test/backlog/README.md`, "Minerals, labs and market".

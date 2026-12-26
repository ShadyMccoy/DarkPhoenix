# Labs: every lab reacts, none is a permanent feeder

`src/ops/labs.ts` plans it (pure, no `Game`). It is **not wired into the live
bot**. `npm run sim:labs` runs it with real creeps on the real engine code in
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

## Limits

With one reaction at a time, 3 labs cannot fire more than once per 3 ticks, and
the 4-lab pattern needs a 6-tick period. This only binds on 5-tick reactions.

## Lessons

- Load the ring strictly in order. Loading a later lab first livelocks.
- Clear a lab stuck with old contents before serving the ring. A stuck lab idles
  for the whole reaction; serving it costs one tick.
- Fetch the next reaction's minerals before the change.
- Small batches cost lab time at each change; 1000 or more per batch is cheap.
- Leaving useful leftovers in crowd labs as extra feeders measured as noise.

## Not covered

Mining or buying minerals, terminal traffic, placing the labs on real terrain,
staffing the tender from the real spawn queue, boosting creeps, and the last 2
labs of RCL8.

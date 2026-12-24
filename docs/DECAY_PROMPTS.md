# Decay: causes and work prompts

Measured 2026-12-24 on master `6db311e` with `scripts/decay.js`. Each world is one
deterministic draw. Decay is energy lost from piles on the ground. Tombstone
decay and link tax were zero or small in every run.

## The evidence

Eight single-room worlds (RCL2–5, sources mid or far, 6000 ticks): 54,451
energy decayed, 4–11% of the harvest.

Three 3×3 worlds (one spawn, home W1N1 from RCL1, 12,000 ticks): 1,065,328
energy decayed, 44–62% of the harvest. That is 3 to 4.7 times what those runs
put to productive use.

| Cause | Single room | 3×3 | Where it starts |
|---|---|---|---|
| D1 Controller pile: more is delivered to the controller than is upgraded | 25% | 61% | `ops.ts` `runHauling`: drop beside `toNode` |
| D2 Drop-mining before the source container exists | 47% | 23% (home 13, remote 10) | `sites.ts` `sourceContainers`, `gainEt: 1` |
| D3 Spawn-side pile: haulers drop at the bank tile when the spawn is full | 9% | 15% | `ops.ts` `runHauling`: bank drop |
| D4 Haulers die of old age while still carrying energy | 12% | 2% | no lifetime check before loading |
| D5 Stalls: harvest goes on while productive energy stays flat | – | b and c: flat from 9000 to 12000 | spawn lockout (see `test/backlog` on `claude/great-einstein-o57159`) |

Pile size matters. In the 3×3 runs, piles over 2,000 energy account for 46% of
the decay; in single rooms, almost all decay is in piles under 500. Decay per
pile is `ceil(amount/1000)` per tick. That gives two different problems: one
huge pile at a sink that is fed but not drained, and many small piles that each
lose at least 1 per tick.

A measurement hole sits under D1 and D3. A hauler that drops its load books
`output = carried` (`ops.ts` near lines 661 and 671). So the ledger reports a
rotting pile as delivered, and the planner never sees its own over-delivery.

## How every prompt measures

```
npm run build
node scripts/decay.js rcl3-far 6000      # single room, ~50s
node scripts/decay.js grid-b 12000       # 3x3, ~200s
```

To race a change, run the same worlds on the champion bundle and on yours, and
compare `pileDecay`, `decayBy` and `productive` (upgraded + built; owner
2026-12-24: both count alike as productive). A change wins when waste falls and
productive does not, on at least three worlds. A single draw varies by ±20–30%.

---

## Prompt D0: ledger honesty for drop delivery (do this first)

> In DarkPhoenix (`master`, ops bot in `src/ops`), a hauler that drops energy on the
> ground beside its target reports the whole load as delivered (`runHauling` in
> `src/ops/ops.ts`: `output = carried` after `creep.drop`). This hides the
> controller and spawn piles, which are 25–76% of measured decay
> (`docs/DECAY_PROMPTS.md`). Make the fidelity line honest: energy put into a pile
> counts as delivered only when it is consumed. One way: book the drop against the
> pile, and book delivery when the consumer withdraws or picks it up. Another:
> report the pile's growth per window as an unplanned stock. Use the op-scenario
> skill. First write a failing world test in which upgraders are fewer than the
> haul supports, so the ledger's haul actual exceeds the upgrade actual while a
> pile grows. Pin the claim "delivered ≤ consumed + Δpile". Keep the op contract
> (score, run, measure) and the one ledger. No new loop paths. Gate:
> `npm run test:fast`, `npm run test:central`.

## Prompt D1: never deliver more to a sink than it burns

> In DarkPhoenix's ops planner (`src/ops/planner.ts`), the controller haul is sized
> from planned upgrade demand, not from the upgraders that are actually alive and
> working. In spawn-bound rooms (3×3 world in `scripts/decay.js`), the upgraders it
> plans are not bought, the bridge haulers are, and the controller pile reaches
> tens of thousands. That is 61% of all decay there (`docs/DECAY_PROMPTS.md`, D1).
> Fix it in the plan, not the runner: the haul into a sink is capped by the sink's
> staffed burn rate (live and spawning crew on that sink). A pile already at the
> sink counts as supply, so no haul is bought while it covers the burn horizon.
> Use the op-scenario skill. Write these first:
> (1) a world with 1 upgrader and a source sized for 3: the pile at the controller
> stays under a bound you derive from the burn rate;
> (2) a world seeded with a 5,000-energy controller pile: no bridge hauler is
> bought until it drains below the horizon.
> Recompute the expected values from the same modules the bot uses. Then race it
> with `scripts/decay.js` on grid-a/b/c and rcl2/3. The win condition is less
> `drop:haul @ home:ctrl` without losing productive energy.

## Prompt D2: price the source container from the decay it stops

> In DarkPhoenix (`src/ops/sites.ts`), `sourceContainers` offers every source
> container with a flat `gainEt: 1` ("no decay at the source"). Other offers are
> priced from today's ops, so the container loses on payback, and drop-mining runs
> for thousands of ticks. That is 47% of single-room decay and 23% in 3×3, remote
> rooms included (`docs/DECAY_PROMPTS.md`, D2). Price it from the physics: the
> expected decay of a drop pile, given the source rate and the pickup cadence of
> its haulers. Put the formula in `src/primitives.ts` with a pure test named for
> the lesson. Then claim that gain. Use the op-scenario skill:
> (1) a pure test that the container's payback beats a road and an extension at
> RCL2 with one source hauled;
> (2) a world test that the first container site at each staffed source is placed
> within N ticks of the miner arriving.
> Check remote sources too: `mine:no-container @ remote:source` is 10% of 3×3
> decay. Race with `scripts/decay.js`.

## Prompt D3: the spawn-side pile

> In DarkPhoenix, when the spawn and extensions are full, a hauler to the spawn
> drops its load on the bank tile (`runHauling`, bank branch, `src/ops/ops.ts`).
> At RCL4–5 and in the 3×3 world, that pile is 9–15% of decay
> (`docs/DECAY_PROMPTS.md`, D3). Two questions; answer each with a scenario
> before code:
> (1) Is the spawn haul sized to what the spawn spends? Measure spawn energy spent
> per window against the haul's delivered rate. If haul > spend, the surplus
> should go to the next sink in the ladder (build, then upgrade), not to a pile.
> (2) The bank container is offered with a flat `gainEt: 1` (`sites.ts`
> `bankContainer`). Price it as in D2.
> Use the op-scenario skill. A world test seeds full extensions and asserts that
> a loaded spawn hauler re-targets the next sink rather than dropping.

## Prompt D4: no hauler dies with energy

> In DarkPhoenix, every tombstone that carried energy came from a creep dying of
> old age (`ticksToLive` reached 0), mostly haulers. No runner checks the remaining
> life before loading. That is 12% of single-room decay (`docs/DECAY_PROMPTS.md`,
> D4). Make it a plan or contract rule, not a runner valve: a creep whose
> remaining life cannot cover the trip to its drop does not load. It either
> unloads where it stands into a store, or idles at the sink. Use the op-scenario
> skill. Write a world test: a hauler with 40 ticks left at a source 30 tiles from
> the spawn does not withdraw, and over 3000 ticks the energy in tombstones of
> haul creeps is 0. Gate: `npm run test:fast`, `npm run test:central`.

## Prompt D5: stalls that keep mining

> In DarkPhoenix's 3×3 world (`node scripts/decay.js grid-b 12000`), productive
> energy is flat from tick 9000 to 12000 while harvest continues and 147,000
> energy decays. The same happens in grid-c. Take the tick where productive stops
> rising and save the world there as a fixture (see
> `test/fixtures/3x3-t13001.json` on branch `claude/great-einstein-o57159` for the
> format). Write a narrow failing claim: within 300 ticks of that state, either an
> upgrader or a builder is alive, or nothing is being mined. Read the plan at that
> tick (`plan(sim, room).ops`) to find which decision locks out. Check the backlog
> on that branch first (Q01, Q02, Q05). The cause may already be there. Use the
> op-scenario skill.

## Prompt D6: decay as a planned cost

> After D0–D2 land: the planner prices ops by output, not by the decay its plan
> implies. Add expected decay as a cost in each score that ends in a pile (drop
> mining, drop delivery), using the D2 primitive. Then rank on net output. Pure
> tests first (`test/unit/ops-contract.test.ts` style). Then race with
> `scripts/decay.js` on all 11 worlds against the champion. Report the
> productive/waste ratio per world.

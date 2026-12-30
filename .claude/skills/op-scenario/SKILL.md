---
name: op-scenario
description: Build the scenario that proves an ops dev task — route the claim to the cheapest tier that can hold it, write it failing first, then implement against it. Use when starting any src/ops change, when a behavior needs proof in a real room (body sizes, staffing, which spawn/source/site it picks, placement), or when harvesting a parameter sweep into a permanent regression case.
---

# Proving an ops task with a scenario

Every dev task on the ops bot gets a scenario that proves it, written **before** the
code. Not because tests are virtuous — because without one the direction thrashes:
you cannot tell a fix from a coincidence, and "it still runs" is not evidence.

The unit of work is small and specific. Not "mining works" but *"at RCL4 with 10
extensions and the source 8 tiles out, the miner it spawns is the body the sizing
module derives."* Lots of those, one aspect each, developed in isolation — then they
integrate.

## 1. Route the claim to the cheapest tier

Push every claim as far down this ladder as it will go. A claim proven in 1ms must
never cost a 9-second world run.

| Tier | What it is | Cost | Holds claims about |
|---|---|---|---|
| **0. Pure** | call the function, no world at all | <1ms | scoring, sizing, pricing, ranking — the formulas |
| **1. Handcrafted world** | one exact room in FastSim | 0.1–10s | what the bot *decides in situ* |
| **2. Sweep** | bulk param grid, `scripts/scenario-kit/` | ~5s/516 | crash floor; data to harvest |
| **3. Integration** | mockup server, real engine | minutes | end-to-end, engine fidelity |

Tier 0 is the one people skip and shouldn't. Op scoring, body sizing, and site
ranking are pure functions of their inputs — `test/unit/sizing.test.ts`,
`upgrade-score.test.ts`, and the `ops goods` / `ops sites` suites in
`ops-contract.test.ts` all run with no bot bundle, no room, no ticks, and finish
in under a millisecond. If the claim is "the formula says X", it belongs there.

A tier-1 scenario's job is the part that only exists in a real room: **given this
world, did the bot actually choose the thing the formula says it should?** That is
a different claim from "the formula is right", and it is the only one worth paying
seconds for.

So: don't re-derive the formula in a world test. Recompute the expected value *from
the same module the bot uses* and assert the bot's in-world choice matches it.
Pinning a literal body in a world test duplicates the law in two places; when the
law changes, the duplicate lies.

## 2. Anatomy of a handcrafted scenario

Five parts. `test/unit/ops-bank.test.ts` and `ops-core-link.test.ts` are the
reference implementations.

```ts
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, opsBot, rangeTo, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };

// (1) THE SITUATION — exact objects, semantically parameterized.
function world(botFile: string, level: number, exts: number, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(exts),
    ...extra
  ]);
  return sim;
}

describe("ops core bank", function () {
  this.timeout(120000);
  const bot = opsBot("ops-bank");          // builds src/ops/main.ts for this suite

  // (4) THE CLAIM — named in the `it` string, as a sentence about behaviour.
  it("the first container is the bank beside the spawn", () => {
    const sim = world(bot.file, 2, 5);
    // (2) THE RUN — stop the moment it happens, don't burn the budget.
    assert.isTrue(runUntil(sim, 1500, () => find(sim, "container")));
    // (3) THE OBSERVATION + claim.
    assert.equal(rangeTo(find(sim, "container")!, SPAWN), 2);
  });
});
```

The fifth part is **the floor**: `assert.equal(sim.errors.length, 0)` on any
scenario that runs long enough to crash. It is a floor, never the point.

Notes on each:

- **Situation.** Hand-place the objects that make the situation; parameterize
  *semantically* (`level`, `exts`, `extra`) — not as a sweep grid. Computed
  placement is fine and normal (`extensions(50)` is a grid formula), which is why
  worlds are TS factories rather than data files.
- **The controller sits in rock.** In every captured real room its tile is wall and only 1 to 5 of the 8 tiles around
  it are open. `FastSim.addRoom`, `FastSim.loadSnapshot` and the mockup's `loadLayout` do the same to a controller you
  leave in the open (`test/sim/controllerRock.js`): rock behind it, open side toward the spawn, nothing you placed is
  buried. Need the terrain yourself, for a layout say? Call `seatController(terrain, objects)` and use its result. Put
  what you add later on the spawn's side.
- **Run.** `runUntil` exits early; a fixed 4000-tick loop costs 9 seconds every
  run forever. Use the shortest run that can prove the claim.
- **Observation.** Accumulate *across* ticks when the claim is about behaviour
  over time — a `Set` of link wirings, a `Map` of creep → tiles visited, counters
  for "ticks the controller link sat empty". Final state alone misses most claims.
- **Claim.** Put the sentence in the `it` string and the diagnostic in the assert
  message (`"controller link sat empty"`, `"no surplus ever reached the spawn"`).
  A failure should read as a statement about the bot, not about a number.

## 3. The variation table

Most ops aspects are a handful of semantic variations, each with its own expected
value. Write them as a table, one `it` per row, so a failure names the case.

```ts
const CASES = [
  { rcl: 2, exts: 0,  spot: 8  },
  { rcl: 4, exts: 10, spot: 8  },
  { rcl: 4, exts: 10, spot: 25 },   // same pool, longer walk
  { rcl: 7, exts: 50, spot: 8  }
];

for (const c of CASES) {
  it(`RCL${c.rcl} +${c.exts}ext, source ${c.spot} out: miner is the derived body`, () => {
    const sim = world(bot.file, c.rcl, c.exts, [{ type: "source", x: 25 + c.spot, y: 25 }]);
    assert.isTrue(runUntil(sim, 600, () => minerIn(sim)), "never staffed a miner");
    // Expected recomputed from the module the bot sizes with — not pinned by hand.
    assert.deepEqual(bodyOf(minerIn(sim)!), deriveMinerBody({ rcl: c.rcl, exts: c.exts }));
  });
}
```

Good variation axes, from real questions worth asking:

- **mining** — RCL × extension pool × spot distance → is the body the derived one?
- **upgrade** — does it staff upgraders at all, and how many at each energy level?
- **spawn** — does it work with two spawns? *Which* one does it use when spawn A is
  further from the work than spawn B?
- **placement** — where does the bank/storage/link land, in open rooms and cramped ones?

Keep the table hand-chosen and small. Each row should be there because it asks a
different question — the longer walk, the second spawn, the cramped corner — not
because it fills out a grid.

## 4. Claim kinds

Pick the kind first; it tells you what to observe.

| Kind | Question | How to observe |
|---|---|---|
| **size/shape** | is the body right? | find the creep, compare parts to the derived body |
| **existence** | did it staff the op at all? | `runUntil` a creep of that job exists |
| **selection** | which candidate did it pick? | read `plan(sim, ROOM).ops` — assert on the *decision*, not the outcome |
| **placement** | where did it build? | `find(sim, "container")`, then geometry (`rangeTo`) |
| **sustained** | does it keep X fed? | count bad ticks across the run, assert a ceiling |

Selection claims are the ones to reach for when you can: the plan is where the
decision lives, so reading `plan(sim, ROOM).ops` proves intent directly instead of
inferring it from downstream effects. `ops-core-link.test.ts` asserts on wirings
collected out of the plan, not on energy that eventually moved.

## 5. Isolate the aspect

A scenario should fail for *one* reason. Pin the dependencies the aspect relies on
rather than letting them fail first — the teller test tops the extensions up every
tick because it is testing the teller, not the filler:

```ts
for (const o of objects(sim)) {
  // Stands in for the extension filler, which the teller relies on.
  if (o.type === "extension") o.store.energy = 100;
}
```

Seeding a situation that normally takes thousands of ticks to reach is the same
move: `ops-bank.test.ts` discovers where the bank lands in a cheap early world,
then stands up a *second* world with a container already on that tile to test what
happens next. Don't make a scenario re-bootstrap the whole colony to reach the tick
you care about.

## 6. Write it failing first

Then confirm **it fails for the right reason**:

1. Run it before the code exists. It must fail on *the claim* — "expected [W,W,M]
   to deeply equal [W,W,W,M]" — not on a crash, a timeout, or `undefined`.
2. A crash or a `runUntil` that never fires means the *scenario* is wrong (bad
   world, missing dependency, too few ticks), not the code. Fix the scenario until
   it fails cleanly on the claim.
3. Only then implement. A test that went green without you ever seeing it red
   proves nothing about whether it can detect the bug.

## 7. Sweeps gather, they do not prove

`scripts/scenario-kit/` runs bulk parameter grids (`npm run investigate`,
`npm run test:scenarios`). Today their only claim is "nothing threw" across 516
shapes. That is a useful floor and bad proof — it requires no reasoning and finds
things by luck.

If you reach for a sweep, make it *measure*, or there is nothing to harvest:

- record something per scenario (e/t, CP, energy left lying around, ticks to first
  delivery, creeps spawned), not just pass/fail;
- look for **cliffs** — a discontinuity between adjacent params (fine at `d15`,
  broken at `d20`) is the interesting signal; a uniform field is not;
- **harvest**: take the interesting case and hand-write it as a tier-1 scenario
  with a real claim. The sweep found the case; the handcrafted scenario is what
  pins it so it stays fixed.

Adding a sweep topic: register it in `scripts/scenario-kit/topics.js` (room
builder, optional memory setup, `params` spec, pass-rate floor) and drop YAML under
`test/scenarios/<topic>/`. The `ops-scenarios` unit test picks up any registered
topic automatically — no new test file, no wiring.

## 8. The vocabulary

`test/sim/opsWorld.ts` holds the shared pieces, so a new scenario starts at the
situation rather than at boilerplate:

- `opsBot(label)` — bundles `src/ops/main.ts` for the suite; read `.file` in tests
- `BORDERED_TERRAIN` — 50×50, walled edges, open inside
- `extensions(n, {energy, level})` — the core layout's extension grid
- `runUntil(sim, ticks, done)` / `runFor(sim, ticks, watch)`
- `find(sim, type)` / `findAll` — constructionSites count as their structure
- `objects(sim)`, `plan(sim, room)`, `rangeTo(a, b)`

Grow this vocabulary when a third scenario needs the same piece — not before.

## 9. 1×10 diagnostic strips (multiple variations in one run)

When a question has 5–10 semantic variations (e.g., bank sizes, extension counts,
link vs. haul, filler saturation), pack them into a single FastSim world with
`test/sim/gymStrip.js` instead of reaching for `audit:3x3` or `decay.js`:

- Each case gets its own walled room (`W0N0`..`W9N0`), pre-seeded with a
  finished estate so the strip measures **one** dynamic.
- `runGymStrip` automatically tracks `cpEt`, `built`, `harvestedEt`, `spawnBusy`,
  `spawnIdleFull`, `rot`, `tombstoneDecay`, and `bodies` per room.
- Use `printTable` (with `BODIES=1` support) for a `<5s` CLI diagnostic script
  (`scripts/gym-<topic>.js`), then promote passing rooms into `test/world/`
  and leave failing ones in `test/backlog/`.
- Reference implementation: `test/sim/strip.js` + `scripts/gym-stock.js`.
- **Raids** (`npm run gym:invaders`, about a minute): `test/sim/raidGym.js` grows a colony, freezes it, and runs on
  with and without the raid, one world per case because a raid can stop the bot's whole loop. Add a case to `CASES`.
  Trust a loss only above the printed drift; use `--starts 3` before claiming a gain, `--long` for repeated raids.
  `test/sim/raids.js` holds the server's raid rules: `sendRaid` for one exact raid, `raidClock` for raids the bot's
  own mining brings on in a long run.
- **Spawns that wait for energy** (`npm run gym:hub`, 20 seconds): `test/sim/hubGym.js` splits a spawn's waits into bank
  empty, not carried yet and saving up, in small rooms and in the busy room of `board:v2`. `--float 1000` shows the most a
  reserve of that size could do. `npm run gym:filler` holds the bank full and drains the extensions as fast as spawns can.
- **Tower aim** (`npm run gym:towers`, half a minute): `test/sim/towerRange.js` puts towers and a raid in a room with
  no economy, on ten rungs; `-- --count` holds the raid and varies the towers (over a minute). Add a way of aiming to `test/sim/towerRules.ts`; `live` is the bot's own. Climb here
  first, then show with `gym:invaders` that the colony gains.
- **Source keepers:** `npm run gym:keeper` (`test/sim/keeperGym.js`) puts one grown
  home beside one keeper room, a world per case (RCL6-8, near/far, energy or mineral
  only, two live rooms). Raise `gain/t`: net value priced by `profit.js`, less that of
  the same home with no keeper room. Differences under 1 are noise; use `DRAWS=3`.
  Not modelled: invader raids (see Raids), and the need to scout (this gym runs without `fog`).
- **Walled sources** (`npm run gym:walled`, 7 seconds): `test/sim/walledGym.js` walls in a remote source as seen live
  and weighs what it and dismantling gave against the bodies hired for it. Add a wall pattern to `WALLED_CASES`.
- **Synthetic stress & when 1 room isn't enough** (e.g., spawn saturation or
  cross-room pressure): FastSim does not enforce map-gen limits — you can place
  **1–20 sources along a room's edge** or seed a 300k bank (`K01`) to stress
  spawn/filler/turnover dynamics in one fast room. When cross-room mechanics
  themselves matter, use a small 2–3 room cluster or a short 300–1,500-tick
  window from a frozen snapshot (`scripts/snapshot-3x3.js`).
- **Parameterize to find inflection points (ephemeral):** once you have a fast
  repro, sweep one or two axes (e.g. `1..20` sources, or `sources × distance`
  printed via `printMatrix` in `test/sim/gymStrip.js`) to gather evidence and
  spot the exact cliff where performance breaks down. Harvest only the cliff
  cases into permanent guards — don't keep giant discovery matrices in the
  permanent test suite forever.
- In a multi-agent swarm, follow `docs/SWARM.md`.

## Where things live

| | |
|---|---|
| handcrafted scenarios | `test/world/ops-<aspect>.test.ts` (run by `npm run test:central`) |
| pure-tier tests | `test/unit/{sizing,primitives,upgrade-score,ops-contract}.test.ts` (run by `npm run test:fast`) |
| shared vocabulary | `test/sim/opsWorld.ts` |
| 1×10 diagnostic strips | `test/sim/gymStrip.js` (reusable runner), `test/sim/strip.js` (stock), `scripts/gym-*.js` |
| sweep machinery | `scripts/scenario-kit/`, `scripts/investigate.js` |
| sweep data | `test/scenarios/<topic>/*.yaml` |
| swarm operating playbook | `docs/SWARM.md` |
| gate | `npm run test:fast` (tiers 0 and 2), `npm run test:central` (tier 1, central), `npm run test-integration` (tier 3) |

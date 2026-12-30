# Lending boosted creeps, and whether to pool for level 6 (experiments, 2026-12-30, nothing ruled)

What boosting does for a room's own upgraders is in `docs/MARKET.md`. This asks two more things: can one room's
labs serve the others, and is that a reason to push one room ahead?

- `node scripts/lend-boost.js` (5 s): one creep, the real engine code, boosted in one room and working in another.
- `node scripts/pool-boost.js` (1 s): arithmetic only, not the bot. Lab speed comes from `labTicks` in `src/ops/trade.ts`.

## Lending works, and distance hardly matters

The engine only lets a lab work in a room of our own at level 6. The creep may then go anywhere.
Points per energy over one life, 15 WORK, with body, lab energy and minerals (at `docs/MARKET.md` prices) counted:

| Works | none | GH | GH2O | XGH2O |
|---|---|---|---|---|
| at home | 0.91 | 1.19 | 1.35 | 1.42 |
| one room away | 0.91 | 1.18 | 1.34 | 1.39 |
| two rooms away | 0.90 | 1.16 | 1.31 | 1.36 |

Points round down for the whole creep each tick, so GH wants an even number of WORK parts: 15 give 1.46, not 1.5.

## Builders gain most per unit, but there is little to build

- At full speed: 1.5 (LH), 1.8 (LH2O), 2 (XLH2O) built per energy. LH takes two raw minerals, GH five.
- **Sipping:** the engine gives each boosted WORK part its whole bonus as soon as one energy per part is spent,
  though a part can burn five. A 10 WORK builder on 5 energy a tick builds 3.5 (LH) to 6 (XLH2O) per energy.
  Seen in `@screeps/engine` 4.3.4; `build.js` is the same in 4.4.4. Not tried on the live server. Upgrading has no such effect.
- Two self-feeding 10W10C10M builders raising a first spawn one room away: not done in 4,500 ticks (they die at
  14,500 of 15,000), 1,262 ticks with LH, 999 with XLH2O.
- Level 4 to 8 costs about 0.14M to build and 16.2M to upgrade. So builder boosts are for new rooms and for the
  labs themselves, not for the long climb.

## Pooling: the boost pays, the pooling hardly does

2x2 race, minerals at market price, in thousand ticks. The model without labs gives 1,234; the champion took 1,262.

| Plan | first level 6 | points by 200k | all level 8 |
|---|---|---|---|
| even, no labs | 135 | 9.10M | 1,234 |
| even, each room its own labs | 135 | 9.01M | 984 |
| even, first room lends | 135 | 9.15M | 1,033 |
| pool to 6, then lend | 64 | 9.45M | 1,018 |
| pool to 7, then lend | 64 | 9.43M | 1,006 |
| pool to 6, no labs | 64 | 8.89M | 1,238 |

- Boosting saves about 20%. Pooling to boost sooner adds 1% to 3% to lending, and loses to own labs by about as much.
- Why: level 6 is 1.8M of a room's 16.4M points, so every room is there in the first tenth of the race.
- Lending wins while the others are below 6: about 4% more points by 200k. It saves each of them 250k for a terminal and 3 labs.
- **GH, not XGH2O, at level 6.** Three labs keep 20 WORK parts on GH, or 5 on XGH2O. Six labs keep 60 on GH, more than the whole 2x2 burns.

## What decides it: minerals

- At twice the price boosting saves 7%, at three times it loses.
- 55 WORK parts on GH use 1.1 units a tick of each of Z, K, U, L and H, about three times what W8S26 alone would buy.
- A room has one mineral and needs level 6 to dig it. Making GH without the market takes five such rooms.
- The plain 2x2 race has only H and no market. `--market` adds one, next section.

## The 2x2 with a synthetic market

`npm run race:rcl8 -- --market 1` (or `sell`, `--depth <share>`; `test/sim/market.js`). Prices and volumes come from
the saved order books of 28-29 December, and assume we win a quarter of the trades. All four rooms start at level 6
below. Each row is one draw of 6,000 to 9,000 ticks, so 2% between rows is noise.

| Bot | points a tick | WORK parts upgrading boosted |
|---|---|---|
| no market | 56.7 | 0 |
| market, bot as it is | back to about 57 once the terminals stand | 0 |
| labs priced for our own boosts | 51.5 | 11 |
| the same, boosting only with 1,000 ticks left | 55.5 | 11 |
| the same, and the lab jam cleared | 57.5 | 18 |

- **The bot as it is never boosts here.** `labGainEt` counts only what can be made from minerals in stock and sold.
  No stock, no labs, so nothing is bought. The last three rows are a prototype that is not on any branch.
- **The lab jam** held one upgrader for its whole 1,443 ticks. Fixed on 30 December, see "The lab jam" below.
- **Boosting too late.** `BOOST_MIN_TTL = 100` boosts an upgrader about to die. GH pays back in about 420 ticks.
- **Fixed, it about breaks even.** 18 boosted parts give 9 points a tick. Energy sold and shipped takes 4.4,
  spawning 2.5 more. Only two of the four rooms had labs.
- **Why the other two had none.** W0N0: a road lies on the second lab's tile, and `labSite` takes that for blocked,
  though the engine allows a lab on a road. With roads ignored it starts its labs. W1N1: `computeLabSite` finds no room
  beside the terminal, which stands among extensions; not solved.

Whole races, one draw each, all rooms level 8:

| Race | tick |
|---|---|
| no market | 1,212,187 |
| market, bot as it is (four terminals, no labs) | 1,214,809 |
| market, prototype with the jam cleared | 1,210,712 |

A tie: 0.1% is far inside the noise. The model above promised 20%, with minerals without limit, labs in every room and
no extra spawning. The prototype race ran without the road fix and needed `--max-sim 700000`, since new labs hold back
the skips.

**Prices.** Buyers pay 148 credits for energy, but the seller ships it: at W8S26 that leaves 82 to 90. Offers are
shipped at our cost too. In all saves from 28 to 30 December, an offer of H, K, U, L or Z shipped to W8S26 cost more
than the top bid with its fee (U 84 against 64), so buying by bid is right. The races and tables above used an earlier
fit, with energy leaving 78 and U won at 0.58 a tick; counting only the hours U was watched, it is 1.04.

## The ceiling: minerals for nothing

What boosts could give if we had all the minerals we can use (owner 2026-12-30: develop how well we use boosts, apart
from what they cost). 2x2, rooms at level 6 or 7, one draw each.

**Perfect boosting** (`node scripts/boost-ceiling.js`, a minute): every upgrader is born boosted. Same energy, 57 a tick.

| Boost | none | GH | GH2O | XGH2O |
|---|---|---|---|---|
| points a tick | 57 | 83 | 101 | 114 |

**Through real labs**, terminals kept full, 4,000 ticks after 3,000 to settle:

| Bot | in the terminals | points a tick | WORK parts upgrading boosted |
|---|---|---|---|
| as it is, labs in two rooms | XGH2O | 82 | 29 of 53 |
| prototype, labs in three rooms | XGH2O | 91 | 37 of 54 |
| prototype, labs in three rooms | GH | 72 | 36 of 52 |
| prototype, labs in three rooms | raw minerals | 67 | 29 of 53 |

- With XGH2O at hand, the parts still plain are about what the room without labs (W1N1) burns.
- From raw minerals the labs are the limit: three keep 20 parts on GH, 10 on GH2O or 5 on XGH2O.
  So at three labs GH, then GH2O with what lab time is left. XGH2O is for ready stock, or for six labs and more.

**Whole climb** (`node scripts/pool-boost.js`, a model, not the bot), all rooms level 8, in thousand ticks:

| Plan | raw minerals | XGH2O ready made |
|---|---|---|
| no labs | 1,234 | 1,234 |
| each room its own labs | 803 | 734 |
| first room lends | 926 | 727 |
| pool to 6, then lend | 897 | 692 |

Ready compounds change the plan: one lab then serves all four rooms, so pooling to 6 and lending is best. From raw
minerals every lab counts, so each room wants its own.

## What each boost is worth

`node scripts/boost-worth.js` (1 s), arithmetic. One dose is 30 units and boosts one part for a life. Lab ticks are for three labs
and raw minerals. A miner or hauler saves body parts; the others get more done with the same energy.

| Job | Boost | does | energy per dose | lab ticks | energy per lab tick |
|---|---|---|---|---|---|
| builder, never idle | LH | 1.5x | 3,750 | 30 | 125 |
| wall repairer | LH | 1.5x | 750 | 30 | 25 |
| upgrader | GH | 1.5x | 750 | 74 | 10 |
| miner | UO | 3x | 188 | 20 | 9 |
| upgrader | XGH2O | 2x | 1,500 | 304 | 5 |
| miner | UHO2 | 5x | 500 | 78 | 6 |
| hauler | KH | 2x | 100 | 20 | 5 |
| any mover | ZO | 2x | 50 | 20 | 2.5 |

- **LH is best while there is work for it**, see the next section.
- **UO nearly ties with GH** and needs two minerals, not five. It is soon used up: all of a source's miner saves 0.25 energy a tick of 10.
- **UHO2 is enough for a miner:** one part then digs 10 a tick, all a source gives. XUHO2 saves nothing more there.
- XGH2O on upgraders, XUHO2 on miners and XKH2O on haulers together: about 123 points a tick in the 2x2, against 114 for XGH2O alone.
- Miners and haulers need smaller bodies from `src/sizing.ts` for boosted creeps, which it does not derive today.
- Fighting boosts multiply attack, ranged attack and heal by 2, 3 or 4; tough parts take 70%, 50% or 30% of the damage.

The table prices a boost by what it saves. That misses two things: what finishing sooner is worth (LH), and that a boost makes a creep
stronger than the extensions can pay for (UH).

## LH on builders: done sooner

2x2 raised from level 6 to the next level all at once, 6,000 ticks, builders boosted for free, upgraders plain. Two saved worlds.

| Points in 6,000 ticks | plain builders | LH builders |
|---|---|---|
| level 7 | 181k, 175k | 245k, 228k |
| level 8 | 42k, 36k | 82k, 95k |

- Level 7 has 126k to build. LH saves a third of that, 42k energy. The rest of the gain is that upgrading starts about 1,000 ticks sooner.
- It takes about 155 doses, so about 370 points each: builders build only 14% of their time. Per lab tick that is as good as GH.
- Each level comes once, so this is thousands of ticks in a race of 1.2 million. The bot does not boost builders yet.

## UH on hunters: a keeper room at level 6

`node scripts/boost-hunter.js` (seconds, the engine's own keeper).

- The cheapest hunter that beats a keeper (`hunterBody`) costs 2,770. Level 6 can pay 2,300, so today level 6 hunts none.
- With UH on its ATTACK parts it costs 2,090. In the engine 15 ATTACK, 1 HEAL and 17 MOVE dies at tick 11 plain; with UH
  it kills each keeper that comes for a whole life. With UH2O even a level 5 body does (1,780).
- UH is one lab step from H and U: 15 doses a hunter, 300 lab ticks of its 1,500.

The keeper gym with a copy of the bot that knows UH, hunters boosted for free, 2,500 ticks:

| Home | no keeper room | keepers, no boost | keepers, UH |
|---|---|---|---|
| level 6, points a tick (3 draws) | 12.9 | 13.6 (no hunt) | 20.1 |
| level 6, net value a tick (3 draws) | 13.9 | 14.6 (no hunt) | 17.7 |
| level 7, net value a tick (1 draw) | 18.2 | 30.6 | 41.3 |

- At level 6 the one spawn is the limit: it is busy 82% of the time, and 19 of 40 energy a tick are dug.
- At level 7 UH kills faster, so 40 of 40 are dug, not 30.
- Not counted: the UH itself (about 0.4 units a tick), the tender and the walk to the labs. The bot does not boost hunters yet.

## The lab jam

Found, reproduced and fixed on 30 December. `test/world/ops-lab-jam.test.ts` has all of it; every case failed on the bot before.

- **Waiting for nobody.** The tender was hired only when nobody else at all was wanted. Up to eight upgraders stood at the labs until
  then, 390 to 990 ticks. Now it comes before the next upgrader once a boost is asked for (`pickSpawn`), and nobody walks to a
  lab while there is no tender and nothing ready.
- **Pushed back.** The tender passed as a hauler, and those push others aside. It pushed boosted upgraders back onto its own tile.
- **Standing in its way.** Upgraders waited on the two tiles the tender works from. They now wait on another tile beside the lab, step
  on the tender's only when there is none and the boost is ready, and others walk round those tiles.

Points in 6,000 ticks, one level 6 room with GH in the terminal, nine layouts each (three in the last row):

| Energy in the bank | before | after |
|---|---|---|
| 20,000 | 70,100 | 68,900 |
| 50,000 | 103,900 | 109,700 |
| 300,000 | 298,200 | 338,800 |

The first row is a tie. In the 2x2 with XGH2O kept in the terminals, from two saved worlds: 76 to 85 and 78 to 86 points a tick; with
GH 58 to 57 and 70 to 70.

**Tried and dropped:** no boost when the trip to the labs costs an upgrader more points than the boost still adds. It lost 11% at
50,000 (three layouts, before the tender came sooner). When energy is short a trip costs little, as the energy stays in the bank,
while an upgrader that stays plain burns it for two thirds of the points.

## Left out of the model

The opening, second spawns (which favour pooling), spawn time, remotes, market depth, and mixing two boosts.
Differences under about 3% between plans mean nothing.

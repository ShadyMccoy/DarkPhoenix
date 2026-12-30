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
- The 2x2 race has only H and no market, so no race can show any of this yet.

## Left out of the model

The opening, second spawns (which favour pooling), spawn time, remotes, market depth, and mixing two boosts.
Differences under about 3% between plans mean nothing.

# Market design (draft, nothing ruled or built)

The goal: a room can earn credits by selling what it has spare, and the colony spends
them wherever they help most. Credits belong to the account, so they cross any distance
for free. Goods do not.

## What the bot does today

It only sells, and only by accepting other players' buy orders, so it always pays the
shipping. `src/ops/worth.ts` already holds two pieces of this design:

- `usualWorth`: the middle day of the 14-day price history.
- `keepWorth`: a unit is worth less the fuller the stock, down to nothing at 50,000.

It never posts an order, never buys, and never checks that a trading path exists.

## The pricing rule

**1. Blend.** Start between the shard price and the regional price:

    fair = w * regional + (1 - w) * shard        w = n / (n + k)

`n` is the number of offers within 20 rooms, `k` how many of them it takes to be trusted
as much as the shard price. Starting guess: `k = 5`.

**2. Cap.** Regional and shard prices may differ by at most the shipping cost between
them, about 70 credits a unit at 20 rooms (energy at 144). Cheap goods are therefore
regional and expensive goods nearly global.

**3. Tilt by stock.** The fuller we are, the less a unit is worth to us:

    value = fair * (1 - tilt * (stock - target) / scale)
    sell at value * (1 + margin)        buy at value * (1 - margin)

`scale` is the target, or a fixed amount for goods we never use. Starting guess:
`tilt = 0.2`, `margin = 0.08`. This generalises `keepWorth`; it must replace it, not sit
beside it. Selling must stay at least 10.5% above buying, because each side pays a 5% fee.

**4. Target by speed, not by value.**

    target = own use + expected sales, over the days it takes to restock

capped by a share of our credits and a share of the terminal's 300,000 units.

## How orders behave

- Posting costs 5% of price times amount. Raising a price costs 5% of the increase;
  lowering is free with no refund.
- An order expires after 30 days and refunds the fee on what is unsold. Cancelling does not.
- So: small orders, start a little high, step down, and move only when several percent off.
- Accept someone's bid when it beats our own value after shipping, or when space runs out.

## What the data says so far (28 December, under one day)

- The daily average hides two markets. O averages about 300 with a spread of 150: some
  units change hands almost free, others dear. The average is not a price to post at.
- Within 20 rooms of W8S26 there are only 2 to 4 offers per mineral, mostly dearer than
  the shard's cheapest. That favours posting sell offers.
- Saving every 6 minutes catches 82-94% of trades in energy, O and X, but 24% in L and K.

## Our room

W8S26 is at level 5 with no terminal, which needs level 6. Its mineral is **Z**, whose
average fell from 86 to 10 credits in two weeks. Today the best bid is about 2, while
shipping one unit a single room costs about 5. **Raw Z is not worth selling right now.**

Zynthium bars sold for about 760 over the past week. One bar takes 5 Z and 2 energy,
roughly 300 credits of input at today's prices. That needs a factory, at level 7.

## For the owner to rule on

| # | Question | Recommendation |
|---|---|---|
| 1 | Post our own orders, or only accept others'? | Both; posting is the default |
| 2 | Buy as well as sell? | Sell first; buy once selling has earned the credits |
| 3 | Is the tilt smooth, or hard low and high lines? | Smooth |
| 4 | How many credits may be tied up at once? | At most a quarter of the balance |
| 5 | Mine raw Z to sell at level 6? | No, unless its price recovers |

## Proposed acceptance test

Replay the rule against the saved order books in `records/market/`. It passes if it earns
more, after fees and shipping, than today's accept-only selling from the same stock. The
replay counts a sale only when a rival offer at our price or dearer was really taken.

## Order of work

1. Collect data until 31 December.
2. Build the replay and tune `k`, `tilt` and `margin` on part of the data, test on the rest.
3. Only then write the op, with the trading-path check (`Game.map.hasTerminalConnection`).

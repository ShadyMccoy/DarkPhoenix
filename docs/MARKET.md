# Boosted upgrading, paid for by the market (draft, nothing ruled or built)

**The idea:** use the labs to make our own upgraders stronger, and use the market to pay
for it. Sell what is spare, buy the missing ingredients, boost our upgraders first, and
sell boosts with whatever lab time is left.

Credits belong to the account, so they cross any distance for free. Goods do not.

## Why our own upgraders come first

A boosted worker upgrades more without using more energy, and unlike a boost buyer, our
controller never stops wanting more. Per WORK part, for a life of 1,500 ticks, at 30 units:

| Boost | Effect | Energy saved per unit | Ingredients per unit, in energy | Net gain per WORK part, per tick | Labs per WORK part |
|---|---|---|---|---|---|
| GH | x1.5 | 25 | 6 | 0.37 | 0.10 |
| GH2O | x1.8 | 40 | 11 | 0.58 | 0.24 |
| XGH2O | x2 | 50 | 15 | 0.68 | 0.56 |

Net gain also takes off the 20 energy a lab spends per part. Ingredient prices are 14-day
averages with the 5% buying fee, and energy is bought at 151 credits.

**At W8S26.** The plan upgrades at about 17 energy a tick, so about 17 WORK parts. Level 6
gives 3 labs, which is not enough to put GH2O on all of them. The best mix is GH2O on
about 9 parts and GH on the rest: **about +8 energy a tick, net,
if we can sell energy at about 137 credits, and +5.5 if we accept today's bids.** The bids
leave only about 83 credits per energy spent, because the seller pays the shipping.

A source gives 10 gross. After its miner, hauler, roads and container it nets roughly 8 to
9 at home and less in a remote room, so this is worth between two thirds of a source and a
whole one. Still to come off: the lab tender (about 0.4) and the time upgraders spend getting boosted.

For comparison, at a guessed 10% share of the market: selling boosts from 3 labs earns 2 to
4 a tick, and buying low to sell high earns about 0.5.

## Other uses

- **Building (LH, LH2O):** the best return of all, 125 to 200 energy saved per unit against
  a cost of 3 to 10, but only while there is something to build.
- **Hauling (KH):** about break-even in energy. Worth it only when the spawn is the limit.
- **Harvesting (UO), repair:** small for us. Leave out.

## What it needs

1. **A worth for our own use.** `chemistry.ts` picks the compound that gains most, but
   values it only at market price. Its worth should be the higher of the market price and
   what it saves us: 40 energy for GH2O, for as many units as our upgraders will use.
2. **A boosting step.** Nothing in `src` boosts a creep. A new upgrader must stop at a lab
   holding 30 units and 20 energy per WORK part before it starts. The labs currently all
   react, so the lab plan must set one aside while that happens.
3. **Buying ingredients.** GH2O takes 2 H and one each of O, Z, K, U and L. Our own Z covers
   its share. The rest, for the mix above, costs very roughly 9 million credits a day.
4. **Selling to pay for it.** Today's bot only accepts bids. It must also post offers.
5. **A path check.** `Game.map.hasTerminalConnection` before counting on any order.

Buying straight from the market also works for a start: GH costs about 13 energy a unit when
paid for by accepting energy bids, against the 25 it saves. That needs a terminal and one lab, and
proves the boosting step before the chemistry.

## Pricing our orders

- **Fair price:** `w * regional + (1 - w) * shard`, with `w = n / (n + k)`, `n` the offers
  within 20 rooms, `k` about 5. The gap between the two is capped at the shipping cost.
- **Tilt by stock:** `value = fair * (1 - tilt * (stock - target) / scale)`. This replaces
  `keepWorth`, which already does a simpler version.
- **Margin:** selling must stay at least 10.5% above buying to cover both 5% fees.
- **Target:** what we use, plus what we expect to sell, over the days it takes to restock.
- **Fees:** raising a price costs 5% of the increase, lowering is free. An order that
  expires after 30 days refunds the fee on what is unsold; cancelling does not. So post
  small orders and move them only when several percent off.

## What is uncertain

- **Prices.** Daily averages mix near-free dumps with dear sales. O averages about 300 with
  a spread of 150. What we would really pay is not yet known.
- **Where the credits come from.** Our own mineral is Z, which fell from 86 to 10 credits in
  two weeks and is not worth shipping. The real choices are selling energy or boosts. The
  table above prices energy at 151 credits, which is what buying it costs. Selling it into
  bids brings only about 83, and then GH costs 11 energy to make, 13 to buy, and GH2O 20.
- **Upgrader time.** The gain assumes boosted creeps work nearly all their lives.

## For the owner to rule on

| # | Question | Recommendation |
|---|---|---|
| 1 | Our own upgraders before selling boosts? | Yes |
| 2 | Start with bought GH, before making any? | Yes, as the first proof |
| 3 | Pay by selling energy, boosts or both? | Energy at first, boosts once labs run |
| 4 | Buy goods only to resell them? | No, too small to matter for now |
| 5 | Credits tied up in orders at once? | At most a quarter of the balance |

## Proposed acceptance tests

- **Boosting:** the same room run with and without GH, on the same energy. The boosted one
  must upgrade at least 40% more per unit of energy spent on upgrading (50% is the ideal).
- **Pricing:** replayed against the saved order books in `records/market/`, it must buy the
  ingredients for less than accepting the cheapest offers would, shipping and fees included.

## Order of work

1. Until 31 December: collect prices. W8S26 needs about 3 more days to reach level 6, which
   allows a terminal and labs.
2. Boosting step, with bought GH.
3. Own-use worth in the chemistry, then making GH and GH2O.
4. Posting offers and bids with the pricing rule.

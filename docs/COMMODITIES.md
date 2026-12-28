# Commodities: rough estimate (parked)

Prices: shard0 market API, 2026-12-28. Recipes: `screeps/common`
`lib/constants.js`. A rough pass, not a plan.

## What it is

Mine highway deposits and minerals, combine them in a factory (RCL 7, one per
room), sell the result for credits. Factory levels 1-5 need a power creep.

## Estimate

Whole chain from raw materials, gain per tick of factory time, in energy
(credits divided by the energy price).

| Item       | Factory level | At best buy offer | At 14-day average |
|------------|---------------|-------------------|-------------------|
| Alloy      | 0             | 16                | 6                 |
| Tube       | 1             | 3                 | 4                 |
| Fixtures   | 2             | 8                 | 4                 |
| Frame      | 3             | 12                | 6                 |
| Hydraulics | 4             | 26                | no trades         |
| Machine    | 5             | 45                | 96 (few trades)   |

For scale, a room's two sources give 20 energy per tick.

Upper limits: leaves out mining trips, hauling, market fees and power creep
costs, and assumes every mineral is available.

## Conclusions

- High sale prices are mostly ingredients. Only levels 4-5 clearly pull ahead,
  with the fewest buyers and the largest investment.
- Buy offers are shallow: the best alloy offer took 1,500 units, the next were
  about 40% lower.
- Deposits slow as anyone mines them, and sellers share the buyers, so
  competition cuts the gain.
- If picked up, start with alloy: no power creep, and it tests the whole
  mine, craft, sell loop.

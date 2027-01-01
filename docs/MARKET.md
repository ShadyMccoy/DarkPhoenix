# Boosted upgrading, paid for by the market (draft, nothing ruled, partly built)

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
2. **A boosting step.** Built, see "What is built".
3. **Buying ingredients.** GH2O takes 2 H and one each of O, Z, K, U and L. Our own Z covers
   its share. The rest, for the mix above, costs very roughly 9 million credits a day.
4. **Selling to pay for it.** Today's bot only accepts bids. It must also post offers.
5. **A path check.** `Game.map.hasTerminalConnection` before counting on any order.

**Ready-made GH cannot be bought.** In an hour of close watching there was not one offer and
not one trade, and it traded on only 5 of the last 15 days, at anywhere from 226 to 3,658
credits. We have to make it: ZK and UL, then G, then GH. The first proof is one small batch.

## The trading framework

Everything is measured in energy, as in `src/ops/worth.ts`. One rule drives it: **trade when
a unit is worth more on the side it moves to, after all costs.**

### 1. What one more unit is worth to us: `V`

For each good and room, line up its uses from best to worst, each with a worth per unit and
units per day, then resale last. `V` is the worth of the first use not yet covered by stock.
So `V` falls as stock grows, and no separate low and high lines are needed. Past the last
use and what we can expect to resell, `V` is zero.

### 2. What a credit is worth: `c`

Credits are one more good, held by the account instead of a room. Bids for energy give about
83 credits per energy spent; posted bids of ours would pay about 142 per energy received.
So `c` lies between 1/83 when credits are short and 1/142 when they are plentiful, and
slides between the two with the balance.

### 3. The five moves

`p` is the price, `ship` the energy to move one unit between the two rooms.

| Move | Gain per unit | Who ships | Speed |
|---|---|---|---|
| Accept a bid (sell) | `p*c - ship - V` | us | now |
| Post a sell offer | `0.95*p*c - V` | them | waits |
| Accept an offer (buy) | `V - p*c - ship` | us | now |
| Post a bid (buy) | `V - 1.05*p*c` | them | waits |
| Send to our own room | `V there - V here - ship` | us | now |

Only moves with a positive gain are considered. Accepting and sending use the terminal, which
then waits 10 ticks. Posted orders do not, so they are limited by credits instead.

### 4. What price to post

Pick the price with the most **gain per unit times units filled per day**. The fill rate at
each price comes from the saved order books, counting nearby fills more, and falling back to
the whole shard when there are few. The average price is never used: it mixes two markets.

### 5. How much

    target   = daily use * days a posted bid takes to fill, plus a safety margin
    to buy   = target - stock - already on order
    to sell  = stock - target

Accept someone's order instead of waiting when we would run out first, or when space or
credits run out first.

### 6. Looking after posted orders

- Bids start low and step up. Raising costs 5% of the increase only, so this loses nothing.
- Sell offers start near the chosen price and step down. A cut gives no fee back.
- Move only when the best price has shifted by more than about 5%.
- Do not cancel; let an unwanted order expire, which refunds the fee on the unsold part.
  Cancel a bid only if we must not receive the goods.

### 7. Limits

- Keep a credit reserve; at most a quarter of the balance in open bids.
- Keep shipping energy in the terminal, and a share of its 300,000 units per good.
- No order counts without a trading path (`Game.map.hasTerminalConnection`).
- The game allows 300 open orders and 10 accepted deals a tick.

### 8. Worked through, 28 December (credits short, `c` = 1/83)

| Good | `V` | Cost or price now | Move |
|---|---|---|---|
| H | 23, inside GH | about 5 at 375 | Post a bid, up to our daily need |
| L | needed for GH | under 1 at 15 | Post a bid |
| Z | needed for GH | we mine it | Keep; selling costs more to ship than it earns |
| X | 12, by resale | about 9 at 700 | Skip while credits are short |
| GH | 25 | none for sale | Make it |

### 9. How it fits the bot

One pure module gives `V`, `c` and the gains; it extends `worth.ts` and replaces `keepWorth`.
The moves become op kinds beside today's `sell`: `buy`, `post` and `send`. Each promises
goods and credits, and the ledger compares that with what was given. Open orders are read
from the game, so nothing new is stored in Memory.

### 10. What is built

`src/ops/trade.ts` holds `V`, `c`, the gains of the five moves, and what boosts and their
ingredients are worth. Four moves are wired in: posting bids, accepting bids (energy and surplus minerals/compounds),
posting sell offers, and accepting sell offers for raw boost ingredients (`buy` op, `bestRawOfferBuy`).
Inter-room mineral/compound `send` (`src/ops/boostShare.ts` + `runMineralSharing` in `src/ops/main.ts`) now gates
and ranks sends by `gainOf("send", ...)` using `V/c` valuations (`marketHistory`, `boostSendWorth`, `T2_TO_T3`).
`chemistry.ts` now uses `V/c` tranche pricing with thin-compound protection (`isThin` + live bid depth) and
shipping-net liquid floors; `bestSale` (`worth.ts`) also skips sparse historical averages for thin surplus so live
bids are accepted. `keepWorth` still serves as the liquid stock-fill curve in `worth.ts`.

The lab planner now counts what a boost saves our own upgraders (`upgraderUses`): two lives of
30 units for every WORK part, less what stronger boosts in stock cover. It makes GH first, then
turns it into GH2O for the difference, and stops when they have enough. The terminal does not
sell that stock to a bid that pays less than it saves.

The boosting step (`boostState` in `src/ops/planner.ts`, `runUpgrading`) takes the strongest boost
in stock that covers a whole upgrader. The lab tender loads one lab, the upgrader walks to it and
is boosted, and the other labs go on reacting when at least 3 are left. A step on the way to the
goal is not used up while the labs still need it. The `minHaul` op brings minerals and energy
from the storage. Level 8 is no exception: its cap of 15 a tick is on the energy spent, and the
points of a boost come on top.

In the simulator (level 6, 3 labs, bank held steady, 1,500 ticks) a room with GH got 1.46 points
per unit of energy spent on upgrading, against 1.00 without, with 92% of the upgraders' WORK
parts boosted. Energy for the bodies, the labs and the ingredients is not in that figure.

The ledger counts "control" as energy spent, so a boosted upgrader's plan and actual still
match. Only the room's expected points are raised, by the boosts the crew at work carries.

**Which boost** (`shopForBoost`). Making and using are separate. An upgrader takes the strongest
boost in stock, wherever it came from. What to make depends on lab time and stock, never
on the room's level: the boost with the most gain in all, counting only the units the labs can
add before they are used up. WORK parts the labs keep boosted, with no stock to start from:

| Boost | Effect | 3 labs | 6 labs | 10 labs |
|---|---|---|---|---|
| GH | 1.5 | 20 | 60 | 100 |
| GH2O | 1.8 | 10 | 25 | 42 |
| XGH2O | 2 | 5 | 11 | 18 |

So from nothing 3 labs make GH, 6 GH2O and 10 XGH2O, while 3 labs that are given GH2O buy X and
make XGH2O. All of these end with boosted upgraders in `test/world/ops-buy.test.ts`.

**Buying** (`shopFor`, `bestRawOfferBuy`, and the `bid` / `buy` ops). The bot buys the raw goods of that boost,
as much as two lives of our upgraders still need, less what is in stock, covered by our active home extractor
(`localMineralCover`), or half made. One order stands per good. Raw minerals are taken to be always available, by
market or by mining (owner, 2026-12-29), so one in stock is worth what it costs to buy again.

- *Price.* Just over the first bid that leaves no more than 5,000 units ahead of us, but never
  more, fee included, than accepting the cheapest offer costs. It reads the live book. The
  5,000 was picked on the first 60% of the saved books, and still filled on the rest.
- *Accepting offers (`buy` op).* For raw boost ingredients only (never ready-made compounds),
  accepts a standing sell offer immediately when it beats posting a bid (`<= bidCost`) or when
  local stock is `< BATCH` with no standing bid book, deducting the bought amount from `planBids`
  and keeping `BOOST_FUEL` safe.
- *Amount.* Open bids take at most a quarter of the balance. Nothing is bought when the
  ingredients cost more than the GH saves, or when one of them has no price.
- *Fees.* It raises a bid whenever the rule says so, and lowers it only past 5%.
- *Paying.* When credits are short it sells energy to the best bid, if the credits gain more
  than the energy. On 29 December the account held 12.8 million, so this would not start yet.
- *Energy in the terminal.* `minHaul` brings what the boosting lab needs, and 12,000 while energy
  is being sold. `runBuying` and `runOffering` guard `BOOST_FUEL = 2000` (canceling open energy sell
  offers if terminal energy falls to `<= BOOST_FUEL`). If the bank is empty the upgraders wait for it.

`node scripts/market-buy-replay.js` runs that rule over the saved books, all fees included:
524 credits for one GH by our bids, 1,203 by the cheapest offers (0.44 of the price). It
assumes we win a quarter of the units sold at our price or less. At a twentieth the price is
still 0.45, but U then fills 2,000 a day where 17 WORK of upgraders use 6,700. U and Z rest on
only 12 saves.

Still open:

- Ready-made boost compounds are not bought (live liquidity is negligible).
- The rate at which real sellers take our bids is a guess until it has run live.
- Fast first-dose batching (`docs/attempts/first-dose-batch.patch`) is parked pending owner call on `boost-upgrade-gh` post-window scoring.

Ruled (owner, 2026-12-29): buying more than is needed at once is fine within reason, since it will
be of use later and there is room for it. A full bank makes the bot buy for a peak of upgraders:
in the simulator about 1,100 of 2,900 units of each good were unused when boosting began. The
quarter of the balance is the limit.

Fixed (2027-01-01, `THIN-CHEM` + `WORTH-THIN-SALE` + `ORE-CAP-AND-RESALE`): thinly-traded compounds
(`< THIN_VOLUME`) no longer use sparse historical averages (e.g. `GH ~2,800`) in `chemistry.ts`,
`bestSale`, or `wouldSell`/`planSale`.

`node scripts/market-replay.js` runs it over the saved books. First result, 28 December:

- An energy sold gave 81 to 104 credits over the day, about 95 in the middle.
- GH2O is worth 39 energy. Its ingredients cost about 23 by accepting offers at once.
- With bids for H, U, L and K and accepted offers for O, they cost about 13 to 14.
- Bids for H near 374 fill enough once H is saved every 6 minutes. A bid for O does not:
  its sell offers are cheaper than its best bids.
- A bid must follow the market. K at 73.9 stopped filling when others began to pay 80.

## Minerals of the keeper core (draft 2027-01-01, nothing ruled)

**The idea (owner, 2027-01-01):** a unit of the right mineral can be worth several times a unit of
energy, and takes the same effort to carry. So judge every good by the credits it leaves after
shipping, and dig the best first. Minerals are what we sell; energy is what we grow on.

All sums here are on paper. No gym has run them. Prices are mean daily averages for 26 to 31
December, which mix dumps with dear sales, so use them to rank goods, not to set a price.

### Worth after shipping

Sending one unit `d` rooms costs `f = 1 - e^(-d/30)` energy, whatever the good. Energy sold at price
`e` therefore keeps `e / (1 + f)`, and a mineral sold at `p` keeps `p - f * e / (1 + f)`.

| Good | Price | Kept at 10 rooms | Kept at 30 | At 30, against energy |
|---|---|---|---|---|
| X | 794 | 763 | 740 | 8.6x |
| H | 414 | 383 | 360 | 4.2x |
| O | 299 | 268 | 245 | 2.9x |
| Energy | 140 | 109 | 86 | 1x |
| K | 66 | 35 | 12 | 0.1x |
| U | 53 | 22 | -1 | none |

This is for a room with energy to spare. Energy bought from 30 rooms away costs `e / (1 - f)`, about
380 a unit, so a room short of energy should dig energy first.

### A roaming crew

- The refill (50,000 ticks) limits a deposit, not the crew: strip one and move to the next.
- 40 WORK digs 6.7 a tick, so 70,000 takes 10,500 ticks. One core keeps about one such crew busy.
- Only the mineral's own keeper has to be beaten, and only while digging.
- Digging minerals never brings a raid: the engine counts only energy dug (`harvest.js`, 4.3.4).
- The centre room has no keepers, and its extractor is already there.

Credits kept per CPU, for H sold 30 rooms away, a 150-tick round trip, guards left out:

| Miner | Hauler | Credits per CPU |
|---|---|---|
| energy, 13 a tick | 1,600 | 2,500 |
| H, 40 WORK | 1,600 | 15,000 |
| H, 40 WORK with XUHO2 (x7) | 1,600 | 18,500 |
| H, 40 WORK | 6,600, with XKH2O (x4) | 38,000 |
| H, 40 WORK with XUHO2 | 6,600, with XKH2O | 68,000 |

Carry boosts add no weight, so the hauler is no slower. Both boosts together nearly strip 70,000 in one
creep life. They cost about 4 million credits in ingredients against about 25 million of H, and save about
1,200 CPU: worth it only when CPU is the limit and other deposits are waiting. K and U, not worth
shipping, are ingredients of these two.

**Volume is small.** Our core's H and O come to about 1,500 credits a tick before crew costs, or about 11
energy a tick at the market price. The core's energy is 360 a tick.

### Our core (live map, 2027-01-01)

| Room | Mineral | Left | Room | Mineral | Left |
|---|---|---|---|---|---|
| W6S24 | O | 70,000 | W5S24 | H | 70,000 |
| W4S24 | K | 35,000 | W6S25 | U | 70,000 |
| W5S25 (centre) | O | 35,000 | W4S25 | H | 3,852 |
| W6S26 (stronghold) | H | 70,000 | W5S26 | K | 70,000 |
| W4S26 | H | 35,000 | | | |

### What the bot does already

- It mines keeper-room minerals when the crew and the guard cost less than the mineral is worth
  (`planMineralFor` and `skMineralPays` in `src/ops/planner.ts`), and posts sell offers (`offer` op).
- **Policy (owner, 2027-01-01):** market value is always **effective price net of shipping**, never
  list price. `trade.ts` already enforces this for order matching (`energyBidNet`, `offerCost`,
  `takeBidNet`), and `planMineralFor` / `skMineralPays` now use `effectiveWorth` (max of best standing bid
  net of `shipShare(range)` and historical `usual * credit - shipShare(30)`, clamped >= 0).
- It takes keeper minerals in descending effective worth order (with `labChoice.inUse` included), and stops a mineral at 50,000 in stock.

### Still open

1. How much CPU we have to spare. It decides whether credits per CPU is the right measure yet.
2. Whether O can be sold: its only bid on 1 January was 0.06, so it depends on our posted offers being taken.
3. Whether a level 6 room beats the mineral's keeper, and what that guard costs.
4. Whether `effectiveWorth` + descending effective-worth ordering earns more in `gym:keeper --boost --market` (`MIN-NET` in `test/backlog/README.md`).
5. ~~`rank:rooms` leaves these minerals out.~~ **Done (`RANK-MINERALS`, `202efa0`):** `liveWorld()`, `scripts/rank-rooms.js`, `roomRank.ts`, and `imagine.ts` now use shipping-net `effectiveWorth` and include reachable SK and keeper-centre minerals.

## What is uncertain

- **Prices.** Daily averages mix near-free dumps with dear sales. O averages about 300 with
  a spread of 150. What we would really pay is not yet known.
- **Where the credits come from.** Our own mineral is Z, which fell from 86 to 10 credits in
  two weeks and is not worth shipping. The real choices are selling energy or boosts. The
  table above prices energy at 151 credits, which is what buying it costs. Selling it into
  bids brings only about 83, and then at average prices GH costs 11 energy to make and GH2O 20.
- **Upgrader time.** The gain assumes boosted creeps work nearly all their lives.

## For the owner to rule on

| # | Question | Recommendation |
|---|---|---|
| 1 | Our own upgraders before selling boosts? | Yes |
| 2 | Start with GH alone, before GH2O? | Yes: it cannot be bought, but one small batch proves the boosting step |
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
2. Own-use worth in the chemistry, and a first small batch of GH.
3. Boosting step with that batch, then GH2O.
4. The trading framework: worths first, then `buy`, `post` and `send`.

---

## Colony dark pool and room credit accounts (draft 2027-01-01)

**The idea (owner, 2027-01-01):** replace separate emergency-mineral sharing (`boostShare.ts`),
terminal energy feeds, and uniform `1 / buyingRooms` market budgets with one **internal dark pool**
backed by **per-room credit accounts** (`src/ops/darkPool.ts`). Every terminal room trades all
resource types (`energy`, raw minerals, lab intermediates, finished boosts, and bars/batteries)
on the same credit yardstick. Internal fills use `terminal.send` (0% fee); residual supply and
demand fall through to `Game.market` (5% order fee).

### 1. Room credit accounts and zero-sum treasury

Each terminal room $i$ holds an internal account `(balance, floor, target, ceiling, dripWeight)`:

| Parameter | Meaning | Tuning effect |
|---|---|---|
| `balance` ($b_i$) | Room's current internal credits | Rises on internal/external sales; falls on purchases |
| `floor` ($L_i$) | Credit limit (minimum balance) | **Negative** ($-500\text{k}$): overdraft line so a fast-leveling room draws imports. **Positive** ($+500\text{k}$): reserve floor ("negative spending limit") inducing a donor room to sell |
| `target` ($W_i$) | Comfort headroom above `floor` | Span over which the room's credit rate slides from `short` to `rich` |
| `ceiling` ($U_i$) | Optional cap above which excess sweeps to Treasury | Turns RCL 8 / mineral rooms into steady credit generators |
| `dripWeight` ($w_i$) | Share of Empire Treasury drip | Sustains continuous feeding of priority growth rooms (`empire.ts` focus or manual weight) |

**Colony-wide conservation:**

$$\text{treasury} + \sum_i b_i = \text{Game.market.credits}$$

- **Internal fill** ($q$ units from $S \to B$ at $p_{\text{dark}}$): $b_S \leftarrow b_S + q \cdot p_{\text{dark}}$ and $b_B \leftarrow b_B - q \cdot p_{\text{dark}}$ ($\Delta \sum b_i = 0$, no 5% fee).
- **External fill / fee**: credited to or debited from the room whose terminal executed or posted the order.
- **Sweep & drip** (`stepTreasury`): sweeps $\max(0, b_i - U_i)$ into `treasury` and drips `treasury` out to rooms by `dripWeight`, keeping total empire credits strictly balanced.

### 2. Local credit rate $c_i$

Let headroom $h_i = b_i - L_i$. Extending `creditRate` (`src/ops/trade.ts`):

- For $0 \le h_i \le W_i$: $c_i$ slides linearly from $c_{\text{short}} = 1 / \text{soldAt}$ down to $c_{\text{rich}} = 1 / \max(\text{soldAt}, \text{boughtAt})$.
- For $h_i < 0$ (below a positive reserve floor $L_i$): debt share $u_i = \min(1, -h_i / W_i)$ raises $c_i$ up to $(1 + \tau_{\text{debt}} u_i) \cdot c_{\text{short}}$, making external sales and dark-pool supply profitable even for spare energy at the bid floor.
- **Consumption vs. resale rule:** local consumption uses (`upgrade`, `build`, `hunt`, `react`) convert from energy worth to credits using the room's tilted $c_i$, while pure holding/resale (`holdWorth`) converts using the neutral empire rate $c_{\text{empire}}$. A subsidized room imports only what it will consume, never hoarding raw ore for resale.

### 3. Unified marginal pricing and clearing across all goods

Shipping 1 unit of resource $r$ over distance $d$ burns $f(d) = 1 - e^{-d/30}$ terminal energy (`shipShare(d)`):

- **Seller $S$'s marginal sacrifice** for the $k$-th unit leaving stock $s_S$ (evaluated at $s_S - k$) is:
  - Consumption loss $V_{S,\text{use}}(r, s_S - k) / c_S$ or holding loss $V_{S,\text{hold}}(r, s_S - k) / c_{\text{empire}}$, **plus** fuel cost $f(d) \cdot V_S(\text{energy}) / c_S$.
  - Notice `r === "energy"` is the exact same expression: $(1 + f(d)) \cdot V_S(\text{energy}) / c_S$.
  - Bounded below by $S$'s immediate external sale option $p_{\text{extBidNet}}(S, r)$ (`takeBidNet`), so $S$ never ships 45 rooms internally when an adjacent market buyer pays more net credits.
- **Buyer $B$'s marginal bid** for the $k$-th unit arriving on top of stock $s_B$ (evaluated at $s_B + k - 1$) is:
  - $V_{B,\text{use}}(r, s_B + k - 1) / c_B$, bounded above by $B$'s immediate external buy cost $p_{\text{extAskCost}}(B, r)$ (when liquid `Game.market.credits` can cover it) and by $B$'s remaining credit headroom $b_B - L_B$.

**Clearing quantity & midpoint price:**
- A pair $(S, B, r)$ clears the largest lot $q^* \ge \text{MIN\_LOT}$ (respecting sender surplus, fuel reserve, receiver free space, and buyer credit limit) where $p_{\text{bid}}(B, q^*) \ge p_{\text{ask}}(S \to B, q^*)$.
- Clearing price $p_{\text{dark}} = \frac{1}{2}\big(p_{\text{bid}}(B, q^*) + p_{\text{ask}}(S \to B, q^*)\big)$ splits the saved 5% fee + spread between sender and receiver.
- **Consequences:**
  1. *Emergency keeper minerals (`U`, `H`, `UH`):* high `hunterGainEt` gives the first dose a top-of-book bid without boolean `urgentResources` overrides.
  2. *Unlisted compounds (`GH`, `GH2O`, `LH2O`, `UH`):* clear internally from reservation worths even when the public order book is empty.
  3. *No ping-ponging:* evaluating seller sacrifice at `stock - q` and buyer gain at `stock + q - 1` with `shipShare(d) > 0` makes reverse sends strictly negative-surplus on the next tick.
  4. *Automatic credit teleportation:* close neighbours ($d \le 15$) match in the dark pool at 0% fee; distant clusters ($d \ge 30$) refuse direct shipping whenever external bids/asks near each cluster beat `shipShare(d)`, settling across the map via credits instead.

### 4. Per-tick execution order

1. **Settle & drip:** book prior-tick external market fills to each room's $b_i$, then run zero-sum `stepTreasury` sweep/drip.
2. **Dark-pool pass:** match internal $(S, B, r)$ pairs in descending total credit surplus per terminal cooldown (`q * (p_bid - p_ask)`), one send per ready sender terminal.
3. **External market pass:** subtract dark-pool fills from room needs/surpluses and route remaining demand and supply to `Game.market`, clamping external buy commitments to actual liquid `Game.market.credits`.


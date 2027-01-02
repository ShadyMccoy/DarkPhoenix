# Screeps Economics & Screepology

A living textbook of reusable math, physical ceilings, and strategic game theory for Screeps.

> **Scope.** Keep only **general, reusable** mechanics, napkin math, and strategic trade-offs here—not live bot status, single-room snapshots, or throwaway experiments. For bot implementation details and experiment logs, see [MARKET.md](MARKET.md), [TERRITORY.md](TERRITORY.md), [BOOSTS.md](BOOSTS.md), [COMMODITIES.md](COMMODITIES.md), and [WAR_ECONOMY.md](WAR_ECONOMY.md).

---

## 1. The Four Currencies & Shadow Prices

Every decision in Screeps trades off four currencies:

| Currency | Scope | Physical limit | Opportunity cost |
|---|---|---|---|
| **Energy** | Local (rooms) | 10 e/t normal source; 13.3 e/t keeper source | Value of next-best sink (`upgrade`, `build`, `repair`, or sale) |
| **Credits** | Account-wide | Unlimited; crosses distance **free** | Sliding rate `c` between selling energy and buying energy |
| **Spawn ticks** | Local (room) | 1 spawn = 0.333 parts/t (3 ticks/part) | 0 when slack; steep when spawn-bound |
| **CPU** | Account-wide | Bucket + subscription limit | 0 when slack; value of best alternative room/op when capped |

**Key rule:** convert everything to one common yardstick (**energy** or **credits**) using *marginal* shadow prices—not historical averages. Average market prices mix cheap dumps with desperate fills.

- **Credit value `c` (energy per credit):** lies between `1 / sell_net` (when credits are short and we sell energy into bids) and `1 / buy_cost` (when credits are plentiful and we buy energy).
- **Slack vs. binding:** a resource with spare capacity has ~0 opportunity cost. When a room hits a spawn or CPU cap, any op consuming it must beat the *best alternative* that capacity could have earned.

---

## 2. Shipping, Distance & Credits as Teleportation

Sending 1 unit of *any* resource `d` rooms burns `f(d) = 1 - e^(-d/30)` energy (`shipShare` in `src/ops/worth.ts`).

| Distance `d` | `f(d)` (e/unit) | Direct energy kept `1/(1+f)` | Buy-energy multiplier `1/(1-f)` | Battery efficiency `500/(600+50f)` |
|---|---|---|---|---|
| 5 | 0.154 | 86.7% | 1.18x | 82.3% |
| 10 | 0.283 | 77.9% | 1.40x | 81.4% |
| 15 | 0.393 | 71.8% | 1.65x | 80.7% |
| 20 | 0.487 | 67.3% | 1.95x | 80.1% |
| 30 | 0.632 | 61.3% | 2.72x | 79.2% |
| 45 | 0.777 | 56.3% | 4.48x | 78.3% |
| 60 | 0.865 | 53.6% | 7.39x | 77.7% |

**Derived sale/purchase values** (at market energy price `e`):
- **Energy sold into a bid** at price `p`: keeps `p / (1 + f)` credits per energy spent.
- **Mineral sold into a bid** at price `p`: keeps `p - f * e / (1 + f)` credits per unit (shipping comes out of energy).
- **Energy bought from an offer** at price `p`: costs `p / (1 - f)` credits per net energy received.

**Credits join distant rooms for free.** Room A sells to a nearby partner (`d = 5`), Room B buys from its own nearby partner (`d = 5`). Even with zero spread, `0.867 * 0.867 ≈ 73%` arrives (net of 5% order fees depending on who posts).
- Direct energy transfer beats credits at **5 rooms** (`87%` vs `73%`).
- Credits beat direct transfer at **30 rooms** as long as the price spread is under ~17%, and at **60 rooms** under ~27%.
- **Batteries** (RCL 7 factory: `600 E → 50 battery → 500 E`) pay a fixed 16.7% packing loss, then 10x less shipping. Over 30 rooms, **79.2%** arrives vs **61.3%** raw.

---

## 3. Market Mechanics & The Five Moves

For any good and room, line up uses from best to worst (worth per unit × units/day), resale last. The marginal value **`V`** of the next unit is the worth of the first use not yet covered by stock.

With price `p`, credit rate `c`, shipping `ship = f(d)`, and 5% market fee on posted orders:

| Move | Gain per unit (in energy) | Who ships | Speed |
|---|---|---|---|
| **Accept a bid** (`takeBid`) | `p*c - ship - V` | Us | Immediate (10t terminal CD) |
| **Post a sell offer** (`postOffer`) | `0.95*p*c - V` | Buyer | Waits |
| **Accept an offer** (`takeOffer`) | `V - p*c - ship` | Us | Immediate (10t terminal CD) |
| **Post a bid** (`postBid`) | `V - 1.05*p*c` | Seller | Waits |
| **Send to own room** (`send`) | `V_there - V_here - ship` | Us | Immediate (10t terminal CD) |

**Order maintenance asymmetry:**
- **Bids** start low and step up: raising costs 5% of the *increase* only (no wasted fee).
- **Sell offers** start near the target and step down: cutting gives no fee back.
- **Unwanted orders:** prefer letting them expire (refunds fee on the unfilled part) over cancelling, unless receiving the good would actively hurt.

---

## 4. Minerals, Extraction & Factories

### Home mineral extraction cost
From `src/ops/defs/mineMineral.ts` and `haulMineral.ts` (`EXTRACTOR_PERIOD = 6`, `d = 10` to storage/terminal, 1:1 offroad hauler, `1,500t` life):

| Setup | Yield | Energy / unit | Spawn / unit | CPU / unit |
|---|---|---|---|---|
| RCL 6 (`15W 8M`) | 2.50 u/t | **0.54 e** | 0.020 ticks (5.0% of 1 spawn) | 0.109 CPU (0.27/t) |
| RCL 6 (`18W 9M`) | 3.00 u/t | **0.55 e** | 0.021 ticks (6.2% of 1 spawn) | 0.091 CPU (0.27/t) |
| RCL 7/8 (`40W 10M`) | 6.67 u/t | **0.49 e** | 0.020 ticks (11.3% of 1 spawn) | 0.041 CPU (0.27/t) |

**Rule of thumb:** digging and hauling 1 unit of a home mineral costs **~0.50 energy, ~0.02 spawn-ticks, and ~0.04–0.11 CPU**.

Converted to credits (before spawn and CPU opportunity costs):

| Cost basis | At 85 cr/e (bid floor) | At 140 cr/e (market avg) |
|---|---|---|
| Dig + haul (`~0.50 e/u`) | **41–47 cr/u** | **68–77 cr/u** |
| + 30-room shipping (`~0.63 e/u`) | **95–100 cr/u** | **156–165 cr/u** |

**Consequences:**
- **Mining to sell (buyer ships):** must clear at least **~45–75 cr/u** net of fee just to break even on energy.
- **Mining to sell (we ship 30 rooms):** must clear **~95–165 cr/u** net.
- **Dig vs. buy crossover (for local use):** even a nearly *free* mineral on the market costs `0.63 e/u` to ship 30 rooms—which is *more* energy than digging it at home (`0.50 e/u`). At `d <= 15` (shipping `<= 0.39 e/u`), buying cheap minerals beats digging on energy, spawn, and CPU.

### Keeper core minerals
- Deposits refill every **50,000 ticks**. A `40W` miner (`6.7 u/t`) empties `70,000` in **~10,500 ticks**, so a roaming crew can strip multiple deposits per cycle.
- Only the mineral's own keeper must be fought while digging.
- **Digging minerals never triggers invader raids** (the engine counts only harvested energy).
- **Volume vs. value:** a keeper core's high-value minerals (`H`, `O`) yield far more credits per CPU than hauling energy (`~15,000` to `~68,000 cr/CPU` with boosts vs `~2,500 cr/CPU` for energy), though total volume per core is small compared to its 360 e/t of energy.

### Factories (RCL 7+)
- **Mineral compression (`bars`):** every base bar recipe is `500 raw + 200 energy → 100 bar` (cooldown `20` ticks, factory level `0`, no power creep; reversible). Per bar: `5 raw + 2 energy`.
  - **Shipping saved:** moving `100 bar` instead of `500 raw` saves `400 * f(d)` energy = **`4 * f(d)` energy per bar** (`0.8 * f(d)` per raw unit).
  - **Exact energy break-even distance:** `4 * f(d) = 2` → `f(d) = 0.5` → **`d = 20.8` rooms**. Past `d = 21`, compressing strictly saves energy even at zero market premium.
  - **Net pressing + shipping energy vs. sending raw** (`2 - 4 * f(d)` e/bar; negative = saves energy):

| Distance `d` | Net energy / bar | At 85 cr/e | At 140 cr/e |
|---|---|---|---|
| 5 | `+1.39 e` | +118 cr | +194 cr |
| 10 | `+0.87 e` | +74 cr | +121 cr |
| 15 | `+0.43 e` | +36 cr | +60 cr |
| 21 | `-0.01 e` | -1 cr | -2 cr |
| 30 | `-0.53 e` | -45 cr | -74 cr |
| 60 | `-1.46 e` | -124 cr | -204 cr |

  - **Market rule (press vs. sell raw):**
    - *Posted offer (buyer ships):* press when `p_bar > 5 * p_raw + 2.11 * e` (e.g., `+179 cr/bar` at 85 cr/e, `+295 cr/bar` at 140 cr/e).
    - *Accepting a bid (we ship `d` rooms):* press when `p_bar > 5 * p_raw + (2 - 4 * f(d)) * e`.
  - **Intent compression:** one `0.2` CPU `produce` intent packs 5x the mineral value per downstream haul, transfer, and market `deal`.
- **Batteries:** see Section 2 (79.2% vs 61.3% efficiency at `d = 30`).
- **Commodities (summary):** levels 0–3 mostly reflect ingredient cost with shallow buy books; only levels 4–5 pull ahead, requiring power creeps and heavy investment (details in [COMMODITIES.md](COMMODITIES.md)).

---

## 5. Labs & Boost Economics

### Boosted upgrading
Per `WORK` part over a 1,500-tick life (30 units of compound, 20 energy lab cost), subtracting ingredient cost (see [MARKET.md](MARKET.md) for assumptions):

| Boost | Multiplier | Energy saved / unit | Net gain per WORK/t | Labs per WORK part |
|---|---|---|---|---|
| `GH` | 1.5x | 25 | ~0.37 | 0.10 |
| `GH2O` | 1.8x | 40 | ~0.58 | 0.24 |
| `XGH2O` | 2.0x | 50 | ~0.68 | 0.56 |

- **Level 8 cap:** the 15 e/t limit caps *energy spent*; boosted control points come on top.
- **Lab-time ceiling (from zero stock):** 3 labs sustain ~20 WORK on `GH` (or ~10 on `GH2O`, ~5 on `XGH2O`). 6 labs → `GH2O`; 10 labs → `XGH2O`.
- **Make vs. buy:** intermediate/boost compounds often have thin or empty sell books. When they cannot be bought reliably, value them by the *energy they save our own creeps* and make them from raw minerals.

### Other boost priorities
- **Building (`LH`, `LH2O`):** highest per-unit return (125–200 energy saved per unit against 3–10 in ingredients), but only while construction exists.
- **Hauling (`KH`):** roughly break-even in energy; worth it only when **spawn time** is the bottleneck.
- **Carry boosts on mineral haulers (`XKH2O`, `XUHO2`):** carry boosts add no fatigue weight, cutting CPU per mineral dramatically when CPU binds and deposits are waiting.

---

## 6. Territory, GCL & Neighbor Game Theory

- **GCL limits owned rooms, not mined remotes.** A reserved 2-source room yields up to `20 e/t` before costs—the same as an owned room's sources.
- **Keeping land empty vs. neutral neighbors:**
  - Clearing a young un-towered room (4 full attackers, ~50,000 energy unboosted) pays back in **~2,500 ticks** of 2-source mining.
  - A neutral neighbor digs its own mineral (needs RCL 6) on its own GCL/CPU and provides a nearby trade partner (which unlocks credit-teleportation trade!).
  - **Rule of thumb:** keep rooms within mining reach empty/ours; tolerate or welcome neutrals beyond mining reach.
- **Dropping & reclaiming rooms for minerals:**
  - A room dropped to RCL 0 keeps its structures (inactive until level allows). Re-climbing to RCL 6 (terminal + extractor) costs **1.8M energy** (~26 energy per unit of mineral from one 70,000 deposit). That energy also counts toward GCL and avoids the RCL 8 15 e/t cap.

---

## 7. CPU Shadow Price & Profit / CPU

At scale (tens of rooms), the `0.2` CPU **intent penalty** turns CPU into the binding account-wide ceiling. The game shifts from maximizing `output` or `output / energy` to maximizing **`profit / CPU`**.

### The bucket as a shadow-price gauge
The bucket (max `10,000`) absorbs short spikes and reveals whether CPU is slack or binding:

| Regime | Bucket behavior | Shadow price `λ_cpu` | Optimization target |
|---|---|---|---|
| **Slack** (early game / few rooms) | Near `10,000` or rising | `≈ 0` | Clear energy (+ spawn if tight) |
| **Transition** | Drifting down under load | Rising smoothly | Shed lowest `profit / CPU` ops first |
| **Binding** (steady 30+ rooms) | Flat / low | Marginal value of the last room/op | Strictly maximize `profit / CPU` |

### Unified hurdle rule
Every op competes on one inequality (in either energy or credits):

`net_gain - λ_spawn * spawn_ticks - λ_cpu * cpu > 0`

In practice, once CPU binds:
- **Intents are a flat tax.** A `move`, `transfer`, `harvest`, or `withdraw` costs `0.2` CPU regardless of cargo size. Bigger bodies, fuller loads, fewer trips, and carry boosts (which add no fatigue weight) directly multiply `profit / CPU`.
- **Benchmarks (credits per CPU, rough order of magnitude):**
  - Energy mining/hauling (13 e/t, plain hauler, 30-room sale): **~2,500 cr/CPU** (sets a baseline hurdle when CPU is tight).
  - High-value minerals (`H`, `O`, `X`): **~15,000–68,000 cr/CPU** (with big miners and/or carry/harvest boosts).
  - Low-value minerals (`Z` raw): **negative cr/CPU** (loses on energy before CPU is even priced).

In DarkPhoenix, [`solve`](../src/ops/search.ts) already computes the energy-side `cpuPrice` (marginal worth of the last 1.0 CPU). Extending that same shadow price—scaled by bucket regime—into minerals, labs, market orders, and factories puts the entire empire on one `profit / CPU` cutoff.

---

## 8. Spawn-Tick Shadow Price (`λ_spawn`)

Each spawn produces **1 body part every 3 ticks** (`0.333 parts/t`). Room spawn ceilings:

| RCL | Spawns | Ceiling (parts/t) | Practical headroom (85%) | Max 50-part creeps/life (1,500t) |
|---|---|---|---|---|
| 1–6 | 1 | 0.333 | ~0.283 | ~8.5 |
| 7 | 2 | 0.667 | ~0.567 | ~17 |
| 8 | 3 | 1.000 | ~0.850 | ~25.5 (~0.80 spare after own econ) |

- **Slack (`λ_spawn = 0`):** whenever spawn utilization stays below practical headroom, adding a creep costs only its energy and CPU.
- **Saturated (`λ_spawn > 0`):** common at **RCL 5–6** (1 spawn feeding many remotes) and **RCL 8 war foundries**. Every extra part displaces the *lowest-value* marginal part in the queue (typically a remote hauler, extra upgrader, or low-value mineral crew).
- **Rules that flip when spawn binds:**
  - **Carry/move boosts (`KH`, `Z`):** roughly break-even in energy, but halve the parts needed to haul the same flow—strongly positive once `λ_spawn` binds.
  - **Roads on remote hauls:** cut `MOVE` parts in half (`2C:1M` instead of `1C:1M`), freeing 25% of hauler spawn time before counting energy saved.
  - **Links:** eliminate bridge/haul spawn ticks entirely at zero ongoing energy cost beyond the 3% link transfer fee.
  - **Wartime foundry floor:** sustaining 100+ 50-part specialists (~12t cadence = `4.2 parts/t`) physically requires at least **5–6 RCL 8 rooms** (~`0.8` spare parts/t each; see [WAR_ECONOMY.md](WAR_ECONOMY.md)).

---

## 9. Lean Flow & Inventory (Why Buffers Often Hurt)

Watching creeps pause at an empty storage feels broken, so the natural reflex is to add a larger reserve. In a flow-driven economy, **low inventory (the Toyota way) is usually faster**—and exposes the real bottleneck instead of hiding it:

- **Opportunity cost of idle stock:** energy held in a buffer is energy not compounding into RCL, extensions, spawns, or terminal throughput. Over a short horizon, simply filling an extra buffer of size `B` costs `B / T` e/t in delayed output.
- **Noisy hiring signals:** when a planner turns stored energy into spending flow (e.g., `(stored - float) / CREEP_LIFE`), a buffer that fills and drains creates sawtooth spikes that over-hire consumers (upgraders, haulers) right before it empties again.
- **Empty bins reveal sizing and cadence seams:** a creep waiting at an empty bank is usually a **flow, phase, or sizing** mismatch—not proof that the buffer is too small. Padding the bin masks the mismatch without fixing why inflow and draw drifted out of sync.
- **Separate buildup from steady state when testing:** a reserve paid for inside a short measurement window from an empty start penalizes raw `cp/t` with the one-time fill cost. Compare **bank-adjusted throughput** (`cp/t + Δbank / T`) and pre-seeded steady states, and measure actual empty-bank waits rather than eye-balling idle ticks.

**Where buffers *do* earn their keep:**
- **Discrete batch sizes:** terminal send lots, link shot thresholds, and boost/reaction batches where physics requires a minimum lump.
- **Hard spawn-refill protection:** keeping just enough energy on hand for the active spawn/extension refill gap (so a birth doesn't stall on haul latency) without throttling downstream flow.

---

## 10. Open Chapters (To Add As We Derive Them)

- **Inter-shard & portal economics.**
- **Siege / safe-mode defense ROI** (peacetime vs. wartime framing in [WAR_ECONOMY.md](WAR_ECONOMY.md)).
- **Power creeps & ops economics** (factory levels 1–5, `OPERATE_SPAWN`, `REGEN_SOURCE`).

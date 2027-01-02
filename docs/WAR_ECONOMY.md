# Wartime Economy & Phalanx Doctrine (2026-12-31)

> **Status:** Backburner — doctrine notes only, not an active plan right now.

In peacetime, DarkPhoenix converts map energy, spawn ticks, minerals, labs, and CPU into two terminal sinks (`build` and `upgrade`, `SINK_WORTH` in `src/ops/planner.ts`).

In wartime, **the entire industrial base stays intact and the terminal sink flips**: after heartbeat, core production, home defense, and `DOWNGRADE_GUARD`, surplus industrial capacity converts into sustained **attack, ranged, heal, and dismantle** pressure against a designated enemy—seeking to overwhelm them with industrial output rather than win isolated skirmishes.

**Target scale:** maintain **100+ boosted RCL 8 heterogeneous specialists** at the attack point (draining reserves if needed, backed by the industrial capacity to sustain it), paired with **remote harassing** and **forward base build-up** for proximity and war capacity.

---

## 1. Industrial Math & Hard Physical Ceilings

Modeling 50-part RCL 8 T3 specialists (`10M` on `XZHO2`, ~`10T` on `XGHO2`, ~`30` active `WORK`/`ATTACK`/`RANGED`/`HEAL` on `XZH2O`/`XUH2O`/`XKHO2`/`XLHO2`), roughly 50% Healers and 50% offense/breach:

- **Spawn capacity (hard floor):**
  - At 2–5 rooms from target (`walk + boost + rally ≈ 130–280` ticks), on-target life is `~1,200–1,350` ticks.
  - Sustaining `100` creeps on target requires **~1 creep every 12 ticks** = **`~4.2` parts/tick**.
  - One RCL 8 room (3 spawns) caps at `1.0` part/tick (`~0.8` spare parts/tick after its own economy).
  - **Floor:** sustaining 100+ creeps physically requires **at least 5–6 RCL 8 War Foundry rooms** (6–8 if farther away or taking combat losses). Building up forward bases for proximity and extra spawns is mathematically required, not optional.

- **Energy throughput:**
  - Average specialist body (`~6,000e`, from `3,000e` melee attacker up to `8,100e` healer) + lab boost energy (`50 × 20 = 1,000e`) ≈ **`7,000e` per creep**.
  - At 1 creep per 12 ticks: **`~585 e/t` direct**, or **`~650–750 e/t` empire-wide** including terminal transfer tax (`shipShare`) and remote harassers.
  - Steady-state requires ~10–14 strong rooms; a 6–8 room empire can sustain a full surge by drawing down storage reserves while rear rooms and SK dens pump continuously.

- **Mineral & boost throughput (the tightest bottleneck):**
  - `50 parts × 30 mineral = 1,500` units of T3 compound per creep → **`~125` T3 units/tick** (`1.25M` units per 10,000-tick siege).
  - One 10-lab room reacting end-to-end through 4–7 step T3 chains produces only `~0.5–1.0` T3 units/tick. Real-time synthesis alone cannot match surge burn.
  - **Three-pillar boost supply:**
    1. **Stockpiles + market buying:** rear chemical rooms synthesize war compounds continuously and convert spare energy/credits into deficit minerals, intermediates, and finished boosts via `src/ops/trade.ts` / `bid` ops.
    2. **Frontline Boost Bars (boost-only labs):** frontline foundries dedicate their labs to boosting, not reacting (Section 3).
    3. **Graceful tier fallback (`T3 → T2 → T1`):** reserve T3 for the frontline siege tip soaking 6 towers and boosted defenders. If a T3 compound runs dry, second-echelon waves automatically step down to T2/T1 (no `X`, cheap/abundant on market) rather than stalling spawns. Remote harassers run unboosted or T1 only.

- **CPU ceiling:**
  - `100` combat creeps × `~2.2` intents/tick × `0.2` CPU ≈ **`~44` CPU/tick in raw intents alone**.
  - Per-creep `PathFinder` calls will melt the bucket; combat movement must use **shared room flow fields** (`O(1)` per creep/quad), gated by `cpuForOps` (`src/ops/cpu.ts`).

---

## 2. Empire Room Roles & Forward Expansion

Rather than rigid static labels, the wartime empire planner allocates every owned room by distance to the theater, RCL, and spawn/lab saturation:

1. **Frontline War Foundries** (closest RCL 7–8 rooms, ~1–5 rooms from target):
   - ~100% spare `spawnPartsEt` producing phalanx waves; labs configured strictly as a **Boost Bar**; supplied with energy and finished boosts by rear terminals (extending `graph.focus` into a multi-foundry demand pool).
2. **Forward Operating Bases (FOBs / Climbing Bases):**
   - Under-leveled rooms near the front, or newly claimed staging rooms chosen via wartime proximity scoring in `src/ops/colonies.ts`.
   - Stay on power-leveling (`XGH2O` upgraders + `XLH2O` builders via `src/ops/boostLend.ts`) whenever `src/ops/empire.ts` payback math shows that reaching RCL 6/7/8 (Terminal/Labs/2nd–3rd Spawn at shorter walk) adds more total war output over the campaign.
3. **Overflow Wave Factories** (mid-range RCL 8 rooms, ~5–9 rooms out):
   - Once frontline spawns saturate, overflow rooms spawn additional boosted phalanx waves directly or run remote harassers.
4. **Rear Industrial & Chemical Factories** (far rooms):
   - Pause upgrading beyond `DOWNGRADE_GUARD` and pause non-war `build`.
   - Run all 10 labs on `docs/LABS.md`'s reaction ring synthesizing war compounds, mine minerals/SK energy, post market `bid`s for deficits, and ship energy + finished boosts to frontline foundries via `src/ops/boostShare.ts`.
5. **Home-Defense Reserve Floor:**
   - Never starve home towers, core production, downgrade prevention, or emergency defensive rampart/boost reserves against counter-attacks.

---

## 3. Frontline Lab Doctrine: Boost Bar vs. Reaction Ring

`src/ops/labs.ts` currently dedicates **one** `boostLab` at a time and rotates minerals sequentially. At 1 multi-boosted specialist every ~60–75 ticks per foundry (each needing 3–4 different compounds), a single rotating boost lab deadlocks on drain/refill changeovers.

Wartime separates lab rooms into two distinct modes:

- **Rear Chemical Factories — Reaction Ring (`docs/LABS.md`):** all 10 labs synthesize war compounds in batches and export finished product through the terminal.
- **Frontline War Foundries — Boost Bar (boost-only):**
  - Labs do **not** react. They are permanently loaded with the foundry's active war compounds (e.g., 6 labs dedicated to `XZHO2`, `XGHO2`, `XLHO2`, `XZH2O`, `XUH2O`, `XKHO2`, plus spare labs for T2/T1 fallback or high-volume `XLHO2`/`XGHO2` buffers).
  - The lab tender's sole job is keeping each Boost Bar lab topped up with its assigned compound and energy from the terminal.
  - Newly spawned specialists walk to the Boost Bar once, receive all 3–4 boosts in **1–3 ticks** with zero lab changeovers, and move directly to the rally anchor.
  - **Code seam:** generalize `boostLab` / single `BoostRequest` in `src/ops/labs.ts` and `src/ops/defs/react.ts` to a multi-lab `boostBar` map (`ResourceConstant → labId`).

---

## 4. Combat Doctrine: The Heterogeneous Phalanx

Screeps forbids `dismantle` or `attack` on the same tick as `heal`, and `HEAL` drops by 67% beyond range 1 (`12` vs `4` per part). Separating specialists and locking them in tight formation gives 100% part utilization and crosses enemy tower focus-fire thresholds.

### Tactical Block: `2×2` Heterogeneous Phalanx Unit ("Maniple")
- **Composition:** 2 Front specialists + 2 Dedicated Healers (`2× Dismantler + 2× Healer`, `2× Melee + 2× Healer`, `1× Dismantler + 1× Melee + 2× Healer`, or `2×/4× Ranged` support quads).
- **Geometry:** every member is Chebyshev distance `1` from all three others. Both healers apply 100% range-1 `HEAL` to both front-liners and each other every tick (with `XLHO2` + `XGHO2`, absorbing ~`9,600` raw DPS on a single focused creep—well above 6 point-blank RCL 8 towers).
- **Movement:** all 4 creeps step in the same direction atomically (zero internal collisions, fatigue-locked to slowest member), rotate facing in **1 tick** via a 4-way cyclic swap so the front 2 always face the wall/threat, and **accordion** into a `1×4` snake (`Front–Healer–Front–Healer`) through 1-tile chokes without ever losing range-1 heal contact.
- **Economic & CPU unit:** 100 creeps = **25 phalanx units**. The planner budgets whole tower-proof units with exact energy, spawn-part, and boost bills, and pathing computes 25 block steps instead of 100 independent creep paths.

### Army Level: Unified Multi-Rank Battlefront
- **Rank 1 (Contact):** Breach (`T/W/M`) and Assault (`T/A/M`) quads deployed across **2–3 perimeter sectors simultaneously** (multiplying wall contact tiles and splitting enemy repairers/defenders).
- **Rank 2 (Fire Support):** Ranged quads (`T/R/H/M` or `T/R/M` + Healer) at range 2–3 shooting over Rank 1 (`rangedAttack` / `rangedMassAttack`) and sniping repairers behind ramparts.
- **Rank 3 (Relief):** Fresh quads staged in a safe pocket; when a Rank 1 quad's TTL drops low or `TOUGH` breaks, it peels backward while a reserve quad steps into its exact contact tiles.
- **Overlapping shields:** movement is locked per `2×2`, while healing target selection is **phalanx-wide**—any healer with spare capacity tops up any adjacent friendly creep from neighboring quads.

### Multi-Front Pressure & Safe-Mode Counter
- **Remote harassing:** light unboosted/T1 fast raiders patrol the enemy's remote rooms and SK dens, shutting down `10–20 e/t` per remote at minimal cost.
- **Safe-mode pivot:** a player can Safe Mode at most **one** room at a time (`20,000` ticks). Observer/scout intel tracks all owned enemy rooms; the instant Room A activates Safe Mode, live waves and spawns immediately pivot to Room B (or remotes) so zero industrial output is wasted.
- **Finishers:** once a breach opens or safe mode cooldown nears zero, `CLAIM` disrupters (`attackController`) block Safe Mode activation and accelerate downgrade.

---

## 5. Movement & Tactics: Shared Room Flow Fields

Each target room maintains lightweight cached `Uint16Array(2500)` Dijkstra flow fields (recomputed every ~15–20 ticks or immediately on a structure kill, ~0.5 ms per pass).

### Additive Cost Layers
- **Terrain:** plain/road = `1`, swamp = `5` (even `XZHO2` `10M/40 other` pays 5 ticks/tile on swamp).
- **Wall / Rampart HP:** instead of impassable (`255`), weight structures by `hits` scaled to dismantle ticks. Seeding Dijkstra at enemy critical structures (**Spawns, Towers, Storage, Terminal**) automatically finds the lowest-HP multi-layer breach path from every exit, and floods the entire army through the gap the instant a wall pops.
- **Tower DPS:** precompute static `sum(towerPower(dist))` per tile and add `w_tower * towerDps(x, y)` so approach routes hug low-damage corridors.
- **`2×2` dilation:** take `max` cost over `(x..x+1, y..y+1)` before Dijkstra so `2×2` quads natively route around 1-tile snags and only accordion when no `2×2` path exists.

### Three Cached Fields per Target Room
1. **`breachField`** (`2×2`-dilated, seeded at Spawns/Towers/Storage/Terminal): drives Breach & Assault quads. The downhill gradient vector simultaneously commands **movement direction**, **quad facing**, and **exact breach wall target** when downhill is a hostile structure.
2. **`rangedField`** (seeded at range 2–3 around priority structures & enemy defenders, higher tower and enemy-melee penalties): holds Ranged quads in firing position behind Rank 1.
3. **`retreatField`** (seeded at safe exits / low-tower staging pockets, heavy tower penalty): guides wounded or low-TTL quads cleanly back through the ranks.

### Flow-Field Guardrails (To Tune in Gyms)
- **Crowd spread:** apply a small local occupancy bump around parked frontline quads so subsequent quads slide sideways to adjacent breach tiles instead of piling behind one tile.
- **Breach hysteresis:** apply a small sticky discount to walls already under attack so minor enemy repairs don't yank 100 creeps back and forth.
- **Exit-zone inward push:** bias tiles within 3–4 steps of room exits slightly downhill inward so early quads fan out immediately and never block the 24 quads crossing behind them.
- **Traffic authority (`src/ops/traffic.ts`):** `2×2` phalanx moves are atomic and exempt from individual per-creep pushing; civilians yield to phalanx footprints.

---

## 6. Chaff & Adaptive Tower-AI Fingerprinting

Pure `1-MOVE` chaff (`50e`, `3` spawn ticks, `100` HP, zero swamp fatigue) has three uses:
1. **Tower decoy:** against naive lowest-HP/closest tower AI, 6 towers overkill a `50e` chaff for `60e` of tower ammo + `1.2` CPU + **1 full tick of zero tower DPS on our phalanx**.
2. **Cheap vision:** continuous room vision when out of Observer range.
3. **Construction-site stomping:** fast chaff slipping through a breach instantly deletes emergency enemy rampart construction sites.

### Guardrails & Measured Adaptation
- **CPU-walk trap:** a live chaff creep costs `0.2` CPU/tick just moving. Walking 5 rooms (`250` ticks = `50` CPU) to soak 1 volley is a losing trade; chaff bursts only make sense from an **adjacent FOB** (~30–50 ticks = `6–10` CPU) and timed for high-value moments (border crossings, range-5 pushes, rotations), never starving phalanx spawns.
- **`getEventLog()` fingerprinting:** probe the enemy room with 1 `[MOVE]` chaff (and 1 `[ATTACK, MOVE]` if ignored) and measure `EVENT_ATTACK`:
  - Overkills `[MOVE]` → enable timed chaff bursts from adjacent FOBs.
  - Ignores `[MOVE]` but bites `[ATTACK, MOVE]` → evaluate decoy ROI at `130e` / `6` spawn ticks.
  - Smart-filters or holds fire → disable chaff soaking for that target.
- **Flank-exit routing:** chaff always enters through a secondary/flank exit so `1×1` decoys never collide with `2×2` phalanx border crossings.

---

## 7. Build Sequence: Drilling & Marching Gyms First

Following DarkPhoenix's gym-first, measured-not-vibes discipline, prove phalanx movement and flow-field tuning in fast FastSim gyms (replayable via `scripts/watch.js` with flow-field visuals) **before** wiring the wartime economy:

| Drill | Arena & Exercise | Hard Pass Invariants |
|---|---|---|
| **1. Muster & Square Up** | 1 RCL 8 foundry (3 spawns + Boost Bar) spawns 4 heterogeneous creeps asynchronously. Boost, rally, lock `2×2` facing a commanded direction. | 0 spawn/lab deadlocks; all boosts applied in 1 pass; exact front/back facing. |
| **2. Wheel, Face & Swap** | Formed `2×2` in open terrain and flush against a wall. Command facing changes (N→E→S→W), internal front↔back swap, and external relief quad swap. | `maxPairDist === 1` on 100% of ticks; facing rotation ≤ 2 ticks; wall contact restored ≤ 2 ticks. |
| **3. Terrain & Fatigue Lock** | March `2×2` across mixed plains, roads, and swamps (including one fatigued/slow member). | 0 tear-apart ticks; respects `2×2`-dilated swamp/plain costs. |
| **4. Choke-Point Accordion** | Two chambers joined by a 1-tile corridor and a 2-tile zig-zag. | Smooth `2×2` → `1×4` (`F-H-F-H`) → `2×2`; every Front stays range 1 from ≥ 1 Healer; 0 stalls. |
| **5. Border-Crossing Gauntlet** | 3-room strip with wide and narrow exits: 1 quad, then 10 quads (40 creeps), then **25 quads (100 creeps)** streaming across two borders. | **0 exit-bounce ticks**; **0 solo-stranded ticks**; clean fan-out into room 3 with 0 exit gridlock. |
| **6. Multi-Exit Convergence & Relief** | 5–6 staging rooms feed **25 quads (100 creeps)** through 2–3 exits onto a walled perimeter with continuous TTL rotation over 2,000 ticks. | `> 95%` wall contact uptime; 0 inter-quad deadlocks; CPU/tick within budget. |
| **7. Live-Fire Phalanx** | 100-creep phalanx + optional chaff probes vs. fortified RCL 8 room running DarkPhoenix's `tower.ts` (6 towers) + ramparts + repairers. | ~0 creeps lost to towers before TTL; net dismantle > repair; clean breach-and-advance into core; measured chaff ROI. |

### Verified Standalone Modules & Gym Baseline (2026-12-31)

- **Modules & Guards:**
  - `src/ops/flowField.ts` (`test/unit/flow-field.test.ts`): `Uint16Array(2500)` Dijkstra flow fields (`breachField`, `rangedField`, `retreatField`, `RoomFlowCache`), `2×2` dilation, wall-HP breach weighting with hysteresis, tower DPS avoidance, and coupled 2-layer `2×2` / `1×4` choke-mouth transition.
  - `src/ops/phalanx.ts` (`test/unit/phalanx.test.ts`) + `src/ops/traffic.ts` (`markPhalanxCreep`, `yieldCivilianTile`): specialist body builder, `T3 → T2 → T1` boost fallback, 1-pass Boost Bar muster, 1-tick `K_4` facing rotations & flips, 2-tick diagonal shear relief swap, `1×4` (`F-H-F-H`) choke accordion + 3-step `K_4` coiling, downstream-to-upstream Commit-Cross-Clear border protocol, phalanx-wide overlapping shields, and `EVENT_ATTACK` tower fingerprinting.
  - `scripts/gym-phalanx.js` (`npm run gym:phalanx`, replayable via `node scripts/watch.js gym phalanx --no-open -- --case <id>`) + `test/world/phalanx-drills.test.ts`: **all `13/13` drill cases green (`0` errors, `0` tears, `0` exit bounces)**:
    - `1-muster`: `200/200` boosted parts in 1 Boost Bar pass, locked `2×2` @ `321t`.
    - `2-wheel-swap`: `1t` compass rotations (`<= 2t`), `2t` external relief shear swap (`<= 2t`), `0` tears.
    - `3-terrain-fatigue`: `0` tear-apart ticks with slow/fatigued member, routes around 1-tile snags & central swamp belt.
    - `4-accordion`: `0` unlinked Front–Healer ticks across both 1-tile corridor and 2-tile staircase zig-zag, reforms `2×2` in intermediate and far chambers (`36t`).
    - `5-border-{1,10,25}`: `4/4`, `40/40`, and **`100/100`** creeps across wide + narrow borders (`101t`, `0` exit bounces, `0` solo-stranded ticks).
    - `6-convergence`: `100` creeps converging from 3 staging rooms onto fortress perimeter (`95.3%` contact uptime, `25` TTL rotations, `~8.8 ms/t`).
    - `7-live-fire`: **`0` phalanx deaths**, `9/9` enemy RCL 8 towers + spawns razed in `93t` against DarkPhoenix's live `runTowers` + `140k` ramparts + active repairers, `12` shots soaked & fingerprinted (`overkills-chaff`).
    - `8-gauntlet-bog`: `16/16` T3 creeps traverse a 2-room peat-bog + causeway ambush + **1-tile natural rock canyon pass** + swamp gorge under **10 live RCL 8 towers** (`1,458` shots tanked, `2.17M` HP healed, **`94%` minimum HP**, `0` losses @ `257t`).
    - `9-gauntlet-tiers`: 4 simultaneous side-by-side swamp+boulder valley rooms under 6-tower RCL 8 batteries (`W4N1..W1N1`): **`T0 (unboosted): 0/4`**, **`T1: 2/4`**, **`T2: 4/4 @ 158t`**, **`T3: 4/4 @ 105t`**.
    - `10-siege-100`: **`100/100` T3 combat creeps (`25` quads, `5,000` boosted parts)** converge from 3 varied-terrain rooms (`W1N2` bog, `W2N1` gorges, `W1N0` mudflats) into a 3-gate RCL 8 citadel with 6 live DarkPhoenix towers + 3 active repairers: **`0` deaths, `0` border bounces, `9/9` core razed @ `118t` (`~26 ms/t`)**.
    - `11-swarm-1000` (`createFlowSwarmCommander`): **`1,000/1,000` basic `[MOVE]` creeps** stream across a 4-room `2×2` varied-terrain continent (`W2N2`, `W1N2`, `W2N1` → `W1N1`) in **`155t` (`0` bounces, `~12.1 ms/t` bot wall time)** — and scales further via `--creeps 1500` to **`1,500/1,500` @ `281t` (`0` bounces, `~14.3 ms/t`)**.
- **Physics & Scaling Lessons Pinned in Drills 7–11:**
  1. **Isolated maniple `TOUGH` floor against `scanFire` (`18 TOUGH`):** 6 point-blank towers (`3,600` raw DPS) strip `1,080` real HP on a surprise target switch (`scanFire`/`splitFire`). `18 TOUGH` (`18T + 22 active + 10M`) leaves `720` unbroken `TOUGH` HP (`1,920` damage on `t+1` vs `2,112` 2-healer heal = `+192` net recovery/tick even in total isolation).
  2. **Destructible walls vs. natural rock chokes under tower fire (`squeezePenalty = 5000 > MAX_TILE_COST`):** setting `squeezePenalty = 5000` (`> 4000` max dilated wall cost, `< 65535` `FLOW_INF`) keeps quads locked `2×2` when widening a popped 1-tile rampart in a destructible wall line, while still allowing `1×4` (`F-H-F-H`) accordion through indestructible `#` mountain passes under distant tower fire.
  3. **Swamp fatigue math (`terrainFactor = 10` = `5×` plain):** `10 MOVE` (`XZHO2`, `-80` fatigue/tick) gives `1` tile/tick on plains (`40 * 2 = 80`) and `5` ticks/tile on bare swamp (`40 * 10 = 400`) — yet `18T + 22H/A + 10M` T3 quads outheal 6 medium-range towers so completely (`minHp = 94%` across `1,458` shots in `8-gauntlet-bog`) that heavy swamp slogs never threaten survival (`1` tile/tick on bare swamp requires `28 MOVE` `XZHO2` + `22` non-MOVE).
  4. **1-to-1 straight-inward border apron bijection at 1,000+ creeps:** pairing each crossing border tile `(0|49, y)` / `(x, 0|49)` strictly 1-to-1 with its straight-inward apron tile `(1|48, y)` / `(x, 1|48)` + hydrodynamic `+3` occupancy-cost Dijkstra refresh every 4 ticks routes `1,000–1,500` creeps across multi-gap borders with **`0` border bounces** in `~12–14 ms/tick`.

### Economic Integration Sequence (After Drills Pass)
1. **Boost Bar** in `src/ops/labs.ts` and `src/ops/defs/react.ts` (multi-lab boost-only mode for frontline foundries).
2. **Wartime sizing & boost demand** in `src/sizing.ts`, `src/ops/trade.ts`, `src/ops/chemistry.ts`, and `src/ops/boostShare.ts` (add `ZH`/`KO`/`GO` boost multipliers, specialist quad bodies, automatic market buying & rear→front boost shipping, `T3 → T2 → T1` fallback).
3. **Theater intel & target dossier** in `src/ops/nodes.ts` + `war.ts` (enemy owned rooms, safe mode state, tower fingerprint, enemy remotes, breach targets; civilian avoidance preserved while war ops enter).
4. **Wartime empire allocation & FOB expansion** in `src/ops/empire.ts`, `src/ops/colonies.ts`, and `src/ops/planner.ts` (sink switch, multi-foundry pooling, FOB proximity scoring & RCL build-up payback, remote harasser ops, phalanx ops in `src/ops/contract.ts` / `src/ops/kinds.ts`).

---

## 8. Thought-Experiment Addendum (2027-01-01)

Additional doctrine notes (unimplemented; ideas to test in gyms when war work resumes):

### Backline RCL 8 Spawn → RCL 6 FOB Renew → Boost
- **Order of operations (hard Screeps rule):** backline RCL 8 rooms spawn unboosted fighter bodies → walk them to the FOB → **renew at the FOB spawn first** → **boost at the FOB labs**. `spawn.renewCreep()` rejects boosted creeps, and delaying boosts keeps expensive T3 compounds off the road during transit.
- **Throughput multiplier:** renewing a 50-part creep restores `floor(600 / 50) = 12` ticks of TTL per spawn tick (vs. `150` spawn ticks to build locally). One RCL 6 FOB spawn can top off many more fighters than it could spawn itself, easing the spawn-capacity floor in Section 1.
- **Energy trade-off:** `renewCreep` costs `1.2×` per tick of life restored compared to spawning—worth paying on a short walk (say 15–25% of TTL) when backline spawns are idle and frontline TTL/proximity is the bottleneck.
- **Two constraints to respect:**
  1. **Unboosted `10M / 40 other` fatigue:** without `XZHO2`, a T3-ratio body has `4×` less move power (`2` ticks/tile on roads, `4` on plains, `20` on swamp). Feeder rooms should sit ~1–3 rooms behind the FOB on paved roads so transit doesn't eat TTL and renew ticks.
  2. **RCL 6 lab cap (`3` labs):** a single RCL 6 FOB cannot hold a full 6-lab Boost Bar. Either **specialize paired RCL 6 FOBs** (e.g., `XZHO2` + `XGHO2` + one role boost per FOB), rotate compounds between waves, or push the FOB to **RCL 7** (`6` labs) when payback allows.

### Two-Phase Flash-FOB & Leapfrog Staging (`RCL 1 → 6`)
- **Concentration of force over peacetime ROI:** rather than bootstrapping a forward room locally, focus the empire's spare spawn capacity and storage reserves into power-leveling a bare-bones RCL 6 FOB first, then flip that exact industrial stream into fighters—compressing multi-day room growth inside a single `20,000`-tick Safe Mode window.
- **RCL 1 → 6 speedrun math:**
  - Reaching RCL 6 requires **`1,800,200` control points** (`180,200` to RCL 4 + `1,620,000` from RCL 4 → 6; only `11%` of RCL 8). With `XGH2O` (`2×` points/energy), the controller consumes just **`900,100` raw energy** (`~150k–225k` per storage across 4–6 rear RCL 8 rooms).
  - Below RCL 8 there is no `15 e/t` upgrade cap (median `28` range-3 controller seats): `6 × 35W` (`210 WORK`) externally spawned `XGH2O` mega-upgraders burn `210 e/t` (`420 pts/t`), pushing **RCL 1 → 6 in `~4,300` ticks** (`~6,400` ticks at `140 WORK`, or `~9,000` ticks unboosted at `200 WORK`).
- **One-way recycle haulers ("walking batteries"):**
  - Before a Terminal exists, rear rooms feed the climb with 50-part one-way haulers that set `memory.recycle = true` (`src/ops/defs/recycle.ts`) on arrival. Because `CARRY` and `MOVE` (`50e` each) both stay under `PART_REFUND_CAP = 125`, a 3-room walk (`~150t` → `90%` TTL = `45e/part`) lands **`3,500e`** off-road (`25C 25M`, `1,250e` payload + `2,250e` body refund = `93.3%` energy efficiency without roads), **`3,900e`** on roads (`33C 17M`), or **`5,550e`** with T1 `KH`—delivering `2.3×–2.8×` more energy per outbound trip than round-trip hauling with half the move intents and zero return-lane congestion.
  - Five rear RCL 8 rooms (`~4.0` spare parts/tick) print one 50-part recycle hauler every `12.5` ticks, delivering **`280–440 e/t`** into an unwired RCL 1–5 room.
- **Bare-bones "Strip-FOB" construction bill (`0` extensions required):**
  - Build the **1 RCL-1 Spawn immediately** (`15k` progress, `~100` builder ticks)—both `recycleCreep` (Phase 1) and `renewCreep` (Phase 2) require a Spawn—but do **not** use it to spawn climbers.
  - **Skip extensions during the climb:** `renewCreep` on a `6,180e` 50-part healer draws `ceil(6180 / 125) = 50 e/t` (`12` TTL/tick), which fits `6×` inside the bare Spawn's **`300e` native buffer**. That same `300e` budget also spawns local `1-MOVE` chaff (`50e`) and a stationary `[5 CARRY, 1 MOVE]` Hub Tender (`300e`) transferring `250 e/t` between `Terminal/Storage`, `Spawn`, and `3 Labs`. (Optional extensions can be added off-critical-path only if builders sit idle.)
  - **Critical-path capex (`~295k` progress = `147.5k` energy with `XLH2O`, `~500–600` builder ticks total):** Spawn + Recycle Container (`20k` @ RCL 1) → **Storage (`30k` @ RCL 4, tick `~700`)** to absorb hauler bursts with zero ground-pile rot (`pileDecayRate`) → **Terminal (`100k` @ RCL 6)** → **3 Labs (`150k` @ RCL 6)** (+ optional 2 Towers & core Ramparts `~40k`).
- **Paired RCL 6 specialization & serial leapfrog (`Alpha → Beta`):**
  - Every pure 50-part specialist (`18T + 22 Active + 10M`) uses **at most 3 boosts** (`XZHO2` + `XGHO2` + 1 role compound): **FOB Alpha (`3` Labs)** runs `{XZHO2, XGHO2, XLHO2}` (100% of Healers) while **FOB Beta (`3` Labs)** runs `{XZHO2, XGHO2, XZH2O | XUH2O | XKHO2}` (100% of Breachers/Attackers), locking `2×2` in the staging pocket. Two RCL 6 rooms require **34% fewer control points** (`3.60M` vs `5.45M` for one RCL 7) while providing **2 Renew Spawns** (`24` TTL/tick, sustaining `~100` fighters across a 300-tick walk) and **2 Terminals** (halving 10-tick `Terminal.send` cooldown contention).
  - **Leapfrog beats parallel build:** pour 100% of rear one-way haulers and mega-upgraders into **FOB Alpha first** so Alpha's Terminal comes online in **half the time (`T ≈ 3,500–4,000`)**. Once Alpha is wired:
    1. Long-distance one-way hauling stops (~50% fewer bodies recycled); **every wired room across the deep empire** (plus market buys) `Terminal.send`s energy into Alpha's Terminal.
    2. Only `~15–18` short-hop round-trip shuttle haulers (`~0.5–0.6` rear spawn parts/tick—an **~85% reduction** in hauler spawn burn, moving `~7×` more energy per spawn tick across the 1-room `Alpha ↔ Beta` hop) feed `250–300 e/t` into Beta.
    3. Alpha's surviving `XGH2O` upgraders and `XLH2O` builders walk next door into Beta on tick 1, fresh unboosted climbers sent from the rear **`renewCreep` + boost `XGH2O` right at Alpha**, and freed rear RCL 8 spawn capacity (`~2.5–3.0` parts/tick) starts mustering defensive/combat waves `3,500` ticks early while Beta finishes around the same `T ≈ 6,500–7,000` mark. *(Planner note: `src/ops/empire.ts` currently prices transfers pairwise via `wired[d] && wired[to]`, so 2-hop Terminal-hubbing is an upgrade seam for peacetime expansion as well.)*
- **The Phase 1 → Phase 2 industrial flip:**
  - During Phase 1, pave a 1-tile feeder artery road so Phase 2 unboosted `10M / 40 other` fighters walk at `2` ticks/tile instead of `4` (plains) or `20` (swamp), while 1–2 rear-boosted quads screen the FOBs.
  - The tick the FOB Terminals and Labs finish, surviving climbers recycle back into the FOB bank, rear Terminals take over energy and T3 boost delivery, and the **exact same rear RCL 8 spawn capacity** flips 1-for-1 from haulers/climbers into unboosted 50-part fighters streaming forward for `renew → boost → siege`.

### Active Defense: In-Transit Interception & "Shield Wall"
- **Intercept before owned rooms:** with high visibility from planted `1-MOVE` scouts and observers (`OBSERVER_RANGE = 10`), intercepting enemy squads in neutral/transit rooms avoids rampart/storage risk, denies enemy repairers and safe mode, and exploits swamp/choke terrain.
- **Reuse anti-room flow fields (`src/ops/flowField.ts`):** swap Dijkstra seeds from static enemy structures to a **containment arc / intercept centroid** between the enemy cluster and the room being protected. Hydrodynamic occupancy bumping naturally spreads friendly creeps into a surround/concave shield wall at `O(1)` CPU per creep.
- **Moving-target cadence:** refresh the coarse intercept field every ~5–10 ticks on the predicted centroid/choke and use cheap local contact steering at range 1–2, avoiding per-tick Dijkstra rebuilds. In transit rooms `towerDps` is `0`; in owned rooms friendly tower coverage becomes a terrain bonus rather than a penalty.

### Unified War-Economy Scoring (`OpScore`)
- Treat combat objectives as the same currency as peacetime ops, plugging directly into `OpScore` / `OpResources` (`src/ops/types.ts`) alongside `SINK_WORTH` (`src/ops/planner.ts`):
  - **Consumes:** `energyEt`, `spawnPartsEt`, `cpuPerTick`, plus boost compound demand.
  - **Delivery:** `deliveryTicks` and `arrivalTtl`, allowing the planner to compare local spawning directly against backline spawn → FOB renew → boost.
  - **Tunable reward curves:**
    - **Home defense:** hard priority floor when an owned room is threatened.
    - **In-transit intercept:** scales with enemy combat/boosted parts, inverse distance to the threatened room, and terrain advantage (swamp/choke bonus).
    - **Enemy room siege:** scales with target RCL/industrial value, drops sharply on safe mode (instant pivot to the next target), and applies diminishing returns past wall-contact / tower-proof saturation.
    - **Remote harass:** cheap ROI based on enemy `e/t` denied per spawn/CPU tick spent.
- Keeping defense, interception, siege, and harassment in one scored space avoids brittle mode switches; weights can be tuned in gyms while the same planner allocates spawns, FOBs, boosts, and flow fields continuously.


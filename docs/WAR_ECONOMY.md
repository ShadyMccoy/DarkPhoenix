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

### Economic Integration Sequence (After Drills Pass)
1. **Boost Bar** in `src/ops/labs.ts` and `src/ops/defs/react.ts` (multi-lab boost-only mode for frontline foundries).
2. **Wartime sizing & boost demand** in `src/sizing.ts`, `src/ops/trade.ts`, `src/ops/chemistry.ts`, and `src/ops/boostShare.ts` (add `ZH`/`KO`/`GO` boost multipliers, specialist quad bodies, automatic market buying & rear→front boost shipping, `T3 → T2 → T1` fallback).
3. **Theater intel & target dossier** in `src/ops/nodes.ts` + `war.ts` (enemy owned rooms, safe mode state, tower fingerprint, enemy remotes, breach targets; civilian avoidance preserved while war ops enter).
4. **Wartime empire allocation & FOB expansion** in `src/ops/empire.ts`, `src/ops/colonies.ts`, and `src/ops/planner.ts` (sink switch, multi-foundry pooling, FOB proximity scoring & RCL build-up payback, remote harasser ops, phalanx ops in `src/ops/contract.ts` / `src/ops/kinds.ts`).

/**
 * primitives.ts — the economic constants and pure formulas. v2 law: every
 * economic number lives here, screeps-type-free so the math is testable
 * without game globals. Facts v1 hardened are PORTED (with their reasoning),
 * never re-derived from memory; each is pinned in test/unit/primitives.test.ts.
 */

/** A source holds 3000 energy and refills every 300 ticks: 10 e/t ceiling. */
export const SOURCE_CAPACITY = 3000;
export const SOURCE_REGEN_TICKS = 300;
export const SOURCE_RATE = SOURCE_CAPACITY / SOURCE_REGEN_TICKS;

/** One WORK part harvests 2 e/t; saturating a source takes 5 WORK on-site. */
export const HARVEST_POWER = 2;
export const SOURCE_SATURATION_WORK = SOURCE_RATE / HARVEST_POWER;
export const HARVEST_MINERAL_POWER = 1;
/** Ticks from one harvest of a mineral to the next: the extractor rests for 5 after each. */
export const EXTRACTOR_PERIOD = 6;
export const EXTRACTOR_COST = 5000;
export const RAW_MINERAL_CAP = 50000;

/** One WORK part upgrades 1 e/t (progress == energy below RCL8). */
export const UPGRADE_POWER = 1;

/** One WORK part builds 5 progress/tick, consuming 5 energy/tick — one
 * energy per progress point (v1's BUILD_ENERGY_PER_WORK, ported). Build
 * absorbs energy five times as fast per WORK as upgrading does. */
export const BUILD_POWER = 5;

/**
 * A construction project's planned burn window, in ticks: one source-regen
 * period. A steady-state plan has no natural build RATE — completion timing
 * is invisible to a rate ledger (session finding 2026-08-23, recorded in
 * REBOOT's Tier-1 findings) — so the plan burns remaining/PROJECT_RATE_WINDOW:
 * fast enough that a project spans a few replans, slow enough not to buy a
 * burst fleet that idles the day it finishes. A tuning constant, not a law;
 * the racing harness prices completion time properly when depth arrives.
 */
export const PROJECT_RATE_WINDOW = 300;

export const CREEP_LIFE = 1500;
/** Hits one WORK takes off a structure a tick, and the energy each hit gives back. */
export const DISMANTLE_HITS = 50;
export const DISMANTLE_ENERGY = 0.005;
export const BODY_PART_LIMIT = 50;
export const CARRY_CAP = 50;

/** A spawn builds 1 part per 3 ticks: its machine-time capacity is 1/3
 * part/tick. This is the spawnTime commodity's physical ceiling per spawn. */
export const SPAWN_TICKS_PER_PART = 3;
export const SPAWN_RATE = 1 / SPAWN_TICKS_PER_PART;

/** A dropped pile loses ceil(amount / this) energy per tick (Screeps
 * ENERGY_DECAY; v1-hardened, ported with its docblock). */
export const ENERGY_DECAY_DIVISOR = 1000;

/**
 * Energy/tick a ground pile rots at. CONVEX in the pile size because of
 * the ceiling: a pile one energy over a 1000 boundary pays a whole extra
 * energy per tick forever (ported from v1 primitives — "that convexity is
 * why 'let it pile up and haul it later' is not free"). The v2 corollary
 * (session finding 2026-08-23): a pile-banked warchest asymptotes at
 * 1000·net e/t — capex beyond that is UNREACHABLE at a pile branch.
 */
export function pileDecayRate(amount: number): number {
  return amount > 0 ? Math.ceil(amount / ENERGY_DECAY_DIVISOR) : 0;
}

/** Container: 2000e store, 5000e to build; in an owned room it decays
 * 5000 hits per 500 ticks, and repair restores 100 hits per energy —
 * 0.10 e/t to hold (v1-hardened numbers, ported). */
export const CONTAINER_CAP = 2000;
export const CONTAINER_COST = 5000;
export const CONTAINER_HOLD_ET = 5000 / 500 / 100;

/** Storage: 30000e to build, no decay, a warchest-sized store. Its value
 * in the model is CAPACITY — the holding it saves is the overflow decay
 * above the container cap, which only exists once the warchest wants
 * more than 2000e on hand. */
export const STORAGE_COST = 30000;

/** Roads: 300e per plain tile to build; decay 100 hits per 1000 ticks at
 * 100 hits repaired per energy — 0.001 e/t of upkeep per tile. On road,
 * one MOVE carries TWO other parts at full speed (fatigue halves), so a
 * roaded hauler runs 2C:1M — 75e per CARRY against 100 unpaved. Swamp
 * roading (a 5x build for a 5x speedup) is invisible to route-level
 * pricing — a recorded model gap until the traffic overlay walks real
 * tiles. */
export const ROAD_COST_PER_TILE = 300;
export const ROAD_UPKEEP_ET_PER_TILE = 100 / 1000 / 100;
export const ROAD_WEAR_ET_PER_PART = ROAD_UPKEEP_ET_PER_TILE;

export type BankBranchKind = "pile" | "container" | "storage";

/**
 * The branch's holding cost at a stock level — piece 9's "each with its
 * own HOLDING COST", one formula home. `vaultFree` is the estate's own
 * DECAY-FREE storage (spawn 300 + extensions — exactly the body budget):
 * charging rot on energy the spawn holds ate the bootstrap workman's
 * whole net and stalled the colony at one body forever (session finding
 * 2026-08-23 — the game's stores are vessels, and the estate is the
 * bank's zeroth branch). A container holds its 2000 above that for
 * upkeep; everything further piles on the ground and rots convexly.
 */
export function branchHoldingEt(branch: BankBranchKind, stock: number, vaultFree: number): number {
  if (branch === "storage") return 0;
  const ground = Math.max(0, stock - vaultFree);
  if (branch === "container") return CONTAINER_HOLD_ET + pileDecayRate(Math.max(0, ground - CONTAINER_CAP));
  return pileDecayRate(ground);
}

/**
 * The stock a branch can actually ACCUMULATE to, given a net saving
 * stream: decay grows with the pile until it eats the whole stream, so a
 * pile bank asymptotes at vault + ~1000·stream, a container 2000 above
 * that line. Capex beyond the asymptote is UNREACHABLE at this branch —
 * the warchest would pause the dividend forever and never arrive
 * (session finding 2026-08-23; the flow-funded-capex redesign this
 * demands is recorded for owner ruling).
 */
export function reachableStock(branch: BankBranchKind, streamEt: number, vaultFree: number): number {
  if (branch === "storage") return Infinity;
  const base = vaultFree + (branch === "container" ? CONTAINER_CAP : 0);
  const overhead = branch === "container" ? CONTAINER_HOLD_ET : 0;
  return base + ENERGY_DECAY_DIVISOR * Math.max(streamEt - overhead, 0);
}

/** An extension costs 3000e to build and holds 50e at RCL ≤ 6 (100 at
 * RCL7, 200 at 8 — RCL gates are a recorded model gap until the world
 * snapshot carries controller level). Each standing extension raises the
 * spawn estate's body budget by its capacity. */
export const EXTENSION_COST = 3000;
export const EXTENSION_CAPACITY = 50;

/** The game's room edge length: rooms are 50×50 cells, and they enter
 * the model as LINK-LEGALITY cells (owner 2026-08-24, amending the
 * room-agnostic ruling): a link pair may only stand within one room. */
export const ROOM_SIZE = 50;

/** Chebyshev range between tiles — link cooldown's own metric. The wire
 * fires THROUGH walls: its ration is range, never path, which is why a
 * canyon that triples the haul path never slows the wire. */
export function chebyshev(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/** Link physics: 800 capacity per volley, cooldown = 1 tick per tile of
 * RANGE (Chebyshev, terrain-immune), 3% lost per send, 5000e to build.
 * Throughput between a standing pair is therefore ~800/range e/t with
 * the loss riding as a per-flow tax (v1-hardened numbers; piece 5). */
export const LINK_CAPACITY = 800;
export const LINK_LOSS = 0.03;
export const LINK_COST = 5000;

/**
 * ONE volley expressed in CARRY parts (800/50 = 16) — the LANDING QUANTUM
 * (ported: v1 `LINK_PAYLOAD_CARRY`, spec 45 leg 3). A creep unloading
 * into a link port places at most this much per arrival, so link-fed
 * hauler bodies cap here — v1 measured 978–1,851e bodies into an 800-cap
 * port standing 2–3 volley cycles per trip: surplus CARRY converts to
 * standing time at the port, never throughput. Deliberately separate
 * from the hub's service body below: the landing quantum and the shuttle
 * are not the same quantity and must not scale together (v1's own
 * correction, after one constant served both).
 */
export const LINK_PAYLOAD_CARRY = LINK_CAPACITY / CARRY_CAP;

/**
 * CARRY per inbound sender for the bank hub's service shuttle (ported:
 * v1 `CORE_SERVICE_CARRY_PER_SENDER`; owner 2026-08-07: "the core link
 * has a feeder tender creep slave. It empties it to ensure incoming
 * links can transfer (links coming off cooldown) and fills it when if
 * necessary when it needs to send energy to the upgraders. I recon it
 * needs 8 carry to do its job well in our room. At lower RCL maybe 4 is
 * good" — that room ran two inbound senders, so 4/sender IS the owner's
 * 8). The t72819265 A/B pinned the mechanism as CONCURRENCY, not
 * capacity — "one creep working harder cannot cover two senders
 * arriving at once" — one small creep PER SENDER, parked a tile from
 * hub and vault (a ~2-tick cycle clears 800 in ~8t, inside any sender's
 * cooldown); the 16C swallow-a-volley floor measured as over-insurance
 * (clamp 0.000, at 100 spawn parts ≈ 15% of the whole fleet).
 */
export const CORE_SERVICE_CARRY_PER_SENDER = 4;

/**
 * The objective's horizon: H = 100,000 ticks, flat, nothing counts beyond
 * it (owner ruling 2026-08-18, piece 8: "It's just Screeps. We could pick
 * a horizon like 50,000 or 100,000 ticks"). An investment's value is the
 * stream it adds within H minus its cost; payback beyond H is "never" —
 * the archive's own idiom. ~66 capital generations. Moved only by ruling;
 * the investment fidelity line is the standing check that would motivate
 * moving it.
 */
export const HORIZON = 100000;

export const PART_COST: Record<"work" | "carry" | "move", number> = {
  work: 100,
  carry: 50,
  move: 50
};

export const FIGHT_PART_COST = { attack: 80, heal: 250 };

/** A workman body as counts. The only body shape v2 knows until M2. */
export interface WorkmanShape {
  work: number;
  carry: number;
  move: number;
}

export function bodyCost(s: WorkmanShape): number {
  return s.work * PART_COST.work + s.carry * PART_COST.carry + s.move * PART_COST.move;
}

export function partCount(s: WorkmanShape): number {
  return s.work + s.carry + s.move;
}

/** Ticks per plain tile walking empty: each WORK or CLAIM adds 2 fatigue a
 * step, each MOVE sheds 2 a tick, empty CARRY weighs nothing. */
export function walkPace(s: WorkmanShape & { claim?: number }): number {
  if (s.move <= 0) return 1;
  return Math.max(1, Math.ceil((s.work + (s.claim ?? 0)) / s.move));
}

export function loadedTripTicks(work: number, carry: number, move: number, steps: number, roaded: boolean): number {
  const pace = move <= 0 ? 1 : Math.max(1, Math.ceil((work + carry) / (move * (roaded ? 2 : 1))));
  const offRoad = roaded && work + carry > move ? 3 : 0;
  return Math.max(steps, 0) * pace + 2 + offRoad;
}

/** Build progress a builder sustains per tick on a site `dist` tiles from its
 * energy: one load burned, then the walk back empty and out loaded. */
export function buildRate(s: WorkmanShape, dist: number): number {
  if (s.work <= 0 || s.carry <= 0 || s.move <= 0) return 0;
  const load = s.carry * CARRY_CAP;
  const loaded = Math.max(1, Math.ceil((s.work + s.carry) / s.move));
  const cycle = load / (s.work * BUILD_POWER) + Math.max(dist, 0) * (loaded + walkPace(s)) + 1;
  return load / cycle;
}

/** Minerals a digger brings home per tick: it fills up one dig at a time, then walks `dist` tiles
 * home loaded and back empty while the extractor rests. It leaves before a dig would spill. */
export function digRate(s: WorkmanShape, dist: number): number {
  if (s.work <= 0 || s.move <= 0) return 0;
  const digs = Math.floor((s.carry * CARRY_CAP) / (s.work * HARVEST_MINERAL_POWER));
  if (digs < 1) return 0;
  const loaded = Math.max(1, Math.ceil((s.work + s.carry) / s.move));
  const trip = Math.max(dist, 0) * (loaded + walkPace(s)) + 1;
  return (digs * s.work * HARVEST_MINERAL_POWER) / ((digs - 1) * EXTRACTOR_PERIOD + Math.max(EXTRACTOR_PERIOD, trip));
}

/**
 * Effective working life (ticks) of a creep posted `commute` tiles from
 * its spawn (ported: v1 `effectiveLife`, docblock near-verbatim): it
 * spends ~`commute` ticks walking to its post before it can work or be
 * replaced, so its build cost is amortised over the remainder. Floored
 * at 1 so overhead stays finite for absurd distances. This lands the
 * Tier-1 ledger's "commute is still priced at zero" finding — a
 * 150-tile remote chain quoting ~+4.6 e/t and netting ~0 (Addendum 6,
 * owner 2026-08-24: "shouldn't the body be prorated for travel time").
 * Every body's posting is its PICKUP; only bank-pickup bodies commute
 * zero (Addendum 6, corrected).
 */
export function effectiveLife(commute = 0): number {
  return Math.max(1, CREEP_LIFE - commute);
}

/** Per-tick cost of OWNING a body: its price amortized over its
 * EFFECTIVE life — 1500 ticks less the posting walk. The parts bill
 * every funded step owes at the spawn's bank branch — the tender
 * heartbeat's obligation is the sum of these. */
export function upkeepEt(s: WorkmanShape, commute = 0): number {
  return bodyCost(s) / effectiveLife(commute);
}

/** Spawn machine time to KEEP a body alive: its parts re-bought once per
 * EFFECTIVE life (a commuting body re-spawns more often), in parts/tick
 * against SPAWN_RATE capacity. */
export function spawnTimeEt(s: WorkmanShape, commute = 0): number {
  return partCount(s) / effectiveLife(commute);
}

/** Delivered e/t of CARRY parts shuttling one-way `distance`: capacity over
 * the round trip. Load/unload ticks are the fidelity line's business until
 * M3 refines the model (same stance as workmanCycleRate below). */
export function haulRate(carry: number, distance: number): number {
  return (carry * CARRY_CAP) / (2 * distance);
}

/** Body counts as the part-name list spawnCreep wants (WORK first so the
 * body degrades carry-first under damage — conventional, not load-bearing). */
export function bodyList(s: WorkmanShape): ("work" | "carry" | "move")[] {
  const out: ("work" | "carry" | "move")[] = [];
  for (let i = 0; i < s.work; i++) out.push("work");
  for (let i = 0; i < s.carry; i++) out.push("carry");
  for (let i = 0; i < s.move; i++) out.push("move");
  return out;
}

/**
 * The workman cycle model — the planner's expected-rate primitive and the
 * fidelity line's denominator. A workman fills its carry at the source
 * (carry·50 energy at 2·work e/t), walks `distance` to the sink, unloads
 * (1 tick), walks back. Delivered per cycle = carry·50.
 *
 * `distance` is the snapshot's range estimate, not a path — the F1 line
 * exists precisely to measure how wrong this model is before M3 refines it.
 */
export function workmanCycleRate(s: WorkmanShape, distance: number): number {
  if (s.work <= 0 || s.carry <= 0) return 0;
  const fill = (s.carry * CARRY_CAP) / (HARVEST_POWER * s.work);
  const cycle = fill + 2 * distance + 1;
  return (s.carry * CARRY_CAP) / cycle;
}

/**
 * Workmen needed to saturate one source through the cycle model: only the
 * fill fraction of a cycle is spent harvesting, so effective on-site WORK
 * per body = work · fill/cycle. Clamped to the source's standing room.
 */
export function workmenPerSource(s: WorkmanShape, distance: number, spots: number): number {
  if (s.work <= 0 || s.carry <= 0) return Math.max(1, spots);
  const fill = (s.carry * CARRY_CAP) / (HARVEST_POWER * s.work);
  const cycle = fill + 2 * distance + 1;
  const effectiveWork = s.work * (fill / cycle);
  const wanted = Math.ceil(SOURCE_SATURATION_WORK / Math.max(effectiveWork, 0.01));
  return Math.max(1, Math.min(spots, wanted));
}

export const ATTACK_HIT = 30;
export const SHOT_HIT = 10;
export const HEAL_HIT = 12;
const PART_HITS = 100;

/** A source keeper: TOUGH and MOVE take the first hits, then ATTACK and RANGED_ATTACK by turns. */
export const KEEPER_HITS = 5000;
/** Energy a keeper killed young leaves behind: a fifth of its body's price. */
export const KEEPER_LOOT = 620;
export const KEEPER_SOURCE_ENERGY = 4000;
/** Energy a tick of a source in a keeper room. */
export const KEEPER_SOURCE_RATE = KEEPER_SOURCE_ENERGY / SOURCE_REGEN_TICKS;
const KEEPER_SHIELD = 30;
const KEEPER_ARMS = 10;

export interface FighterShape extends WorkmanShape {
  attack: number;
  heal: number;
}

/** Parts still working after `lost` hits, of `count` that start `first` parts from the front and stand `step` apart. */
function partsLeft(lost: number, first: number, count: number, step = 1): number {
  let left = 0;
  for (let i = 0; i < count; i++) if ((first + i * step + 1) * PART_HITS > lost) left++;
  return left;
}

/**
 * Further hits a fighter loses killing a keeper with `foe` hits from `gap` tiles short of arm's length when it has lost
 * `hurt` already, or Infinity when the keeper wins, and how long it takes. Every tick both strike and both strike
 * back, so each deals its ATTACK twice, and the keeper shoots besides, also at the fighter as it walks up.
 * The fighter's MOVE, all but one, stands in front of its ATTACK.
 */
export function keeperDuel(
  { move, attack, heal }: FighterShape,
  { hurt = 0, foe = KEEPER_HITS, gap = 2 } = {}
): { lost: number; ticks: number } {
  const hits = (move + attack + heal) * PART_HITS - hurt;
  let lost = gap * KEEPER_ARMS * SHOT_HIT;
  let dealt = KEEPER_HITS - foe;
  let ticks = gap;
  while (dealt < KEEPER_HITS && lost < hits) {
    const blows = 2 * ATTACK_HIT * partsLeft(hurt + lost, move - 1, attack);
    if (blows === 0) return { lost: Infinity, ticks };
    ticks++;
    lost +=
      2 * ATTACK_HIT * partsLeft(dealt, KEEPER_SHIELD, KEEPER_ARMS, 2) +
      SHOT_HIT * partsLeft(dealt, KEEPER_SHIELD + 1, KEEPER_ARMS, 2);
    dealt += blows;
  }
  return { lost: lost < hits ? lost : Infinity, ticks };
}

/** Share of its hits a hunter must keep in every duel. */
const HUNTER_RESERVE = 0.2;

/** Whether a hunter that lost `hurt` hits may take on a fresh keeper. */
export function fitToHunt(body: FighterShape, hurt = 0): boolean {
  const hits = (body.move + body.attack + body.heal) * PART_HITS;
  return hurt + keeperDuel(body, { hurt }).lost <= (1 - HUNTER_RESERVE) * hits;
}

/**
 * Share of the time a hunter leaves each keeper of its room standing, over one life after its first round. It finds
 * every keeper out and goes from lair to lair, `hop` ticks apart, healing as it walks. Its front MOVE parts are the
 * first broken and the last mended, and broken parts weigh as much, so it crawls at first. A lair puts out its next
 * keeper 300 ticks after the last was first hurt. 1 when it is no match for a keeper.
 */
export function keeperOutShare(body: FighterShape, lairs: number, hop: number): number {
  if (lairs <= 0 || !fitToHunt(body)) return 1;
  const { move, attack, heal } = body;
  const due = new Array<number>(lairs).fill(0);
  let clock = 0;
  let hurt = 0;
  let out = 0;
  let from = 0;
  for (let visit = 0; clock < CREEP_LIFE; visit++) {
    const lair = visit % lairs;
    for (let walked = visit > 0 ? 0 : hop; walked < hop || clock < due[lair] || !fitToHunt(body, hurt); clock++) {
      const legs = partsLeft(hurt, 0, move - 1) + partsLeft(hurt, move - 1 + attack, 1);
      walked += Math.min(1, legs / (attack + heal));
      hurt = Math.max(0, hurt - heal * HEAL_HIT);
    }
    const gap = clock > due[lair] ? 2 : 0;
    const duel = keeperDuel(body, { hurt, gap });
    const stood = clock + duel.ticks - due[lair];
    due[lair] = clock + gap + 1 + SOURCE_REGEN_TICKS;
    clock += duel.ticks;
    hurt += duel.lost;
    if (visit === lairs - 1) from = clock;
    if (visit >= lairs) out += stood;
  }
  return Math.min(1, out / (lairs * (clock - from)));
}

/**
 * Which lair a hunter goes to next: the first of the round that leaves the keepers out for the fewest ticks, twice
 * round. `due` is when each keeper comes out (0 or less: it stands), `from` the walk to each, `hops` from each to each.
 */
export function nextLair(due: number[], from: number[], hops: number[][], fight: number): number {
  let best = { out: Infinity, end: Infinity, first: 0 };
  const tryRound = (order: number[], left: number[]): void => {
    if (left.length > 0) {
      for (const lair of left) {
        tryRound(
          [...order, lair],
          left.filter(l => l !== lair)
        );
      }
      return;
    }
    const next = due.slice();
    let [clock, out] = [0, 0];
    order.concat(order).forEach((lair, i) => {
      clock += i === 0 ? from[lair] : hops[order[(i - 1) % order.length]][lair];
      out += Math.max(0, clock - next[lair]);
      clock = Math.max(clock, next[lair]);
      next[lair] = clock + SOURCE_REGEN_TICKS;
      clock += fight;
    });
    if (out < best.out || (out === best.out && clock < best.end)) best = { out, end: clock, first: order[0] };
  };
  tryRound(
    [],
    due.map((_, lair) => lair)
  );
  return best.first;
}

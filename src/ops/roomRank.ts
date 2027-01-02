import { Far, RemoteMineralSpec, plan } from "./imagine";
import { Flood, Place, TerrainOf, inKeeperCentre, limitRooms, roomsApart, roomsConnect } from "./paths";
import { ObservedNode, RoomRankEntry, getOpsPlans } from "./ambient";
import {
  compactOwnerSig,
  holderIn,
  huntWalk,
  lastHolder,
  marketHistory,
  ownerSigMatches,
  round2,
  round3
} from "./nodes";
import { creditWorth } from "./worth";
import { effectiveWorth } from "./trade";
import { openTerrainOf } from "./rooms";
import { planSpawnSpot } from "./placement";
import { rankOwnerSig } from "./colonies";

interface Spot {
  x: number;
  y: number;
}

type LandFacts = Omit<Land, "terrain">;

export interface Land {
  terrain: string;
  owner?: "us" | "them";
  controller?: Spot;
  sources: (Spot & { id: string })[];
  lairs?: number;
  mineral?: Spot & { type: string; amount: number; worth?: number };
  spawn?: Spot;
}

export type Catch = Record<string, { by: string; net: number }>;

export interface Ranked {
  room: string;
  ours: boolean;
  alone: number;
  adds: number;
  score: number;
  ore: number;
  sources: number;
  keepers: string[];
  spawnLoad: number;
  cpu: number;
  claim?: { from: string; walk: number };
}

const LEVEL = 8;
const REACH = 200;
const WORTH_HOLDING = 0.5;
const TILES = 50;

type Steps<T> = Generator<undefined, T, undefined>;

function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

const gameHost = global as unknown as { Game?: unknown };

interface Value {
  net: number;
  ore: number;
  sources: number;
  keepers: string[];
  spawnLoad: number;
  cpu: number;
}

interface Reach {
  far: (Far & { id: string })[];
  reserves: Record<string, number>;
  dens: Record<string, { walk: number; lap: number }>;
  remoteMinerals: RemoteMineralSpec[];
}

const STALE_TICKS = 10000;

class Base {
  private readonly at: Place;
  private readonly walks: { sources: number[]; upgrade: number; mineral?: number };
  private readonly reaches = new Map<string, Reach | null>();
  private readonly names: string[];

  public constructor(
    private readonly world: Record<string, LandFacts>,
    private readonly room: string,
    spot: Spot,
    private readonly terrainOf: TerrainOf
  ) {
    const { sources, controller, mineral } = world[room];
    this.at = { room, x: spot.x, y: spot.y };
    this.names = Object.keys(world).filter(n => n !== room && world[n].owner !== "them");
    const flood = new Flood(this.open([]), this.at);
    const walk = (to: Spot, range: number): number => flood.walk({ room, ...to }, range)?.dist ?? Infinity;
    this.walks = {
      sources: sources.map(s => walk(s, 1)),
      upgrade: walk(controller!, 3),
      mineral: mineral && walk(mineral, 1)
    };
  }

  public *best(barred: Set<string>): Steps<Value> {
    const rings = this.names.filter(n => this.world[n].lairs && near(this.room, n) <= 2);
    let held: string[] = [];
    let best = (yield* this.planWith(held, barred))!;
    for (;;) {
      let next: { held: string[]; value: Value } | null = null;
      for (const ring of rings) {
        if (held.includes(ring)) continue;
        const more = [...held, ring].sort();
        const value = yield* this.planWith(more, barred);
        if (value && value.net > (next?.value.net ?? best.net + WORTH_HOLDING)) next = { held: more, value };
      }
      if (!next) return best;
      ({ held, value: best } = next);
    }
  }

  private open(held: string[]): TerrainOf {
    return name => {
      const land = this.world[name];
      if (!land || land.owner === "them" || (land.lairs && !held.includes(name))) return undefined;
      return this.terrainOf(name);
    };
  }

  private *reach(held: string[]): Steps<Reach | null> {
    const key = held.join();
    let reach = this.reaches.get(key);
    if (reach === undefined) {
      reach = yield* this.measure(held);
      this.reaches.set(key, reach);
    }
    return reach;
  }

  private *measure(held: string[]): Steps<Reach | null> {
    const open = this.open(held);
    const flood = new Flood(open, this.at, held);
    const out: Reach = { far: [], reserves: {}, dens: {}, remoteMinerals: [] };
    const shut = Object.keys(this.world).filter(n => !open(n));
    for (const name of held) {
      const sources: ObservedNode[] = this.world[name].sources.map(s => ({
        id: s.id,
        kind: "source",
        room: name,
        x: s.x,
        y: s.y,
        spots: 0
      }));
      const den = huntWalk(this.at, name, sources, shut);
      yield;
      if (!den || den.walk > REACH) return null;
      out.dens[name] = { walk: den.walk, lap: den.lap };
    }
    for (const name of this.names) {
      if (!open(name) || !roomsConnect(open, this.room, name)) continue;
      const { sources, controller, mineral, lairs } = this.world[name];
      for (const s of sources) {
        const walk = flood.walk({ room: name, x: s.x, y: s.y }, 1)?.dist ?? Infinity;
        if (walk <= REACH) out.far.push({ id: s.id, room: name, walk, rich: !controller });
        yield;
      }
      if (mineral && mineral.amount > 0 && (out.dens[name] || inKeeperCentre(name))) {
        const walk = flood.walk({ room: name, x: mineral.x, y: mineral.y }, 1)?.dist ?? Infinity;
        if (walk <= REACH) {
          out.remoteMinerals.push({
            room: name,
            type: mineral.type,
            amount: mineral.amount,
            walk,
            worth: mineral.worth,
            guarded: Boolean(lairs)
          });
        }
        yield;
      }
      const toClaim = controller && flood.walk({ room: name, x: controller.x, y: controller.y }, 1)?.dist;
      if (toClaim) out.reserves[name] = toClaim;
      yield;
    }
    return out;
  }

  private *planWith(held: string[], barred: Set<string>): Steps<Value | null> {
    const reach = yield* this.reach(held);
    if (!reach) return null;
    const { mineral } = this.world[this.room];
    const walk = this.walks.mineral ?? Infinity;
    const far = reach.far.filter(s => !barred.has(s.id));
    if (held.some(name => !far.some(s => s.room === name))) return null;
    const p = plan({
      rcl: LEVEL,
      sources: this.walks.sources.filter(Number.isFinite),
      upgrade: this.walks.upgrade,
      remotes: far,
      reserves: reach.reserves,
      dens: reach.dens,
      ...(mineral && walk < Infinity
        ? { mineral: { type: mineral.type, amount: mineral.amount, worth: mineral.worth, walk } }
        : {}),
      ...(reach.remoteMinerals.length > 0 ? { remoteMinerals: reach.remoteMinerals } : {})
    });
    yield;
    const keepers: string[] = [];
    for (const o of p.ops) if (o.kind === "hunt") keepers.push(o.inputs.room);
    return {
      net: p.net,
      ore: p.ore,
      sources: p.ops.filter(o => o.kind === "mine").length,
      keepers,
      spawnLoad: p.expectedSpawnLoad,
      cpu: p.expectedCpuPerTick
    };
  }
}

export function near(a: string, b: string): number {
  return roomsApart(a, b);
}

function claimers(world: Record<string, LandFacts>, terrainOf: TerrainOf): (room: string) => Ranked["claim"] {
  const open: TerrainOf = name => (world[name] && world[name].owner !== "them" ? terrainOf(name) : undefined);
  const hubs = Object.keys(world).filter(n => world[n].owner === "us" && world[n].spawn);
  const floods = hubs.map(from => ({ from, flood: new Flood(open, { room: from, ...world[from].spawn! }) }));
  return room => {
    let best: Ranked["claim"];
    for (const { from, flood } of floods) {
      if (!roomsConnect(open, from, room)) continue;
      const walk = flood.walk({ room, ...world[room].controller! }, 1)?.dist ?? Infinity;
      if (walk < (best?.walk ?? CREEP_CLAIM_LIFE_TIME)) best = { from, walk };
    }
    return best;
  };
}

function* rankOne(
  world: Record<string, LandFacts>,
  room: string,
  caught: Catch,
  terrainOf: TerrainOf,
  claimFor?: (room: string) => Ranked["claim"]
): Steps<Ranked | null> {
  const land = world[room];
  if (!land || !land.controller || land.owner === "them" || land.sources.length === 0) return null;
  if (!terrainOf(room)) return null;
  const { controller, owner, sources, spawn } = land;
  const spot =
    spawn ??
    planSpawnSpot(
      room,
      [...sources, controller].map(({ x, y }) => ({ x, y }))
    );
  if (!spot) return null;
  yield;
  const base = new Base(world, room, spot, terrainOf);
  yield;
  const others = Object.keys(world).filter(n => n !== room && world[n].owner === "us");
  const barred = new Set<string>();
  for (const other of others) for (const s of world[other].sources) barred.add(s.id);
  for (const id of Object.keys(caught)) if (caught[id].by !== room) barred.add(id);
  const alone = yield* base.best(new Set());
  const lost = sources.reduce((n, s) => n + (caught[s.id] && caught[s.id].by !== room ? caught[s.id].net : 0), 0);
  const adds = barred.size > 0 ? (yield* base.best(barred)).net - lost : alone.net;
  const { net, ...rest } = alone;
  return {
    room,
    ours: owner === "us",
    alone: net,
    adds,
    score: (net + adds) / 2,
    ...rest,
    claim: owner === "us" ? undefined : claimFor?.(room)
  };
}

function liveWorld(): Record<string, LandFacts> {
  const world: Record<string, LandFacts> = {};
  const entry = (room: string): LandFacts => world[room] ?? (world[room] = { sources: [] });
  const facts = Memory.opsRooms ?? {};
  const prices = marketHistory();
  const hasMarket = creditWorth(prices) !== null;
  const market = { usual: prices.usual, bids: () => [] };
  for (const [room, fact] of Object.entries(facts)) {
    const land = entry(room);
    if (fact.guards && fact.guards.length > 0) land.lairs = fact.guards.length;
    if (fact.mineral) {
      const amount = typeof MINERAL_DENSITY !== "undefined" ? MINERAL_DENSITY[fact.mineral.density] ?? 0 : 0;
      if (amount > 0) {
        const { x, y, type } = fact.mineral;
        land.mineral = hasMarket ? { x, y, type, amount, worth: effectiveWorth(type, market) } : { x, y, type, amount };
      }
    }
  }
  for (const [key, obs] of Object.entries(Memory.opsWorld ?? {})) {
    const land = entry(obs.room);
    if (obs.kind === "controller") {
      land.controller = { x: obs.x, y: obs.y };
      land.owner = lastHolder(obs);
    } else if (obs.kind === "source") {
      land.sources.push({ id: (obs.id ?? key).replace(/^src:/, ""), x: obs.x, y: obs.y });
    }
  }
  const me = Object.values(Game.spawns ?? {})[0]?.owner?.username;
  for (const [room, live] of Object.entries(Game.rooms ?? {})) {
    const ctrl = live.controller;
    if (!ctrl) continue;
    const land = entry(room);
    land.controller = { x: ctrl.pos.x, y: ctrl.pos.y };
    land.owner = holderIn(ctrl, me);
    if (ctrl.my && typeof live.find === "function") {
      const spawn = live.find(FIND_MY_SPAWNS).find(s => typeof s.isActive !== "function" || s.isActive());
      if (spawn) land.spawn = { x: spawn.pos.x, y: spawn.pos.y };
    }
  }
  return world;
}

function staleRooms(world: Record<string, LandFacts>): { room: string; sig: string }[] {
  const prev = Memory.roomRanks ?? {};
  const owners: Record<string, "us" | "them" | undefined> = {};
  for (const n in world) owners[n] = world[n].owner;
  const stale: { room: string; sig: string; tier: number; at: number }[] = [];
  for (const room in world) {
    const land = world[room];
    if (!land.controller || land.owner === "them" || land.sources.length === 0) continue;
    const sig = rankOwnerSig(room, owners);
    const cached = prev[room];
    if (!cached) {
      stale.push({ room, sig, tier: 0, at: -1 });
    } else if (!ownerSigMatches(cached.ownerSig, sig)) {
      stale.push({ room, sig, tier: 1, at: cached.at });
    } else if (Game.time - cached.at >= STALE_TICKS) {
      stale.push({ room, sig, tier: 2, at: cached.at });
    }
  }
  return stale.sort((a, b) => a.tier - b.tier || a.at - b.at || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0));
}

interface Ranking {
  room: string;
  sig: string;
  steps: Steps<Ranked | null>;
}
let halfway: Ranking | undefined;

const BUCKET_KEPT = 9000;
const CUTOFF_SHARE = 0.7;

export function spareCpu(cpu: CPU): number {
  const { bucket, limit, tickLimit } = cpu;
  if (bucket < BUCKET_KEPT) return 0;
  const most = tickLimit === undefined ? limit : tickLimit * CUTOFF_SHARE;
  return Math.max(0, Math.min(limit + bucket - BUCKET_KEPT, most) - cpu.getUsed());
}

export function tickRoomRanks(budgetMs: number, maxRooms = 1): number {
  if (budgetMs <= 0 || maxRooms <= 0) return 0;
  const cpuNow = (): number => (typeof Game.cpu?.getUsed === "function" ? Game.cpu.getUsed() : 0);
  const start = cpuNow();
  const isSpent = (): boolean => cpuNow() - start >= budgetMs;
  let done = 0;
  const goOn = (ranking: Ranking): boolean => {
    halfway = undefined;
    for (;;) {
      if (isSpent()) {
        halfway = ranking;
        return false;
      }
      const step = ranking.steps.next();
      if (!step.done) continue;
      const row = step.value;
      if (!row) return true;
      const ranks: Record<string, RoomRankEntry> = Memory.roomRanks ?? (Memory.roomRanks = {});
      const alone = round2(row.alone);
      const added = round2(row.adds);
      ranks[ranking.room] = {
        alone,
        added,
        mean: round3((alone + added) / 2),
        at: Game.time,
        ownerSig: compactOwnerSig(ranking.sig)
      };
      done++;
      return true;
    }
  };
  if (halfway && !goOn(halfway)) return done;
  if (done >= maxRooms) return done;
  const world = liveWorld();
  const stale = staleRooms(world);
  if (stale.length === 0) return done;
  const ours = Object.keys(world).filter(n => world[n].owner === "us");
  const caught = catches(getOpsPlans(), ours);
  for (const { room, sig } of stale) {
    if (done >= maxRooms || !goOn({ room, sig, steps: rankOne(world, room, caught, openTerrainOf) })) break;
  }
  return done;
}

export function rankRooms(
  world: Record<string, Land>,
  caught: Catch = {},
  names: string[] = Object.keys(world)
): Ranked[] {
  const before = gameHost.Game;
  gameHost.Game = {
    map: {
      getRoomTerrain: (name: string) => {
        const { terrain } = world[name];
        return {
          get: (x: number, y: number) => (x < 0 || y < 0 || x > 49 || y > 49 ? 1 : Number(terrain[y * TILES + x]))
        };
      }
    }
  };
  limitRooms([], {});
  const terrainOf: TerrainOf = name => {
    const land = world[name];
    return land ? (x, y) => Number(land.terrain[y * TILES + x]) : undefined;
  };
  try {
    const rows: Ranked[] = [];
    const claimFor = claimers(world, terrainOf);
    for (const room of names) {
      const row = finish(rankOne(world, room, caught, terrainOf, claimFor));
      if (row) rows.push(row);
    }
    return rows.sort((a, b) => b.score - a.score);
  } finally {
    gameHost.Game = before;
  }
}

interface OpRecord {
  kind?: string;
  retiring?: boolean;
  inputs?: { sourceNodeId?: string; forId?: string };
  score?: { energyEt?: number; gives?: { rate?: number }[] };
}

export function catches(plans: Record<string, { ops: unknown[] }>, ours: string[]): Catch {
  const caught: Catch = {};
  for (const by of ours) {
    const ops = (plans[by]?.ops ?? []) as OpRecord[];
    for (const mine of ops) {
      if (mine.kind !== "mine" || mine.retiring) continue;
      const src = mine.inputs?.sourceNodeId ?? "";
      const serves = (job = ""): boolean => job === `mine:${src}` || new RegExp(`^\\w*[hH]aul:${src}->`).test(job);
      const crews = ops
        .filter(o => o.kind === "spawn" && serves(o.inputs?.forId))
        .reduce((n, o) => n + (o.score?.energyEt ?? 0), 0);
      caught[src.replace(/^src:/, "")] = { by, net: (mine.score?.gives?.[0]?.rate ?? 0) - crews };
    }
  }
  return caught;
}

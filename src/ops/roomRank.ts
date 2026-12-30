import { Far, plan } from "./imagine";
import { Flood, Place, TerrainOf, limitRooms, roomsApart, roomsConnect } from "./paths";
import { ObservedNode } from "./ambient";
import { huntWalk } from "./nodes";
import { planSpawnSpot } from "./placement";

interface Spot {
  x: number;
  y: number;
}

export interface Land {
  terrain: string;
  owner?: "us" | "them";
  controller?: Spot;
  sources: (Spot & { id: string })[];
  lairs?: number;
  mineral?: Spot & { type: string; amount: number };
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
}

class Base {
  private readonly at: Place;
  private readonly walks: { sources: number[]; upgrade: number; mineral?: number };
  private readonly reaches = new Map<string, Reach | null>();
  private readonly names: string[];

  public constructor(private readonly world: Record<string, Land>, private readonly room: string, spot: Spot) {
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

  public best(barred: Set<string>): Value {
    const rings = this.names.filter(n => this.world[n].lairs && near(this.room, n) <= 2);
    let held: string[] = [];
    let best = this.planWith(held, barred)!;
    for (;;) {
      let next: { held: string[]; value: Value } | null = null;
      for (const ring of rings) {
        if (held.includes(ring)) continue;
        const more = [...held, ring].sort();
        const value = this.planWith(more, barred);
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
      return (x, y) => Number(land.terrain[y * TILES + x]);
    };
  }

  private reach(held: string[]): Reach | null {
    const key = held.join();
    let reach = this.reaches.get(key);
    if (reach === undefined) {
      reach = this.measure(held);
      this.reaches.set(key, reach);
    }
    return reach;
  }

  private measure(held: string[]): Reach | null {
    const open = this.open(held);
    const flood = new Flood(open, this.at);
    const out: Reach = { far: [], reserves: {}, dens: {} };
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
      if (!den || den.walk > REACH) return null;
      out.dens[name] = { walk: den.walk, lap: den.lap };
    }
    for (const name of this.names) {
      if (!open(name) || !roomsConnect(open, this.room, name)) continue;
      const { sources, controller } = this.world[name];
      for (const s of sources) {
        const walk = flood.walk({ room: name, x: s.x, y: s.y }, 1)?.dist ?? Infinity;
        if (walk <= REACH) out.far.push({ id: s.id, room: name, walk, rich: !controller });
      }
      const toClaim = controller && flood.walk({ room: name, x: controller.x, y: controller.y }, 1)?.dist;
      if (toClaim) out.reserves[name] = toClaim;
    }
    return out;
  }

  private planWith(held: string[], barred: Set<string>): Value | null {
    const reach = this.reach(held);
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
      ...(mineral && walk < Infinity ? { mineral: { type: mineral.type, amount: mineral.amount, walk } } : {})
    });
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

function claimers(world: Record<string, Land>): (room: string) => Ranked["claim"] {
  const open: TerrainOf = name =>
    world[name] && world[name].owner !== "them" ? (x, y) => Number(world[name].terrain[y * TILES + x]) : undefined;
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
  try {
    const rows: Ranked[] = [];
    const claimFor = claimers(world);
    for (const room of names) {
      const { controller, owner, sources, spawn } = world[room];
      if (!controller || owner === "them" || sources.length === 0) continue;
      const spot =
        spawn ??
        planSpawnSpot(
          room,
          [...sources, controller].map(({ x, y }) => ({ x, y }))
        );
      if (!spot) continue;
      const base = new Base(world, room, spot);
      const others = Object.keys(world).filter(n => n !== room && world[n].owner === "us");
      const barred = new Set<string>();
      for (const other of others) for (const s of world[other].sources) barred.add(s.id);
      for (const id of Object.keys(caught)) if (caught[id].by !== room) barred.add(id);
      const alone = base.best(new Set());
      const lost = sources.reduce((n, s) => n + (caught[s.id] && caught[s.id].by !== room ? caught[s.id].net : 0), 0);
      const adds = barred.size > 0 ? base.best(barred).net - lost : alone.net;
      const { net, ...rest } = alone;
      rows.push({
        room,
        ours: owner === "us",
        alone: net,
        adds,
        score: (net + adds) / 2,
        ...rest,
        claim: owner === "us" ? undefined : claimFor(room)
      });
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

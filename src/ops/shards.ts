/**
 * Other shards. Each is a graph run by its own copy of the bot, with its own Memory: a creep that goes through a gate
 * arrives without a job, and only what is written to InterShardMemory comes back. CPU is the switch: a shard counts
 * once it has some. Without rooms it gets enough to be looked at; from its first room on the CPU follows the rooms.
 */
import type { Gate } from "./ambient";
import type { Trade } from "./types";
import { hopsBetween } from "./rooms";

/** Ticks between two readings, and two writings, of the news. */
export const NEWS_EVERY = 50;
const ADDRESS = "/";

export interface Land {
  room: string;
  sources: number;
  /** From the gate to its controller. */
  walk: number;
}

/** Our first room there. */
export interface Base {
  room: string;
  /** Its spawn stands: it lives by itself. */
  standing: boolean;
  /** All our rooms on that shard. */
  rooms: number;
  /** From the gate to its controller. */
  walk: number;
  /** Tiles to dig from, for each of its sources. */
  spots: number[];
}

/** What is known round the room where creeps from another shard arrive. */
export interface News {
  room: string;
  /** Rooms still to be looked at. */
  unseen: number;
  /** Gates in reach to shards further out where there is still something to look at. */
  beyond?: number;
  /** The shards the gates in this room lead to. */
  to?: string[];
  /** Free rooms, the best first. */
  lands: Land[];
  base?: Base;
}

/** The far side of a gate, named like a room. */
export const addressOf = ({ to }: Gate): string => `${to.shard}${ADDRESS}${to.room}`;

/** The gate to an address, and the room it is in. When `from` is given, picks the nearest room with one. */
export function gateTo(address: string, from?: string): (Gate & { room: string }) | undefined {
  if (!address.includes(ADDRESS)) return undefined;
  let best: (Gate & { room: string }) | undefined;
  let bestHops = Infinity;
  for (const [room, { gates = [] }] of Object.entries(Memory.opsRooms ?? {})) {
    const gate = gates.find(g => addressOf(g) === address);
    if (!gate) continue;
    if (!from) return { ...gate, room };
    const hops = hopsBetween(from, room);
    if (hops < bestHops) {
      bestHops = hops;
      best = { ...gate, room };
    }
  }
  return best;
}

export const crossId = (trade: Trade, to: string): string => `cross:${trade}:${to}`;

const heard = new Map<string, { tick: number; news: News[] }>();

export function newsFrom(shard: string): News[] {
  const last = heard.get(shard);
  if (last && Game.time >= last.tick && Game.time - last.tick < NEWS_EVERY) return last.news;
  let news: News[] = [];
  try {
    const parsed: unknown = JSON.parse(InterShardMemory.getRemote(shard) || "[]");
    news = Array.isArray(parsed) ? (parsed as News[]) : last?.news ?? [];
  } catch {
    news = last?.news ?? [];
  }
  heard.set(shard, { tick: Game.time, news });
  return news;
}

export function tellNews(news: News[]): void {
  if (typeof InterShardMemory !== "undefined") InterShardMemory.setLocal(JSON.stringify(news));
}

/** The other shards that run our code. */
export function liveShards(): string[] {
  if (typeof InterShardMemory === "undefined") return [];
  const limits = Game.cpu.shardLimits ?? {};
  return Object.keys(limits).filter(shard => shard !== Game.shard.name && limits[shard] > 0);
}

export const shardsBeyond = (gates: Gate[] = []): string[] => [...new Set(gates.map(g => g.to.shard))];

function gatesHere(): Gate[] {
  const out: Gate[] = [];
  for (const { gates = [] } of Object.values(Memory.opsRooms ?? {})) out.push(...gates);
  return out;
}

function gatesTold(shard: string): string[] {
  const out: string[] = [];
  for (const { to = [] } of newsFrom(shard)) out.push(...to);
  return out;
}

let measured: { tick: number; rooms: typeof Memory.opsRooms; game: Game; out: Record<string, number> } | undefined;

/** Gates between each shard and the nearest one where a spawn of ours stands. */
function shardsOut(): Record<string, number> {
  const rooms = Memory.opsRooms;
  if (measured && measured.tick === Game.time && measured.rooms === rooms && measured.game === Game)
    return measured.out;
  const here = Game.shard.name;
  const live = liveShards();
  const leadsTo = (shard: string): string[] => (shard === here ? shardsBeyond(gatesHere()) : gatesTold(shard));
  const queue = live.filter(shard => newsFrom(shard).some(n => n.base?.standing));
  if (Object.keys(Game.spawns ?? {}).length > 0) queue.push(here);
  const out: Record<string, number> = {};
  for (const shard of queue) out[shard] = 0;
  for (const shard of queue) {
    for (const next of leadsTo(shard)) {
      if (out[next] !== undefined || (next !== here && !live.includes(next))) continue;
      out[next] = out[shard] + 1;
      queue.push(next);
    }
  }
  measured = { tick: Game.time, rooms, game: Game, out };
  return out;
}

/** Whether a scout is of use beyond, on a shard that runs our code. A room not seen yet or with unseen rooms around
 * it is worth it on any shard. One already swept is only for what lies behind it, and only further out, or scouts
 * would go back and forth. */
export function worthLooking({ to }: Gate): boolean {
  if (!liveShards().includes(to.shard)) return false;
  const news = newsFrom(to.shard);
  const there = news.find(n => n.room === to.room);
  if (news.length > 0 && (!there || there.unseen !== 0)) return true;
  const out = shardsOut();
  if (!(out[to.shard] > out[Game.shard.name])) return false;
  return !there || (there.beyond ?? 0) > 0;
}

/** Our rooms on another shard, as last told. */
const roomsOn = (shard: string): number => newsFrom(shard).find(n => n.base)?.base?.rooms ?? 0;

export const roomsElsewhere = (): number => liveShards().reduce((sum, shard) => sum + roomsOn(shard), 0);

/** The least a shard with a room of ours is left with. */
const CPU_FLOOR = 20;
/** The game takes a new split once in 12 hours, so one is made only for a shard this far under its share. */
const SHORT_OF_SHARE = 0.75;

/** The limits by rooms, or null while those there are will do. Shards without rooms are not touched. */
export function shareCpu(limits: Record<string, number>, rooms: Record<string, number>): Record<string, number> | null {
  const shards = Object.keys(limits)
    .filter(s => limits[s] > 0 && rooms[s] > 0)
    .sort((a, b) => rooms[a] - rooms[b]);
  if (shards.length < 2) return null;
  let cpu = shards.reduce((sum, s) => sum + limits[s], 0);
  let left = shards.reduce((sum, s) => sum + rooms[s], 0);
  const shares = { ...limits };
  // The fewest rooms first, so that a floor is paid by those with more.
  for (const s of shards) {
    shares[s] = rooms[s] === left ? cpu : Math.max(CPU_FLOOR, Math.floor((cpu * rooms[s]) / left));
    cpu -= shares[s];
    left -= rooms[s];
  }
  if (shards.some(s => shares[s] < CPU_FLOOR)) return null;
  return shards.some(s => limits[s] < shares[s] * SHORT_OF_SHARE) ? shares : null;
}

/** All that a shard without rooms gets, for its scouts. */
const SCOUT_CPU = 3;

/** The shards beyond a gate here or on a shard that tells of it, or with CPU, where we have no room. One with CPU that
 * has told nothing yet may have some. */
function roomless(): string[] {
  const live = liveShards();
  const beyond = new Set(shardsBeyond(gatesHere()));
  for (const shard of live) for (const next of gatesTold(shard)) beyond.add(next);
  const told = live.filter(shard => newsFrom(shard).length > 0 && roomsOn(shard) === 0);
  return [...[...beyond].filter(shard => shard !== Game.shard.name && !live.includes(shard)), ...told];
}

/** The limits with each of `scouted` at what its scouts need, the difference being on `payer`. */
function scoutShares(limits: Record<string, number>, payer: string, scouted: string[]): Record<string, number> | null {
  const wrong = scouted.filter(shard => limits[shard] !== SCOUT_CPU);
  const left = wrong.reduce((cpu, shard) => cpu + (limits[shard] ?? 0) - SCOUT_CPU, limits[payer]);
  if (wrong.length === 0 || !(left >= CPU_FLOOR)) return null;
  const shares = { ...limits, [payer]: left };
  for (const shard of wrong) shares[shard] = SCOUT_CPU;
  return shares;
}

/** The shard with the most rooms splits the CPU for all. */
export function splitCpu(ours: number): void {
  if (Memory.shareCpu === false || typeof InterShardMemory === "undefined") return;
  const others = liveShards();
  const { name } = Game.shard;
  if (others.some(s => roomsOn(s) > ours || (roomsOn(s) === ours && s < name))) return;
  const rooms: Record<string, number> = { [name]: ours };
  for (const s of others) rooms[s] = roomsOn(s);
  const limits = Game.cpu.shardLimits ?? {};
  const scouted = scoutShares(limits, name, roomless());
  const shares = shareCpu(scouted ?? limits, rooms) ?? scouted;
  if (shares && Game.cpu.setShardLimits(shares) === OK) console.log(`[ops] cpu by rooms: ${JSON.stringify(shares)}`);
}

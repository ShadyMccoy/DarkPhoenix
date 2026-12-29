/**
 * Other shards. Each is a graph run by its own copy of the bot, with its own Memory: a creep that goes through a gate
 * arrives without a job, and only what is written to InterShardMemory comes back. CPU is the switch: a shard counts
 * once it has some, set by hand with Game.cpu.setShardLimits (once in 12 hours).
 */
import type { Gate } from "./ambient";
import type { Trade } from "./types";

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
  /** Free rooms, the best first. */
  lands: Land[];
  base?: Base;
}

/** The far side of a gate, named like a room. */
export const addressOf = ({ to }: Gate): string => `${to.shard}${ADDRESS}${to.room}`;

/** The gate to an address, and the room it is in. */
export function gateTo(address: string): (Gate & { room: string }) | undefined {
  if (!address.includes(ADDRESS)) return undefined;
  for (const [room, { gates = [] }] of Object.entries(Memory.opsRooms ?? {})) {
    const gate = gates.find(g => addressOf(g) === address);
    if (gate) return { ...gate, room };
  }
  return undefined;
}

export const crossId = (trade: Trade, to: string): string => `cross:${trade}:${to}`;

const heard = new Map<string, { tick: number; news: News[] }>();

export function newsFrom(shard: string): News[] {
  const last = heard.get(shard);
  if (last && Game.time - last.tick < NEWS_EVERY) return last.news;
  let news: News[] = [];
  try {
    news = JSON.parse(InterShardMemory.getRemote(shard) || "[]") as News[];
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

/** Whether a scout is of use beyond: the shard runs our code, and has not said that all is seen. */
export function worthLooking({ to }: Gate): boolean {
  return liveShards().includes(to.shard) && newsFrom(to.shard).find(n => n.room === to.room)?.unseen !== 0;
}

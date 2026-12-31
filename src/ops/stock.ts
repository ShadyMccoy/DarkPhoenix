import { CREEP_LIFE } from "../primitives";
import type { NodeGraph } from "./types";

/** The rate that spends a stock within one creep life, so the crew hired for it dies as it runs out. */
export function stockFlow(stored: number, float: number): number {
  return Math.max(0, stored - float) / CREEP_LIFE;
}

/** How far ahead a unit of energy still has worth (owner 2026-12-28). */
export const HORIZON = 200000;

/** What a room should keep: a unit that waits loses its share of the horizon, one that is shipped loses `loss`. */
export const keepStock = (burnEt: number, loss: number, stays = HORIZON): number => burnEt * loss * stays;

/** Energy banked beside the spawn. */
export function bankedEnergy(graph: NodeGraph): number {
  const spawn = graph.spawnNode;
  const storage = spawn?.stores?.find(s => s.structureType === "storage");
  return storage?.store ? storage.store.energy : spawn?.bufferedEnergy ?? 0;
}

/** What the bank holds beyond topping up the spawn and extensions to one full load. */
export function bankSpare(graph: NodeGraph): number {
  const { energyAvailable, energyCapacityAvailable } = graph.rooms[graph.roomName];
  return bankedEnergy(graph) - (energyCapacityAvailable - energyAvailable);
}

const BANK_RESERVE = 1000;

/** Banked energy kept from upgrading, so that a room's only spawn does not wait for income. From RCL7 on there are more
 * spawns and next to no such waits, and energy kept there is missed by the rooms it feeds. */
export function bankReserve(graph: NodeGraph): number {
  const { rcl, energyCapacityAvailable } = graph.rooms[graph.roomName];
  const spawn = graph.spawnNode;
  const stored = spawn?.stores?.some(s => s.structureType === "storage");
  return spawn?.filler && stored && rcl < 7 ? Math.min(BANK_RESERVE, energyCapacityAvailable) : 0;
}

/** The bank as a flow, with what other rooms bring to it. One refill of the spawn and extensions stays behind. */
export function bankFlow(graph: NodeGraph): number {
  const { energyCapacityAvailable } = graph.rooms[graph.roomName];
  return stockFlow(bankedEnergy(graph), energyCapacityAvailable) + (graph.spawnNode?.inflowEt ?? 0);
}

interface Spot {
  x: number;
  y: number;
  roomName: string;
}

/** How close to the spawn energy is the spawn's, whoever else is near. The bank tile lies within it. */
export const BANK_RANGE = 2;

/** Items that belong to `mine` rather than `other`. The spawn's own ring stays the spawn's:
 * a bank between a spawn and a close controller is what builders and upgraders draw on. */
export function nearer<T extends { pos: Spot }>(items: T[], mine: Spot, other: Spot | null, mineIsSpawn: boolean): T[] {
  if (!other || items.length === 0) return items;
  const at = (a: Spot, b: Spot): number =>
    a.roomName !== b.roomName ? Infinity : Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const [spawn, rival] = mineIsSpawn ? [mine, other] : [other, mine];
  const spawnOwns = (p: Spot): boolean => at(p, spawn) <= BANK_RANGE || at(p, spawn) <= at(p, rival);
  const kept = items.filter(i => spawnOwns(i.pos) === mineIsSpawn);
  return kept.length === items.length ? items : kept;
}

import { CREEP_LIFE } from "../primitives";
import type { NodeGraph } from "./types";

/** The rate that spends a stock within one creep life, so the crew hired for it dies as it runs out. */
export function stockFlow(stored: number, float: number): number {
  return Math.max(0, stored - float) / CREEP_LIFE;
}

/** Energy banked beside the spawn, as a flow. One refill of the spawn and extensions stays behind. */
export function bankFlow(graph: NodeGraph): number {
  const spawn = graph.spawnNode;
  const storage = spawn?.stores?.find(s => s.structureType === "storage");
  return stockFlow(
    storage?.store ? storage.store.energy : spawn?.bufferedEnergy ?? 0,
    graph.rooms[graph.roomName].energyCapacityAvailable
  );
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

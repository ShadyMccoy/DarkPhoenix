import { CREEP_LIFE } from "../primitives";
import type { NodeGraph } from "./types";

/** The rate that spends a stock within one creep life, so the crew hired for it dies as it runs out. */
export function stockFlow(stored: number, float: number): number {
  return Math.max(0, stored - float) / CREEP_LIFE;
}

/** Energy banked beside the spawn, as a flow. One refill of the spawn and extensions stays behind. */
export function bankFlow(graph: NodeGraph): number {
  return stockFlow(graph.spawnNode?.bufferedEnergy ?? 0, graph.rooms[graph.roomName].energyCapacityAvailable);
}

interface Spot {
  x: number;
  y: number;
  roomName: string;
}

export function nearer<T extends { pos: Spot }>(items: T[], mine: Spot, other: Spot | null, ties: boolean): T[] {
  if (!other || items.length === 0) return items;
  const at = (a: Spot, b: Spot): number =>
    a.roomName !== b.roomName ? Infinity : Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const kept = items.filter(i => (ties ? at(i.pos, mine) <= at(i.pos, other) : at(i.pos, mine) < at(i.pos, other)));
  return kept.length === items.length ? items : kept;
}

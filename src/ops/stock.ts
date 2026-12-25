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

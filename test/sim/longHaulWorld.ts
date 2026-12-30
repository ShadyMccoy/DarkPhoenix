/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * test/sim/longHaulWorld.ts — live E1S24 (shard0) on 2026-12-30: RCL2, one source at home and five in unreserved
 * rooms up to 189 tiles away. Other players hold four of the rooms between.
 */
import { addCaptured } from "./keeperWorld";

export const LONG_HAUL_HOME = "E1S24";
/** Tiles from the spawn to each source, as the live bot measured them. */
export const LONG_HAUL_WALKS: Record<string, number[]> = {
  E1S24: [5],
  E1S23: [74],
  E2S23: [108, 125]
};
/** One source each, 189 tiles away. Mining them too costs the controller a tenth of what it gets in 6,000 ticks. */
export const TOO_FAR = ["E3S22", "E3S21"];
/** The way there: E1S24 has no exit to E1S23. */
const BETWEEN = ["E0S24", "E0S23"];
const FOREIGN = ["E1S22", "E3S23"];
const FOREIGN_RESERVED = ["E2S22", "E3S24"];

export function addLongHaul(sim: any): void {
  addCaptured(sim, [...Object.keys(LONG_HAUL_WALKS), ...TOO_FAR, ...BETWEEN, ...FOREIGN, ...FOREIGN_RESERVED], {
    home: LONG_HAUL_HOME,
    spawn: { x: 26, y: 34 },
    level: 2,
    exts: 5,
    foreign: FOREIGN,
    foreignReserved: FOREIGN_RESERVED
  });
  sim.memoryData.claimRooms = false;
}

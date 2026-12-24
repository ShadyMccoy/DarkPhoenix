import type { OpActual, OpPlan } from "./types";

export interface ObservedNode {
  id: string;
  kind: "source" | "controller";
  room: string;
  x: number;
  y: number;
  spots: number;
  controllerNodeId?: string;
  owned?: boolean;
  reservedUntil?: number;
  energyCapacity?: number;
}

declare global {
  interface CreepMemory {
    opRoom?: string;
    spawnedAt?: number;
    arrived?: boolean;
    /** Filler: committed to the walk to the spawn. */
    toSpawn?: boolean;
    /** Last packed tile (x * 50 + y) and room name for idle / traffic-jam tracking. */
    lp?: number;
    lr?: string;
  }

  interface Memory {
    opsPlans?: Record<string, OpPlan>;
    opsActuals?: Record<string, Record<string, OpActual>>;
    opsWindowStart?: number;
    opsWorld?: Record<string, ObservedNode>;
  }
}

export {};

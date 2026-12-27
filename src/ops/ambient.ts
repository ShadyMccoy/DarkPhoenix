import type { RoomLedger, Variance } from "./ledger";
import type { OpPlan } from "./types";
import type { SpawnPick } from "./planner";

export type SpawnReport = Omit<SpawnPick, "op"> & {
  tick: number;
  order?: string;
  energy: number;
  capacity: number;
};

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
    job?: string;
    /** Hysteresis bit: true = delivering. */
    d?: boolean;
    opRoom?: string;
    spawnedAt?: number;
    arrived?: boolean;
    /** Hauler: too old to deliver another load, so nobody hands it one. */
    retired?: boolean;
    /** Digger: what it is bringing from the storage to the terminal. */
    fetch?: ResourceConstant;
    /** Lab tender: the reaction under way. */
    make?: string;
    /** Filler: committed to the walk to the spawn. */
    toSpawn?: boolean;
    /** Last packed tile (x * 50 + y) and room name for idle / traffic-jam tracking. */
    lp?: number;
    lr?: string;
    /** Set only by the traffic scenario harness. */
    moveGoal?: { x: number; y: number };
    goalRoom?: string;
  }

  interface Memory {
    opsPlans?: Record<string, OpPlan>;
    opsLedger?: Record<string, RoomLedger>;
    /** Last closed window per room. */
    opsVariance?: Record<string, Variance[]>;
    opsWorld?: Record<string, ObservedNode>;
    /** Last spawn choice per room and why; overwritten, never read by the bot. */
    opsSpawn?: Record<string, SpawnReport>;
  }
}

export {};

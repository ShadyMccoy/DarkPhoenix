import type { OpActual, OpPlan } from "./types";

declare global {
  interface CreepMemory {
    opRoom?: string;
    spawnedAt?: number;
    arrived?: boolean;
  }

  interface Memory {
    opsPlans?: Record<string, OpPlan>;
    opsActuals?: Record<string, Record<string, OpActual>>;
    opsWindowStart?: number;
  }
}

export {};

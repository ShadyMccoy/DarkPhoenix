import type { RoomLedger, Variance } from "./ledger";
import type { OpPlan } from "./types";
import type { SpawnPick } from "./planner";

export type SpawnReport = Omit<SpawnPick, "op"> & {
  tick: number;
  order?: string;
  energy: number;
  capacity: number;
};

export interface Wall {
  x: number;
  y: number;
  hits: number;
}

export interface ObservedNode {
  id: string;
  kind: "source" | "controller";
  room: string;
  x: number;
  y: number;
  spots: number;
  controllerNodeId?: string;
  owned?: boolean;
  /** Controller held or reserved by another player. */
  taken?: boolean;
  /** Taken by Invaders only: nobody lives there. */
  invaders?: boolean;
  /** Source only: its tiles that are not rock. `spots` are those with no wall built on them. */
  ground?: number;
  /** Walls are built on every open tile round it: no creep gets there. */
  sealed?: boolean;
  /** Sealed only: the weakest of those walls a creep can walk up to. */
  wall?: Wall;
  reservedUntil?: number;
  takenUntil?: number;
  energyCapacity?: number;
}

export type StoredObservedNode = Omit<ObservedNode, "id"> & { id?: string };

/** Armed hostiles in a room. It lasts until the oldest age the last look promised them. */
export interface Raid {
  until: number;
  hits: number;
  /** Damage a tick at range, and healing a tick. */
  shots: number;
  heal: number;
  /** Invaders only: no player is among them. */
  npc: boolean;
}

export interface Portal {
  x: number;
  y: number;
  to: { x: number; y: number; room: string };
  /** The tick it vanishes, if it is known to. */
  closes?: number;
}

/** A portal to another shard. */
export interface Gate {
  x: number;
  y: number;
  to: { shard: string; room: string };
}

export interface MineralFact {
  x: number;
  y: number;
  type: MineralConstant;
  density: number;
}

export interface RoomRankEntry {
  alone: number;
  added: number;
  mean: number;
  at: number;
  ownerSig: string;
}

/** Energy on one tile that nobody of ours put there. */
export interface Hoard {
  x: number;
  y: number;
  stored: number;
  /** On the ground, where it rots. */
  loose: number;
  /** In a building whose owner is gone. */
  left?: boolean;
  /** What still comes in each tick, seen running over, and until when to count on it. */
  refill?: number;
  until?: number;
}

export interface ObservedRoom {
  /** Last tick it was visible. */
  seen?: number;
  /** Not to be entered before this tick: a stronghold or another player's room. */
  closedUntil?: number;
  /** Lairs and what their keepers guard. The room may be crossed out of their reach. */
  guards?: { x: number; y: number }[];
  mineral?: MineralFact;
  /** Ways out to rooms that need not be neighbours, on this shard only. */
  portals?: Portal[];
  gates?: Gate[];
  raid?: Raid;
  hoards?: Hoard[];
  /** When another player's fighters were last seen there. */
  foeAt?: number;
  core?: { x: number; y: number; hits: number };
  /** The last scout sent, and when. All there is under an address on another shard. */
  scout?: string;
  tried?: number;
  /** Under the address of a gate room of ours: whether the last scout to land there went on to another shard. */
  wentOn?: boolean;
}

declare global {
  interface CreepMemory {
    job?: string;
    /** Hysteresis bit: true = delivering. */
    d?: boolean;
    opRoom?: string;
    /** Took an open job while idle: it counts by what its body can do, not as a whole hire. */
    adopted?: boolean;
    /** Joined a full crew for want of an open job: any job that opens may still have it. */
    spare?: boolean;
    /** Since when no op of the plan runs it. */
    idleSince?: number;
    /** It is done and asks for the recycler. Its job runs it until the recycler takes it. */
    recycle?: boolean;
    lendTo?: string;
    lendFrom?: string;
    lendKind?: "upgrade" | "build" | "hunter";
    lendCompound?: ResourceConstant;
    lendCompounds?: ResourceConstant[];
    lendBoosted?: boolean;
    spawnedAt?: number;
    arrived?: boolean;
    /** Hunter: the lair it is on its way to. */
    lair?: string;
    /** Hunter: when the keeper of that lair comes out. */
    lairDue?: number;
    /** Hauler: too old to deliver another load, so nobody hands it one. */
    retired?: boolean;
    /** Digger: what it is bringing from the storage to the terminal. */
    fetch?: ResourceConstant;
    /** Lab tender: the reaction under way. */
    make?: string;
    /** Filler: committed to the walk to the spawn. */
    toSpawn?: boolean;
    /** Scout: the room it is on its way to, or the address of one on another shard. */
    look?: string;
    /** On a shard without a spawn, the gate it goes on through: none when it looks round where it landed. */
    onward?: string | null;
    /** Scout: controller sign progress in current room (s < 0 means skipped). */
    sign?: { r: string; d: number; s: number };
    /** Repairer: the structure it stays with until whole. */
    fix?: string;
    /** Last packed tile (x * 50 + y) and room name for idle / traffic-jam tracking. */
    lp?: number;
    lr?: string;
    /** The path the engine's moveTo keeps between ticks. */
    _move?: unknown;
    /** Set only by the traffic scenario harness. */
    moveGoal?: { x: number; y: number };
    goalRoom?: string;
  }
}

export interface MarketLogState {
  head: number;
  lastSnap: number;
  lastTxTick: number;
  pendingClear?: boolean;
}

declare global {
  interface Memory {
    /** Set by hand: `false` stops the bot claiming new rooms. A room already claimed is settled either way. */
    claimRooms?: boolean;
    /** Set by hand: `false` stops the bot splitting the CPU between shards. */
    shareCpu?: boolean;
    lastTick?: number;
    opsWorld?: Record<string, StoredObservedNode>;
    opsRooms?: Record<string, ObservedRoom>;
    /** Creeps sent to another shard, where this one cannot see them, and the tick until which each stands for its job. */
    opsSent?: Record<string, { job: string; until: number }>;
    /** Players who have hurt us, and when last. Nobody else is hostile. */
    opsFoes?: Record<string, number>;
    /** Last spawn choice per room and why; overwritten, never read by the bot. */
    opsSpawn?: Record<string, SpawnReport>;
    roomRanks?: Record<string, RoomRankEntry>;
    /** Tiny cursor for the rolling RawMemory market log (segments 90-99). */
    marketLog?: MarketLogState;
    /** Compact rolling CPU budget, reset, timeout/skip, and loop-error telemetry. */
    opsCpu?: import("./cpu").OpsCpuMemory;
  }
}

let opsPlansStore: Record<string, OpPlan> = {};
let opsLedgerStore: Record<string, RoomLedger> = {};
let opsVarianceStore: Record<string, Variance[]> = {};
let legacyEphemeralCleared = false;

function syncEphemeralGlobals(): void {
  if (typeof global !== "undefined") {
    const g = global as {
      opsPlans?: Record<string, OpPlan>;
      opsLedger?: Record<string, RoomLedger>;
      opsVariance?: Record<string, Variance[]>;
    };
    g.opsPlans = opsPlansStore;
    g.opsLedger = opsLedgerStore;
    g.opsVariance = opsVarianceStore;
  }
}

syncEphemeralGlobals();

export function getOpsPlans(): Record<string, OpPlan> {
  return opsPlansStore;
}

export function getOpsLedgers(): Record<string, RoomLedger> {
  return opsLedgerStore;
}

export function getOpsVariance(): Record<string, Variance[]> {
  return opsVarianceStore;
}

export function resetEphemeralMemory(): void {
  opsPlansStore = {};
  opsLedgerStore = {};
  opsVarianceStore = {};
  legacyEphemeralCleared = false;
  syncEphemeralGlobals();
}

export function clearLegacyEphemeralMemory(): void {
  if (legacyEphemeralCleared) return;
  legacyEphemeralCleared = true;
  if (typeof Memory === "undefined") return;
  const mem = Memory as {
    opsPlans?: unknown;
    opsLedger?: unknown;
    opsVariance?: unknown;
  };
  if ("opsPlans" in mem) delete mem.opsPlans;
  if ("opsLedger" in mem) delete mem.opsLedger;
  if ("opsVariance" in mem) delete mem.opsVariance;
}

export {};

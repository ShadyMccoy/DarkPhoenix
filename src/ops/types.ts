/**
 * src/ops/types.ts — the Nodes & Ops contract (docs/OPS_VISION.md).
 *
 * One building block for everything:
 *   - Nodes compress the world into places with real BFS travel distances and
 *     hold the live game objects for the current tick.
 *   - Ops declare inputs, outputs, and a 3-part face:
 *       1. score(inputs)             — pure hypothetical projection
 *       2. run(inputs)               — executes directly on node/creep handles
 *       3. reconcile(pred, actual)   — per-op variance (output, TTL, CPU)
 */
import { BodyShape } from "../sizing";

export type NodeKind = "spawn" | "source" | "controller";

export interface NodeEdge {
  to: string;
  /** True BFS walk distance (plain=1, swamp=5 effective cost approximated in
   * steps) from this node to `to`. Terrain-only, cached per room. */
  dist: number;
  /** Number of plain/swamp steps along the shortest walkable path. */
  steps: number;
}

export interface WorldNode {
  id: string;
  kind: NodeKind;
  room: string;
  x: number;
  y: number;
  /** Walkable tiles adjacent to this node (e.g. mining spots around a source). */
  spots: number;
  edges: Record<string, NodeEdge>;
  /** Real energy buffered on or right beside this node (piles + containers + storage). */
  bufferedEnergy: number;

  // --- Live handles attached once per tick by nodes.ts ---
  // Ops receive these directly from their nodes instead of fishing Game.*.
  source?: Source;
  controller?: StructureController;
  spawns?: StructureSpawn[];
  /** Spawns & extensions with free capacity (heartbeat targets). */
  refills?: (StructureSpawn | StructureExtension)[];
  /** Ground energy piles at/near this node. */
  piles?: Resource<RESOURCE_ENERGY>[];
  /** Containers/storage at/near this node. */
  stores?: (StructureContainer | StructureStorage)[];
  /** Standing link structure attached to this node (if built). */
  link?: StructureLink;
}

export interface NodeGraph {
  tick: number;
  roomName: string;
  rcl: number;
  rclProgress: number;
  rclProgressTotal: number;
  energyAvailable: number;
  energyCapacityAvailable: number;
  nodes: Record<string, WorldNode>;
  spawnNode: WorldNode | null;
  controllerNode: WorldNode | null;
  sourceNodes: WorldNode[];
  creeps: Creep[];
  /** Open construction sites in this room (handles attached for build op). */
  openSites: ConstructionSite[];
  sitesById: Record<string, ConstructionSite>;
  extensionCount: number;
  containerPositions: Set<number>;
  occupiedPositions: Set<number>;
}

export type OpKind = "spawn" | "mine" | "haul" | "upgrade" | "work" | "build" | "link";

export interface OpResources {
  energyEt: number;
  spawnPartsEt: number;
  cpuPerTick: number;
}

/** Output of score(inputs): what this op would provide & consume if run. */
export interface OpScore {
  ok: boolean;
  /** Provided rate (e/t for mine/haul, cp/t for upgrade, bodies/t or arrivalTtl for spawn). */
  outputEt: number;
  /** For spawn ops: ticks of life remaining when the creep arrives at targetNode. */
  arrivalTtl?: number;
  /** For spawn ops: ticks needed to build + walk to targetNode. */
  deliveryTicks?: number;
  /** Control points/tick enabled (non-zero for terminal sinks or fused work). */
  cpEt: number;
  consumes: OpResources;
  /** Score summary used to rank competing chains. */
  value: number;
  note: string;
}

/** Recorded directly on the planned OpInstance for later reconciliation. */
export interface OpPrediction {
  outputEt: number;
  cpEt: number;
  cpuPerTick: number;
  spawnPartsEt: number;
  arrivalTtl?: number;
  deliveryTicks?: number;
  /** Expected per-live-body output (used to scale plan against live count). */
  perBodyOutputEt: number;
}

/** Measured directly from run(inputs) return values each tick. */
export interface OpActual {
  output: number;
  cp: number;
  cpu: number;
  ticks: number;
  /** Delivery tracking for spawn ops. */
  deliveries: number;
  deliveredTtlSum: number;
  /** Per-tick live (non-spawning) creep count summed across the window. */
  bodyTicks: number;
  /** Spawning queue wait ticks observed. */
  waitTicks: number;
}

export interface OpRunResult {
  output: number;
  cp: number;
  cpu: number;
  /** Optional arrival event (e.g. a creep arrived at its target node). */
  deliveredTtl?: number;
}

export interface OpInstance {
  id: string;
  kind: OpKind;
  room: string;
  /** Node IDs supplying inputs to this op. */
  inputs: {
    spawnNodeId?: string;
    sourceNodeId?: string;
    fromNodeId?: string;
    toNodeId?: string;
    controllerNodeId?: string;
    siteId?: string;
  };
  body: BodyShape;
  target: number;
  /** Spawn queue priority: higher spawns first during TTL waves. */
  priority: number;
  /** Pre-spawn lead time (spawn build ticks + walk ticks) so replacements
   * arrive right before the old creep dies. */
  replaceLead: number;
  /** True for the emergency survival order (when energy inflow is dead). */
  heartbeat?: boolean;
  prediction: OpPrediction;
}

export interface PlaceSiteOrder {
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  forNodeId: string;
  score: number;
}

export interface OpPlan {
  tick: number;
  room: string;
  ops: OpInstance[];
  /** Concrete site coordinates decided by the planner (executor just places it). */
  placeSite?: PlaceSiteOrder;
  /** Chain summaries for visibility & diagnostics. */
  chains: string[];
  expectedCpEt: number;
  expectedMinedEt: number;
  expectedSpawnLoad: number;
  expectedCpuPerTick: number;
}

export interface OpVariance {
  id: string;
  kind: OpKind;
  predictedRate: number;
  actualRate: number;
  ratio: number;
  predictedCpu: number;
  actualCpu: number;
  bodyTicksAvg: number;
  avgDeliveredTtl?: number;
  predictedTtl?: number;
}

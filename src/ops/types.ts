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

export interface OpsBodyShape extends BodyShape {
  claim?: number;
}

export type NodeKind = "spawn" | "source" | "controller" | "relay";

export interface NodeEdge {
  to: string;
  /** True BFS walk distance (same room) or world-grid travel distance (cross-room). */
  dist: number;
  /** Number of plain/swamp steps along the shortest walkable path. */
  steps: number;
  /** True when standing roads cover the corridor (satisfies roadHaul requirement). */
  roaded?: boolean;
  /** Fraction [0..1] of corridor tiles covered by standing roads. */
  roadCoverage?: number;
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
  /** True when the room containing this node is visible in Game.rooms this tick. */
  live?: boolean;
  /** For source nodes: ID of the controller node governing this source's regen cap. */
  controllerNodeId?: string;
  /** For source nodes: current regen cap (10 e/t owned/reserved, 5 e/t neutral). */
  sourceCapEt?: number;
  /** For controller nodes: true if owned by us. */
  owned?: boolean;
  /** For controller nodes: Game.time when our reservation expires (undefined if none). */
  reservedUntil?: number;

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
  /** Spawn node only: the one tile the core's energy is kept on. */
  bank?: { x: number; y: number; room: string };
  /** Spawn node only: a live filler is serving the extensions. */
  filler?: boolean;
  /** Spawn node only: the teller's tile, adjacent to spawn, core link and bank store. */
  post?: { x: number; y: number };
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
  /** ALL known controller nodes across the world graph (owned & unowned alike). */
  controllerNodes: WorldNode[];
  /** ALL known source nodes across the world graph (no home/remote split!). */
  sourceNodes: WorldNode[];
  /** Free-standing relay links (not attached to spawn, controller, or a source). */
  relayNodes: WorldNode[];
  creeps: Creep[];
  /** Open construction sites in the spawn's owned room (handles attached for build op). */
  openSites: ConstructionSite[];
  sitesById: Record<string, ConstructionSite>;
  extensionCount: number;
  linkCount: number;
  hasStorage: boolean;
  containerPositions: Set<number>;
  occupiedPositions: Set<number>;
  /** Home-room tiles a creep cannot walk onto. */
  obstaclePositions: Set<number>;
  roadPositions: Set<number>;
  damagedRoads: StructureRoad[];
}

export type OpKind = "spawn" | "mine" | "haul" | "roadHaul" | "upgrade" | "work" | "build" | "repair" | "link" | "reserve" | "fill";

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
  /** Creep-ticks spent stationary with zero output (waiting/fatigued/parked). */
  idleTicks: number;
  /** Creep-ticks spent stationary with zero output, zero fatigue, and not parked (traffic jam / blocked / dry buffer). */
  jamTicks: number;
}

export interface OpRunResult {
  output: number;
  cp: number;
  cpu: number;
  /** Optional arrival event (e.g. a creep arrived at its target node). */
  deliveredTtl?: number;
  /** Set by executor for idle / traffic-jam / dry-buffer accounting. */
  idle?: boolean;
  wait?: boolean;
  jam?: boolean;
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
  body: OpsBodyShape;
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
  /** Optional target room name (defaults to planner's home room). */
  room?: string;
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
  idlePct?: number;
  waitTicks?: number;
  jamTicks?: number;
}

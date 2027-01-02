/**
 * src/ops/types.ts — the Nodes & Ops contract (docs/OPS_VISION.md).
 *
 * Nodes compress the world into places with real BFS travel distances and hold
 * the live game objects for the current tick. The op contract is contract.ts.
 */
import type { Raid, Wall } from "./ambient";
import type { BodyShape } from "../sizing";
import type { LabPlan } from "./labs";
import type { Market } from "./worth";
import type { Op } from "./contract";
import type { TowerCare } from "./upkeep";

export type { Op, OpKind } from "./contract";

export interface OpsBodyShape extends BodyShape {
  claim?: number;
  ranged?: number;
  attack?: number;
  heal?: number;
}

/** What energy is carried to around the spawn. */
export type Refill = StructureSpawn | StructureExtension | StructureTower;

export type NodeKind = "spawn" | "source" | "controller" | "relay" | "mineral" | "terminal" | "lab" | "bank";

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
  swampTiles?: number;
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
  bufferedMineral?: number;
  /** True when the room containing this node is visible in Game.rooms this tick. */
  live?: boolean;
  /** For source nodes: ID of the controller node governing this source's regen cap. */
  controllerNodeId?: string;
  /** For source nodes: current regen cap (10 e/t owned/reserved, 5 e/t neutral). */
  sourceCapEt?: number;
  /** Source or controller node: another player's walls stand on every open tile next to it. */
  sealed?: boolean;
  /** The one to break to open it. None when no creep can walk up to any. */
  wall?: Wall;
  /** For controller nodes: true if owned by us. */
  owned?: boolean;
  /** For controller nodes: Game.time when our reservation expires (undefined if none). */
  reservedUntil?: number;
  /** Controller only: Game.time when the Invaders' reservation runs out. */
  heldUntil?: number;
  mineralType?: MineralConstant;
  mineralAmount?: number;
  mineralStock?: number;

  // --- Live handles attached once per tick by nodes.ts ---
  // Ops receive these directly from their nodes instead of fishing Game.*.
  source?: Source;
  controller?: StructureController;
  mineral?: Mineral;
  extractor?: StructureExtractor;
  terminal?: StructureTerminal;
  labs?: StructureLab[];
  /** This tick's work for the labs and their tenders. */
  labPlan?: LabPlan;
  spawns?: StructureSpawn[];
  /** Spawns & extensions with free capacity, and towers running low (heartbeat targets). */
  refills?: Refill[];
  /** Ground energy piles at/near this node. */
  piles?: Resource<RESOURCE_ENERGY>[];
  mineralPiles?: Resource[];
  /** Containers/storage at/near this node. */
  stores?: (StructureContainer | StructureStorage | StructureTerminal)[];
  /** Standing link structure attached to this node (if built). */
  link?: StructureLink;
  linkFed?: boolean;
  linkWired?: boolean;
  linkInflowEt?: number;
  /** Spawn node only: the one tile the core's energy is kept on. */
  bank?: { x: number; y: number; room: string };
  /** Spawn node only: a live filler is serving the extensions. */
  filler?: boolean;
  /** Spawn node only: energy the bank keeps for the next bodies, on top of what the extensions are short of. */
  reserve?: number;
  /** Spawn node only: the load a hauler loading for the spawn leaves with while the spawn waits on energy. */
  short?: number;
  /** Spawn node only: the bank is saving up, for a mineral crew or a load of shipping energy, and feeds no upgraders. */
  saving?: boolean;
  /** Spawn node only: the labs wait for goods this room cannot pay for yet, so source haulers bring the bank what they had for the controller. */
  broke?: boolean;
  /** Source node only: a load for the builders fed here, which haulers leave behind. */
  owed?: number;
  /** Terminal node only: the tick it last sent something, as a second send would take the place of the first. */
  sentAt?: number;
  /** Spawn node only: the teller's tile, adjacent to spawn, core link and bank store. */
  post?: { x: number; y: number };
  /** On a source: open tiles that also touch the spawn, where a miner can feed it without walking.
   * On the labs: the two tiles their tenders stand on. */
  posts?: { x: number; y: number }[];
  /** Energy a tick from other rooms: on the own spawn what living crews bring, on a neighbour's bank what third rooms plan. */
  inflowEt?: number;
  /** High-value energy sink at a foreign bank/terminal (in CP/energy and max e/t). */
  energyDemand?: EnergyDemand;
  /** Spawn node only: steps from each spawn, by name, to each node it can hire for. */
  walks?: Record<string, Record<string, number>>;
}

export interface EnergyDemand {
  /** Marginal control points per energy delivered to this node. */
  valuePerEnergy: number;
  /** Maximum energy/tick this high-value sink can absorb. */
  capEt: number;
}

/** The facts of one owned room that the plan reads. */
export interface RoomFacts {
  rcl: number;
  rclProgress: number;
  rclProgressTotal: number;
  energyAvailable: number;
  energyCapacityAvailable: number;
  /** Creeps working for this room, wherever they stand. */
  creeps: Creep[];
}

/** The room this one is settling. */
export interface Colony {
  room: string;
  controllerNodeId: string;
  /** Claimed: what is missing is its spawn. */
  owned: boolean;
  /** Its spawn, once placed. */
  site?: ConstructionSite;
}

export interface ClaimTarget {
  room: string;
  controllerNodeId: string;
  /** In the room, also those its home cannot mine for now. */
  sources: number;
}

export interface HeldRemote {
  room: string;
  controllerNodeId: string;
  sourceNodeIds: string[];
}

/** A keeper room this room hunts in. Its lairs and keepers are known only while someone is there. */
export interface Den {
  /** Ticks from the spawn to the nearest source. */
  walk: number;
  /** Ticks to walk from source to source and back to the first. */
  lap: number;
  /** Ticks to walk from the source of each lair to that of each other, in the order of `lairs`. */
  hops: number[][];
  sources: number;
  /** The lairs that guard a source. The mineral's is left alone. */
  lairs: StructureKeeperLair[];
  mineralLairs?: StructureKeeperLair[];
  mineralLap?: number;
  keepers: Creep[];
  hunterDonor?: string;
}

/** Energy in a room nobody of ours mines, free to take. */
export interface Spoils {
  /** The biggest hoard, seen as a place to load at. */
  node: WorldNode;
  energy: number;
  refillEt: number;
  /** From our spawn. */
  dist: number;
}

export interface NodeGraph {
  tick: number;
  roomName: string;
  /** Some of its walks were never measured and are only guessed: too early to plan. */
  pending?: boolean;
  /** The owned room that mines each source (by source node id). */
  miningRoomOf: Record<string, string>;
  colony?: Colony;
  shed?: { room: string; controllerNodeId: string; targetRoom?: string; targetControllerNodeId?: string };
  /** Ticks until we likely unclaim this room. Without it, it stays. */
  leavesIn?: number;
  claimMine?: ClaimTarget[];
  /** Rooms Invaders still hold that this one would mine if they were free. */
  heldRemotes?: HeldRemote[];
  /** Raids on this room and on the rooms it mines or settles. */
  raids: Record<string, Raid>;
  /** Rooms this one mines or settles that no creep sets out for: every way there goes through a raid. */
  cutOff?: Record<string, true>;
  spoils?: Record<string, Spoils>;
  /** In safe mode, where no raid can hurt anyone. */
  safe?: boolean;
  cores?: Record<string, { x: number; y: number; hits: number }>;
  /** Hostile creeps in sight, by room. */
  hostiles: Record<string, Creep[]>;
  /** Keeper rooms to hunt in, by room. */
  dens?: Record<string, Den>;
  towers: StructureTower[];
  observer?: StructureObserver;
  observeTargets?: string[];
  /** Rooms in scouting reach that need a look. */
  unseen: string[];
  voyage?: Voyage;
  rooms: Record<string, RoomFacts>;
  nodes: Record<string, WorldNode>;
  spawnNode: WorldNode | null;
  controllerNode: WorldNode | null;
  /** ALL known controller nodes across the world graph (owned & unowned alike). */
  controllerNodes: WorldNode[];
  /** ALL known source nodes across the world graph (no home/remote split!). */
  sourceNodes: WorldNode[];
  /** Free-standing relay links (not attached to spawn, controller, or a source). */
  relayNodes: WorldNode[];
  /** The home mineral, with its extractor once one stands. */
  mineralNode: WorldNode | null;
  remoteMinerals?: WorldNode[];
  terminalNode: WorldNode | null;
  /** Other owned rooms' storages, seen by a room that has one of its own. */
  banks?: WorldNode[];
  terminalTargets?: WorldNode[];
  /** The climbing room with boosts for upgraders: rooms without labs send it their energy. */
  focus?: string;
  /** Three or more labs and a terminal that one tender can serve. */
  labNode: WorldNode | null;
  empireLabPartners?: Partial<Record<ResourceConstant, number>>;
  /** Read only when asked: orders are costly to list. */
  market?: Market;
  /** Open construction sites in the spawn's owned room (handles attached for build op). */
  openSites: ConstructionSite[];
  sitesById: Record<string, ConstructionSite>;
  built: Partial<Record<StructureConstant, number>>;
  hasStorage: boolean;
  containerPositions: Set<number>;
  occupiedPositions: Set<number>;
  /** Home-room tiles a creep cannot walk onto. */
  obstaclePositions: Set<number>;
  roadPositions: Set<number>;
  damagedRoads: (StructureRoad | StructureContainer)[];
  towerCare?: TowerCare;
  labPositions?: { x: number; y: number }[];
  terminalPosition?: { x: number; y: number };
}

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

export interface PlaceSiteOrder {
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  forNodeId: string;
  score: number;
  /** Optional target room name (defaults to planner's home room). */
  room?: string;
}

export type Trade = "claim" | "build";

/** Creeps this room sends to found our first room on another shard. */
export interface Voyage {
  /** The address of the far side of the gate. */
  to: string;
  trade: Trade;
  /** From the spawn to the controller there. */
  walk: number;
  /** For builders: tiles to dig from, for each source there. */
  spots: number[];
  /** Already sent through: how many ticks each can still be counted on. */
  gone: number[];
}

export interface OpPlan {
  tick: number;
  room: string;
  /** The room it settles. */
  colony?: string;
  /** Changes with each creep that is through the gate. */
  voyage?: string;
  ops: Op[];
  /** Chain summaries for visibility & diagnostics. */
  chains: string[];
  expectedCpEt: number;
  expectedMinedEt: number;
  expectedSpawnLoad: number;
  expectedCpuPerTick: number;
  energyCap?: number;
  declinedSources?: string[];
}

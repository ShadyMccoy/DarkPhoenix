/**
 * src/ops/nodes.ts — the ONE Game.* reader for the Nodes & Ops bot.
 *
 * Compresses the room into graph nodes (spawn/hub, sources, controller) with
 * real terrain-BFS edge distances (cached per room) and attaches the live game
 * objects directly to each node so ops never have to fish through Game.*.
 */
import { Answer, Trip, Walks } from "./ways";
import {
  Base,
  News,
  addressOf,
  crossId,
  liveShards,
  newsFrom,
  roomsElsewhere,
  shardsBeyond,
  worthLooking
} from "./shards";
import { Bid, Market, MyOrder, creditWorth, median } from "./worth";
import {
  CARRY_CAP,
  CREEP_LIFE,
  KEEPER_LOOT,
  KEEPER_SOURCE_ENERGY,
  KEEPER_SOURCE_RATE,
  ROAD_UPKEEP_ET_PER_TILE,
  SOURCE_RATE,
  SOURCE_REGEN_TICKS,
  haulRate
} from "../primitives";
import {
  CLAIMER_COST,
  Homestead,
  LEAVES_WITHIN,
  Land,
  ShedPick,
  WeakRoomOptions,
  claimMineTargets,
  claimWorth,
  dangerAfter,
  hasRank,
  rankOwnerSig,
  shedColony,
  shedWeakRoom,
  sponsorColonies
} from "./colonies";
import {
  Change,
  DETOUR,
  Door,
  Flood,
  GUARDED_COST,
  MAX_ROOMS_APART,
  Place,
  Route,
  TerrainOf,
  Walk,
  doorKey,
  doorsNear,
  eachGuardedTile,
  hasDoors,
  inKeeperCentre,
  inKeeperRing,
  isClosed,
  isGuarded,
  leastPortalWalk,
  leastWalk,
  limitChanges,
  limitKey,
  limitRooms,
  mapCacheToken,
  mayTradeConnect,
  roomAt,
  roomXY,
  roomsApart,
  roomsConnect,
  tripBetween
} from "./paths";
import { roomEnergyDemand } from "./energyDemand";
import {
  ClaimTarget,
  Colony,
  Den,
  EnergyDemand,
  HeldRemote,
  NodeEdge,
  NodeGraph,
  Op,
  OpPlan,
  Refill,
  Spoils,
  Trade,
  Voyage,
  WorldNode
} from "./types";
import { CreditMemoryHost, getDarkPoolExternalBudgets, readCreditLedger } from "./darkPool";
import { FAR_ROOMS_APART, farRoomsConnect, farTrailWalk } from "./farWalk";
import { Gate, ObservedNode, ObservedRoom, Portal, Raid, StoredObservedNode, getOpsPlans } from "./ambient";
import { KEEPER_REACH, setPerils } from "./perils";
import { Kept, freshTick, isSpent, measured, spend, tilesFor, within } from "./measured";
import { RankedWorn, Worn, collectRemoteDamaged, collectUpkeep, deadLinkContainers, towerCoordsOf } from "./upkeep";
import { activeRaidStamp, nextExitsToward, orderedExitTargets, roomRaided, wayRaided } from "./defs/move";
import { builtSpawn, corridorTiles, roadGoal } from "./sites";
import { claimOpensIn, hunterBody } from "../sizing";
import { doorToward, exitsOf, openTerrainOf, safeGetTerrain, trailOf } from "./rooms";
import { hoardNow, openStores, readHoards } from "./hoards";
import { WAKE_A_TICK } from "./waking";
import { findPosts } from "./labs";
import { keepForTender } from "./traffic";
import { nearer } from "./stock";

interface RoomScan {
  room: Room;
  terrain: RoomTerrain | undefined;
  allStructures: Structure[];
  myStructures: AnyOwnedStructure[];
  dropped: Resource<RESOURCE_ENERGY>[];
  droppedMinerals: Resource[];
  containers: StructureContainer[];
  storages: StructureStorage[];
  stores: (StructureContainer | StructureStorage)[];
  links: StructureLink[];
  extractors: StructureExtractor[];
  terminal: StructureTerminal | undefined;
  labs: StructureLab[];
  activeLabs: StructureLab[];
  activeTowers: StructureTower[];
  observer?: StructureObserver;
  refillStructures: (StructureSpawn | StructureExtension)[];
  spawnRefillCount: number;
  spawnRefillSum: number;
  spawnRefillSq: number;
  extRefillCount: number;
  extRefillSum: number;
  extRefillSq: number;
  sources: Source[];
  sourcesById: Record<string, Source>;
  minerals: Mineral[];
  controller: StructureController | null;
  hostiles: Creep[];
  activeSpawns?: StructureSpawn[];
  mySites?: ConstructionSite[];
  roadPositions: Set<number>;
  roadSig: string;
  obstaclePositions: Set<number>;
  obsSig: string;
  rampartPositions?: Set<number>;
  walls?: Structure[];
  outside?: Set<number>;
  stronghold?: StructureInvaderCore;
  core?: Structure;
  lairs?: Structure[];
  portals?: Portal[];
  gates?: Gate[];
  built?: Partial<Record<StructureConstant, number>>;
  containerPositions?: Set<number>;
  baseOccupied?: Set<number>;
}

interface TickWorldCache {
  tick: number;
  gameRooms: typeof Game.rooms;
  gameCreeps: typeof Game.creeps;
  memory: Memory;
  worldCache: NonNullable<Memory["opsWorld"]>;
  rooms: Map<string, RoomScan>;
  hostiles: Record<string, Creep[]>;
  realm: Realm;
  /** By the owned room each creep works for. */
  creepsByHome: Map<string, Creep[]>;
  shared?: Shared;
  places: Map<string, Places>;
  /** Nothing is planned yet, so there is nothing to go on with while walks are measured: all are measured at once. */
  atOnce: boolean;
  known: ObservedNode[];
  sources: ObservedNode[];
  owned: Room[];
  observerRooms: string[];
  minedBy: Map<string, string[]>;
  cores: [string, NonNullable<ObservedRoom["core"]>][];
  expired: ReadonlySet<string>;
  buyingRooms?: number;
  sentIndex?: SentIndex;
  ownedRoomNames?: Set<string>;
  watchedToSee?: string[];
  goals: Map<string, Place>;
  hoardsByLookout?: Map<string, string[]>;
}

interface Shared {
  controllers: WorldNode[];
  controllersById: Record<string, WorldNode>;
  sources: WorldNode[];
  governors: Map<string, string | undefined>;
  version: number;
}

interface Places {
  spawnNode: WorldNode | null;
  mineralNode: WorldNode | null;
  relayNodes: WorldNode[];
  terminalNode: WorldNode | null;
  labNode: WorldNode | null;
  bankNode: WorldNode | null;
}

const buffered = (piles: Resource[], stores: (StructureContainer | StructureStorage | StructureTerminal)[]): number => {
  let sum = 0;
  for (const p of piles) sum += p.amount;
  for (const st of stores) sum += st.store[RESOURCE_ENERGY];
  return sum;
};

let tickCache: TickWorldCache | null = null;

function countSpots(terrain: RoomTerrain, x: number, y: number): number {
  let n = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
      if (terrain.get(nx, ny) !== TERRAIN_MASK_WALL) n++;
    }
  }
  return n;
}

const groundSpots = new Map<string, number>();

/** The same, read once for each place. */
function spotsAt({ room, terrain }: RoomScan, { x, y }: RoomPosition): number | undefined {
  const key = `${room.name}:${x},${y}`;
  if (!groundSpots.has(key) && terrain) groundSpots.set(key, countSpots(terrain, x, y));
  return groundSpots.get(key);
}

const roomFacts = (): Record<string, ObservedRoom> => Memory.opsRooms ?? (Memory.opsRooms = {});

/** Trade keeps out of keeper rooms, seen or not: every load would run past the keepers, and pricing those legs
 * costs whole ticks. */
const terrainOf: TerrainOf = name =>
  roomFacts()[name]?.guards || (inKeeperRing(name) && !roomFacts()[name]?.seen) ? undefined : trailOf(name);

/** The keeper rooms a home could hunt in, and those one hunts in now. */
let denRooms = new Set<string>();
let heldDens = new Set<string>();
/** A keeper room that is not held is priced as if it were, and shut to everyone meanwhile. */
const isOffered = (room: string): boolean => denRooms.has(room) && !heldDens.has(room);

/** The keeper rooms a walk between two rooms may cross. */
function waysThrough(a: string, b: string): string[] {
  const ends = [a, b].filter(r => denRooms.has(r));
  return ends.length > 0 || ![a, b].some(inKeeperCentre) ? ends : [...heldDens].sort();
}

/** Floods of one kind, and which rooms they lead between. Void when a room they may cross opens or shuts. */
class FloodSet {
  private readonly kept = new Map<string, Flood>();
  private readonly connected = new Map<string, boolean>();

  public constructor(private readonly most: number) {}

  public clear(): void {
    this.kept.clear();
    this.connected.clear();
  }

  /** Walks from one place share a flood; only the last few places asked about keep theirs. */
  public from(over: TerrainOf, from: Place, to: Place, tamed: string[] = []): Flood | null {
    if (!this.connects(over, from.room, to.room, tamed)) return null;
    const { kept } = this;
    const key = `${from.room}:${from.x},${from.y}|${tamed.join()}`;
    const flood = kept.get(key) ?? new Flood(over, from, tamed);
    kept.delete(key);
    kept.set(key, flood);
    if (kept.size > this.most) kept.delete(kept.keys().next().value as string);
    return flood;
  }

  public connects(over: TerrainOf, a: string, b: string, tamed: string[] = []): boolean {
    if (a === b && !doorsNear(a)) return Boolean(over(a));
    if (!mayTradeConnect(a, b)) return false;
    const key = `${a}>${b}|${tamed.join()}`;
    let known = this.connected.get(key);
    if (known === undefined) this.connected.set(key, (known = roomsConnect(over, a, b)));
    return known;
  }
}

/** One takes 2 MB. Loads set off from all our spawns in turn, trails are followed from one at a time. */
const floods = new FloodSet(36);
const trailFloods = new FloodSet(12);

const floodFrom = (from: Place, to: Place): Flood | null => {
  const tamed = waysThrough(from.room, to.room);
  const over: TerrainOf = name => (tamed.includes(name) ? trailOf(name) : terrainOf(name));
  return floods.from(over, from, to, tamed);
};
const trailFloodFrom = (from: Place, to: Place): Flood | null => trailFloods.from(trailOf, from, to);

const tradeChanges: Change[] = [];
const paths = new Walks<Route>(tradeChanges);
const trails = new Walks<Route>(limitChanges);

const NOWHERE: Answer<never> = { walk: null, fresh: true };

/** What a walk of trade hangs on besides the rooms that open and shut. Taking or giving up a keeper room leaves all others as they were. */
const tradePast = (a: Place, b: Place): string => waysThrough(a.room, b.room).join();

/** The walk of a load. */
function askPath(from: Place, to: Place, range: number, atOnce: boolean, kept = paths): Answer<Route> | undefined {
  if (!mayTradeConnect(from.room, to.room)) return NOWHERE;
  const past = tradePast(from, to);
  return kept.ask({ from, to, range }, past, atOnce, patient => {
    const flood = floodFrom(from, to);
    return flood && flood.route(to, range, patient);
  });
}

const trailTrip = (from: Place, to: Place, range: number, maxDist: number): Trip =>
  roomsApart(from.room, to.room) > FAR_ROOMS_APART ? { from, to, range, maxDist } : { from, to, range };

/** The walk of whoever may cross keeper rooms: settlers, claimers and scouts. */
function askTrail(
  from: Place,
  to: Place,
  range: number,
  maxDist: number,
  atOnce: boolean,
  kept = trails
): Answer<Route> | undefined {
  return kept.ask(trailTrip(from, to, range, maxDist), "", atOnce, patient => {
    if (roomsApart(from.room, to.room) > FAR_ROOMS_APART) return farTrailWalk(from, to, range, maxDist, patient);
    const flood = trailFloodFrom(from, to);
    return flood && flood.route(to, range, patient);
  });
}

const trailConnects = (a: string, b: string): boolean =>
  a === b || trailFloods.connects(trailOf, a, b) || farRoomsConnect(a, b);

/** How close a creep must get to use a node: a controller is worked from 3 away. */
const reachOf = (kind: string): number => (kind === "controller" ? 3 : 1);

const EMPTY_ITEMS: never[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set<string>();

function near<T extends { pos: RoomPosition }>(items: T[], x: number, y: number, r: number): T[] {
  const len = items.length;
  if (len === 0) return EMPTY_ITEMS;
  let out: T[] | undefined;
  for (let i = 0; i < len; i++) {
    const item = items[i];
    const p = item.pos;
    const dx = p.x - x;
    const dy = p.y - y;
    if (dx <= r && dx >= -r && dy <= r && dy >= -r) {
      if (out) out.push(item);
      else out = [item];
    }
  }
  return out ?? EMPTY_ITEMS;
}

const cornerOf = (a: Place): Place => ({ room: a.room, x: a.x, y: a.y });

/** Creeps stand all over the place, so what is known of them is not kept for long. */
const creepPaths = new Walks<Route>(tradeChanges, 2000);
const creepTrails = new Walks<Route>(limitChanges, 2000);

/** How far `c` is from where a job is done, or Infinity: also when that is not known yet. */
export function distTo(graph: NodeGraph, station: Place, c: Creep): number {
  const from = cornerOf(station);
  const at = { room: c.pos.roomName, x: c.pos.x, y: c.pos.y };
  if (from.room === at.room && from.x === at.x && from.y === at.y) return 0;
  const settling = graph.colony?.room;
  const onTrail = settling !== undefined && (from.room === settling || at.room === settling);
  const answer = onTrail
    ? askTrail(from, at, 1, CREEP_LIFE_TIME - 1, false, creepTrails)
    : askPath(from, at, 1, false, creepPaths);
  return answer?.walk?.dist ?? Infinity;
}

type Stop = Place & { id: string; kind: string };
const stopOf = ({ id, kind, room, x, y }: Stop): Stop => ({ id, kind, room, x, y });

/** One pair of places a home's graph joins. */
interface Leg {
  a: Stop;
  b: Stop;
  onTrail: boolean;
  /** Null when nothing walks there. */
  edge: NodeEdge | null;
  /** Its walk was never measured: the edge is as short as it could be. */
  guessed: boolean;
  /** To a source another home mines: its roads are read once everyone has a plan again. */
  minor?: boolean;
  /** With the roads along it, as long as they and its ends stay as they are. */
  paved?: Paved;
}

const CLAIM_RANGE = 1;
const isControl = ({ id }: Stop): boolean => id.startsWith("ctrl:");

function newLeg(a: Stop, b: Stop, trailRoom: string | undefined): Leg {
  const same = a.id === b.id;
  const onTrail = trailRoom !== undefined && (a.room === trailRoom || b.room === trailRoom);
  const range = onTrail && a.room !== b.room && isControl(b) ? CLAIM_RANGE : reachOf(b.kind);
  const least = same ? 0 : leastWalk(a, b, range);
  return {
    a,
    b,
    onTrail,
    edge: { to: b.id, dist: least, steps: least },
    guessed: !same
  };
}

function allowWallTileOf(id: string): number {
  if (!id.startsWith("ctrl:")) return -1;
  const w = typeof Memory !== "undefined" ? Memory.opsWorld?.[id]?.wall : undefined;
  return w ? w.x * 50 + w.y : -1;
}

/** Brings a leg up to date while the tick's share of tiles lasts, and gives whether it is. */
function askLeg(leg: Leg, atOnce: boolean): boolean {
  const { a, b, onTrail } = leg;
  if (a.id === b.id) return true;
  if (!atOnce && !leg.guessed && isSpent()) return false;
  if (onTrail && a.room !== b.room) {
    const toCtrl = isControl(b);
    const trailRange = toCtrl ? CLAIM_RANGE : reachOf(b.kind);
    const maxTicks = toCtrl ? CREEP_CLAIM_LIFE_TIME - 2 : CREEP_LIFE_TIME - 1;
    const routeAns = askClaimRoute(a, b, trailRange, maxTicks, toCtrl ? allowWallTileOf(b.id) : -1, atOnce);
    if (!routeAns) return false;
    if (leg.guessed || routeAns.walk?.dist !== leg.edge?.dist || routeAns.walk?.steps !== leg.edge?.steps) {
      leg.edge = routeAns.walk && { to: b.id, dist: routeAns.walk.dist, steps: routeAns.walk.steps };
    }
    leg.guessed = false;
    return routeAns.fresh;
  }
  const range = reachOf(b.kind);
  const localNoDoors = !doorsNear(a.room) && !doorsNear(b.room);
  const back =
    a.room !== b.room && localNoDoors && !isControl(a) && !isControl(b)
      ? onTrail
        ? trails.know(trailTrip(b, a, range, CREEP_LIFE_TIME - 1), "")
        : paths.know({ from: b, to: a, range }, tradePast(a, b))
      : undefined;
  const answer =
    back !== undefined
      ? { walk: back, fresh: true }
      : onTrail
      ? askTrail(a, b, range, CREEP_LIFE_TIME - 1, atOnce)
      : askPath(a, b, range, atOnce);
  if (!answer) return false;
  const { walk, fresh } = answer;
  if (leg.guessed || walk?.dist !== leg.edge?.dist || walk?.steps !== leg.edge?.steps) {
    leg.edge = walk && { to: b.id, dist: walk.dist, steps: walk.steps };
  }
  leg.guessed = false;
  return fresh;
}

/** What a home's graph joins. It stands until a place, a mining right or a way in or out changes. */
interface Wiring {
  stamp: string;
  walkStamp: string;
  tradeSince: number;
  joints: Joints;
  legs: Leg[];
  /** Those not up to date yet. */
  open: Leg[];
  /** The places its creeps can walk to. */
  joined: Set<string>;
  /** From each spawn but the first, by its name, to the places it was asked about. */
  sides: Record<string, Record<string, Leg & { open: boolean }>>;
}
const wirings = new Map<string, Wiring>();
/** The homes that wait for walks to be measured before they plan. */
const unsettled = new Set<string>();

/** The rules by which places are joined. */
interface Joints {
  home: string;
  stops: Stop[];
  spawn: Stop | null;
  controller: Stop | null;
  isMined: (id: string) => boolean;
  controllerOf: (source: string) => string | undefined;
  settling?: string;
  /** Rooms whose controller a claimer or a guard goes to by trail. */
  claimed: Set<string>;
}

const trailRoomOf = (n: Stop, { claimed, settling }: Joints): string | undefined =>
  n.kind === "controller" && claimed.has(n.room) ? n.room : settling;

function legsOf(joints: Joints): Leg[] {
  const { home, stops, spawn, controller, isMined, controllerOf, settling } = joints;
  const byId = new Map(stops.map(n => [n.id, n]));
  const hubs = [spawn, controller, ...stops.filter(n => n.kind === "relay")].filter((n): n is Stop => n !== null);
  const legs: Leg[] = [];
  const connect = (a: Stop, b: Stop, minor = false): void => {
    legs.push({ ...newLeg(a, b, a === spawn ? trailRoomOf(b, joints) : settling), minor });
  };
  const doors = hasDoors();
  const homeDoors = doors && doorsNear(home);
  for (const n of stops) {
    const spawnOnly =
      n.room !== home &&
      (["controller", "bank", "terminal", "spawn"].includes(n.kind) || (n.kind === "source" && !isMined(n.id)));
    if (spawnOnly) {
      if (spawn) {
        const pairDoors = homeDoors || (doors && doorsNear(n.room));
        connect(spawn, n, n.kind === "source");
        if (pairDoors || n.kind !== "controller") connect(n, spawn, n.kind === "source");
      }
    } else {
      for (const t of hubs) {
        connect(t, n);
        connect(n, t);
      }
    }
    const governor = n.kind === "source" ? byId.get(controllerOf(n.id) ?? "") : undefined;
    if (governor) connect(n, governor);
  }
  const desk = stops.find(n => n.kind === "terminal" && n.room === home);
  if (desk) {
    for (const n of stops) {
      if (n.kind === "mineral") connect(n, desk);
    }
  }
  return legs;
}

/** What the spawn's creeps cannot walk to is not part of a room's graph. */
function joinedBy(legs: Leg[], { stops, spawn, controller }: Joints): Set<string> {
  if (!spawn) return new Set(stops.filter(n => n.kind !== "lab").map(n => n.id));
  const ways = new Set<string>();
  const doors = hasDoors();
  for (const { a, b, edge } of legs) {
    if (!edge) continue;
    if (b === spawn) ways.add(a.id);
    else if (a === spawn && b.kind === "controller" && !(doors && (doorsNear(a.room) || doorsNear(b.room)))) {
      ways.add(b.id);
    }
  }
  const stays = (n: Stop): boolean => n === spawn || n === controller || n.kind === "terminal";
  return new Set(stops.filter(n => stays(n) || ways.has(n.id)).map(n => n.id));
}

/** Legs from one place come together, for they share a flood. */
function byStart(legs: Leg[]): Leg[] {
  const starts = new Map<string, Leg[]>();
  for (const leg of legs) {
    const known = starts.get(leg.a.id);
    if (known) known.push(leg);
    else starts.set(leg.a.id, [leg]);
  }
  const out: Leg[] = [];
  for (const list of starts.values()) {
    for (const leg of list) out.push(leg);
  }
  return out;
}

function tradeChangesTouchHome(
  since: number,
  home: string,
  settling: string | undefined,
  claimed: ReadonlySet<string>
): boolean {
  if (since >= tradeChanges.length) return false;
  const nearPortal = doorsNear(home);
  for (let i = since; i < tradeChanges.length; i++) {
    const ch = tradeChanges[i];
    if (ch.all || nearPortal) return true;
    for (const r of ch.shut) {
      if (r === settling || claimed.has(r) || roomsApart(home, r) <= MAX_ROOMS_APART + DETOUR) return true;
    }
    for (const r of ch.opened) {
      if (r === settling || claimed.has(r) || roomsApart(home, r) <= MAX_ROOMS_APART + DETOUR) return true;
    }
  }
  return false;
}

function wire(
  stamp: string,
  walkStamp: string,
  readJoints: () => Joints,
  home: string,
  settling: string | undefined,
  claimed: ReadonlySet<string>,
  atOnce: boolean,
  askRoad: (leg: Leg) => boolean
): Wiring {
  let wiring = wirings.get(home);
  if (wiring?.stamp !== stamp) {
    const joints = readJoints();
    const legs = legsOf(joints);
    wiring = {
      stamp,
      walkStamp,
      tradeSince: tradeChanges.length,
      joints,
      legs,
      open: byStart(legs),
      joined: new Set(),
      sides: {}
    };
    wirings.set(home, wiring);
  } else {
    const touched = tradeChangesTouchHome(wiring.tradeSince, home, settling, claimed);
    wiring.tradeSince = tradeChanges.length;
    if (touched || wiring.walkStamp !== walkStamp) {
      wiring.walkStamp = walkStamp;
      for (const leg of wiring.legs) {
        if (leg.paved && leg.a.room !== leg.b.room) leg.paved = { ...leg.paved, way: "old" };
      }
      wiring.sides = {};
      wiring.open = byStart(wiring.legs);
    }
  }
  if (wiring.open.length > 0) {
    wiring.open = wiring.open.filter(leg => !askLeg(leg, atOnce) || !askRoad(leg));
    wiring.joined = joinedBy(wiring.legs, wiring.joints);
  }
  return wiring;
}

/** The ground a road along a leg would lie on, by room. */
interface Ground {
  rooms: { room: string; tiles: number[]; swamps: number[] }[];
  total: number;
  swamps: number;
}

const corridors = new Map<string, Ground & { sigs: string }>();
const crossings = new Walks<Route & Ground>(tradeChanges);

const isWithin = (t: { x: number; y: number }, goal: { x: number; y: number }, range: number): boolean =>
  Math.max(Math.abs(t.x - goal.x), Math.abs(t.y - goal.y)) <= range;

function groundOf(tiles: Place[]): Ground {
  const byRoom = new Map<string, { room: string; tiles: number[]; swamps: number[] }>();
  let swamps = 0;
  for (const { room, x, y } of tiles) {
    let here = byRoom.get(room);
    if (!here) byRoom.set(room, (here = { room, tiles: [], swamps: [] }));
    here.tiles.push(x * 50 + y);
    if (openTerrainOf(room)?.(x, y) !== TERRAIN_MASK_SWAMP) continue;
    here.swamps.push(x * 50 + y);
    swamps++;
  }
  return { rooms: [...byRoom.values()], total: tiles.length, swamps };
}

/** Within a room, round what is built there. */
function corridorOf(scan: RoomScan, start: { x: number; y: number }, goal: { x: number; y: number }): Ground {
  const { name } = scan.room;
  const { obstaclePositions, obsSig } = getRoomObstacles(scan);
  const key = `${name}:${start.x},${start.y}->${goal.x},${goal.y}`;
  const sigs = `${obsSig}|${scan.roadSig}`;
  const known = corridors.get(key);
  if (known?.sigs === sigs) return known;
  const tiles = corridorTiles(name, start, goal, obstaclePositions).filter(t => !isWithin(t, goal, 1));
  const ground = { sigs, ...groundOf(tiles.map(({ x, y }) => ({ room: name, x, y }))) };
  corridors.set(key, ground);
  return ground;
}

const crossingOf = (from: Place, to: Place, past: string, atOnce: boolean): Answer<Route & Ground> | undefined =>
  crossings.ask({ from, to, range: 1 }, past, atOnce, patient => {
    const flood = floodFrom(from, to);
    const route = flood && flood.route(to, 1, patient);
    if (!flood || !route) return route as null | undefined;
    const tiles = flood.tiles(to, 1)!.filter(t => t.room !== to.room || !isWithin(t, to, 1));
    return { ...route, ...groundOf(tiles) };
  });

const haulDist = (e: NodeEdge, pavedSwamps = 0, unpavedPlain = 0, unpavedSwamps = 0): number => {
  const extra = unpavedPlain + 5 * unpavedSwamps;
  if (e.dist <= e.steps && extra <= 0) return e.dist;
  const loaded = Math.max(e.steps, e.dist - 4 * pavedSwamps) + extra;
  return Math.ceil((loaded + e.steps) / 2);
};

const unpavedEdge = (e: NodeEdge): NodeEdge => {
  const dist = haulDist(e);
  return dist === e.dist ? e : { ...e, dist };
};

function pavedEdge(edge: NodeEdge, ground: Ground, roadsOf: (room: string) => Set<number>): NodeEdge {
  const { rooms, total, swamps } = ground;
  let hits = 0;
  let pavedSwamps = 0;
  for (const here of rooms) {
    const roads = roadsOf(here.room);
    for (const t of here.tiles) if (roads.has(t)) hits++;
    for (const t of here.swamps) if (roads.has(t)) pavedSwamps++;
  }
  const roadCoverage = total === 0 ? 0 : hits / total;
  const roaded = roadCoverage >= 0.8;
  const unpavedSwamps = swamps - pavedSwamps;
  return {
    ...edge,
    dist: haulDist(edge, pavedSwamps, roaded ? total - hits - unpavedSwamps : 0, roaded ? unpavedSwamps : 0),
    roaded,
    roadCoverage,
    swampTiles: total === 0 ? 0 : Math.round((swamps / total) * edge.steps)
  };
}

const goalOf = (n: WorldNode): Place => {
  const { x, y } = roadGoal(n);
  return { room: n.room, x, y };
};

/** Whether a road could lead from one room to the other. */
const hasRoads = ({ a, b, edge }: Leg, rooms: Map<string, RoomScan>): boolean => {
  const [from, to] = [rooms.get(a.room), rooms.get(b.room)];
  return Boolean(edge && from && to && from !== to && from.roadPositions.size + to.roadPositions.size > 0);
};

/** A leg's edge with the roads that lie along it. */
interface Paved {
  bare: NodeEdge;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  obsSig: string;
  /** The roads it was read from, by room. */
  sigs: [string, string | undefined][];
  edge: NodeEdge;
  /** How sure the way itself is. */
  way: "known" | "old" | "unknown";
}

function readRoads(
  bare: NodeEdge,
  from: Place,
  to: Place,
  past: string,
  home: RoomScan,
  rooms: Map<string, RoomScan>,
  atOnce: boolean
): Omit<Paved, "fromX" | "fromY" | "toX" | "toY" | "obsSig"> {
  const read = (
    seen: string[],
    edge: NodeEdge,
    sure: Paved["way"] = "known"
  ): Omit<Paved, "fromX" | "fromY" | "toX" | "toY" | "obsSig"> => ({
    bare,
    sigs: seen.map(name => [name, rooms.get(name)?.roadSig]),
    edge,
    way: sure
  });
  const roadsOf = (room: string): Set<number> => rooms.get(room)!.roadPositions;
  if (from.room === to.room) {
    if (from.room !== home.room.name) return read([], unpavedEdge(bare));
    if (home.roadPositions.size === 0) return read([from.room], unpavedEdge(bare));
    return read(
      [from.room],
      pavedEdge(bare, corridorOf(home, from, to), () => home.roadPositions)
    );
  }
  const ends = [from.room, to.room];
  const isBare = (some: string[]): boolean => some.every(name => rooms.get(name)!.roadPositions.size === 0);
  if (!ends.every(name => rooms.has(name)) || isBare(ends)) return read(ends, unpavedEdge(bare));
  const answer = crossingOf(from, to, past, atOnce);
  if (!answer) return read(ends, unpavedEdge(bare), "unknown");
  const way = answer.fresh ? "known" : "old";
  const { walk } = answer;
  if (!walk) return read(ends, unpavedEdge(bare), way);
  const passed = walk.rooms.map(r => r.room);
  const names = [...new Set([...ends, ...passed])];
  if (walk.total > 0 && (!passed.every(name => rooms.has(name)) || isBare(passed))) {
    return read(names, unpavedEdge(bare), way);
  }
  return read(names, pavedEdge(bare, walk, roadsOf), way);
}

function sigsStand(
  sigs: [string, string | undefined][],
  home: RoomScan,
  homeName: string,
  rooms: Map<string, RoomScan>
): boolean {
  const len = sigs.length;
  if (len === 1 && sigs[0][0] === homeName) return home.roadSig === sigs[0][1];
  for (let i = 0; i < len; i++) {
    const entry = sigs[i];
    if (rooms.get(entry[0])?.roadSig !== entry[1]) return false;
  }
  return true;
}

/** The edge of a leg, read anew when a road or building came or went. */
function paveLeg(
  leg: Leg,
  a: WorldNode,
  b: WorldNode,
  home: RoomScan,
  homeName: string,
  homeObsSig: string,
  rooms: Map<string, RoomScan>,
  goals: Map<string, Place>,
  atOnce: boolean
): NodeEdge | null {
  const { edge: bare, paved } = leg;
  if (!bare || a.id === b.id) return bare;
  let from = goals.get(a.id);
  if (!from) {
    from = goalOf(a);
    goals.set(a.id, from);
  }
  let to = goals.get(b.id);
  if (!to) {
    to = goalOf(b);
    goals.set(b.id, to);
  }
  const obsSig = a.room === homeName && b.room === homeName ? homeObsSig : "";
  if (
    paved &&
    paved.bare === bare &&
    paved.fromX === from.x &&
    paved.fromY === from.y &&
    paved.toX === to.x &&
    paved.toY === to.y &&
    paved.obsSig === obsSig &&
    (paved.way === "known" || (isSpent() && !atOnce)) &&
    sigsStand(paved.sigs, home, homeName, rooms)
  ) {
    return paved.edge;
  }
  const road = readRoads(bare, from, to, tradePast(a, b), home, rooms, atOnce);
  leg.paved = {
    fromX: from.x,
    fromY: from.y,
    toX: to.x,
    toY: to.y,
    obsSig,
    bare: road.bare,
    sigs: road.sigs,
    edge: road.edge,
    way: road.way
  };
  return leg.paved.edge;
}

/** Build the unified world NodeGraph anchored at `room`'s spawn (the ONE Game.* reader).
 *
 * Every source & controller across all visible/previously-observed rooms enters
 * the exact same `sourceNodes` / `controllerNodes` lists — zero "home" vs "remote"
 * split. Cross-room edges use continuous world-tile distance; same-room edges
 * use cached terrain Dijkstra. */
/** A walkable tile next to the spawn that also touches the core link and the bank store. */
const TELLER_OFFSETS: [number, number][] = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1]
];

const TELLER_STORE_TYPES: StructureConstant[] = [STRUCTURE_STORAGE, STRUCTURE_CONTAINER];

function findTellerPost(
  roomName: string,
  spawn: StructureSpawn,
  link: StructureLink | undefined,
  stores: (StructureContainer | StructureStorage)[],
  obstaclePositions: Set<number>,
  rampartPositions?: Set<number>
): { x: number; y: number } | undefined {
  if (!link) return undefined;
  const terrain = Game.map.getRoomTerrain(roomName);
  const lx = link.pos.x;
  const ly = link.pos.y;
  const sx = spawn.pos.x;
  const sy = spawn.pos.y;
  for (const type of TELLER_STORE_TYPES) {
    for (const [dx, dy] of TELLER_OFFSETS) {
      const x = sx + dx;
      const y = sy + dy;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (Math.max(Math.abs(lx - x), Math.abs(ly - y)) !== 1) continue;
      const k = x * 50 + y;
      if (obstaclePositions.has(k) || (rampartPositions !== undefined && rampartPositions.has(k))) continue;
      for (const st of stores) {
        if (st.structureType === type && Math.max(Math.abs(st.pos.x - x), Math.abs(st.pos.y - y)) === 1) {
          return { x, y };
        }
      }
    }
  }
  return undefined;
}

/** Open tiles touching both the spawn and a source. */
function sharedTiles(
  terrain: RoomTerrain,
  spawn: RoomPosition,
  source: { x: number; y: number },
  taken: Set<number>
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let x = spawn.x - 1; x <= spawn.x + 1; x++) {
    for (let y = spawn.y - 1; y <= spawn.y + 1; y++) {
      if (Math.max(Math.abs(x - source.x), Math.abs(y - source.y)) !== 1) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || taken.has(x * 50 + y)) continue;
      out.push({ x, y });
    }
  }
  return out;
}

const isActive = (s: Structure): boolean => typeof s.isActive !== "function" || s.isActive();

interface ActiveEntry {
  my: number;
  level: number;
  count: number;
  sum: number;
  sq: number;
  states: Map<string, boolean>;
}

const activeCache = new Map<string, Map<string, ActiveEntry>>();

function getActiveMap(
  roomName: string,
  ctrl: StructureController | null,
  type: string,
  count: number,
  sum: number,
  sq: number
): Map<string, boolean> {
  let byType = activeCache.get(roomName);
  if (!byType) {
    byType = new Map();
    activeCache.set(roomName, byType);
  }
  const my = ctrl?.my ? 1 : 0;
  const level = ctrl?.level ?? 0;
  let entry = byType.get(type);
  if (
    !entry ||
    entry.my !== my ||
    entry.level !== level ||
    entry.count !== count ||
    entry.sum !== sum ||
    entry.sq !== sq
  ) {
    if (!entry) {
      entry = { my, level, count, sum, sq, states: new Map() };
      byType.set(type, entry);
    } else {
      entry.my = my;
      entry.level = level;
      entry.count = count;
      entry.sum = sum;
      entry.sq = sq;
      entry.states.clear();
    }
  }
  return entry.states;
}

function memoActive(s: Structure, states: Map<string, boolean>): boolean {
  const id = s.id;
  if (!id) return isActive(s);
  const hit = states.get(id);
  if (hit !== undefined) return hit;
  const val = isActive(s);
  states.set(id, val);
  return val;
}

function filterActiveList<T extends Structure>(
  roomName: string,
  ctrl: StructureController | null,
  type: string,
  list: T[]
): T[] {
  const len = list.length;
  if (len === 0) return [];
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < len; i++) {
    const k = list[i].pos.x * 50 + list[i].pos.y;
    sum += k;
    sq += (k + 1) * (k + 1);
  }
  const states = getActiveMap(roomName, ctrl, type, len, sum, sq);
  const out: T[] = [];
  for (let i = 0; i < len; i++) {
    if (memoActive(list[i], states)) out.push(list[i]);
  }
  return out;
}

const myName = (): string | undefined => Object.values(Game.spawns)[0]?.owner.username;

const scanRoadSeen = new Int32Array(2500);
const scanRoadKeys = new Int32Array(2500);
const scanObsSeen = new Int32Array(2500);
const scanObsKeys = new Int32Array(2500);
const scanBaseSeen = new Int32Array(2500);
const scanBaseKeys = new Int32Array(2500);
const scanContSeen = new Int32Array(2500);
const scanContKeys = new Int32Array(2500);
const scanRampSeen = new Int32Array(2500);
const scanRampKeys = new Int32Array(2500);
let scanStamp = 0;

interface RoomPosSets {
  roadCount: number;
  roadSum: number;
  roadSq: number;
  roadSig: string;
  roadPositions: Set<number>;
  obsCount: number;
  obsSum: number;
  obsSq: number;
  obsSig: string;
  obstaclePositions: Set<number>;
  baseCount: number;
  baseSum: number;
  baseSq: number;
  baseOccupied?: Set<number>;
  contCount: number;
  contSum: number;
  contSq: number;
  containerPositions?: Set<number>;
  rampCount: number;
  rampSum: number;
  rampSq: number;
  rampartPositions?: Set<number>;
}

const roomPosCache = new Map<string, RoomPosSets>();

function setFromBuf(buf: Int32Array, len: number): Set<number> {
  const s = new Set<number>();
  for (let i = 0; i < len; i++) s.add(buf[i]);
  return s;
}

function scanRoom(r: Room, terrain: RoomTerrain | undefined): RoomScan {
  const allStructures = r.find(FIND_STRUCTURES);
  const myStructures = r.find(FIND_MY_STRUCTURES);
  const allDropped = r.find(FIND_DROPPED_RESOURCES);
  const dropped: Resource<RESOURCE_ENERGY>[] = [];
  const droppedMinerals: Resource[] = [];
  for (const d of allDropped) {
    if (d.amount <= 0) continue;
    if (d.resourceType === RESOURCE_ENERGY) dropped.push(d as Resource<RESOURCE_ENERGY>);
    else droppedMinerals.push(d);
  }
  const sources = r.find(FIND_SOURCES);
  const sourcesById: Record<string, Source> = {};
  for (const s of sources) {
    sourcesById[`src:${s.id}`] = s;
  }
  const minerals = typeof FIND_MINERALS !== "undefined" ? r.find(FIND_MINERALS) : [];
  const controller = r.controller ?? null;
  const isMine = Boolean(controller?.my);
  const containers: StructureContainer[] = [];
  const built: Partial<Record<StructureConstant, number>> | undefined = isMine ? {} : undefined;
  scanStamp++;
  if (scanStamp >= 0x7fffffff) {
    scanRoadSeen.fill(0);
    scanObsSeen.fill(0);
    scanBaseSeen.fill(0);
    scanContSeen.fill(0);
    scanRampSeen.fill(0);
    scanStamp = 1;
  }
  const stamp = scanStamp;
  let roadCount = 0;
  let roadSum = 0;
  let roadSq = 0;
  let obsCount = 0;
  let obsSum = 0;
  let obsSq = 0;
  let baseCount = 0;
  let baseSum = 0;
  let baseSq = 0;
  let contCount = 0;
  let contSum = 0;
  let contSq = 0;
  let rampCount = 0;
  let rampSum = 0;
  let rampSq = 0;
  let walls: Structure[] | undefined;
  let stronghold: StructureInvaderCore | undefined;
  let core: Structure | undefined;
  let lairs: Structure[] | undefined;
  let unownedExtractors: StructureExtractor[] | undefined;
  let portals: Portal[] | undefined;
  let gates: Gate[] | undefined;
  for (const s of allStructures) {
    const type = s.structureType;
    const pos = s.pos;
    const k = pos.x * 50 + pos.y;
    if (built !== undefined) {
      built[type] = (built[type] ?? 0) + 1;
      if (scanBaseSeen[k] !== stamp) {
        scanBaseSeen[k] = stamp;
        scanBaseKeys[baseCount++] = k;
        baseSum += k;
        baseSq += (k + 1) * (k + 1);
      }
    }
    switch (type) {
      case "road": {
        if (scanRoadSeen[k] !== stamp) {
          scanRoadSeen[k] = stamp;
          scanRoadKeys[roadCount++] = k;
          roadSum += k;
          roadSq += (k + 1) * (k + 1);
        }
        continue;
      }
      case "container": {
        containers.push(s as StructureContainer);
        if (isMine && scanContSeen[k] !== stamp) {
          scanContSeen[k] = stamp;
          scanContKeys[contCount++] = k;
          contSum += k;
          contSq += (k + 1) * (k + 1);
        }
        continue;
      }
      case "rampart": {
        if (isMine && scanRampSeen[k] !== stamp) {
          scanRampSeen[k] = stamp;
          scanRampKeys[rampCount++] = k;
          rampSum += k;
          rampSq += (k + 1) * (k + 1);
        }
        const rampart = s as StructureRampart;
        if (rampart.my || rampart.isPublic) continue;
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
        if (!walls) walls = [];
        walls.push(s);
        continue;
      }
      case "constructedWall": {
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
        if (!walls) walls = [];
        walls.push(s);
        continue;
      }
      case "invaderCore": {
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
        if (((s as StructureInvaderCore).level ?? 0) > 0) {
          if (!stronghold) stronghold = s as StructureInvaderCore;
        } else if (!core) {
          core = s;
        }
        continue;
      }
      case "keeperLair": {
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
        if (!lairs) lairs = [];
        lairs.push(s);
        continue;
      }
      case "extractor": {
        if (!controller && !(s as OwnedStructure).owner) {
          if (!unownedExtractors) unownedExtractors = [];
          unownedExtractors.push(s as StructureExtractor);
        }
        continue;
      }
      case "portal": {
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
        const { destination, ticksToDecay } = s as StructurePortal;
        if ("shard" in destination) {
          if (!gates) gates = [];
          gates.push({ x: pos.x, y: pos.y, to: { shard: destination.shard, room: destination.room } });
        } else {
          if (!portals) portals = [];
          portals.push({
            x: pos.x,
            y: pos.y,
            to: { x: destination.x, y: destination.y, room: destination.roomName },
            ...(ticksToDecay ? { closes: Game.time + ticksToDecay } : {})
          });
        }
        continue;
      }
      default: {
        if (scanObsSeen[k] !== stamp) {
          scanObsSeen[k] = stamp;
          scanObsKeys[obsCount++] = k;
          obsSum += k;
          obsSq += (k + 1) * (k + 1);
        }
      }
    }
  }
  let cachedPos = roomPosCache.get(r.name);
  if (!cachedPos) {
    cachedPos = {
      roadCount,
      roadSum,
      roadSq,
      roadSig: `${roadCount}:${roadSum}:${roadSq}`,
      roadPositions: setFromBuf(scanRoadKeys, roadCount),
      obsCount,
      obsSum,
      obsSq,
      obsSig: `${obsCount}:${obsSum}:${obsSq}`,
      obstaclePositions: setFromBuf(scanObsKeys, obsCount),
      baseCount: isMine ? baseCount : -1,
      baseSum: isMine ? baseSum : 0,
      baseSq: isMine ? baseSq : 0,
      baseOccupied: isMine ? setFromBuf(scanBaseKeys, baseCount) : undefined,
      contCount: isMine ? contCount : -1,
      contSum: isMine ? contSum : 0,
      contSq: isMine ? contSq : 0,
      containerPositions: isMine ? setFromBuf(scanContKeys, contCount) : undefined,
      rampCount: isMine && rampCount > 0 ? rampCount : -1,
      rampSum: isMine && rampCount > 0 ? rampSum : 0,
      rampSq: isMine && rampCount > 0 ? rampSq : 0,
      rampartPositions: isMine && rampCount > 0 ? setFromBuf(scanRampKeys, rampCount) : undefined
    };
    roomPosCache.set(r.name, cachedPos);
  } else {
    if (cachedPos.roadCount !== roadCount || cachedPos.roadSum !== roadSum || cachedPos.roadSq !== roadSq) {
      cachedPos.roadCount = roadCount;
      cachedPos.roadSum = roadSum;
      cachedPos.roadSq = roadSq;
      cachedPos.roadSig = `${roadCount}:${roadSum}:${roadSq}`;
      cachedPos.roadPositions = setFromBuf(scanRoadKeys, roadCount);
    }
    if (cachedPos.obsCount !== obsCount || cachedPos.obsSum !== obsSum || cachedPos.obsSq !== obsSq) {
      cachedPos.obsCount = obsCount;
      cachedPos.obsSum = obsSum;
      cachedPos.obsSq = obsSq;
      cachedPos.obsSig = `${obsCount}:${obsSum}:${obsSq}`;
      cachedPos.obstaclePositions = setFromBuf(scanObsKeys, obsCount);
    }
    if (isMine) {
      if (cachedPos.baseCount !== baseCount || cachedPos.baseSum !== baseSum || cachedPos.baseSq !== baseSq) {
        cachedPos.baseCount = baseCount;
        cachedPos.baseSum = baseSum;
        cachedPos.baseSq = baseSq;
        cachedPos.baseOccupied = setFromBuf(scanBaseKeys, baseCount);
      }
      if (cachedPos.contCount !== contCount || cachedPos.contSum !== contSum || cachedPos.contSq !== contSq) {
        cachedPos.contCount = contCount;
        cachedPos.contSum = contSum;
        cachedPos.contSq = contSq;
        cachedPos.containerPositions = setFromBuf(scanContKeys, contCount);
      }
      if (rampCount > 0) {
        if (cachedPos.rampCount !== rampCount || cachedPos.rampSum !== rampSum || cachedPos.rampSq !== rampSq) {
          cachedPos.rampCount = rampCount;
          cachedPos.rampSum = rampSum;
          cachedPos.rampSq = rampSq;
          cachedPos.rampartPositions = setFromBuf(scanRampKeys, rampCount);
        }
      }
    }
  }
  const roadPositions = cachedPos.roadPositions;
  const roadSig = cachedPos.roadSig;
  const obstaclePositions = cachedPos.obstaclePositions;
  const obsSig = cachedPos.obsSig;
  const baseOccupied = isMine ? cachedPos.baseOccupied : undefined;
  const containerPositions = isMine ? cachedPos.containerPositions : undefined;
  const rampartPositions = isMine && rampCount > 0 ? cachedPos.rampartPositions : undefined;
  const storages: StructureStorage[] = [];
  const rawLinks: StructureLink[] = [];
  let linkSum = 0;
  let linkSq = 0;
  const rawExtractors: StructureExtractor[] = [];
  let extorSum = 0;
  let extorSq = 0;
  const rawTerminals: StructureTerminal[] = [];
  let termSum = 0;
  let termSq = 0;
  const labs: StructureLab[] = [];
  let labSum = 0;
  let labSq = 0;
  const rawTowers: StructureTower[] = [];
  let towerSum = 0;
  let towerSq = 0;
  const obsType = typeof STRUCTURE_OBSERVER !== "undefined" ? STRUCTURE_OBSERVER : undefined;
  let rawObservers: StructureObserver[] | undefined;
  const refillStructures: (StructureSpawn | StructureExtension)[] = [];
  let spawnRefillCount = 0;
  let spawnRefillSum = 0;
  let spawnRefillSq = 0;
  let extRefillCount = 0;
  let extRefillSum = 0;
  let extRefillSq = 0;
  for (const s of myStructures) {
    const type = s.structureType;
    switch (type) {
      case "extension": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        refillStructures.push(s as StructureExtension);
        extRefillCount++;
        extRefillSum += k;
        extRefillSq += (k + 1) * (k + 1);
        break;
      }
      case "spawn": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        refillStructures.push(s as StructureSpawn);
        spawnRefillCount++;
        spawnRefillSum += k;
        spawnRefillSq += (k + 1) * (k + 1);
        break;
      }
      case "link": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        rawLinks.push(s as StructureLink);
        linkSum += k;
        linkSq += (k + 1) * (k + 1);
        break;
      }
      case "tower": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        rawTowers.push(s as StructureTower);
        towerSum += k;
        towerSq += (k + 1) * (k + 1);
        break;
      }
      case "storage":
        storages.push(s as StructureStorage);
        break;
      case "lab": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        labs.push(s as StructureLab);
        labSum += k;
        labSq += (k + 1) * (k + 1);
        break;
      }
      case "extractor": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        rawExtractors.push(s as StructureExtractor);
        extorSum += k;
        extorSq += (k + 1) * (k + 1);
        break;
      }
      case "terminal": {
        const pos = s.pos;
        const k = pos.x * 50 + pos.y;
        rawTerminals.push(s as StructureTerminal);
        termSum += k;
        termSq += (k + 1) * (k + 1);
        break;
      }
      default:
        if (obsType !== undefined && type === obsType) {
          if (!rawObservers) rawObservers = [];
          rawObservers.push(s as StructureObserver);
        }
        break;
    }
  }
  const links: StructureLink[] = [];
  if (rawLinks.length > 0) {
    const states = getActiveMap(r.name, controller, STRUCTURE_LINK, rawLinks.length, linkSum, linkSq);
    for (const s of rawLinks) {
      if (memoActive(s, states)) links.push(s);
    }
  }
  if (unownedExtractors) {
    for (const s of unownedExtractors) {
      const k = s.pos.x * 50 + s.pos.y;
      rawExtractors.push(s);
      extorSum += k;
      extorSq += (k + 1) * (k + 1);
    }
  }
  const extractors: StructureExtractor[] = [];
  if (rawExtractors.length > 0) {
    const states = getActiveMap(r.name, controller, "extractor", rawExtractors.length, extorSum, extorSq);
    for (const s of rawExtractors) {
      if (memoActive(s, states)) extractors.push(s);
    }
  }
  let terminal: StructureTerminal | undefined;
  if (rawTerminals.length > 0) {
    const states = getActiveMap(r.name, controller, "terminal", rawTerminals.length, termSum, termSq);
    for (const s of rawTerminals) {
      if (memoActive(s, states)) {
        terminal = s;
        break;
      }
    }
  }
  const activeLabs: StructureLab[] = [];
  if (labs.length > 0) {
    const states = getActiveMap(r.name, controller, "lab", labs.length, labSum, labSq);
    for (const s of labs) {
      if (memoActive(s, states)) activeLabs.push(s);
    }
  }
  const activeTowers: StructureTower[] = [];
  if (rawTowers.length > 0) {
    const states = getActiveMap(r.name, controller, STRUCTURE_TOWER, rawTowers.length, towerSum, towerSq);
    for (const s of rawTowers) {
      if (memoActive(s, states)) activeTowers.push(s);
    }
  }
  const observer =
    rawObservers && obsType !== undefined ? filterActiveList(r.name, controller, obsType, rawObservers)[0] : undefined;
  const stores: (StructureContainer | StructureStorage)[] =
    storages.length === 0
      ? containers
      : storages.length === 1 && containers.length === 0
      ? storages
      : [...storages, ...containers];
  return {
    room: r,
    terrain,
    allStructures,
    myStructures,
    dropped,
    droppedMinerals,
    containers,
    storages,
    stores,
    links,
    extractors,
    terminal,
    labs,
    activeLabs,
    activeTowers,
    observer,
    refillStructures,
    spawnRefillCount,
    spawnRefillSum,
    spawnRefillSq,
    extRefillCount,
    extRefillSum,
    extRefillSq,
    sources,
    sourcesById,
    minerals,
    controller,
    hostiles: hostilesIn(r),
    roadPositions,
    roadSig,
    obstaclePositions,
    obsSig,
    rampartPositions,
    walls,
    stronghold,
    core,
    lairs,
    portals,
    gates,
    built,
    containerPositions,
    baseOccupied
  };
}

function getRoomObstacles(scan: RoomScan): { obstaclePositions: Set<number>; obsSig: string } {
  return { obstaclePositions: scan.obstaclePositions, obsSig: scan.obsSig };
}

function getRoomSites(scan: RoomScan): ConstructionSite[] {
  if (!scan.mySites) scan.mySites = scan.room.find(FIND_MY_CONSTRUCTION_SITES);
  return scan.mySites;
}

function wallsRound(scan: RoomScan, at: { x: number; y: number }): Structure[] {
  const walls = scan.walls;
  if (!walls || walls.length === 0) return EMPTY_ITEMS;
  const out: Structure[] = [];
  const ax = at.x;
  const ay = at.y;
  for (const w of walls) {
    const p = w.pos;
    if (Math.abs(p.x - ax) <= 1 && Math.abs(p.y - ay) <= 1) out.push(w);
  }
  return out.length === 0 ? EMPTY_ITEMS : out;
}

const NEIGHBOURS: [number, number][] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
];

/** The tiles a creep can walk to from the exits of the room or from a spawn of ours, round all that is built. */
function walkableFromOutside(scan: RoomScan, terrain: RoomTerrain): Set<number> {
  const { obstaclePositions } = getRoomObstacles(scan);
  const free = (x: number, y: number): boolean =>
    x >= 0 &&
    x <= 49 &&
    y >= 0 &&
    y <= 49 &&
    terrain.get(x, y) !== TERRAIN_MASK_WALL &&
    !obstaclePositions.has(x * 50 + y);
  const queue: [number, number][] = [];
  const seen = new Set<number>();
  const visit = (x: number, y: number): void => {
    if (!free(x, y) || seen.has(x * 50 + y)) return;
    seen.add(x * 50 + y);
    queue.push([x, y]);
  };
  for (let i = 0; i < 50; i++) {
    visit(i, 0);
    visit(i, 49);
    visit(0, i);
    visit(49, i);
  }
  for (const s of scan.myStructures) {
    if (s.structureType === STRUCTURE_SPAWN) NEIGHBOURS.forEach(([dx, dy]) => visit(s.pos.x + dx, s.pos.y + dy));
  }
  for (const [x, y] of queue) {
    NEIGHBOURS.forEach(([dx, dy]) => visit(x + dx, y + dy));
  }
  return seen;
}

/** The wall chosen at each sealed source and controller. It stands until something is built or falls in the room. */
const chosenWalls = new Map<string, { sig: string; id?: string }>();

function outsideOf(scan: RoomScan, terrain: RoomTerrain): Set<number> {
  let outside = scan.outside;
  if (!outside) {
    outside = walkableFromOutside(scan, terrain);
    scan.outside = outside;
  }
  return outside;
}

function wallToBreak(scan: RoomScan, terrain: RoomTerrain, id: string, walls: Structure[]): Structure | undefined {
  const sig = getRoomObstacles(scan).obsSig;
  let choice = chosenWalls.get(id);
  if (choice?.sig !== sig) {
    const outside = outsideOf(scan, terrain);
    // The walls of a novice area have no hits and cannot be broken.
    const [weakest] = walls
      .filter(w => w.hits > 0 && NEIGHBOURS.some(([dx, dy]) => outside.has((w.pos.x + dx) * 50 + w.pos.y + dy)))
      .sort((a, b) => a.hits - b.hits);
    choice = { sig, id: weakest?.id };
    chosenWalls.set(id, choice);
  }
  return walls.find(w => w.id === choice?.id);
}

function applySeal(
  node: StoredObservedNode,
  scan: RoomScan,
  terrain: RoomTerrain,
  id: string,
  at: { x: number; y: number },
  ground: number
): number {
  const walls = wallsRound(scan, at);
  if (walls.length > 0 && walls.length >= ground) {
    const wall = wallToBreak(scan, terrain, id, walls);
    node.sealed = true;
    if (wall) node.wall = { x: wall.pos.x, y: wall.pos.y, hits: wall.hits };
  } else if (!scan.controller?.my && scan.walls && scan.walls.length > 0 && ground > 0) {
    const outside = outsideOf(scan, terrain);
    if (!NEIGHBOURS.some(([dx, dy]) => outside.has((at.x + dx) * 50 + at.y + dy))) {
      node.sealed = true;
    }
  }
  return walls.length;
}

/** Those a plan hunts in now. Only there may anyone but the hunter go. */
const heldRooms = (hunts: Record<string, unknown>, hubs: Place[]): Set<string> => {
  const out = new Set<string>();
  for (const h of hubs) {
    const ops = getOpsPlans()[h.room]?.ops;
    if (!ops) continue;
    for (const op of ops) {
      if (op.kind === "hunt" && hunts[op.inputs.room]) out.add(op.inputs.room);
    }
  }
  if (typeof Game !== "undefined" && Game.creeps) {
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (c.spawning || (c.ticksToLive ?? 0) <= 0) continue;
      if (c.memory.lendKind !== "hunter" || !c.memory.lendBoosted) continue;
      const job = c.memory.job;
      if (!job || !job.startsWith("hunt:")) continue;
      const skRoom = job.slice(5);
      if (hunts[skRoom]) out.add(skRoom);
    }
  }
  return out;
};

const CLOSED_BY_PLAYER = 20000;

function closedUntilOf(info: ObservedRoom | undefined, tick = Game.time): number | undefined {
  const raw = info?.closedUntil;
  if (raw === undefined) return undefined;
  const cap = (info?.seen ?? tick) + CLOSED_BY_PLAYER;
  return raw > cap ? cap : raw;
}

const expiredClaims = (known: ObservedNode[]): ReadonlySet<string> => {
  let out: Set<string> | undefined;
  let facts: ReturnType<typeof roomFacts> | undefined;
  const now = Game.time;
  for (const o of known) {
    if (o.kind !== "controller" || !o.taken || o.owned || o.takenUntil === undefined || now < o.takenUntil) continue;
    if (!facts) facts = roomFacts();
    if ((closedUntilOf(facts[o.room], now) ?? 0) <= now) {
      if (out) out.add(o.room);
      else out = new Set<string>([o.room]);
    }
  }
  return out ?? EMPTY_SET;
};

const INVADER = "Invader";
const RESERVE_MAX = 5000;

const isInvaderReserved = (ctrl: StructureController | undefined | null): boolean =>
  Boolean(ctrl && !ctrl.owner && ctrl.reservation?.username === INVADER && ctrl.reservation.ticksToEnd > 0);

/** Who holds a room for good. Invaders do not: only we and other players do. */
export const holderIn = (ctrl: StructureController, me: string | undefined): "us" | "them" | undefined => {
  if (ctrl.my) return "us";
  const { reservation } = ctrl;
  const isForeign = me !== undefined && reservation && reservation.ticksToEnd > 0 && reservation.username !== me;
  return ctrl.owner || (isForeign && !isInvaderReserved(ctrl)) ? "them" : undefined;
};
export const lastHolder = (o: StoredObservedNode): "us" | "them" | undefined =>
  o.owned ? "us" : o.taken && !o.invaders ? "them" : undefined;

const LOOK_AGAIN = 5000;
const SCOUT_PATIENCE = 500;
const TRY_AGAIN = 2000;
const HASH_MOD = 4294967296;

export const OPS_FOES_TTL = 100000;
export const FOE_AT_TTL = 700000;
export const COLD_ROOM_TTL = 100000;
const PRUNE_EVERY = 200;
const OWNER_SIG_HASH_MIN = 16;

export const round2 = (x: number): number => Math.round(x * 100) / 100;
export const round3 = (x: number): number => Math.round(x * 1000) / 1000;

function hash32(input: string, seed: number, mult: number): number {
  let h = seed;
  for (let i = 0; i < input.length; i++) {
    h = (h * mult + input.charCodeAt(i)) % HASH_MOD;
  }
  return h;
}

export function compactOwnerSig(sig: string): string {
  if (sig.length <= OWNER_SIG_HASH_MIN) return sig;
  const h1 = hash32(sig, 5381, 33).toString(36).padStart(7, "0");
  const h2 = hash32(sig, 2166136261, 131).toString(36).padStart(7, "0");
  return `h:${h1}${h2}`;
}

export function ownerSigMatches(stored: string, sig: string): boolean {
  return stored === sig || stored === compactOwnerSig(sig);
}

function hydrateWorld(worldCache: Record<string, StoredObservedNode>): {
  known: ObservedNode[];
  sources: ObservedNode[];
  ctrlByRoom: Map<string, string>;
} {
  const ctrlByRoom = new Map<string, string>();
  for (const id in worldCache) {
    const o = worldCache[id];
    if (o.kind === "controller") ctrlByRoom.set(o.room, o.id ?? id);
  }
  const known: ObservedNode[] = [];
  const sources: ObservedNode[] = [];
  for (const id in worldCache) {
    const o = worldCache[id];
    const hydratedId = o.id ?? id;
    const controllerNodeId = o.kind === "source" ? o.controllerNodeId ?? ctrlByRoom.get(o.room) : o.controllerNodeId;
    const node: ObservedNode =
      o.id === hydratedId && (o.kind !== "source" || o.controllerNodeId === controllerNodeId)
        ? (o as ObservedNode)
        : {
            ...o,
            id: hydratedId,
            ...(controllerNodeId !== undefined ? { controllerNodeId } : {})
          };
    known.push(node);
    if (node.kind === "source") sources.push(node);
  }
  return { known, sources, ctrlByRoom };
}

function planRooms(worldCache: Record<string, StoredObservedNode> | undefined): Set<string> {
  const out = new Set<string>();
  const plans = getOpsPlans();
  if (!plans) return out;
  for (const home in plans) {
    out.add(home);
    const ops = plans[home]?.ops;
    if (!ops) continue;
    for (const op of ops) {
      const inputs = (op as { inputs?: Record<string, unknown> }).inputs;
      if (!inputs) continue;
      if (typeof inputs.room === "string") out.add(inputs.room);
      if (worldCache) {
        if (typeof inputs.sourceNodeId === "string") {
          const r = worldCache[inputs.sourceNodeId]?.room;
          if (r) out.add(r);
        }
        if (typeof inputs.controllerNodeId === "string") {
          const r = worldCache[inputs.controllerNodeId]?.room;
          if (r) out.add(r);
        }
      }
    }
  }
  return out;
}

export function pruneWorldMemory(tick = Game.time): void {
  if (typeof Memory === "undefined") return;
  const foes = Memory.opsFoes;
  if (foes) {
    let remaining = 0;
    for (const player in foes) {
      const at = foes[player];
      if (typeof at === "number" && tick - at >= OPS_FOES_TTL) delete foes[player];
      else remaining++;
    }
    if (remaining === 0) delete Memory.opsFoes;
  }

  const creeps = typeof Game !== "undefined" ? Game.creeps : undefined;
  const liveRooms = typeof Game !== "undefined" ? Game.rooms : undefined;
  const facts = Memory.opsRooms;
  if (facts) {
    for (const room in facts) {
      const info = facts[room];
      if (!info || typeof info !== "object") {
        delete facts[room];
        continue;
      }
      if (info.raid && info.raid.until <= tick) delete info.raid;
      if (info.closedUntil !== undefined) {
        const capped = closedUntilOf(info, tick)!;
        if (info.closedUntil !== capped) info.closedUntil = capped;
        if (capped <= tick && ((info.seen !== undefined && info.seen >= capped) || capped <= tick - LOOK_AGAIN)) {
          delete info.closedUntil;
        }
      }
      if (info.scout !== undefined) {
        const live = creeps?.[info.scout];
        if (!live || live.memory?.look !== room || (info.tried !== undefined && tick - info.tried >= SCOUT_PATIENCE)) {
          delete info.scout;
        }
      }
      if (info.tried !== undefined && !room.includes(":") && tick - info.tried >= TRY_AGAIN) {
        delete info.tried;
      }
      if (info.portals) {
        const kept = info.portals.filter(p => p.closes === undefined || p.closes > tick);
        if (kept.length === 0) delete info.portals;
        else if (kept.length < info.portals.length) info.portals = kept;
      }
      if (info.foeAt !== undefined && tick - info.foeAt >= FOE_AT_TTL) {
        delete info.foeAt;
      }
      if (Object.keys(info).length === 0) delete facts[room];
    }
  }

  const worldCache = Memory.opsWorld;
  const ctrlByRoom = new Map<string, string>();
  if (worldCache) {
    for (const key in worldCache) {
      const o = worldCache[key];
      if (o.kind === "controller") ctrlByRoom.set(o.room, o.id ?? key);
    }
    for (const key in worldCache) {
      const o = worldCache[key];
      if (o.id === key) delete o.id;
      if (o.kind === "source" && o.controllerNodeId !== undefined && o.controllerNodeId === ctrlByRoom.get(o.room)) {
        delete o.controllerNodeId;
      }
      if (o.reservedUntil !== undefined && o.reservedUntil <= tick) delete o.reservedUntil;
      if (
        o.takenUntil !== undefined &&
        o.takenUntil <= tick - LOOK_AGAIN &&
        (closedUntilOf(facts?.[o.room], tick) ?? 0) <= tick
      ) {
        delete o.takenUntil;
        if (o.invaders) {
          delete o.invaders;
          if (o.taken) delete o.taken;
        }
      }
    }
  }

  const coldRooms = new Set<string>();
  if (facts) {
    const protectedRooms = planRooms(worldCache);
    if (liveRooms) {
      for (const room in liveRooms) protectedRooms.add(room);
    }
    if (worldCache) {
      for (const key in worldCache) {
        const o = worldCache[key];
        if (o.kind === "controller" && (o.owned || o.taken)) protectedRooms.add(o.room);
      }
    }
    for (const room in facts) {
      const info = facts[room];
      if (
        info.guards ||
        info.gates ||
        (info.portals && info.portals.length > 0) ||
        (closedUntilOf(info, tick) ?? 0) > tick ||
        (info.raid && info.raid.until > tick) ||
        info.foeAt !== undefined ||
        info.core ||
        info.hoards ||
        info.scout !== undefined ||
        info.wentOn !== undefined
      ) {
        protectedRooms.add(room);
      } else if (info.seen !== undefined && tick - info.seen >= COLD_ROOM_TTL && !protectedRooms.has(room)) {
        coldRooms.add(room);
      }
    }
  }

  if (coldRooms.size > 0) {
    if (facts) {
      for (const room of coldRooms) delete facts[room];
    }
    if (worldCache) {
      for (const key in worldCache) {
        if (coldRooms.has(worldCache[key].room)) delete worldCache[key];
      }
    }
  }

  const ranks = Memory.roomRanks;
  if (ranks) {
    const ctrlRooms = new Set<string>();
    if (worldCache) {
      for (const key in worldCache) {
        const o = worldCache[key];
        if (o.kind === "controller") ctrlRooms.add(o.room);
      }
    }
    if (liveRooms) {
      for (const room in liveRooms) ctrlRooms.add(room);
    }
    for (const room in ranks) {
      if (coldRooms.has(room) || !ctrlRooms.has(room)) {
        delete ranks[room];
        continue;
      }
      const entry = ranks[room];
      if (typeof entry.alone === "number") entry.alone = round2(entry.alone);
      if (typeof entry.added === "number") entry.added = round2(entry.added);
      if (typeof entry.mean === "number") entry.mean = round3(entry.mean);
      if (typeof entry.ownerSig === "string") entry.ownerSig = compactOwnerSig(entry.ownerSig);
    }
  }
}

let lastPruneMem: Memory | undefined;
let lastPruneTick = -1;

function mendRecords(worldCache: Record<string, StoredObservedNode>): void {
  let facts: ReturnType<typeof roomFacts> | undefined;
  for (const id in worldCache) {
    const o = worldCache[id];
    if (o.kind !== "controller" || Game.rooms[o.room]) continue;
    if (o.owned) o.owned = false;
    if (o.taken && !o.invaders && o.takenUntil !== undefined) {
      if (!facts) facts = roomFacts();
      if (facts[o.room]?.core) o.invaders = true;
    }
  }
}

const HOME_BUILD_RE = /^build:([^:]+):/;

let activeRoomScans: Map<string, RoomScan> | undefined;

function buildTickCache(worldCache: NonNullable<Memory["opsWorld"]>): TickWorldCache {
  const rooms = new Map<string, RoomScan>();
  activeRoomScans = rooms;
  const hostiles: Record<string, Creep[]> = {};
  const hubs: Place[] = [];
  const owned: Room[] = [];
  const observerRooms: string[] = [];
  const me = myName();
  const facts = roomFacts();
  noteFoes();

  for (const rName in Game.rooms) {
    const r = Game.rooms[rName];
    const terrain = safeGetTerrain(rName);
    const scan = scanRoom(r, terrain);
    rooms.set(rName, scan);
    hostiles[rName] = scan.hostiles;
    lookAt(scan);

    const ctrl = scan.controller;
    const ctrlId = ctrl ? `ctrl:${ctrl.id}` : undefined;
    if (ctrl && ctrlId) {
      const res = ctrl.reservation && ctrl.reservation.ticksToEnd > 0 ? ctrl.reservation : undefined;
      const reservedUntil = res && res.username === me ? Game.time + res.ticksToEnd : undefined;
      const takenUntil = res && res.username !== me ? Game.time + res.ticksToEnd : undefined;
      const spots = worldCache[ctrlId]?.spots ?? (terrain ? countSpots(terrain, ctrl.pos.x, ctrl.pos.y) : 0);
      const ctrlObs: StoredObservedNode = {
        kind: "controller",
        room: rName,
        x: ctrl.pos.x,
        y: ctrl.pos.y,
        spots,
        owned: Boolean(ctrl.my),
        taken: Boolean((ctrl.owner && !ctrl.my) || (ctrl.reservation && ctrl.reservation.username !== me)),
        reservedUntil,
        takenUntil
      };
      if (isInvaderReserved(ctrl)) ctrlObs.invaders = true;
      if (terrain) applySeal(ctrlObs, scan, terrain, ctrlId, ctrl.pos, spots);
      worldCache[ctrlId] = ctrlObs;
      if (ctrl.my) {
        owned.push(r);
        const spawns = filterActiveList(rName, ctrl, STRUCTURE_SPAWN, r.find(FIND_MY_SPAWNS));
        scan.activeSpawns = spawns;
        if (spawns.length > 0) {
          hubs.push({ room: rName, x: spawns[0].pos.x, y: spawns[0].pos.y });
          if (scan.observer) observerRooms.push(rName);
        }
      }
    }

    for (const src of scan.sources) {
      const srcId = `src:${src.id}`;
      const existingSrc = worldCache[srcId];
      const srcObs: StoredObservedNode = {
        kind: "source",
        room: rName,
        x: src.pos.x,
        y: src.pos.y,
        spots: existingSrc?.spots ?? 0,
        energyCapacity: src.energyCapacity
      };
      if (terrain) {
        const ground = existingSrc?.ground ?? countSpots(terrain, src.pos.x, src.pos.y);
        const wallCount = applySeal(srcObs, scan, terrain, srcId, src.pos, ground);
        srcObs.ground = ground;
        srcObs.spots = Math.max(0, ground - wallCount);
      }
      worldCache[srcId] = srcObs;
    }
  }

  mendRecords(worldCache);
  if (lastPruneMem !== Memory || Game.time < lastPruneTick || Game.time - lastPruneTick >= PRUNE_EVERY) {
    lastPruneMem = Memory;
    lastPruneTick = Game.time;
    pruneWorldMemory(Game.time);
  }
  const plannedCount = Object.keys(getOpsPlans()).length;
  const coldEmpire = hubs.length > WAKE_A_TICK || Object.keys(worldCache).length > 80;
  const coldRestart = coldEmpire && plannedCount < hubs.length;
  const cpu = typeof Game !== "undefined" ? Game.cpu : undefined;
  const maxMeasureCpu =
    typeof cpu?.tickLimit === "number" && typeof cpu.limit === "number" && cpu.limit > 0
      ? cpu.limit <= 10
        ? (cpu.bucket ?? 0) < 5000
          ? Math.max(1.5, cpu.limit * 0.7)
          : Math.min(25, cpu.tickLimit * 0.5)
        : Math.max(20, Math.min(cpu.tickLimit * 0.72, cpu.tickLimit - 90))
      : Infinity;
  freshTick(tilesFor(cpu?.bucket, cpu?.limit, coldRestart), maxMeasureCpu);
  if (unsettled.size > 0) {
    for (const name of unsettled) {
      if (!Game.rooms[name]?.controller?.my) unsettled.delete(name);
    }
  }
  const atOnce = plannedCount === 0 && !coldEmpire;
  const { known, sources } = hydrateWorld(worldCache);
  const { hunts, pending } =
    hubs.length > 0 ? readHunts(sources, hubs, atOnce, rooms) : { hunts: {} as Realm["hunts"], pending: false };
  const held = hubs.length > 0 ? heldRooms(hunts, hubs) : new Set<string>();
  shutRooms(hunts, held);
  setPerils(readPerils(held, rooms));

  const creepNames = Object.keys(Game.creeps);
  const allCreeps = new Array<Creep>(creepNames.length);
  const underway: Record<string, string> = {};
  const blocked = new Set<string>();
  for (const h of hubs) blocked.add(h.room);
  for (let i = 0; i < creepNames.length; i++) {
    const c = Game.creeps[creepNames[i]];
    allCreeps[i] = c;
    const mem = c.memory;
    const { look, job, opRoom } = mem;
    if (look && facts[look]?.scout !== c.name) facts[look] = { ...facts[look], scout: c.name, tried: Game.time };
    if (job) {
      if (job.startsWith("claim:") && opRoom) underway[job.slice(6)] = opRoom;
      else if (job.startsWith("build:")) {
        const bm = HOME_BUILD_RE.exec(job);
        if (bm) blocked.add(bm[1]);
      }
    }
  }

  const realm = readRealm(
    worldCache,
    rooms,
    hubs,
    hunts,
    atOnce,
    known,
    sources,
    owned.length,
    underway,
    blocked,
    allCreeps
  );
  realm.pending = realm.pending || pending;
  const minedBy = new Map<string, string[]>();
  if (hubs.length > 0) {
    for (const h of hubs) minedBy.set(h.room, []);
    for (const s of sources) {
      minedBy.get(realm.miningRoomOf[s.id])?.push(s.id);
    }
  }
  const creepsByHome = new Map<string, Creep[]>();
  if (creepNames.length > 0 && (owned.length > 0 || hubs.length > 0)) {
    const homeCtx = makeHomeContext(realm, known, worldCache, owned);
    for (let i = 0; i < creepNames.length; i++) {
      const c = allCreeps[i];
      const home = homeOf(c, creepNames[i], homeCtx);
      const crew = creepsByHome.get(home);
      if (crew) crew.push(c);
      else creepsByHome.set(home, [c]);
    }
  }
  pruneHomeCache(creepNames);

  const cores: [string, NonNullable<ObservedRoom["core"]>][] = [];
  for (const name of Object.keys(facts)) {
    const info = facts[name];
    if (info.core && (closedUntilOf(info) ?? 0) <= Game.time) cores.push([name, info.core]);
  }

  return {
    tick: Game.time,
    gameRooms: Game.rooms,
    gameCreeps: Game.creeps,
    memory: Memory,
    worldCache,
    rooms,
    hostiles,
    realm,
    creepsByHome,
    places: new Map(),
    atOnce,
    known,
    sources,
    owned,
    observerRooms,
    minedBy,
    cores,
    expired: expiredClaims(known),
    goals: new Map()
  };
}

/** Which owned room mines each source. A source in an owned room that has a spawn is that room's own.
 * A source in a room being settled is mined by the room settling it.
 * Any other source goes to the owned spawn with the cheapest walk to it (through room exits).
 * A source no owned spawn can walk to, or in a room another player holds, has no owner. Ties go to the lower room name. Every room reads
 * the same owned spawns and sources, so every room's graph reaches the same answer. */
function declinedByRoom(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [room, plan] of Object.entries(getOpsPlans())) {
    if (plan.declinedSources && plan.declinedSources.length > 0) {
      out.set(room, new Set(plan.declinedSources));
    }
  }
  return out;
}

function activeMinersBySource(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [room, { ops }] of Object.entries(getOpsPlans())) {
    for (const op of ops) {
      if (op.retiring) continue;
      const id =
        op.kind === "mine" || op.kind === "work"
          ? op.inputs.sourceNodeId
          : op.kind === "breach"
          ? op.inputs.nodeId
          : undefined;
      if (!id) continue;
      let rooms = out.get(id);
      if (!rooms) out.set(id, (rooms = new Set()));
      rooms.add(room);
    }
  }
  return out;
}

function miningOwners(
  sources: ObservedNode[],
  spawnsAt: Place[],
  offLimits: (s: ObservedNode) => boolean,
  atOnce: boolean
): { owners: Record<string, string>; pending: boolean } {
  const owners: Record<string, string> = {};
  let planned: Record<string, string> | undefined;
  let declined: Map<string, Set<string>> | undefined;
  let activeBySrc: Map<string, Set<string>> | undefined;
  for (const src of sources) {
    const own = spawnsAt.find(s => s.room === src.room);
    if (own) {
      owners[src.id] = own.room;
      continue;
    }
    if (offLimits(src)) continue;
    declined = declined ?? declinedByRoom();
    activeBySrc = activeBySrc ?? activeMinersBySource();
    const answer = nearestTo(src, spawnsAt, atOnce, declined, activeBySrc.get(src.id));
    const owner = answer === undefined ? (planned = planned ?? plannedMiners())[src.id] : answer;
    if (owner) owners[src.id] = owner;
  }
  return { owners, pending: planned !== undefined };
}

/** The room with the cheapest walk to a source, null when there is none, undefined when that is not known yet. */
function nearestTo(
  src: ObservedNode,
  spawnsAt: Place[],
  atOnce: boolean,
  declined: Map<string, Set<string>>,
  active?: Set<string>
): string | null | undefined {
  const range = reachOf(src.kind);
  const inReach = spawnsAt
    .filter(s => mayTradeConnect(s.room, src.room))
    .map(s => ({ s, least: leastPortalWalk(s, src, range) }))
    .sort((a, b) => a.least - b.least || (a.s.room < b.s.room ? -1 : a.s.room > b.s.room ? 1 : 0));
  const better = (cur: { room: string; d: number } | null, room: string, d: number): boolean =>
    !cur || d < cur.d || (d === cur.d && room < cur.room);
  let bestActive: { room: string; d: number } | null = null;
  let bestOpen: { room: string; d: number } | null = null;
  let bestAny: { room: string; d: number } | null = null;
  const hasActive = Boolean(active && active.size > 0);
  for (const { s, least } of inReach) {
    if (bestActive && least > bestActive.d) break;
    if (!hasActive && bestOpen && least > bestOpen.d) break;
    const answer = askPath(s, src, range, atOnce);
    if (!answer) return undefined;
    if (!answer.walk) continue;
    const d = answer.walk.dist;
    if (better(bestAny, s.room, d)) bestAny = { room: s.room, d };
    if (active?.has(s.room) && better(bestActive, s.room, d)) bestActive = { room: s.room, d };
    if (!declined.get(s.room)?.has(src.id) && better(bestOpen, s.room, d)) bestOpen = { room: s.room, d };
  }
  return (bestActive ?? bestOpen ?? bestAny)?.room ?? null;
}

/** By the plans that stand, which room mines each source. */
function plannedMiners(): Record<string, string> {
  const miners: Record<string, string> = {};
  for (const [room, { ops }] of Object.entries(getOpsPlans())) {
    for (const op of ops) {
      if (op.kind === "mine" || op.kind === "work") miners[op.inputs.sourceNodeId] = room;
      if (op.kind === "breach") miners[op.inputs.nodeId] = room;
    }
  }
  return miners;
}

const KEEPER = "Source Keeper";
/** The part of a tick's tiles for claims, and for scouts: the homes come first. */
const ASIDE = 0.2;
/** Free rooms worth telling another shard about. */
const LANDS_TOLD = 5;
/** Less than this in a whole room ends the scavenging there. */
const LEAST_SPOILS = 200;
/** Rooms from home a hunter may be sent. */
const HUNT_REACH = 2;

/** How near its lair a keeper looks for the source it will guard. */
const LAIR_REACH = 5;
/** How far from its source a keeper may die. */
const LOOT_REACH = 4;
/** Ticks before a keeper comes out that everyone but the hunter leaves: enough for a miner at half pace. */
const KEEPER_NOTICE = 12;
interface Hunt {
  walk: number;
  lap: number;
  /** Ticks to walk from each source to each other, by their ids. */
  hops: Record<string, Record<string, number>>;
  hunterDonor?: string;
}
const huntWalks: Kept<Hunt | null> = new Map();

/** The rooms of `shut` that a walk from there could meet. */
const shutNear = (from: Place, shut: string[]): string =>
  `${shut.filter(r => doorsNear(from.room) || roomsApart(from.room, r) <= MAX_ROOMS_APART + DETOUR).join()}|${
    doorsNear(from.room) ? doorKey() : ""
  }`;

/** Walks to and round `sources` in a keeper room, past the `shut` rooms. Null when there is no way. */
export const huntWalk = (from: Place, room: string, sources: ObservedNode[], shut: string[]): Hunt | null =>
  askHunt(from, room, sources, shut, true) as Hunt | null;

/** The same, undefined when it is not known yet. */
function askHunt(
  from: Place,
  room: string,
  sources: ObservedNode[],
  shut: string[],
  atOnce: boolean
): Hunt | null | undefined {
  const key = `${from.room}:${from.x},${from.y}>${room}|${sources.map(s => s.id).join()}`;
  const measure = (): Hunt | null => measureHunt(from, room, sources, shut);
  return measured(huntWalks, key, shutNear(from, shut), measure, atOnce)?.value;
}

function measureHunt(from: Place, room: string, sources: ObservedNode[], shut: string[]): Hunt | null {
  const inside: TerrainOf = name => (name === room ? openTerrainOf(name) : undefined);
  const ticks = (terrain: TerrainOf, start: Place, ends: ObservedNode[]): number[] => {
    if (ends.length === 0 || !roomsConnect(terrain, start.room, room)) return [];
    const flood = new Flood(terrain, start, [room]);
    return ends.map(s => flood.walk(s, 1)?.dist ?? Infinity);
  };
  const open: TerrainOf = name => (name !== room && shut.includes(name) ? undefined : openTerrainOf(name));
  const walk = Math.min(...ticks(open, from, sources));
  // The round stays in the room. No keeper room has more than three sources, so a lap is every pair of them, and a pair walks it twice.
  const hops: Hunt["hops"] = {};
  for (const s of sources) hops[s.id] = { [s.id]: 0 };
  let pairs = 0;
  sources.forEach((s, i) => {
    const others = sources.slice(i + 1);
    ticks(inside, s, others).forEach((d, j) => {
      hops[s.id][others[j].id] = hops[others[j].id][s.id] = d;
      pairs += d;
    });
  });
  const lap = pairs * (sources.length === 2 ? 2 : 1);
  return walk + lap < Infinity ? { walk, lap, hops } : null;
}

const closedNow = (): string[] => {
  const rooms = roomFacts();
  return Object.keys(rooms).filter(r => (closedUntilOf(rooms[r]) ?? 0) > Game.time);
};

/** Rooms a hunter does not cross on its way to another. */
const barredNow = (): string[] => {
  const rooms = roomFacts();
  return [...closedNow(), ...Object.keys(rooms).filter(r => rooms[r].guards)];
};

type Hunts = Record<string, Hunt & { home: string }>;

const ATTACK_BOOSTS: ("XUH2O" | "UH2O" | "UH")[] = ["XUH2O", "UH2O", "UH"];
const boostMineralPerPart = (): number => (typeof LAB_BOOST_MINERAL !== "undefined" ? LAB_BOOST_MINERAL : 30);
const boostEnergyPerPart = (): number => (typeof LAB_BOOST_ENERGY !== "undefined" ? LAB_BOOST_ENERGY : 20);

export interface HuntBoostNeed {
  room: string;
  options: { resource: "XUH2O" | "UH2O" | "UH"; amount: number }[];
}

function labHubStores(
  roomName: string,
  scans?: Map<string, RoomScan>
): {
  room: Room;
  terminal: StructureTerminal;
  storage?: StructureStorage;
  labs: StructureLab[];
} | null {
  const room = typeof Game !== "undefined" ? Game.rooms?.[roomName] : undefined;
  if (!room || room.energyCapacityAvailable <= 0) return null;
  const cached = scans?.get(roomName) ?? tickCache?.rooms.get(roomName);
  const scan = cached && cached.room === room ? cached : scanRoom(room, safeGetTerrain(roomName));
  const terminal = scan.terminal;
  const labs = scan.activeLabs;
  if (!terminal || labs.length < 3 || !scan.terrain) return null;
  const blocked = getRoomObstacles(scan).obstaclePositions;
  const free = (x: number, y: number): boolean =>
    scan.terrain!.get(x, y) !== TERRAIN_MASK_WALL && !blocked.has(x * 50 + y);
  const at = (s: Structure): { x: number; y: number } => ({ x: s.pos.x, y: s.pos.y });
  if (!findPosts(labs.map(at), at(terminal), free)) return null;
  return { room, terminal, storage: scan.storages[0], labs };
}

function hasLiveBoostedHunter(roomName: string, skRoom: string): boolean {
  if (typeof Game === "undefined" || !Game.creeps) return false;
  const job = `hunt:${skRoom}`;
  for (const name in Game.creeps) {
    const c = Game.creeps[name];
    if (c.spawning || (c.ticksToLive ?? 0) <= 0) continue;
    if (c.memory.opRoom !== roomName || c.memory.job !== job) continue;
    if (c.body.some(p => p.type === ATTACK && Boolean(p.boost))) return true;
  }
  return false;
}

function hunterDonorFor(
  hub: Place,
  skRoom: string,
  huntLairs: number,
  hubs: Place[],
  scans?: Map<string, RoomScan>
): string | null {
  const hubRoom = typeof Game !== "undefined" ? Game.rooms?.[hub.room] : undefined;
  if (!hubRoom || (hubRoom.controller?.level ?? 0) < 6) return null;
  if (typeof Game !== "undefined" && Game.creeps) {
    const job = `hunt:${skRoom}`;
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (!c.spawning && (c.ticksToLive ?? 0) <= 0) continue;
      if (c.memory.lendKind === "hunter" && c.memory.lendTo === hub.room && c.memory.job === job && c.memory.lendFrom) {
        return c.memory.lendFrom;
      }
    }
  }
  const hubDist = roomsApart(hub.room, skRoom);
  let bestDonor: string | null = null;
  let bestDist = Infinity;
  let bestCap = -1;
  for (const donor of hubs) {
    if (donor.room === hub.room) continue;
    const donorToHub = roomsApart(donor.room, hub.room);
    if (donorToHub > HUNT_REACH) continue;
    if (roomsApart(donor.room, skRoom) <= hubDist) continue;
    if (!hubHunterBody(donor.room, huntLairs, 0, scans, skRoom)) continue;
    const cap = Game.rooms?.[donor.room]?.energyCapacityAvailable ?? 0;
    if (
      donorToHub < bestDist ||
      (donorToHub === bestDist && (cap > bestCap || (cap === bestCap && donor.room < (bestDonor ?? ""))))
    ) {
      bestDonor = donor.room;
      bestDist = donorToHub;
      bestCap = cap;
    }
  }
  return bestDonor;
}

function hubHunterBody(roomName: string, sources: number, lap: number, scans?: Map<string, RoomScan>, skRoom?: string) {
  const room = typeof Game !== "undefined" ? Game.rooms?.[roomName] : undefined;
  if (!room || room.energyCapacityAvailable <= 0) return null;
  const plain = hunterBody(room.energyCapacityAvailable, sources, lap);
  if (plain) return plain;
  if (skRoom && hasLiveBoostedHunter(roomName, skRoom)) {
    for (const attack of ATTACK_BOOSTS) {
      const cand = hunterBody(room.energyCapacityAvailable, sources, lap, { attack });
      if (cand) return cand;
    }
  }
  const hub = labHubStores(roomName, scans);
  if (!hub) return null;
  const minPerPart = boostMineralPerPart();
  const enPerPart = boostEnergyPerPart();
  const energy =
    (hub.terminal.store[RESOURCE_ENERGY] ?? 0) +
    (hub.storage?.store[RESOURCE_ENERGY] ?? 0) +
    hub.labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
  for (const attack of ATTACK_BOOSTS) {
    const cand = hunterBody(hub.room.energyCapacityAvailable, sources, lap, { attack });
    if (!cand || !cand.attack) continue;
    const stock =
      (hub.terminal.store[attack] ?? 0) +
      (hub.storage?.store[attack] ?? 0) +
      hub.labs.reduce((sum, l) => sum + (l.store[attack] ?? 0), 0);
    if (stock >= cand.attack * minPerPart && energy >= cand.attack * enPerPart) return cand;
  }
  return null;
}

const roomManhattan = (a: string, b: string): number => {
  const p = roomXY(a);
  const q = roomXY(b);
  return Math.abs(p.rx - q.rx) + Math.abs(p.ry - q.ry);
};

export function huntBoostNeeds(roomName: string, scans?: Map<string, RoomScan>): HuntBoostNeed[] {
  if (typeof Game === "undefined" || typeof Memory === "undefined" || !Memory.opsRooms) return [];
  const hub = labHubStores(roomName, scans);
  if (!hub) return [];
  const minPerPart = boostMineralPerPart();
  const enPerPart = boostEnergyPerPart();
  const boostMin = Math.max(300, minPerPart);
  const energy =
    (hub.terminal.store[RESOURCE_ENERGY] ?? 0) +
    (hub.storage?.store[RESOURCE_ENERGY] ?? 0) +
    hub.labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
  const world = Memory.opsWorld;
  const rooms = Memory.opsRooms;
  const ownedLabRooms = Object.keys(Game.rooms).filter(
    r => r !== roomName && Game.rooms[r]?.controller?.my && Boolean(labHubStores(r, scans))
  );
  const out: HuntBoostNeed[] = [];
  for (const skRoom of Object.keys(rooms)) {
    if (!rooms[skRoom].guards || (closedUntilOf(rooms[skRoom]) ?? 0) > Game.time) continue;
    const dist = roomsApart(roomName, skRoom);
    if (dist > HUNT_REACH) continue;
    const manhattan = roomManhattan(roomName, skRoom);
    if (
      manhattan > 1 &&
      ownedLabRooms.some(other => {
        const od = roomsApart(other, skRoom);
        return od < dist || (dist === 1 && od === 1 && roomManhattan(other, skRoom) === 1);
      })
    ) {
      continue;
    }
    const sourceCount = world ? Object.values(world).filter(o => o.kind === "source" && o.room === skRoom).length : 0;
    if (sourceCount <= 0) continue;
    if (hunterBody(hub.room.energyCapacityAvailable, sourceCount, 0)) continue;
    const options: { resource: "XUH2O" | "UH2O" | "UH"; amount: number }[] = [];
    for (const attack of ATTACK_BOOSTS) {
      const cand = hunterBody(hub.room.energyCapacityAvailable, sourceCount, 0, { attack });
      if (!cand || !cand.attack) continue;
      if (energy < cand.attack * enPerPart) continue;
      options.push({ resource: attack, amount: Math.max(boostMin, cand.attack * minPerPart * 2) });
    }
    if (options.length > 0) out.push({ room: skRoom, options });
  }
  return out;
}

/** The keeper rooms to hunt in. While walks are not known yet, those hunted in now. */
function readHunts(
  sources: ObservedNode[],
  hubs: Place[],
  atOnce: boolean,
  scans?: Map<string, RoomScan>
): { hunts: Hunts; pending: boolean } {
  const shut = barredNow();
  const hunted = new Set<string>();
  for (const h of hubs) {
    const ops = getOpsPlans()[h.room]?.ops;
    if (!ops) continue;
    for (const op of ops) {
      if (op.kind === "hunt") hunted.add(op.inputs.room);
    }
  }
  if (typeof Game !== "undefined" && Game.creeps) {
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (c.spawning || (c.ticksToLive ?? 0) <= 0) continue;
      if (c.memory.lendKind !== "hunter" || !c.memory.lendBoosted) continue;
      const job = c.memory.job;
      if (job && job.startsWith("hunt:")) hunted.add(job.slice(5));
    }
  }
  const { nearest, pending } = nearestHunts(sources, hubs, shut, room => atOnce || hunted.has(room), scans);
  const hunts = pending
    ? undefined
    : keeperRoomsKept(nearest, sources, hubs, shut, roomFacts(), heldRooms(nearest, hubs), atOnce, scans);
  if (hunts) return { hunts, pending: false };
  const held: Hunts = {};
  for (const room of Object.keys(nearest)) if (hunted.has(room)) held[room] = nearest[room];
  return { hunts: held, pending: true };
}

/** Each keeper room within reach by the owned room nearest to it that can buy its hunter. */
function nearestHunts(
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[],
  atOnce: (room: string) => boolean,
  scans?: Map<string, RoomScan>
): { nearest: Hunts; pending: boolean } {
  const nearest: Hunts = {};
  let pending = false;
  const rooms = roomFacts();
  for (const room of Object.keys(rooms)) {
    if (!rooms[room].guards || (closedUntilOf(rooms[room]) ?? 0) > Game.time) continue;
    const inReach = hubs.filter(hub => roomsApart(hub.room, room) <= HUNT_REACH);
    if (inReach.length === 0) continue;
    const here = sources.filter(s => s.room === room);
    let targets = here;
    let huntLairs = here.length;
    if (here.length === 0) {
      const minInfo = rooms[room].mineral;
      const scan = scans?.get(room);
      const hasActiveMin =
        Boolean(minInfo) &&
        (!scan ||
          (scan.extractors.length > 0 &&
            scan.minerals.some(
              m => m.mineralAmount > 0 && scan.extractors.some(e => e.pos.x === m.pos.x && e.pos.y === m.pos.y)
            )));
      if (!hasActiveMin || !minInfo) continue;
      targets = [{ id: `min:${room}`, kind: "source", room, x: minInfo.x, y: minInfo.y, spots: 1 }];
      huntLairs = 1;
    }
    const orthoLabClaim = inReach.some(
      h =>
        roomManhattan(h.room, room) === 1 &&
        (Boolean(hubHunterBody(h.room, huntLairs, 0, scans, room)) ||
          Boolean(hunterDonorFor(h, room, huntLairs, hubs, scans)) ||
          huntBoostNeeds(h.room, scans).some(n => n.room === room))
    );
    const adjacentLabClaim = inReach.some(
      h =>
        roomsApart(h.room, room) === 1 &&
        (Boolean(hubHunterBody(h.room, huntLairs, 0, scans, room)) ||
          Boolean(hunterDonorFor(h, room, huntLairs, hubs, scans)) ||
          huntBoostNeeds(h.room, scans).some(n => n.room === room))
    );
    for (const hub of inReach) {
      const dist = roomsApart(hub.room, room);
      const manhattan = roomManhattan(hub.room, room);
      if (dist > 1 && adjacentLabClaim) continue;
      if (manhattan > 1 && orthoLabClaim) continue;
      const ownHunter = Boolean(hubHunterBody(hub.room, huntLairs, 0, scans, room));
      const donor = ownHunter ? null : hunterDonorFor(hub, room, huntLairs, hubs, scans);
      if (!ownHunter && !donor) continue;
      const hunt = askHunt(hub, room, targets, shut, atOnce(room));
      if (hunt === undefined) pending = true;
      else if (hunt && (!nearest[room] || hunt.walk < nearest[room].walk)) {
        nearest[room] = { ...hunt, home: hub.room, ...(donor ? { hunterDonor: donor } : {}) };
      }
    }
  }
  return { nearest, pending };
}

const CENTRE_SOURCES = 3;
const CENTRE_ENTRY_OFFSET = 25;
const RICH_MINER_ET = 950 / CREEP_LIFE;
const HAUL_COST_PER_ET_TILE = (2 * 100) / (CREEP_LIFE * CARRY_CAP);

const richSourceNetEt = (dist: number, guarded: boolean): number => {
  const gross = KEEPER_SOURCE_RATE + (guarded ? KEEPER_LOOT / SOURCE_REGEN_TICKS : 0);
  return Math.max(0, gross * (1 - dist * HAUL_COST_PER_ET_TILE) - RICH_MINER_ET - dist * ROAD_UPKEEP_ET_PER_TILE);
};

const sectorCentre = (room: string): string | undefined => {
  if (!inKeeperRing(room)) return undefined;
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  if (!m) return undefined;
  const x = Number(m[2]);
  const y = Number(m[4]);
  return `${m[1]}${x - (x % 10) + 5}${m[3]}${y - (y % 10) + 5}`;
};

const isCentreOpen = (room: string, rooms: Record<string, ObservedRoom>): boolean =>
  (closedUntilOf(rooms[room]) ?? 0) <= Game.time;

export interface KeeperScore {
  room: string;
  home: string;
  walk: number;
  ownEt: number;
  centreEt: number;
  totalEt: number;
  centre?: string;
}

interface KeeperDists {
  own: number[];
  centres: Record<string, number[]>;
}
const keeperDists: Kept<KeeperDists> = new Map();

function measureKeeperDists(
  from: Place,
  room: string,
  here: ObservedNode[],
  sources: ObservedNode[],
  shut: string[],
  rooms: Record<string, ObservedRoom>,
  atOnce: boolean
): KeeperDists | undefined {
  const centreExits = exitsOf(room)
    .filter(c => inKeeperCentre(c) && isCentreOpen(c, rooms))
    .sort();
  const hereSig = here.map(s => `${s.id}@${s.x},${s.y}`).join(";");
  const centreSig = centreExits
    .map(c =>
      rooms[c]?.seen
        ? `${c}:${sources
            .filter(s => s.room === c)
            .map(s => `${s.id}@${s.x},${s.y}`)
            .join(",")}`
        : `${c}:?`
    )
    .join(";");
  const key = `${from.room}:${from.x},${from.y}|${room}`;
  const now = `${shutNear(from, shut)}|${hereSig}|${centreSig}`;
  const measure = (): KeeperDists => walkKeeperRoom(from, room, here, sources, shut, rooms, centreExits);
  return measured(keeperDists, key, now, measure, atOnce)?.value;
}

function walkKeeperRoom(
  from: Place,
  room: string,
  here: ObservedNode[],
  sources: ObservedNode[],
  shut: string[],
  rooms: Record<string, ObservedRoom>,
  centreExits: string[]
): KeeperDists {
  const open: TerrainOf = name => (name !== room && shut.includes(name) ? undefined : openTerrainOf(name));
  const openShut: TerrainOf = name => (shut.includes(name) ? undefined : openTerrainOf(name));
  const flood = new Flood(open, from, [room]);
  const own = here.map(s => flood.walk(s, 1)?.dist ?? Infinity);
  const centres: Record<string, number[]> = {};
  for (const c of centreExits) {
    if (roomsConnect(openShut, from.room, c) || !roomsConnect(open, from.room, c)) continue;
    if (rooms[c]?.seen) {
      const dists = sources
        .filter(s => s.room === c)
        .map(s => flood.walk(s, 1)?.dist ?? Infinity)
        .filter(Number.isFinite);
      if (dists.length > 0) centres[c] = dists;
    } else {
      const entry = flood.walk({ room: c, x: 25, y: 25 }, 23)?.dist;
      if (entry !== undefined) {
        centres[c] = Array.from({ length: CENTRE_SOURCES }, () => entry + CENTRE_ENTRY_OFFSET);
      }
    }
  }
  return { own, centres };
}

const compareKeeperScore = (a: KeeperScore, b: KeeperScore): number =>
  b.totalEt - a.totalEt || b.ownEt - a.ownEt || a.walk - b.walk || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0);

function rankKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[],
  rooms: Record<string, ObservedRoom>,
  held: Set<string>,
  atOnce: boolean,
  scans?: Map<string, RoomScan>
): { scores: Record<string, KeeperScore>; groupOf: Record<string, string> } | undefined {
  const hubByRoom = new Map(hubs.map(h => [h.room, h]));
  const otherReachable = new Map<string, Set<string>>();
  for (const other of held) {
    const otherHome = hunts[other]?.home;
    if (!otherHome) continue;
    const otherOpen: TerrainOf = name => (name !== other && shut.includes(name) ? undefined : openTerrainOf(name));
    for (const exit of exitsOf(other)) {
      if (!inKeeperCentre(exit) || !isCentreOpen(exit, rooms) || !roomsConnect(otherOpen, otherHome, exit)) continue;
      for (const home of new Set(Object.values(hunts).map(h => h.home))) {
        if (home === otherHome) continue;
        let set = otherReachable.get(home);
        if (!set) {
          set = new Set();
          otherReachable.set(home, set);
        }
        set.add(exit);
      }
    }
  }
  const list: KeeperScore[] = [];
  const groupOf: Record<string, string> = {};
  for (const [room, hunt] of Object.entries(hunts)) {
    const hub = hubByRoom.get(hunt.home) ?? { room: hunt.home, x: 25, y: 25 };
    const here = sources.filter(s => s.room === room);
    const dists = measureKeeperDists(hub, room, here, sources, shut, rooms, atOnce);
    if (!dists) return undefined;
    const rawOwnEt = dists.own.reduce((sum, d) => (Number.isFinite(d) ? sum + richSourceNetEt(d, true) : sum), 0);
    const body = hubHunterBody(hunt.hunterDonor ?? hunt.home, here.length, hunt.lap, scans);
    const hunterEt = body ? (body.move * 50 + body.attack * 80 + body.heal * 250) / CREEP_LIFE : 0;
    const ownEt = Math.max(0, rawOwnEt - hunterEt);
    const blockedCentres = otherReachable.get(hunt.home);
    let bestCentre: string | undefined;
    let bestCentreEt = 0;
    for (const [centre, cDists] of Object.entries(dists.centres)) {
      if (blockedCentres?.has(centre)) continue;
      const cEt = cDists.reduce((sum, d) => sum + richSourceNetEt(d, false), 0);
      if (cEt > bestCentreEt || (cEt === bestCentreEt && cEt > 0 && centre < (bestCentre ?? ""))) {
        bestCentre = centre;
        bestCentreEt = cEt;
      }
    }
    groupOf[room] = bestCentre ?? sectorCentre(room) ?? room;
    list.push({
      room,
      home: hunt.home,
      walk: hunt.walk,
      ownEt,
      centreEt: bestCentreEt,
      totalEt: ownEt + bestCentreEt,
      ...(bestCentre ? { centre: bestCentre } : {})
    });
  }
  list.sort(compareKeeperScore);
  const claimed = new Set<string>();
  const scores: Record<string, KeeperScore> = {};
  for (const score of list) {
    if (score.centre && claimed.has(score.centre)) {
      scores[score.room] = {
        room: score.room,
        home: score.home,
        walk: score.walk,
        ownEt: score.ownEt,
        centreEt: 0,
        totalEt: score.ownEt
      };
    } else {
      if (score.centre) claimed.add(score.centre);
      scores[score.room] = score;
    }
  }
  return { scores, groupOf };
}

export function scoreKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[] = barredNow(),
  rooms: Record<string, ObservedRoom> = roomFacts(),
  held: Set<string> = new Set()
): Record<string, KeeperScore> {
  return rankKeeperRooms(hunts, sources, hubs, shut, rooms, held, true)!.scores;
}

export function pickKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[] = barredNow(),
  rooms: Record<string, ObservedRoom> = roomFacts(),
  held: Set<string> = new Set()
): Hunts {
  return keeperRoomsKept(hunts, sources, hubs, shut, rooms, held, true)!;
}

function keeperRoomsKept(
  hunts: Hunts,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[],
  rooms: Record<string, ObservedRoom>,
  held: Set<string>,
  atOnce: boolean,
  scans?: Map<string, RoomScan>
): Hunts | undefined {
  const byHome = new Map<string, string[]>();
  for (const [room, hunt] of Object.entries(hunts)) {
    const list = byHome.get(hunt.home);
    if (list) list.push(room);
    else byHome.set(hunt.home, [room]);
  }
  let hasMulti = false;
  for (const list of byHome.values()) {
    if (list.length > 1) {
      hasMulti = true;
      break;
    }
  }
  if (!hasMulti) return hunts;
  const ranking = rankKeeperRooms(hunts, sources, hubs, shut, rooms, held, atOnce, scans);
  if (!ranking) return undefined;
  const { scores, groupOf } = ranking;
  const kept: Record<string, Hunt & { home: string }> = {};
  for (const list of byHome.values()) {
    if (list.length <= 1) {
      kept[list[0]] = hunts[list[0]];
      continue;
    }
    const groups = new Map<string, string[]>();
    for (const room of list) {
      const key = groupOf[room] ?? room;
      const group = groups.get(key);
      if (group) group.push(room);
      else groups.set(key, [room]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => compareKeeperScore(scores[a], scores[b]));
      if (group.length > 1 && scores[group[0]].centreEt > 0) kept[group[0]] = hunts[group[0]];
      else for (const room of group) kept[room] = hunts[room];
    }
  }
  return kept;
}

const mineralLapCache = new Map<string, number | undefined>();

function mineralLapOf(room: string, stops: Place[]): number | undefined {
  const n = stops.length;
  if (n <= 1) return 0;
  let key = room;
  for (const p of stops) key += `|${p.x},${p.y}`;
  if (mineralLapCache.has(key)) return mineralLapCache.get(key);
  if (mineralLapCache.size >= 256) mineralLapCache.clear();
  const terrain = openTerrainOf(room);
  if (!terrain) {
    mineralLapCache.set(key, undefined);
    return undefined;
  }
  const inside: TerrainOf = name => (name === room ? terrain : undefined);
  const d: number[][] = [];
  for (let i = 0; i < n; i++) d.push(new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const flood = new Flood(inside, stops[i], [room]);
    for (let j = i + 1; j < n; j++) {
      const dist = flood.walk(stops[j], 1)?.dist ?? Infinity;
      if (!Number.isFinite(dist)) {
        mineralLapCache.set(key, undefined);
        return undefined;
      }
      d[i][j] = d[j][i] = dist;
    }
  }
  let lap: number;
  if (n === 2) {
    lap = d[0][1] * 2;
  } else if (n === 3) {
    lap = d[0][1] + d[1][2] + d[2][0];
  } else if (n === 4) {
    lap = Math.max(
      d[0][1] + d[1][2] + d[2][3] + d[3][0],
      d[0][1] + d[1][3] + d[3][2] + d[2][0],
      d[0][2] + d[2][1] + d[1][3] + d[3][0]
    );
  } else {
    const used = new Array<boolean>(n).fill(false);
    let cur = 0;
    used[0] = true;
    lap = 0;
    for (let step = 1; step < n; step++) {
      let best = -1;
      let bestD = Infinity;
      for (let j = 0; j < n; j++) {
        if (!used[j] && d[cur][j] < bestD) {
          bestD = d[cur][j];
          best = j;
        }
      }
      if (best === -1) break;
      used[best] = true;
      lap += bestD;
      cur = best;
    }
    lap += d[cur][0];
  }
  mineralLapCache.set(key, lap);
  return lap;
}

function denOf({ walk, lap, hops, hunterDonor }: Hunt, sources: ObservedNode[], scan: RoomScan | undefined): Den {
  const guarded = (lair: Structure): ObservedNode | undefined =>
    sources.find(s => Math.max(Math.abs(s.x - lair.pos.x), Math.abs(s.y - lair.pos.y)) <= LAIR_REACH);
  const allLairs = (scan?.allStructures ?? []).filter(
    (s): s is StructureKeeperLair => s.structureType === STRUCTURE_KEEPER_LAIR
  );
  const lairs = allLairs.filter(s => Boolean(guarded(s)));
  const activeMinerals = (scan?.minerals ?? []).filter(m => m.mineralAmount > 0);
  const mineralLairs = allLairs.filter(
    s =>
      !guarded(s) &&
      activeMinerals.some(m => Math.max(Math.abs(m.pos.x - s.pos.x), Math.abs(m.pos.y - s.pos.y)) <= LAIR_REACH)
  );
  const ends = lairs.map(l => guarded(l)!.id);
  const keepers = scan?.room.find(FIND_HOSTILE_CREEPS).filter(c => c.owner.username === KEEPER) ?? [];
  let mineralLap: number | undefined;
  if (mineralLairs.length > 0 && scan) {
    const room = scan.room.name;
    const stops: Place[] = [];
    for (const s of sources) stops.push({ room, x: s.x, y: s.y });
    for (const ml of mineralLairs) {
      const m = activeMinerals.find(
        cand => Math.max(Math.abs(cand.pos.x - ml.pos.x), Math.abs(cand.pos.y - ml.pos.y)) <= LAIR_REACH
      );
      if (m) stops.push({ room, x: m.pos.x, y: m.pos.y });
    }
    mineralLap = mineralLapOf(room, stops);
  }
  return {
    walk,
    lap,
    hops: ends.map(a => ends.map(b => hops[a][b])),
    sources: sources.length,
    lairs,
    ...(mineralLairs.length > 0 ? { mineralLairs } : {}),
    ...(mineralLap !== undefined ? { mineralLap } : {}),
    keepers,
    ...(hunterDonor ? { hunterDonor } : {})
  };
}

/** In each hunted room, a keeper's reach all the way from its lair to what it guards: while it is out, and from shortly before. */
function readPerils(held: Set<string>, rooms: Map<string, RoomScan>): Parameters<typeof setPerils>[0] {
  const perils: Parameters<typeof setPerils>[0] = new Map();
  for (const name of held) {
    const scan = rooms.get(name);
    const terrain = openTerrainOf(name);
    if (!scan || !terrain) continue;
    const prizes = [...scan.sources, ...scan.room.find(FIND_MINERALS)].map(p => p.pos);
    const keepers = scan.room.find(FIND_HOSTILE_CREEPS).filter(c => c.owner.username === KEEPER);
    const from = keepers.map(k => k.pos);
    for (const s of scan.allStructures) {
      if (s.structureType !== STRUCTURE_KEEPER_LAIR) continue;
      const out = keepers.some(k => k.name === `Keeper${s.id}`);
      if (!out && ((s as StructureKeeperLair).ticksToSpawn ?? Infinity) > KEEPER_NOTICE) continue;
      const guarded = (p: RoomPosition): boolean =>
        Math.max(Math.abs(p.x - s.pos.x), Math.abs(p.y - s.pos.y)) <= LAIR_REACH;
      from.push(s.pos, ...prizes.filter(guarded));
    }
    const tiles = new Set<number>();
    for (const { x, y } of from) {
      for (let tx = Math.max(0, x - KEEPER_REACH); tx <= Math.min(49, x + KEEPER_REACH); tx++) {
        for (let ty = Math.max(0, y - KEEPER_REACH); ty <= Math.min(49, y + KEEPER_REACH); ty++) {
          if (terrain(tx, ty) !== TERRAIN_MASK_WALL) tiles.add(tx * 50 + ty);
        }
      }
    }
    perils.set(name, { from, tiles });
  }
  return perils;
}

function raidOn(room: string): Raid | undefined {
  const raid = roomFacts()[room]?.raid;
  return raid && raid.until > Game.time ? raid : undefined;
}

const playerRaidNear = (room: string): boolean => exitsOf(room).some(n => raidOn(n)?.npc === false);

const isBarred = (o: ObservedNode): boolean => Boolean(o.sealed && !o.wall);

/** A free room worth sending a claimer to, once any wall round its controller is broken. */
const canClaim = (o: ObservedNode): boolean =>
  !o.taken && !o.owned && !isBarred(o) && !raidOn(o.room) && !playerRaidNear(o.room);

const canClearCore = (
  o: ObservedNode,
  liveCtrl: StructureController | undefined | null,
  me: string | undefined
): boolean => {
  if (o.owned || isBarred(o) || raidOn(o.room) || playerRaidNear(o.room)) return false;
  if (liveCtrl) {
    if (liveCtrl.owner && !liveCtrl.my) return false;
    if (liveCtrl.reservation && liveCtrl.reservation.username !== me && liveCtrl.reservation.username !== INVADER) {
      return false;
    }
  } else if (o.taken && o.takenUntil === undefined) {
    return false;
  }
  return true;
};

/** Invaders hold it with no core left to renew their reservation, so every CLAIM there brings its end nearer. */
const canWearDown = (
  o: ObservedNode,
  liveCtrl: StructureController | undefined | null,
  me: string | undefined
): boolean => {
  const info = roomFacts()[o.room];
  const core = info?.core;
  const closedUntil = closedUntilOf(info) ?? 0;
  const held = (o.takenUntil ?? 0) - Game.time;
  return (
    Boolean(o.taken && o.invaders) &&
    held > 0 &&
    held <= RESERVE_MAX &&
    !core &&
    closedUntil <= Game.time &&
    !o.sealed &&
    canClearCore(o, liveCtrl, me)
  );
};

const canClearHeldCore = (
  o: ObservedNode,
  liveCtrl: StructureController | undefined | null,
  me: string | undefined
): boolean => {
  const info = roomFacts()[o.room];
  const core = info?.core;
  const closedUntil = closedUntilOf(info) ?? 0;
  const held = o.takenUntil !== undefined ? o.takenUntil - Game.time : undefined;
  if (!core || closedUntil > Game.time || o.sealed || isGuarded(o.room)) return false;
  if (o.taken && !o.invaders) return false;
  if (o.taken && held !== undefined && held > RESERVE_MAX) return false;
  return canClearCore(o, liveCtrl, me);
};

/** By the room that would mine them. */
function heldRemotesOf(
  controllers: ObservedNode[],
  sources: ObservedNode[],
  hubs: Place[],
  atOnce: boolean
): Record<string, HeldRemote[]> {
  const held: Record<string, HeldRemote[]> = {};
  if (controllers.length === 0) return held;
  const { owners } = miningOwners(
    sources.filter(s => controllers.some(c => c.id === s.controllerNodeId)),
    hubs,
    () => false,
    atOnce
  );
  for (const { id, room } of controllers) {
    for (const s of sources) {
      const home = s.controllerNodeId === id ? owners[s.id] : undefined;
      if (!home) continue;
      const list = held[home] ?? (held[home] = []);
      const known = list.find(h => h.controllerNodeId === id);
      if (known) known.sourceNodeIds.push(s.id);
      else list.push({ room, controllerNodeId: id, sourceNodeIds: [s.id] });
    }
  }
  return held;
}

function dangerIn(room: string): number {
  const { foeAt } = roomFacts()[room] ?? {};
  return foeAt === undefined ? 0 : dangerAfter(Game.time - foeAt);
}

function hasUsableEnergy(scan: RoomScan, creeps: Creep[]): boolean {
  if (scan.dropped.length > 0 || storedEnergyOf(scan) > 0) return true;
  return creeps.some(
    c => typeof c.store?.getUsedCapacity === "function" && c.store.getUsedCapacity(RESOURCE_ENERGY) > 0
  );
}

function hasLocalRebuild(room: Room, scan: RoomScan, cache: TickWorldCache): boolean {
  if (
    typeof FIND_MY_CONSTRUCTION_SITES !== "undefined" &&
    getRoomSites(scan).some(s => s.structureType === STRUCTURE_SPAWN && s.progress > 0)
  ) {
    return true;
  }
  if (typeof FIND_MY_CREEPS === "undefined" || typeof WORK === "undefined") return false;
  const pioneers = room
    .find(FIND_MY_CREEPS)
    .filter(c => typeof c.getActiveBodyparts === "function" && c.getActiveBodyparts(WORK) > 0);
  if (pioneers.length === 0) return false;
  if (cache.sources.some(s => s.room === room.name && s.spots > 0)) return true;
  return hasUsableEnergy(scan, pioneers);
}

function sponsoredByPlans(cache: TickWorldCache): Set<string> {
  const hubSet = new Set(cache.realm.hubs.map(h => h.room));
  const sponsored = new Set<string>();
  const unsealedRooms = new Set(cache.sources.filter(s => s.spots > 0 && !s.sealed).map(s => s.room));
  for (const [home, col] of Object.entries(cache.realm.colonies)) {
    if (hubSet.has(home) && unsealedRooms.has(col.room) && trailConnects(home, col.room)) sponsored.add(col.room);
  }
  for (const [home, claims] of Object.entries(cache.realm.claimMine ?? {})) {
    if (!hubSet.has(home)) continue;
    for (const claim of claims) {
      if (trailConnects(home, claim.room)) sponsored.add(claim.room);
    }
  }
  const ctrlRoom = new Map<string, string>();
  const srcRoom = new Map<string, string>();
  for (const o of cache.known) {
    if (o.kind === "controller") ctrlRoom.set(o.id, o.room);
    else if (o.kind === "source") srcRoom.set(o.id, o.room);
  }
  for (const s of cache.sources) {
    if (!srcRoom.has(s.id)) srcRoom.set(s.id, s.room);
  }
  for (const [home, plan] of Object.entries(getOpsPlans())) {
    if (!hubSet.has(home)) continue;
    if (plan.colony && unsealedRooms.has(plan.colony) && trailConnects(home, plan.colony)) sponsored.add(plan.colony);
    for (const op of plan.ops ?? []) {
      if (op.retiring) continue;
      const target =
        op.kind === "build" && op.inputs.site.structureType === STRUCTURE_SPAWN
          ? op.inputs.site.room
          : op.kind === "claim" || op.kind === "work"
          ? ctrlRoom.get(op.inputs.controllerNodeId)
          : op.kind === "mine"
          ? srcRoom.get(op.inputs.sourceNodeId)
          : op.kind === "haul" || op.kind === "roadHaul"
          ? srcRoom.get(op.inputs.supply.at)
          : undefined;
      if (target && trailConnects(home, target)) sponsored.add(target);
    }
  }
  return sponsored;
}

/** Our rooms not worth holding: no spawn, no storage, and another player's fighters inside. */
export function lostRooms(): StructureController[] {
  const owned = Object.values(Game.rooms).filter(r => r.controller?.my);
  const spawnless = owned.filter(r => r.find(FIND_MY_SPAWNS).length === 0);
  if (spawnless.length === 0) return [];
  const cache = worldNow();
  const lost = new Set<Room>();
  for (const r of spawnless) {
    if (!r.storage && raidOn(r.name)?.npc === false) lost.add(r);
  }
  const gclLevel = Game.gcl?.level ?? 0;
  if (owned.length >= 2 && gclLevel > 0 && owned.length + roomsElsewhere() >= gclLevel) {
    const sponsored = sponsoredByPlans(cache);
    const baseRoom = cache.realm.hubs.length === 0 ? readBase()?.controller.room : undefined;
    let remaining = owned.length - lost.size;
    for (const r of spawnless) {
      if (lost.has(r) || remaining <= 1) continue;
      if (r.name === baseRoom || sponsored.has(r.name)) continue;
      const scan = cache.rooms.get(r.name);
      if (scan && hasLocalRebuild(r, scan, cache)) continue;
      lost.add(r);
      remaining--;
    }
  }
  return [...lost].map(r => r.controller as StructureController);
}

const isPlayer = (c: Creep): boolean => c.owner.username !== KEEPER && c.owner.username !== INVADER;
const canHurt = (c: Creep): boolean => [ATTACK, RANGED_ATTACK].some(p => c.getActiveBodyparts(p) > 0);

/** Other players are neutral until one has hurt us (owner 2026-12-28), so their creeps are hostile only from then on. */
function hostilesIn(room: Room): Creep[] {
  return room
    .find(FIND_HOSTILE_CREEPS)
    .filter(c => (isPlayer(c) ? Memory.opsFoes?.[c.owner.username] !== undefined : c.owner.username !== KEEPER));
}

/** A room with another player's creeps in it, as last seen. In a room of their own they only defend themselves. */
interface Visit {
  /** Player by creep id. */
  players: Record<string, string>;
  /** The players who alone could have killed a creep of ours there. */
  suspects: string[];
  /** Our creeps there that had more than a tick to live. */
  crew: string[];
}
let visits: Record<string, Visit> = {};

function visitTo(room: Room): Visit | undefined {
  if (room.controller?.owner && !room.controller.my) return undefined;
  const others = room.find(FIND_HOSTILE_CREEPS);
  const players = others.filter(isPlayer);
  if (players.length === 0) return undefined;
  const npcToo = others.some(c => !isPlayer(c) && canHurt(c));
  const byId: Record<string, string> = {};
  for (const c of players) byId[c.id] = c.owner.username;
  return {
    players: byId,
    suspects: npcToo ? [] : players.filter(canHurt).map(c => c.owner.username),
    crew: room
      .find(FIND_MY_CREEPS)
      .filter(c => (c.ticksToLive ?? CREEP_LIFE_TIME) > 1)
      .map(c => c.name)
  };
}

function hurtUs(room: Room, event: EventItem): boolean {
  if (event.event === EVENT_ATTACK_CONTROLLER) {
    const { controller } = room;
    return Boolean(controller?.my) || (controller?.reservation?.username ?? "") === myName();
  }
  if (event.event !== EVENT_ATTACK || event.data.attackType === EVENT_ATTACK_TYPE_HIT_BACK) return false;
  const { targetId } = event.data;
  const target = Game.getObjectById(targetId as Id<Creep | AnyOwnedStructure>);
  if (target) return Boolean(target.my);
  return room.find(FIND_TOMBSTONES).some(t => t.creep.id === targetId && t.creep.owner.username === myName());
}

/** Who hurt us last tick: from the room's event log, or, where our last creep died, from who stood there with it. */
function noteFoes(): void {
  const before = visits;
  visits = {};
  for (const room of Object.values(Game.rooms)) {
    const visit = visitTo(room);
    if (visit) visits[room.name] = visit;
  }
  const guilty: string[] = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(visits)])) {
    const room = Game.rooms[name];
    if (!room) {
      if (before[name].crew.some(c => !Game.creeps[c])) guilty.push(...before[name].suspects);
      continue;
    }
    const players = { ...before[name]?.players, ...visits[name]?.players };
    for (const event of room.getEventLog()) {
      const player = players[event.objectId];
      if (player && hurtUs(room, event)) guilty.push(player);
    }
  }
  for (const player of guilty) (Memory.opsFoes ?? (Memory.opsFoes = {}))[player] = Game.time;
}

const boostOf = (p: BodyPartDefinition): Record<string, number> =>
  p.boost && typeof BOOSTS !== "undefined"
    ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[p.type]?.[p.boost] ?? {}
    : {};

const effectiveHits = (c: Creep): number =>
  c.body?.length
    ? c.body.reduce((n, p) => n + (p.hits > 0 ? p.hits / (p.type === TOUGH ? boostOf(p).damage ?? 1 : 1) : 0), 0)
    : c.hits;

const boostedPower = (c: Creep, part: BodyPartConstant, base: number, key: string): number =>
  c.body?.length
    ? c.body.reduce((n, p) => n + (p.type === part && p.hits > 0 ? base * (boostOf(p)[key] ?? 1) : 0), 0)
    : c.getActiveBodyparts(part) * base;

export function readRaid(hostiles: Creep[]): Raid | undefined {
  const armed = hostiles.filter(c => [ATTACK, RANGED_ATTACK, HEAL].some(p => c.getActiveBodyparts(p) > 0));
  if (armed.length === 0) return undefined;
  const sum = (of: (c: Creep) => number): number => armed.reduce((n, c) => n + of(c), 0);
  return {
    until: Game.time + Math.max(...armed.map(c => c.ticksToLive ?? CREEP_LIFE_TIME)),
    hits: sum(effectiveHits),
    shots: sum(c => boostedPower(c, RANGED_ATTACK, RANGED_ATTACK_POWER, "rangedAttack")),
    heal: sum(c => boostedPower(c, HEAL, HEAL_POWER, "heal")),
    npc: armed.every(c => c.owner.username === INVADER)
  };
}

function lookAt({
  room,
  allStructures,
  hostiles,
  sources,
  minerals,
  dropped,
  stronghold,
  core,
  lairs,
  portals,
  gates
}: RoomScan): void {
  const rooms = roomFacts();
  const collapse = stronghold?.effects?.find(e => e.effect === EFFECT_COLLAPSE_TIMER)?.ticksRemaining;
  const heldFor =
    typeof collapse === "number" && Number.isFinite(collapse) && collapse > 0
      ? Math.min(collapse, CLOSED_BY_PLAYER)
      : CLOSED_BY_PLAYER;
  const heldUntil = stronghold !== undefined ? Game.time + heldFor : undefined;
  const guarded = lairs && lairs.length > 0 ? [...lairs, ...sources, ...minerals] : undefined;
  const min = minerals[0];
  const mineral = min ? { x: min.pos.x, y: min.pos.y, type: min.mineralType, density: min.density } : undefined;
  const theirs = Boolean(room.controller?.owner && !room.controller.my);
  const raid = readRaid(hostiles);
  const foeAt = raid && !raid.npc ? Game.time : rooms[room.name]?.foeAt;
  const free = !room.controller?.owner && !guarded && !stronghold;
  const hoards = free
    ? readHoards({ room, structures: allStructures, dropped, sources }, rooms[room.name]?.hoards, Game.time)
    : undefined;
  rooms[room.name] = {
    seen: Game.time,
    closedUntil: heldUntil !== undefined ? heldUntil : theirs ? Game.time + CLOSED_BY_PLAYER : undefined,
    ...(guarded ? { guards: guarded.map(g => ({ x: g.pos.x, y: g.pos.y })) } : {}),
    ...(mineral ? { mineral } : {}),
    ...(portals ? { portals } : {}),
    ...(gates ? { gates } : {}),
    raid,
    ...(hoards ? { hoards } : {}),
    ...(foeAt === undefined ? {} : { foeAt }),
    ...(core ? { core: { x: core.pos.x, y: core.pos.y, hits: core.hits } } : {})
  };
}

/** Rooms shut to trade, keeper rooms only when they are not. */
let oddRooms = new Set<string>();
let tradeDoors = "";

/** Closed rooms count as unwalkable and guarded ground as a long way, so the walks measured before are measured again:
 * the trails at every change, trade's walks only when a room or portal opens or shuts for good. Only trails cross keeper rooms, but for those held. */
function shutRooms(hunts: Record<string, unknown>, held: Set<string>): void {
  const rooms = roomFacts();
  const guards: Record<string, { x: number; y: number }[]> = {};
  for (const [name, { guards: spots }] of Object.entries(rooms)) if (spots && !held.has(name)) guards[name] = spots;
  const closed = closedNow();
  denRooms = new Set(Object.keys(hunts));
  heldDens = held;
  const doors: Door[] = [];
  for (const [room, { portals = [] }] of Object.entries(rooms)) {
    for (const { x, y, to, closes } of portals) {
      if ((closes ?? Infinity) > Game.time) doors.push({ room, x, y, to, closes });
    }
  }
  if (limitRooms(closed, guards, doors)) trailFloods.clear();
  const shut = new Set([...closed, ...Object.keys(rooms).filter(r => rooms[r].guards)]);
  const odd = new Set(Object.keys(rooms).filter(r => rooms[r].seen && shut.has(r) !== inKeeperRing(r)));
  const turned = [...odd].filter(r => !oddRooms.has(r)).concat([...oddRooms].filter(r => !odd.has(r)));
  const doorsNow = doorKey();
  if (turned.length === 0 && doorsNow === tradeDoors) return;
  const isShut = (r: string): boolean => odd.has(r) !== inKeeperRing(r);
  tradeChanges.push({
    shut: turned.filter(isShut),
    opened: turned.filter(r => !isShut(r)),
    all: doorsNow !== tradeDoors
  });
  oddRooms = odd;
  tradeDoors = doorsNow;
  floods.clear();
}

const reaches: Kept<Record<string, number>> = new Map();

/** The walk to each room a scout from `home` can get to: as far as trails lead, which is as far as a claimer goes. */
function scoutReach(home: Place): Record<string, number> {
  const measure = (patient: boolean): Record<string, number> | undefined => {
    const status = (room: string): string => Game.map.getRoomStatus(room).status;
    const reach: Record<string, number> = { [home.room]: 0 };
    const tried = new Set([home.room]);
    const from = [home.room];
    for (const room of from) {
      for (const exit of exitsOf(room)) {
        if (tried.has(exit) || isClosed(exit) || status(exit) !== status(home.room)) continue;
        tried.add(exit);
        if (!trailFloods.connects(trailOf, home.room, exit)) continue;
        const answer = askTrail(home, { room: exit, x: 25, y: 25 }, 23, CREEP_LIFE_TIME - 1, !patient);
        if (!answer) return undefined;
        if (!answer.walk || answer.walk.dist >= CREEP_LIFE_TIME) continue;
        reach[exit] = answer.walk.dist;
        from.push(exit);
      }
    }
    return reach;
  };
  const stamp = `${limitKey()}|${Math.floor(Game.time / LOOK_AGAIN)}`;
  return measured(reaches, `${home.room}:${home.x},${home.y}`, stamp, measure)?.value ?? { [home.room]: 0 };
}

let lookouts: { reaches: Record<string, number>[]; of: Record<string, string>; by: Record<string, string[]> } = {
  reaches: [],
  of: {},
  by: {}
};

/** The owned room that looks at each room in reach: the nearest, so that no two send a scout. */
function lookoutsOf(hubs: Place[]): typeof lookouts {
  const found = hubs.map(scoutReach);
  if (found.length === lookouts.reaches.length && found.every((reach, n) => reach === lookouts.reaches[n])) {
    return lookouts;
  }
  const nearest: Record<string, { room: string; walk: number }> = {};
  hubs.forEach((hub, n) => {
    for (const [room, walk] of Object.entries(found[n])) {
      const best = nearest[room];
      if (!best || walk < best.walk || (walk === best.walk && hub.room < best.room)) {
        nearest[room] = { room: hub.room, walk };
      }
    }
  });
  const of: Record<string, string> = {};
  const by: Record<string, string[]> = {};
  for (const room of Object.keys(nearest)) of[room] = nearest[room].room;
  hubs.forEach((hub, n) => (by[hub.room] = Object.keys(found[n]).filter(room => of[room] === hub.room)));
  return (lookouts = { reaches: found, of, by });
}

function needsLook(name: string, expired: ReadonlySet<string>): boolean {
  if (Game.rooms[name] || isClosed(name)) return false;
  const info = roomFacts()[name];
  const { seen, scout, tried } = info ?? {};
  const closedUntil = closedUntilOf(info);
  const reopened = closedUntil !== undefined && seen !== undefined && seen < closedUntil && Game.time >= closedUntil;
  if (!expired.has(name) && !reopened && seen !== undefined && Game.time - seen < LOOK_AGAIN) return false;
  if (tried === undefined || Game.time - tried >= TRY_AGAIN) return true;
  return Game.time - tried < SCOUT_PATIENCE && Game.creeps[scout ?? ""]?.memory.look === name;
}

/** The addresses behind the gates in these rooms. */
function gatesToSee(reach: string[], expired: ReadonlySet<string> = EMPTY_SET): string[] {
  const rooms = roomFacts();
  const out: string[] = [];
  for (const name of reach) {
    for (const g of rooms[name]?.gates ?? []) {
      if (worthLooking(g) && needsLook(addressOf(g), expired)) out.push(addressOf(g));
    }
  }
  return out;
}

function roomsToSee(home: string, reach: string[], expired: ReadonlySet<string>, throughGates: boolean): string[] {
  const out = reach.filter(name => name !== home && needsLook(name, expired));
  return throughGates ? out.concat(gatesToSee(reach, expired)) : out;
}

/** What every owned room must agree on, read once a tick. */
interface Realm {
  /** One spawn of each owned room that has one. */
  hubs: Place[];
  miningRoomOf: Record<string, string>;
  /** Which owned room scouts it. */
  lookoutOf: Record<string, string>;
  watchedBy: Record<string, string[]>;
  /** Some walks were never measured: too early to plan. */
  pending: boolean;
  /** By the owned room that settles it. */
  colonies: Record<string, Colony>;
  sheds: Record<
    string,
    { room: string; controllerNodeId: string; targetRoom?: string; targetControllerNodeId?: string }
  >;
  /** The standing room that is next to be unclaimed. */
  leaving?: string;
  claimMine: Record<string, ClaimTarget[]>;
  coreClear: Record<string, string[]>;
  heldRemotes: Record<string, HeldRemote[]>;
  voyages: Record<string, Voyage>;
  hunts: Record<string, Hunt & { home: string }>;
}

function readSent(allCreeps: Creep[]): (job: string) => number[] {
  const sent = Memory.opsSent ?? (Memory.opsSent = {});
  for (const c of allCreeps) {
    const { job } = c.memory;
    if (!job?.startsWith("cross:")) continue;
    const stands = job.startsWith(crossId("claim", "")) ? TRY_AGAIN : c.ticksToLive ?? CREEP_LIFE_TIME;
    sent[c.name] = { job, until: Game.time + stands };
  }
  for (const name of Object.keys(sent)) if (sent[name].until <= Game.time) delete sent[name];
  return job => {
    const out: number[] = [];
    for (const name of Object.keys(sent)) {
      if (sent[name].job === job && !Game.creeps[name]) out.push(sent[name].until - Game.time);
    }
    return out;
  };
}

function readVoyages(
  hubs: Place[],
  homes: Homestead[],
  free: number,
  atOnce: boolean,
  allCreeps: Creep[]
): { voyages: Record<string, Voyage>; pending: boolean } {
  const voyages: Record<string, Voyage> = {};
  let pending = false;
  const shards = liveShards();
  if (shards.length === 0) return { voyages, pending };
  const goneOf = readSent(allCreeps);
  const able = hubs.filter(h => homes.some(o => o.room === h.room && o.budget >= CLAIMER_COST));
  const rooms = roomFacts();
  for (const shard of shards) {
    const news = newsFrom(shard);
    const settled = news.some(n => n.base);
    let best: { home: string; voyage: Voyage } | null = null;
    for (const room of Object.keys(rooms)) {
      for (const gate of rooms[room].gates ?? []) {
        const there = gate.to.shard === shard ? news.find(n => n.room === gate.to.room) : undefined;
        if (!there || there.base?.standing) continue;
        const goal = settled ? there.base : there.unseen === 0 && free > 0 ? there.lands[0] : undefined;
        if (!goal) continue;
        const trade: Trade = settled ? "build" : "claim";
        const to = addressOf(gate);
        for (const hub of able) {
          const trail = claimTrail(hub, { room, x: gate.x, y: gate.y }, 1, atOnce);
          if (trail === undefined) pending = true;
          const walk = (trail ?? Infinity) + goal.walk;
          if (walk >= CREEP_CLAIM_LIFE_TIME - 1 || (best && best.voyage.walk <= walk)) continue;
          best = { home: hub.room, voyage: { to, trade, walk, spots: there.base?.spots ?? [], gone: [] } };
        }
      }
    }
    if (best) voyages[best.home] = { ...best.voyage, gone: goneOf(crossId(best.voyage.trade, best.voyage.to)) };
  }
  return { voyages, pending };
}

const claimRoutes: Kept<Route | null> = new Map();
let claimRouteMapRef: unknown = null;
const localDist = new Uint16Array(2500);
const localSteps = new Uint16Array(2500);
const localGuarded = new Uint8Array(2500);

function localRoomWalk(
  roomName: string,
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  range: number,
  allowTile: number,
  maxTicks: number,
  patient: boolean
): Walk | null | undefined {
  if (Math.max(Math.abs(sx - tx), Math.abs(sy - ty)) <= range) return { dist: 0, steps: 0 };
  if (Math.max(0, Math.max(Math.abs(sx - tx), Math.abs(sy - ty)) - range) > maxTicks) return null;
  const terrain = openTerrainOf(roomName);
  if (!terrain) return null;
  const scan = activeRoomScans?.get(roomName);
  const obstacles = scan?.obstaclePositions;
  const roads = scan?.roadPositions;
  const guarded = isGuarded(roomName);
  if (guarded) {
    localGuarded.fill(0);
    eachGuardedTile(roomName, (gx, gy) => {
      localGuarded[gy * 50 + gx] = 1;
    });
  }
  localDist.fill(0xffff);
  const startIdx = sy * 50 + sx;
  localDist[startIdx] = 0;
  localSteps[startIdx] = 0;
  const buckets: number[][] = [[startIdx]];
  let settled = 0;
  for (let d = 0; d < buckets.length && d <= maxTicks; d++) {
    const bucket = buckets[d];
    if (!bucket) continue;
    for (const idx of bucket) {
      if (localDist[idx] !== d) continue;
      settled++;
      if (settled % 256 === 0) {
        spend(256);
        if (patient && isSpent()) return undefined;
      }
      const x = idx % 50;
      const y = (idx - x) / 50;
      if (Math.max(Math.abs(x - tx), Math.abs(y - ty)) <= range) {
        spend(settled % 256);
        return { dist: d, steps: localSteps[idx] };
      }
      const nextStep = localSteps[idx] + 1;
      for (let k = 0; k < 8; k++) {
        const [dx, dy] = NEIGHBOURS[k];
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const inGoal = Math.max(Math.abs(nx - tx), Math.abs(ny - ty)) <= range;
        if (!inGoal && (nx === 0 || nx === 49 || ny === 0 || ny === 49)) continue;
        const mask = terrain(nx, ny);
        if (mask % 2 === TERRAIN_MASK_WALL) continue;
        const packed = nx * 50 + ny;
        if (obstacles && packed !== allowTile && obstacles.has(packed)) continue;
        const stepCost =
          guarded && localGuarded[ny * 50 + nx]
            ? GUARDED_COST
            : mask === TERRAIN_MASK_SWAMP && !roads?.has(packed)
            ? 5
            : 1;
        const nd = d + stepCost;
        const nIdx = ny * 50 + nx;
        if (nd >= localDist[nIdx]) continue;
        const rem = inGoal ? 0 : Math.max(Math.abs(nx - tx), Math.abs(ny - ty)) - range;
        if (nd + rem > maxTicks) continue;
        localDist[nIdx] = nd;
        localSteps[nIdx] = nextStep;
        const nb = buckets[nd];
        if (nb) nb.push(nIdx);
        else buckets[nd] = [nIdx];
      }
    }
  }
  spend(settled % 256);
  return null;
}

function traceNextExitsWalk(
  from: Place,
  to: Place,
  range: number,
  allowTile: number,
  maxTicks: number,
  statusOk: (room: string) => boolean,
  patient: boolean
): Route | null | undefined {
  let curRoom = from.room;
  let cx = from.x;
  let cy = from.y;
  let dist = 0;
  let steps = 0;
  const via = [from.room];
  const visited = new Set<string>();
  while (curRoom !== to.room) {
    if (dist + leastWalk({ room: curRoom, x: cx, y: cy }, to, range) > maxTicks) return null;
    const stateKey = `${curRoom}:${cx},${cy}`;
    if (visited.has(stateKey)) return null;
    visited.add(stateKey);
    const dirs = isGuarded(curRoom) ? [] : nextExitsToward(curRoom, to.room, false);
    if (dirs.length === 0) return null;
    const cands = orderedExitTargets(curRoom, cx, cy, to.room, to.x, to.y, dirs);
    const exitsMap = typeof Game.map.describeExits === "function" ? Game.map.describeExits(curRoom) : null;
    let advanced = false;
    for (const cand of cands) {
      const hop = localRoomWalk(curRoom, cx, cy, cand.x, cand.y, 0, -1, maxTicks - dist, patient);
      if (hop === undefined) return undefined;
      if (hop === null) continue;
      const { rx, ry } = roomXY(curRoom);
      const dx = cand.x === 0 ? -1 : cand.x === 49 ? 1 : 0;
      const dy = cand.y === 0 ? -1 : cand.y === 49 ? 1 : 0;
      const nextRoom = exitsMap?.[cand.dir as unknown as ExitKey] ?? roomAt(rx + dx, ry + dy);
      if (!nextRoom || isClosed(nextRoom) || !statusOk(nextRoom)) return null;
      const nx = cand.x === 0 ? 49 : cand.x === 49 ? 0 : cand.x;
      const ny = cand.y === 0 ? 49 : cand.y === 49 ? 0 : cand.y;
      const nt = openTerrainOf(nextRoom);
      if (!nt || nt(nx, ny) % 2 === TERRAIN_MASK_WALL) return null;
      if (activeRoomScans?.get(nextRoom)?.obstaclePositions.has(nx * 50 + ny)) return null;
      dist += hop.dist;
      steps += hop.steps;
      curRoom = nextRoom;
      cx = nx;
      cy = ny;
      if (!via.includes(nextRoom)) via.push(nextRoom);
      advanced = true;
      break;
    }
    if (!advanced) return null;
  }
  const last = localRoomWalk(to.room, cx, cy, to.x, to.y, range, allowTile, maxTicks - dist, patient);
  if (last === undefined) return undefined;
  if (last === null) return null;
  return { dist: dist + last.dist, steps: steps + last.steps, via };
}

function measureClaimRoute(
  from: Place,
  to: Place,
  range: number,
  maxTicks: number,
  allowTile: number,
  patient: boolean
): Route | null | undefined {
  if (from.room === to.room) {
    const walk = localRoomWalk(from.room, from.x, from.y, to.x, to.y, range, allowTile, maxTicks, patient);
    if (walk === undefined) return undefined;
    return walk ? { ...walk, via: [from.room] } : null;
  }
  const homeStatus =
    typeof Game.map?.getRoomStatus === "function" ? Game.map.getRoomStatus(from.room)?.status : undefined;
  const statusOk = (room: string): boolean =>
    homeStatus === undefined || Game.map.getRoomStatus(room)?.status === homeStatus;
  if (isClosed(to.room) || !statusOk(to.room)) return null;
  if (roomRaided(to.room) || wayRaided(from.room, to.room)) return null;
  if (hasDoors() && doorToward(from, to.room)) {
    const doorAns = askTrail(from, to, range, maxTicks, !patient);
    if (!doorAns) return undefined;
    if (!doorAns.walk || doorAns.walk.dist > maxTicks || doorAns.walk.via.some(r => !statusOk(r))) return null;
    return doorAns.walk;
  }
  const rawRoute = typeof Game.map?.findRoute === "function" ? Game.map.findRoute(from.room, to.room) : undefined;
  if (rawRoute === ERR_NO_PATH) return null;
  if (Array.isArray(rawRoute) && rawRoute.length > 0) {
    const firstDirs = isGuarded(from.room) ? [] : nextExitsToward(from.room, to.room, false);
    if (firstDirs.length > 0) {
      return traceNextExitsWalk(from, to, range, allowTile, maxTicks, statusOk, patient);
    }
    const pocketAns = askTrail(from, to, range, maxTicks, !patient);
    if (!pocketAns) return undefined;
    if (
      !pocketAns.walk ||
      pocketAns.walk.dist > maxTicks ||
      pocketAns.walk.via.length > 16 ||
      pocketAns.walk.via.some(r => !statusOk(r))
    ) {
      return null;
    }
    return pocketAns.walk;
  }
  const openOnly: TerrainOf = name =>
    isClosed(name) || !statusOk(name) || (name !== to.room && (isGuarded(name) || roomRaided(name)))
      ? undefined
      : openTerrainOf(name);
  if (roomsApart(from.room, to.room) <= MAX_ROOMS_APART && roomsConnect(openOnly, from.room, to.room)) {
    const route = new Flood(openOnly, from).route(to, range, patient);
    if (route === undefined) return undefined;
    return route && route.dist <= maxTicks ? route : null;
  }
  const ans = askTrail(from, to, range, maxTicks, !patient);
  if (!ans) return undefined;
  if (
    !ans.walk ||
    ans.walk.dist > maxTicks ||
    ans.walk.via.some(r => !statusOk(r) || (r !== to.room && roomRaided(r)))
  ) {
    return null;
  }
  return ans.walk;
}

function askClaimRoute(
  from: Place,
  to: Place,
  range: number,
  maxTicks: number,
  allowTile: number,
  atOnce: boolean
): Answer<Route> | undefined {
  const curMap = mapCacheToken();
  if (claimRouteMapRef !== curMap) {
    claimRouteMapRef = curMap;
    claimRoutes.clear();
  } else if (claimRoutes.size > 4096) {
    claimRoutes.clear();
  }
  const fromObs = activeRoomScans?.get(from.room)?.obsSig ?? "";
  const toObs = activeRoomScans?.get(to.room)?.obsSig ?? "";
  const stamp = `${limitKey()}|${activeRaidStamp()}|${Math.floor(Game.time / LOOK_AGAIN)}|${fromObs}|${toObs}`;
  const key = `${from.room}:${from.x},${from.y}>${to.room}:${to.x},${to.y}:${range}:${maxTicks}:${allowTile}`;
  const m = measured(
    claimRoutes,
    key,
    stamp,
    patient => measureClaimRoute(from, to, range, maxTicks, allowTile, patient),
    atOnce
  );
  return m && { walk: m.value, fresh: m.past === stamp };
}

/** Steps for a claimer, who may cross keeper rooms: Infinity when no trail reaches it, undefined when that is not known yet. */
function claimTrail(from: Place, to: Place, range: number, atOnce: boolean, allowTile = -1): number | undefined {
  const answer = askClaimRoute(from, to, range, CREEP_CLAIM_LIFE_TIME - 2, allowTile, atOnce);
  return answer && (answer.walk?.dist ?? Infinity);
}

interface Claim {
  room: string;
  controllerNodeId: string;
}

interface ShedClaim extends Claim {
  targetRoom?: string;
  targetControllerNodeId?: string;
}

/** Which home claims, settles, sheds or clears what. */
interface Claims {
  colonies: Record<string, Claim>;
  sheds: Record<string, ShedClaim>;
  leaving?: string;
  claimMine: Record<string, Claim[]>;
  coreClear: Record<string, string[]>;
  openSlots: number;
}
let lastClaims: Claims | undefined;

/** By the plans that stand. */
function plannedClaims(controllers: ObservedNode[], openSlots: number): Claims {
  const claims: Claims = { colonies: {}, sheds: {}, claimMine: {}, coreClear: {}, openSlots };
  const claimOf = ({ room, id }: ObservedNode): Claim => ({ room, controllerNodeId: id });
  for (const [home, { ops, colony }] of Object.entries(getOpsPlans())) {
    const settled = controllers.find(c => c.room === colony);
    if (settled) claims.colonies[home] = claimOf(settled);
    const unclaim = ops.find(op => op.kind === "unclaim");
    if (unclaim && unclaim.kind === "unclaim") {
      claims.sheds[home] = {
        room: unclaim.inputs.room,
        controllerNodeId: unclaim.inputs.controllerNodeId,
        targetRoom: unclaim.inputs.targetRoom,
        targetControllerNodeId: unclaim.inputs.targetControllerNodeId
      };
    }
    const claimed = new Set<string>();
    const coreClear: string[] = [];
    for (const op of ops) {
      if (op.kind === "claim") claimed.add(op.inputs.controllerNodeId);
      else if (op.kind === "guard") coreClear.push(op.inputs.room);
    }
    claims.claimMine[home] = controllers.filter(c => c !== settled && claimed.has(c.id)).map(claimOf);
    claims.coreClear[home] = coreClear;
  }
  return claims;
}

function readRealm(
  worldCache: Record<string, StoredObservedNode>,
  rooms: Map<string, RoomScan>,
  hubs: Place[],
  hunts: Realm["hunts"],
  atOnce: boolean,
  known: ObservedNode[],
  sources: ObservedNode[],
  owned: number,
  underway: Record<string, string>,
  blocked: Set<string>,
  allCreeps: Creep[]
): Realm {
  if (hubs.length === 0) {
    return {
      hubs,
      miningRoomOf: {},
      lookoutOf: {},
      watchedBy: {},
      colonies: {},
      sheds: {},
      leaving: undefined,
      claimMine: {},
      coreClear: {},
      heldRemotes: {},
      voyages: {},
      hunts,
      pending: false
    };
  }
  const sourceCountByCtrl = new Map<string, number>();
  for (const s of sources) {
    const cid = s.controllerNodeId;
    if (cid) sourceCountByCtrl.set(cid, (sourceCountByCtrl.get(cid) ?? 0) + 1);
  }
  const lands: Land[] = [];
  for (const o of known) {
    if (o.kind !== "controller" || o.taken) continue;
    let isHub = false;
    for (const h of hubs) {
      if (h.room === o.room) {
        isHub = true;
        break;
      }
    }
    if (isHub || (!o.owned && !canClaim(o))) continue;
    lands.push({
      room: o.room,
      controllerNodeId: o.id,
      sources: sourceCountByCtrl.get(o.id) ?? 0,
      owned: Boolean(o.owned),
      danger: dangerIn(o.room),
      rank: Memory.roomRanks?.[o.room]?.mean
    });
  }
  for (const [name, scan] of rooms.entries()) {
    if (getRoomSites(scan).some(s => s.structureType === STRUCTURE_SPAWN)) blocked.add(name);
  }
  const slots = Memory.claimRooms === false ? 0 : Game.gcl.level - owned - roomsElsewhere();
  const homes = hubs.map(h => ({ room: h.room, budget: Game.rooms[h.room].energyCapacityAvailable }));
  const hubOf = new Map(hubs.map(h => [h.room, h]));
  const least = (home: string, land: Land): number =>
    leastWalk(hubOf.get(home)!, worldCache[land.controllerNodeId], CLAIM_RANGE);
  const budgetOf = new Map(homes.map(h => [h.room, h.budget]));
  const walk = (home: string, land: Land): number | null | undefined => {
    const ctrlObs = worldCache[land.controllerNodeId];
    const { wall } = ctrlObs;
    const steps = claimTrail(hubOf.get(home)!, ctrlObs, CLAIM_RANGE, atOnce, wall ? wall.x * 50 + wall.y : -1);
    if (steps === undefined) return undefined;
    if (steps >= CREEP_CLAIM_LIFE_TIME - 1) return null;
    if (
      !land.owned &&
      hasDoors() &&
      !(roomsApart(home, land.room) <= FAR_ROOMS_APART
        ? tripBetween(trailOf, home, land.room, Game.time + steps + CREEP_LIFE_TIME)
        : farRoomsConnect(home, land.room, Game.time + steps + CREEP_LIFE_TIME))
    ) {
      return null;
    }
    if (land.owned || !wall) return steps;
    // The claimer sets out when the wall is down.
    const opensIn = claimOpensIn(budgetOf.get(home) ?? 0, land.sources, wall.hits, steps);
    return opensIn === null ? null : opensIn + steps;
  };
  const { owners: miningRoomOf, pending: minersPending } = miningOwners(
    sources,
    hubs,
    s =>
      Boolean(isClosed(s.room) || isGuarded(s.room) || (s.controllerNodeId && worldCache[s.controllerNodeId]?.taken)),
    atOnce
  );
  const facts = roomFacts();
  const me = myName();
  const choose = (): Claims | undefined => {
    const claimEnabled = Memory.claimRooms !== false;
    let shedPick = claimEnabled ? shedColony(homes, lands, slots, walk, blocked, least) : null;
    if (shedPick === undefined) return undefined;
    let nextOut: string | undefined;
    if (!shedPick && claimEnabled && slots === 0) {
      const owners: Record<string, "us" | "them" | undefined> = {};
      for (const o of known) {
        if (o.kind !== "controller") continue;
        owners[o.room] = lastHolder(o);
      }
      for (const [name, scan] of rooms.entries()) {
        const ctrl = scan.controller;
        if (!ctrl) continue;
        owners[name] = holderIn(ctrl, me);
      }
      const freshRank = (room: string): number | undefined => {
        const entry = Memory.roomRanks?.[room];
        if (!entry) return undefined;
        return ownerSigMatches(entry.ownerSig, rankOwnerSig(room, owners)) ? entry.mean : undefined;
      };
      const ownedStanding: Land[] = hubs.map(h => {
        const ctrl = rooms.get(h.room)?.controller;
        const controllerNodeId = ctrl
          ? `ctrl:${ctrl.id}`
          : known.find(o => o.kind === "controller" && o.room === h.room)?.id ?? "";
        return {
          room: h.room,
          controllerNodeId,
          sources: sources.filter(s => s.room === h.room).length,
          owned: true,
          danger: dangerIn(h.room),
          rank: freshRank(h.room)
        };
      });
      const openCandidates: Land[] = lands
        .filter(l => !l.owned && l.sources > 0)
        .map(l => ({ ...l, rank: freshRank(l.room) }));
      const raided = new Set(hubs.filter(h => raidOn(h.room)?.npc === false).map(h => h.room));
      const hasSpawnless = lands.some(l => l.owned);
      const activeShedTargets = new Set<string>();
      for (const plan of Object.values(getOpsPlans())) {
        for (const op of plan.ops) {
          if (op.kind === "unclaim" && op.inputs.targetControllerNodeId) {
            activeShedTargets.add(op.inputs.targetControllerNodeId);
          }
        }
      }
      const hasUnderwayClaim = Object.keys(underway).some(id => !worldCache[id]?.owned && !activeShedTargets.has(id));
      const weakest = (options: WeakRoomOptions): ShedPick | null | undefined =>
        shedWeakRoom(homes, ownedStanding, openCandidates, slots, walk, options, least);
      const weakPick = weakest({ raided, underway: hasUnderwayClaim, hasSpawnless });
      if (weakPick === undefined) return undefined;
      shedPick = weakPick;
      const mustWait = hasUnderwayClaim || hasSpawnless || raided.size > 0;
      const next = weakPick ?? (mustWait ? weakest({}) : null);
      nextOut = next === undefined ? lastClaims?.leaving : next?.room;
    }
    const coreRooms = new Set<string>();
    const coreBlockedLands: Land[] = [];
    const landRooms = new Set(lands.map(l => l.room));
    if (slots > 0 && claimEnabled) {
      for (const o of known) {
        if (o.kind !== "controller" || hubOf.has(o.room)) continue;
        const info = facts[o.room];
        if ((closedUntilOf(info) ?? 0) > Game.time) continue;
        const liveCtrl = rooms.get(o.room)?.controller;
        const hasCore = Boolean(info?.core);
        const held =
          liveCtrl?.reservation?.ticksToEnd ?? (o.takenUntil !== undefined ? o.takenUntil - Game.time : undefined);
        const invaderHeld =
          (liveCtrl ? isInvaderReserved(liveCtrl) : Boolean(o.taken && o.invaders)) &&
          (held === undefined || held <= RESERVE_MAX);
        if (!hasCore && !invaderHeld) continue;
        if (!canClearCore(o, liveCtrl, me)) continue;
        const srcCount = sources.filter(s => s.controllerNodeId === o.id).length;
        if (srcCount <= 0) continue;
        if (hasCore) coreRooms.add(o.room);
        if (!landRooms.has(o.room)) {
          coreBlockedLands.push({
            room: o.room,
            controllerNodeId: o.id,
            sources: srcCount,
            owned: false,
            danger: dangerIn(o.room),
            rank: Memory.roomRanks?.[o.room]?.mean
          });
        }
      }
    }
    const shedRoom = shedPick?.room;
    const kept = (pool: Land[]): Land[] => (shedRoom ? pool.filter(l => l.room !== shedRoom) : pool);
    let coreSponsored: Record<string, Land> | undefined;
    let coreClaimMine: Record<string, Land[]> | undefined;
    if (coreBlockedLands.length > 0) {
      const corePool = [...lands, ...coreBlockedLands];
      coreSponsored = sponsorColonies(homes, kept(corePool), slots, walk, underway, least);
      if (!coreSponsored) return undefined;
      const miningRooms = new Set(sources.filter(s => miningRoomOf[s.id]).map(s => s.room));
      coreClaimMine = claimMineTargets(
        homes,
        corePool,
        slots,
        walk,
        coreSponsored,
        { blocked, miningRooms, claimEnabled },
        least
      );
      if (!coreClaimMine) return undefined;
    }
    const isCore = (l: Land): boolean => !landRooms.has(l.room);
    const isHeld = (l: Land): boolean => !l.owned && isCore(l) && !coreRooms.has(l.room);
    const coreReserved =
      Object.values(coreSponsored ?? {}).filter(l => !l.owned && isCore(l)).length +
      Object.values(coreClaimMine ?? {}).reduce((sum, list) => sum + list.filter(isCore).length, 0);
    const free = Math.max(0, slots - coreReserved);
    const shedHome = shedPick?.home;
    const homesForColonies = shedHome ? homes.filter(h => h.room !== shedHome) : homes;
    const sponsored = sponsorColonies(homesForColonies, kept(lands), free, walk, underway, least);
    if (!sponsored) return undefined;
    const settled = new Set(Object.values(sponsored).map(l => (l.owned ? l.room : "")));
    const isMined = (s: ObservedNode): boolean => Boolean(miningRoomOf[s.id] || settled.has(s.room) || hunts[s.room]);
    const mined = { blocked, miningRooms: new Set(sources.filter(isMined).map(s => s.room)), claimEnabled };
    const claimMineRaw = claimMineTargets(homes, lands, free, walk, sponsored, mined, least);
    if (!claimMineRaw) return undefined;
    const choice: Claims = { colonies: {}, sheds: {}, leaving: nextOut, claimMine: {}, coreClear: {}, openSlots: free };
    const claimOf = ({ room, controllerNodeId }: Claim): Claim => ({ room, controllerNodeId });
    if (shedPick) {
      choice.sheds[shedPick.home] = {
        room: shedPick.room,
        controllerNodeId: shedPick.controllerNodeId,
        targetRoom: shedPick.target.room,
        targetControllerNodeId: shedPick.target.controllerNodeId
      };
      choice.colonies[shedPick.home] = claimOf(shedPick.target);
    }
    for (const home of Object.keys(sponsored)) choice.colonies[home] = claimOf(sponsored[home]);
    for (const home of Object.keys(claimMineRaw)) choice.claimMine[home] = claimMineRaw[home].map(claimOf);
    for (const { room: home } of homes) {
      const sponsoredHere = (coreSponsored ?? sponsored)[home];
      const goals = [...(sponsoredHere ? [sponsoredHere] : []), ...((coreClaimMine ?? claimMineRaw)[home] ?? [])];
      const list = [...new Set(goals.map(l => l.room))].filter(room => coreRooms.has(room));
      if (list.length > 0) choice.coreClear[home] = list;
      const held = [...new Set(goals.filter(isHeld))];
      if (held.length > 0) choice.claimMine[home] = [...(choice.claimMine[home] ?? []), ...held.map(claimOf)];
    }
    return choice;
  };
  const chosen = within(ASIDE, choose);
  if (chosen) lastClaims = chosen;
  const claims =
    chosen ??
    lastClaims ??
    plannedClaims(
      known.filter(o => o.kind === "controller"),
      slots
    );
  const { sheds, leaving, coreClear, openSlots } = claims;
  const sourcesOf = (ctrl: string): number => sources.filter(s => s.controllerNodeId === ctrl).length;
  const claimMine: Realm["claimMine"] = {};
  for (const home of Object.keys(claims.claimMine)) {
    claimMine[home] = claims.claimMine[home].map(c => ({ ...c, sources: sourcesOf(c.controllerNodeId) }));
  }
  const colonies: Record<string, Colony> = {};
  for (const home of Object.keys(claims.colonies)) {
    const { room, controllerNodeId } = claims.colonies[home];
    const land = lands.find(l => l.room === room);
    if (!land) continue;
    const scan = rooms.get(room);
    const site = scan && getRoomSites(scan).find(s => s.structureType === STRUCTURE_SPAWN);
    colonies[home] = { room, controllerNodeId, owned: land.owned, site };
  }
  const claiming = Object.values(colonies).filter(c => !c.owned).length;
  const { voyages, pending: voyagesPending } = readVoyages(
    hubs,
    homes,
    Math.max(0, openSlots - claiming),
    atOnce,
    allCreeps
  );
  for (const home of Object.keys(colonies)) {
    const { room, owned: ours } = colonies[home];
    for (const s of sources) if (ours && s.room === room) miningRoomOf[s.id] = home;
  }
  for (const s of sources) if (hunts[s.room]) miningRoomOf[s.id] = hunts[s.room].home;
  const toClaim = new Set<string>();
  for (const home in claimMine) {
    const list = claimMine[home];
    for (const item of list) toClaim.add(item.controllerNodeId);
  }
  for (const home in colonies) toClaim.add(colonies[home].controllerNodeId);
  const wearable = known.filter(
    o =>
      o.kind === "controller" &&
      !toClaim.has(o.id) &&
      (canWearDown(o, rooms.get(o.room)?.controller, me) || canClearHeldCore(o, rooms.get(o.room)?.controller, me))
  );
  const heldRemotes = heldRemotesOf(wearable, sources, hubs, atOnce);
  const { of: lookoutOf, by: watchedBy } = within(ASIDE, () => lookoutsOf(hubs));
  return {
    hubs,
    miningRoomOf,
    lookoutOf,
    watchedBy,
    colonies,
    sheds,
    leaving,
    claimMine,
    coreClear,
    heldRemotes,
    voyages,
    hunts,
    pending: minersPending || voyagesPending
  };
}

const HOME_SOURCE_RE = /(?:^(?:mine|breach|work|haul|roadHaul):|<)(src:[^-]+)/;

interface HomeContext {
  hubs: Place[];
  hubRoomSet: Set<string>;
  ownedRoomSet: Set<string>;
  miningRoomOf: Record<string, string>;
  hunts: Realm["hunts"];
  known: ObservedNode[];
  minersByCtrl?: Map<string, string[]>;
  realmStamp: string;
}

interface HomeCacheEntry {
  job: string;
  opRoom: string | undefined;
  roomName: string;
  realmStamp: string;
  home: string;
}

const homeCache = new Map<string, HomeCacheEntry>();
const homeConnCache = new Map<string, Map<string, boolean>>();
let homeCacheWorld: Record<string, StoredObservedNode> | null = null;
let homeConnLimit = "";
let homeCacheTick = -1;

function pruneHomeCache(creepNames: string[]): void {
  if (homeCache.size <= creepNames.length + 64) return;
  const live = new Set(creepNames);
  for (const k of homeCache.keys()) if (!live.has(k)) homeCache.delete(k);
}

function buildRealmStamp(
  hubs: Place[],
  hubRoomSet: Set<string>,
  owned: Room[],
  miningRoomOf: Record<string, string>,
  hunts: Realm["hunts"]
): string {
  const parts: string[] = [limitKey()];
  for (const h of hubs) parts.push(`h:${h.room}`);
  for (const r of owned) {
    if (!hubRoomSet.has(r.name)) parts.push(`o:${r.name}`);
  }
  for (const k of Object.keys(miningRoomOf)) parts.push(`m:${k}=${miningRoomOf[k]}`);
  for (const k of Object.keys(hunts)) parts.push(`x:${k}=${hunts[k].home}`);
  return parts.join("\0");
}

function makeHomeContext(
  { hubs, miningRoomOf, hunts }: Realm,
  known: ObservedNode[],
  worldCache: Record<string, StoredObservedNode>,
  owned: Room[]
): HomeContext {
  const limit = limitKey();
  const doorsOpen = hasDoors();
  if (homeCacheWorld !== worldCache) {
    homeCacheWorld = worldCache;
    homeCache.clear();
    homeConnCache.clear();
    homeConnLimit = limit;
    homeCacheTick = Game.time;
  } else if (homeConnLimit !== limit) {
    homeConnLimit = limit;
    homeConnCache.clear();
    if (doorsOpen) homeCache.clear();
    homeCacheTick = Game.time;
  } else if (doorsOpen && homeCacheTick !== Game.time) {
    homeCache.clear();
    homeConnCache.clear();
    homeCacheTick = Game.time;
  }
  const hubRoomSet = new Set<string>();
  for (const h of hubs) hubRoomSet.add(h.room);
  const ownedRoomSet = new Set<string>();
  for (const r of owned) ownedRoomSet.add(r.name);
  return {
    hubs,
    hubRoomSet,
    ownedRoomSet,
    miningRoomOf,
    hunts,
    known,
    realmStamp: buildRealmStamp(hubs, hubRoomSet, owned, miningRoomOf, hunts)
  };
}

function cachedTrailConnects(a: string, b: string): boolean {
  let inner = homeConnCache.get(a);
  if (inner) {
    const known = inner.get(b);
    if (known !== undefined) return known;
  } else {
    inner = new Map();
    homeConnCache.set(a, inner);
  }
  const ok = trailConnects(a, b);
  inner.set(b, ok);
  return ok;
}

/** The owned room a creep works for: the one that has its job now, whoever hired it. Whoever built a
 * room's spawn stays there, so a new room starts with the crew that settled it. */
function homeOf(c: Creep, name: string, ctx: HomeContext): string {
  const job = c.memory.job ?? "";
  const { opRoom } = c.memory;
  const roomName = c.room.name;
  if (
    c.memory.lendKind === "hunter" &&
    !c.memory.lendBoosted &&
    c.memory.lendFrom &&
    ctx.hubRoomSet.has(c.memory.lendFrom)
  ) {
    return roomName !== c.memory.lendFrom && !cachedTrailConnects(roomName, c.memory.lendFrom)
      ? roomName
      : c.memory.lendFrom;
  }
  const cached = homeCache.get(name);
  if (
    cached &&
    cached.job === job &&
    cached.opRoom === opRoom &&
    cached.roomName === roomName &&
    cached.realmStamp === ctx.realmStamp
  ) {
    return cached.home;
  }
  const { hubs, hubRoomSet, miningRoomOf, hunts } = ctx;
  const pick = (candidate: string): string =>
    roomName !== candidate && !cachedTrailConnects(roomName, candidate) ? roomName : candidate;
  let readReserve = false;
  const save = (home: string): string => {
    if (!readReserve) homeCache.set(name, { job, opRoom, roomName, realmStamp: ctx.realmStamp, home });
    return home;
  };
  const source = HOME_SOURCE_RE.exec(job)?.[1];
  const miner = source && miningRoomOf[source];
  if (miner) return save(pick(miner));
  const site = job.startsWith("build:") ? HOME_BUILD_RE.exec(job)?.[1] : undefined;
  if (site && hubRoomSet.has(site)) return save(pick(site));
  if (job.startsWith("scout:")) {
    const scoutHome = job.slice(6);
    if (hubRoomSet.has(scoutHome)) return save(pick(scoutHome));
  }
  const hunter = job.startsWith("hunt:") && hunts[job.slice(5)]?.home;
  if (hunter) return save(pick(hunter));
  if (job.startsWith("reserve:")) {
    readReserve = true;
    if (!ctx.minersByCtrl) {
      const byCtrl = new Map<string, string[]>();
      for (const o of ctx.known) {
        if (!o.controllerNodeId) continue;
        const owner = miningRoomOf[o.id];
        if (!owner) continue;
        const list = byCtrl.get(o.controllerNodeId);
        if (list) list.push(owner);
        else byCtrl.set(o.controllerNodeId, [owner]);
      }
      ctx.minersByCtrl = byCtrl;
    }
    const miners = ctx.minersByCtrl.get(job.slice(8));
    if (miners && miners.length > 0 && !miners.includes(opRoom ?? "")) return save(pick(miners[0]));
  }
  if (opRoom && hubRoomSet.has(opRoom)) return save(pick(opRoom));
  if (!hubRoomSet.has(roomName) && !ctx.ownedRoomSet.has(roomName) && hubs.length > 0) {
    if (hubs.length === 1) return save(pick(hubs[0].room));
    const ranked = hubs.slice().sort((a, b) => roomsApart(roomName, a.room) - roomsApart(roomName, b.room));
    for (const h of ranked) {
      if (roomName === h.room || cachedTrailConnects(roomName, h.room)) return save(h.room);
    }
  }
  return save(roomName);
}

/** The owned room that builds in `room`: the one mining the source nearest to the site. */
function builderOf(site: ConstructionSite, sources: ObservedNode[], { miningRoomOf }: Realm): string | undefined {
  const reach = (s: ObservedNode): number => Math.max(Math.abs(s.x - site.pos.x), Math.abs(s.y - site.pos.y));
  const nearest = sources
    .filter(s => s.room === site.pos.roomName)
    .reduce<ObservedNode | null>((best, s) => (!best || reach(s) < reach(best) ? s : best), null);
  return nearest ? miningRoomOf[nearest.id] : undefined;
}

/** The sources a room's plan may mine: those whose owner is this room. Shared by planner and sites. */
export function mineableSources(graph: NodeGraph): WorldNode[] {
  return mineableIn(graph.sourceNodes, graph.miningRoomOf, graph.roomName);
}

function mineableIn(sources: WorldNode[], miningRoomOf: Record<string, string>, room: string): WorldNode[] {
  return sources.filter(s => miningRoomOf[s.id] === room);
}

export function marketHistory(): Required<Pick<Market, "usual" | "traded">> {
  const days = new Map<string, { price: number | null; volume: number | null }>();
  const middleDay = (resource: string) => {
    let known = days.get(resource);
    if (!known) {
      const history = Object.values(Game.market?.getHistory?.(resource as MarketResourceConstant) ?? {});
      known = { price: median(history.map(d => d.avgPrice)), volume: median(history.map(d => d.volume)) };
      days.set(resource, known);
    }
    return known;
  };
  return { usual: resource => middleDay(resource).price, traded: resource => middleDay(resource).volume };
}

function marketFor(home: string, buyingRooms = 1): Market & { buyingRooms: number; roomBudget?: number } {
  const books = new Map<string, Bid[]>();
  const book = (type: ORDER_BUY | ORDER_SELL, resource: string): Bid[] => {
    const key = `${type}:${resource}`;
    const known = books.get(key);
    if (known) return known;
    const mine = Game.market.orders;
    const map = Game.map as GameMap & { hasTerminalConnection?: (a: string, b: string) => boolean };
    const checkTerminal = typeof map.hasTerminalConnection === "function";
    const open = Game.market
      .getAllOrders({ type, resourceType: resource as MarketResourceConstant })
      .filter(
        o =>
          o.roomName &&
          o.amount > 0 &&
          !mine[o.id] &&
          (!checkTerminal || map.hasTerminalConnection!(home, o.roomName) !== false)
      )
      .map(o => ({
        id: o.id,
        price: o.price,
        amount: o.amount,
        range: Game.map.getRoomLinearDistance(home, o.roomName!)
      }));
    books.set(key, open);
    return open;
  };
  const history = marketHistory();
  const rawBudget =
    typeof Memory !== "undefined" && readCreditLedger(Memory as unknown as CreditMemoryHost)?.accounts[home]
      ? getDarkPoolExternalBudgets()[home]
      : undefined;
  const eUsual = typeof rawBudget === "number" && Number.isFinite(rawBudget) ? history.usual("energy") : null;
  const roomBudget = eUsual !== null && eUsual > 0 ? rawBudget : undefined;
  return {
    buyingRooms: Math.max(1, buyingRooms),
    ...(roomBudget !== undefined ? { roomBudget } : {}),
    get credits() {
      return Game.market.credits;
    },
    get myOrders(): MyOrder[] {
      const mine = Game.market.orders;
      const out: MyOrder[] = [];
      for (const id in mine) {
        const o = mine[id];
        if (!o || !o.roomName) continue;
        out.push({
          id: o.id,
          type: o.type,
          resourceType: o.resourceType,
          roomName: o.roomName,
          price: o.price,
          remainingAmount: o.remainingAmount,
          active: o.active !== false
        });
      }
      return out;
    },
    ...history,
    bids: resource => book(ORDER_BUY, resource),
    asks: resource => book(ORDER_SELL, resource)
  };
}

const findLink = (list: StructureLink[], x: number, y: number, maxRange: number): StructureLink | undefined => {
  let best: StructureLink | undefined;
  let bestD = Infinity;
  for (const l of list) {
    const d = Math.max(Math.abs(l.pos.x - x), Math.abs(l.pos.y - y));
    if (d <= maxRange && d < bestD) {
      best = l;
      bestD = d;
    }
  }
  return best;
};

let sharedPlaces = "";
let sharedVersion = 0;

/** Every controller and source known, once, as anyone sees it. */
function sharedOf(cache: TickWorldCache): Shared {
  if (cache.shared) return cache.shared;
  const known = cache.known;
  const controllers: WorldNode[] = [];
  const byId: Record<string, WorldNode> = {};
  const srcObs: ObservedNode[] = [];
  const placeIds: string[] = [];
  for (const obs of known) {
    if (obs.kind === "source") {
      srcObs.push(obs);
      continue;
    }
    if (obs.kind !== "controller") continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveCtrl = scan?.controller ?? undefined;
    const pilesHere = scan ? near(scan.dropped, obs.x, obs.y, 3) : EMPTY_ITEMS;
    const storesHere = scan ? near(scan.stores, obs.x, obs.y, 3) : EMPTY_ITEMS;
    const node: WorldNode = {
      id: obs.id,
      kind: "controller",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered(pilesHere, storesHere),
      live: isLive,
      owned: Boolean(liveCtrl ? liveCtrl.my : obs.owned),
      reservedUntil: obs.reservedUntil,
      controller: liveCtrl,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 3) : undefined
    };
    if (obs.invaders) node.heldUntil = obs.takenUntil;
    if (obs.sealed) {
      node.sealed = true;
      node.wall = obs.wall;
    }
    byId[obs.id] = node;
    controllers.push(node);
    placeIds.push(obs.id);
  }

  const sources: WorldNode[] = [];
  const governors = new Map<string, string | undefined>();
  for (const obs of srcObs) {
    if (isGuarded(obs.room) && !isOffered(obs.room)) continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveSrc = scan ? scan.sourcesById[obs.id] : undefined;
    const guarded = obs.energyCapacity === KEEPER_SOURCE_ENERGY;
    const pilesHere = scan ? near(scan.dropped, obs.x, obs.y, guarded ? LOOT_REACH : 2) : EMPTY_ITEMS;
    const storesHere = scan ? near(scan.stores, obs.x, obs.y, 2) : EMPTY_ITEMS;
    const ctrl = obs.controllerNodeId ? byId[obs.controllerNodeId] : undefined;
    const isReserved = Boolean(ctrl && ctrl.reservedUntil && ctrl.reservedUntil > Game.time);
    const sourceCapEt = guarded
      ? KEEPER_SOURCE_RATE
      : ctrl?.owned || isReserved
      ? 10
      : obs.energyCapacity === 1500
      ? 5
      : ctrl && !ctrl.owned
      ? 5
      : 10;
    const node: WorldNode = {
      id: obs.id,
      kind: "source",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered(pilesHere, storesHere),
      live: isLive,
      controllerNodeId: obs.controllerNodeId,
      sourceCapEt,
      source: liveSrc,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 2) : undefined
    };
    if (obs.sealed) {
      node.sealed = true;
      node.wall = obs.wall;
    }
    sources.push(node);
    governors.set(obs.id, obs.controllerNodeId);
    placeIds.push(obs.id);
  }

  const places = placeIds.join();
  if (places !== sharedPlaces) {
    sharedPlaces = places;
    sharedVersion++;
  }
  cache.shared = { controllers, controllersById: byId, sources, governors, version: sharedVersion };
  return cache.shared;
}

/** One owned room's own places: spawn, mineral, relay links, terminal and labs. */
/** Three labs only just boost what a room burns by itself. */
const FOCUS_LABS = 6;

/** The climbing room with boosts for upgraders, the most sources and labs: energy upgrades more there. */
function focusOf(cache: TickWorldCache): string | undefined {
  const fit = cache.owned
    .filter(room => room.name !== cache.realm.leaving)
    .map(room => {
      const { terminalNode, labNode, spawnNode } = placesOf(cache, room);
      const boosted = ["GH", "GH2O", "XGH2O"].some(
        good =>
          (terminalNode?.terminal?.store[good as ResourceConstant] ?? 0) > 0 ||
          labNode?.labs?.some(l => l.mineralType === good)
      );
      const labs = boosted && spawnNode ? labNode?.labs?.length ?? 0 : 0;
      const sources = cache.rooms.get(room.name)?.sources?.length ?? 0;
      return { name: room.name, level: room.controller?.level ?? 0, labs, sources };
    })
    .filter(r => r.labs >= FOCUS_LABS && r.level < 8);
  fit.sort((a, b) => b.level - a.level || b.sources - a.sources || b.labs - a.labs || (a.name < b.name ? -1 : 1));
  return cache.owned.length > 1 ? fit[0]?.name : undefined;
}

function placesOf(cache: TickWorldCache, room: Room): Places {
  const known = cache.places.get(room.name);
  if (known) return known;
  const homeScan = cache.rooms.get(room.name) ?? scanRoom(room, safeGetTerrain(room.name));
  const controller = homeScan.controller;
  const rawSpawns =
    homeScan.activeSpawns ??
    (homeScan.activeSpawns = filterActiveList(room.name, controller, STRUCTURE_SPAWN, room.find(FIND_MY_SPAWNS)));
  const spawns =
    rawSpawns.length > 1
      ? rawSpawns.slice().sort((a, b) => Number(builtSpawn(room.name, a.name)) - Number(builtSpawn(room.name, b.name)))
      : rawSpawns;
  const dropped = homeScan.dropped;
  const containers = homeScan.containers;
  const links = homeScan.links;
  const stores = homeScan.stores;
  const towers = homeScan.activeTowers;
  const refills: Refill[] = [];
  if (!(room.energyAvailable >= room.energyCapacityAvailable)) {
    const refCands = homeScan.refillStructures;
    if (refCands.length > 0) {
      const spawnCap = typeof SPAWN_ENERGY_CAPACITY === "number" ? SPAWN_ENERGY_CAPACITY : undefined;
      const extCap =
        typeof EXTENSION_ENERGY_CAPACITY === "object" && controller
          ? EXTENSION_ENERGY_CAPACITY[controller.level]
          : undefined;
      const spawnStates = homeScan.spawnRefillCount
        ? getActiveMap(
            room.name,
            controller,
            STRUCTURE_SPAWN,
            homeScan.spawnRefillCount,
            homeScan.spawnRefillSum,
            homeScan.spawnRefillSq
          )
        : undefined;
      const extStates = homeScan.extRefillCount
        ? getActiveMap(
            room.name,
            controller,
            STRUCTURE_EXTENSION,
            homeScan.extRefillCount,
            homeScan.extRefillSum,
            homeScan.extRefillSq
          )
        : undefined;
      for (const s of refCands) {
        const isSpawn = s.structureType === STRUCTURE_SPAWN;
        const cap = isSpawn ? spawnCap : extCap;
        const energy = s.store[RESOURCE_ENERGY];
        const needs =
          typeof energy === "number" && typeof cap === "number"
            ? energy < cap
            : s.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
        if (!needs) continue;
        const states = isSpawn ? spawnStates : extStates;
        if (states ? memoActive(s, states) : isActive(s)) refills.push(s);
      }
    }
  }
  if (towers.length > 0) {
    const towerThreshold = raidOn(room.name) ? TOWER_CAPACITY : TOWER_CAPACITY / 2;
    for (const t of towers) {
      if (t.store[RESOURCE_ENERGY] < towerThreshold) refills.push(t);
    }
  }

  const primarySpawn = spawns[0] ?? null;
  const spawnNodeId = primarySpawn ? `spawn:${room.name}` : null;
  const ctrlNodeId = controller ? `ctrl:${controller.id}` : null;
  const homeMineral = homeScan.minerals[0] ?? null;
  const mineralNodeId = homeMineral ? `min:${homeMineral.id}` : null;

  const controllerNode = ctrlNodeId ? sharedOf(cache).controllersById[ctrlNodeId] ?? null : null;

  let spawnNode: WorldNode | null = null;
  if (primarySpawn && spawnNodeId) {
    const primaryPos = primarySpawn.pos;
    const ctrlPos = controller?.pos ?? null;
    const pilesHere = nearer(near(dropped, primaryPos.x, primaryPos.y, 4), primaryPos, ctrlPos, true);
    const storesHere = nearer(near(stores, primaryPos.x, primaryPos.y, 4), primaryPos, ctrlPos, true);
    let stock = 0;
    for (const p of pilesHere) stock += p.amount;
    for (const st of storesHere) stock += st.store[RESOURCE_ENERGY];
    const ctrlLinkId = controllerNode?.link?.id;
    const candidateLinks = ctrlLinkId && links.length > 0 ? links.filter(l => l.id !== ctrlLinkId) : links;
    spawnNode = {
      id: spawnNodeId,
      kind: "spawn",
      room: room.name,
      x: primaryPos.x,
      y: primaryPos.y,
      spots: spotsAt(homeScan, primaryPos) ?? 8,
      edges: {},
      bufferedEnergy: stock,
      live: true,
      spawns,
      terminal: homeScan.terminal,
      refills,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(candidateLinks, primaryPos.x, primaryPos.y, 3)
    };
    spawnNode.post = findTellerPost(
      room.name,
      primarySpawn,
      spawnNode.link,
      storesHere,
      homeScan.obstaclePositions,
      homeScan.rampartPositions
    );
  }

  let mineralNode: WorldNode | null = null;
  if (homeMineral && mineralNodeId) {
    const mt = homeMineral.mineralType;
    const minPiles = near(homeScan.droppedMinerals, homeMineral.pos.x, homeMineral.pos.y, 1).filter(
      p => p.resourceType === mt
    );
    const minStores = near(containers, homeMineral.pos.x, homeMineral.pos.y, 1);
    const bufferedMineral =
      minPiles.reduce((s, p) => s + p.amount, 0) + minStores.reduce((s, st) => s + (st.store[mt] ?? 0), 0);
    let mineralStock = 0;
    for (const st of homeScan.storages) mineralStock += st.store[mt] ?? 0;
    if (homeScan.terminal) mineralStock += homeScan.terminal.store[mt] ?? 0;
    for (const lab of homeScan.labs) mineralStock += lab.store[mt] ?? 0;
    const extractor = homeScan.extractors.find(e => e.pos.x === homeMineral.pos.x && e.pos.y === homeMineral.pos.y);
    mineralNode = {
      id: mineralNodeId,
      kind: "mineral",
      room: room.name,
      x: homeMineral.pos.x,
      y: homeMineral.pos.y,
      spots: spotsAt(homeScan, homeMineral.pos) ?? 0,
      edges: {},
      bufferedEnergy: 0,
      bufferedMineral,
      live: true,
      mineralType: mt,
      mineralAmount: homeMineral.mineralAmount,
      mineralStock,
      mineral: homeMineral,
      extractor,
      mineralPiles: minPiles,
      stores: minStores
    };
  }

  // Any free-standing link is a mid-path relay node: haulers from converging remote corridors drop straight in.
  const attachedLinkIds = new Set<string>();
  if (spawnNode?.link) attachedLinkIds.add(spawnNode.link.id);
  if (controllerNode?.link) attachedLinkIds.add(controllerNode.link.id);
  for (const s of sharedOf(cache).sources) if (s.link) attachedLinkIds.add(s.link.id);
  const relayNodes: WorldNode[] = [];
  for (const lk of links) {
    if (attachedLinkIds.has(lk.id)) continue;
    const rn: WorldNode = {
      id: `relay:${lk.id}`,
      kind: "relay",
      room: room.name,
      x: lk.pos.x,
      y: lk.pos.y,
      spots: 8,
      edges: {},
      bufferedEnergy: lk.store[RESOURCE_ENERGY],
      live: true,
      link: lk,
      piles: near(dropped, lk.pos.x, lk.pos.y, 2)
    };
    relayNodes.push(rn);
  }

  let terminalNode: WorldNode | null = null;
  const desk = homeScan.terminal;
  if (desk) {
    terminalNode = {
      id: `terminal:${desk.id}`,
      kind: "terminal",
      room: room.name,
      x: desk.pos.x,
      y: desk.pos.y,
      spots: 8,
      edges: {},
      bufferedEnergy: desk.store[RESOURCE_ENERGY],
      live: true,
      stores: [desk],
      terminal: desk
    };
  }

  let labNode: WorldNode | null = null;
  const labs = homeScan.activeLabs;
  if (desk && labs.length >= 3 && homeScan.terrain) {
    const { terrain } = homeScan;
    const blocked = getRoomObstacles(homeScan).obstaclePositions;
    const free = (x: number, y: number): boolean => terrain.get(x, y) !== TERRAIN_MASK_WALL && !blocked.has(x * 50 + y);
    const spots = (s: Structure): { x: number; y: number } => ({ x: s.pos.x, y: s.pos.y });
    const posts = findPosts(labs.map(spots), spots(desk), free);
    keepForTender(room.name, posts ?? []);
    if (posts) {
      labNode = {
        id: `lab:${desk.id}`,
        kind: "lab",
        room: room.name,
        x: posts[0].x,
        y: posts[0].y,
        spots: 2,
        edges: {},
        bufferedEnergy: 0,
        live: true,
        terminal: desk,
        labs,
        posts
      };
    }
  }

  const storage = controller?.my ? homeScan.storages[0] : undefined;
  const bankNode: WorldNode | null = storage
    ? {
        id: `bank:${room.name}`,
        kind: "bank",
        room: room.name,
        x: storage.pos.x,
        y: storage.pos.y,
        spots: 8,
        edges: {},
        bufferedEnergy: storage.store[RESOURCE_ENERGY],
        live: true,
        stores: [storage]
      }
    : null;

  const places: Places = { spawnNode, mineralNode, relayNodes, terminalNode, labNode, bankNode };
  cache.places.set(room.name, places);
  return places;
}

interface Sent {
  op: Op;
  toRoom?: string;
  toNodeId?: string;
}
const sentBy = new WeakMap<OpPlan, Sent[]>();

function sentIn(plan: OpPlan): Sent[] {
  let sent = sentBy.get(plan);
  if (!sent) {
    sent = [];
    const ops = plan.ops;
    for (const op of ops) {
      if (op.kind === "send" && (!op.inputs.resource || op.inputs.resource === RESOURCE_ENERGY)) {
        sent.push({ op, toRoom: op.inputs.toRoom });
      } else if (op.kind === "haul") {
        sent.push({ op, toNodeId: op.inputs.toNodeId });
      }
    }
    sentBy.set(plan, sent);
  }
  return sent;
}

interface SentContribution {
  from: string;
  rate: number;
  staffed: number;
}

interface SentIndex {
  plansRef: Record<string, OpPlan> | undefined;
  planRefs: Map<string, OpPlan>;
  indexedRooms: Set<string>;
  byTarget: Map<string, SentContribution[]>;
}

function samePlans(index: SentIndex, plans: Record<string, OpPlan> | undefined): boolean {
  if (index.plansRef !== plans) return false;
  if (!plans) return index.planRefs.size === 0;
  let count = 0;
  for (const key of Object.keys(plans)) {
    count++;
    if (index.planRefs.get(key) !== plans[key]) return false;
  }
  return count === index.planRefs.size;
}

function getSentIndex(cache: TickWorldCache, extraRoom?: string): SentIndex {
  const plans = getOpsPlans();
  const existing = cache.sentIndex;
  if (existing && samePlans(existing, plans) && (!extraRoom || existing.indexedRooms.has(extraRoom))) {
    return existing;
  }
  const indexedRooms = new Set<string>();
  let nodeToRoom: Map<string, string> | undefined;
  const ensureNodeToRoom = (): Map<string, string> => {
    if (nodeToRoom) return nodeToRoom;
    nodeToRoom = new Map();
    const register = (name: string): void => {
      if (indexedRooms.has(name)) return;
      indexedRooms.add(name);
      nodeToRoom!.set(`bank:${name}`, name);
      const r = cache.gameRooms[name];
      if (r) {
        const spawnId = placesOf(cache, r).spawnNode?.id;
        if (spawnId) nodeToRoom!.set(spawnId, name);
      }
    };
    for (const r of cache.owned) register(r.name);
    if (extraRoom) register(extraRoom);
    return nodeToRoom;
  };
  const planRefs = new Map<string, OpPlan>();
  const byTarget = new Map<string, SentContribution[]>();
  if (plans) {
    for (const from of Object.keys(plans)) {
      const plan = plans[from];
      planRefs.set(from, plan);
      const sent = sentIn(plan);
      if (sent.length === 0) continue;
      let crewStats: Map<string, { count: number; carry: number; hasParts: boolean }> | undefined;
      for (const { op, toRoom, toNodeId } of sent) {
        if (op.retiring && toRoom !== undefined) continue;
        const target =
          toRoom !== undefined ? toRoom : toNodeId !== undefined ? ensureNodeToRoom().get(toNodeId) : undefined;
        if (target === undefined || target === from) continue;
        const { rate } = op.score.gives[0];
        let staffed: number;
        let planned = rate;
        if (toRoom !== undefined) {
          staffed = rate;
        } else {
          if (!crewStats) {
            crewStats = new Map<string, { count: number; carry: number; hasParts: boolean }>();
            const creeps = cache.creepsByHome.get(from);
            if (creeps) {
              for (const c of creeps) {
                if (c.spawning) continue;
                const job = c.memory.job;
                if (job === undefined) continue;
                const hasParts = typeof c.getActiveBodyparts === "function";
                let carry = 0;
                if (hasParts) {
                  const parts = c.getActiveBodyparts(CARRY);
                  const move = c.getActiveBodyparts(MOVE);
                  const pace = move > 0 && parts > move ? Math.ceil(parts / move) : 1;
                  carry = (parts * 2) / (pace + 1);
                }
                const prev = crewStats.get(job);
                if (prev) {
                  prev.count++;
                  prev.carry += carry;
                  prev.hasParts = prev.hasParts && hasParts;
                } else {
                  crewStats.set(job, { count: 1, carry, hasParts });
                }
              }
            }
          }
          const st = crewStats.get(op.id);
          const crew = st?.count ?? 0;
          const dist = op.kind === "haul" ? op.inputs.dist : 0;
          const liveRate = st && st.hasParts && dist > 0 ? haulRate(st.carry, dist) : undefined;
          if (liveRate !== undefined) {
            staffed = liveRate;
            planned = op.retiring ? liveRate : Math.max(rate, liveRate);
          } else {
            staffed = (rate * Math.min(crew, op.target)) / Math.max(1, op.target);
            planned = op.retiring ? staffed : rate;
          }
        }
        if (op.retiring && staffed <= 0) continue;
        const list = byTarget.get(target);
        if (list) list.push({ from, rate: planned, staffed });
        else byTarget.set(target, [{ from, rate: planned, staffed }]);
      }
    }
  }
  if (!nodeToRoom) {
    for (const r of cache.owned) indexedRooms.add(r.name);
    if (extraRoom) indexedRooms.add(extraRoom);
  }
  const index: SentIndex = { plansRef: plans, planRefs, indexedRooms, byTarget };
  cache.sentIndex = index;
  return index;
}

/** Hauls from other rooms that end in `room`, with the share of their crew that lives. */
function sentTo(
  cache: TickWorldCache,
  room: string,
  except = room,
  index = getSentIndex(cache, room)
): { plannedEt: number; staffedEt: number } {
  const entries = index.byTarget.get(room);
  if (!entries) return { plannedEt: 0, staffedEt: 0 };
  let plannedEt = 0;
  let staffedEt = 0;
  for (const e of entries) {
    if (e.from === except) continue;
    plannedEt += e.rate;
    staffedEt += e.staffed;
  }
  return { plannedEt, staffedEt };
}

const placeStamp = (n: WorldNode | null): string => (n ? `${n.id}@${n.x}-${n.y}` : "");

function buyingRoomsOf(cache: TickWorldCache): number {
  if (cache.buyingRooms === undefined) {
    let count = 0;
    const owned = cache.owned;
    for (const room of owned) {
      const p = placesOf(cache, room);
      if (p.terminalNode && p.labNode) count++;
    }
    cache.buyingRooms = count;
  }
  return cache.buyingRooms;
}

/** The one graph: every place we own or know of, once. Each room's graph is a view of it. */
export function worldNodes(): Record<string, WorldNode> {
  const world: Record<string, WorldNode> = {};
  if (!tickCache) return world;
  const cache = tickCache;
  const { controllers, sources } = sharedOf(cache);
  for (const n of controllers) world[n.id] = n;
  for (const n of sources) world[n.id] = n;
  for (const name of Object.keys(cache.gameRooms)) {
    const room = cache.gameRooms[name];
    if (!room.controller?.my) continue;
    const p = placesOf(cache, room);
    if (p.spawnNode) world[p.spawnNode.id] = p.spawnNode;
    if (p.mineralNode) world[p.mineralNode.id] = p.mineralNode;
    if (p.terminalNode) world[p.terminalNode.id] = p.terminalNode;
    if (p.labNode) world[p.labNode.id] = p.labNode;
    if (p.bankNode) world[p.bankNode.id] = p.bankNode;
    const relays = p.relayNodes;
    for (const rn of relays) world[rn.id] = rn;
  }
  return world;
}

/** The shared world scan, and with it Memory.opsWorld, refreshed once per tick. */
function worldNow(): TickWorldCache {
  const worldCache = Memory.opsWorld ?? (Memory.opsWorld = {});
  if (
    !tickCache ||
    tickCache.tick !== Game.time ||
    tickCache.gameRooms !== Game.rooms ||
    tickCache.gameCreeps !== Game.creeps ||
    tickCache.memory !== Memory ||
    tickCache.worldCache !== worldCache
  ) {
    tickCache = buildTickCache(worldCache);
  }
  return tickCache;
}

export function hasReachableHub(roomName: string): boolean {
  const { hubs } = worldNow().realm;
  return hubs.some(h => h.room === roomName || trailConnects(roomName, h.room));
}

export interface Outpost {
  gate: Place;
  unseen: string[];
  /** Gates to shards further out that are worth a look, the one not used for longest first. */
  beyond: string[];
}

/** A gate further off leaves a scout too little life for the shard behind it. */
const GATE_DETOUR = 300;

export function readOutposts(onlyGates?: ReadonlySet<string>): Outpost[] {
  worldNow();
  const rooms = roomFacts();
  const out: Outpost[] = [];
  for (const room of Object.keys(rooms)) {
    if (onlyGates && !onlyGates.has(room)) continue;
    const first = rooms[room].gates?.[0];
    if (!first) continue;
    const gate = { room, x: first.x, y: first.y };
    const reach = scoutReach(gate);
    const close = Object.keys(reach).filter(r => reach[r] <= GATE_DETOUR);
    const lastUse = (address: string): number => rooms[address]?.tried ?? 0;
    out.push({
      gate,
      unseen: roomsToSee(gate.room, Object.keys(reach), EMPTY_SET, false),
      beyond: gatesToSee(close).sort((a, b) => lastUse(a) - lastUse(b))
    });
  }
  return out;
}

interface BaseCandidate {
  controller: WorldNode;
  scan: RoomScan;
  site?: ConstructionSite;
  raided: boolean;
  progressing: boolean;
  sourceCount: number;
  level: number;
  energy?: number;
}

function storedEnergyOf(scan: RoomScan): number {
  let total = 0;
  for (const s of scan.allStructures) {
    if (
      s.structureType === STRUCTURE_STORAGE ||
      s.structureType === STRUCTURE_TERMINAL ||
      s.structureType === STRUCTURE_CONTAINER
    ) {
      total += (s as StructureStorage | StructureTerminal | StructureContainer).store.getUsedCapacity(RESOURCE_ENERGY);
    }
  }
  const ruins = typeof FIND_RUINS !== "undefined" ? scan.room.find(FIND_RUINS) : [];
  for (const r of ruins) {
    total += r.store.getUsedCapacity(RESOURCE_ENERGY);
  }
  return total;
}

function energyOfCandidate(candidate: BaseCandidate): number {
  if (candidate.energy === undefined) candidate.energy = storedEnergyOf(candidate.scan);
  return candidate.energy;
}

function pickRebuildRoom(candidates: BaseCandidate[]): BaseCandidate | undefined {
  if (candidates.length <= 1) return candidates[0];
  return candidates.sort((a, b) => {
    if (a.raided !== b.raided) return a.raided ? 1 : -1;
    if (a.progressing !== b.progressing) return a.progressing ? -1 : 1;
    if (a.sourceCount !== b.sourceCount) return b.sourceCount - a.sourceCount;
    if (a.level !== b.level) return b.level - a.level;
    const energyDiff = energyOfCandidate(b) - energyOfCandidate(a);
    if (energyDiff !== 0) return energyDiff;
    return a.controller.room < b.controller.room ? -1 : a.controller.room > b.controller.room ? 1 : 0;
  })[0];
}

/** Our first room on this shard, with or without its spawn. */
export function readBase(): {
  controller: WorldNode;
  sources: WorldNode[];
  site?: ConstructionSite;
  standing: boolean;
  rooms: number;
} | null {
  const cache = worldNow();
  if (cache.owned.length === 0) return null;
  const { controllers, sources } = sharedOf(cache);
  const { hubs } = cache.realm;
  const mine = controllers.filter(c => c.controller?.my);
  const standing = hubs.length > 0;
  let chosen: { controller: WorldNode; site?: ConstructionSite } | undefined;
  if (standing) {
    const ctrl = mine.find(c => c.room === hubs[0].room);
    const scan = ctrl && cache.rooms.get(ctrl.room);
    if (ctrl && scan) {
      chosen = {
        controller: ctrl,
        site: getRoomSites(scan).find(s => s.structureType === STRUCTURE_SPAWN)
      };
    }
  } else {
    const candidates: BaseCandidate[] = [];
    for (const ctrl of mine) {
      const scan = cache.rooms.get(ctrl.room);
      if (!scan) continue;
      const spawnSites = getRoomSites(scan).filter(s => s.structureType === STRUCTURE_SPAWN);
      const spawnSite = spawnSites.find(s => s.progress > 0) ?? spawnSites[0];
      candidates.push({
        controller: ctrl,
        scan,
        site: spawnSite,
        raided: Boolean(raidOn(ctrl.room)),
        progressing: Boolean(spawnSite && spawnSite.progress > 0),
        sourceCount: sources.filter(s => s.room === ctrl.room).length,
        level: ctrl.controller?.level ?? 0
      });
    }
    chosen = pickRebuildRoom(candidates);
  }
  if (!chosen) return null;
  const { controller, site } = chosen;
  return {
    controller,
    sources: sources.filter(s => s.room === controller.room),
    site,
    standing,
    rooms: mine.length
  };
}

/** The free rooms a claimer could reach from `gate`, by the rule colonies are chosen by. */
function landsFrom(gate: Place): { ctrl: ObservedNode; sources: number; walk: number }[] {
  const { known } = hydrateWorld(Memory.opsWorld ?? {});
  const reachable = known
    .filter(o => o.kind === "controller" && canClaim(o) && !o.sealed)
    .map(ctrl => ({
      ctrl,
      sources: known.filter(s => s.kind === "source" && s.controllerNodeId === ctrl.id).length,
      walk: claimTrail(gate, ctrl, CLAIM_RANGE, false, ctrl.wall ? ctrl.wall.x * 50 + ctrl.wall.y : -1) ?? Infinity,
      rank: Memory.roomRanks?.[ctrl.room]?.mean
    }))
    .filter(l => l.walk < CREEP_CLAIM_LIFE_TIME - 1);
  const useRank = reachable.every(hasRank);
  return reachable
    .map(l => ({
      ...l,
      worth: claimWorth(
        { sources: l.sources, danger: dangerIn(l.ctrl.room), rank: useRank ? l.rank : undefined },
        l.walk
      )
    }))
    .filter(l => l.worth > 0)
    .sort((a, b) => b.worth - a.worth);
}

/** The controller a claimer from `gate` goes to. */
export function bestLand(gate: Place): WorldNode | undefined {
  const [best] = landsFrom(gate);
  return best && sharedOf(worldNow()).controllers.find(c => c.id === best.ctrl.id);
}

/** What the shards beyond `gate` need to know. */
export function newsOf({ gate, unseen, beyond }: Outpost): News {
  const to = shardsBeyond(roomFacts()[gate.room]?.gates);
  const ours = readBase();
  const base: Base | undefined = ours
    ? {
        room: ours.controller.room,
        standing: ours.standing,
        rooms: ours.rooms,
        walk: ours.standing ? 0 : claimTrail(gate, ours.controller, CLAIM_RANGE, false) ?? Infinity,
        spots: ours.sources.map(s => s.spots)
      }
    : undefined;
  if (base?.standing) {
    return { room: gate.room, unseen: hasReachableHub(gate.room) ? 0 : unseen.length, to, lands: [], base };
  }
  const lands = landsFrom(gate).slice(0, LANDS_TOLD);
  return {
    room: gate.room,
    unseen: unseen.length,
    beyond: beyond.length,
    to,
    lands: lands.map(({ ctrl, sources, walk }) => ({ room: ctrl.room, sources, walk })),
    ...(base ? { base } : {})
  };
}

const SAME_SHARD_ROOM = /^[WE]\d+[NS]\d+$/;

const observerRange = (): number => (typeof OBSERVER_RANGE !== "undefined" ? OBSERVER_RANGE : 10);

const canObserve = (from: string, target: string, range: number): boolean => {
  if (from === target || !SAME_SHARD_ROOM.test(from) || !SAME_SHARD_ROOM.test(target)) return false;
  const dist = Game.map?.getRoomLinearDistance?.(from, target);
  return dist !== undefined && Number.isFinite(dist) && dist <= range;
};

interface SweepCandidate {
  room: string;
  highway: number;
  dist: number;
}

const OBSERVER_SWEEP_STALE = 2000;
const OBSERVER_SWEEP_BUCKET = 5000;
const OBSERVER_SWEEP_CPU_SHARE = 0.7;
const sweepCandidatesCache = new Map<string, SweepCandidate[]>();

const formatRoomName = (rx: number, ry: number): string =>
  `${rx >= 0 ? `E${rx}` : `W${-rx - 1}`}${ry >= 0 ? `S${ry}` : `N${-ry - 1}`}`;

const isHighwayXY = (rx: number, ry: number): boolean => {
  const ax = rx >= 0 ? rx : -rx - 1;
  const ay = ry >= 0 ? ry : -ry - 1;
  return ax % 10 === 0 || ay % 10 === 0;
};

function sweepCandidatesFor(origin: string, range: number): SweepCandidate[] {
  const key = `${origin}:${range}`;
  const cached = sweepCandidatesCache.get(key);
  if (cached) return cached;
  if (!SAME_SHARD_ROOM.test(origin) || range <= 0) {
    sweepCandidatesCache.set(key, []);
    return [];
  }
  const { rx, ry } = roomXY(origin);
  const out: SweepCandidate[] = [];
  for (let dx = -range; dx <= range; dx++) {
    for (let dy = -range; dy <= range; dy++) {
      if (dx === 0 && dy === 0) continue;
      const tx = rx + dx;
      const ty = ry + dy;
      out.push({
        room: formatRoomName(tx, ty),
        highway: isHighwayXY(tx, ty) ? 1 : 0,
        dist: Math.max(Math.abs(dx), Math.abs(dy))
      });
    }
  }
  out.sort((a, b) => a.highway - b.highway || a.dist - b.dist || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0));
  sweepCandidatesCache.set(key, out);
  return out;
}

const hasSpareSweepCpu = (): boolean => {
  const cpu = Game.cpu;
  if (typeof cpu?.bucket === "number" && cpu.bucket < OBSERVER_SWEEP_BUCKET) return false;
  if (
    typeof cpu?.limit === "number" &&
    typeof cpu?.getUsed === "function" &&
    cpu.getUsed() >= cpu.limit * OBSERVER_SWEEP_CPU_SHARE
  ) {
    return false;
  }
  return true;
};

let statusCacheToken: unknown = null;
let statusCacheEpoch = -1;
const normalStatusCache = new Map<string, boolean>();

const isNormalSweepRoom = (room: string): boolean => {
  if (typeof Game.map?.getRoomStatus !== "function") return true;
  const token = mapCacheToken();
  const epoch = Math.floor((typeof Game.time === "number" ? Game.time : 0) / 100);
  if (token !== statusCacheToken || epoch !== statusCacheEpoch) {
    statusCacheToken = token;
    statusCacheEpoch = epoch;
    normalStatusCache.clear();
  }
  let ok = normalStatusCache.get(room);
  if (ok === undefined) {
    ok = Game.map.getRoomStatus(room)?.status === "normal";
    normalStatusCache.set(room, ok);
  }
  return ok;
};

function ownedRoomNamesOf(cache: TickWorldCache): Set<string> {
  if (!cache.ownedRoomNames) {
    const s = new Set<string>();
    for (const r of cache.owned) s.add(r.name);
    cache.ownedRoomNames = s;
  }
  return cache.ownedRoomNames;
}

function watchedToSeeOf(cache: TickWorldCache): string[] {
  if (!cache.watchedToSee) {
    const out: string[] = [];
    const owners = Object.keys(cache.realm.watchedBy).sort();
    for (const owner of owners) {
      for (const target of cache.realm.watchedBy[owner]) {
        if (target !== owner && needsLook(target, cache.expired)) out.push(target);
      }
    }
    cache.watchedToSee = out;
  }
  return cache.watchedToSee;
}

function idleSweepTargets(
  origin: string,
  range: number,
  ownedRooms: ReadonlySet<string>,
  observerCount: number
): string[] {
  const maxTargets = Math.max(8, observerCount + 4);
  const facts = roomFacts();
  const now = Game.time;
  const eligible: { room: string; seenTier: number; seenAt: number; highway: number; dist: number }[] = [];
  let bestCount = 0;
  for (const c of sweepCandidatesFor(origin, range)) {
    if (c.room === origin || Game.rooms[c.room] || ownedRooms.has(c.room)) continue;
    const rawSeen = facts[c.room]?.seen;
    const seenAt = typeof rawSeen === "number" && Number.isFinite(rawSeen) ? rawSeen : undefined;
    if (seenAt !== undefined && now - seenAt < OBSERVER_SWEEP_STALE) continue;
    if (!canObserve(origin, c.room, range) || !isNormalSweepRoom(c.room)) continue;
    eligible.push({
      room: c.room,
      seenTier: seenAt === undefined ? 0 : 1,
      seenAt: seenAt ?? -1,
      highway: c.highway,
      dist: c.dist
    });
    if (c.highway === 0 && seenAt === undefined) {
      bestCount++;
      if (bestCount >= maxTargets) break;
    }
  }
  eligible.sort(
    (a, b) =>
      a.seenTier - b.seenTier ||
      a.seenAt - b.seenAt ||
      a.highway - b.highway ||
      a.dist - b.dist ||
      (a.room < b.room ? -1 : a.room > b.room ? 1 : 0)
  );
  return eligible.slice(0, maxTargets).map(e => e.room);
}

/** Rooms where creeps of ours dig or settle: what lies there on the ground is their own work. */
function worksites(cache: TickWorldCache): Set<string> {
  const rooms = new Set(Object.values(cache.realm.colonies).map(c => c.room));
  for (const { ops } of Object.values(getOpsPlans())) {
    for (const op of ops) {
      const room = op.kind === "mine" ? cache.worldCache[op.inputs.sourceNodeId]?.room : undefined;
      if (room) rooms.add(room);
    }
  }
  return rooms;
}

/** Energy free to take in the rooms this one looks after, and the walk to it. */
function readSpoils(cache: TickWorldCache, home: Place): Record<string, Spoils> {
  const facts = roomFacts();
  let byLookout = cache.hoardsByLookout;
  if (!byLookout) {
    byLookout = new Map<string, string[]>();
    for (const room of Object.keys(facts)) {
      if (!facts[room].hoards) continue;
      const lookout = cache.realm.lookoutOf[room];
      if (!lookout) continue;
      const list = byLookout.get(lookout);
      if (list) list.push(room);
      else byLookout.set(lookout, [room]);
    }
    cache.hoardsByLookout = byLookout;
  }
  const candidates = byLookout.get(home.room);
  const spoils: Record<string, Spoils> = {};
  if (!candidates) return spoils;
  let ours: Set<string> | undefined;
  for (const room of candidates) {
    const { hoards, seen = 0 } = facts[room];
    if (!hoards) continue;
    if (isClosed(room) || isGuarded(room) || raidOn(room)) continue;
    ours = ours ?? worksites(cache);
    const free = ours.has(room) ? hoards.filter(h => h.left) : hoards;
    const finds = free.map(h => ({ ...hoardNow(h, Game.time - seen, Game.time), x: h.x, y: h.y }));
    const energy = finds.reduce((sum, f) => sum + f.energy, 0);
    const refillEt = finds.reduce((sum, f) => sum + f.refillEt, 0);
    if ((energy < LEAST_SPOILS && refillEt === 0) || wayRaided(home.room, room)) continue;
    const { x, y } = finds.reduce((best, f) => (f.energy > best.energy ? f : best));
    const dist = askPath(home, { room, x, y }, 1, false)?.walk?.dist;
    if (dist === undefined) continue;
    const scan = cache.rooms.get(room);
    const isFree = ({ pos }: { pos: RoomPosition }): boolean => free.some(h => h.x === pos.x && h.y === pos.y);
    const node: WorldNode = {
      id: `spoils:${room}`,
      kind: "bank",
      room,
      x,
      y,
      spots: 1,
      edges: {},
      bufferedEnergy: energy,
      ...(scan
        ? {
            live: true,
            piles: scan.dropped.filter(isFree),
            stores: openStores({ room: scan.room, structures: scan.allStructures }).filter(
              isFree
            ) as WorldNode["stores"]
          }
        : {})
    };
    spoils[room] = { node, energy, refillEt, dist };
  }
  return spoils;
}

const HUB_LEND_RANGE = 2;

export function pickPreRcl6Hub(
  rooms: Record<string, Room | undefined>,
  ranks?: Record<string, { mean: number }>
): string | undefined {
  const owned: { name: string; rcl: number; progress: number; hasTerminal: boolean; labs: number; rank: number }[] = [];
  for (const name of Object.keys(rooms)) {
    const r = rooms[name];
    if (!r || !r.controller?.my) continue;
    const rcl = r.controller.level ?? 0;
    const hasTerminal = Boolean(r.terminal?.my);
    const labs =
      typeof r.find === "function"
        ? r.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LAB }).length
        : 0;
    if (rcl >= 6 && hasTerminal && labs >= 3) return undefined;
    owned.push({
      name,
      rcl,
      progress: r.controller.progress ?? 0,
      hasTerminal,
      labs,
      rank: ranks?.[name]?.mean ?? 0
    });
  }
  const candidates = owned.filter(r => r.rcl === 5 || (r.rcl === 6 && (!r.hasTerminal || r.labs < 3)));
  if (candidates.length === 0) return undefined;
  let best: { name: string; neighbors: number; rank: number; rcl: number; progress: number } | undefined;
  for (const c of candidates) {
    const neighbors = owned.filter(
      o => o.name !== c.name && o.rcl < 8 && roomsApart(c.name, o.name) <= HUB_LEND_RANGE
    ).length;
    if (neighbors === 0) continue;
    const entry = { name: c.name, neighbors, rank: c.rank, rcl: c.rcl, progress: c.progress };
    if (
      !best ||
      entry.neighbors > best.neighbors ||
      (entry.neighbors === best.neighbors && entry.rank > best.rank) ||
      (entry.neighbors === best.neighbors && entry.rank === best.rank && entry.rcl > best.rcl) ||
      (entry.neighbors === best.neighbors &&
        entry.rank === best.rank &&
        entry.rcl === best.rcl &&
        entry.progress > best.progress) ||
      (entry.neighbors === best.neighbors &&
        entry.rank === best.rank &&
        entry.rcl === best.rcl &&
        entry.progress === best.progress &&
        entry.name < best.name)
    ) {
      best = entry;
    }
  }
  return best?.name;
}

export function foreignEnergyDemand(
  otherRoom: Room | undefined,
  otherPlan: Pick<OpPlan, "expectedMinedEt"> | undefined,
  market?: Market,
  preRcl6Hub?: string
): EnergyDemand | undefined {
  if (!otherRoom || !otherRoom.controller?.my) return undefined;
  const rcl = otherRoom.controller.level ?? 0;
  if (rcl < 5 || rcl >= 8) return undefined;
  const hasTerminal = Boolean(otherRoom.terminal?.my);
  const hasFind = typeof otherRoom.find === "function";
  const labs = hasFind
    ? otherRoom.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LAB }).length
    : 0;
  const spawns = hasFind
    ? otherRoom.find(FIND_MY_SPAWNS).length
    : 1;
  const isPreRcl6Hub = preRcl6Hub !== undefined && otherRoom.name === preRcl6Hub && (rcl === 5 || (rcl === 6 && (!hasTerminal || labs < 3)));
  const milestoneSites = hasFind
    ? otherRoom.find(FIND_MY_CONSTRUCTION_SITES, {
        filter: s =>
          s.structureType === STRUCTURE_TERMINAL ||
          s.structureType === STRUCTURE_LAB ||
          s.structureType === STRUCTURE_SPAWN
      })
    : [];
  const openMilestoneBuildProgress = milestoneSites.reduce(
    (sum, s) => sum + Math.max(0, (s.progressTotal ?? 0) - (s.progress ?? 0)),
    0
  );
  const pendingMilestoneBuild =
    openMilestoneBuildProgress > 0 && ((rcl === 6 && (!hasTerminal || labs < 3)) || (rcl === 7 && (spawns < 2 || labs < 6)));
  if (!isPreRcl6Hub && !pendingMilestoneBuild && (rcl < 6 || !hasTerminal || labs < 3)) return undefined;
  const ownEnergyEt = otherPlan
    ? otherPlan.expectedMinedEt
    : hasFind
    ? otherRoom.find(FIND_SOURCES).length * SOURCE_RATE
    : 0;
  const milestoneTargetRcl: 6 | 7 | undefined =
    isPreRcl6Hub || (pendingMilestoneBuild && rcl === 6) ? 6 : pendingMilestoneBuild && rcl === 7 ? 7 : undefined;
  const demand = roomEnergyDemand({
    rcl,
    labs,
    hasTerminal,
    spawns,
    openMilestoneBuildProgress,
    ...(milestoneTargetRcl ? { milestoneTargetRcl } : {}),
    ownEnergyEt,
    market
  });
  return demand.capEt > 0 ? demand : undefined;
}

export function buildNodeGraph(room: Room): NodeGraph {
  // 1. Everything seen this tick, shared by all rooms.
  const cache = worldNow();
  // 2. Gather live objects for the anchor (owned) room from the per-tick scan.
  const homeScan = cache.rooms.get(room.name) ?? scanRoom(room, safeGetTerrain(room.name));
  const controller = homeScan.controller;
  const rawSpawns =
    homeScan.activeSpawns ??
    (homeScan.activeSpawns = filterActiveList(room.name, controller, STRUCTURE_SPAWN, room.find(FIND_MY_SPAWNS)));
  const spawns =
    rawSpawns.length > 1
      ? rawSpawns.slice().sort((a, b) => Number(builtSpawn(room.name, a.name)) - Number(builtSpawn(room.name, b.name)))
      : rawSpawns;
  const sources = homeScan.sources;
  const allStructures = homeScan.allStructures;
  const containers = homeScan.containers;
  const towers = homeScan.activeTowers;
  const primarySpawn = spawns[0] ?? null;
  const primaryPos = primarySpawn ? primarySpawn.pos : null;
  const places = placesOf(cache, room);
  const shared = sharedOf(cache);
  const ctrlNodeId = controller ? `ctrl:${controller.id}` : null;
  const { realm, atOnce } = cache;
  const settling = realm.colonies[room.name]?.room;
  const claimMineList = realm.claimMine[room.name];
  const coreClearList = realm.coreClear[room.name];
  const claimMineRooms = claimMineList && claimMineList.length > 0 ? new Set<string>() : EMPTY_SET;
  const coreClearRooms = coreClearList && coreClearList.length > 0 ? new Set<string>() : EMPTY_SET;
  const claimed: Set<string> =
    claimMineRooms !== EMPTY_SET || coreClearRooms !== EMPTY_SET ? new Set<string>() : (EMPTY_SET as Set<string>);
  if (claimMineList && claimMineRooms !== EMPTY_SET) {
    const cmSet = claimMineRooms as Set<string>;
    for (const t of claimMineList) {
      const rn = t.room;
      cmSet.add(rn);
      claimed.add(rn);
    }
  }
  if (coreClearList && coreClearRooms !== EMPTY_SET) {
    const ccSet = coreClearRooms as Set<string>;
    for (const rn of coreClearList) {
      ccSet.add(rn);
      claimed.add(rn);
    }
  }

  // 3. Which places are joined, and how far apart they are.
  const mined = cache.minedBy.get(room.name) ?? EMPTY_ITEMS;
  const minedIds: ReadonlySet<string> = mined.length > 0 ? new Set(mined) : EMPTY_SET;
  const ownController: WorldNode | null = ctrlNodeId ? shared.controllersById[ctrlNodeId] ?? null : null;
  const ownPlaces: (WorldNode | null)[] = [places.spawnNode, places.mineralNode];
  for (const rn of places.relayNodes) ownPlaces.push(rn);
  ownPlaces.push(places.terminalNode, places.labNode);
  const foreign: { node: WorldNode; room: string; isDesk: boolean }[] = [];
  if (places.spawnNode && places.bankNode) {
    for (const other of cache.owned) {
      if (other.name === room.name) continue;
      const { bankNode, spawnNode: theirSpawn, terminalNode: theirTerm } = placesOf(cache, other);
      const theirs = bankNode ?? theirSpawn;
      if (theirs) foreign.push({ node: theirs, room: other.name, isDesk: false });
      if (places.terminalNode && theirTerm) foreign.push({ node: theirTerm, room: other.name, isDesk: true });
    }
  }
  const hasSpawn = Boolean(places.spawnNode);
  const roomReachMemo = new Map<string, boolean>();
  const canReachRoom = (r: string): boolean => {
    if (r === room.name || !hasSpawn || r === settling || claimed.has(r)) return true;
    let ok = roomReachMemo.get(r);
    if (ok === undefined) {
      ok = mayTradeConnect(room.name, r) || mayTradeConnect(r, room.name);
      roomReachMemo.set(r, ok);
    }
    return ok;
  };
  let minedCtrlIds: Set<string> | undefined;
  if (mined.length > 0) {
    for (const m of mined) {
      const cid = shared.governors.get(m);
      if (cid) (minedCtrlIds ??= new Set<string>()).add(cid);
    }
  }
  const controllersInView: WorldNode[] = [];
  for (const c of shared.controllers) {
    if (canReachRoom(c.room) || Boolean(minedCtrlIds?.has(c.id))) controllersInView.push(c);
  }
  const sourcesInView: WorldNode[] = [];
  for (const s of shared.sources) {
    const isMinedHere = minedIds.has(s.id);
    if ((!(denRooms.has(s.room) || inKeeperCentre(s.room)) || isMinedHere) && (isMinedHere || canReachRoom(s.room))) {
      sourcesInView.push(s);
    }
  }
  const remoteMineralNodes: WorldNode[] = [];
  for (const name in realm.hunts) {
    if (realm.hunts[name].home !== room.name) continue;
    const skScan = cache.rooms.get(name);
    if (!skScan || skScan.minerals.length === 0 || skScan.extractors.length === 0) continue;
    for (const min of skScan.minerals) {
      const extractor = skScan.extractors.find(e => e.pos.x === min.pos.x && e.pos.y === min.pos.y);
      if (!extractor) continue;
      const mt = min.mineralType;
      const minPiles = near(skScan.droppedMinerals, min.pos.x, min.pos.y, 1).filter(p => p.resourceType === mt);
      const minStores = near(skScan.containers, min.pos.x, min.pos.y, 1);
      const bufferedMineral =
        minPiles.reduce((s, p) => s + p.amount, 0) + minStores.reduce((s, st) => s + (st.store[mt] ?? 0), 0);
      let mineralStock = 0;
      for (const st of homeScan.storages) mineralStock += st.store[mt] ?? 0;
      if (homeScan.terminal) mineralStock += homeScan.terminal.store[mt] ?? 0;
      for (const lab of homeScan.labs) mineralStock += lab.store[mt] ?? 0;
      remoteMineralNodes.push({
        id: `min:${min.id}`,
        kind: "mineral",
        room: name,
        x: min.pos.x,
        y: min.pos.y,
        spots: spotsAt(skScan, min.pos) ?? 0,
        edges: {},
        bufferedEnergy: 0,
        bufferedMineral,
        live: true,
        mineralType: mt,
        mineralAmount: min.mineralAmount,
        mineralStock,
        mineral: min,
        extractor,
        mineralPiles: minPiles,
        stores: minStores
      });
    }
  }
  const inView: WorldNode[] = [];
  if (places.spawnNode) inView.push(places.spawnNode);
  for (const c of controllersInView) inView.push(c);
  for (const s of sourcesInView) inView.push(s);
  for (let i = 1; i < ownPlaces.length; i++) {
    const n = ownPlaces[i];
    if (n !== null) inView.push(n);
  }
  for (const m of remoteMineralNodes) inView.push(m);
  for (const f of foreign) {
    if (canReachRoom(f.room)) inView.push(f.node);
  }
  const shardHasDoors = hasDoors();
  let anyLocalDoors = shardHasDoors && doorsNear(room.name);
  let hasCentreInView = inKeeperCentre(room.name);
  for (const item of inView) {
    const r = item.room;
    if (shardHasDoors && !anyLocalDoors && doorsNear(r)) anyLocalDoors = true;
    if (!hasCentreInView && inKeeperCentre(r)) hasCentreInView = true;
  }
  const stampParts: (string | number | null | undefined)[] = [anyLocalDoors ? 1 : 0, settling];
  for (const rn of claimed) stampParts.push(rn);
  stampParts.push("|");
  for (const m of mined) stampParts.push(m);
  stampParts.push("|", ctrlNodeId);
  for (const n of inView) {
    stampParts.push(n.kind === "source" ? `${placeStamp(n)}>${n.controllerNodeId ?? ""}` : placeStamp(n));
  }
  const stamp = stampParts.join();
  const walkStampParts: (string | number | null | undefined)[] = [
    anyLocalDoors ? doorKey() : "",
    claimed.size > 0 || settling
      ? `${limitChanges.length}:${activeRaidStamp()}:${Math.floor(Game.time / LOOK_AGAIN)}`
      : ""
  ];
  for (const rn of denRooms) {
    if (canReachRoom(rn)) walkStampParts.push(rn);
  }
  walkStampParts.push("|");
  for (const rn of heldDens) {
    if (hasCentreInView || canReachRoom(rn)) walkStampParts.push(rn);
  }
  const walkStamp = walkStampParts.join();
  let inViewById: Map<string, WorldNode> | undefined;
  const nodeOf = (id: string): WorldNode | undefined => {
    if (!inViewById) {
      const m = new Map<string, WorldNode>();
      for (const n of inView) m.set(n.id, n);
      inViewById = m;
    }
    return inViewById.get(id);
  };
  const { legs, joined, sides } = wire(
    stamp,
    walkStamp,
    () => {
      const len = inView.length;
      const stops = new Array<Stop>(len);
      let ctrlStop: Stop | null = null;
      for (let i = 0; i < len; i++) {
        const st = stopOf(inView[i]);
        stops[i] = st;
        if (ctrlStop === null && st.id === ctrlNodeId) ctrlStop = st;
      }
      const governors = shared.governors;
      return {
        home: room.name,
        stops,
        spawn: places.spawnNode && stops[0],
        controller: ctrlStop,
        isMined: id => minedIds.has(id),
        controllerOf: id => governors.get(id),
        settling,
        claimed
      };
    },
    room.name,
    settling,
    claimed,
    atOnce,
    leg => {
      if (leg.minor || !hasRoads(leg, cache.rooms)) return true;
      const a = nodeOf(leg.a.id);
      const b = nodeOf(leg.b.id);
      return !a || !b || Boolean(crossingOf(goalOf(a), goalOf(b), tradePast(a, b), atOnce)?.fresh);
    }
  );

  // 4. This room's view of the places it is joined to.
  const nodes: Record<string, WorldNode> = {};
  const viewOf = (n: WorldNode): WorldNode => (nodes[n.id] = { ...n, edges: {} });
  const viewsOf = (list: (WorldNode | null)[]): WorldNode[] => {
    const out: WorldNode[] = [];
    for (const n of list) {
      if (n !== null && joined.has(n.id)) out.push(viewOf(n));
    }
    return out;
  };

  const spawnNode = places.spawnNode && joined.has(places.spawnNode.id) ? viewOf(places.spawnNode) : null;
  const sentIndex = spawnNode || foreign.length > 0 ? getSentIndex(cache, room.name) : undefined;
  if (spawnNode) spawnNode.inflowEt = sentTo(cache, room.name, room.name, sentIndex).staffedEt;
  const hub = primarySpawn?.pos ?? null;
  const controllerNodes = viewsOf(controllersInView);
  const controllerNode = ownController ? nodes[ownController.id] ?? null : null;
  if (controllerNode) {
    const here = { x: controllerNode.x, y: controllerNode.y, roomName: room.name };
    controllerNode.piles = nearer(controllerNode.piles ?? [], here, hub, false);
    controllerNode.stores = nearer(controllerNode.stores ?? [], here, hub, false);
    controllerNode.bufferedEnergy = buffered(controllerNode.piles, controllerNode.stores);
  }
  const sourceNodes = viewsOf(sourcesInView);
  const mineralNode = places.mineralNode && joined.has(places.mineralNode.id) ? viewOf(places.mineralNode) : null;
  const remoteMinerals = viewsOf(remoteMineralNodes);
  const relayNodes = viewsOf(places.relayNodes);
  const terminalNode = places.terminalNode && joined.has(places.terminalNode.id) ? viewOf(places.terminalNode) : null;
  const labNode = places.labNode && joined.has(places.labNode.id) ? viewOf(places.labNode) : null;
  const banks: WorldNode[] = [];
  const terminalTargets: WorldNode[] = [];
  const allPlans = foreign.length > 0 ? getOpsPlans() : {};
  const demandMarket = foreign.length > 0 ? marketHistory() : undefined;
  const hasDemandMarket = demandMarket !== undefined && creditWorth(demandMarket) !== null;
  const preRcl6Hub =
    foreign.length > 0 && typeof Game !== "undefined" && Game.rooms
      ? pickPreRcl6Hub(Game.rooms, typeof Memory !== "undefined" ? Memory.roomRanks : undefined)
      : undefined;
  for (const { node, room: other, isDesk } of foreign) {
    if (other === realm.leaving) continue;
    if (!isDesk && !joined.has(node.id)) continue;
    const { plannedEt: inflowEt } = sentTo(cache, other, room.name, sentIndex);
    const otherRoom = typeof Game !== "undefined" ? Game.rooms?.[other] : undefined;
    const energyDemand = foreignEnergyDemand(
      otherRoom,
      allPlans[other],
      hasDemandMarket ? { usual: demandMarket!.usual, bids: () => [] } : undefined,
      preRcl6Hub
    );
    (isDesk ? terminalTargets : banks).push(
      Object.assign(viewOf(node), { inflowEt, ...(energyDemand ? { energyDemand } : {}) })
    );
  }

  const roadPositions = homeScan.roadPositions;
  const { obstaclePositions, obsSig: homeObsSig } = homeScan;
  const homeName = room.name;
  const goals = cache.goals;
  let pending = realm.pending;
  const hasUnsettled = unsettled.size > 0 && !atOnce;
  const primaryWalks: Record<string, number> = {};
  for (const leg of legs) {
    const bare = leg.edge;
    if (!bare) continue;
    const a = nodes[leg.a.id];
    const b = nodes[leg.b.id];
    if (!a || !b) continue;
    const edge =
      leg.minor && hasUnsettled
        ? unpavedEdge(bare)
        : paveLeg(leg, a, b, homeScan, homeName, homeObsSig, cache.rooms, goals, atOnce);
    if (edge) a.edges[b.id] = edge;
    if (a === spawnNode) primaryWalks[b.id] = bare.dist;
    if (leg.guessed || (!leg.minor && leg.paved?.way === "unknown")) pending = true;
  }
  if (pending) unsettled.add(room.name);
  else unsettled.delete(room.name);

  const colony = realm.colonies[room.name];
  const mineable = mineableIn(sourceNodes, realm.miningRoomOf, room.name);
  const ours = new Set<string>();
  for (const s of mineable) ours.add(s.room);
  ours.add(room.name);
  if (colony) ours.add(colony.room);
  const raids: Record<string, Raid> = {};
  for (const name of ours) {
    const raid = raidOn(name);
    if (raid) raids[name] = raid;
  }
  const cutOff: Record<string, true> = {};
  const heldRemotes = realm.heldRemotes[room.name] ?? EMPTY_ITEMS;
  for (const name of ours) if (wayRaided(room.name, name)) cutOff[name] = true;
  for (const h of heldRemotes) {
    if (!(h.room in cutOff) && wayRaided(room.name, h.room)) cutOff[h.room] = true;
  }
  const hasActiveMine = (targetRoom: string): boolean => {
    let ids: Set<string> | undefined;
    for (const s of sourceNodes) {
      if (s.room === targetRoom) (ids ??= new Set<string>()).add(s.id);
    }
    if (!ids) return false;
    const ops = getOpsPlans()[room.name]?.ops;
    if (ops) {
      for (const op of ops) {
        if (op.kind === "mine" && ids.has(op.inputs.sourceNodeId)) return true;
      }
    }
    const homeCreeps = cache.creepsByHome.get(room.name) ?? EMPTY_ITEMS;
    for (const c of homeCreeps) {
      const job = c.memory.job ?? "";
      if (job.startsWith("mine:") && ids.has(job.slice(5))) return true;
    }
    return false;
  };
  let heldRemoteRooms: ReadonlySet<string> = EMPTY_SET;
  if (heldRemotes.length > 0) {
    const s = new Set<string>();
    for (const h of heldRemotes) s.add(h.room);
    heldRemoteRooms = s;
  }
  const canAffordClaim = (homeScan.room.energyCapacityAvailable ?? 0) >= CLAIMER_COST;
  const cores: Record<string, { x: number; y: number; hits: number }> = {};
  for (const [name, core] of cache.cores) {
    if (
      name === room.name ||
      ours.has(name) ||
      coreClearRooms.has(name) ||
      (canAffordClaim && heldRemoteRooms.has(name) && !cutOff[name]) ||
      (realm.lookoutOf[name] === room.name && hasActiveMine(name))
    ) {
      cores[name] = core;
    }
  }

  if (spawnNode) {
    const walks: Record<string, Record<string, number>> = {};
    if (spawns.length <= 1) {
      if (primarySpawn) walks[primarySpawn.name] = primaryWalks;
    } else {
      const mineableIds = new Set<string>();
      const mineableCtrlIds = new Set<string>();
      for (const s of mineable) {
        mineableIds.add(s.id);
        if (s.controllerNodeId) mineableCtrlIds.add(s.controllerNodeId);
      }
      for (const h of heldRemotes) mineableCtrlIds.add(h.controllerNodeId);
      for (const s of spawns) {
        if (s === primarySpawn) {
          walks[s.name] = primaryWalks;
          continue;
        }
        const sp = s.pos;
        const from: Stop = { id: `spawnat:${s.name}`, kind: "spawn", room: room.name, x: sp.x, y: sp.y };
        const side = sides[s.name] ?? (sides[s.name] = {});
        const steps: Record<string, number> = {};
        for (const id in nodes) {
          const n = nodes[id];
          if (
            n.room !== room.name &&
            n.room !== settling &&
            !(n.room in raids) &&
            !(n.room in cores) &&
            !claimMineRooms.has(n.room) &&
            !mineableIds.has(n.id) &&
            n.kind !== "mineral" &&
            !(n.kind === "controller" && mineableCtrlIds.has(n.id))
          ) {
            continue;
          }
          let leg = side[n.id];
          if (!leg) {
            const trailRoom = n.kind === "controller" && claimed.has(n.room) ? n.room : settling;
            leg = side[n.id] = { ...newLeg(from, stopOf(n), trailRoom), open: true };
          }
          if (leg.open) leg.open = !askLeg(leg, atOnce);
          const dist = leg.guessed ? primaryWalks[n.id] : leg.edge?.dist;
          if (dist !== undefined) steps[n.id] = dist;
        }
        walks[s.name] = steps;
      }
    }
    spawnNode.walks = walks;
  }

  if (primarySpawn && homeScan.terrain) {
    const taken = new Set(obstaclePositions);
    for (const s of sources) {
      taken.add(s.pos.x * 50 + s.pos.y);
    }
    for (const n of sourceNodes) {
      if (n.room === room.name) n.posts = sharedTiles(homeScan.terrain, primarySpawn.pos, n, taken);
    }
  }

  const creeps = (cache.creepsByHome.get(room.name) ?? EMPTY_ITEMS).slice();

  const dens: Record<string, Den> = {};
  for (const name in realm.hunts) {
    const hunt = realm.hunts[name];
    if (hunt.home !== room.name) continue;
    const there: ObservedNode[] = [];
    for (const s of cache.sources) {
      if (s.room === name) there.push(s);
    }
    dens[name] = denOf(hunt, there, cache.rooms.get(name));
  }

  const openSites = getRoomSites(homeScan).slice();
  let remoteRooms: Set<string> | undefined;
  for (const s of sourceNodes) {
    if (s.room !== room.name && !isOffered(s.room)) {
      if (remoteRooms) remoteRooms.add(s.room);
      else remoteRooms = new Set<string>([s.room]);
    }
  }
  if (remoteRooms) {
    for (const name of remoteRooms) {
      const remoteScan = cache.rooms.get(name);
      if (!remoteScan) continue;
      for (const s of getRoomSites(remoteScan)) {
        if (s.structureType !== STRUCTURE_SPAWN && builderOf(s, cache.sources, realm) === room.name) openSites.push(s);
      }
    }
  }
  const sitesById: Record<string, ConstructionSite> = {};
  for (const site of openSites) sitesById[site.id] = site;

  let built = homeScan.built;
  if (!built) {
    built = {};
    for (const s of allStructures) {
      built[s.structureType] = (built[s.structureType] ?? 0) + 1;
    }
  }
  const labPositions: { x: number; y: number }[] = [];
  for (const lab of homeScan.labs) {
    labPositions.push({ x: lab.pos.x, y: lab.pos.y });
  }
  const terminal = homeScan.terminal;
  const terminalPosition = terminal && { x: terminal.pos.x, y: terminal.pos.y };
  const hasStorage = homeScan.storages.length > 0;
  let containerPositions = homeScan.containerPositions;
  if (!containerPositions) {
    containerPositions = new Set<number>();
    for (const c of containers) containerPositions.add(c.pos.x * 50 + c.pos.y);
  }
  const occupiedPositions = homeScan.baseOccupied ? new Set(homeScan.baseOccupied) : new Set<number>();
  if (!homeScan.baseOccupied) {
    for (const s of allStructures) occupiedPositions.add(s.pos.x * 50 + s.pos.y);
  }
  for (const s of sourceNodes) {
    if (s.room === room.name) occupiedPositions.add(s.x * 50 + s.y);
  }
  if (mineralNode) occupiedPositions.add(mineralNode.x * 50 + mineralNode.y);

  let repairCeiling = 0.5;
  let ctrlHaul = false;
  const checkCtrlHaul = controller !== null && homeScan.links.length > 0;
  const ctrlRoute = checkCtrlHaul ? `->ctrl:${controller.id}` : "";
  const repairJob = `repair:${room.name}`;
  let needCtrlHaul = checkCtrlHaul;
  let needRepair = true;
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job) continue;
    if (needRepair && job === repairJob) {
      repairCeiling = 0.95;
      needRepair = false;
      if (!needCtrlHaul) break;
    } else if (needCtrlHaul && (job.startsWith("haul:") || job.startsWith("roadHaul:")) && job.endsWith(ctrlRoute)) {
      ctrlHaul = true;
      needCtrlHaul = false;
      if (!needRepair) break;
    }
  }
  if (checkCtrlHaul && !ctrlHaul) {
    const ops = getOpsPlans()[room.name]?.ops;
    if (ops) {
      for (const op of ops) {
        if ((op.kind === "haul" || op.kind === "roadHaul") && op.id.endsWith(ctrlRoute)) {
          ctrlHaul = true;
          break;
        }
      }
    }
  }
  const deadContainers = deadLinkContainers(allStructures, { sources, controller, links: homeScan.links, ctrlHaul });
  const tc = towerCoordsOf(towers);
  const rankedDamaged: RankedWorn[] = [];
  const care = collectUpkeep(allStructures, tc, repairCeiling, deadContainers, rankedDamaged);
  for (const name of ours) {
    if (name === room.name || raids[name] || isOffered(name)) continue;
    const remoteScan = cache.rooms.get(name);
    if (remoteScan) collectRemoteDamaged(remoteScan.allStructures, tc, repairCeiling, deadContainers, rankedDamaged);
  }
  if (rankedDamaged.length > 1) rankedDamaged.sort((a, b) => a.health - b.health);
  const damagedRoads: Worn[] = new Array<Worn>(rankedDamaged.length);
  for (let i = 0; i < rankedDamaged.length; i++) damagedRoads[i] = rankedDamaged[i].s;

  const rawUnseen = primarySpawn ? roomsToSee(room.name, realm.watchedBy[room.name] ?? [], cache.expired, true) : [];
  const observer = homeScan.observer;
  let unseen = rawUnseen;
  let observeTargets: string[] | undefined;
  const observerRooms = typeof Game.map?.getRoomLinearDistance === "function" ? cache.observerRooms : [];
  if (observerRooms.length > 0) {
    const range = observerRange();
    unseen = rawUnseen.filter(target => !observerRooms.some(obsRoom => canObserve(obsRoom, target, range)));
    if (observer) {
      const seen = new Set<string>();
      const targets: string[] = [];
      const addIfReachable = (target: string): void => {
        if (seen.has(target) || !canObserve(room.name, target, range)) return;
        seen.add(target);
        targets.push(target);
      };
      for (const target of rawUnseen) addIfReachable(target);
      for (const target of watchedToSeeOf(cache)) addIfReachable(target);
      observeTargets =
        targets.length === 0 && hasSpareSweepCpu()
          ? idleSweepTargets(room.name, range, ownedRoomNamesOf(cache), observerRooms.length)
          : targets;
    }
  }

  const buyingRooms = buyingRoomsOf(cache);

  return {
    tick: Game.time,
    roomName: room.name,
    pending,
    miningRoomOf: realm.miningRoomOf,
    colony,
    shed: realm.sheds[room.name],
    ...(realm.leaving === room.name ? { leavesIn: LEAVES_WITHIN } : {}),
    claimMine: realm.claimMine[room.name],
    heldRemotes,
    voyage: realm.voyages[room.name],
    raids,
    cutOff,
    spoils: primaryPos ? readSpoils(cache, { room: room.name, x: primaryPos.x, y: primaryPos.y }) : {},
    safe: (controller?.safeMode ?? 0) > 0,
    cores,
    hostiles: cache.hostiles,
    dens,
    towers,
    ...(observer && observeTargets ? { observer, observeTargets } : {}),
    unseen,
    rooms: {
      [room.name]: {
        rcl: controller?.level ?? 0,
        rclProgress: controller?.progress ?? 0,
        rclProgressTotal: controller?.progressTotal ?? 0,
        energyAvailable: room.energyAvailable,
        energyCapacityAvailable: room.energyCapacityAvailable,
        creeps
      }
    },
    nodes,
    spawnNode,
    controllerNode,
    controllerNodes,
    sourceNodes,
    relayNodes,
    mineralNode,
    ...(remoteMinerals.length > 0 ? { remoteMinerals } : {}),
    terminalNode,
    labNode,
    banks,
    terminalTargets,
    focus: focusOf(cache),
    market: marketFor(room.name, buyingRooms),
    openSites,
    sitesById,
    built,
    hasStorage,
    containerPositions,
    labPositions,
    terminalPosition,
    occupiedPositions,
    obstaclePositions,
    roadPositions,
    damagedRoads,
    towerCare: care
  };
}

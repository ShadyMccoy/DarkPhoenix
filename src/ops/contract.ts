import type { BoostRequest, LabGoal } from "./labs";
import type { Flow, Good, Report } from "./flow";
import type { NodeGraph, OpsBodyShape, Trade } from "./types";
import type { Sac, Tile } from "./sacs";

type Given<G extends Good> = G extends "crew" ? Crew : Flow<G>;

export interface Score<G extends Good = Good> {
  /** What the whole op delivers at full staffing. The first flow is its headline. */
  gives: [Given<G>, ...Given<G>[]];
  takes?: Flow[];
  /** Energy spent on bodies, amortized e/t. */
  energyEt: number;
  spawnPartsEt: number;
  cpuPerBody: number;
}

export interface Hire {
  spawnNodeId: string;
  body: OpsBodyShape;
  count: number;
  /** Spawn-to-post walk, paid out of the body's lifetime. */
  walk: number;
  /** Tiles beside the spawn a body without MOVE may be born onto. */
  posts?: Tile[];
}

declare const mustered: unique symbol;

/** Bodies on station: what a spawn op gives and every creep op takes. `rate`
 * is the headcount. Only a spawn score makes one. */
export interface Crew extends Flow<"crew"> {
  readonly [mustered]: true;
  body: OpsBodyShape;
  walk: number;
  arrivalTtl: number;
  deliveryTicks: number;
  spawnNodeId: string;
}

declare const proposed: unique symbol;

/** One road tile of a route and the energy it still takes. */
export interface RoadTile extends Tile {
  cost: number;
}

/** A structure worth building, with its price and its claim. Only sites.ts makes one.
 * A road site is a whole route: `tiles` holds what is left to pave, in build order. */
export interface Site {
  readonly [proposed]: true;
  id: string;
  room: string;
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  forNodeId: string;
  cost: number;
  gainEt: number;
  why: string;
  tiles?: RoadTile[];
}

interface Crewed {
  crew: Crew;
}

/** Energy is taken where \`supply\` lands, at no more than its rate. */
interface Fed extends Crewed {
  supply: Flow<"energy">;
  dist: number;
}

interface Carry extends Fed {
  toNodeId: string;
  leave?: number;
}

export interface BoostInput {
  mineral?: ResourceConstant;
  minerals?: ResourceConstant[];
  labNodeId?: string;
}

export interface Inputs {
  spawn: Hire & { at: string; forId: string };
  /** With `handTo` the crew stands beside that node and puts what it mines straight into it. */
  mine: Crewed & { sourceNodeId: string; sourceRate: number; handTo?: string; boost?: BoostInput };
  haul: Carry & { boost?: BoostInput };
  roadHaul: Carry & { tiles: number; swampTiles?: number; boost?: BoostInput };
  link: { supply: Flow<"energy">; toNodeId: string; range: number };
  upgrade: Fed & {
    controllerNodeId: string;
    eachCap: number;
    boost?: BoostInput;
  };
  work: Crewed & {
    spawnNodeId: string;
    sourceNodeId: string;
    controllerNodeId: string;
    dist: number;
    feedSpawn: boolean;
  };
  build: Fed & { site: Site; boost?: BoostInput };
  repair: Fed;
  reserve: Crewed & { controllerNodeId: string; sources: number };
  fill: Fed;
  /** Brings home the energy that lies unused in `room`. */
  scavenge: Fed & { room: string; toNodeId: string };
  mineMineral: Crewed & { mineralNodeId: string; mineralRate: number };
  /** `fuel`: shipping energy the terminal should hold, which the hauler tops up between loads. */
  haulMineral: Crewed & { supply: Flow<"mineral">; toNodeId: string; dist: number; fuel: number };
  minHaul: Crewed & {
    terminalNodeId: string;
    dist: number;
    resources: ResourceConstant[];
    fuel: number;
    broke?: boolean;
  };
  /** `rate` is what the labs react a tick over all steps. With no goal the crew empties the labs. */
  /** `own`: the goal ends in a boost our own creeps want, so the labs never wait for a tender. */
  react: Crewed & { labNodeId: string; goal: LabGoal | null; rate: number; boost?: BoostRequest; own?: boolean };
  /** `amount` is what the plan expects to sell; the run sells down to `leave` at no less than `price`. */
  sell: {
    terminalNodeId: string;
    resource: string;
    orderId: string;
    price: number;
    amount: number;
    leave: number;
    shipEach: number;
  };
  buy: {
    terminalNodeId: string;
    resource: string;
    orderId: string;
    price: number;
    amount: number;
    shipEach: number;
    leaveEnergy?: number;
  };
  /** Keeps `amount` units on order at `price`. Set once, on the tick it was `planned`. `rate` is what the plan needs a tick. */
  bid: { terminalNodeId: string; resource: string; price: number; amount: number; rate: number; planned: number };
  /** Keeps `amount` units offered for sale at `price`. Set once, on the tick it was `planned`. `rate` is expected fill rate a tick. */
  offer: { terminalNodeId: string; resource: string; price: number; amount: number; rate: number; planned: number };
  send: {
    terminalNodeId: string;
    toRoom: string;
    amount: number;
    cost: number;
    range: number;
    resource?: ResourceConstant;
  };
  claim: Crewed & { controllerNodeId: string };
  unclaim: { controllerNodeId: string; room: string; targetRoom?: string; targetControllerNodeId?: string };
  scout: Crewed & { homeNodeId: string };
  /** Sends its crew through the gate to the address `to`. */
  cross: Crewed & { to: string; trade: Trade };
  guard: Crewed & { room: string };
  clearCore: Crewed & { room: string; x: number; y: number };
  /** Takes down one of the walls that seal a source or a controller. */
  breach: Crewed & { nodeId: string; wall: Tile; hits: number };
  /** Kills the keeper of each of `lairs` lairs as it comes out. */
  hunt: Crewed & { room: string; lairs: number; boost?: BoostInput };
  /** `decay` is the hits a tick lost by the roads and containers the towers look after. */
  tower: { room: string; count: number; raided: boolean; decay: number };
  /** Creeps no job wants. `refund` is what each gives back once it is at the spawn, `walk` ticks from now. */
  recycle: { spawnNodeId: string; creeps: { name: string; refund: number; walk: number }[] };
}

export type OpKind = keyof Inputs;

/** The goods each kind hands on: a runner that reports any other does not compile. */
export interface Yields {
  spawn: "crew";
  mine: "energy";
  haul: "energy";
  roadHaul: "energy";
  link: "energy";
  upgrade: "control";
  work: "energy" | "control";
  build: "progress";
  repair: "upkeep";
  reserve: "claim";
  fill: "energy";
  scavenge: "energy";
  mineMineral: "mineral";
  haulMineral: "mineral";
  minHaul: "mineral";
  react: "compound";
  sell: "credits";
  buy: "mineral";
  bid: "mineral";
  offer: "credits";
  send: "energy" | "mineral" | "compound";
  claim: "room";
  unclaim: "room";
  scout: "sight";
  cross: "crew";
  guard: "damage";
  clearCore: "damage";
  breach: "damage" | "energy";
  hunt: "damage";
  tower: "damage" | "upkeep";
  recycle: "energy";
}

declare const scored: unique symbol;

export interface OpOf<K extends OpKind> {
  /** Only makeOp can produce this, so no op exists without its score. */
  readonly [scored]: true;
  readonly id: string;
  readonly kind: K;
  readonly room: string;
  readonly inputs: Readonly<Inputs[K]>;
  readonly score: Readonly<Score<Yields[K]>>;
  readonly body: OpsBodyShape;
  readonly target: number;
  priority: number;
  replaceLead: number;
  heartbeat?: boolean;
  /** Off the plan, but its living crew finishes here: never rehired. */
  retiring?: boolean;
}

export type Op = { [K in OpKind]: OpOf<K> }[OpKind];

export interface RunContext {
  graph: NodeGraph;
  sacs: Sac[];
  onStation: Map<string, OpsBodyShape[]>;
  /** How many creeps each job of the plan wants. */
  wanted?: ReadonlyMap<string, number>;
}

export type OpDomain = "energy" | "mineral" | "upgrade" | "territory" | "build" | "defense" | "logistics" | "meta";

export interface OpTraits {
  readonly domain: OpDomain;
  readonly boundary?: boolean;
  readonly carriesOre?: boolean;
  readonly dutyCycle?: boolean;
  /** Nothing breaks while it is short of a creep, so one that is done need not wait for the next. */
  readonly casual?: boolean;
}

interface Common<K extends OpKind> {
  readonly traits: OpTraits;
  id(inputs: Inputs[K], room: string): string;
  score(inputs: Inputs[K]): Score<Yields[K]>;
  /** Once a tick per planned op, before its crew runs. */
  prepare?: (ctx: RunContext, inputs: Inputs[K]) => void;
}

export interface CreepOpType<K extends OpKind> extends Common<K> {
  actor: "creep";
  /** Where the crew this op takes is to be delivered. */
  station: (inputs: Inputs[K]) => string;
  /** null when the world no longer holds what the inputs name. */
  run(ctx: RunContext, inputs: Inputs[K], creep: Creep): Report<Yields[K]> | null;
}

export interface StructureOpType<K extends OpKind> extends Common<K> {
  actor: "structure";
  run(ctx: RunContext, inputs: Inputs[K]): Report<Yields[K]> | null;
}

export type OpType<K extends OpKind> = CreepOpType<K> | StructureOpType<K>;

export type OpTypes = { [K in OpKind]: OpType<K> };

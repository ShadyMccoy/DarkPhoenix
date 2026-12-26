import { SOURCE_RATE, SPAWN_RATE } from "../primitives";
import { carryingMinerBody, haulerBodyFor, minerBody, upgraderBody } from "../sizing";
import {
  opsBodyCost,
  scoreHaul,
  scoreLink,
  scoreMine,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade
} from "./ops";
import type { Choice, Offer, RoomProblem, Sink } from "./search";
import type { OpsBodyShape } from "./types";

export interface Leg {
  dist: number;
  steps: number;
  roaded?: boolean;
  swampTiles?: number;
  /** Links stand at both ends, this many tiles apart. */
  wire?: number;
}

export interface Home {
  name: string;
  hub: string;
  controller: string;
  /** Largest body cost its spawns can pay. */
  budget: number;
  spawns: number;
  /** Most energy a tick its controller takes. */
  upgradeCap?: number;
}

export interface Vein {
  id: string;
  room: string;
  spots: number;
  /** The controller that governs it. */
  controller: string;
  /** Not our room: half rate until its controller is reserved. */
  unowned?: boolean;
}

/** The world as the planner needs it: plain data, no game objects. */
export interface World {
  homes: Home[];
  veins: Vein[];
  /** Walkable ways between places, by id. No entry, no way. */
  legs: Record<string, Record<string, Leg>>;
}

const HEADROOM = 0.85;
/** Upgrader WORK worth considering in one room; past this the controller has no standing room. */
const MOST_UPGRADE = 60;

const join = (a: Offer, b: Offer): Offer => ({
  id: a.id && b.id ? `${a.id} ${b.id}` : a.id || b.id,
  hub: a.hub + b.hub,
  ctrl: a.ctrl + b.ctrl,
  parts: a.parts + b.parts,
  cpu: a.cpu + b.cpu
});

const NONE: Offer = { id: "", hub: 0, ctrl: 0, parts: 0, cpu: 0 };

const noWorse = (a: Offer, b: Offer): boolean =>
  a.hub >= b.hub && a.ctrl >= b.ctrl && a.parts <= b.parts && a.cpu <= b.cpu;

function undominated(list: Offer[]): Offer[] {
  return list.filter((o, i) => !list.some((p, j) => j !== i && noWorse(p, o) && (!noWorse(o, p) || j < i)));
}

/** What keeping `count` of a body on station costs. */
function crew(id: string, body: OpsBodyShape, count: number, walk: number, cpuEach: number): Offer {
  const born = scoreSpawn(body, walk);
  return {
    id: `${count}x${id}`,
    hub: (-count * opsBodyCost(body)) / Math.max(born.arrivalTtl ?? 0, 1),
    ctrl: 0,
    parts: count * born.consumes.spawnPartsEt,
    cpu: count * cpuEach
  };
}

interface Trip {
  cost: Offer;
  lands: number;
}

/** Every way to move `flow` along a leg: wire, road or plain haul, whole fleet or one short. */
function trips(budget: number, leg: Leg, flow: number, walk: number): Trip[] {
  const out: Trip[] = [];
  if (leg.wire !== undefined && budget >= 600) {
    const wire = scoreLink(flow, leg.wire);
    out.push({ cost: { ...NONE, id: "link", cpu: wire.consumes.cpuPerTick }, lands: wire.outputEt });
  }
  const dist = Math.max(1, leg.dist) + 1;
  for (const roaded of leg.roaded ? [true, false] : [false]) {
    const body = haulerBodyFor(flow, dist, budget, roaded);
    if (!body) continue;
    const ttl = scoreSpawn(body, walk).arrivalTtl ?? 0;
    const one = roaded
      ? scoreRoadHaul(body, dist, ttl, flow, true, leg.steps, leg.swampTiles ?? 0)
      : scoreHaul(body, dist, ttl, flow);
    if (one.outputEt <= 0) continue;
    const full = Math.ceil(flow / one.outputEt);
    for (const count of full > 1 ? [full, full - 1] : [full]) {
      const each = roaded ? scoreRoadHaul(body, dist, ttl, flow, true, leg.steps, leg.swampTiles ?? 0, count) : one;
      if (!each.ok) continue;
      const wear = Math.max(0, each.consumes.energyEt - opsBodyCost(body) / ttl);
      const cost = crew(`${roaded ? "roadHaul" : "haul"}${body.carry}C`, body, count, walk, each.consumes.cpuPerTick);
      out.push({ cost: { ...cost, hub: cost.hub - count * wear }, lands: Math.min(flow, count * each.outputEt) });
    }
  }
  return out;
}

function veinOffers(world: World, home: Home, vein: Vein, rate: number): Offer[] {
  const way = world.legs[home.hub]?.[vein.id];
  if (!way) return [];
  const out: Offer[] = [];
  for (const dest of [home.hub, home.controller]) {
    const leg = world.legs[vein.id]?.[dest];
    if (!leg) continue;
    // Only a miner with CARRY can fill a link.
    for (const wired of leg.wire === undefined ? [false] : [true, false]) {
      const body = wired ? carryingMinerBody(home.budget) : minerBody(home.budget);
      const one = body && scoreMine(body, scoreSpawn(body, way.steps).arrivalTtl ?? 0, rate);
      if (!body || !one || !one.ok) continue;
      const count = wired ? 1 : Math.min(vein.spots, Math.ceil(rate / one.outputEt));
      const miners = crew(`mine${body.work}W`, body, count, way.steps, one.consumes.cpuPerTick);
      for (const { cost, lands } of trips(home.budget, leg, Math.min(rate, count * one.outputEt), way.steps)) {
        if ((cost.id === "link") !== wired) continue;
        const landed = dest === home.hub ? { hub: lands } : { ctrl: lands };
        out.push(join(miners, join(cost, { ...NONE, id: `${vein.id}->${dest}`, ...landed })));
      }
    }
  }
  return out;
}

/** The sources under one controller go together: one reserver doubles them all. */
function groupChoice(world: World, home: Home, controller: string, veins: Vein[]): Choice {
  const every = (rate: number, start: Offer): Offer[] =>
    veins.reduce(
      (sofar, v) => {
        const own = [NONE, ...veinOffers(world, home, v, rate)];
        return undominated(sofar.reduce<Offer[]>((all, a) => all.concat(own.map(b => join(a, b))), []));
      },
      [start]
    );
  let ways = every(veins[0].unowned ? SOURCE_RATE / 2 : SOURCE_RATE, NONE);
  const way = world.legs[home.hub]?.[controller];
  const claims = home.budget >= 1300 ? 2 : home.budget >= 650 ? 1 : 0;
  if (veins[0].unowned && way && claims > 0) {
    const one = scoreReserve({ work: 0, carry: 0, move: claims, claim: claims }, way.steps, veins.length);
    if (one.ok) {
      const { energyEt, spawnPartsEt, cpuPerTick } = one.consumes;
      ways = ways.concat(
        every(SOURCE_RATE, { id: `reserve${claims}`, hub: -energyEt, ctrl: 0, parts: spawnPartsEt, cpu: cpuPerTick })
      );
    }
  }
  return { id: `${home.name}/${controller}`, offers: undominated(ways).filter(o => o.hub > 0 || o.ctrl > 0) };
}

/** Upgraders, fed at the controller by a bridge or walking to the spawn for it. */
function sinksFor(world: World, home: Home): (ctrl: number) => Sink[] {
  const leg = world.legs[home.hub]?.[home.controller];
  const most = upgraderBody(home.budget)?.work ?? 0;
  if (!leg || most === 0) return () => [];
  const cap = Math.min(home.upgradeCap ?? MOST_UPGRADE, MOST_UPGRADE);
  const crews = [0, Math.max(1, leg.dist)].map(dist => {
    const list: { cost: Offer; burns: number }[] = [];
    for (let work = 1; work <= cap; work++) {
      const count = Math.ceil(work / most);
      const body = work % count === 0 ? upgraderBody(home.budget, work / count) : null;
      if (!body) continue;
      const one = scoreUpgrade(body, dist, scoreSpawn(body, leg.steps).arrivalTtl ?? 0, Infinity);
      if (!one.ok) continue;
      const cost = crew(`upgrade${body.work}W`, body, count, leg.steps, one.consumes.cpuPerTick);
      list.push({ cost, burns: count * one.cpEt });
    }
    return list;
  });
  const bridges: Trip[][] = [];
  for (let flow = 1; flow <= cap + 2; flow++) bridges.push(trips(home.budget, leg, flow, 0));
  return ctrl => {
    const out: Sink[] = [];
    const add = ({ id, hub, parts, cpu }: Offer, draws: number, worth: number): void => {
      out.push({ id, hub: draws - hub, ctrl, parts, cpu, worth });
    };
    for (const { cost, burns } of crews[0]) {
      const short = burns - ctrl;
      if (short <= 0) add(cost, 0, burns);
      else {
        for (let flow = Math.ceil(short); flow <= Math.min(bridges.length, Math.ceil(short) + 1); flow++) {
          for (const b of bridges[flow - 1]) {
            if (b.lands >= short) add(join(b.cost, cost), flow, burns);
          }
        }
      }
    }
    if (ctrl === 0) for (const { cost, burns } of crews[1]) add({ ...cost, id: `${cost.id} walking` }, burns, burns);
    return out;
  };
}

/** A room with a spawn works its own sources; any other goes to the spawn with the shortest walk, then the lower name. */
export function ownerOf(world: World, vein: Vein): Home | null {
  const own = world.homes.find(h => h.name === vein.room);
  if (own) return own;
  const walk = (h: Home): number => world.legs[h.hub]?.[vein.id]?.dist ?? Infinity;
  const near = [...world.homes].sort((a, b) => walk(a) - walk(b) || (a.name < b.name ? -1 : 1))[0];
  return near && walk(near) < Infinity ? near : null;
}

export function offers(world: World): RoomProblem[] {
  const owners = new Map(world.veins.map(v => [v, ownerOf(world, v)] as [Vein, Home | null]));
  return world.homes.map(home => {
    const mine = world.veins.filter(v => owners.get(v) === home);
    const controllers = [...new Set(mine.map(v => v.controller))];
    return {
      id: home.name,
      parts: home.spawns * SPAWN_RATE * HEADROOM,
      choices: controllers
        .map(c =>
          groupChoice(
            world,
            home,
            c,
            mine.filter(v => v.controller === c)
          )
        )
        .filter(c => c.offers.length > 0),
      sinks: sinksFor(world, home)
    };
  });
}

import { SOURCE_CAPACITY, SOURCE_REGEN_TICKS, SPAWN_RATE } from "../primitives";
import { carryingMinerBody, haulerBodyFor, haulerFleetFor, minerBody, roundMinerBody, upgraderBody } from "../sizing";
import type { CpuRatios } from "./cpu";
import {
  opsBodyCost,
  scoreHaul,
  scoreLink,
  scoreMine,
  scoreMineRound,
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
  /** Planner worth of one CP here (1 below RCL8; <1 at RCL8 so growing rooms win shared energy/CPU). */
  cpWeight?: number;
}

export interface Vein {
  id: string;
  room: string;
  spots: number;
  /** The controller that governs it. */
  controller: string;
  /** Not our room: half rate until its controller is reserved. */
  unowned?: boolean;
  /** Energy it holds when full, if not the usual. */
  refill?: number;
}

/** The world as the planner needs it: plain data, no game objects. */
export interface World {
  homes: Home[];
  veins: Vein[];
  /** Walkable ways between places, by id. No entry, no way. */
  legs: Record<string, Record<string, Leg>>;
  /** What the running bot measured; a kind left out costs what its score says. */
  cpuRatios?: CpuRatios;
}

const HEADROOM = 0.85;
/** Upgrader WORK worth considering in one room; past this the controller has no standing room. */
const MOST_UPGRADE = 60;
/** Sources one miner may work in turn. */
const MOST_STOPS = 3;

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
export function trips(budget: number, leg: Leg, flow: number, walk: number, ratios: CpuRatios = {}): Trip[] {
  const out: Trip[] = [];
  if (leg.wire !== undefined && budget >= 600) {
    const wire = scoreLink(flow, leg.wire);
    out.push({
      cost: { ...NONE, id: "link", cpu: wire.consumes.cpuPerTick * (ratios.link ?? 1) },
      lands: wire.outputEt
    });
  }
  const dist = Math.max(1, leg.dist) + 1;
  for (const roaded of leg.roaded ? [true, false] : [false]) {
    const fleet = haulerFleetFor(flow, dist, budget, roaded);
    if (!fleet) continue;
    const maxBody = fleet.count > 1 ? haulerBodyFor(flow, dist, budget, roaded) : fleet.body;
    const pairs: [number, typeof fleet.body][] =
      fleet.count > 1 && maxBody
        ? [
            [fleet.count, fleet.body],
            [fleet.count - 1, maxBody]
          ]
        : [[fleet.count, fleet.body]];
    for (const [count, body] of pairs) {
      const ttl = scoreSpawn(body, walk).arrivalTtl ?? 0;
      const each = roaded
        ? scoreRoadHaul(body, dist, ttl, flow, true, leg.steps, leg.swampTiles ?? 0, count)
        : scoreHaul(body, dist, ttl, flow);
      if (!each.ok || each.outputEt <= 0) continue;
      const wear = Math.max(0, each.consumes.energyEt - opsBodyCost(body) / ttl);
      const cost = crew(
        `${roaded ? "roadHaul" : "haul"}${body.carry}C`,
        body,
        count,
        walk,
        each.consumes.cpuPerTick * (ratios[roaded ? "roadHaul" : "haul"] ?? 1)
      );
      out.push({ cost: { ...cost, hub: cost.hub - count * wear }, lands: Math.min(flow, count * each.outputEt) });
    }
  }
  return out;
}

/** Every way to bring in `flow` from one source. */
function carries(world: World, home: Home, vein: Vein, flow: number, walk: number): { cost: Offer; wired: boolean }[] {
  return [home.hub, home.controller].reduce<{ cost: Offer; wired: boolean }[]>((out, dest) => {
    const leg = world.legs[vein.id]?.[dest];
    if (!leg) return out;
    return out.concat(
      trips(home.budget, leg, flow, walk, world.cpuRatios).map(({ cost, lands }) => ({
        cost: join(cost, {
          ...NONE,
          id: `${vein.id}->${dest}`,
          ...(dest === home.hub ? { hub: lands } : { ctrl: lands })
        }),
        wired: cost.id === "link"
      }))
    );
  }, []);
}

const refillOf = (vein: Vein, share: number): number => (vein.refill ?? SOURCE_CAPACITY) * share;

/** One source with miners of its own. */
export function veinOffers(world: World, home: Home, vein: Vein, share: number): Offer[] {
  const way = world.legs[home.hub]?.[vein.id];
  if (!way) return [];
  const rate = refillOf(vein, share) / SOURCE_REGEN_TICKS;
  const full = refillOf(vein, 1) / SOURCE_REGEN_TICKS;
  const out: Offer[] = [];
  // Only a miner with CARRY can fill a link.
  for (const wired of [true, false]) {
    const body = wired ? carryingMinerBody(home.budget, full, 1, way.steps) : minerBody(home.budget, full, way.steps);
    const one = body && scoreMine(body, scoreSpawn(body, way.steps).arrivalTtl ?? 0, rate);
    if (!body || !one || !one.ok) continue;
    const count = wired ? 1 : Math.min(vein.spots, Math.ceil(rate / one.outputEt));
    const cpu = one.consumes.cpuPerTick * (world.cpuRatios?.mine ?? 1);
    const miners = crew(`mine${body.work}W`, body, count, way.steps, cpu);
    for (const carry of carries(world, home, vein, Math.min(rate, count * one.outputEt), way.steps)) {
      if (carry.wired === wired) out.push(join(miners, carry.cost));
    }
  }
  return out;
}

/** Several sources with one miner going round them. */
function roundOffers(world: World, home: Home, veins: Vein[], share: number): Offer[] {
  const way = world.legs[home.hub]?.[veins[0].id];
  const hops = veins.map((v, i) => world.legs[v.id]?.[veins[(i + 1) % veins.length].id]);
  if (!way || hops.some(h => !h)) return [];
  const lap = hops.reduce((n, h) => n + h.dist, 0);
  const energy = veins.reduce((n, v) => n + refillOf(v, share), 0);
  const body = roundMinerBody(
    home.budget,
    energy,
    lap,
    hops.every(h => h.roaded)
  );
  const one = body && scoreMineRound(body, scoreSpawn(body, way.steps).arrivalTtl ?? 0, energy, lap);
  if (!body || !one || !one.ok) return [];
  const name = `round${body.work}W[${veins.map(v => v.id).join()}]`;
  const miner = crew(name, body, 1, way.steps, one.consumes.cpuPerTick * (world.cpuRatios?.mine ?? 1));
  return veins.reduce(
    (sofar, v) => {
      const flow = refillOf(v, share) / SOURCE_REGEN_TICKS;
      const own = carries(world, home, v, flow, way.steps).filter(c => !c.wired);
      return undominated(sofar.reduce<Offer[]>((all, a) => all.concat(own.map(c => join(a, c.cost))), []));
    },
    [miner]
  );
}

/** Every group of `size` out of `list`. */
function groupsOf<T>(list: T[], size: number): T[][] {
  if (size === 0) return [[]];
  return list.reduce<T[][]>(
    (all, head, i) => all.concat(groupsOf(list.slice(i + 1), size - 1).map(rest => [head, ...rest])),
    []
  );
}

/** Every way to work the sources, each left alone, mined by itself or in a round. */
function workAll(world: World, home: Home, veins: Vein[], share: number, start: Offer): Offer[] {
  if (veins.length === 0) return [start];
  const last = veins[veins.length - 1];
  const others = veins.slice(0, -1);
  const mix = (rest: Vein[], own: Offer[]): Offer[] =>
    own.length === 0
      ? []
      : workAll(world, home, rest, share, start).reduce<Offer[]>((all, a) => all.concat(own.map(b => join(a, b))), []);
  let ways = undominated(mix(others, [NONE, ...veinOffers(world, home, last, share)]));
  for (let size = 1; size < MOST_STOPS; size++) {
    for (const mates of groupsOf(others, size)) {
      const shared = mix(
        others.filter(v => !mates.includes(v)),
        roundOffers(world, home, [...mates, last], share)
      );
      if (shared.length > 0) ways = undominated(ways.concat(shared));
    }
  }
  return ways;
}

/** The sources under one controller go together: one reserver doubles them all. */
function groupChoice(world: World, home: Home, controller: string, veins: Vein[]): Choice {
  let ways = workAll(world, home, veins, veins[0].unowned ? 0.5 : 1, NONE);
  const way = world.legs[home.hub]?.[controller];
  const claims = home.budget >= 1300 ? 2 : home.budget >= 650 ? 1 : 0;
  if (veins[0].unowned && way && claims > 0) {
    const one = scoreReserve({ work: 0, carry: 0, move: claims, claim: claims }, way.steps, veins.length);
    if (one.ok) {
      const { energyEt, spawnPartsEt, cpuPerTick } = one.consumes;
      ways = ways.concat(
        workAll(world, home, veins, 1, {
          id: `reserve${claims}`,
          hub: -energyEt,
          ctrl: 0,
          parts: spawnPartsEt,
          cpu: cpuPerTick * (world.cpuRatios?.reserve ?? 1)
        })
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
      const cost = crew(
        `upgrade${body.work}W`,
        body,
        count,
        leg.steps,
        one.consumes.cpuPerTick * (world.cpuRatios?.upgrade ?? 1)
      );
      list.push({ cost, burns: count * one.cpEt });
    }
    return list;
  });
  const bridges: Trip[][] = [];
  for (let flow = 1; flow <= cap + 2; flow++) bridges.push(trips(home.budget, leg, flow, 0, world.cpuRatios));
  const weight = home.cpWeight ?? 1;
  return ctrl => {
    const out: Sink[] = [];
    const add = ({ id, hub, parts, cpu }: Offer, draws: number, worth: number): void => {
      out.push({ id, hub: draws - hub, ctrl, parts, cpu, worth: worth * weight });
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

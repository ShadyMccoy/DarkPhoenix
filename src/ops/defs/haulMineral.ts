import {
  INTENT_CPU,
  bodyAmort,
  crewed,
  haulPath,
  invalidScore,
  markArrived,
  near,
  nearest,
  nodeRange,
  nowCpu,
  roadMoveOpts,
  storageOf
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { cachedMoveTo, moveToward } from "./move";
import { haulRate, loadedTripTicks } from "../../primitives";
import { mineralStepTile, stepMineralTo } from "./mineMineral";
import type { BodyShape } from "../../sizing";
import type { CreepOpType } from "../contract";
import { bankSpare } from "../stock";

const OPTS_REUSE_10: MoveToOpts = { reusePath: 10 };

export function scoreHaulMineral(
  body: BodyShape,
  dist: number,
  arrivalTtl: number,
  maxFlow: number,
  worth = 1.5
): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const capacityRate = haulRate(body.carry, Math.max(dist, 1));
  const gross = Math.min(capacityRate, maxFlow);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const cpuPerTick = INTENT_CPU * Math.min(1, gross / Math.max(capacityRate, 0.01)) + 0.02;
  return {
    ok: gross > 0,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross * worth - energyEt,
    note: `${body.carry}C @ d=${dist} yields ${gross.toFixed(2)} u/t (body ${energyEt.toFixed(2)} e/t)`
  };
}

export const FUEL_LOAD = 50;

export interface FuelErrand {
  hub: WorldNode;
  fuel: number;
  spare: number;
}

const fuelMissing = (desk: StructureTerminal, { fuel, spare }: FuelErrand): number =>
  Math.min(fuel - desk.store[RESOURCE_ENERGY], spare);

function errandFor(creep: Creep, from: WorldNode, desk: StructureTerminal, errand: FuelErrand): void {
  const ore = from.mineralType;
  if (fuelMissing(desk, errand) >= FUEL_LOAD) creep.memory.fetch = RESOURCE_ENERGY;
  else if (
    ore &&
    (storageOf(errand.hub)?.store[ore] ?? 0) > 0 &&
    (from.bufferedMineral ?? 0) < creep.store.getCapacity()
  )
    creep.memory.fetch = ore;
}

function moveToObj(creep: Creep, target: { pos: RoomPosition }, opts: MoveToOpts): ScreepsReturnCode {
  return creep.memory && Object.prototype.hasOwnProperty.call(creep.memory, "_move")
    ? cachedMoveTo(creep, target.pos, opts)
    : creep.moveTo(target as unknown as RoomPosition, opts);
}

function runErrand(creep: Creep, desk: StructureTerminal, errand: FuelErrand): boolean {
  const wanted = creep.memory.fetch;
  const bank = storageOf(errand.hub);
  if (!wanted) return false;
  const cargo = (Object.keys(creep.store) as ResourceConstant[]).find(r => creep.store[r] > 0);
  if (cargo) {
    if (!near(creep, desk)) moveToObj(creep, desk, OPTS_REUSE_10);
    else if (creep.transfer(desk, cargo) === OK) delete creep.memory.fetch;
    return true;
  }
  const most = wanted === RESOURCE_ENERGY ? fuelMissing(desk, errand) : Infinity;
  const load = Math.min(creep.store.getFreeCapacity(), bank?.store[wanted] ?? 0, most);
  if (!bank || load < 1) {
    delete creep.memory.fetch;
    return false;
  }
  if (!near(creep, bank)) moveToObj(creep, bank, OPTS_REUSE_10);
  else creep.withdraw(bank, wanted, load);
  return true;
}

export function runMineralHauling(
  fromNode: WorldNode,
  toNode: WorldNode,
  creep: Creep,
  tripTicks = 0,
  errand?: FuelErrand | null
): Report<"mineral"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (arrivedAt?: number): Report<"mineral"> => ({
    gave: [amount("mineral", toNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: arrivedAt
  });
  const mineralType = fromNode.mineralType;
  if (!mineralType) return done();

  const carried = creep.store[mineralType] ?? 0;
  const used = creep.store.getUsedCapacity();
  const free = creep.store.getFreeCapacity();
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  const lastTrip = tripTicks > 0 && ttl <= tripTicks;
  if (lastTrip && used === 0) {
    const wasRetired = Boolean(creep.memory.retired);
    creep.memory.retired = true;
    if (wasRetired) creep.memory.recycle = true;
    return done();
  }

  const desk = toNode.terminal;
  if (desk && errand) {
    if (used === 0 && !lastTrip && !creep.memory.fetch && near(creep, desk)) errandFor(creep, fromNode, desk, errand);
    if (runErrand(creep, desk, errand)) return done();
  }

  if (creep.memory.d && used === 0) creep.memory.d = false;
  if (!creep.memory.d) {
    if (
      free === 0 ||
      (used > 0 && (lastTrip || ((fromNode.mineralAmount ?? 0) <= 0 && (fromNode.bufferedMineral ?? 0) === 0)))
    ) {
      creep.memory.d = true;
    }
  }

  const dropDest = (): StructureStorage | StructureTerminal | undefined => {
    const storage = storageOf(toNode);
    const term = toNode.terminal;
    if (storage && (storage.store.getFreeCapacity() ?? 0) >= Math.max(2000, used)) return storage;
    if (term && (term.store.getFreeCapacity() ?? 0) >= Math.max(1, used)) return term;
    if (storage && (storage.store.getFreeCapacity() ?? 0) > 0) return storage;
    if (term && (term.store.getFreeCapacity() ?? 0) > 0) return term;
    return undefined;
  };

  if (!creep.memory.d) {
    if (creep.room.name !== fromNode.room) {
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
      return done();
    }
    const arrivalTtl = !creep.memory.arrived && nodeRange(creep, fromNode) <= 2 ? markArrived(creep) : undefined;
    const piles = (fromNode.mineralPiles ?? []).filter(p => p.resourceType === mineralType && p.amount > 0);
    const adjPile = piles.find(p => near(creep, p));
    const stores = (fromNode.stores ?? [])
      .filter(s => (s.store[mineralType] ?? 0) > 0)
      .sort((a, b) => (b.store[mineralType] ?? 0) - (a.store[mineralType] ?? 0));
    const adjStore = stores.find(s => near(creep, s));
    const minTake = (fromNode.mineralAmount ?? 0) <= 0 ? 1 : Math.min(free, 40);
    let took = 0;
    if (adjPile) {
      if (creep.pickup(adjPile) === OK) took = Math.min(free, adjPile.amount);
    } else if (adjStore && (adjStore.store[mineralType] ?? 0) >= minTake) {
      if (creep.withdraw(adjStore, mineralType) === OK) {
        took = Math.min(free, adjStore.store[mineralType] ?? 0);
      }
    } else if (piles.length > 0) {
      const pile = nearest(creep, piles);
      if (pile) stepMineralTo(creep, pile.item.pos, roadMoveOpts(creep, 5, 0));
    } else if (stores.length > 0 && (stores[0].store[mineralType] ?? 0) >= minTake) {
      stepMineralTo(creep, stores[0].pos, roadMoveOpts(creep, 5, 0));
    } else {
      const container = fromNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
      const anchorPos = container ? { x: container.pos.x, y: container.pos.y, room: fromNode.room } : fromNode;
      if (nodeRange(creep, anchorPos) > 1) {
        stepMineralTo(creep, { x: anchorPos.x, y: anchorPos.y, roomName: fromNode.room }, roadMoveOpts(creep, 10, 0));
      }
    }
    if (took > 0) {
      const expected = used + took;
      if (expected >= creep.store.getCapacity() || lastTrip) {
        const targetDest = dropDest();
        if (targetDest && !near(creep, targetDest)) {
          stepMineralTo(creep, targetDest.pos, roadMoveOpts(creep, 8, expected));
        }
      }
    }
    return done(arrivalTtl);
  }

  const dest = dropDest();
  if (!dest) return done();
  if (creep.room.name !== dest.pos.roomName || !near(creep, dest)) {
    stepMineralTo(creep, dest.pos, roadMoveOpts(creep, 8, used));
    return done();
  }
  mineralStepTile.delete(creep.name);
  const res = carried > 0 ? mineralType : (Object.keys(creep.store)[0] as ResourceConstant | undefined);
  if (res && creep.transfer(dest, res) === OK) {
    const sent = Math.min(creep.store[res] ?? 0, dest.store.getFreeCapacity(res) ?? dest.store.getFreeCapacity() ?? 0);
    if (res === mineralType) output = sent;
    if (used - sent === 0 && !lastTrip && desk && errand) errandFor(creep, fromNode, desk, errand);
    if (used - sent === 0 && !lastTrip && !creep.memory.fetch)
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
  }
  return done();
}

export const haulMineralOp: CreepOpType<"haulMineral"> = {
  actor: "creep",
  traits: { domain: "mineral", carriesOre: true },
  station: i => i.supply.at,
  id: i => `haulMineral:${haulPath(i)}`,
  score: i =>
    crewed(
      "mineral",
      i.toNodeId,
      i.crew,
      ttl => scoreHaulMineral(i.crew.body, i.dist, ttl, i.supply.rate),
      i.supply.rate,
      i.supply
    ),
  run: ({ graph }, i, creep) => {
    const from = graph.nodes[i.supply.at];
    const to = graph.nodes[i.toNodeId];
    if (!from || !to) return null;
    const edge = from.edges?.[to.id];
    const hasEdge = edge !== undefined && edge.dist > 0 && i.dist >= edge.dist;
    const excess = hasEdge ? i.dist - edge.dist : 0;
    const loadedEdge = hasEdge ? (edge.dist > edge.steps ? 2 * edge.dist - edge.steps : edge.steps) : undefined;
    const steps = loadedEdge !== undefined ? Math.max(1, loadedEdge + excess - 1) : Math.max(1, i.dist - 1);
    const move = creep.getActiveBodyparts(MOVE);
    const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
    const tripTicks =
      wait + loadedTripTicks(creep.getActiveBodyparts(WORK), creep.getActiveBodyparts(CARRY), move, steps, false);
    const errand = graph.spawnNode && { hub: graph.spawnNode, fuel: i.fuel, spare: bankSpare(graph) };
    return runMineralHauling(from, to, creep, tripTicks, errand);
  }
};

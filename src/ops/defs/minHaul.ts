import { INTENT_CPU, bodyAmort, crewed, invalidScore, markArrived, near, nowCpu, storageOf } from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { bankReserve, bankSpare } from "../stock";
import type { BodyShape } from "../../sizing";
import type { CreepOpType } from "../contract";
import { FUEL_LOAD } from "./haulMineral";
import { cachedMoveTo } from "./move";
import { haulRate } from "../../primitives";

const HOMEWARD_SPARE = 10;
const OPTS_REUSE_10: MoveToOpts = { reusePath: 10 };

function moveToObj(creep: Creep, target: { pos: RoomPosition }, opts: MoveToOpts): ScreepsReturnCode {
  return creep.memory && Object.prototype.hasOwnProperty.call(creep.memory, "_move")
    ? cachedMoveTo(creep, target.pos, opts)
    : creep.moveTo(target as unknown as RoomPosition, opts);
}

export function scoreMinHaul(body: BodyShape, dist: number, arrivalTtl: number, total: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0 || body.move <= 0) return invalidScore("no arrival ttl, CARRY, or MOVE");
  const step = Math.max(dist, 1);
  const load = body.carry * 50;
  const capacityRate = haulRate(body.carry, step);
  const rate = Math.min(capacityRate, Math.max(0, total) / arrivalTtl);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const walkingIntents = (2 * step * rate) / load;
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU * walkingIntents + 0.02 },
    value: rate,
    note: `${body.carry}C @ d=${dist} hauls ${rate.toFixed(2)}/t`
  };
}

export interface MinHaulPlaces {
  hub: WorldNode;
  to: WorldNode;
  dist: number;
  resources: ResourceConstant[];
  fuel: number;
  spare: number;
}

export function runMinHaul(
  { hub, to, dist, resources, fuel, spare }: MinHaulPlaces,
  creep: Creep
): Report<"mineral"> | null {
  const c0 = nowCpu();
  const bank = storageOf(hub);
  const desk = to.terminal;
  if (!bank || !desk) return null;
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"mineral"> => ({
    gave: [amount("mineral", to.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const cargo = (Object.keys(creep.store) as ResourceConstant[]).find(r => (creep.store[r] ?? 0) > 0);
  if (cargo) {
    if (!near(creep, desk)) moveToObj(creep, desk, OPTS_REUSE_10);
    else {
      deliveredTtl = markArrived(creep);
      const sent = Math.min(
        creep.store[cargo] ?? 0,
        desk.store.getFreeCapacity(cargo) ?? desk.store.getFreeCapacity() ?? 0
      );
      if (creep.transfer(desk, cargo) === OK && cargo !== RESOURCE_ENERGY) output = sent;
    }
    return done();
  }

  const work = creep.getActiveBodyparts(WORK);
  const carry = creep.getActiveBodyparts(CARRY);
  const move = Math.max(1, creep.getActiveBodyparts(MOVE));
  const pace = Math.ceil((work + carry) / move);
  if ((creep.ticksToLive ?? 0) <= dist * pace + HOMEWARD_SPARE) return done();

  const free = creep.store.getFreeCapacity();
  if (free <= 0) return done();

  for (const r of resources) {
    const have = bank.store[r] ?? 0;
    const deskFree = desk.store.getFreeCapacity(r) ?? 0;
    if (have > 0 && deskFree > 0) {
      if (!near(creep, bank)) moveToObj(creep, bank, OPTS_REUSE_10);
      else creep.withdraw(bank, r, Math.min(free, have, deskFree));
      return done();
    }
  }

  const deskEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
  const missing = fuel - deskEnergy;
  if (deskEnergy < fuel && Math.min(missing, spare) >= FUEL_LOAD) {
    const draw = Math.min(free, missing, spare, bank.store[RESOURCE_ENERGY] ?? 0);
    if (draw > 0) {
      if (!near(creep, bank)) moveToObj(creep, bank, OPTS_REUSE_10);
      else creep.withdraw(bank, RESOURCE_ENERGY, draw);
    }
  }
  return done();
}

export const minHaulOp: CreepOpType<"minHaul"> = {
  actor: "creep",
  traits: { domain: "mineral", carriesOre: true },
  station: i => i.terminalNodeId,
  id: i => `minHaul:${i.terminalNodeId}`,
  score: i =>
    crewed("mineral", i.terminalNodeId, i.crew, ttl =>
      scoreMinHaul(i.crew.body, i.dist, ttl, i.resources.length > 0 || i.fuel > 0 ? Infinity : 0)
    ),
  run: ({ graph }, i, creep) => {
    const to = graph.nodes[i.terminalNodeId];
    const hub = graph.spawnNode;
    if (!to || !hub) return null;
    const spare = Math.max(0, bankSpare(graph) - bankReserve(graph));
    return runMinHaul({ hub, to, dist: i.dist, resources: i.resources, fuel: i.fuel, spare }, creep);
  }
};

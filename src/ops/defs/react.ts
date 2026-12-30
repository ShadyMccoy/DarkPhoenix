import { BoostRequest, FIRE, Goods, LabGoal, LabWorld, planLabs } from "../labs";
import { INTENT_CPU, bodyAmort, crewed, invalidScore, markArrived, near, nowCpu, roadMoveOpts } from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { exitEdgeOf, moveToward } from "./move";
import type { BodyShape } from "../../sizing";
import { CREEP_LIFE } from "../../primitives";
import type { CreepOpType } from "../contract";

export const BOOST_MIN_TTL = 100;

export function unboostedWorkParts(creep: Creep): number {
  if (!creep.body?.length) return 0;
  return creep.body.filter(p => p.type === WORK && (creep.spawning || p.hits > 0) && !p.boost).length;
}

const TENDER_CPU = 2 * INTENT_CPU + 0.1;

export function scoreReact(body: BodyShape, arrivalTtl: number, rate: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: TENDER_CPU + (INTENT_CPU * rate) / FIRE },
    value: rate,
    note: `${body.carry}C serves labs at ${rate.toFixed(2)}/t`
  };
}

function boostPartType(mineral: ResourceConstant): BodyPartConstant | null {
  if (typeof BOOSTS === "undefined") return null;
  const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
  for (const part of Object.keys(table)) {
    if (table[part]?.[mineral]) return part as BodyPartConstant;
  }
  return null;
}

function matchesBoostRequest(creep: Creep, request: BoostRequest): boolean {
  if (creep.spawning || request.parts <= 0) return false;
  if (request.creepId && creep.id !== request.creepId) return false;
  const part = boostPartType(request.mineral);
  if (!part) return false;
  const unboosted = creep.body?.length ? creep.body.filter(p => p.type === part && p.hits > 0 && !p.boost).length : 0;
  return unboosted >= request.parts;
}

export function tryBoostCreep(
  lab: StructureLab,
  creep: Creep,
  mineral: ResourceConstant,
  parts: number
): ScreepsReturnCode | null {
  if (parts <= 0) return null;
  if (lab.mineralType && lab.mineralType !== mineral) return null;
  const energy = lab.store[RESOURCE_ENERGY] ?? 0;
  const held = lab.store[mineral] ?? 0;
  if (energy < LAB_BOOST_ENERGY * parts || held < LAB_BOOST_MINERAL * parts) return null;
  return lab.boostCreep(creep, parts);
}

export function moveToBoostLab(creep: Creep, boostLab: StructureLab): boolean {
  const sameRoom = !boostLab.pos.roomName || creep.room?.name === boostLab.pos.roomName;
  if (sameRoom && near(creep, boostLab)) return true;
  if (!sameRoom) {
    moveToward(creep, { x: boostLab.pos.x, y: boostLab.pos.y, room: boostLab.pos.roomName }, 1);
  } else {
    creep.moveTo(boostLab, roadMoveOpts(creep, 5));
  }
  return false;
}

export function labWorld(node: WorldNode, tenders: Creep[], boostRequest?: BoostRequest): LabWorld | null {
  const { terminal, labs, posts } = node;
  if (!terminal || !labs || !posts) return null;
  const goods = (store: StoreDefinition): Goods => ({ ...(store as unknown as Goods) });
  return {
    labs: labs.map(l => ({
      id: l.id,
      x: l.pos.x,
      y: l.pos.y,
      mineral: l.mineralType ?? null,
      amount: l.mineralType ? l.store[l.mineralType] ?? 0 : 0,
      cooldown: l.cooldown,
      energy: l.store[RESOURCE_ENERGY] ?? 0
    })),
    terminal: { id: terminal.id, x: terminal.pos.x, y: terminal.pos.y, store: goods(terminal.store) },
    tenders: tenders
      .filter(c => !c.spawning)
      .map(c => ({
        id: c.id,
        x: c.pos.x,
        y: c.pos.y,
        ttl: c.ticksToLive ?? CREEP_LIFE,
        capacity: c.store.getCapacity(),
        store: goods(c.store)
      })),
    posts,
    ...(boostRequest ? { boostRequest } : {})
  };
}

export function prepareLabs(
  node: WorldNode,
  goal: LabGoal | null,
  tenders: Creep[],
  boostRequest?: BoostRequest,
  boostCandidates?: Creep[]
): void {
  const world = labWorld(node, tenders, boostRequest);
  if (!world || !node.labs) return;
  const making = tenders.find(c => c.memory.make)?.memory.make ?? null;
  const plan = planLabs(world, goal, making);
  for (const c of tenders) c.memory.make = plan.make ?? undefined;
  const byId = new Map(node.labs.map(l => [l.id as string, l]));
  plan.reactions = plan.reactions.filter(({ lab, from }) => {
    const target = byId.get(lab);
    const a = byId.get(from[0]);
    const b = byId.get(from[1]);
    return Boolean(target && a && b && target.runReaction(a, b) === OK);
  });
  if (boostRequest && plan.boostReady && plan.boostLab) {
    const boostLab = byId.get(plan.boostLab);
    if (boostLab) {
      const pool = boostCandidates ?? (boostLab.room?.find ? boostLab.room.find(FIND_MY_CREEPS) : tenders);
      const target = pool.find(
        c =>
          (!boostLab.pos.roomName || !c.room?.name || c.room.name === boostLab.pos.roomName) &&
          near(c, boostLab) &&
          matchesBoostRequest(c, boostRequest)
      );
      if (target) tryBoostCreep(boostLab, target, boostRequest.mineral, boostRequest.parts);
    }
  }
  node.labPlan = plan;
}

export function runTending(node: WorldNode, creep: Creep, crew: Creep[]): Report<"compound"> | null {
  const c0 = nowCpu();
  const { labPlan, terminal, labs } = node;
  if (!labPlan || !terminal || !labs) return null;
  let deliveredTtl: number | undefined;
  if (creep.room && node.room && creep.room.name !== node.room) {
    moveToward(creep, node, 1);
  } else {
    const at = (id: string): StructureLab | StructureTerminal => labs.find(l => l.id === id) ?? terminal;
    const taker = (id: string): Creep | StructureLab | StructureTerminal => crew.find(c => c.id === id) ?? at(id);
    const order = labPlan.orders.find(o => o.tender === creep.id);
    if (order) {
      const { withdraw: w, transfer: t, goTo } = order;
      if (w) creep.withdraw(at(w.target), w.resource as ResourceConstant, w.amount);
      if (t) creep.transfer(taker(t.target), t.resource as ResourceConstant, t.amount);
      if (goTo) creep.moveTo(goTo.x, goTo.y);
      if (order.retire) creep.memory.recycle = true;
    }
    if (!order?.goTo && !order?.retire && creep.room && node.room && exitEdgeOf(creep.pos)) {
      moveToward(creep, node, 0, { reusePath: 4, maxRooms: 1 });
    }
    const posted = (node.posts ?? []).some(p => p.x === creep.pos.x && p.y === creep.pos.y);
    deliveredTtl = posted ? markArrived(creep) : undefined;
  }
  const made = labPlan.reactions.length * FIRE;
  labPlan.reactions = [];
  return { gave: [amount("compound", node.id, made)], cpu: nowCpu() - c0, deliveredTtl };
}

export const reactOp: CreepOpType<"react"> = {
  actor: "creep",
  traits: { domain: "mineral", carriesOre: true },
  station: i => i.labNodeId,
  id: i => `react:${i.labNodeId}`,
  score: i => crewed("compound", i.labNodeId, i.crew, ttl => scoreReact(i.crew.body, ttl, i.rate), i.rate),
  prepare: ({ graph }, i) => {
    const node = graph.nodes[i.labNodeId];
    const crew = graph.rooms[graph.roomName].creeps.filter(c => c.memory.job === `react:${i.labNodeId}`);
    if (!node) return;
    const boost = i.boost;
    if (!boost) {
      prepareLabs(node, i.goal, crew);
      return;
    }
    const upgradeJob = graph.controllerNode ? `upgrade:${graph.controllerNode.id}` : "";
    const upgraders = upgradeJob ? graph.rooms[graph.roomName].creeps.filter(c => c.memory.job === upgradeJob) : [];
    const active = upgraders.some(
      c =>
        (c.spawning || (c.ticksToLive ?? 0) > BOOST_MIN_TTL) &&
        (!boost.creepId || c.id === boost.creepId) &&
        unboostedWorkParts(c) >= boost.parts
    );
    prepareLabs(node, i.goal, crew, active ? boost : undefined, upgraders);
  },
  run: ({ graph }, i, creep) => {
    const node = graph.nodes[i.labNodeId];
    return node ? runTending(node, creep, graph.rooms[graph.roomName].creeps) : null;
  }
};

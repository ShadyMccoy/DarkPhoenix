import { Report, amount, flow } from "../flow";
import { crewTake, near, needsControllerSign, nowCpu, range, signIfOther } from "./shared";
import type { CreepOpType } from "../contract";
import { doorsOf } from "../paths";
import { gateTo } from "../shards";
import { hopsBetween } from "../rooms";
import { moveToward } from "./move";

const SIGN_STUCK_TICKS = 5;

function tryScoutSign(creep: Creep): boolean {
  const { memory } = creep;
  const ctrl = creep.room.controller;
  if (memory.sign && memory.sign.r !== creep.room.name) memory.sign = undefined;
  if (!needsControllerSign(creep, ctrl)) {
    memory.sign = undefined;
    return false;
  }
  if (near(creep, ctrl, 1)) {
    signIfOther(creep, ctrl);
    memory.sign = undefined;
    return false;
  }
  if (ctrl.owner && ctrl.owner.username !== creep.owner?.username) return false;
  if (memory.sign && memory.sign.s < 0) return false;
  const dist = range(creep.pos.x, creep.pos.y, ctrl.pos.x, ctrl.pos.y);
  if (!memory.sign || dist < memory.sign.d) {
    memory.sign = { r: creep.room.name, d: dist, s: 0 };
  } else {
    memory.sign.s += 1;
    if (memory.sign.s >= SIGN_STUCK_TICKS) {
      memory.sign.s = -1;
      return false;
    }
  }
  moveToward(creep, { x: ctrl.pos.x, y: ctrl.pos.y, room: creep.room.name }, 1);
  return true;
}

export function runScout(homeId: string, unseen: string[], creep: Creep): Report<"sight"> {
  const c0 = nowCpu();
  const { memory } = creep;
  let seen = 0;
  if (memory.look === creep.room.name) {
    memory.look = undefined;
    memory.arrived = true;
    seen = 1;
  }
  if (tryScoutSign(creep)) {
    return { gave: [amount("sight", homeId, seen)], cpu: nowCpu() - c0 };
  }
  if (!memory.look || !unseen.includes(memory.look)) {
    const hops = (to: string): number => hopsBetween(creep.room.name, gateTo(to, creep.room.name)?.room ?? to);
    memory.look = unseen.length > 0 ? unseen.reduce((best, r) => (hops(r) < hops(best) ? r : best)) : undefined;
  }
  const gate = memory.look && gateTo(memory.look, creep.room.name);
  if (gate) {
    moveToward(creep, gate, 0);
    return { gave: [amount("sight", homeId, seen)], cpu: nowCpu() - c0 };
  }
  const onDoor = doorsOf(creep.room.name).some(d => d.x === creep.pos.x && d.y === creep.pos.y);
  moveToward(creep, { x: 25, y: 25, room: memory.look ?? creep.room.name }, onDoor ? 0 : 20);
  return { gave: [amount("sight", homeId, seen)], cpu: nowCpu() - c0 };
}

export const scoutOp: CreepOpType<"scout"> = {
  actor: "creep",
  traits: { domain: "meta" },
  station: i => i.homeNodeId,
  id: (_, room) => `scout:${room}`,
  score: i => ({
    gives: [flow("sight", i.homeNodeId, i.crew.rate / 50)],
    takes: [crewTake(i.crew)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: 0.2
  }),
  run: ({ graph }, i, creep) => {
    const home = graph.nodes[i.homeNodeId];
    return home ? runScout(home.id, graph.unseen, creep) : null;
  }
};

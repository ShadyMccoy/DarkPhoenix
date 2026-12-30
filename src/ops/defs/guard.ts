import { Report, amount, flow } from "../flow";
import { crewTake, nowCpu, range } from "./shared";
import { moveToward, nextExitsToward, stepAway } from "./move";
import type { CreepOpType } from "../contract";

const SHOT = 10;

function waitingForPair(creep: Creep, room: string): boolean {
  const job = creep.memory.job;
  if (!job || !Game.creeps) return false;
  const peers = Object.values(Game.creeps).filter(c => c.memory.job === job && c.name !== creep.name);
  if (peers.length === 0 || peers.some(p => p.room.name === room)) return false;
  if ((creep.ticksToLive ?? 0) <= 200) return false;
  return !peers.every(
    p => !p.spawning && p.room.name === creep.room.name && range(creep.pos.x, creep.pos.y, p.pos.x, p.pos.y) <= 3
  );
}

function rallyForPair(creep: Creep, room: string): void {
  const [dir] = nextExitsToward(creep.room.name, room, true);
  const tiles = dir ? creep.room.find(dir) : [];
  if (tiles.length === 0) return;
  const gate = tiles[Math.floor(tiles.length / 2)];
  moveToward(creep, { x: gate.x, y: gate.y, room: creep.room.name }, 4, { reusePath: 4, maxRooms: 1 });
}

export function runGuard(room: string, hostiles: Creep[], creep: Creep): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  if (creep.room.name !== room) {
    if (waitingForPair(creep, room)) rallyForPair(creep, room);
    else moveToward(creep, { x: 25, y: 25, room }, 20);
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const away = (h: Creep): number => range(creep.pos.x, creep.pos.y, h.pos.x, h.pos.y);
    const foes = hostiles.filter(h => away(h) <= 3).sort((a, b) => a.hits - b.hits);
    if (foes.length > 0) {
      if (creep.rangedAttack(foes[0]) === OK) output = SHOT * creep.getActiveBodyparts(RANGED_ATTACK);
      if (foes.some(h => away(h) < 3))
        stepAway(
          creep,
          foes.map(h => h.pos)
        );
    } else if (hostiles.length > 0) {
      const { x, y } = hostiles.reduce((best, h) => (away(h) < away(best) ? h : best)).pos;
      moveToward(creep, { x, y, room }, 3, { reusePath: 2 });
    } else {
      moveToward(creep, { x: 25, y: 25, room }, 20);
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

export const guardOp: CreepOpType<"guard"> = {
  actor: "creep",
  traits: { domain: "defense" },
  station: i => i.room,
  id: i => `guard:${i.room}`,
  score: i => ({
    gives: [flow("damage", i.room, 10 * (i.crew.body.ranged ?? 0) * i.crew.rate)],
    takes: [crewTake(i.crew)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: 0.4
  }),
  run: ({ graph }, i, creep) => runGuard(i.room, graph.hostiles[i.room] ?? [], creep)
};

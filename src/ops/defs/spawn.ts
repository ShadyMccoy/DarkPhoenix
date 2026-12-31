import type { Crew, OpOf, StructureOpType } from "../contract";
import { SPAWN_TICKS_PER_PART, bodyList } from "../../primitives";
import { amount, flow } from "../flow";
import { nowCpu, opsBodyCost, opsPartCount, range, scoreSpawn } from "./shared";
import type { OpsBodyShape } from "../types";

export function opsBodyList(body: OpsBodyShape): BodyPartConstant[] {
  const kept = body.heal ? 1 : 0;
  const out = bodyList({ ...body, move: body.move - kept }) as BodyPartConstant[];
  const claims = body.claim ?? 0;
  for (let i = 0; i < claims; i++) out.push(CLAIM);
  for (let i = 0; i < (body.ranged ?? 0); i++) out.push(RANGED_ATTACK);
  for (let i = 0; i < (body.attack ?? 0); i++) out.push(ATTACK);
  for (let i = 0; i < kept; i++) out.push(MOVE);
  for (let i = 0; i < (body.heal ?? 0); i++) out.push(HEAL);
  return out;
}

const ALL_DIRS: DirectionConstant[] = [1, 2, 3, 4, 5, 6, 7, 8];
const DIR_VEC: Record<DirectionConstant, readonly [number, number]> = {
  1: [0, -1],
  2: [1, -1],
  3: [1, 0],
  4: [1, 1],
  5: [0, 1],
  6: [-1, 1],
  7: [-1, 0],
  8: [-1, -1]
};

export function birthDirections(
  spawn: StructureSpawn,
  hire: OpOf<"spawn">["inputs"],
  reserved: { x: number; y: number }[],
  towardTile?: { x: number; y: number }
): DirectionConstant[] | undefined | null {
  const beside = (tiles: { x: number; y: number }[]) =>
    tiles.filter(t => range(spawn.pos.x, spawn.pos.y, t.x, t.y) === 1);
  const toward = (t: { x: number; y: number }): DirectionConstant => spawn.pos.getDirectionTo(t.x, t.y);
  if (hire.body.move === 0) {
    const buildTicks = opsPartCount(hire.body) * SPAWN_TICKS_PER_PART;
    const stays = (c: Creep): boolean => c.getActiveBodyparts(MOVE) === 0 && (c.ticksToLive ?? 0) > buildTicks + 2;
    const free = beside(hire.posts ?? []).filter(t => !spawn.room.lookForAt(LOOK_CREEPS, t.x, t.y).some(stays));
    return free.length > 0 ? free.map(toward) : null;
  }
  const kept = beside(reserved).map(toward);
  const open = ALL_DIRS.filter(d => !kept.includes(d));
  if (open.length === 0) return undefined;
  const aim = towardTile ?? hire.posts?.[0];
  if (aim && (aim.x !== spawn.pos.x || aim.y !== spawn.pos.y)) {
    const dx = aim.x - spawn.pos.x;
    const dy = aim.y - spawn.pos.y;
    const score = (d: DirectionConstant): number => {
      const [vx, vy] = DIR_VEC[d];
      return (vx * dx + vy * dy) / Math.hypot(vx, vy);
    };
    return open.sort((a, b) => score(b) - score(a));
  }
  return kept.length > 0 ? open : undefined;
}

export function runCreepSpawning(
  spawn: StructureSpawn,
  op: OpOf<"spawn">,
  tick: number,
  reserved: { x: number; y: number }[] = [],
  towardTile?: { x: number; y: number }
): { spawned: boolean; name?: string; cpu: number } {
  const c0 = nowCpu();
  if (spawn.spawning) return { spawned: false, cpu: nowCpu() - c0 };
  const directions = birthDirections(spawn, op.inputs, reserved, towardTile);
  if (directions === null) return { spawned: false, cpu: nowCpu() - c0 };
  const name = `${op.inputs.forId.split(":")[0]}_${tick}_${spawn.name}`;
  const parts = opsBodyList(op.inputs.body);
  const rc = spawn.spawnCreep(parts, name, {
    ...(directions ? { directions } : {}),
    memory: {
      job: op.inputs.forId,
      opRoom: op.room,
      spawnedAt: tick,
      arrived: false
    }
  });
  return { spawned: rc === OK, name: rc === OK ? name : undefined, cpu: nowCpu() - c0 };
}

export const spawnOp: StructureOpType<"spawn"> = {
  actor: "structure",
  traits: { domain: "meta" },
  id: i => `spawn:${i.forId}`,
  score: i => {
    const born = scoreSpawn(i.body, i.walk);
    const ttl = born.arrivalTtl ?? 0;
    const perTick = ttl > 0 ? i.count / ttl : 0;
    const energyEt = opsBodyCost(i.body) * perTick;
    const hands = {
      ...flow("crew", i.at, i.count),
      body: i.body,
      walk: i.walk,
      arrivalTtl: ttl,
      deliveryTicks: born.deliveryTicks ?? 0,
      spawnNodeId: i.spawnNodeId
    } as unknown as Crew;
    return {
      gives: [hands],
      takes: [flow("energy", i.spawnNodeId, energyEt)],
      energyEt,
      spawnPartsEt: opsPartCount(i.body) * perTick,
      cpuPerBody: 0
    };
  },
  run: ({ onStation }, i) => ({ gave: [amount("crew", i.at, onStation.get(i.forId)?.length ?? 0)], cpu: 0 })
};

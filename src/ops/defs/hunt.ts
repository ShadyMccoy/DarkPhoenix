import {
  ATTACK_HIT,
  FighterShape,
  KEEPER_HITS,
  SHOT_HIT,
  SOURCE_REGEN_TICKS,
  fitToHunt,
  keeperDuel,
  nextLair
} from "../../primitives";
import { BoostSpec, stepBoost } from "./react";
import type { Den, OpScore } from "../types";
import { INTENT_CPU, boostOf, crewed, nowCpu, range } from "./shared";
import { Report, amount } from "../flow";
import { blockStructures, moveToward, roomRaided, stepAway, stepOffBorder } from "./move";
import type { CreepOpType } from "../contract";
import { boostMult } from "../../sizing";

const PART_HITS = 100;
const KEEPER_SHIELD = 30;
const KEEPER_ARMS = 10;
const HUNTER_RESERVE = 0.2;

export interface HunterProfile {
  body: FighterShape;
  attackMult: number;
  healMult: number;
}

function partsLeft(lost: number, first: number, count: number, step = 1): number {
  let left = 0;
  for (let i = 0; i < count; i++) if ((first + i * step + 1) * PART_HITS > lost) left++;
  return left;
}

export function scoreHunt(lairs: number): OpScore {
  const outputEt = (lairs * KEEPER_HITS) / SOURCE_REGEN_TICKS;
  return {
    ok: lairs > 0,
    outputEt,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 2 * INTENT_CPU },
    value: outputEt,
    note: `${lairs} lairs`
  };
}

export function hunterProfileOf(creep: Creep): HunterProfile {
  let move = 0;
  let attack = 0;
  let heal = 0;
  let effAttack = 0;
  let effHeal = 0;
  for (const p of creep.body) {
    if (p.type === MOVE) move++;
    else if (p.type === ATTACK) {
      attack++;
      effAttack += boostOf(p).attack ?? boostMult("attack", p.boost);
    } else if (p.type === HEAL) {
      heal++;
      effHeal += boostOf(p).heal ?? boostMult("heal", p.boost);
    }
  }
  return {
    body: { work: 0, carry: 0, move, attack, heal },
    attackMult: attack > 0 ? effAttack / attack : 1,
    healMult: heal > 0 ? effHeal / heal : 1
  };
}

export function hunterDuel(
  { body, attackMult }: HunterProfile,
  { hurt = 0, foe = KEEPER_HITS, gap = 2 } = {}
): { lost: number; ticks: number } {
  if (attackMult === 1) return keeperDuel(body, { hurt, foe, gap });
  const { move, attack, heal } = body;
  const hits = (move + attack + heal) * PART_HITS - hurt;
  let lost = gap * KEEPER_ARMS * SHOT_HIT;
  let dealt = KEEPER_HITS - foe;
  let ticks = gap;
  while (dealt < KEEPER_HITS && lost < hits) {
    const blows = 2 * ATTACK_HIT * attackMult * partsLeft(hurt + lost, move - 1, attack);
    if (blows === 0) return { lost: Infinity, ticks };
    ticks++;
    lost +=
      2 * ATTACK_HIT * partsLeft(dealt, KEEPER_SHIELD, KEEPER_ARMS, 2) +
      SHOT_HIT * partsLeft(dealt, KEEPER_SHIELD + 1, KEEPER_ARMS, 2);
    dealt += blows;
  }
  return { lost: lost < hits ? lost : Infinity, ticks };
}

export function hunterFit(profile: HunterProfile, hurt = 0): boolean {
  if (profile.attackMult === 1) return fitToHunt(profile.body, hurt);
  const hits = (profile.body.move + profile.body.attack + profile.body.heal) * PART_HITS;
  return hurt + hunterDuel(profile, { hurt }).lost <= (1 - HUNTER_RESERVE) * hits;
}

export function attackBlow(creep: Creep): number {
  let total = 0;
  for (const p of creep.body) {
    if (p.type !== ATTACK || p.hits <= 0) continue;
    total += ATTACK_HIT * (boostOf(p).attack ?? boostMult("attack", p.boost));
  }
  return total;
}

const keeperOf = (den: Den, lair: StructureKeeperLair): Creep | undefined =>
  den.keepers.find(k => k.name === `Keeper${lair.id}`);

const dueIn = (den: Den, lair: StructureKeeperLair): number => (keeperOf(den, lair) ? 0 : lair.ticksToSpawn ?? 0);

function activeLairsOf(den: Den, targetLairs: number): StructureKeeperLair[] {
  return targetLairs > den.lairs.length && den.mineralLairs?.length ? [...den.lairs, ...den.mineralLairs] : den.lairs;
}

function padHops(lairs: StructureKeeperLair[], hops: number[][]): number[][] {
  if (lairs.length <= hops.length) return hops;
  return lairs.map((a, i) =>
    lairs.map((b, j) =>
      i < hops.length && j < hops[i].length ? hops[i][j] : range(a.pos.x, a.pos.y, b.pos.x, b.pos.y)
    )
  );
}

function lairToHunt(
  den: Den,
  creep: Creep,
  profile: HunterProfile,
  lairs: StructureKeeperLair[]
): StructureKeeperLair | undefined {
  const hops = padHops(lairs, den.hops);
  const { memory } = creep;
  const bound = lairs.find(l => l.id === memory.lair);
  if (lairs.length === 0 || (bound && Game.time + dueIn(den, bound) <= Math.max(Game.time, memory.lairDue ?? 0))) {
    return bound;
  }
  const at = bound ?? creep.pos.findClosestByPath(lairs, { range: 1 }) ?? lairs[0];
  const due = lairs.map(l => dueIn(den, l));
  const atIdx = Math.max(0, lairs.indexOf(at));
  const next = nextLair(due, hops[atIdx], hops, hunterDuel(profile).ticks);
  memory.lair = lairs[next].id;
  memory.lairDue = Game.time + due[next];
  return lairs[next];
}

function moveAvoidingKeepers(
  creep: Creep,
  target: RoomPosition,
  gap: number,
  avoid: Creep[],
  avoidRange: number
): boolean {
  const { room } = creep;
  const search = (pad: number): PathFinderPath =>
    PathFinder.search(
      creep.pos,
      { pos: target, range: gap },
      {
        maxRooms: 1,
        plainCost: 1,
        swampCost: 5,
        roomCallback: () => {
          const costs = new PathFinder.CostMatrix();
          for (let i = 0; i < 50; i++) {
            costs.set(0, i, 255);
            costs.set(49, i, 255);
            costs.set(i, 0, 255);
            costs.set(i, 49, 255);
          }
          blockStructures(room, costs);
          for (const s of room.find(FIND_SOURCES)) costs.set(s.pos.x, s.pos.y, 255);
          for (const m of room.find(FIND_MINERALS)) costs.set(m.pos.x, m.pos.y, 255);
          for (const k of avoid) {
            const kx = k.pos.x;
            const ky = k.pos.y;
            for (let x = Math.max(1, kx - pad); x <= Math.min(48, kx + pad); x++) {
              for (let y = Math.max(1, ky - pad); y <= Math.min(48, ky + pad); y++) {
                costs.set(x, y, 255);
              }
            }
          }
          for (const c of room.find(FIND_CREEPS)) {
            if (c.pos.x === creep.pos.x && c.pos.y === creep.pos.y) continue;
            if (costs.get(c.pos.x, c.pos.y) < 10) costs.set(c.pos.x, c.pos.y, 10);
          }
          return costs;
        }
      }
    );
  let res = search(avoidRange);
  if ((res.incomplete || res.path.length === 0) && avoidRange > 3) res = search(3);
  if (!res.incomplete && res.path.length > 0) {
    const step = res.path[0];
    if (avoid.every(k => range(step.x, step.y, k.pos.x, k.pos.y) > 3)) {
      creep.move(creep.pos.getDirectionTo(step));
      return true;
    }
  }
  return false;
}

export function runHunting(
  room: string,
  den: Den | undefined,
  creep: Creep,
  boost?: BoostSpec,
  targetLairs = 0
): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const wounded = creep.hits < creep.hitsMax;
  if (roomRaided(room)) {
    if (wounded) creep.heal(creep);
    creep.memory.arrived = false;
    const homeRoom = creep.memory.lendTo ?? creep.memory.opRoom;
    const spawn = homeRoom && homeRoom !== room ? Game.rooms[homeRoom]?.find(FIND_MY_SPAWNS)[0] : undefined;
    const retreat =
      homeRoom && homeRoom !== room
        ? spawn
          ? { x: spawn.pos.x, y: spawn.pos.y, room: homeRoom }
          : { x: 25, y: 25, room: homeRoom }
        : undefined;
    if (creep.room.name === room) {
      if (retreat) {
        moveToward(creep, retreat, 3);
      } else {
        const exit = creep.pos.findClosestByRange(FIND_EXIT);
        if (exit) creep.moveTo(exit, { maxRooms: 2 });
      }
    } else if (
      retreat &&
      (creep.room.name !== retreat.room || Math.min(creep.pos.x, creep.pos.y, 49 - creep.pos.x, 49 - creep.pos.y) < 4)
    ) {
      moveToward(creep, retreat, 3);
    }
    return { gave: [amount("damage", room, 0)], cpu: nowCpu() - c0 };
  }
  const nearKeeper =
    creep.room.name === room && Boolean(den?.keepers.some(k => range(creep.pos.x, creep.pos.y, k.pos.x, k.pos.y) <= 3));
  if (!nearKeeper && stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) {
    if (wounded) creep.heal(creep);
    return { gave: [amount("damage", room, 0)], cpu: nowCpu() - c0 };
  }
  if (creep.room.name !== room || !den) {
    if (wounded) creep.heal(creep);
    const profile = hunterProfileOf(creep);
    if (!boost && creep.room.name !== room && profile.body.heal > 0 && !hunterFit(profile, 0)) {
      stepOffBorder(creep, { reusePath: 10 });
    } else {
      moveToward(creep, { x: 25, y: 25, room }, 20);
    }
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const activeLairs = activeLairsOf(den, targetLairs);
    const away = (o: { pos: RoomPosition }): number => range(creep.pos.x, creep.pos.y, o.pos.x, o.pos.y);
    const closer = (best: Creep | undefined, k: Creep): Creep => (best && away(best) <= away(k) ? best : k);
    const guards = new Set(activeLairs.map(l => `Keeper${l.id}`));
    const prey = den.keepers.filter(k => guards.has(k.name)).reduce(closer, undefined);
    const profile = hunterProfileOf(creep);
    const hurt = creep.hitsMax - creep.hits;
    const fit = hunterFit(profile, hurt);
    const engaged =
      prey &&
      away(prey) <= 3 &&
      hunterDuel(profile, { hurt, foe: prey.hits, gap: Math.max(0, away(prey) - 1) }).lost < Infinity;
    if (prey && engaged && away(prey) <= 1) {
      const blow = attackBlow(creep);
      const strikes = prey.getActiveBodyparts(ATTACK) > 0 ? 2 : 1;
      if (creep.attack(prey) === OK) output = Math.min(prey.hits, strikes * blow);
      creep.memory.lair = activeLairs.find(l => keeperOf(den, l) === prey)?.id;
      creep.memory.lairDue = Game.time;
      creep.move(creep.pos.getDirectionTo(prey));
    } else {
      if (wounded) creep.heal(creep);
      const reach = den.keepers.filter(k => away(k) <= 3);
      if (!engaged && !fit && reach.length > 0) {
        stepAway(
          creep,
          reach.map(k => k.pos)
        );
      } else {
        const close = prey && away(prey) <= 4 ? prey : undefined;
        const lair = close ? undefined : lairToHunt(den, creep, profile, activeLairs);
        const next = close ?? (lair && keeperOf(den, lair)) ?? lair;
        const avoidNext = Boolean(next && !engaged && !fit && den.keepers.includes(next as Creep));
        const gap = avoidNext ? (close ? 4 : 5) : 1;
        if (next) {
          const targetKeeper = (fit || engaged) && den.keepers.includes(next as Creep) ? (next as Creep) : undefined;
          const avoid = den.keepers.filter(k => k !== targetKeeper);
          if (avoid.length > 0) {
            const avoidRange = fit ? 3 : 4;
            if (!moveAvoidingKeepers(creep, next.pos, gap, avoid, avoidRange) && fit) {
              moveToward(creep, { x: next.pos.x, y: next.pos.y, room }, gap, { reusePath: 3, maxRooms: 1 });
            }
          } else {
            moveToward(creep, { x: next.pos.x, y: next.pos.y, room }, gap, { reusePath: 3, maxRooms: 1 });
          }
        }
      }
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

export const huntOp: CreepOpType<"hunt"> = {
  actor: "creep",
  traits: { domain: "defense" },
  station: i => i.room,
  id: i => `hunt:${i.room}`,
  score: i => crewed("damage", i.room, i.crew, () => scoreHunt(i.lairs), scoreHunt(i.lairs).outputEt),
  run: ({ graph }, i, creep) => {
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return runHunting(i.room, graph.dens?.[i.room], creep, boost, i.lairs);
  }
};

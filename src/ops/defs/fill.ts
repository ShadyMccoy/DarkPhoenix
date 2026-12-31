import type { Refill, WorldNode } from "../types";
import { Report, amount } from "../flow";
import {
  STEPS,
  crewed,
  isMineJob,
  isObstacle,
  markArrived,
  near,
  nearest,
  nowCpu,
  range,
  refillNeed,
  stepOffExit,
  storageOf
} from "./shared";
import type { CreepOpType } from "../contract";
import type { Sac } from "../sacs";
import { moveToward } from "./move";
import { scoreHaul } from "./haul";

// =========================================================================
// 9. fill — the extension filler. Fixed circuit: bank -> out along a sac -> back.
// ==================================================================}

function tileBlocked(room: Room, x: number, y: number, blocked: Set<number>): boolean {
  if (blocked.has(x * 50 + y)) return true;
  return room
    .lookForAt(LOOK_CREEPS, x, y)
    .some(c => c.my && (c.getActiveBodyparts(MOVE) === 0 || (Boolean(c.memory.arrived) && isMineJob(c.memory.job))));
}

/** The sac whose path leads home from here, if every tile of the way is open. */
function openLaneHome(
  creep: Creep,
  sacs: Sac[],
  blocked: Set<number>,
  home?: { x: number; y: number }
): Sac | undefined {
  return sacs.find(s => {
    if (home && (s.path.length === 0 || range(s.path[0].x, s.path[0].y, home.x, home.y) > 1)) return false;
    const here = s.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
    return here > 0 && s.path.slice(0, here).every(t => !tileBlocked(creep.room, t.x, t.y, blocked));
  });
}

/** One step along the sac path toward `path[goal]`; pathfinds only when off it. */
function followPath(
  creep: Creep,
  sac: Sac,
  goal: number,
  blocked: Set<number>,
  room: string,
  fallback?: { x: number; y: number; room: string }
): void {
  const here = sac.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
  if (here === goal) return;
  if (here >= 0) {
    const next = sac.path[here + Math.sign(goal - here)];
    if (!tileBlocked(creep.room, next.x, next.y, blocked)) {
      creep.move(STEPS[`${next.x - creep.pos.x},${next.y - creep.pos.y}`]);
      return;
    }
  }
  if (fallback) {
    moveToward(creep, fallback, 1, { reusePath: 5 });
    return;
  }
  // Off the circuit: rejoin it at the bank end.
  const isObstacleAt = (t: { x: number; y: number }): boolean =>
    blocked.has(t.x * 50 + t.y) ||
    creep.room.lookForAt(LOOK_STRUCTURES, t.x, t.y).some(s => isObstacle(s.structureType));
  let join = here < 0 ? 0 : goal;
  if (here < 0) {
    const step = goal >= join ? 1 : -1;
    while (join !== goal && isObstacleAt(sac.path[join])) join += step;
  }
  if (isObstacleAt(sac.path[join])) return;
  creep.moveTo(new RoomPosition(sac.path[join].x, sac.path[join].y, room), { reusePath: 5 });
}

interface FillerPeer {
  x: number;
  y: number;
  energy: number;
  slot?: number;
  toSpawn?: boolean;
  /** Still taking energy on, not yet bringing it out. */
  loading?: boolean;
  hasRoom?: boolean;
}

/** Head for the next refill: the spawn, then sac by sac from the mouth out, then strays. */
function walkToRefill(
  creep: Creep,
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  needy: Refill[],
  slot: number,
  peers: FillerPeer[]
): void {
  const hasExt = needy.some(r => r.structureType === STRUCTURE_EXTENSION);
  const spawn = needy.find(
    r => r.structureType === STRUCTURE_SPAWN && (!hasExt || r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50)
  );
  if (spawn) {
    const spawnDist = (x: number, y: number, toSpawn: boolean): number => {
      if (!toSpawn) {
        for (const s of sacs) {
          const idx = s.path.findIndex(t => t.x === x && t.y === y);
          if (idx > 0) return idx + range(s.path[0].x, s.path[0].y, spawn.pos.x, spawn.pos.y);
        }
      }
      return range(x, y, spawn.pos.x, spawn.pos.y);
    };
    const myCommitted = Boolean(creep.memory.toSpawn);
    const myD = spawnDist(creep.pos.x, creep.pos.y, myCommitted);
    const peerCloser = peers.some(p => {
      if (p.energy <= 0) return false;
      const peerCommitted = Boolean(p.toSpawn);
      const pd = spawnDist(p.x, p.y, peerCommitted);
      if (pd !== myD) return pd < myD;
      if (peerCommitted !== myCommitted) return peerCommitted;
      return (p.slot ?? Infinity) < slot;
    });
    if (!peerCloser) {
      // Out on a spine, come back down it first. Once the leg to the spawn has
      // started it is kept, or a route over another sac's path would flip it back.
      const out = creep.memory.toSpawn ? undefined : openLaneHome(creep, sacs, blocked);
      if (out) followPath(creep, out, 0, blocked, hub.room, { x: spawn.pos.x, y: spawn.pos.y, room: hub.room });
      else {
        creep.memory.toSpawn = true;
        creep.moveTo(spawn, { reusePath: 5 });
      }
      return;
    }
  }
  creep.memory.toSpawn = false;
  const byTile = new Map(needy.map(r => [r.pos.x * 50 + r.pos.y, r]));
  const peerBusyAt = (t: { x: number; y: number }): boolean =>
    peers.some(p => p.energy > 0 && range(p.x, p.y, t.x, t.y) <= 1);
  let unreachable: Set<Refill> | undefined;
  const tryMoveRefill = (target: Refill): boolean => {
    if (typeof creep.pos.findPathTo !== "function") {
      return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
    }
    const path = creep.pos.findPathTo(target, { range: 1, maxRooms: 1 });
    if (path.length === 0) return false;
    const end = path[path.length - 1];
    if (range(end.x, end.y, target.pos.x, target.pos.y) > 1) return false;
    return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
  };
  for (const allowBusy of [false, true]) {
    for (let k = 0; k < sacs.length; k++) {
      const sac = sacs[(k + slot) % sacs.length];
      for (const t of sac.extensions) {
        const ext = byTile.get(t.x * 50 + t.y);
        if (!ext || unreachable?.has(ext) || (!allowBusy && peerBusyAt(t))) continue;
        const goal = sac.path.findIndex(p => range(p.x, p.y, t.x, t.y) <= 1);
        const open = goal >= 0 && sac.path.slice(0, goal + 1).every(p => !tileBlocked(creep.room, p.x, p.y, blocked));
        if (open) {
          followPath(creep, sac, goal, blocked, hub.room);
          return;
        }
        if (tryMoveRefill(ext)) return;
        if (!unreachable) unreachable = new Set();
        unreachable.add(ext);
      }
    }
  }
  const candidates = unreachable ? needy.filter(r => !unreachable!.has(r)) : needy;
  if (candidates.length === 0) return;
  const activePeers = peers.filter(p => p.energy > 0);
  const unclaimed =
    activePeers.length > 0
      ? candidates.filter(r => {
          const myD = range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y);
          return !activePeers.some(p => range(p.x, p.y, r.pos.x, r.pos.y) < myD);
        })
      : candidates;
  const best = nearest(creep, unclaimed)?.item ?? nearest(creep, candidates)?.item ?? candidates[0];
  if (!tryMoveRefill(best)) {
    const restUnclaimed = unclaimed.filter(r => r !== best);
    const restAll = candidates.filter(r => r !== best);
    const reachable =
      (restUnclaimed.length > 0 ? creep.pos.findClosestByPath(restUnclaimed) : null) ??
      (restAll.length > 0 ? creep.pos.findClosestByPath(restAll) : null);
    if (reachable) creep.moveTo(reachable, { reusePath: 5 });
  }
}

/** What the filler draws on: the storage, else the bank tile. While a storage
 * site blocks that tile there is no bank, and it takes what lies by the spawn. */
function fillerSupply(hub: WorldNode, creep: Creep) {
  const bank = hub.bank;
  const storage = storageOf(hub);
  const onBank = (p: { pos: RoomPosition }): boolean => !bank || (p.pos.x === bank.x && p.pos.y === bank.y);
  const closest = <T extends { pos: RoomPosition }>(items: T[]): T | undefined =>
    items.sort((a, b) => creep.pos.getRangeTo(a.pos) - creep.pos.getRangeTo(b.pos))[0];
  const bankPile = storage ? undefined : closest((hub.piles ?? []).filter(p => onBank(p) && p.amount > 0));
  const bankStore =
    storage && storage.store[RESOURCE_ENERGY] > 0
      ? storage
      : closest((hub.stores ?? []).filter(s => onBank(s) && s.store[RESOURCE_ENERGY] > 0));
  const fallbackPile =
    !storage && !bankPile && !bankStore ? closest((hub.piles ?? []).filter(p => p.amount > 0)) : undefined;
  const fallbackStore =
    !storage && !bankPile && !bankStore && !fallbackPile
      ? closest((hub.stores ?? []).filter(s => s.store[RESOURCE_ENERGY] > 0))
      : undefined;
  const pile = bankPile ?? fallbackPile;
  const store = bankStore ?? fallbackStore;
  const at: { x: number; y: number } =
    storage?.pos ?? fallbackPile?.pos ?? fallbackStore?.pos ?? bank ?? pile?.pos ?? store?.pos ?? hub;
  return { pile, store, at };
}

export function runFilling(
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  creep: Creep,
  slot = 0,
  peers: FillerPeer[] = []
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hub.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (creep.room.name !== hub.room) {
    moveToward(creep, hub, 2);
    return done();
  }
  const { pile, store, at } = fillerSupply(hub, creep);

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const needy = hub.refills ?? [];
  const need = refillNeed(hub);
  const minLoad = Math.min(cap, Math.max(50, Math.ceil(cap / 2)));
  const urgentSpawn = needy.some(
    r => r.structureType === STRUCTURE_SPAWN && r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50
  );

  if (carried === 0) creep.memory.d = false;
  if (
    free === 0 ||
    (need > 0 && (carried >= need || (!pile && !store && (carried >= minLoad || (urgentSpawn && carried >= 50)))))
  ) {
    creep.memory.d = true;
  }

  const atBank = range(creep.pos.x, creep.pos.y, at.x, at.y) <= 1;
  if (atBank) deliveredTtl = markArrived(creep);

  /** Another filler still loads from a bank with too little for both: take a free tile there or stay, or the two trade places for good. */
  const waitForBank = (): boolean => {
    const scarce = (pile?.amount ?? 0) + (store?.store[RESOURCE_ENERGY] ?? 0) < cap;
    const taken = peers.some(
      p =>
        p.hasRoom &&
        (needy.length === 0 || p.loading) &&
        range(p.x, p.y, at.x, at.y) <= 1 &&
        range(p.x, p.y, creep.pos.x, creep.pos.y) <= 1
    );
    if (!scarce || !taken) return false;
    const terrain = creep.room.getTerrain();
    for (let x = at.x - 1; x <= at.x + 1; x++) {
      for (let y = at.y - 1; y <= at.y + 1; y++) {
        if (range(x, y, creep.pos.x, creep.pos.y) > 1 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
        if (blocked.has(x * 50 + y) || creep.room.lookForAt(LOOK_CREEPS, x, y).length > 0) continue;
        creep.move(creep.pos.getDirectionTo(x, y));
        return true;
      }
    }
    return true;
  };

  const goHome = (): void => {
    if (atBank || waitForBank()) return;
    const homeTarget = { x: at.x, y: at.y, room: hub.room };
    const sac = openLaneHome(creep, sacs, blocked, homeTarget);
    if (sac) followPath(creep, sac, 0, blocked, hub.room, homeTarget);
    else moveToward(creep, homeTarget, 1);
  };

  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  let retireEmpty = ttl <= 2;
  let flushDepositAfterTransfer: { pos: RoomPosition } | undefined;
  if (ttl <= 54) {
    const storage = storageOf(hub);
    const bankPos = hub.bank;
    const deposit =
      storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ? storage
        : hub.stores?.find(
            s =>
              (!bankPos || (s.pos.x === bankPos.x && s.pos.y === bankPos.y)) &&
              s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
          );
    const depositPos = deposit?.pos ?? at;
    const distToDeposit = range(creep.pos.x, creep.pos.y, depositPos.x, depositPos.y);
    const idleThreshold = Math.max(10, distToDeposit + 4);
    const hasAdjNeedy = needy.some(r => near(creep, r));
    const minNeedyDist = needy.reduce(
      (min, r) => Math.min(min, range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y)),
      Infinity
    );
    const noNeedyReachable = needy.length > 0 && minNeedyDist > Math.max(1, ttl - 1);
    const lowTtlForLoad = needy.length > 0 && ttl <= distToDeposit + Math.max(0, minNeedyDist - 1) * 2 + 2;
    const mustReturn = Boolean(deposit) && carried > 0 && ttl <= distToDeposit + 4;
    retireEmpty =
      ttl <= 2 ||
      (needy.length === 0 && ttl <= idleThreshold) ||
      (carried === 0 && (noNeedyReachable || lowTtlForLoad));
    const flushToDeposit =
      Boolean(deposit) &&
      carried > 0 &&
      ((needy.length === 0 && ttl <= idleThreshold) || noNeedyReachable || (mustReturn && !hasAdjNeedy));
    if (mustReturn && hasAdjNeedy) flushDepositAfterTransfer = deposit;
    if (flushToDeposit) {
      creep.memory.toSpawn = false;
      creep.memory.d = false;
      if (near(creep, deposit!)) creep.transfer(deposit!, RESOURCE_ENERGY);
      else if (!atBank && range(deposit!.pos.x, deposit!.pos.y, at.x, at.y) <= 1) goHome();
      else moveToward(creep, { x: deposit!.pos.x, y: deposit!.pos.y, room: hub.room }, 1);
      return done();
    }
    if (ttl <= 2 && carried > 0 && deposit && near(creep, deposit)) {
      const adj = needy.find(r => near(creep, r));
      const adjFree = adj?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
      if (
        (ttl <= 1 && adjFree < carried) ||
        (ttl === 2 && needy.every(r => range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y) > ttl))
      ) {
        creep.memory.toSpawn = false;
        creep.transfer(deposit, RESOURCE_ENERGY);
        return done();
      }
    }
  }
  if (retireEmpty && carried === 0) {
    creep.memory.retired = true;
    creep.memory.toSpawn = false;
    if (hub.spawns && hub.spawns.length > 0) creep.memory.recycle = true;
    stepOffExit(creep, hub, { reusePath: 4 });
    return done();
  }
  if (!retireEmpty && carried === 0 && (creep.memory.retired || creep.memory.recycle)) {
    delete creep.memory.retired;
    delete creep.memory.recycle;
  }

  // Loading; an idle filler also tops up here unless retiring.
  if (!retireEmpty && (!creep.memory.d || (needy.length === 0 && free > 0 && (pile || store)))) {
    creep.memory.toSpawn = false;
    let took = 0;
    let depleted = false;
    if (!atBank) goHome();
    else if (pile && near(creep, pile)) {
      if (creep.pickup(pile) === OK) {
        took = Math.min(free, pile.amount);
        depleted = pile.amount <= free && !store;
      }
    } else if (store && near(creep, store)) {
      if (creep.withdraw(store, RESOURCE_ENERGY) === OK) {
        took = Math.min(free, store.store[RESOURCE_ENERGY]);
        depleted = store.store[RESOURCE_ENERGY] <= free && !pile;
      }
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
    if (took > 0 && needy.length > 0 && !needy.some(r => near(creep, r))) {
      const expected = Math.min(cap, carried + took);
      const willDepart =
        expected >= cap || expected >= need || (depleted && (expected >= minLoad || (urgentSpawn && expected >= 50)));
      if (willDepart) walkToRefill(creep, hub, sacs, blocked, needy, slot, peers);
    }
    return done();
  }

  const adjacent = needy.find(r => near(creep, r));
  let left = carried;
  let rest = needy;
  if (adjacent && creep.transfer(adjacent, RESOURCE_ENERGY) === OK) {
    output = Math.min(carried, adjacent.store.getFreeCapacity(RESOURCE_ENERGY));
    left -= output;
    rest = needy.filter(r => r !== adjacent);
  }

  // Transfer and move share a tick: step on as soon as nothing else is in reach.
  if (left === 0) goHome();
  else if (rest.length === 0) {
    creep.memory.toSpawn = false;
    const home = sacs[0];
    if (home && !adjacent) {
      const mTile = home.path[home.mouth];
      const terrain = creep.room.getTerrain();
      const isRoad = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === STRUCTURE_ROAD) ||
        creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(s => s.structureType === STRUCTURE_ROAD);
      const canPark = (x: number, y: number): boolean =>
        x >= 1 &&
        x <= 48 &&
        y >= 1 &&
        y <= 48 &&
        terrain.get(x, y) !== TERRAIN_MASK_WALL &&
        !blocked.has(x * 50 + y) &&
        !isRoad(x, y);
      const occ = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_CREEPS, x, y).some(c => c.id !== creep.id);
      const nearMouth = (x: number, y: number): boolean => Boolean(mTile && range(x, y, mTile.x, mTile.y) <= 1);
      const nearBank = (x: number, y: number): boolean => range(x, y, at.x, at.y) <= 1;
      const pickPark = (
        anchors: { x: number; y: number }[],
        preferFirst: boolean
      ): { x: number; y: number } | undefined => {
        let best: { x: number; y: number; score: number } | undefined;
        for (let ai = 0; ai < anchors.length; ai++) {
          const anchor = anchors[ai];
          const prio = preferFirst && ai === 0 ? 0 : preferFirst ? 100 : 0;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const x = anchor.x + dx;
              const y = anchor.y + dy;
              if (!canPark(x, y) || occ(x, y)) continue;
              const d = range(creep.pos.x, creep.pos.y, x, y);
              const sw = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 10 : 0;
              const score = prio + d * 2 + sw;
              if (!best || score < best.score) best = { x, y, score };
            }
          }
        }
        return best;
      };

      let moved = false;
      if (mTile && canPark(mTile.x, mTile.y)) {
        if (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) {
          if (!occ(mTile.x, mTile.y)) {
            followPath(creep, home, home.mouth, blocked, hub.room);
            moved = true;
          } else if (!(canPark(creep.pos.x, creep.pos.y) && nearMouth(creep.pos.x, creep.pos.y))) {
            const park = pickPark([mTile, at], true);
            if (park) {
              moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
              moved = true;
            }
          }
        }
      } else if (
        !(
          canPark(creep.pos.x, creep.pos.y) &&
          (nearMouth(creep.pos.x, creep.pos.y) || nearBank(creep.pos.x, creep.pos.y))
        )
      ) {
        const park = pickPark(mTile ? [mTile, at] : [at], false);
        if (park) {
          moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
          moved = true;
        } else if (
          mTile &&
          (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) &&
          !(occ(mTile.x, mTile.y) && nearMouth(creep.pos.x, creep.pos.y))
        ) {
          followPath(creep, home, home.mouth, blocked, hub.room);
          moved = true;
        }
      }
      if (!moved) stepOffExit(creep, hub, { reusePath: 4 });
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
  } else if (flushDepositAfterTransfer && !near(creep, flushDepositAfterTransfer)) {
    creep.memory.toSpawn = false;
    if (!atBank && range(flushDepositAfterTransfer.pos.x, flushDepositAfterTransfer.pos.y, at.x, at.y) <= 1) goHome();
    else
      moveToward(creep, { x: flushDepositAfterTransfer.pos.x, y: flushDepositAfterTransfer.pos.y, room: hub.room }, 1);
  } else if (!rest.some(r => near(creep, r))) {
    walkToRefill(creep, hub, sacs, blocked, rest, slot, peers);
  }
  return done();
}

export const fillOp: CreepOpType<"fill"> = {
  actor: "creep",
  traits: { domain: "logistics" },
  station: i => i.supply.at,
  id: i => `fill:${i.supply.at}`,
  score: i =>
    crewed(
      "energy",
      i.supply.at,
      i.crew,
      ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate),
      i.supply.rate,
      i.supply
    ),
  run: ({ graph, sacs }, i, creep) => {
    const hub = graph.nodes[i.supply.at];
    if (!hub) return null;
    const crew = graph.rooms[graph.roomName].creeps
      .filter(c => !c.spawning && c.memory.job === creep.memory.job)
      .sort((a, b) => a.name.localeCompare(b.name));
    const slot = Math.max(
      0,
      crew.findIndex(c => c.id === creep.id)
    );
    const peers = crew
      .map((c, idx) => ({ c, idx }))
      .filter(p => p.c.id !== creep.id)
      .map(({ c, idx }) => ({
        x: c.pos.x,
        y: c.pos.y,
        energy: c.store[RESOURCE_ENERGY],
        slot: idx,
        toSpawn: Boolean(c.memory.toSpawn),
        loading: !c.memory.d,
        hasRoom: c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
      }));
    return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
  }
};

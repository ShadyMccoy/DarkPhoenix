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
import { cachedMoveTo, moveToward } from "./move";
import type { CreepOpType } from "../contract";
import type { Sac } from "../sacs";
import { scoreHaul } from "./haul";

function moveToObj(creep: Creep, target: { pos: RoomPosition }, opts: MoveToOpts): ScreepsReturnCode {
  // eslint-disable-next-line no-underscore-dangle
  if (creep.memory?._move) return cachedMoveTo(creep, target.pos, opts);
  return creep.moveTo(target, opts);
}

// =========================================================================
// 9. fill — the extension filler. Fixed circuit: bank -> out along a sac -> back.
// ==================================================================}

function tileBlocked(room: Room, x: number, y: number, blocked: Set<number>): boolean {
  if (blocked.has(x * 50 + y)) return true;
  const creeps = room.lookForAt(LOOK_CREEPS, x, y);
  for (const c of creeps) {
    if (c.my && (c.getActiveBodyparts(MOVE) === 0 || (Boolean(c.memory.arrived) && isMineJob(c.memory.job)))) {
      return true;
    }
  }
  return false;
}

function isObstacleTile(room: Room, x: number, y: number, blocked: Set<number>): boolean {
  if (blocked.has(x * 50 + y)) return true;
  const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
  for (const st of structs) {
    if (isObstacle(st.structureType)) return true;
  }
  return false;
}

function pathIndex(path: { x: number; y: number }[], x: number, y: number): number {
  for (let i = 0; i < path.length; i++) {
    if (path[i].x === x && path[i].y === y) return i;
  }
  return -1;
}

/** The sac whose path leads home from here, if every tile of the way is open. */
function openLaneHome(
  creep: Creep,
  sacs: Sac[],
  blocked: Set<number>,
  home?: { x: number; y: number }
): Sac | undefined {
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  const room = creep.room;
  for (const s of sacs) {
    const path = s.path;
    if (home && (path.length === 0 || range(path[0].x, path[0].y, home.x, home.y) > 1)) continue;
    const here = pathIndex(path, cx, cy);
    if (here <= 0) continue;
    let ok = true;
    for (let i = 0; i < here; i++) {
      if (tileBlocked(room, path[i].x, path[i].y, blocked)) {
        ok = false;
        break;
      }
    }
    if (ok) return s;
  }
  return undefined;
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
  const path = sac.path;
  const here = pathIndex(path, creep.pos.x, creep.pos.y);
  if (here === goal) return;
  if (here >= 0) {
    const next = path[here + Math.sign(goal - here)];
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
  let join = here < 0 ? 0 : goal;
  if (here < 0) {
    const step = goal >= join ? 1 : -1;
    while (join !== goal && isObstacleTile(creep.room, path[join].x, path[join].y, blocked)) join += step;
  }
  if (isObstacleTile(creep.room, path[join].x, path[join].y, blocked)) return;
  cachedMoveTo(creep, new RoomPosition(path[join].x, path[join].y, room), { reusePath: 5 });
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

function spawnDistTo(x: number, y: number, toSpawn: boolean, sx: number, sy: number, sacs: Sac[]): number {
  if (!toSpawn) {
    for (const sac of sacs) {
      const path = sac.path;
      const idx = pathIndex(path, x, y);
      if (idx > 0) return idx + range(path[0].x, path[0].y, sx, sy);
    }
  }
  return range(x, y, sx, sy);
}

function hasPeerNear(peers: FillerPeer[], tx: number, ty: number): boolean {
  for (const p of peers) {
    if (p.energy > 0 && range(p.x, p.y, tx, ty) <= 1) return true;
  }
  return false;
}

function tryMoveRefill(creep: Creep, target: Refill): boolean {
  if (typeof creep.pos.findPathTo !== "function") {
    return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
  }
  const path = creep.pos.findPathTo(target, { range: 1, maxRooms: 1 });
  if (path.length === 0) return false;
  const end = path[path.length - 1];
  if (range(end.x, end.y, target.pos.x, target.pos.y) > 1) return false;
  return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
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
  let hasExt = false;
  for (const r of needy) {
    if (r.structureType === STRUCTURE_EXTENSION) {
      hasExt = true;
      break;
    }
  }
  let spawn: Refill | undefined;
  for (const r of needy) {
    if (r.structureType === STRUCTURE_SPAWN && (!hasExt || r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50)) {
      spawn = r;
      break;
    }
  }
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  if (spawn) {
    const sx = spawn.pos.x;
    const sy = spawn.pos.y;
    const myCommitted = Boolean(creep.memory.toSpawn);
    const myD = spawnDistTo(cx, cy, myCommitted, sx, sy, sacs);
    let peerCloser = false;
    for (const p of peers) {
      if (p.energy <= 0) continue;
      const peerCommitted = Boolean(p.toSpawn);
      const pd = spawnDistTo(p.x, p.y, peerCommitted, sx, sy, sacs);
      if (pd !== myD) {
        if (pd < myD) {
          peerCloser = true;
          break;
        }
      } else if (peerCommitted !== myCommitted) {
        if (peerCommitted) {
          peerCloser = true;
          break;
        }
      } else if ((p.slot ?? Infinity) < slot) {
        peerCloser = true;
        break;
      }
    }
    if (!peerCloser) {
      const out = myCommitted ? undefined : openLaneHome(creep, sacs, blocked);
      if (out) followPath(creep, out, 0, blocked, hub.room, { x: sx, y: sy, room: hub.room });
      else {
        creep.memory.toSpawn = true;
        moveToObj(creep, spawn, { reusePath: 5 });
      }
      return;
    }
  }
  creep.memory.toSpawn = false;
  const byTile = new Map<number, Refill>();
  for (const r of needy) {
    byTile.set(r.pos.x * 50 + r.pos.y, r);
  }
  let unreachable: Set<Refill> | undefined;
  const sacCount = sacs.length;
  for (let pass = 0; pass < 2; pass++) {
    const allowBusy = pass === 1;
    for (let k = 0; k < sacCount; k++) {
      const sac = sacs[(k + slot) % sacCount];
      const exts = sac.extensions;
      const path = sac.path;
      for (const t of exts) {
        const ext = byTile.get(t.x * 50 + t.y);
        if (!ext || (unreachable && unreachable.has(ext)) || (!allowBusy && hasPeerNear(peers, t.x, t.y))) continue;
        let goal = -1;
        for (let pi = 0; pi < path.length; pi++) {
          if (range(path[pi].x, path[pi].y, t.x, t.y) <= 1) {
            goal = pi;
            break;
          }
        }
        let open = goal >= 0;
        if (open) {
          for (let pi = 0; pi <= goal; pi++) {
            if (tileBlocked(creep.room, path[pi].x, path[pi].y, blocked)) {
              open = false;
              break;
            }
          }
        }
        if (open) {
          followPath(creep, sac, goal, blocked, hub.room);
          return;
        }
        if (tryMoveRefill(creep, ext)) return;
        if (!unreachable) unreachable = new Set();
        unreachable.add(ext);
      }
    }
  }
  let candidates = needy;
  if (unreachable) {
    candidates = [];
    for (const r of needy) {
      if (!unreachable.has(r)) candidates.push(r);
    }
  }
  if (candidates.length === 0) return;
  let hasActivePeers = false;
  for (const p of peers) {
    if (p.energy > 0) {
      hasActivePeers = true;
      break;
    }
  }
  let unclaimed = candidates;
  if (hasActivePeers) {
    unclaimed = [];
    for (const r of candidates) {
      const rx = r.pos.x;
      const ry = r.pos.y;
      const myD = range(cx, cy, rx, ry);
      let closerPeer = false;
      for (const p of peers) {
        if (p.energy > 0 && range(p.x, p.y, rx, ry) < myD) {
          closerPeer = true;
          break;
        }
      }
      if (!closerPeer) unclaimed.push(r);
    }
  }
  const best = nearest(creep, unclaimed)?.item ?? nearest(creep, candidates)?.item ?? candidates[0];
  if (!tryMoveRefill(creep, best)) {
    const restUnclaimed: Refill[] = [];
    for (const r of unclaimed) {
      if (r !== best) restUnclaimed.push(r);
    }
    let reachable = restUnclaimed.length > 0 ? creep.pos.findClosestByPath(restUnclaimed) : null;
    if (!reachable) {
      const restAll: Refill[] = [];
      for (const r of candidates) {
        if (r !== best) restAll.push(r);
      }
      if (restAll.length > 0) reachable = creep.pos.findClosestByPath(restAll);
    }
    if (reachable) moveToObj(creep, reachable, { reusePath: 5 });
  }
}

/** What the filler draws on: the storage, else the bank tile. While a storage
 * site blocks that tile there is no bank, and it takes what lies by the spawn. */
function fillerSupply(hub: WorldNode, creep: Creep) {
  const bank = hub.bank;
  const storage = storageOf(hub);
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  let bankPile: Resource<RESOURCE_ENERGY> | undefined;
  let bankPileD = Infinity;
  let fallbackPile: Resource<RESOURCE_ENERGY> | undefined;
  let fallbackPileD = Infinity;
  if (!storage && hub.piles) {
    const piles = hub.piles;
    for (const p of piles) {
      if (p.amount <= 0) continue;
      const d = range(cx, cy, p.pos.x, p.pos.y);
      if (d < fallbackPileD) {
        fallbackPileD = d;
        fallbackPile = p;
      }
      if ((!bank || (p.pos.x === bank.x && p.pos.y === bank.y)) && d < bankPileD) {
        bankPileD = d;
        bankPile = p;
      }
    }
  }
  let bankStore: typeof storage | NonNullable<WorldNode["stores"]>[number] | undefined;
  let fallbackStore: NonNullable<WorldNode["stores"]>[number] | undefined;
  if (storage && storage.store[RESOURCE_ENERGY] > 0) {
    bankStore = storage;
  } else if (hub.stores) {
    const stores = hub.stores;
    let bankStoreD = Infinity;
    let fallbackStoreD = Infinity;
    const wantFallback = !storage && !bankPile;
    for (const s of stores) {
      if (s.store[RESOURCE_ENERGY] <= 0) continue;
      const d = range(cx, cy, s.pos.x, s.pos.y);
      if (wantFallback && d < fallbackStoreD) {
        fallbackStoreD = d;
        fallbackStore = s;
      }
      if ((!bank || (s.pos.x === bank.x && s.pos.y === bank.y)) && d < bankStoreD) {
        bankStoreD = d;
        bankStore = s;
      }
    }
  }
  const useFallbackPile = !storage && !bankPile && !bankStore ? fallbackPile : undefined;
  const useFallbackStore = !storage && !bankPile && !bankStore && !useFallbackPile ? fallbackStore : undefined;
  const pile = bankPile ?? useFallbackPile;
  const store = bankStore ?? useFallbackStore;
  const at: { x: number; y: number } =
    storage?.pos ?? useFallbackPile?.pos ?? useFallbackStore?.pos ?? bank ?? pile?.pos ?? store?.pos ?? hub;
  return { pile, store, at };
}

function energyReport(
  hubId: string,
  output: number,
  c0: number,
  deliveredTtl?: number,
  idle?: boolean
): Report<"energy"> {
  return idle
    ? { gave: [amount("energy", hubId, output)], cpu: nowCpu() - c0, deliveredTtl, idle: true }
    : { gave: [amount("energy", hubId, output)], cpu: nowCpu() - c0, deliveredTtl };
}

function waitForBankTile(
  creep: Creep,
  at: { x: number; y: number },
  cap: number,
  pile: Resource<RESOURCE_ENERGY> | undefined,
  store: { store: StoreDefinition } | undefined,
  needyLen: number,
  peers: FillerPeer[],
  blocked: Set<number>
): boolean {
  const scarce = (pile?.amount ?? 0) + (store?.store[RESOURCE_ENERGY] ?? 0) < cap;
  if (!scarce) return false;
  let taken = false;
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  for (const p of peers) {
    if (
      p.hasRoom &&
      (needyLen === 0 || p.loading) &&
      range(p.x, p.y, at.x, at.y) <= 1 &&
      range(p.x, p.y, cx, cy) <= 1
    ) {
      taken = true;
      break;
    }
  }
  if (!taken) return false;
  const terrain = creep.room.getTerrain();
  for (let x = at.x - 1; x <= at.x + 1; x++) {
    for (let y = at.y - 1; y <= at.y + 1; y++) {
      if (range(x, y, cx, cy) > 1 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (blocked.has(x * 50 + y) || creep.room.lookForAt(LOOK_CREEPS, x, y).length > 0) continue;
      creep.move(creep.pos.getDirectionTo(x, y));
      return true;
    }
  }
  return true;
}

function goHomeToBank(
  creep: Creep,
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  at: { x: number; y: number },
  atBank: boolean,
  cap: number,
  pile: Resource<RESOURCE_ENERGY> | undefined,
  store: { store: StoreDefinition } | undefined,
  needyLen: number,
  peers: FillerPeer[]
): void {
  if (atBank || waitForBankTile(creep, at, cap, pile, store, needyLen, peers, blocked)) return;
  const homeTarget = { x: at.x, y: at.y, room: hub.room };
  const sac = openLaneHome(creep, sacs, blocked, homeTarget);
  if (sac) followPath(creep, sac, 0, blocked, hub.room, homeTarget);
  else moveToward(creep, homeTarget, 1);
}

function isRoadTile(room: Room, x: number, y: number): boolean {
  const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
  for (const st of structs) {
    if (st.structureType === STRUCTURE_ROAD) return true;
  }
  const sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y);
  for (const cs of sites) {
    if (cs.structureType === STRUCTURE_ROAD) return true;
  }
  return false;
}

function canParkTile(room: Room, terrain: RoomTerrain, blocked: Set<number>, x: number, y: number): boolean {
  return (
    x >= 1 &&
    x <= 48 &&
    y >= 1 &&
    y <= 48 &&
    terrain.get(x, y) !== TERRAIN_MASK_WALL &&
    !blocked.has(x * 50 + y) &&
    !isRoadTile(room, x, y)
  );
}

function isOccupiedByOther(room: Room, x: number, y: number, selfId: Id<Creep>): boolean {
  const creeps = room.lookForAt(LOOK_CREEPS, x, y);
  for (const c of creeps) {
    if (c.id !== selfId) return true;
  }
  return false;
}

function pickParkTile(
  creep: Creep,
  terrain: RoomTerrain,
  blocked: Set<number>,
  anchors: { x: number; y: number }[],
  preferFirst: boolean
): { x: number; y: number } | undefined {
  let bestX = -1;
  let bestY = -1;
  let bestScore = Infinity;
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  const room = creep.room;
  const selfId = creep.id;
  for (let ai = 0; ai < anchors.length; ai++) {
    const anchor = anchors[ai];
    const prio = preferFirst && ai === 0 ? 0 : preferFirst ? 100 : 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const x = anchor.x + dx;
        const y = anchor.y + dy;
        if (!canParkTile(room, terrain, blocked, x, y) || isOccupiedByOther(room, x, y, selfId)) continue;
        const d = range(cx, cy, x, y);
        const sw = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 10 : 0;
        const score = prio + d * 2 + sw;
        if (score < bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
        }
      }
    }
  }
  return bestX >= 0 ? { x: bestX, y: bestY } : undefined;
}

function findAdjacentRefill(creep: Creep, needy: Refill[]): Refill | undefined {
  for (const r of needy) {
    if (near(creep, r)) return r;
  }
  return undefined;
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
  if (creep.room.name !== hub.room) {
    moveToward(creep, hub, 2);
    return energyReport(hub.id, output, c0, deliveredTtl);
  }
  const { pile, store, at } = fillerSupply(hub, creep);

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const needy = hub.refills ?? [];
  const need = refillNeed(hub);
  const minLoad = Math.min(cap, Math.max(50, Math.ceil(cap / 2)));
  let urgentSpawn = false;
  for (const r of needy) {
    if (r.structureType === STRUCTURE_SPAWN && r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50) {
      urgentSpawn = true;
      break;
    }
  }

  if (carried === 0) creep.memory.d = false;
  if (
    free === 0 ||
    (need > 0 && (carried >= need || (!pile && !store && (carried >= minLoad || (urgentSpawn && carried >= 50)))))
  ) {
    creep.memory.d = true;
  }

  const atBank = range(creep.pos.x, creep.pos.y, at.x, at.y) <= 1;
  if (atBank) deliveredTtl = markArrived(creep);

  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  let retireEmpty = ttl <= 2;
  let flushDepositAfterTransfer: { pos: RoomPosition } | undefined;
  if (ttl <= 54) {
    const storage = storageOf(hub);
    const bankPos = hub.bank;
    let deposit: typeof storage | NonNullable<WorldNode["stores"]>[number] | undefined;
    if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      deposit = storage;
    } else if (hub.stores) {
      for (const s of hub.stores) {
        if (
          (!bankPos || (s.pos.x === bankPos.x && s.pos.y === bankPos.y)) &&
          s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ) {
          deposit = s;
          break;
        }
      }
    }
    const depositPos = deposit?.pos ?? at;
    const cx = creep.pos.x;
    const cy = creep.pos.y;
    const distToDeposit = range(cx, cy, depositPos.x, depositPos.y);
    const idleThreshold = Math.max(10, distToDeposit + 4);
    let minNeedyDist = Infinity;
    let adjNeedy: Refill | undefined;
    for (const r of needy) {
      const d = range(cx, cy, r.pos.x, r.pos.y);
      if (d < minNeedyDist) minNeedyDist = d;
      if (!adjNeedy && d <= 1) adjNeedy = r;
    }
    const hasAdjNeedy = adjNeedy !== undefined;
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
      else if (!atBank && range(deposit!.pos.x, deposit!.pos.y, at.x, at.y) <= 1) {
        goHomeToBank(creep, hub, sacs, blocked, at, atBank, cap, pile, store, needy.length, peers);
      } else moveToward(creep, { x: deposit!.pos.x, y: deposit!.pos.y, room: hub.room }, 1);
      return energyReport(hub.id, output, c0, deliveredTtl);
    }
    if (ttl <= 2 && carried > 0 && deposit && near(creep, deposit)) {
      const adjFree = adjNeedy?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
      if ((ttl <= 1 && adjFree < carried) || (ttl === 2 && minNeedyDist > ttl)) {
        creep.memory.toSpawn = false;
        creep.transfer(deposit, RESOURCE_ENERGY);
        return energyReport(hub.id, output, c0, deliveredTtl);
      }
    }
  }
  if (retireEmpty && carried === 0) {
    creep.memory.retired = true;
    creep.memory.toSpawn = false;
    if (hub.spawns && hub.spawns.length > 0) creep.memory.recycle = true;
    stepOffExit(creep, hub, { reusePath: 4 });
    return energyReport(hub.id, output, c0, deliveredTtl);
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
    if (!atBank) goHomeToBank(creep, hub, sacs, blocked, at, atBank, cap, pile, store, needy.length, peers);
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
    if (took > 0 && needy.length > 0 && !findAdjacentRefill(creep, needy)) {
      const expected = Math.min(cap, carried + took);
      const willDepart =
        expected >= cap || expected >= need || (depleted && (expected >= minLoad || (urgentSpawn && expected >= 50)));
      if (willDepart) walkToRefill(creep, hub, sacs, blocked, needy, slot, peers);
    }
    return energyReport(hub.id, output, c0, deliveredTtl, needy.length === 0 && atBank);
  }

  const adjacent = findAdjacentRefill(creep, needy);
  let left = carried;
  let rest = needy;
  if (adjacent && creep.transfer(adjacent, RESOURCE_ENERGY) === OK) {
    output = Math.min(carried, adjacent.store.getFreeCapacity(RESOURCE_ENERGY));
    left -= output;
    if (needy.length === 1) {
      rest = [];
    } else {
      rest = [];
      for (const r of needy) {
        if (r !== adjacent) rest.push(r);
      }
    }
  }

  let parkedIdle = false;
  if (left === 0) goHomeToBank(creep, hub, sacs, blocked, at, atBank, cap, pile, store, needy.length, peers);
  else if (rest.length === 0) {
    creep.memory.toSpawn = false;
    const home = sacs[0];
    if (home && !adjacent) {
      const mTile = home.path[home.mouth];
      const terrain = creep.room.getTerrain();
      const room = creep.room;
      const cx = creep.pos.x;
      const cy = creep.pos.y;
      const nearMouth = mTile !== undefined && range(cx, cy, mTile.x, mTile.y) <= 1;

      let moved = false;
      if (mTile && canParkTile(room, terrain, blocked, mTile.x, mTile.y)) {
        if (cx !== mTile.x || cy !== mTile.y) {
          if (!isOccupiedByOther(room, mTile.x, mTile.y, creep.id)) {
            followPath(creep, home, home.mouth, blocked, hub.room);
            moved = true;
          } else if (!(canParkTile(room, terrain, blocked, cx, cy) && nearMouth)) {
            const park = pickParkTile(creep, terrain, blocked, [mTile, at], true);
            if (park) {
              moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
              moved = true;
            }
          }
        }
      } else if (!(canParkTile(room, terrain, blocked, cx, cy) && (nearMouth || atBank))) {
        const park = pickParkTile(creep, terrain, blocked, mTile ? [mTile, at] : [at], false);
        if (park) {
          moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
          moved = true;
        } else if (
          mTile &&
          (cx !== mTile.x || cy !== mTile.y) &&
          !(isOccupiedByOther(room, mTile.x, mTile.y, creep.id) && nearMouth)
        ) {
          followPath(creep, home, home.mouth, blocked, hub.room);
          moved = true;
        }
      }
      if (!moved) {
        stepOffExit(creep, hub, { reusePath: 4 });
        parkedIdle = true;
      }
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
      parkedIdle = true;
    }
  } else if (flushDepositAfterTransfer && !near(creep, flushDepositAfterTransfer)) {
    creep.memory.toSpawn = false;
    if (!atBank && range(flushDepositAfterTransfer.pos.x, flushDepositAfterTransfer.pos.y, at.x, at.y) <= 1) {
      goHomeToBank(creep, hub, sacs, blocked, at, atBank, cap, pile, store, needy.length, peers);
    } else {
      moveToward(creep, { x: flushDepositAfterTransfer.pos.x, y: flushDepositAfterTransfer.pos.y, room: hub.room }, 1);
    }
  } else if (!findAdjacentRefill(creep, rest)) {
    walkToRefill(creep, hub, sacs, blocked, rest, slot, peers);
  }
  return energyReport(hub.id, output, c0, deliveredTtl, rest.length === 0 && output === 0 && parkedIdle);
}

let cachedFillTick = -1;
let cachedFillRoom = "";
let cachedFillCreeps: Creep[] | undefined;
let cachedFillJob: string | undefined;
let cachedFillCrew: Creep[] = [];

function getFillerCrew(creeps: Creep[], roomName: string, job: string | undefined): Creep[] {
  const tick = Game.time;
  if (cachedFillTick === tick && cachedFillRoom === roomName && cachedFillCreeps === creeps && cachedFillJob === job) {
    return cachedFillCrew;
  }
  const crew: Creep[] = [];
  for (const c of creeps) {
    if (!c.spawning && c.memory.job === job) crew.push(c);
  }
  if (crew.length > 1) crew.sort((a, b) => a.name.localeCompare(b.name));
  cachedFillTick = tick;
  cachedFillRoom = roomName;
  cachedFillCreeps = creeps;
  cachedFillJob = job;
  cachedFillCrew = crew;
  return crew;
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
    const crew = getFillerCrew(graph.rooms[graph.roomName].creeps, graph.roomName, creep.memory.job);
    let slot = 0;
    const peers: FillerPeer[] = [];
    const selfId = creep.id;
    for (let idx = 0; idx < crew.length; idx++) {
      const c = crew[idx];
      if (c.id === selfId) {
        slot = idx;
      } else {
        peers.push({
          x: c.pos.x,
          y: c.pos.y,
          energy: c.store[RESOURCE_ENERGY],
          slot: idx,
          toSpawn: Boolean(c.memory.toSpawn),
          loading: !c.memory.d,
          hasRoom: c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        });
      }
    }
    return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
  }
};

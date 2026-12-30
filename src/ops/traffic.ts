/**
 * src/ops/traffic.ts — lets creeps trade places.
 *
 * A creep orders only its own move, so a standing creep in a narrow passage
 * blocks it. The engine moves two creeps through each other when both are
 * ordered to, so: paths treat creeps as merely a bit expensive, every move is
 * recorded, and after all creeps have acted each blocker that has no move of
 * its own is ordered into the tile its mover is leaving. A hauler outranks a
 * working creep and moves it even off its own move: workers swapping among
 * themselves otherwise win that tile every tick and never let it through.
 *
 * The engine gives a contested tile to the creep with the longest queue behind
 * it, so a ring of loaded and empty haulers in a narrow pass can freeze for
 * good. A loaded hauler that has stood still for STUCK_TICKS moves an empty one back.
 *
 * From an exit tile the cheapest way into the same room may lead back out and in by a drier exit. The engine cuts a
 * path where it leaves the room, so that one is empty and the border throws the creep to and fro. It then takes the
 * way that stays inside, if there is one.
 */

import { GUARDED_COST, eachGuardedTile, isClosed, isGuarded } from "./paths";
import { inPeril, perilIn } from "./perils";
import { doorToward } from "./rooms";

/** Path cost of a tile with a creep on it (plain is 2, swamp 10). */
const CREEP_COST = 4;
const HEAVY_WORKER_COST = 24;
/** High enough to walk round a keeper, and no wall to a creep whose goal lies there. */
const PERIL_COST = 100;
/** A plain tile costs 2 here and 1 in a priced walk. */
const GUARDED_TILE_COST = 2 * GUARDED_COST;
const WALL = 1;
const WORK_RANGE = {
  harvest: 1,
  upgradeController: 3,
  build: 3,
  repair: 3,
  withdraw: 1,
  pickup: 1,
  transfer: 1
} as const;
const DIRECTIONS: Record<number, [number, number]> = {
  1: [0, -1],
  2: [1, -1],
  3: [1, 0],
  4: [1, 1],
  5: [0, 1],
  6: [-1, 1],
  7: [-1, 0],
  8: [-1, -1]
};
const EXIT_BORDERS: [ExitKey, (i: number) => [number, number]][] = [
  ["1", i => [i, 0]],
  ["3", i => [49, i]],
  ["5", i => [i, 49]],
  ["7", i => [0, i]]
];

const labPosts = new Map<string, { x: number; y: number }[]>();
/** Everyone but the tender walks round the tiles it works from. */
export const keepForTender = (roomName: string, posts: { x: number; y: number }[]): void => {
  labPosts.set(roomName, posts);
};

let intents = new Map<string, DirectionConstant>();
let working = new Map<string, { pos: RoomPosition; range: number }[]>();

let stuck = new Map<string, { room: string; x: number; y: number; ticks: number; dir: DirectionConstant }>();
const STUCK_TICKS = 2;
/** Shorter waits are normal in a crowd: serving them out of turn costs more than it saves. */
const HELD_UP_TICKS = 20;

const jobOf = (c: Creep): string => c.memory.job ?? "";
const isMiner = (c: Creep): boolean => jobOf(c).startsWith("mine:") || jobOf(c).startsWith("mineMineral:");
const anchored = (c: Creep): boolean =>
  !c.my || (isMiner(c) && Boolean(c.memory.arrived)) || c.getActiveBodyparts?.(MOVE) === 0;
const heavyWorker = (c: Creep): boolean => c.getActiveBodyparts(WORK) > c.getActiveBodyparts(MOVE);
const hauler = (c: Creep): boolean => c.getActiveBodyparts(WORK) === 0;
const tender = (c: Creep): boolean => jobOf(c).startsWith("react:");
const hunter = (c: Creep): boolean => jobOf(c).startsWith("hunt:");

/** From safety into a keeper's reach: everyone but the hunter waits instead. */
function walksIntoPeril(c: Creep, direction: DirectionConstant): boolean {
  const { roomName, x, y } = c.pos;
  const [dx, dy] = DIRECTIONS[direction];
  return !hunter(c) && inPeril(roomName, x + dx, y + dy) && !inPeril(roomName, x, y);
}

function eachBirthTile(roomName: string, fn: (x: number, y: number) => void): void {
  const spawns = Game.spawns;
  if (!spawns) return;
  for (const s of Object.values(spawns)) {
    if (s.pos.roomName !== roomName || !s.spawning?.directions) continue;
    const baby = Game.creeps?.[s.spawning.name];
    if (!baby || baby.getActiveBodyparts?.(MOVE) !== 0) continue;
    for (const d of s.spawning.directions) {
      const offset = DIRECTIONS[d];
      if (offset) fn(s.pos.x + offset[0], s.pos.y + offset[1]);
    }
  }
}

function isBirthTile(roomName: string, x: number, y: number): boolean {
  let hit = false;
  eachBirthTile(roomName, (bx, by) => {
    if (bx === x && by === y) hit = true;
  });
  return hit;
}

function walksIntoBirth(c: Creep, direction: DirectionConstant): boolean {
  const offset = DIRECTIONS[direction];
  if (!offset) return false;
  return isBirthTile(c.pos.roomName, c.pos.x + offset[0], c.pos.y + offset[1]);
}
const LOADS_AT_SOURCE = /^(haul:src|roadHaul:src|haulMineral):/;
const waitsForLoad = (c: Creep): boolean =>
  LOADS_AT_SOURCE.test(jobOf(c)) && !c.memory.d && c.store.getUsedCapacity() === 0;

const isSupply = (s: Structure): boolean =>
  s.structureType === STRUCTURE_STORAGE ||
  s.structureType === STRUCTURE_CONTAINER ||
  s.structureType === STRUCTURE_LINK;

function keepsSupply(blocker: Creep, x: number, y: number): boolean {
  const room = Game.rooms?.[blocker.pos.roomName];
  if (!room || typeof room.lookForAtArea !== "function") return true;
  const { x: bx, y: by } = blocker.pos;
  const top = Math.max(0, by - 1);
  const left = Math.max(0, bx - 1);
  const bottom = Math.min(49, by + 1);
  const right = Math.min(49, bx + 1);
  const near = (pos: RoomPosition): boolean => Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)) <= 1;
  if (
    typeof LOOK_STRUCTURES !== "undefined" &&
    !room
      .lookForAtArea(LOOK_STRUCTURES, top, left, bottom, right, true)
      .every(e => !isSupply(e.structure) || near(e.structure.pos))
  ) {
    return false;
  }
  if (
    typeof LOOK_RESOURCES !== "undefined" &&
    !room
      .lookForAtArea(LOOK_RESOURCES, top, left, bottom, right, true)
      .every(e => e.resource.resourceType !== RESOURCE_ENERGY || e.resource.amount <= 0 || near(e.resource.pos))
  ) {
    return false;
  }
  return true;
}

const MAX_TUCK_DEPTH = 4;
const ALL_DIRS: DirectionConstant[] = [1, 2, 3, 4, 5, 6, 7, 8];
interface TuckStep {
  creep: Creep;
  dir: DirectionConstant;
  tx: number;
  ty: number;
}

const tileKey = (room: string, x: number, y: number): string => `${room}:${x},${y}`;

const isPassable = (s: Structure): boolean =>
  (typeof STRUCTURE_ROAD !== "undefined" && s.structureType === STRUCTURE_ROAD) ||
  (typeof STRUCTURE_CONTAINER !== "undefined" && s.structureType === STRUCTURE_CONTAINER) ||
  (typeof STRUCTURE_RAMPART !== "undefined" &&
    s.structureType === STRUCTURE_RAMPART &&
    (Boolean((s as StructureRampart).my) || Boolean((s as StructureRampart).isPublic)));

const isBusyBuilding = (s: Structure): boolean =>
  (typeof STRUCTURE_SPAWN !== "undefined" && s.structureType === STRUCTURE_SPAWN) ||
  (typeof STRUCTURE_STORAGE !== "undefined" && s.structureType === STRUCTURE_STORAGE) ||
  (typeof STRUCTURE_TERMINAL !== "undefined" && s.structureType === STRUCTURE_TERMINAL) ||
  (typeof STRUCTURE_LINK !== "undefined" && s.structureType === STRUCTURE_LINK) ||
  (typeof STRUCTURE_LAB !== "undefined" && s.structureType === STRUCTURE_LAB) ||
  (typeof STRUCTURE_FACTORY !== "undefined" && s.structureType === STRUCTURE_FACTORY) ||
  (typeof STRUCTURE_POWER_SPAWN !== "undefined" && s.structureType === STRUCTURE_POWER_SPAWN) ||
  (typeof STRUCTURE_NUKER !== "undefined" && s.structureType === STRUCTURE_NUKER) ||
  (typeof STRUCTURE_EXTRACTOR !== "undefined" && s.structureType === STRUCTURE_EXTRACTOR);

const isRoadAt = (room: Room, x: number, y: number): boolean =>
  typeof STRUCTURE_ROAD !== "undefined" &&
  ((typeof LOOK_STRUCTURES !== "undefined" &&
    room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === STRUCTURE_ROAD)) ||
    (typeof LOOK_CONSTRUCTION_SITES !== "undefined" &&
      room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(s => s.structureType === STRUCTURE_ROAD)));

function isReservedPost(roomName: string, x: number, y: number): boolean {
  return isBirthTile(roomName, x, y) || Boolean(labPosts.get(roomName)?.some(p => p.x === x && p.y === y));
}

function isNearBusyBuilding(room: Room, x: number, y: number): boolean {
  if (typeof LOOK_STRUCTURES === "undefined" || typeof room.lookForAtArea !== "function") return false;
  const top = Math.max(0, y - 1);
  const left = Math.max(0, x - 1);
  const bottom = Math.min(49, y + 1);
  const right = Math.min(49, x + 1);
  return room.lookForAtArea(LOOK_STRUCTURES, top, left, bottom, right, true).some(e => isBusyBuilding(e.structure));
}

const isBusyTile = (room: Room, x: number, y: number): boolean =>
  isReservedPost(room.name, x, y) || isRoadAt(room, x, y) || isNearBusyBuilding(room, x, y);

const isEmptyPureCarry = (c: Creep): boolean => {
  if (c.store.getUsedCapacity() > 0) return false;
  if (typeof CARRY === "undefined" || typeof MOVE === "undefined") return hauler(c);
  return Array.isArray(c.body) ? c.body.every(p => p.type === CARRY || p.type === MOVE) : hauler(c);
};

function canSwap(blocker: Creep, x: number, y: number, allowDisplace = false): boolean {
  if (!blocker.my || blocker.spawning || blocker.fatigue > 0 || anchored(blocker)) return false;
  if (allowDisplace) return true;
  const inRange = (working.get(blocker.name) ?? []).every(
    w => Math.max(Math.abs(w.pos.x - x), Math.abs(w.pos.y - y)) <= w.range
  );
  return inRange && (!heavyWorker(blocker) || keepsSupply(blocker, x, y));
}

function findTuckChain(
  mover: Creep,
  blocker: Creep,
  occupant: Map<string, Creep>,
  claimed: Set<string>,
  tucked: Set<string>
): TuckStep[] | undefined {
  const roomName = mover.pos.roomName;
  const room = Game.rooms?.[roomName];
  if (!room || typeof Game.map?.getRoomTerrain !== "function" || typeof room.lookForAt !== "function") {
    return undefined;
  }
  const terrain = Game.map.getRoomTerrain(roomName);
  const canTuck = (c: Creep): boolean =>
    c.my &&
    !c.spawning &&
    c.fatigue === 0 &&
    !anchored(c) &&
    !isMiner(c) &&
    heavyWorker(c) &&
    !intents.has(c.name) &&
    !tucked.has(c.name);
  const isOpen = (x: number, y: number, fromX: number, fromY: number): boolean =>
    x > 0 &&
    x < 49 &&
    y > 0 &&
    y < 49 &&
    terrain.get(x, y) !== WALL &&
    !isBirthTile(roomName, x, y) &&
    (!inPeril(roomName, x, y) || inPeril(roomName, fromX, fromY)) &&
    (typeof LOOK_STRUCTURES === "undefined" || room.lookForAt(LOOK_STRUCTURES, x, y).every(isPassable));
  const score = (x: number, y: number): [number, number] => {
    const dx = x - mover.pos.x;
    const dy = y - mover.pos.y;
    return [Math.max(Math.abs(dx), Math.abs(dy)), dx * dx + dy * dy];
  };
  const moverKey = tileKey(roomName, mover.pos.x, mover.pos.y);
  const visited = new Set<string>([blocker.name]);
  const bfs: { creep: Creep; steps: TuckStep[] }[] = [{ creep: blocker, steps: [] }];
  while (bfs.length > 0) {
    const node = bfs.shift()!;
    if (node.steps.length >= MAX_TUCK_DEPTH) continue;
    const cur = node.creep;
    const empty: { step: TuckStep; sc: [number, number] }[] = [];
    const nextNodes: { creep: Creep; steps: TuckStep[] }[] = [];
    for (const d of ALL_DIRS) {
      const [dx, dy] = DIRECTIONS[d];
      const nx = cur.pos.x + dx;
      const ny = cur.pos.y + dy;
      const tk = tileKey(roomName, nx, ny);
      if (tk === moverKey || claimed.has(tk)) continue;
      if (!isOpen(nx, ny, cur.pos.x, cur.pos.y)) continue;
      if (!canSwap(cur, nx, ny, false)) continue;
      const steps = [...node.steps, { creep: cur, dir: d, tx: nx, ty: ny }];
      const occ = occupant.get(tk);
      if (!occ) {
        empty.push({ step: steps[steps.length - 1], sc: score(nx, ny) });
      } else if (canTuck(occ) && !visited.has(occ.name)) {
        visited.add(occ.name);
        nextNodes.push({ creep: occ, steps });
      }
    }
    if (empty.length > 0) {
      empty.sort((a, b) => b.sc[0] - a.sc[0] || b.sc[1] - a.sc[1]);
      return [...node.steps, empty[0].step];
    }
    for (const next of nextNodes) bfs.push(next);
  }
  return undefined;
}

type WorkVerb = keyof typeof WORK_RANGE;
type MoveFn = (this: Creep, target: DirectionConstant | Creep) => ScreepsReturnCode;
type WorkFn = (this: Creep, target: { pos: RoomPosition }, ...rest: unknown[]) => ScreepsReturnCode;
type MoveToFn = (
  this: Creep,
  a: number | RoomPosition | { pos: RoomPosition },
  b?: number | MoveToOpts,
  c?: MoveToOpts
) => ScreepsReturnCode;

const onBorder = ({ x, y }: RoomPosition): boolean => x === 0 || x === 49 || y === 0 || y === 49;

let shutMatrix: CostMatrix | undefined;

/** A room no path may enter: every border tile is blocked. */
function shut(): CostMatrix {
  if (shutMatrix) return shutMatrix;
  shutMatrix = new PathFinder.CostMatrix();
  for (let i = 0; i < 50; i++) {
    for (const [x, y] of [
      [0, i],
      [49, i],
      [i, 0],
      [i, 49]
    ])
      shutMatrix.set(x, y, 255);
  }
  return shutMatrix;
}

export function installTraffic(): void {
  const proto = Creep.prototype as unknown as {
    move: MoveFn;
    moveTo: MoveToFn;
  } & Record<WorkVerb, WorkFn>;
  const move = proto.move;
  proto.move = function (this: Creep, target: DirectionConstant | Creep): ScreepsReturnCode {
    if (typeof target === "number" && walksIntoPeril(this, target)) return OK;
    if (typeof target === "number" && walksIntoBirth(this, target)) {
      if (this.memory) {
        // eslint-disable-next-line no-underscore-dangle
        delete this.memory._move;
      }
      return OK;
    }
    const rc = move.call(this, target);
    if (rc === OK && typeof target === "number") intents.set(this.name, target);
    return rc;
  };

  for (const [verb, range] of Object.entries(WORK_RANGE) as [WorkVerb, number][]) {
    const act = proto[verb];
    proto[verb] = function (this: Creep, target: { pos: RoomPosition }, ...rest: unknown[]): ScreepsReturnCode {
      const rc = act.call(this, target, ...rest);
      if (rc === OK) working.set(this.name, [...(working.get(this.name) ?? []), { pos: target.pos, range }]);
      return rc;
    };
  }

  const moveTo = proto.moveTo;
  proto.moveTo = function (
    this: Creep,
    a: number | RoomPosition | { pos: RoomPosition },
    b?: number | MoveToOpts,
    c?: MoveToOpts
  ): ScreepsReturnCode {
    const byXY = typeof a === "number";
    const target = byXY ? this.pos : (a as RoomPosition | { pos: RoomPosition });
    const here = { room: this.pos.roomName, x: this.pos.x, y: this.pos.y };
    const door = doorToward(here, ("pos" in target ? target.pos : target).roomName);
    const goal = door ? new RoomPosition(door.x, door.y, door.room) : target;
    const goalPos = "pos" in goal ? goal.pos : goal;
    const goalRoom = goalPos.roomName;
    const opts: MoveToOpts = {
      ...((byXY ? c : b) as MoveToOpts | undefined),
      ...(door ? { range: 0, maxRooms: undefined } : {}),
      ignoreCreeps: true,
      costCallback: (roomName: string, matrix: CostMatrix) => {
        const room = Game.rooms[roomName];
        const guarded = isGuarded(roomName);
        const closed = isClosed(roomName);
        if (closed && roomName !== this.pos.roomName && roomName !== goalRoom) return shut();
        let terrain: RoomTerrain | undefined;
        const terrainOf = (): RoomTerrain => {
          if (!terrain) terrain = Game.map.getRoomTerrain(roomName);
          return terrain;
        };
        if (guarded) {
          // A cost overrides the terrain under it, walls included.
          const t = terrainOf();
          eachGuardedTile(roomName, (x, y) => {
            if (t.get(x, y) === WALL || matrix.get(x, y) >= GUARDED_TILE_COST) return;
            matrix.set(x, y, GUARDED_TILE_COST);
          });
        }
        if (room) {
          const wait = stuck.get(this.name);
          const off =
            wait &&
            wait.ticks >= HELD_UP_TICKS &&
            wait.room === roomName &&
            wait.x === this.pos.x &&
            wait.y === this.pos.y
              ? DIRECTIONS[wait.dir]
              : undefined;
          const bx = off ? wait!.x + off[0] : -1;
          const by = off ? wait!.y + off[1] : -1;
          for (const other of room.find(FIND_CREEPS)) {
            if (other.id === this.id) continue;
            const cost =
              !other.my || anchored(other)
                ? 255
                : heavyWorker(other) || (other.pos.x === bx && other.pos.y === by)
                ? HEAVY_WORKER_COST
                : CREEP_COST;
            matrix.set(other.pos.x, other.pos.y, cost);
          }
          eachBirthTile(roomName, (x, y) => matrix.set(x, y, 255));
          for (const { x, y } of (!tender(this) && labPosts.get(roomName)) || []) {
            matrix.set(x, y, Math.max(matrix.get(x, y), PERIL_COST));
          }
          for (const tile of (!hunter(this) && perilIn(roomName)?.tiles) || []) {
            const [x, y] = [Math.floor(tile / 50), tile % 50];
            if (matrix.get(x, y) < PERIL_COST) matrix.set(x, y, PERIL_COST);
          }
        }
        const exits = typeof Game.map.describeExits === "function" ? Game.map.describeExits(roomName) : null;
        if (exits) {
          for (const [key, at] of EXIT_BORDERS) {
            const neighbor = exits[key];
            if (!neighbor || neighbor === goalRoom) continue;
            const penalty = isClosed(neighbor) ? 255 : isGuarded(neighbor) ? GUARDED_TILE_COST : 0;
            if (!penalty) continue;
            const t = terrainOf();
            for (let i = 0; i < 50; i++) {
              const [x, y] = at(i);
              if (t.get(x, y) === WALL || matrix.get(x, y) >= penalty) continue;
              matrix.set(x, y, penalty);
            }
          }
        }
        return matrix;
      }
    };
    const rc = byXY ? moveTo.call(this, a, b, opts) : moveTo.call(this, goal, opts);
    if (!onBorder(this.pos) || rc !== ERR_NO_PATH || goalRoom !== here.room || opts.maxRooms === 1) return rc;
    const end = byXY
      ? new RoomPosition(a as number, b as number, here.room)
      : new RoomPosition(goalPos.x, goalPos.y, here.room);
    const inside = { ...opts, maxRooms: 1 };
    const last = this.pos.findPathTo(end, inside).pop();
    if (!last || Math.max(Math.abs(last.x - end.x), Math.abs(last.y - end.y)) > (opts.range ?? 0)) return rc;
    // eslint-disable-next-line no-underscore-dangle
    delete this.memory._move;
    return moveTo.call(this, end, inside);
  };
}

/** Call before any creep acts. */
export function beginTraffic(): void {
  const still = new Map<string, { room: string; x: number; y: number; ticks: number; dir: DirectionConstant }>();
  for (const [name, dir] of intents.entries()) {
    const c = Game.creeps[name];
    if (!c || c.fatigue > 0) continue;
    const was = stuck.get(name);
    const same = was !== undefined && was.room === c.pos.roomName && was.x === c.pos.x && was.y === c.pos.y;
    still.set(name, { room: c.pos.roomName, x: c.pos.x, y: c.pos.y, ticks: same ? was!.ticks + 1 : 0, dir });
  }
  stuck = still;
  intents = new Map();
  working = new Map();
}

/** Call after every creep has acted. */
export function resolveTraffic(): void {
  if (intents.size === 0) return;
  const occupant = new Map<string, Creep>();
  for (const c of Object.values(Game.creeps)) occupant.set(tileKey(c.pos.roomName, c.pos.x, c.pos.y), c);

  const claimed = new Set<string>();
  for (const [name, dir] of intents.entries()) {
    const c = Game.creeps[name];
    const off = DIRECTIONS[dir];
    if (!c || !off || c.fatigue > 0) continue;
    claimed.add(tileKey(c.pos.roomName, c.pos.x + off[0], c.pos.y + off[1]));
  }
  const tucked = new Set<string>();

  // Whoever is held up for good asks first: a blocker makes one move a tick, and two creeps trading places use it up.
  const waited = (name: string): number => {
    const ticks = stuck.get(name)?.ticks ?? 0;
    return ticks >= HELD_UP_TICKS ? ticks : 0;
  };
  // Blockers ordered here join the queue, so a whole column shuffles forward.
  const queue = [...intents.keys()].sort((a, b) => waited(b) - waited(a));
  for (const name of queue) {
    if (tucked.has(name)) continue;
    const mover = Game.creeps[name];
    const direction = intents.get(name);
    if (!mover || !direction || mover.fatigue > 0) continue;
    const [dx, dy] = DIRECTIONS[direction];
    const blocker = occupant.get(tileKey(mover.pos.roomName, mover.pos.x + dx, mover.pos.y + dy));
    if (!blocker || tucked.has(blocker.name)) continue;
    const held = (stuck.get(mover.name)?.ticks ?? 0) >= STUCK_TICKS;
    const passesEmpty = held && Boolean(mover.memory.d) && !blocker.memory.d && blocker.store.getUsedCapacity() === 0;
    const pushes =
      hauler(mover) && !tender(mover)
        ? hauler(blocker)
          ? passesEmpty
          : !isMiner(blocker)
        : held && isMiner(mover) && waitsForLoad(blocker);
    if (isBirthTile(mover.pos.roomName, mover.pos.x, mover.pos.y)) continue;
    if (!canSwap(blocker, mover.pos.x, mover.pos.y, pushes)) continue;
    if (intents.has(blocker.name) && !pushes) continue;
    if (
      pushes &&
      heavyWorker(blocker) &&
      !intents.has(blocker.name) &&
      !canSwap(blocker, mover.pos.x, mover.pos.y, false)
    ) {
      const chain = findTuckChain(mover, blocker, occupant, claimed, tucked);
      if (chain) {
        let ok = true;
        for (let i = chain.length - 1; i >= 0; i--) {
          const step = chain[i];
          if (step.creep.move(step.dir) !== OK) {
            ok = false;
            break;
          }
          tucked.add(step.creep.name);
          claimed.add(tileKey(mover.pos.roomName, step.tx, step.ty));
        }
        if (ok) continue;
      }
    }
    const back = (((direction + 3) % 8) + 1) as DirectionConstant;
    if (blocker.move(back) === OK) queue.push(blocker.name);
  }
}

const SWAMP = 2;

/**
 * If an idle or waiting creep is standing on a road, reserved post, or beside a spawn or key building,
 * step it onto the best open neighbour. Empty pure-CARRY creeps prefer swamp over plain since they pay no fatigue.
 */
export function stepOffBusyTile(creep: Creep): boolean {
  if (!creep.my || creep.spawning || creep.fatigue > 0 || anchored(creep)) return false;
  if (intents.has(creep.name) || working.has(creep.name) || heavyWorker(creep)) return false;
  const { roomName, x, y } = creep.pos;
  const room = Game.rooms?.[roomName];
  if (!room || typeof Game.map?.getRoomTerrain !== "function" || typeof room.lookForAt !== "function") return false;
  if (!isBusyTile(room, x, y)) return false;

  const terrain = Game.map.getRoomTerrain(roomName);
  const emptyCarry = isEmptyPureCarry(creep);
  let best: { dir: DirectionConstant; score: number } | undefined;

  for (const dir of ALL_DIRS) {
    const [dx, dy] = DIRECTIONS[dir];
    const nx = x + dx;
    const ny = y + dy;
    if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
    const tile = terrain.get(nx, ny);
    if (tile === WALL) continue;
    if (isReservedPost(roomName, nx, ny)) continue;
    if (inPeril(roomName, nx, ny) && !inPeril(roomName, x, y)) continue;
    if (typeof LOOK_STRUCTURES !== "undefined" && !room.lookForAt(LOOK_STRUCTURES, nx, ny).every(isPassable)) continue;
    if (typeof LOOK_CREEPS !== "undefined" && room.lookForAt(LOOK_CREEPS, nx, ny).length > 0) continue;

    const road = isRoadAt(room, nx, ny);
    const nearBldg = isNearBusyBuilding(room, nx, ny);
    const bucket = !road && !nearBldg ? 0 : !road ? 100 : 200;
    const swamp = tile === SWAMP;
    const terrainCost = emptyCarry ? (swamp ? 0 : 1) : swamp ? 10 : 0;
    const score = bucket + terrainCost;
    if (!best || score < best.score) best = { dir, score };
  }

  if (!best) return false;
  return creep.move(best.dir) === OK;
}

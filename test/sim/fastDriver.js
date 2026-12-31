/**
 * fastDriver.js — minimal in-process driver for @screeps/engine.
 *
 * Loaded via process.env.DRIVER_MODULE (the engine's own hook in utils.js).
 * Replaces isolated-vm, multi-process IPC, LokiJS, zlib terrain packing,
 * and the native C++ pathfinder with direct in-memory JS equivalents so
 * local simulations run the REAL @screeps/engine game API and processor
 * intent rules at hundreds of ticks per second on modern Node.
 */
"use strict";

const { EventEmitter } = require("events");
const vm = require("vm");
const C = require("@screeps/common/lib/constants");

const config = new EventEmitter();
config.mainLoopMinDuration = 0;
config.historyChunkSize = 0;
config.cpuMaxPerTick = 500;
config.cpuBucketSize = 10000;

exports.constants = C;
exports.config = config;
exports.strongholds = require("@screeps/common/lib/strongholds");
exports.getWorldSize = () => 255;
exports.bufferFromBase64 = b64 => Buffer.from(b64, "base64");
exports.system = { resetAllData() {} };

// --- Cached vm.Script evaluator (no isolated-vm) ---
const scriptCache = new Map();
exports.evalCode = function evalCode(mod, globals, returnValue) {
  if (!returnValue && mod.name === "__mainLoop" && mod.exports && typeof mod.exports.loop === "function") {
    const oldModule = globals.__module;
    globals.__module = mod;
    try {
      return mod.exports.loop();
    } finally {
      globals.__module = oldModule;
    }
  }
  const oldModule = globals.__module;
  globals.__module = mod;
  try {
    if (returnValue) {
      return vm.runInContext(String(mod.code), globals.__vmContext, { filename: mod.name });
    }
    const key = `${mod.user}:${mod.name}:${mod.timestamp}`;
    let script = scriptCache.get(key);
    if (!script) {
      const wrapped = `(function __module(module,exports){ ${mod.code}\n})(__module, __module.exports)`;
      script = new vm.Script(wrapped, { filename: mod.name });
      scriptCache.set(key, script);
    }
    return script.runInContext(globals.__vmContext);
  } finally {
    globals.__module = oldModule;
  }
};

exports.clearScriptCache = function clearScriptCache() {
  scriptCache.clear();
};

// --- Direct in-memory room terrain store for the pure-JS PathFinder ---
const terrainByRoom = new Map();
exports.setTerrainMap = function setTerrainMap(map) {
  terrainByRoom.clear();
  for (const [roomName, arr] of Object.entries(map)) {
    terrainByRoom.set(roomName, arr);
  }
};

// --- Minimal binary min-heap for A* ---
class MinHeap {
  constructor() {
    this.f = [];
    this.node = [];
  }
  get size() {
    return this.node.length;
  }
  push(n, priority) {
    const f = this.f;
    const node = this.node;
    let i = node.length;
    f.push(priority);
    node.push(n);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (f[p] <= priority) break;
      f[i] = f[p];
      node[i] = node[p];
      i = p;
    }
    f[i] = priority;
    node[i] = n;
  }
  pop() {
    const f = this.f;
    const node = this.node;
    const top = node[0];
    const lastN = node.pop();
    const lastF = f.pop();
    const len = node.length;
    if (len > 0) {
      let i = 0;
      while (true) {
        let l = (i << 1) + 1;
        if (l >= len) break;
        const r = l + 1;
        let m = l;
        if (r < len && f[r] < f[l]) m = r;
        if (f[m] >= lastF) break;
        f[i] = f[m];
        node[i] = node[m];
        i = m;
      }
      f[i] = lastF;
      node[i] = lastN;
    }
    return top;
  }
}

const DIRS = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
];

function cheb(ax, ay, bx, by) {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return dx > dy ? dx : dy;
}

const onEdge = v => (((v + 1) % 50) + 50) % 50 < 2;

function posKey(x, y) {
  return x * 50 + y;
}

function roomOrigin(roomName) {
  const [, we, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(roomName);
  return { x: (we === "W" ? -Number(x) - 1 : Number(x)) * 50, y: (ns === "N" ? -Number(y) - 1 : Number(y)) * 50 };
}

function roomAt(wx, wy) {
  const rx = Math.floor(wx / 50);
  const ry = Math.floor(wy / 50);
  return `${rx < 0 ? "W" + (-rx - 1) : "E" + rx}${ry < 0 ? "N" + (-ry - 1) : "S" + ry}`;
}

// On by default (pass { realBorders: false } to FastSim to opt out). When on, border searches
// cost what the game's own pathfinder (pf.cc) says: no step goes along an edge, whoever walks onto an
// edge goes on across it, whoever has crossed goes on inward, and from an exit tile the way to a goal
// in the same room may lead out and back in.
let realBorders = true;
exports.setRealBorders = on => {
  realBorders = on;
};

// A search whose goals all lie in other rooms: one A* over world coordinates. A border is
// crossed straight, from an edge tile to the tile facing it.
function searchAcrossRooms(origin, goals, opts, initialRoom) {
  const plainCost = opts.plainCost !== undefined ? opts.plainCost : 1;
  const swampCost = opts.swampCost !== undefined ? opts.swampCost : 5;
  const maxOps = opts.maxOps !== undefined ? opts.maxOps : 20000;
  const maxRooms = opts.maxRooms !== undefined ? opts.maxRooms : 16;
  const weight = opts.heuristicWeight !== undefined ? opts.heuristicWeight : 1.2;

  const rooms = new Map();
  let roomCount = 0;
  if (initialRoom !== undefined) {
    rooms.set(origin.roomName, initialRoom);
    if (initialRoom) roomCount = 1;
  }
  const roomData = name => {
    if (!rooms.has(name)) {
      let data = null;
      if (roomCount < maxRooms) {
        const terrain = terrainByRoom.get(name);
        if (terrain) {
          const cb = opts.roomCallback ? opts.roomCallback(name) : null;
          if (cb !== false) {
            data = { terrain, matrix: cb && cb._bits };
            roomCount++;
          }
        }
      }
      rooms.set(name, data);
    }
    return rooms.get(name);
  };
  const tileCost = (wx, wy) => {
    const data = roomData(roomAt(wx, wy));
    if (!data) return 255;
    const x = ((wx % 50) + 50) % 50;
    const y = ((wy % 50) + 50) % 50;
    const override = data.matrix ? data.matrix[x * 50 + y] : 0;
    if (override > 0) return override;
    const t = data.terrain[y * 50 + x];
    if (t & C.TERRAIN_MASK_WALL) return 255;
    return t & C.TERRAIN_MASK_SWAMP ? swampCost : plainCost;
  };

  const targets = goals.map(g => {
    const o = roomOrigin(g.roomName);
    return { x: o.x + g.x, y: o.y + g.y, range: g.range, roomName: g.roomName };
  });
  const h = (x, y) => {
    let best = Infinity;
    for (let i = 0; i < targets.length; i++) {
      const g = targets[i];
      const d = cheb(x, y, g.x, g.y) - g.range;
      const v = d > 0 ? d : 0;
      if (v < best) best = v;
    }
    return best * weight;
  };
  const isGoal = (x, y) => {
    for (let i = 0; i < targets.length; i++) {
      const g = targets[i];
      if (cheb(x, y, g.x, g.y) <= g.range && roomAt(x, y) === g.roomName) return true;
    }
    return false;
  };

  const start = roomOrigin(origin.roomName);
  const first = { x: start.x + origin.x, y: start.y + origin.y, g: 0, parent: null };
  const firstH = h(first.x, first.y);
  const coordKey = (x, y) => (x + 32768) * 65536 + (y + 32768);
  const nodes = new Map([[coordKey(first.x, first.y), first]]);
  const heap = new MinHeap();
  heap.push(first, firstH);
  let ops = 0;
  let best = first;
  let bestH = firstH;
  let found = null;

  while (heap.size > 0 && ops < maxOps) {
    const cur = heap.pop();
    if (cur.closed) continue;
    cur.closed = true;
    ops++;
    if (isGoal(cur.x, cur.y)) {
      found = cur;
      break;
    }
    const curH = h(cur.x, cur.y);
    if (curH < bestH) {
      bestH = curH;
      best = cur;
    }
    const curRx = Math.floor(cur.x / 50);
    const curRy = Math.floor(cur.y / 50);
    const atEdge = realBorders && cur.parent !== null && (onEdge(cur.x) || onEdge(cur.y));
    const mustCross = atEdge && Math.floor(cur.parent.x / 50) === curRx && Math.floor(cur.parent.y / 50) === curRy;
    for (let d = 0; d < 8; d++) {
      const dx = DIRS[d][0];
      const dy = DIRS[d][1];
      const x = cur.x + dx;
      const y = cur.y + dy;
      const crossesX = Math.floor(x / 50) !== curRx;
      const crossesY = Math.floor(y / 50) !== curRy;
      if ((crossesX && dy !== 0) || (crossesY && dx !== 0)) continue;
      if (realBorders && ((dx === 0 && onEdge(cur.x)) || (dy === 0 && onEdge(cur.y)))) continue;
      if (atEdge && (crossesX || crossesY) !== mustCross) continue;
      const cost = tileCost(x, y);
      if (cost >= 255) continue;
      const key = coordKey(x, y);
      const g = cur.g + cost;
      const seen = nodes.get(key);
      if (seen && (seen.closed || seen.g <= g)) continue;
      const next = { x, y, g, parent: cur };
      nodes.set(key, next);
      heap.push(next, g + h(x, y));
    }
  }

  const end = found || best;
  const path = [];
  for (let n = end; n !== first; n = n.parent) {
    const x = ((n.x % 50) + 50) % 50;
    const y = ((n.y % 50) + 50) % 50;
    const roomName = roomAt(n.x, n.y);
    path.push(
      pfGlobals && pfGlobals.RoomPosition ? new pfGlobals.RoomPosition(x, y, roomName) : { x, y, roomName }
    );
  }
  path.reverse();
  return { path, ops, cost: end.g, incomplete: !found };
}

// Reusable scratch buffers for single-room PathFinder.search (generation-stamped, zero per-call allocation).
const pfGScore = new Float64Array(2500);
const pfParent = new Int16Array(2500);
const pfStamp = new Uint32Array(2500);
let pfGen = 0;

// Pure-JS PathFinder (matches Screeps RoomPosition costs & options).
let pfGlobals = null;
exports.pathFinder = {
  make(globals) {
    pfGlobals = globals;
  },
  search(origin, goal, opts = {}) {
    const roomName = origin.roomName;
    const terrain = terrainByRoom.get(roomName);
    if (!terrain) return { path: [], ops: 0, cost: 0, incomplete: true };

    const plainCost = opts.plainCost !== undefined ? opts.plainCost : 1;
    const swampCost = opts.swampCost !== undefined ? opts.swampCost : 5;
    const maxOps = opts.maxOps !== undefined ? opts.maxOps : 2000;
    const flee = !!opts.flee;
    const heuristicWeight = opts.heuristicWeight !== undefined ? opts.heuristicWeight : 1.2;

    const rawGoals = Array.isArray(goal) ? goal : [goal];
    const allGoals = rawGoals.map(g => {
      const p = g.pos ? g.pos : g;
      const range = g.range !== undefined ? g.range : 0;
      return { x: p.x, y: p.y, roomName: p.roomName, range };
    });
    const goals = allGoals.filter(g => g.roomName === roomName);

    if (goals.length === 0) {
      if (flee || allGoals.length === 0) return { path: [], ops: 0, cost: 0, incomplete: true };
      return searchAcrossRooms(origin, allGoals, opts);
    }
    const canLeaveRoom = realBorders && !flee && opts.maxRooms !== 1;
    if (canLeaveRoom && (onEdge(origin.x) || onEdge(origin.y))) {
      return searchAcrossRooms(origin, goals, { ...opts, maxOps });
    }

    let costMatrix = null;
    if (opts.roomCallback) {
      const cb = opts.roomCallback(roomName);
      if (cb === false) return { path: [], ops: 0, cost: 0, incomplete: true };
      if (cb && cb._bits) costMatrix = cb._bits;
    }

    const ox = origin.x;
    const oy = origin.y;
    const startIdx = posKey(ox, oy);

    const tileCost = (x, y) => {
      if (costMatrix) {
        const ov = costMatrix[x * 50 + y];
        if (ov > 0) return ov === 255 ? 255 : ov;
      }
      const t = terrain[y * 50 + x];
      if (t & C.TERRAIN_MASK_WALL) return 255;
      if (t & C.TERRAIN_MASK_SWAMP) return swampCost;
      return plainCost;
    };

    const hOf = (x, y) => {
      let best = Infinity;
      for (let i = 0; i < goals.length; i++) {
        const g = goals[i];
        const d = Math.max(0, cheb(x, y, g.x, g.y) - g.range);
        if (d < best) best = d;
      }
      return flee ? -best * plainCost : best * heuristicWeight;
    };

    const isGoal = (x, y) => {
      for (let i = 0; i < goals.length; i++) {
        const g = goals[i];
        if (cheb(x, y, g.x, g.y) <= g.range) {
          if (!flee) return true;
        }
      }
      if (flee) {
        for (let i = 0; i < goals.length; i++) {
          if (cheb(x, y, goals[i].x, goals[i].y) <= goals[i].range) return false;
        }
        return true;
      }
      return false;
    };

    // The invader AI asks with the engine's own position class and packs what it gets back.
    const Pos = typeof origin.sPackLocal === "function" ? origin.constructor : pfGlobals && pfGlobals.RoomPosition;
    const makePos = (x, y) => (Pos ? new Pos(x, y, roomName) : { x, y, roomName });

    if (isGoal(ox, oy)) {
      return { path: [], ops: 0, cost: 0, incomplete: false };
    }

    pfGen += 2;
    if (pfGen > 0xfffffffe) {
      pfStamp.fill(0);
      pfGen = 2;
    }
    const seenGen = pfGen - 1;
    const closedGen = pfGen;

    const heap = new MinHeap();
    pfStamp[startIdx] = seenGen;
    pfGScore[startIdx] = 0;
    pfParent[startIdx] = -1;
    const startH = hOf(ox, oy);
    heap.push(startIdx, startH);

    let ops = 0;
    let bestIdx = startIdx;
    let bestH = startH;
    let foundIdx = -1;

    while (heap.size > 0 && ops < maxOps) {
      const cur = heap.pop();
      if (pfStamp[cur] === closedGen) continue;
      pfStamp[cur] = closedGen;
      ops++;

      const cx = (cur / 50) | 0;
      const cy = cur % 50;

      if (cur !== startIdx && isGoal(cx, cy)) {
        foundIdx = cur;
        break;
      }

      const curH = hOf(cx, cy);
      if (curH < bestH) {
        bestH = curH;
        bestIdx = cur;
      }

      const curG = pfGScore[cur];
      for (let d = 0; d < 8; d++) {
        const nx = cx + DIRS[d][0];
        const ny = cy + DIRS[d][1];
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const nIdx = posKey(nx, ny);
        const st = pfStamp[nIdx];
        if (st === closedGen) continue;

        const c = tileCost(nx, ny);
        if (c >= 255) continue;

        if (canLeaveRoom && (nx === 0 || nx === 49 || ny === 0 || ny === 49)) {
          return searchAcrossRooms(origin, goals, { ...opts, maxOps }, { terrain, matrix: costMatrix });
        }

        const tentative = curG + c;
        if (st < seenGen || tentative < pfGScore[nIdx]) {
          pfStamp[nIdx] = seenGen;
          pfGScore[nIdx] = tentative;
          pfParent[nIdx] = cur;
          heap.push(nIdx, tentative + hOf(nx, ny));
        }
      }
    }

    const endIdx = foundIdx !== -1 ? foundIdx : bestIdx;
    const rev = [];
    let cur = endIdx;
    while (cur !== -1 && cur !== startIdx) {
      rev.push(makePos((cur / 50) | 0, cur % 50));
      cur = pfParent[cur];
    }
    rev.reverse();

    return {
      path: rev,
      ops,
      cost: pfStamp[endIdx] >= seenGen ? pfGScore[endIdx] : 0,
      incomplete: foundIdx === -1
    };
  }
};

// --- Direct in-memory bulk writer ---
let nextId = 1;
function makeId() {
  const hex = (nextId++).toString(16).padStart(24, "0");
  return hex;
}

function setByPath(target, key, val) {
  if (key.indexOf(".") === -1) {
    if (val && typeof val === "object" && !Array.isArray(val) && target[key] && typeof target[key] === "object" && !Array.isArray(target[key])) {
      Object.assign(target[key], val);
    } else {
      target[key] = val;
    }
    return;
  }
  const parts = key.split(".");
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}

function incByPath(target, key, delta) {
  const parts = key.split(".");
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  const last = parts[parts.length - 1];
  cur[last] = (cur[last] || 0) + delta;
}

exports.makeBulk = function makeBulk(store, onInsert) {
  return {
    update(idOrObj, data) {
      if (!idOrObj) return;
      const target = typeof idOrObj === "string" ? store[idOrObj] : idOrObj;
      if (!target) return;
      for (const k of Object.keys(data)) {
        setByPath(target, k, data[k]);
      }
      if (target._id && store[target._id] && store[target._id] !== target) {
        for (const k of Object.keys(data)) {
          setByPath(store[target._id], k, data[k]);
        }
      }
    },
    inc(idOrObj, key, amount) {
      if (!idOrObj) return;
      const target = typeof idOrObj === "string" ? store[idOrObj] : idOrObj;
      if (!target) return;
      incByPath(target, key, amount);
      if (target._id && store[target._id] && store[target._id] !== target) {
        incByPath(store[target._id], key, amount);
      }
    },
    insert(data, customId) {
      const id = customId || data._id || makeId();
      data._id = id;
      store[id] = data;
      if (onInsert) onInsert(id, data);
      return id;
    },
    remove(idOrObj) {
      if (!idOrObj) return;
      const id = typeof idOrObj === "string" ? idOrObj : idOrObj._id;
      delete store[id];
    },
    execute() {
      // Already applied immediately in place — zero queue overhead.
    }
  };
};

// Stubs required when processor modules call driver helpers
exports.bulkObjectsWrite = () => exports.makeBulk({});
exports.bulkUsersWrite = () => exports.makeBulk({});
exports.bulkFlagsWrite = () => exports.makeBulk({});
exports.getRoomStatsUpdater = () => ({ inc() {} });
exports.activateRoom = () => {};
exports.notifyTickStarted = () => {};
exports.notifyRoomsDone = () => {};
exports.addRoomToUser = (roomId, user, bulkUsers) => {
  if (!user) return;
  user.rooms = user.rooms || [];
  if (!user.rooms.includes(roomId)) {
    user.rooms.push(roomId);
    if (bulkUsers) bulkUsers.update(user, { rooms: user.rooms });
  }
};
exports.removeRoomFromUser = (roomId, user, bulkUsers) => {
  if (!user || !user.rooms) return;
  user.rooms = user.rooms.filter(r => r !== roomId);
  if (bulkUsers) bulkUsers.update(user, { rooms: user.rooms });
};
exports.sendNotification = () => {};
exports.makeId = makeId;
exports.getNextId = () => nextId;
exports.setNextId = n => {
  nextId = Math.max(1, Number(n) || 1);
};
exports.resetIds = () => {
  nextId = 1;
};

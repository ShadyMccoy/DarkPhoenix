/** Walking distance over terrain, through room exits. No walkable path, no answer. */

export interface Place {
  room: string;
  x: number;
  y: number;
}

/** Terrain mask at a tile: 1 wall, 2 swamp, 0 plain. Undefined for a room that cannot be read. */
export type TerrainFn = ((x: number, y: number) => number) & { raw?: Uint8Array };
export type TerrainOf = (room: string) => TerrainFn | undefined;

const WALL = 1;
const SWAMP = 2;
const SWAMP_COST = 5;
/** Farther apart than this many rooms is not walked. */
const MAX_ROOMS_APART = 3;
/** Rooms around the two ends that a detour may pass through. */
const DETOUR = 1;

const DX = new Int8Array([0, 1, 0, -1, 1, 1, -1, -1]);
const DY = new Int8Array([-1, 0, 1, 0, -1, 1, 1, -1]);

export function roomXY(name: string): { rx: number; ry: number } {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  return m
    ? {
        rx: m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]),
        ry: m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4])
      }
    : { rx: 0, ry: 0 };
}

const roomAt = (rx: number, ry: number): string =>
  `${rx < 0 ? `W${-rx - 1}` : `E${rx}`}${ry < 0 ? `N${-ry - 1}` : `S${ry}`}`;

let distBuf = new Uint32Array(0);
let stepsBuf = new Uint32Array(0);
let stampBuf = new Uint32Array(0);
let parentBuf = new Int32Array(0);
let heapKeyBuf = new Uint32Array(4096);
let heapTileBuf = new Uint32Array(4096);
let stampGen = 0;

export function walkPath(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number
): { dist: number; steps: number } | null {
  const found = searchPath(terrainOf, from, to, range, false);
  return found && { dist: found.dist, steps: found.steps };
}

export function walkTiles(terrainOf: TerrainOf, from: Place, to: Place, range: number): Place[] | null {
  return searchPath(terrainOf, from, to, range, true)?.tiles ?? null;
}

function searchPath(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number,
  withTiles: boolean
): { dist: number; steps: number; tiles?: Place[] } | null {
  const a = roomXY(from.room);
  const b = roomXY(to.room);
  if (Math.max(Math.abs(a.rx - b.rx), Math.abs(a.ry - b.ry)) > MAX_ROOMS_APART) return null;
  const minX = Math.min(a.rx, b.rx) - DETOUR;
  const minY = Math.min(a.ry, b.ry) - DETOUR;
  const wide = Math.max(a.rx, b.rx) + DETOUR - minX + 1;
  const tall = Math.max(a.ry, b.ry) + DETOUR - minY + 1;
  const roomCount = wide * tall;
  const rooms = new Array<TerrainFn | undefined>(roomCount);
  const roomRaws = new Array<Uint8Array | undefined>(roomCount);
  const roomLoaded = new Uint8Array(roomCount);
  const loadRoom = (key: number): void => {
    roomLoaded[key] = 1;
    const col = key % wide;
    const row = (key - col) / wide;
    const fn = terrainOf(roomAt(minX + col, minY + row));
    rooms[key] = fn;
    roomRaws[key] = fn?.raw;
  };
  const getRoomTerrain = (key: number): TerrainFn | undefined => {
    if (!roomLoaded[key]) loadRoom(key);
    return rooms[key];
  };

  if (from.room !== to.room) {
    const fromKey = (a.ry - minY) * wide + (a.rx - minX);
    const toKey = (b.ry - minY) * wide + (b.rx - minX);
    if (!getRoomTerrain(fromKey) || !getRoomTerrain(toKey)) return null;

    const exitOpen = new Int8Array(roomCount * 4).fill(-1);
    const hasAnyExit = new Int8Array(roomCount).fill(-1);
    const loadExits = (key: number): void => {
      if (hasAnyExit[key] !== -1) return;
      const t = getRoomTerrain(key);
      const raw = roomRaws[key];
      const base = key * 4;
      let n = 0;
      let e = 0;
      let s = 0;
      let w = 0;
      if (raw) {
        for (let i = 0; i < 50; i++) {
          if (!n && raw[i] % 2 !== WALL) n = 1;
          if (!e && raw[i * 50 + 49] % 2 !== WALL) e = 1;
          if (!s && raw[2450 + i] % 2 !== WALL) s = 1;
          if (!w && raw[i * 50] % 2 !== WALL) w = 1;
          if (n && e && s && w) break;
        }
      } else if (t) {
        for (let i = 0; i < 50; i++) {
          if (!n && t(i, 0) % 2 !== WALL) n = 1;
          if (!e && t(49, i) % 2 !== WALL) e = 1;
          if (!s && t(i, 49) % 2 !== WALL) s = 1;
          if (!w && t(0, i) % 2 !== WALL) w = 1;
          if (n && e && s && w) break;
        }
      }
      exitOpen[base] = n;
      exitOpen[base + 1] = e;
      exitOpen[base + 2] = s;
      exitOpen[base + 3] = w;
      hasAnyExit[key] = n || e || s || w;
    };

    const bordersConnect = (keyA: number, keyB: number, dir: number): boolean => {
      loadExits(keyA);
      loadExits(keyB);
      if (!exitOpen[keyA * 4 + dir] || !exitOpen[keyB * 4 + ((dir + 2) % 4)]) return false;
      const tA = getRoomTerrain(keyA);
      const tB = getRoomTerrain(keyB);
      if (!tA || !tB) return false;
      const rA = roomRaws[keyA];
      const rB = roomRaws[keyB];
      if (rA && rB) {
        if (dir === 0) {
          for (let i = 0; i < 50; i++) if (rA[i] % 2 !== WALL && rB[2450 + i] % 2 !== WALL) return true;
        } else if (dir === 1) {
          for (let i = 0; i < 50; i++) if (rA[i * 50 + 49] % 2 !== WALL && rB[i * 50] % 2 !== WALL) return true;
        } else if (dir === 2) {
          for (let i = 0; i < 50; i++) if (rA[2450 + i] % 2 !== WALL && rB[i] % 2 !== WALL) return true;
        } else {
          for (let i = 0; i < 50; i++) if (rA[i * 50] % 2 !== WALL && rB[i * 50 + 49] % 2 !== WALL) return true;
        }
        return false;
      }
      if (dir === 0) {
        for (let i = 0; i < 50; i++) if (tA(i, 0) % 2 !== WALL && tB(i, 49) % 2 !== WALL) return true;
      } else if (dir === 1) {
        for (let i = 0; i < 50; i++) if (tA(49, i) % 2 !== WALL && tB(0, i) % 2 !== WALL) return true;
      } else if (dir === 2) {
        for (let i = 0; i < 50; i++) if (tA(i, 49) % 2 !== WALL && tB(i, 0) % 2 !== WALL) return true;
      } else {
        for (let i = 0; i < 50; i++) if (tA(0, i) % 2 !== WALL && tB(49, i) % 2 !== WALL) return true;
      }
      return false;
    };

    loadExits(fromKey);
    if (!hasAnyExit[fromKey]) return null;
    loadExits(toKey);
    if (!hasAnyExit[toKey]) return null;
    const seen = new Uint8Array(roomCount);
    seen[fromKey] = 1;
    const queue = [fromKey];
    let connected = false;
    for (let qi = 0; qi < queue.length && !connected; qi++) {
      const cur = queue[qi];
      const col = cur % wide;
      const row = (cur - col) / wide;
      loadExits(cur);
      const base = cur * 4;
      const tryStep = (next: number, dir: number): void => {
        if (seen[next] || !bordersConnect(cur, next, dir)) return;
        if (next === toKey) connected = true;
        else {
          seen[next] = 1;
          queue.push(next);
        }
      };
      if (row > 0 && exitOpen[base]) tryStep(cur - wide, 0);
      if (!connected && col + 1 < wide && exitOpen[base + 1]) tryStep(cur + 1, 1);
      if (!connected && row + 1 < tall && exitOpen[base + 2]) tryStep(cur + wide, 2);
      if (!connected && col > 0 && exitOpen[base + 3]) tryStep(cur - 1, 3);
    }
    if (!connected) return null;
  }

  const width = wide * 50;
  const height = tall * 50;
  const openTile = (key: number, x: number, y: number): number => {
    if (!roomLoaded[key]) loadRoom(key);
    const raw = roomRaws[key];
    if (raw) {
      const v = raw[y * 50 + x];
      return v % 2 === WALL ? 0 : v % 4 === SWAMP ? SWAMP_COST : 1;
    }
    const terrain = rooms[key];
    const mask = terrain ? terrain(x, y) : WALL;
    return mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
  };

  const size = width * height;
  if (distBuf.length < size) {
    distBuf = new Uint32Array(size);
    stepsBuf = new Uint32Array(size);
    stampBuf = new Uint32Array(size);
    stampGen = 0;
  }
  if (withTiles && parentBuf.length < size) {
    parentBuf = new Int32Array(size);
  }
  stampGen += 2;
  if (stampGen > 0xfffffffe) {
    stampBuf.fill(0);
    stampGen = 2;
  }
  const seenGen = stampGen - 1;
  const closedGen = stampGen;
  const dist = distBuf;
  const steps = stepsBuf;
  const stamp = stampBuf;

  const goalX = (b.rx - minX) * 50 + to.x;
  const goalY = (b.ry - minY) * 50 + to.y;
  const goalMx = (b.rx - minX) * 49 + to.x;
  const goalMy = (b.ry - minY) * 49 + to.y;
  const startWx = (a.rx - minX) * 50 + from.x;
  const startWy = (a.ry - minY) * 50 + from.y;
  const start = startWy * width + startWx;
  const startDx = Math.abs((a.rx - minX) * 49 + from.x - goalMx);
  const startDy = Math.abs((a.ry - minY) * 49 + from.y - goalMy);
  const startH = Math.max(0, (startDx > startDy ? startDx : startDy) - range);

  let heapLen = 0;
  const pushHeap = (tile: number, key: number): void => {
    if (heapLen >= heapKeyBuf.length) {
      const nextKeys = new Uint32Array(heapKeyBuf.length * 2);
      nextKeys.set(heapKeyBuf);
      heapKeyBuf = nextKeys;
      const nextTiles = new Uint32Array(heapTileBuf.length * 2);
      nextTiles.set(heapTileBuf);
      heapTileBuf = nextTiles;
    }
    let i = heapLen++;
    while (i > 0) {
      const p = Math.floor((i - 1) / 2);
      if (heapKeyBuf[p] <= key) break;
      heapKeyBuf[i] = heapKeyBuf[p];
      heapTileBuf[i] = heapTileBuf[p];
      i = p;
    }
    heapKeyBuf[i] = key;
    heapTileBuf[i] = tile;
  };

  const reach = (tile: number, d: number, h: number, diag: number, s: number, via: number): void => {
    const st = stamp[tile];
    if (st >= seenGen && (st === closedGen || d >= dist[tile])) return;
    stamp[tile] = seenGen;
    dist[tile] = d;
    steps[tile] = s;
    if (withTiles) parentBuf[tile] = via;
    pushHeap(tile, (d + h) * 8192 + h * 2 + diag);
  };

  stamp[start] = seenGen;
  dist[start] = 0;
  steps[start] = 0;
  if (withTiles) parentBuf[start] = -1;
  pushHeap(start, startH * 8192 + startH * 2);

  while (heapLen > 0) {
    const tile = heapTileBuf[0];
    heapLen--;
    if (heapLen > 0) {
      const lastKey = heapKeyBuf[heapLen];
      const lastTile = heapTileBuf[heapLen];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= heapLen) break;
        const r = l + 1;
        const m = r < heapLen && heapKeyBuf[r] < heapKeyBuf[l] ? r : l;
        if (heapKeyBuf[m] >= lastKey) break;
        heapKeyBuf[i] = heapKeyBuf[m];
        heapTileBuf[i] = heapTileBuf[m];
        i = m;
      }
      heapKeyBuf[i] = lastKey;
      heapTileBuf[i] = lastTile;
    }
    if (stamp[tile] === closedGen) continue;
    stamp[tile] = closedGen;
    const d = dist[tile];
    const wx = tile % width;
    const wy = (tile - wx) / width;
    const gx = wx > goalX ? wx - goalX : goalX - wx;
    const gy = wy > goalY ? wy - goalY : goalY - wy;
    if ((gx > gy ? gx : gy) <= range) {
      if (!withTiles) return { dist: d, steps: steps[tile] };
      const tiles: Place[] = [];
      for (let t = tile; parentBuf[t] >= 0; t = parentBuf[t]) {
        const px = t % width;
        const py = (t - px) / width;
        const rx = px % 50;
        const ry = py % 50;
        if (rx === 0 || rx === 49 || ry === 0 || ry === 49) continue;
        tiles.push({ room: roomAt(minX + (px - rx) / 50, minY + (py - ry) / 50), x: rx, y: ry });
      }
      return { dist: d, steps: steps[tile], tiles: tiles.reverse() };
    }

    const x = wx % 50;
    const y = wy % 50;
    const col = (wx - x) / 50;
    const row = (wy - y) / 50;
    const mx = wx - col;
    const my = wy - row;
    const tx = x === 0 ? wx - 1 : x === 49 ? wx + 1 : wx;
    const ty = y === 0 ? wy - 1 : y === 49 ? wy + 1 : wy;
    if (tx !== wx && tx >= 0 && tx < width) {
      const tCol = x === 0 ? col - 1 : col + 1;
      const tX = x === 0 ? 49 : 0;
      if (openTile(row * wide + tCol, tX, y)) {
        const hdx = Math.abs(mx - goalMx);
        const hdy = Math.abs(my - goalMy);
        const nh = (hdx > hdy ? hdx : hdy) - range;
        reach(wy * width + tx, d, nh > 0 ? nh : 0, 0, steps[tile], tile);
      }
    }
    if (ty !== wy && ty >= 0 && ty < height) {
      const tRow = y === 0 ? row - 1 : row + 1;
      const tY = y === 0 ? 49 : 0;
      if (openTile(tRow * wide + col, x, tY)) {
        const hdx = Math.abs(mx - goalMx);
        const hdy = Math.abs(my - goalMy);
        const nh = (hdx > hdy ? hdx : hdy) - range;
        reach(ty * width + wx, d, nh > 0 ? nh : 0, 0, steps[tile], tile);
      }
    }

    const roomKey = row * wide + col;
    const nextSteps = steps[tile] + 1;
    if (!roomLoaded[roomKey]) loadRoom(roomKey);
    const raw = roomRaws[roomKey];
    if (raw) {
      for (let di = 0; di < 8; di++) {
        const dx = DX[di];
        const dy = DY[di];
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const v = raw[ny * 50 + nx];
        if (v % 2 === WALL) continue;
        const cost = v % 4 === SWAMP ? SWAMP_COST : 1;
        const hdx = Math.abs(mx + dx - goalMx);
        const hdy = Math.abs(my + dy - goalMy);
        const nh = (hdx > hdy ? hdx : hdy) - range;
        reach((wy + dy) * width + wx + dx, d + cost, nh > 0 ? nh : 0, di >= 4 ? 1 : 0, nextSteps, tile);
      }
    } else {
      const terrain = rooms[roomKey];
      if (terrain) {
        for (let di = 0; di < 8; di++) {
          const dx = DX[di];
          const dy = DY[di];
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
          const mask = terrain(nx, ny);
          if (mask % 2 === WALL) continue;
          const cost = mask === SWAMP ? SWAMP_COST : 1;
          const hdx = Math.abs(mx + dx - goalMx);
          const hdy = Math.abs(my + dy - goalMy);
          const nh = (hdx > hdy ? hdx : hdy) - range;
          reach((wy + dy) * width + wx + dx, d + cost, nh > 0 ? nh : 0, di >= 4 ? 1 : 0, nextSteps, tile);
        }
      }
    }
  }
  return null;
}

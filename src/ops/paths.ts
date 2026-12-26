/** Walking distance over terrain, through room exits. No walkable path, no answer. */

export interface Place {
  room: string;
  x: number;
  y: number;
}

/** Terrain mask at a tile: 1 wall, 2 swamp, 0 plain. Undefined for a room that cannot be read. */
export type TerrainOf = (room: string) => ((x: number, y: number) => number) | undefined;

const WALL = 1;
const SWAMP = 2;
const SWAMP_COST = 5;
/** Farther apart than this many rooms is not walked. */
const MAX_ROOMS_APART = 3;
/** Rooms around the two ends that a detour may pass through. */
const DETOUR = 1;

const DIRS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1]
];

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

let distBuf = new Float64Array(0);
let stepsBuf = new Uint32Array(0);
let stampBuf = new Uint32Array(0);
let parentBuf = new Int32Array(0);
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
  const rooms: (((x: number, y: number) => number) | undefined)[] = [];
  const roomLoaded = new Uint8Array(roomCount);
  const getRoomTerrain = (key: number): ((x: number, y: number) => number) | undefined => {
    if (!roomLoaded[key]) {
      roomLoaded[key] = 1;
      const col = key % wide;
      const row = (key - col) / wide;
      rooms[key] = terrainOf(roomAt(minX + col, minY + row));
    }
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
      const base = key * 4;
      let n = 0;
      let e = 0;
      let s = 0;
      let w = 0;
      if (t) {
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
  const open = (wx: number, wy: number): number => {
    const col = Math.floor(wx / 50);
    const row = Math.floor(wy / 50);
    const terrain = getRoomTerrain(row * wide + col);
    const mask = terrain ? terrain(wx % 50, wy % 50) : WALL;
    return mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
  };

  const size = width * height;
  if (distBuf.length < size) {
    distBuf = new Float64Array(size);
    stepsBuf = new Uint32Array(size);
    stampBuf = new Uint32Array(size);
    stampGen = 0;
  }
  if (withTiles && parentBuf.length < size) {
    parentBuf = new Int32Array(size);
  }
  stampGen += 1;
  if (stampGen > 0xffffffff) {
    stampBuf.fill(0);
    stampGen = 1;
  }
  const gen = stampGen;
  const dist = distBuf;
  const steps = stepsBuf;
  const stamp = stampBuf;

  const goalX = (b.rx - minX) * 50 + to.x;
  const goalY = (b.ry - minY) * 50 + to.y;
  const start = ((a.ry - minY) * 50 + from.y) * width + (a.rx - minX) * 50 + from.x;
  const buckets: number[][] = [[start]];
  stamp[start] = gen;
  dist[start] = 0;
  steps[start] = 0;
  if (withTiles) parentBuf[start] = -1;

  const reach = (tile: number, d: number, s: number, via: number): void => {
    if (stamp[tile] === gen && d >= dist[tile]) return;
    stamp[tile] = gen;
    dist[tile] = d;
    steps[tile] = s;
    if (withTiles) parentBuf[tile] = via;
    (buckets[d] ?? (buckets[d] = [])).push(tile);
  };

  // Buckets are added ahead of the one being read.
  for (let d = 0; d < buckets.length; d++) {
    const bucket = buckets[d];
    if (!bucket) continue;
    // A bucket grows while it is read: crossing an exit costs nothing.
    // eslint-disable-next-line @typescript-eslint/prefer-for-of
    for (let i = 0; i < bucket.length; i++) {
      const tile = bucket[i];
      if (dist[tile] !== d) continue;
      const wx = tile % width;
      const wy = Math.floor(tile / width);
      if (Math.max(Math.abs(wx - goalX), Math.abs(wy - goalY)) <= range) {
        if (!withTiles) return { dist: d, steps: steps[tile] };
        const tiles: Place[] = [];
        for (let t = tile; parentBuf[t] >= 0; t = parentBuf[t]) {
          const px = t % width;
          const py = (t - px) / width;
          const rx = px % 50;
          const ry = py % 50;
          if (rx === 0 || rx === 49 || ry === 0 || ry === 49) continue;
          tiles.push({ room: roomAt(minX + Math.floor(px / 50), minY + Math.floor(py / 50)), x: rx, y: ry });
        }
        return { dist: d, steps: steps[tile], tiles: tiles.reverse() };
      }

      // An exit tile and its twin across the border are one place.
      const x = wx % 50;
      const y = wy % 50;
      const tx = x === 0 ? wx - 1 : x === 49 ? wx + 1 : wx;
      const ty = y === 0 ? wy - 1 : y === 49 ? wy + 1 : wy;
      if (tx !== wx && tx >= 0 && tx < width && open(tx, wy)) reach(wy * width + tx, d, steps[tile], tile);
      if (ty !== wy && ty >= 0 && ty < height && open(wx, ty)) reach(ty * width + wx, d, steps[tile], tile);

      const roomX = wx - x;
      const roomY = wy - y;
      for (const [dx, dy] of DIRS) {
        if (x + dx < 0 || x + dx > 49 || y + dy < 0 || y + dy > 49) continue;
        const cost = open(roomX + x + dx, roomY + y + dy);
        if (cost) reach((wy + dy) * width + wx + dx, d + cost, steps[tile] + 1, tile);
      }
    }
  }
  return null;
}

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
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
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

export function walkPath(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number
): { dist: number; steps: number } | null {
  const found = search(terrainOf, from, to, range);
  return found && { dist: found.dist, steps: found.steps };
}

export function walkTiles(terrainOf: TerrainOf, from: Place, to: Place, range: number): Place[] | null {
  return search(terrainOf, from, to, range)?.tiles ?? null;
}

function search(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number
): { dist: number; steps: number; tiles: Place[] } | null {
  const a = roomXY(from.room);
  const b = roomXY(to.room);
  if (Math.max(Math.abs(a.rx - b.rx), Math.abs(a.ry - b.ry)) > MAX_ROOMS_APART) return null;
  const minX = Math.min(a.rx, b.rx) - DETOUR;
  const minY = Math.min(a.ry, b.ry) - DETOUR;
  const wide = Math.max(a.rx, b.rx) + DETOUR - minX + 1;
  const tall = Math.max(a.ry, b.ry) + DETOUR - minY + 1;
  const width = wide * 50;
  const height = tall * 50;
  const rooms = new Map<number, ((x: number, y: number) => number) | undefined>();
  const open = (wx: number, wy: number): number => {
    const col = Math.floor(wx / 50);
    const row = Math.floor(wy / 50);
    const key = row * wide + col;
    if (!rooms.has(key)) rooms.set(key, terrainOf(roomAt(minX + col, minY + row)));
    const terrain = rooms.get(key);
    const mask = terrain ? terrain(wx % 50, wy % 50) : WALL;
    return mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
  };

  const goalX = (b.rx - minX) * 50 + to.x;
  const goalY = (b.ry - minY) * 50 + to.y;
  const start = ((a.ry - minY) * 50 + from.y) * width + (a.rx - minX) * 50 + from.x;
  const dist = new Float64Array(width * height).fill(Infinity);
  const steps = new Uint32Array(width * height);
  const parent = new Int32Array(width * height).fill(-1);
  const buckets: number[][] = [[start]];
  dist[start] = 0;

  const reach = (tile: number, d: number, s: number, via: number): void => {
    if (d >= dist[tile]) return;
    dist[tile] = d;
    steps[tile] = s;
    parent[tile] = via;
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
        const tiles: Place[] = [];
        for (let t = tile; parent[t] >= 0; t = parent[t]) {
          const px = t % width;
          const py = Math.floor(t / width);
          if (px % 50 === 0 || px % 50 === 49 || py % 50 === 0 || py % 50 === 49) continue;
          tiles.push({ room: roomAt(minX + Math.floor(px / 50), minY + Math.floor(py / 50)), x: px % 50, y: py % 50 });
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

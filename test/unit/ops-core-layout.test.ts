import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const range = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

let rooms = 0;

/** Placement for a fresh room with the spawn at (25,25); `walls` are "x,y". */
function place(walls: string[] = [], occupied: Tile[] = [], built: { storage?: Tile; link?: Tile } = {}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (walls.includes(`${x},${y}`) ? 1 : 0) }) }
  };
  const node = (id: string, x: number, y: number) => ({ id, x, y, room: `W${rooms}N9` });
  const taken = [...occupied, ...[built.storage, built.link].filter((t): t is Tile => Boolean(t))];
  try {
    return computeRoomPlacement({
      roomName: `W${rooms++}N9`,
      spawnNode: {
        ...node("spawn", 25, 25),
        stores: built.storage ? [{ structureType: "storage", pos: built.storage }] : [],
        link: built.link ? { pos: built.link } : undefined
      },
      controllerNode: node("ctrl", 25, 8),
      sourceNodes: [node("src", 40, 25)],
      occupiedPositions: new Set(taken.map(t => t.x * 50 + t.y)),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const SPAWN = { x: 25, y: 25 };

function assertCore(p: RoomPlacement): void {
  const post = p.tellerPost!;
  const parts = [SPAWN, p.storage!, p.spawnLink!, p.terminal!];
  assert.isOk(post, "no teller post");
  for (const t of parts) {
    assert.equal(range(post, t), 1);
    assert.equal(Math.abs(post.x - t.x) + Math.abs(post.y - t.y), 2, "part must sit diagonal to the post");
  }
  assert.equal(new Set(parts.map(t => `${t.x},${t.y}`)).size, 4);
  const taken = new Set([post, ...parts].map(t => `${t.x},${t.y}`));
  assert.isEmpty(p.extensions.filter(e => taken.has(`${e.x},${e.y}`)), "extension on a core tile");
}

describe("ops core layout", () => {
  it("puts spawn, bank, core link and terminal diagonal around one post", () => {
    assertCore(place());
  });

  it("turns the layout away from walls", () => {
    const walls = ["24,23", "25,23", "26,23", "27,23", "23,23"];
    const p = place(walls);
    assertCore(p);
    assert.isAbove(p.tellerPost!.y, SPAWN.y);
  });

  it("works around a tile already built on", () => {
    const first = place();
    const p = place([], [first.tellerPost!]);
    assertCore(p);
    assert.notDeepEqual([p.tellerPost!.x, p.tellerPost!.y], [first.tellerPost!.x, first.tellerPost!.y]);
  });

  it("keeps the same layout once storage and core link stand", () => {
    const first = place();
    const again = place([], [], { storage: first.storage!, link: first.spawnLink! });
    assertCore(again);
    assert.deepEqual([again.storage!.x, again.storage!.y], [first.storage!.x, first.storage!.y]);
    assert.deepEqual([again.spawnLink!.x, again.spawnLink!.y], [first.spawnLink!.x, first.spawnLink!.y]);
  });

  it("leaves a cramped spawn pocket alone", () => {
    const walls: string[] = [];
    for (let x = 21; x <= 29; x++) for (let y = 21; y <= 29; y++) if (y <= 23) walls.push(`${x},${y}`);
    const p = place(walls);
    assert.isNull(p.tellerPost, "the square takes room the extensions need");
    assert.equal(range(p.storage!, SPAWN), 2);
  });
});

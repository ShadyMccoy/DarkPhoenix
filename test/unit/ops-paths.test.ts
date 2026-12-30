import { assert } from "chai";
import {
  GUARDED_COST,
  GUARD_RANGE,
  Place,
  inKeeperRing,
  leastWalk,
  limitRooms,
  tripBetween,
  walkPath,
  walkTiles
} from "../../src/ops/paths";

type Paint = (x: number, y: number) => "." | "#" | "~";

const bordered: Paint = (x, y) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".");
const door =
  (side: "east" | "west", rows: (y: number) => boolean): Paint =>
  (x, y) =>
    x === (side === "east" ? 49 : 0) && rows(y) ? "." : bordered(x, y);

const world = (rooms: Record<string, Paint>) => (name: string) => {
  const paint = rooms[name];
  return paint && ((x: number, y: number) => (paint(x, y) === "#" ? 1 : paint(x, y) === "~" ? 2 : 0));
};

const at = (room: string, x: number, y: number) => ({ room, x, y });

describe("ops shortest a walk could be", () => {
  const NAMES = ["W7S25", "W7S26", "W8S25", "W8S26", "W6S25", "W6S26", "W5S25"];
  const paints: Record<string, Paint> = {};
  for (const n of NAMES) {
    const rows: string[] = require(`../fixtures/real-rooms/shard0-${n}.json`).terrain;
    paints[n] = (x, y) => rows[y][x] as ReturnType<Paint>;
  }

  it("is never more than the walk, on real ground", () => {
    const spots = NAMES.flatMap(n =>
      [
        [6, 8],
        [25, 25],
        [43, 12],
        [10, 41],
        [40, 40]
      ].map(([x, y]) => at(n, x, y))
    );
    let tight = 0;
    for (const a of spots.slice(0, 10)) {
      for (const b of spots) {
        const walk = walkPath(world(paints), a, b, 1);
        if (!walk) continue;
        assert.isAtMost(leastWalk(a, b, 1), walk.dist, `${JSON.stringify([a, b])}`);
        if (leastWalk(a, b, 1) > walk.dist / 2) tight++;
      }
    }
    assert.isAbove(tight, 20, "says little of any walk");
  });

  it("a border is stepped over for nothing", () => {
    const row = world({ W0N0: door("west", () => true), W1N0: door("east", () => true) });
    const ends = [at("W0N0", 5, 25), at("W1N0", 44, 25)] as const;
    assert.equal(leastWalk(...ends, 1), walkPath(row, ...ends, 1)!.dist);
  });

  it("is nothing while a portal is open", () => {
    limitRooms([], {}, [{ room: "W0N0", x: 9, y: 9, to: at("W9N0", 9, 9) }]);
    assert.equal(leastWalk(at("W0N0", 5, 25), at("W3N0", 5, 25), 1), 0);
    limitRooms([], {});
  });
});

describe("ops walking distance", () => {
  const middle = (y: number) => y >= 20 && y <= 30;

  it("open ground: steps are the walk to within range of the target", () => {
    const path = walkPath(world({ W0N0: bordered }), at("W0N0", 10, 10), at("W0N0", 20, 10), 1);
    assert.deepEqual(path, { dist: 9, steps: 9 });
  });

  it("swamp costs five but is still one step", () => {
    const swamp: Paint = (x, y) => (x === 12 ? "~" : bordered(x, y));
    const path = walkPath(world({ W0N0: swamp }), at("W0N0", 10, 10), at("W0N0", 14, 10), 1);
    assert.deepEqual(path, { dist: 7, steps: 3 });
  });

  it("a wall across the room: no path", () => {
    const split: Paint = (x, y) => (x === 25 ? "#" : bordered(x, y));
    assert.isNull(walkPath(world({ W0N0: split }), at("W0N0", 10, 10), at("W0N0", 40, 10), 1));
  });

  it("neighbouring rooms with no exits: no path", () => {
    const rooms = world({ W0N0: bordered, W1N0: bordered });
    assert.isNull(walkPath(rooms, at("W0N0", 25, 25), at("W1N0", 25, 25), 1));
  });

  it("through a shared exit: the steps to the door plus the steps beyond it", () => {
    const rooms = world({ W0N0: door("west", middle), W1N0: door("east", middle) });
    const path = walkPath(rooms, at("W0N0", 5, 25), at("W1N0", 44, 25), 1);
    assert.deepEqual(path, { dist: 9, steps: 9 });
  });

  it("a longer way round through the only door counts in full", () => {
    const top = (y: number) => y >= 2 && y <= 4;
    const rooms = world({ W0N0: door("west", top), W1N0: door("east", top) });
    const path = walkPath(rooms, at("W0N0", 5, 25), at("W1N0", 44, 25), 1);
    assert.isAtLeast(path!.steps, 20);
  });

  it("an unknown room cannot be walked through", () => {
    const rooms = world({ W0N0: door("west", middle) });
    assert.isNull(walkPath(rooms, at("W0N0", 5, 25), at("W2N0", 25, 25), 1));
  });
});

describe("ops walking past keepers", () => {
  const away = (t: { x: number; y: number }, x: number, y: number) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y));
  const open = world({ W0N0: bordered });
  const tight = world({ W0N0: (x, y) => (Math.abs(y - 25) > 2 ? "#" : bordered(x, y)) });
  const guard = { x: 25, y: 25 };

  before(() => limitRooms([], { W0N0: [guard] }));
  after(() => limitRooms([], {}));

  it("with room to spare, the walk goes round a guarded spot out of its keeper's reach", () => {
    const tiles = walkTiles(open, at("W0N0", 10, 25), at("W0N0", 40, 25), 1)!;
    assert.isAbove(Math.min(...tiles.map(t => away(t, guard.x, guard.y))), GUARD_RANGE);
  });

  it("with no way round, the walk goes through and its price rules it out for any creep's life", () => {
    const { dist, steps } = walkPath(tight, at("W0N0", 10, 25), at("W0N0", 40, 25), 1)!;
    assert.equal(steps, 29);
    assert.equal(dist, 29 + (2 * GUARD_RANGE + 1) * (GUARDED_COST - 1));
    assert.isAbove(dist, 1000);
  });

  it("keeper rooms are told by name: round the middle of a block, not the middle itself", () => {
    const names = ["W4S26", "W6S25", "E14N16", "W5S25", "W3S26", "W7S25", "W0N0"];
    assert.deepEqual(names.filter(inKeeperRing), ["W4S26", "W6S25", "E14N16"]);
  });

  it("a change of guards voids what was measured before, and says so once", () => {
    assert.isFalse(limitRooms([], { W0N0: [guard] }));
    assert.isTrue(limitRooms([], { W0N0: [guard, { x: 5, y: 5 }] }));
    assert.isTrue(limitRooms([], { W0N0: [guard] }));
  });
});

describe("ops walking through portals", () => {
  const portal = (from: Place, to: Place) => ({ ...from, to });
  const open = world({ W0N0: bordered, E30N0: bordered, W40S9: bordered });
  const near = portal(at("W0N0", 20, 10), at("E30N0", 30, 30));
  const back = portal(at("E30N0", 30, 30), at("W0N0", 20, 10));
  const onward = portal(at("E30N0", 40, 30), at("W40S9", 5, 5));
  const walk = () => walkPath(open, at("W0N0", 10, 10), at("E30N0", 30, 40), 1);

  afterEach(() => limitRooms([], {}));

  it("a portal is an exit: the steps to it plus the steps beyond it", () => {
    limitRooms([], {}, [near, back]);
    assert.deepEqual(walk(), { dist: 19, steps: 19 });
  });

  it("the way back costs the same", () => {
    limitRooms([], {}, [near, back]);
    assert.deepEqual(walkPath(open, at("E30N0", 30, 40), at("W0N0", 10, 10), 1), { dist: 19, steps: 19 });
  });

  it("without the portal, or with it gone, the rooms are two graphs", () => {
    assert.isNull(walk());
    limitRooms([], {}, [near, back]);
    assert.isTrue(limitRooms([], {}, []), "a portal going away must void the walks measured before");
    assert.isNull(walk());
    assert.isUndefined(tripBetween(open, "W0N0", "E30N0"));
  });

  it("a portal to or from a closed room leads nowhere", () => {
    limitRooms(["E30N0"], {}, [near, back]);
    assert.isUndefined(tripBetween(open, "W0N0", "E30N0"));
  });

  it("one portal leads on to the next", () => {
    limitRooms([], {}, [near, back, onward]);
    assert.deepEqual(walkPath(open, at("W0N0", 10, 10), at("W40S9", 5, 15), 1), { dist: 29, steps: 29 });
    const { hops, by } = tripBetween(open, "W0N0", "W40S9")!;
    assert.deepEqual([hops, by?.room, by?.to.room], [2, "W0N0", "E30N0"]);
  });

  it("the tiles of the walk name the rooms they are in and leave the portal out", () => {
    limitRooms([], {}, [near, back]);
    const tiles = walkTiles(open, at("W0N0", 17, 10), at("E30N0", 30, 34), 1)!;
    assert.deepEqual(
      tiles.map(t => t.room),
      ["W0N0", "W0N0", "E30N0", "E30N0", "E30N0"]
    );
    assert.isFalse(tiles.some(t => (t.x === 20 && t.y === 10) || (t.x === 30 && t.y === 30)));
  });

  it("a portal is taken as a short cut, and left alone when the walk over land is no longer", () => {
    const middle = (y: number) => y >= 20 && y <= 30;
    const both: Paint = (x, y) => (middle(y) && x % 49 === 0 ? "." : bordered(x, y));
    const row = world({ W0N0: both, W1N0: both, W2N0: both, W3N0: both });
    const cut = portal(at("W0N0", 25, 20), at("W3N0", 25, 20));
    const far = [at("W0N0", 25, 25), at("W3N0", 25, 25)] as const;
    assert.isAbove(walkPath(row, far[0], far[1], 1)!.dist, 100);
    limitRooms([], {}, [cut]);
    assert.isAtMost(walkPath(row, far[0], far[1], 1)!.dist, 10);
    assert.equal(tripBetween(row, "W0N0", "W3N0")!.by?.room, "W0N0");
    assert.isUndefined(tripBetween(row, "W0N0", "W1N0")!.by);
  });
});

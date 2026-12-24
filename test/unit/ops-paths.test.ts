import { assert } from "chai";
import { walkPath } from "../../src/ops/paths";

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

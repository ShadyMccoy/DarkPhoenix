import { assert } from "chai";
import { Spot, findPosts } from "../../src/ops/labs";

describe("findPosts reachability (LABS-FINDPOSTS-REACH)", () => {
  it("rejects the sealed W2N0-style 10-lab pocket when no escape path exists", () => {
    const sx = 24;
    const sy = 24;
    const term: Spot = { x: sx + 3, y: sy + 1 };
    const labs: Spot[] = [
      [2, 1],
      [2, 2],
      [3, 3],
      [4, 1],
      [4, 2],
      [4, 3],
      [1, 2],
      [1, 3],
      [1, 4],
      [2, 4]
    ].map(([dx, dy]) => ({ x: sx + dx, y: sy + dy }));
    const blocked = new Set<string>([
      ...labs.map(l => `${l.x},${l.y}`),
      `${term.x},${term.y}`,
      `${sx + 4},${sy + 4}`,
      `${sx + 5},${sy + 3}`
    ]);
    const freeSealed = (x: number, y: number): boolean => {
      if (x >= 26 && x <= 31 && y >= 29 && y <= 33) return false;
      if (x >= 29 && x <= 31 && y === 28) return false;
      return !blocked.has(`${x},${y}`);
    };
    assert.isNull(findPosts(labs, term, freeSealed));

    blocked.delete(`${sx + 4},${sy + 4}`);
    blocked.delete(`${sx + 5},${sy + 3}`);
    const openPosts = findPosts(labs, term, freeSealed);
    assert.isNotNull(openPosts);
    assert.deepEqual(openPosts, [
      { x: 27, y: 26 },
      { x: 26, y: 27 }
    ]);
  });

  it("respects an explicit reachable callback when provided", () => {
    const term: Spot = { x: 25, y: 25 };
    const labs: Spot[] = [
      { x: 24, y: 23 },
      { x: 25, y: 23 },
      { x: 26, y: 23 }
    ];
    const free = (x: number, y: number): boolean =>
      !(x === term.x && y === term.y) && !labs.some(l => l.x === x && l.y === y);
    assert.isNull(findPosts(labs, term, free, () => false));
    const posts = findPosts(labs, term, free, (x, y) => (x === 24 && y === 24) || (x === 25 && y === 24));
    assert.deepEqual(posts, [
      { x: 24, y: 24 },
      { x: 25, y: 24 }
    ]);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { clearForeign } from "../../src/ops/upkeep";
// eslint-disable-next-line @typescript-eslint/no-var-requires
Object.assign(global as any, require("@screeps/common/lib/constants"));

interface Setup {
  level: number;
  mine?: boolean;
  spawns?: number;
}

function cleared(structureType: string, store: Record<string, number>, { level, mine = true, spawns = 1 }: Setup) {
  let gone = false;
  const old = { structureType, my: false, store, destroy: () => ((gone = true), 0) };
  clearForeign({
    controller: { my: mine, level },
    find: (type: number) =>
      type === FIND_HOSTILE_STRUCTURES ? [old] : type === FIND_MY_SPAWNS ? new Array(spawns).fill({}) : []
  } as any);
  return gone;
}

describe("another player's old buildings in a room of ours", () => {
  const CASES: [string, string, Record<string, number>, Setup, boolean][] = [
    ["an empty link goes at once", "link", { energy: 0 }, { level: 2 }, true],
    ["an empty terminal goes at once", "terminal", { energy: 0, GO: 0 }, { level: 2 }, true],
    ["a stocked terminal stands while we may not have our own", "terminal", { energy: 3457 }, { level: 5 }, false],
    ["minerals count as stock", "terminal", { energy: 0, GO: 459 }, { level: 5 }, false],
    ["a stocked terminal goes when we may have our own", "terminal", { energy: 3457 }, { level: 6 }, true],
    ["a stocked storage goes when we may have our own", "storage", { energy: 9000 }, { level: 4 }, true],
    ["a stocked storage feeds a rebuild without a spawn", "storage", { energy: 9000 }, { level: 4, spawns: 0 }, false],
    ["an old spawn goes even before our first one", "spawn", { energy: 300 }, { level: 1, spawns: 0 }, true],
    ["an invader core cannot be torn down", "invaderCore", {}, { level: 2 }, false],
    ["nothing goes in a room that is not ours", "link", { energy: 0 }, { level: 2, mine: false }, false]
  ];
  for (const [name, type, store, setup, gone] of CASES) {
    it(name, () => assert.equal(cleared(type, store, setup), gone));
  }
});

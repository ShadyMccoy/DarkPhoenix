/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { leftToCrew, mendWithTower, nextRepair, towerCare, towerMend, towerMends } from "../../src/ops/upkeep";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const road = (id: string, x: number, health: number, roomName = "W0N0"): any => ({
  id,
  structureType: "road",
  hits: 5000 * health,
  hitsMax: 5000,
  pos: { x, y: 25, roomName }
});
const creepAt = (x: number, fix?: string): any => ({
  memory: fix ? { fix } : {},
  room: { name: "W0N0" },
  pos: { x, y: 25 }
});
const towerAt = (x: number, energy: number, shots: string[] = []): any => ({
  pos: { x, y: 25, roomName: "W0N0" },
  store: { energy },
  repair: (s: any) => {
    shots.push(`${x}->${s.id}`);
    return 0;
  }
});

describe("upkeep: who repairs what", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = C[k];
    }
    saved.Game = (global as any).Game;
    (global as any).Game = { time: 100 };
  });
  after(() => Object.assign(global, saved));

  it("the repairer keeps its structure after another becomes the worst", () => {
    assert.equal(nextRepair(creepAt(10, "b"), [road("a", 12, 0.5), road("b", 30, 0.6)])!.id, "b");
  });

  it("only a structure about to break takes it away, and not from one nearly as bad", () => {
    assert.equal(nextRepair(creepAt(10, "b"), [road("a", 12, 0.1), road("b", 30, 0.6)])!.id, "a");
    assert.equal(nextRepair(creepAt(10, "b"), [road("a", 12, 0.1), road("b", 30, 0.2)])!.id, "b");
  });

  it("once done it takes the nearest, and remembers it", () => {
    const creep = creepAt(10, "gone");
    assert.equal(nextRepair(creep, [road("far", 40, 0.5), road("close", 12, 0.8)])!.id, "close");
    assert.equal(creep.memory.fix, "close");
    assert.isUndefined(nextRepair(creep, []));
  });

  it("a tower's repair falls from 800 hits to 200 as the engine has it", () => {
    assert.deepEqual([5, 20, 40].map(towerMend), [800, 200, 200]);
  });

  it("towers mend what is near and leave what is far or in another room", () => {
    assert.isTrue(towerMends(5));
    assert.isFalse(towerMends(20));
    const towers = [towerAt(25, 1000)];
    const care = towerCare([road("near", 27, 0.4), road("held", 28, 0.55), road("fresh", 29, 0.7), road("far", 48, 0.4)], towers);
    assert.deepEqual(care.worn.map(s => s.id as string), ["near"]);
    assert.approximately(care.decay, (2 * C.ROAD_DECAY_AMOUNT) / C.ROAD_DECAY_TIME, 1e-9);
    assert.isFalse(leftToCrew(road("near", 27, 0.5), towers));
    assert.isTrue(leftToCrew(road("near", 27, 0.1), towers), "a road the towers failed is the crew's");
    assert.isTrue(leftToCrew(road("far", 48, 0.5), towers));
    assert.isTrue(leftToCrew(road("remote", 27, 0.5, "W1N0"), towers));
  });

  it("the nearest tower with more than half its charge shoots, once", () => {
    const shots: string[] = [];
    const given = mendWithTower([road("a", 25, 0.5)], [towerAt(24, 490, shots), towerAt(28, 800, shots), towerAt(30, 900, shots)]);
    assert.deepEqual(shots, ["28->a"]);
    assert.equal(given, 800);
  });
});

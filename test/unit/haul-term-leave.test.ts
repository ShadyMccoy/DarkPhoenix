import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
import type { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, RoomPosition: g.RoomPosition };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Game = { time: 1000, cpu: { getUsed: () => 0 } };
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeHauler(name: string, carryParts: number, withdrew: number[], desk: { store: { energy: number } }): Creep {
  const cap = carryParts * 50;
  return {
    name,
    spawning: false,
    ticksToLive: 1400,
    room: {
      name: "W1N1",
      lookForAtArea: () => [],
      find: () => []
    },
    pos: {
      x: 24,
      y: 25,
      roomName: "W1N1",
      getRangeTo: (t: { x?: number; y?: number; pos?: { x: number; y: number } }) => {
        const tx = t.pos ? t.pos.x : t.x!;
        const ty = t.pos ? t.pos.y : t.y!;
        return Math.max(Math.abs(24 - tx), Math.abs(25 - ty));
      }
    },
    store: {
      energy: 0,
      getCapacity: () => cap,
      getFreeCapacity: () => cap
    },
    memory: { d: false },
    getActiveBodyparts: (t: string) => (t === "carry" || t === "move" ? carryParts : 0),
    withdraw: (_target: unknown, _res: string, amount?: number) => {
      const take = Math.min(cap, desk.store.energy, amount ?? cap);
      desk.store.energy -= take;
      withdrew.push(take);
      return 0;
    },
    moveTo: () => 0,
    transfer: () => 0,
    pickup: () => 0,
    suicide: () => 0
  } as unknown as Creep;
}

describe("runHauling terminal leave reserve (haul-term-leave)", () => {
  let restore: (() => void) | null = null;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => {
    if (restore) restore();
  });

  it("caps a single 25C hauler so it leaves at least 5000 energy in the terminal", () => {
    const desk = {
      id: "term1",
      structureType: "terminal",
      pos: { x: 24, y: 26, roomName: "W1N1" },
      store: { energy: 5600, getFreeCapacity: () => 294400, getUsedCapacity: () => 5600 }
    };
    const fromNode = {
      id: "terminal:term1",
      kind: "terminal",
      room: "W1N1",
      x: 24,
      y: 26,
      bufferedEnergy: 5600,
      piles: [],
      stores: [desk],
      terminal: desk
    } as unknown as WorldNode;
    const toNode = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, bufferedEnergy: 0, piles: [], stores: [] } as unknown as WorldNode;
    const withdrew: number[] = [];
    runHauling(fromNode, toNode, makeHauler("h1", 25, withdrew, desk), 2, 4, 5000);
    assert.deepEqual(withdrew, [600]);
    assert.equal(desk.store.energy, 5000);
    assert.equal(fromNode.bufferedEnergy, 5000);
  });

  it("stops sibling haulers on the same tick from draining a terminal below leave=5000", () => {
    const desk = {
      id: "term1",
      structureType: "terminal",
      pos: { x: 24, y: 26, roomName: "W1N1" },
      store: { energy: 6000, getFreeCapacity: () => 294000, getUsedCapacity: () => 6000 }
    };
    const fromNode = {
      id: "terminal:term1",
      kind: "terminal",
      room: "W1N1",
      x: 24,
      y: 26,
      bufferedEnergy: 6000,
      piles: [],
      stores: [desk],
      terminal: desk
    } as unknown as WorldNode;
    const toNode = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, bufferedEnergy: 0, piles: [], stores: [] } as unknown as WorldNode;
    const withdrew: number[] = [];
    runHauling(fromNode, toNode, makeHauler("h1", 25, withdrew, desk), 2, 4, 5000);
    runHauling(fromNode, toNode, makeHauler("h2", 25, withdrew, desk), 2, 4, 5000);
    assert.deepEqual(withdrew, [1000]);
    assert.equal(desk.store.energy, 5000);
    assert.equal(fromNode.bufferedEnergy, 5000);
  });
});

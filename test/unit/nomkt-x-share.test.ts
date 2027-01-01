/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BATCH } from "../../src/ops/chemistry";

const C = require("@screeps/common/lib/constants");

let buildRoomMineralState: any;

function installGlobals(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = {
    Game: g.Game,
    Memory: g.Memory,
    Creep: g.Creep,
    RoomPosition: g.RoomPosition
  };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = { time: 1000, cpu: { getUsed: () => 0 }, rooms: {} };
  if (!g.Creep) g.Creep = { prototype: { move: () => 0, moveTo: () => 0 } };
  if (!g.RoomPosition) g.RoomPosition = function RoomPosition() {};
  if (!buildRoomMineralState) {
    buildRoomMineralState = require("../../src/ops/main").buildRoomMineralState;
  }
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeHome(termStore: Record<string, number>, labCount = 6): any {
  const labs = Array.from({ length: labCount }, (_, i) => ({
    id: `lab_${i}`,
    store: {}
  }));
  const term = {
    id: "term_1",
    cooldown: 0,
    store: { energy: 10000, ...termStore, getFreeCapacity: () => 200000 }
  };
  return {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl: 8, creeps: [] } },
      terminalNode: { id: "term:W1N1", terminal: term },
      spawnNode: { id: "spawn:W1N1", stores: [{ store: { energy: 50000 } }] },
      controllerNode: { controller: { level: 8 } },
      labNode: labCount >= 3 ? { id: "lab:term_1", labs } : null
    },
    plan: { ops: [] }
  };
}

describe("no-market X sharing for T2-holding active-lab rooms (NOMKT-X-SHARE)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("requests BATCH of X when active-lab room holds GH2O >= MIN_LOT, local X < BATCH, and sibling stocks X", () => {
    const state = buildRoomMineralState(makeHome({ GH2O: 500 }), true, { X: 5600 });
    assert.isNotNull(state);
    assert.equal(state!.needs?.X, BATCH);
  });

  it("does not request X without T2 partner, when local X >= BATCH, or when otherTerminalStock.X < MIN_LOT", () => {
    const noT2 = buildRoomMineralState(makeHome({}), true, { X: 5600 });
    assert.isUndefined(noT2?.needs?.X);

    const hasBatch = buildRoomMineralState(makeHome({ GH2O: 500, X: BATCH }), true, { X: 5600 });
    assert.isUndefined(hasBatch?.needs?.X);

    const lowOther = buildRoomMineralState(makeHome({ GH2O: 500 }), true, { X: 50 });
    assert.isUndefined(lowOther?.needs?.X);

    const noLabs = buildRoomMineralState(makeHome({ GH2O: 500 }, 0), true, { X: 5600 });
    assert.isUndefined(noLabs?.needs?.X);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";

let buildRoomMineralState: any;
let runMineralSharing: any;

function loadModules() {
  if (!buildRoomMineralState) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const main = require("../../src/ops/main");
    buildRoomMineralState = main.buildRoomMineralState;
    runMineralSharing = main.runMineralSharing;
  }
}

function makeStore(data: Record<string, number>) {
  return {
    ...data,
    getFreeCapacity: () => 200000,
    getUsedCapacity: (r?: string) => (r ? data[r] ?? 0 : Object.values(data).reduce((a, b) => a + b, 0))
  };
}

function makeHome(
  roomName: string,
  rcl: number,
  opts: { term?: Record<string, number>; stor?: Record<string, number>; labs?: number; ops?: any[] }
) {
  const term = {
    id: `term_${roomName}`,
    room: { name: roomName },
    pos: { x: 25, y: 25, roomName },
    store: makeStore(opts.term ?? { energy: 15000 }),
    cooldown: 0,
    send: () => C.OK
  };
  const stor = opts.stor
    ? { id: `stor_${roomName}`, store: makeStore(opts.stor) }
    : undefined;
  const labs = Array.from({ length: opts.labs ?? 0 }, (_, i) => ({
    id: `lab_${roomName}_${i}`,
    store: makeStore({ energy: 2000 })
  }));
  const home = {
    room: { name: roomName },
    graph: {
      roomName,
      tick: 100,
      rooms: { [roomName]: { rcl, creeps: [] } },
      terminalNode: { id: `terminal:${term.id}`, room: roomName, terminal: term },
      spawnNode: stor ? { id: `spawn:${roomName}`, room: roomName, stores: [stor] } : undefined,
      labNode: labs.length > 0 ? { id: `lab:${roomName}`, room: roomName, labs } : undefined,
      nodes: {}
    },
    plan: { ops: opts.ops ?? [] }
  };
  return { home, term };
}

describe("raw mineral sharing for T2/T3 bid and react rooms (RAW-SHARE-T2T3)", () => {
  const scope = global as any;
  const saved: Record<string, any> = {};

  before(() => {
    for (const [k, v] of Object.entries(C as Record<string, any>)) {
      saved[k] = scope[k];
      scope[k] = v;
    }
    saved.Creep = scope.Creep;
    saved.Memory = scope.Memory;
    saved.Game = scope.Game;
    scope.Creep = { prototype: { move: () => 0, moveTo: () => 0 } };
    scope.Memory = {};
    scope.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomLinearDistance: (a: string, b: string) => {
          const rx = (r: string) => Number(/W(\d+)/.exec(r)?.[1] ?? 0);
          const ry = (r: string) => Number(/N(\d+)/.exec(r)?.[1] ?? 0);
          return Math.max(Math.abs(rx(a) - rx(b)), Math.abs(ry(a) - ry(b)));
        }
      },
      market: { calcTransactionCost: (amt: number, _a: string, _b: string) => Math.ceil(amt * 0.2) }
    };
    loadModules();
  });

  after(() => {
    for (const k of Object.keys(saved)) scope[k] = saved[k];
  });

  it("raises active-lab bid need for raw T3 reactant X to BATCH (1000) and ships 900 X instead of dribbling 100 X", () => {
    const hoarder = makeHome("W1N2", 8, {
      term: { energy: 15000, X: 17932 },
      labs: 10,
      ops: [{ kind: "bid", inputs: { resource: "X", amount: 100 } }]
    });
    const buyer = makeHome("W2N2", 8, {
      term: { energy: 15000, X: 100 },
      labs: 10,
      ops: [{ kind: "bid", inputs: { resource: "X", amount: 100 } }]
    });

    const buyerState = buildRoomMineralState(buyer.home);
    assert.isAtLeast(buyerState.needs.X, 1000, "active-lab raw bid must request a full BATCH (1000)");
    const hoarderState = buildRoomMineralState(hoarder.home);
    assert.isAtMost(hoarderState.ownReserve.X ?? 0, 1000, "tiny bid on hoarder must not lock all 17,932 X");

    const sends = runMineralSharing([hoarder.home, buyer.home]);
    const xSend = sends.find((s: any) => s.fromRoom === "W1N2" && s.toRoom === "W2N2" && s.resource === "X");
    assert.isOk(xSend, `expected W1N2->W2N2 X send, got ${JSON.stringify(sends)}`);
    assert.equal(xSend.amount, 900);
  });

  it("does not ping-pong when both active-lab rooms already hold >= BATCH of raw X", () => {
    const a = makeHome("W1N2", 8, {
      term: { energy: 15000, X: 1200 },
      labs: 10,
      ops: [{ kind: "bid", inputs: { resource: "X", amount: 100 } }]
    });
    const b = makeHome("W2N2", 8, {
      term: { energy: 15000, X: 1000 },
      labs: 10,
      ops: [{ kind: "bid", inputs: { resource: "X", amount: 100 } }]
    });
    assert.deepEqual(runMineralSharing([a.home, b.home]), []);
  });

  it("keeps non-raw and 0-lab bid needs unchanged", () => {
    const noLabs = makeHome("W2N2", 7, {
      term: { energy: 15000, X: 50 },
      labs: 0,
      ops: [{ kind: "bid", inputs: { resource: "X", amount: 150 } }]
    });
    assert.equal(buildRoomMineralState(noLabs.home).needs.X, 150);

    const compoundBid = makeHome("W2N2", 8, {
      term: { energy: 15000 },
      labs: 10,
      ops: [{ kind: "bid", inputs: { resource: "GH2O", amount: 200 } }]
    });
    assert.equal(buildRoomMineralState(compoundBid.home).needs.GH2O, 200);
  });

  it("pulls missing raw leaf ingredients of GH when empire terminals stock all missing leaves", () => {
    const zRoom = makeHome("W1N0", 7, {
      term: { energy: 15000, Z: 2000 },
      labs: 6,
      ops: [{ kind: "upgrade", target: 1, body: { work: 15 }, inputs: {} }]
    });
    const state = buildRoomMineralState(zRoom.home, true, { K: 2000, U: 2000, L: 2000, H: 2000 });
    assert.isAtLeast(state.needs.K, 450);
    assert.isAtLeast(state.needs.U, 450);
    assert.isAtLeast(state.needs.L, 450);
    assert.isAtLeast(state.needs.H, 450);
    assert.isUndefined(state.needs.Z);
  });

  it("does not pull partial GH raw leaves when any missing leaf is absent across the empire", () => {
    const zRoom = makeHome("W1N0", 7, {
      term: { energy: 15000, Z: 2000 },
      labs: 6,
      ops: [{ kind: "upgrade", target: 1, body: { work: 15 }, inputs: {} }]
    });
    const state = buildRoomMineralState(zRoom.home, true, { K: 2000, L: 2000, H: 2000 });
    assert.isUndefined(state.needs.K);
    assert.isUndefined(state.needs.U);
    assert.isUndefined(state.needs.L);
    assert.isUndefined(state.needs.H);
  });
});

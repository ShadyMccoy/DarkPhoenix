import { assert } from "chai";
import { runUnclaim } from "../../src/ops/defs/unclaim";
import { MIN_LOT, shipShare } from "../../src/ops/worth";

interface SavedGlobals {
  [key: string]: unknown;
}

const GLOBAL_KEYS = [
  "Game",
  "Memory",
  "OK",
  "ERR_FULL",
  "ERR_INVALID_ARGS",
  "ERR_TIRED",
  "ERR_NOT_OWNER",
  "RESOURCE_ENERGY",
  "FIND_MY_SPAWNS"
] as const;

function withEnv(
  game: Record<string, unknown>,
  memory: Record<string, unknown>,
  fn: () => void
): void {
  const g = global as Record<string, unknown>;
  const saved: SavedGlobals = {};
  for (const k of GLOBAL_KEYS) saved[k] = g[k];

  g.OK = 0;
  g.ERR_FULL = -8;
  g.ERR_INVALID_ARGS = -10;
  g.ERR_TIRED = -11;
  g.ERR_NOT_OWNER = -1;
  g.RESOURCE_ENERGY = "energy";
  g.FIND_MY_SPAWNS = 112;
  g.Game = game;
  g.Memory = memory;

  try {
    fn();
  } finally {
    for (const k of GLOBAL_KEYS) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  }
}

interface MockStoreOpts {
  contents: Record<string, number>;
  freeCapacity?: number;
}

function makeStore(opts: MockStoreOpts): StoreDefinition {
  const free = opts.freeCapacity ?? 300000;
  const obj: Record<string, unknown> = { ...opts.contents };
  Object.defineProperty(obj, "getFreeCapacity", {
    value: () => free,
    enumerable: true
  });
  return obj as unknown as StoreDefinition;
}

interface MockTerminalOpts {
  my?: boolean;
  active?: boolean;
  cooldown?: number;
  store: Record<string, number>;
  freeCapacity?: number;
  send?: (res: ResourceConstant, amount: number, dest: string) => ScreepsReturnCode;
}

function makeTerminal(opts: MockTerminalOpts): StructureTerminal {
  return {
    my: opts.my ?? true,
    isActive: () => opts.active ?? true,
    cooldown: opts.cooldown ?? 0,
    store: makeStore({ contents: opts.store, freeCapacity: opts.freeCapacity }),
    send: opts.send ?? (() => 0 as ScreepsReturnCode)
  } as unknown as StructureTerminal;
}

interface MockRoomOpts {
  name: string;
  my?: boolean;
  spawns?: number;
  storage?: boolean;
  terminal?: StructureTerminal;
  omitFind?: boolean;
}

function makeRoom(opts: MockRoomOpts): Room {
  const room: Record<string, unknown> = {
    name: opts.name,
    controller: { my: opts.my ?? true },
    storage: opts.storage ? { my: true } : undefined,
    terminal: opts.terminal
  };
  if (!opts.omitFind) {
    room.find = (type: number) => {
      if (type === 112) return Array.from({ length: opts.spawns ?? 0 }, () => ({}));
      return [];
    };
  }
  return room as unknown as Room;
}

function makeCtrl(room: Room | undefined, onUnclaim: () => ScreepsReturnCode = () => 0): StructureController {
  return {
    id: `c_${room?.name ?? "none"}`,
    my: true,
    room,
    unclaim: onUnclaim
  } as unknown as StructureController;
}

describe("SALVAGE-BEFORE-UNCLAIM", () => {
  it("sends non-energy minerals before energy and waits 1 tick before unclaiming", () => {
    const sends: Array<{ res: string; qty: number; dest: string }> = [];
    let unclaimed = false;

    const srcTerm = makeTerminal({
      store: { energy: 5000, O: 400, H: 600 },
      send: (res, qty, dest) => {
        sends.push({ res, qty, dest });
        return 0 as ScreepsReturnCode;
      }
    });
    const srcRoom = makeRoom({ name: "W1N0", spawns: 0, terminal: srcTerm });
    const destRoom = makeRoom({
      name: "W1N1",
      spawns: 1,
      terminal: makeTerminal({ store: { energy: 1000 }, freeCapacity: 200000 })
    });
    const memory = { opsWorld: { "ctrl:W1N0": { owned: true } } };
    const dists: Record<string, number> = { "W1N0->W1N1": 1 };
    const calc = (qty: number, from: string, to: string): number =>
      Math.ceil(qty * shipShare(dists[`${from}->${to}`] ?? 10));

    withEnv(
      {
        time: 100,
        rooms: { W1N0: srcRoom, W1N1: destRoom },
        map: { getRoomLinearDistance: (a: string, b: string) => dists[`${a}->${b}`] ?? 10 },
        market: { calcTransactionCost: calc }
      },
      memory,
      () => {
        const ctrl = makeCtrl(srcRoom, () => {
          unclaimed = true;
          return 0 as ScreepsReturnCode;
        });
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isFalse(unclaimed, "must wait 1 tick after OK send before unclaiming");
        assert.isTrue(memory.opsWorld["ctrl:W1N0"].owned);
        assert.deepEqual(sends, [{ res: "H", qty: 600, dest: "W1N1" }]);

        delete (srcTerm.store as unknown as Record<string, unknown>).H;
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isFalse(unclaimed);
        assert.deepEqual(sends[1], { res: "O", qty: 400, dest: "W1N1" });

        delete (srcTerm.store as unknown as Record<string, unknown>).O;
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isFalse(unclaimed);
        assert.strictEqual(sends[2].res, "energy");
        assert.strictEqual(sends[2].dest, "W1N1");
        assert.isAtMost(sends[2].qty + calc(sends[2].qty, "W1N0", "W1N1"), 5000);

        (srcTerm.store as unknown as Record<string, number>).energy = 0;
        assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isTrue(unclaimed);
        assert.isFalse(memory.opsWorld["ctrl:W1N0"].owned);
      }
    );
  });

  it("waits while terminal is on cooldown if a sendable lot exists, and unclaims immediately if none exists", () => {
    let sends = 0;
    let unclaimed = false;
    const srcTerm = makeTerminal({
      cooldown: 7,
      store: { energy: 500 },
      send: () => {
        sends++;
        return 0 as ScreepsReturnCode;
      }
    });
    const srcRoom = makeRoom({ name: "W1N0", terminal: srcTerm });
    const destRoom = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: { energy: 0 }, freeCapacity: 10000 })
    });

    withEnv(
      {
        time: 50,
        rooms: { W1N0: srcRoom, W1N1: destRoom },
        map: { getRoomLinearDistance: () => 1 },
        market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
      },
      {},
      () => {
        const ctrl = makeCtrl(srcRoom, () => {
          unclaimed = true;
          return 0 as ScreepsReturnCode;
        });
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isFalse(unclaimed, "must wait for cooldown while sendable energy remains");
        assert.strictEqual(sends, 0);

        (srcTerm.store as unknown as Record<string, number>).energy = MIN_LOT - 1;
        assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isTrue(unclaimed, "no sendable lot left; do not wait for cooldown");
        assert.strictEqual(sends, 0);
      }
    );
  });

  it("unclaims immediately when no eligible partner terminal exists", () => {
    let unclaimed = 0;
    const srcRoom = makeRoom({ name: "W1N0", terminal: makeTerminal({ store: { H: 100, energy: 2000 } }) });
    const fullPartner = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: { energy: 300000 }, freeCapacity: 0 })
    });
    const inactivePartner = makeRoom({
      name: "W1N2",
      terminal: makeTerminal({ active: false, store: { energy: 0 }, freeCapacity: 300000 })
    });
    const foreignPartner = makeRoom({
      name: "W1N3",
      my: false,
      terminal: makeTerminal({ my: false, store: { energy: 0 }, freeCapacity: 300000 })
    });

    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcRoom, W1N1: fullPartner, W1N2: inactivePartner, W1N3: foreignPartner },
        map: { getRoomLinearDistance: () => 1 },
        market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
      },
      {},
      () => {
        const ctrl = makeCtrl(srcRoom, () => {
          unclaimed++;
          return 0 as ScreepsReturnCode;
        });
        assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.strictEqual(unclaimed, 1);
      }
    );
  });

  it("unclaims immediately when source terminal is missing, unowned, or inactive", () => {
    const cases: Array<StructureTerminal | undefined> = [
      undefined,
      makeTerminal({ my: false, store: { energy: 5000 } }),
      makeTerminal({ active: false, store: { energy: 5000 } })
    ];
    for (const term of cases) {
      let unclaimed = false;
      let sent = false;
      if (term) {
        term.send = () => {
          sent = true;
          return 0 as ScreepsReturnCode;
        };
      }
      const srcRoom = makeRoom({ name: "W1N0", terminal: term });
      const destRoom = makeRoom({
        name: "W1N1",
        terminal: makeTerminal({ store: { energy: 0 }, freeCapacity: 10000 })
      });
      withEnv(
        {
          time: 10,
          rooms: { W1N0: srcRoom, W1N1: destRoom },
          map: { getRoomLinearDistance: () => 1 },
          market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
        },
        {},
        () => {
          const ctrl = makeCtrl(srcRoom, () => {
            unclaimed = true;
            return 0 as ScreepsReturnCode;
          });
          assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"));
          assert.isTrue(unclaimed);
          assert.isFalse(sent);
        }
      );
    }
  });

  it("unclaims immediately when energy is below MIN_LOT or max sendable after fee is below MIN_LOT", () => {
    const destRoom = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: { energy: 0 }, freeCapacity: 10000 })
    });
    for (const energy of [0, MIN_LOT - 1, MIN_LOT, MIN_LOT + 3]) {
      let unclaimed = false;
      let sent = false;
      const srcRoom = makeRoom({
        name: "W1N0",
        terminal: makeTerminal({
          store: { energy },
          send: () => {
            sent = true;
            return 0 as ScreepsReturnCode;
          }
        })
      });
      withEnv(
        {
          time: 10,
          rooms: { W1N0: srcRoom, W1N1: destRoom },
          map: { getRoomLinearDistance: () => 1 },
          market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
        },
        {},
        () => {
          const ctrl = makeCtrl(srcRoom, () => {
            unclaimed = true;
            return 0 as ScreepsReturnCode;
          });
          assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"), `energy=${energy} should unclaim immediately`);
          assert.isTrue(unclaimed);
          assert.isFalse(sent);
        }
      );
    }
  });

  it("bypasses salvage on active player raid only when spawnless and storageless", () => {
    const destRoom = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: { energy: 0 }, freeCapacity: 10000 })
    });
    const cases: Array<{
      label: string;
      spawns: number;
      storage: boolean;
      raid?: { until: number; hits: number; shots: number; heal: number; npc: boolean };
      expectSalvage: boolean;
    }> = [
      {
        label: "spawnless + storageless + active player raid -> unclaim immediately",
        spawns: 0,
        storage: false,
        raid: { until: 150, hits: 500, shots: 30, heal: 0, npc: false },
        expectSalvage: false
      },
      {
        label: "spawnless + storage + active player raid -> still salvage",
        spawns: 0,
        storage: true,
        raid: { until: 150, hits: 500, shots: 30, heal: 0, npc: false },
        expectSalvage: true
      },
      {
        label: "spawn + storageless + active player raid -> still salvage",
        spawns: 1,
        storage: false,
        raid: { until: 150, hits: 500, shots: 30, heal: 0, npc: false },
        expectSalvage: true
      },
      {
        label: "spawnless + storageless + NPC raid -> still salvage",
        spawns: 0,
        storage: false,
        raid: { until: 150, hits: 500, shots: 30, heal: 0, npc: true },
        expectSalvage: true
      },
      {
        label: "spawnless + storageless + expired player raid -> still salvage",
        spawns: 0,
        storage: false,
        raid: { until: 100, hits: 500, shots: 30, heal: 0, npc: false },
        expectSalvage: true
      }
    ];

    for (const c of cases) {
      let sent = false;
      let unclaimed = false;
      const srcRoom = makeRoom({
        name: "W1N0",
        spawns: c.spawns,
        storage: c.storage,
        terminal: makeTerminal({
          store: { H: 500, energy: 2000 },
          send: () => {
            sent = true;
            return 0 as ScreepsReturnCode;
          }
        })
      });
      const memory = c.raid ? { opsRooms: { W1N0: { raid: c.raid } } } : {};
      withEnv(
        {
          time: 100,
          rooms: { W1N0: srcRoom, W1N1: destRoom },
          map: { getRoomLinearDistance: () => 1 },
          market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
        },
        memory,
        () => {
          const ctrl = makeCtrl(srcRoom, () => {
            unclaimed = true;
            return 0 as ScreepsReturnCode;
          });
          const res = runUnclaim(ctrl, "ctrl:W1N0");
          assert.strictEqual(res, !c.expectSalvage, c.label);
          assert.strictEqual(sent, c.expectSalvage, c.label);
          assert.strictEqual(unclaimed, !c.expectSalvage, c.label);
        }
      );
    }
  });

  it("handles minimal room mocks without find cleanly and salvages", () => {
    let sent = false;
    let unclaimed = false;
    const srcRoom = makeRoom({
      name: "W1N0",
      omitFind: true,
      storage: false,
      terminal: makeTerminal({
        store: { H: 200, energy: 1000 },
        send: () => {
          sent = true;
          return 0 as ScreepsReturnCode;
        }
      })
    });
    const destRoom = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: { energy: 0 }, freeCapacity: 10000 })
    });
    const memory = { opsRooms: { W1N0: { raid: { until: 150, hits: 100, shots: 30, heal: 0, npc: false } } } };

    withEnv(
      {
        time: 100,
        rooms: { W1N0: srcRoom, W1N1: destRoom },
        map: { getRoomLinearDistance: () => 1 },
        market: { calcTransactionCost: (q: number) => Math.ceil(q * shipShare(1)) }
      },
      memory,
      () => {
        const ctrl = makeCtrl(srcRoom, () => {
          unclaimed = true;
          return 0 as ScreepsReturnCode;
        });
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isTrue(sent);
        assert.isFalse(unclaimed);
      }
    );
  });

  it("falls through to the next partner/resource on send error and unclaims if all sends fail", () => {
    const attempts: Array<{ res: string; qty: number; dest: string }> = [];
    let unclaimed = false;
    const srcRoom = makeRoom({
      name: "W1N0",
      terminal: makeTerminal({
        store: { H: 200, energy: 2000 },
        send: (res, qty, dest) => {
          attempts.push({ res, qty, dest });
          if (res === "H" && dest === "W1N1") return -8 as ScreepsReturnCode;
          if (res === "H" && dest === "W1N2") return -10 as ScreepsReturnCode;
          if (res === "energy" && dest === "W1N1") return 0 as ScreepsReturnCode;
          return -10 as ScreepsReturnCode;
        }
      })
    });
    const p1 = makeRoom({ name: "W1N1", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });
    const p2 = makeRoom({ name: "W1N2", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });

    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcRoom, W1N1: p1, W1N2: p2 },
        map: { getRoomLinearDistance: (_a: string, b: string) => (b === "W1N1" ? 1 : 2) },
        market: { calcTransactionCost: (q: number, _a: string, b: string) => Math.ceil(q * shipShare(b === "W1N1" ? 1 : 2)) }
      },
      {},
      () => {
        const ctrl = makeCtrl(srcRoom, () => {
          unclaimed = true;
          return 0 as ScreepsReturnCode;
        });
        assert.isFalse(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isFalse(unclaimed);
        assert.deepEqual(
          attempts.map(a => `${a.res}:${a.dest}`),
          ["H:W1N1", "H:W1N2", "energy:W1N1"]
        );

        srcRoom.terminal!.send = () => -11 as ScreepsReturnCode;
        assert.isTrue(runUnclaim(ctrl, "ctrl:W1N0"));
        assert.isTrue(unclaimed, "must not deadlock when all sends return non-OK");
      }
    );
  });

  it("caps send quantity by partner destFree and binary-searches exact energy cost boundary", () => {
    const mineralSends: Array<{ res: string; qty: number; dest: string }> = [];
    const srcMineral = makeRoom({
      name: "W1N0",
      terminal: makeTerminal({
        store: { U: 1000, energy: 10 },
        send: (res, qty, dest) => {
          mineralSends.push({ res, qty, dest });
          return 0 as ScreepsReturnCode;
        }
      })
    });
    const capPartner = makeRoom({
      name: "W1N1",
      terminal: makeTerminal({ store: {}, freeCapacity: 250 })
    });
    const range = 1;
    const calc = (q: number): number => Math.ceil(q * shipShare(range));

    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcMineral, W1N1: capPartner },
        map: { getRoomLinearDistance: () => range },
        market: { calcTransactionCost: calc }
      },
      {},
      () => {
        assert.isFalse(runUnclaim(makeCtrl(srcMineral), "ctrl:W1N0"));
        assert.deepEqual(mineralSends, [{ res: "U", qty: 250, dest: "W1N1" }]);

        capPartner.terminal!.store = makeStore({ contents: {}, freeCapacity: 1000 });
        mineralSends.length = 0;
        assert.isFalse(runUnclaim(makeCtrl(srcMineral), "ctrl:W1N0"));
        assert.strictEqual(mineralSends.length, 1);
        const qty = mineralSends[0].qty;
        assert.isAtMost(calc(qty), 10);
        assert.isAbove(calc(qty + 1), 10);
      }
    );

    const energySends: Array<{ res: string; qty: number; dest: string }> = [];
    const energyStock = 1000;
    const srcEnergy = makeRoom({
      name: "W1N0",
      terminal: makeTerminal({
        store: { energy: energyStock },
        send: (res, qty, dest) => {
          energySends.push({ res, qty, dest });
          return 0 as ScreepsReturnCode;
        }
      })
    });
    const bigPartner = makeRoom({ name: "W1N1", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });
    const roundedCost = (q: number): number => Math.ceil(q * 0.032784) + (q >= 969 ? 2 : 0);

    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcEnergy, W1N1: bigPartner },
        map: { getRoomLinearDistance: () => range },
        market: { calcTransactionCost: roundedCost }
      },
      {},
      () => {
        assert.isFalse(runUnclaim(makeCtrl(srcEnergy), "ctrl:W1N0"));
        assert.strictEqual(energySends.length, 1);
        const qty = energySends[0].qty;
        assert.isAtMost(qty + roundedCost(qty), energyStock);
        assert.isAbove(qty + 1 + roundedCost(qty + 1), energyStock);
      }
    );

    const fallbackSends: Array<{ res: string; qty: number; dest: string }> = [];
    const srcFallback = makeRoom({
      name: "W1N0",
      terminal: makeTerminal({
        store: { energy: 1000 },
        send: (res, qty, dest) => {
          fallbackSends.push({ res, qty, dest });
          return 0 as ScreepsReturnCode;
        }
      })
    });
    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcFallback, W1N1: bigPartner },
        map: { getRoomLinearDistance: () => 5 }
      },
      {},
      () => {
        assert.isFalse(runUnclaim(makeCtrl(srcFallback), "ctrl:W1N0"));
        assert.strictEqual(fallbackSends.length, 1);
        const qty = fallbackSends[0].qty;
        assert.isAtMost(qty + Math.ceil(qty * shipShare(5)), 1000);
        assert.isAbove(qty + 1 + Math.ceil((qty + 1) * shipShare(5)), 1000);
      }
    );
  });

  it("orders partners by ascending linear distance then deterministic room name", () => {
    const picked: string[] = [];
    const srcRoom = makeRoom({
      name: "W1N0",
      terminal: makeTerminal({
        store: { H: 100, energy: 2000 },
        send: (_res, _qty, dest) => {
          picked.push(dest);
          return 0 as ScreepsReturnCode;
        }
      })
    });
    const rFar = makeRoom({ name: "W0N0", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });
    const rTieB = makeRoom({ name: "W2N0", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });
    const rTieA = makeRoom({ name: "W1N2", terminal: makeTerminal({ store: {}, freeCapacity: 10000 }) });
    const dists: Record<string, number> = { W0N0: 5, W2N0: 2, W1N2: 2 };

    withEnv(
      {
        time: 10,
        rooms: { W1N0: srcRoom, W0N0: rFar, W2N0: rTieB, W1N2: rTieA },
        map: { getRoomLinearDistance: (_a: string, b: string) => dists[b] ?? 9 },
        market: { calcTransactionCost: (q: number, _a: string, b: string) => Math.ceil(q * shipShare(dists[b] ?? 9)) }
      },
      {},
      () => {
        assert.isFalse(runUnclaim(makeCtrl(srcRoom), "ctrl:W1N0"));
        assert.deepEqual(picked, ["W1N2"]);
      }
    );
  });
});

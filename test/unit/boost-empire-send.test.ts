import { assert } from "chai";
import { makeOp, runOp } from "../../src/ops/kinds";
import { runSending, sendOp } from "../../src/ops/defs/send";
import { INTENT_CPU } from "../../src/ops/defs/shared";
import {
  DEFAULT_ENERGY_RESERVE,
  maxMineralSendable,
  mineralSendCost,
  planMineralSends,
  roomLinearDistance,
  type RoomMineralState
} from "../../src/ops/boostShare";
import { MIN_LOT } from "../../src/ops/worth";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

function withGame(fakeGame: unknown, fn: () => void): void {
  const prev = (global as { Game?: unknown }).Game;
  (global as { Game?: unknown }).Game = fakeGame;
  try {
    fn();
  } finally {
    if (prev === undefined) delete (global as { Game?: unknown }).Game;
    else (global as { Game?: unknown }).Game = prev;
  }
}

function makeTerminalNode(
  room: string,
  store: Partial<Record<ResourceConstant, number>>,
  cooldown = 0,
  sent: [string, number, string][] = []
): WorldNode {
  return {
    id: `term:${room}`,
    kind: "terminal",
    room,
    x: 25,
    y: 25,
    terminal: {
      cooldown,
      store,
      send: (res: string, amt: number, dest: string) => {
        sent.push([res, amt, dest]);
        return OK;
      }
    }
  } as unknown as WorldNode;
}

describe("BOOST-EMPIRE-SEND slice 1", () => {
  describe("sendOp and runSending", () => {
    it("keeps energy sends backwards-compatible for id, score, and energy guard", () => {
      const reqDefault = { terminalNodeId: "term:W0N0", toRoom: "W1N0", amount: 1000, cost: 250, range: 1 };
      const reqExplicit = { ...reqDefault, resource: RESOURCE_ENERGY };

      assert.strictEqual(sendOp.id(reqDefault, "W0N0"), "send:W1N0");
      assert.strictEqual(sendOp.id(reqExplicit, "W0N0"), "send:W1N0");

      const expectedScore = {
        gives: [{ good: "energy", at: "W1N0", rate: 1000 / TERMINAL_COOLDOWN }],
        takes: [{ good: "energy", at: "term:W0N0", rate: 1250 / TERMINAL_COOLDOWN }],
        energyEt: 250 / TERMINAL_COOLDOWN,
        spawnPartsEt: 0,
        cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
      };
      assert.deepEqual(sendOp.score(reqDefault), expectedScore);
      assert.deepEqual(sendOp.score(reqExplicit), expectedScore);

      let clock = 10;
      const sent: [string, number, string][] = [];
      withGame({ time: 50, cpu: { getUsed: () => ++clock } }, () => {
        const shortReport = runSending(makeTerminalNode("W0N0", { [RESOURCE_ENERGY]: 1249 }, 0, sent), reqExplicit);
        assert.deepEqual(shortReport?.gave, [{ good: "energy", at: "W1N0", amount: 0 }]);
        assert.lengthOf(sent, 0);

        const okOp = makeOp("send", "W0N0", reqExplicit, { priority: 2, replaceLead: 0 });
        assert.strictEqual(okOp.id, "send:W1N0");
        const okReport = runOp(okOp, {
          graph: { nodes: { "term:W0N0": makeTerminalNode("W0N0", { [RESOURCE_ENERGY]: 1250 }, 0, sent) } } as unknown as NodeGraph,
          sacs: [],
          onStation: new Map()
        });
        assert.deepEqual(sent, [[RESOURCE_ENERGY, 1000, "W1N0"]]);
        assert.deepEqual(okReport?.gave, [{ good: "energy", at: "W1N0", amount: 1000 }]);
      });
    });

    it("scores and runs raw mineral sends with separate mineral and energy checks", () => {
      const req = {
        terminalNodeId: "term:W0N0",
        toRoom: "W2N0",
        amount: 600,
        cost: 120,
        range: 2,
        resource: RESOURCE_CATALYST
      };

      assert.strictEqual(sendOp.id(req, "W0N0"), `send:W2N0:${RESOURCE_CATALYST}`);
      assert.deepEqual(sendOp.score(req), {
        gives: [{ good: "mineral", at: "W2N0", rate: 600 / TERMINAL_COOLDOWN }],
        takes: [
          { good: "mineral", at: "term:W0N0", rate: 600 / TERMINAL_COOLDOWN },
          { good: "energy", at: "term:W0N0", rate: 120 / TERMINAL_COOLDOWN }
        ],
        energyEt: 120 / TERMINAL_COOLDOWN,
        spawnPartsEt: 0,
        cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
      });

      let clock = 0;
      const sent: [string, number, string][] = [];
      withGame({ time: 51, cpu: { getUsed: () => ++clock } }, () => {
        const cooldownReport = runSending(
          makeTerminalNode("W0N0", { [RESOURCE_CATALYST]: 1000, [RESOURCE_ENERGY]: 500 }, 3, sent),
          req
        );
        assert.deepEqual(cooldownReport?.gave, [{ good: "mineral", at: "W2N0", amount: 0 }]);
        assert.lengthOf(sent, 0);

        const noMineralReport = runSending(
          makeTerminalNode("W0N0", { [RESOURCE_CATALYST]: 599, [RESOURCE_ENERGY]: 500 }, 0, sent),
          req
        );
        assert.deepEqual(noMineralReport?.gave, [{ good: "mineral", at: "W2N0", amount: 0 }]);
        assert.lengthOf(sent, 0);

        const noFuelReport = runSending(
          makeTerminalNode("W0N0", { [RESOURCE_CATALYST]: 600, [RESOURCE_ENERGY]: 119 }, 0, sent),
          req
        );
        assert.deepEqual(noFuelReport?.gave, [{ good: "mineral", at: "W2N0", amount: 0 }]);
        assert.lengthOf(sent, 0);

        const okOp = makeOp("send", "W0N0", req, { priority: 1, replaceLead: 0 });
        assert.strictEqual(okOp.id, `send:W2N0:${RESOURCE_CATALYST}`);
        const okReport = runOp(okOp, {
          graph: {
            nodes: {
              "term:W0N0": makeTerminalNode("W0N0", { [RESOURCE_CATALYST]: 600, [RESOURCE_ENERGY]: 120 }, 0, sent)
            }
          } as unknown as NodeGraph,
          sacs: [],
          onStation: new Map()
        });
        assert.deepEqual(sent, [[RESOURCE_CATALYST, 600, "W2N0"]]);
        assert.deepEqual(okReport?.gave, [{ good: "mineral", at: "W2N0", amount: 600 }]);
      });
    });

    it("scores and runs compound sends as compound good", () => {
      const req = {
        terminalNodeId: "term:W1N0",
        toRoom: "W3N0",
        amount: 300,
        cost: 40,
        range: 2,
        resource: RESOURCE_CATALYZED_GHODIUM_ACID
      };

      assert.strictEqual(sendOp.id(req, "W1N0"), `send:W3N0:${RESOURCE_CATALYZED_GHODIUM_ACID}`);
      assert.deepEqual(sendOp.score(req), {
        gives: [{ good: "compound", at: "W3N0", rate: 300 / TERMINAL_COOLDOWN }],
        takes: [
          { good: "compound", at: "term:W1N0", rate: 300 / TERMINAL_COOLDOWN },
          { good: "energy", at: "term:W1N0", rate: 40 / TERMINAL_COOLDOWN }
        ],
        energyEt: 40 / TERMINAL_COOLDOWN,
        spawnPartsEt: 0,
        cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
      });

      let clock = 0;
      const sent: [string, number, string][] = [];
      withGame({ time: 52, cpu: { getUsed: () => ++clock } }, () => {
        const res = runSending(
          makeTerminalNode("W1N0", { [RESOURCE_CATALYZED_GHODIUM_ACID]: 300, [RESOURCE_ENERGY]: 40 }, 0, sent),
          req
        );
        assert.deepEqual(sent, [[RESOURCE_CATALYZED_GHODIUM_ACID, 300, "W3N0"]]);
        assert.deepEqual(res?.gave, [{ good: "compound", at: "W3N0", amount: 300 }]);
      });
    });

    it("handles zero cost compound sends without a zero-rate energy take flow", () => {
      const req = {
        terminalNodeId: "term:W1N0",
        toRoom: "W1N0",
        amount: 150,
        cost: 0,
        range: 0,
        resource: RESOURCE_UTRIUM_HYDRIDE
      };
      assert.deepEqual(sendOp.score(req).takes, [
        { good: "compound", at: "term:W1N0", rate: 150 / TERMINAL_COOLDOWN }
      ]);
    });
  });

  describe("boostShare helpers", () => {
    it("computes Screeps linear distance and exact exponential transfer cost", () => {
      assert.strictEqual(roomLinearDistance("E0N0", "W0N0"), 1);
      assert.strictEqual(roomLinearDistance("W1N0", "W4N1"), 3);
      assert.strictEqual(roomLinearDistance("W1N0", "W1N0"), 0);
      assert.strictEqual(mineralSendCost(1000, 10), Math.ceil(1000 * (1 - Math.exp(-10 / 30))));
      assert.strictEqual(mineralSendCost(0, 10), 0);
      assert.strictEqual(mineralSendCost(1000, 0), 0);

      const maxAtFuel = maxMineralSendable(2000, 200, "W0N0", "W10N0", 10, amt => mineralSendCost(amt, 10));
      assert.isAtMost(mineralSendCost(maxAtFuel, 10), 200);
      assert.isAbove(mineralSendCost(maxAtFuel + 1, 10), 200);
    });
  });

  describe("planMineralSends", () => {
    const baseRoom = (room: string, overrides: Partial<RoomMineralState> = {}): RoomMineralState => ({
      room,
      rcl: 7,
      terminalNodeId: `term:${room}`,
      terminalStore: { [RESOURCE_ENERGY]: 20000 },
      storageStore: {},
      terminalCooldown: 0,
      hasTerminal: true,
      needs: {},
      ...overrides
    });

    it("matches surplus to RCL>=6 deficit and ignores low-RCL receivers", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 1500 }
        }),
        baseRoom("W2N0", {
          rcl: 5,
          needs: { [RESOURCE_CATALYST]: 1000 }
        }),
        baseRoom("W3N0", {
          rcl: 6,
          terminalStore: { [RESOURCE_ENERGY]: 5000, [RESOURCE_CATALYST]: 200 },
          storageStore: { [RESOURCE_CATALYST]: 100 },
          needs: { [RESOURCE_CATALYST]: 1000 }
        })
      ]);

      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W0N0");
      assert.strictEqual(plans[0].toRoom, "W3N0");
      assert.strictEqual(plans[0].resource, RESOURCE_CATALYST);
      assert.strictEqual(plans[0].amount, 700);
      assert.strictEqual(plans[0].range, 3);
      assert.strictEqual(plans[0].cost, mineralSendCost(700, 3));
      assert.strictEqual(plans[0].needRemaining, 0);
    });

    it("protects sender own boost need reserve while crediting storage stock", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 1000 },
          storageStore: { [RESOURCE_CATALYST]: 0 },
          needs: { [RESOURCE_CATALYST]: 950 }
        }),
        baseRoom("W1N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 500 },
          storageStore: { [RESOURCE_CATALYST]: 800 },
          needs: { [RESOURCE_CATALYST]: 800 }
        }),
        baseRoom("W2N0", {
          needs: { [RESOURCE_CATALYST]: 1000 }
        })
      ]);

      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W1N0");
      assert.strictEqual(plans[0].amount, 500);
    });

    it("respects sender energy reserve and max fuel cap", () => {
      const range = 10;
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: {
            [RESOURCE_ENERGY]: DEFAULT_ENERGY_RESERVE + 150,
            [RESOURCE_HYDROGEN]: 2000
          },
          maxFuelPerSend: 500
        }),
        baseRoom("W10N0", {
          needs: { [RESOURCE_HYDROGEN]: 2000 }
        })
      ]);

      assert.lengthOf(plans, 1);
      assert.isAtMost(plans[0].cost, 150);
      assert.strictEqual(plans[0].amount, maxMineralSendable(2000, 150, "W0N0", "W10N0", range, a => mineralSendCost(a, range)));

      const capped = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 50000, [RESOURCE_HYDROGEN]: 2000 },
          energyReserve: 5000,
          maxFuelPerSend: 100
        }),
        baseRoom("W10N0", {
          needs: { [RESOURCE_HYDROGEN]: 2000 }
        })
      ]);

      assert.lengthOf(capped, 1);
      assert.isAtMost(capped[0].cost, 100);
    });

    it("filters out lots smaller than MIN_LOT", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_OXYGEN]: MIN_LOT - 1 }
        }),
        baseRoom("W1N0", {
          needs: { [RESOURCE_OXYGEN]: 500 }
        })
      ]);
      assert.deepEqual(plans, []);

      const tinyDeficit = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_OXYGEN]: 1000 }
        }),
        baseRoom("W1N0", {
          terminalStore: { [RESOURCE_OXYGEN]: 450 },
          needs: { [RESOURCE_OXYGEN]: 450 + MIN_LOT - 1 }
        })
      ]);
      assert.deepEqual(tinyDeficit, []);
    });

    it("picks the closest surplus room when multiple senders can fill a need", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 1000 }
        }),
        baseRoom("W2N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 1000 }
        }),
        baseRoom("W3N0", {
          needs: { [RESOURCE_UTRIUM]: 600 }
        })
      ]);

      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W2N0");
      assert.strictEqual(plans[0].range, 1);
      assert.strictEqual(plans[0].amount, 600);
    });

    it("respects sender cooldown, allowSend=false, and sends at most once per sender per tick", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalCooldown: 2,
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 1000, [RESOURCE_OXYGEN]: 1000 }
        }),
        baseRoom("W1N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 1000, [RESOURCE_OXYGEN]: 1000 }
        }),
        baseRoom("W2N0", {
          allowSend: false,
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 1000, [RESOURCE_OXYGEN]: 1000 }
        }),
        baseRoom("W3N0", {
          needs: { [RESOURCE_CATALYST]: 500, [RESOURCE_OXYGEN]: 400 }
        })
      ]);

      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W1N0");
      assert.strictEqual(plans[0].resource, RESOURCE_CATALYST);
      assert.strictEqual(plans[0].amount, 500);
    });

    it("respects receiver terminal free capacity and injectable distance/cost functions", () => {
      const plans = planMineralSends(
        [
          baseRoom("W0N0", {
            terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_KEANIUM]: 1000 }
          }),
          baseRoom("W1N0", {
            terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_KEANIUM]: 1000 }
          }),
          baseRoom("W5N0", {
            terminalFree: 300,
            needs: { [RESOURCE_KEANIUM]: 800 }
          })
        ],
        {
          distance: (from, to) => (from === "W0N0" && to === "W5N0" ? 1 : 9),
          costFn: amt => Math.ceil(amt * 0.1)
        }
      );

      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W0N0");
      assert.strictEqual(plans[0].amount, 300);
      assert.strictEqual(plans[0].cost, 30);
      assert.strictEqual(plans[0].range, 1);
    });

    it("ignores energy needs and matches two distinct rooms to their closest senders", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 50000, [RESOURCE_LEMERGIUM]: 1000 }
        }),
        baseRoom("W10N0", {
          terminalStore: { [RESOURCE_ENERGY]: 50000, [RESOURCE_LEMERGIUM]: 1000 }
        }),
        baseRoom("W1N0", {
          needs: { [RESOURCE_ENERGY]: 5000, [RESOURCE_LEMERGIUM]: 400 }
        }),
        baseRoom("W9N0", {
          needs: { [RESOURCE_LEMERGIUM]: 400 }
        })
      ]);

      assert.lengthOf(plans, 2);
      const byTo = new Map(plans.map(p => [p.toRoom, p]));
      assert.strictEqual(byTo.get("W1N0")?.fromRoom, "W0N0");
      assert.strictEqual(byTo.get("W9N0")?.fromRoom, "W10N0");
    });

    it("preserves donor ownReserve for UH while shipping only surplus to RCL6 receiver", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, ["UH" as ResourceConstant]: 600 },
          ownReserve: { ["UH" as ResourceConstant]: 420 }
        }),
        baseRoom("W1N0", {
          rcl: 6,
          needs: { ["UH" as ResourceConstant]: 420 }
        })
      ]);
      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].resource, "UH");
      assert.strictEqual(plans[0].amount, 180);
    });

    it("prefers higher-tier attack boosts (XUH2O > UH2O > UH) even when lower tier needs more units, and skips duplicate tier sends", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: {
            [RESOURCE_ENERGY]: 20000,
            ["UH" as ResourceConstant]: 1000,
            ["UH2O" as ResourceConstant]: 1000
          }
        }),
        baseRoom("W2N0", {
          terminalStore: {
            [RESOURCE_ENERGY]: 20000,
            ["UH" as ResourceConstant]: 1000
          }
        }),
        baseRoom("W1N0", {
          rcl: 6,
          needs: {
            ["UH" as ResourceConstant]: 420,
            ["UH2O" as ResourceConstant]: 360
          }
        })
      ]);
      assert.lengthOf(plans, 1);
      assert.strictEqual(plans[0].fromRoom, "W0N0");
      assert.strictEqual(plans[0].resource, "UH2O");
      assert.strictEqual(plans[0].amount, 360);
    });

    it("skips 100-unit raw mineral top-ups when receiver already holds >= MIN_LOT, while allowing starter and >=200 sends", () => {
      const topUp = planMineralSends([
        baseRoom("W0N0", { terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 2000 } }),
        baseRoom("W1N0", {
          rcl: 6,
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 200 },
          needs: { [RESOURCE_UTRIUM]: 300 }
        })
      ]);
      assert.deepEqual(topUp, []);

      const starter = planMineralSends([
        baseRoom("W0N0", { terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 2000 } }),
        baseRoom("W1N0", {
          rcl: 6,
          terminalStore: { [RESOURCE_ENERGY]: 20000 },
          needs: { [RESOURCE_UTRIUM]: 100 }
        })
      ]);
      assert.lengthOf(starter, 1);
      assert.strictEqual(starter[0].amount, 100);

      const batch = planMineralSends([
        baseRoom("W0N0", { terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 2000 } }),
        baseRoom("W1N0", {
          rcl: 6,
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM]: 200 },
          needs: { [RESOURCE_UTRIUM]: 400 }
        })
      ]);
      assert.lengthOf(batch, 1);
      assert.strictEqual(batch[0].amount, 200);
    });

    it("prevents equal-stock raw mineral ping-pong when sender also has needs or ownReserve", () => {
      const plans = planMineralSends([
        baseRoom("W0N0", {
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_KEANIUM]: 550 },
          needs: { [RESOURCE_KEANIUM]: 400 }
        }),
        baseRoom("W1N0", {
          rcl: 6,
          terminalStore: { [RESOURCE_ENERGY]: 20000, [RESOURCE_KEANIUM]: 450 },
          needs: { [RESOURCE_KEANIUM]: 650 }
        })
      ]);
      assert.deepEqual(plans, []);
    });
  });
});

describe("BOOST-EMPIRE-SEND slice 2 (runMineralSharing)", () => {
  type SentCall = [ResourceConstant, number, string];
  type FakeMain = {
    runMineralSharing: (homes: unknown[]) => {
      fromRoom: string;
      toRoom: string;
      resource: ResourceConstant;
      amount: number;
      cost: number;
      range: number;
    }[];
  };

  function loadMain(): FakeMain {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main") as FakeMain;
  }

  function withSharingGame(
    opts: { orders?: Record<string, { id: string; price: number; amount: number }> } = {},
    fn: () => void
  ): void {
    let clock = 0;
    const g = global as Record<string, unknown>;
    const prevMemory = g.Memory;
    const prevCreep = g.Creep;
    const prevRawMemory = g.RawMemory;
    g.Memory = {};
    if (g.Creep === undefined) {
      g.Creep = class MockCreep {
        public move(): number {
          return OK;
        }
        public moveTo(): number {
          return OK;
        }
      };
    }
    if (g.RawMemory === undefined) {
      g.RawMemory = { get: () => "{}", set: () => undefined };
    }
    try {
      withGame(
        {
          time: 100,
          cpu: { getUsed: () => ++clock },
          market: {
            getOrderById: (id: string) => opts.orders?.[id] ?? null
          }
        },
        fn
      );
    } finally {
      if (prevMemory === undefined) delete g.Memory;
      else g.Memory = prevMemory;
      if (prevCreep === undefined) delete g.Creep;
      else g.Creep = prevCreep;
      if (prevRawMemory === undefined) delete g.RawMemory;
      else g.RawMemory = prevRawMemory;
    }
  }

  function makeStore(data: Partial<Record<ResourceConstant, number>>, freeCap = 50000) {
    return {
      ...data,
      getFreeCapacity: () => freeCap
    };
  }

  function makeHome(
    room: string,
    opts: {
      rcl?: number;
      terminal?: Partial<Record<ResourceConstant, number>>;
      storage?: Partial<Record<ResourceConstant, number>>;
      cooldown?: number;
      terminalFree?: number;
      labs?: { mineralType?: ResourceConstant; store: Partial<Record<ResourceConstant, number>> }[];
      creeps?: {
        spawning?: boolean;
        memory: { job?: string };
        body: { type: BodyPartConstant; hits: number; boost?: ResourceConstant }[];
      }[];
      ops?: unknown[];
      hasTerminal?: boolean;
    } = {}
  ) {
    const sent: SentCall[] = [];
    const termStore = makeStore(opts.terminal ?? { [RESOURCE_ENERGY]: 20000 }, opts.terminalFree ?? 50000);
    const terminal =
      opts.hasTerminal === false
        ? undefined
        : {
            cooldown: opts.cooldown ?? 0,
            store: termStore,
            send: (res: ResourceConstant, amt: number, dest: string) => {
              sent.push([res, amt, dest]);
              return OK;
            }
          };
    const termNode = terminal
      ? ({
          id: `term:${room}`,
          kind: "terminal",
          room,
          x: 25,
          y: 25,
          terminal,
          stores: [terminal]
        } as unknown as WorldNode)
      : null;
    const storageNode = opts.storage
      ? ({
          id: `spawn:${room}`,
          kind: "spawn",
          room,
          x: 25,
          y: 24,
          stores: [
            {
              structureType: STRUCTURE_STORAGE,
              store: makeStore(opts.storage)
            }
          ]
        } as unknown as WorldNode)
      : null;
    const labNode =
      opts.labs && opts.labs.length > 0
        ? ({
            id: `lab:${room}`,
            kind: "lab",
            room,
            x: 26,
            y: 25,
            labs: opts.labs,
            terminal
          } as unknown as WorldNode)
        : null;
    const nodes: Record<string, WorldNode> = {};
    if (termNode) nodes[termNode.id] = termNode;
    if (storageNode) nodes[storageNode.id] = storageNode;
    if (labNode) nodes[labNode.id] = labNode;

    return {
      sent,
      home: {
        graph: {
          tick: 100,
          roomName: room,
          rooms: {
            [room]: {
              rcl: opts.rcl ?? 6,
              rclProgress: 0,
              rclProgressTotal: 1000,
              energyAvailable: 300,
              energyCapacityAvailable: 2300,
              creeps: opts.creeps ?? []
            }
          },
          nodes,
          spawnNode: storageNode,
          terminalNode: termNode,
          labNode
        },
        plan: {
          tick: 100,
          room,
          ops: opts.ops ?? [],
          chains: [],
          expectedCpEt: 0,
          expectedMinedEt: 0,
          expectedSpawnLoad: 0,
          expectedCpuPerTick: 0
        },
        idle: [],
        room: { name: room },
        placement: null
      }
    };
  }

  function workCreep(job: string, workParts: number, spawning = false) {
    return {
      spawning,
      memory: { job },
      body: Array.from({ length: workParts }, () => ({ type: WORK, hits: 100 }))
    };
  }

  function emptyLabs(count: number) {
    return Array.from({ length: count }, () => ({ store: {} }));
  }

  it("shares surplus minerals to satisfy receiver bid ops via runSending", () => {
    const sender = makeHome("W0N0", {
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_HYDROGEN]: 1500 }
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 5000, [RESOURCE_HYDROGEN]: 0 },
      ops: [
        makeOp(
          "bid",
          "W1N0",
          {
            terminalNodeId: "term:W1N0",
            resource: RESOURCE_HYDROGEN,
            price: 1,
            amount: 800,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });

    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([sender.home, receiver.home]);
      assert.lengthOf(executed, 1);
      assert.strictEqual(executed[0].fromRoom, "W0N0");
      assert.strictEqual(executed[0].toRoom, "W1N0");
      assert.strictEqual(executed[0].resource, RESOURCE_HYDROGEN);
      assert.strictEqual(executed[0].amount, 800);
      assert.deepEqual(sender.sent, [[RESOURCE_HYDROGEN, 800, "W1N0"]]);
    });
  });

  it("yields sender terminal when on cooldown, low on energy, or when energy send/sell can execute", () => {
    const receiver = makeHome("W5N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 5000 },
      ops: [
        makeOp(
          "bid",
          "W5N0",
          {
            terminalNodeId: "term:W5N0",
            resource: RESOURCE_CATALYST,
            price: 2,
            amount: 500,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });
    const onCooldown = makeHome("W0N0", {
      cooldown: 4,
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 2000 }
    });
    const lowEnergy = makeHome("W1N0", {
      terminal: { [RESOURCE_ENERGY]: DEFAULT_ENERGY_RESERVE, [RESOURCE_CATALYST]: 2000 }
    });
    const energySender = makeHome("W2N0", {
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 2000 },
      ops: [
        makeOp(
          "send",
          "W2N0",
          {
            terminalNodeId: "term:W2N0",
            toRoom: "W6N0",
            amount: 2000,
            cost: 200,
            range: 1
          },
          { priority: 70, replaceLead: 0 }
        )
      ]
    });
    const seller = makeHome("W3N0", {
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_CATALYST]: 2000, [RESOURCE_OXYGEN]: 1000 },
      ops: [
        makeOp(
          "sell",
          "W3N0",
          {
            terminalNodeId: "term:W3N0",
            resource: RESOURCE_OXYGEN,
            orderId: "ord-1",
            price: 1,
            amount: 500,
            leave: 0,
            shipEach: 0.1
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });

    withSharingGame({ orders: { "ord-1": { id: "ord-1", price: 1.5, amount: 1000 } } }, () => {
      const executed = loadMain().runMineralSharing([
        onCooldown.home,
        lowEnergy.home,
        energySender.home,
        seller.home,
        receiver.home
      ]);
      assert.deepEqual(executed, []);
      assert.lengthOf(onCooldown.sent, 0);
      assert.lengthOf(lowEnergy.sent, 0);
      assert.lengthOf(energySender.sent, 0);
      assert.lengthOf(seller.sent, 0);
    });
  });

  it("protects planned energy send amount+cost via energyReserve even when energy send cannot fire yet", () => {
    const sender = makeHome("W0N0", {
      terminal: { [RESOURCE_ENERGY]: 3000, [RESOURCE_UTRIUM]: 1000 },
      ops: [
        makeOp(
          "send",
          "W0N0",
          {
            terminalNodeId: "term:W0N0",
            toRoom: "W2N0",
            amount: 3000,
            cost: 300,
            range: 2
          },
          { priority: 70, replaceLead: 0 }
        )
      ]
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 5000 },
      ops: [
        makeOp(
          "bid",
          "W1N0",
          {
            terminalNodeId: "term:W1N0",
            resource: RESOURCE_UTRIUM,
            price: 1,
            amount: 500,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });

    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([sender.home, receiver.home]);
      assert.deepEqual(executed, []);
      assert.lengthOf(sender.sent, 0);
    });
  });

  it("protects sender own bid stock, react goal ingredients/product, and only ships surplus", () => {
    const bidSender = makeHome("W0N0", {
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_GHODIUM]: 500 },
      storage: { [RESOURCE_GHODIUM]: 1000 },
      ops: [
        makeOp(
          "bid",
          "W0N0",
          {
            terminalNodeId: "term:W0N0",
            resource: RESOURCE_GHODIUM,
            price: 5,
            amount: 400,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });
    const reactSender = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: {
        [RESOURCE_ENERGY]: 20000,
        [RESOURCE_GHODIUM]: 1000,
        [RESOURCE_HYDROGEN]: 1000,
        [RESOURCE_GHODIUM_HYDRIDE]: 1600
      },
      ops: [
        {
          id: "react:lab:W1N0",
          kind: "react",
          room: "W1N0",
          inputs: {
            labNodeId: "lab:W1N0",
            goal: { target: RESOURCE_GHODIUM_HYDRIDE, batch: 1000 },
            rate: 1
          },
          score: { gives: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 },
          body: { work: 0, carry: 2, move: 2 },
          target: 1,
          priority: 80,
          replaceLead: 0
        }
      ]
    });
    const receiverG = makeHome("W2N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 5000 },
      ops: [
        makeOp(
          "bid",
          "W2N0",
          {
            terminalNodeId: "term:W2N0",
            resource: RESOURCE_GHODIUM,
            price: 5,
            amount: 500,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        ),
        makeOp(
          "bid",
          "W2N0",
          {
            terminalNodeId: "term:W2N0",
            resource: RESOURCE_GHODIUM_HYDRIDE,
            price: 5,
            amount: 1000,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });

    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([bidSender.home, reactSender.home, receiverG.home]);
      assert.lengthOf(bidSender.sent, 0);
      assert.lengthOf(executed, 1);
      assert.strictEqual(executed[0].fromRoom, "W1N0");
      assert.strictEqual(executed[0].resource, RESOURCE_GHODIUM_HYDRIDE);
      assert.strictEqual(executed[0].amount, 600);
      assert.deepEqual(reactSender.sent, [[RESOURCE_GHODIUM_HYDRIDE, 600, "W2N0"]]);
    });
  });

  it("requests GH for an RCL6 receiver with terminal, 3 active labs, live upgraders, and no market/stock", () => {
    const sender = makeHome("W0N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_GHODIUM_HYDRIDE]: 3000 },
      creeps: [workCreep("upgrade:ctrl:W0N0", 10)]
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { [RESOURCE_ENERGY]: 5000 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 12)]
    });
    const noLabsReceiver = makeHome("W2N0", {
      rcl: 6,
      labs: emptyLabs(2),
      terminal: { [RESOURCE_ENERGY]: 5000 },
      creeps: [workCreep("upgrade:ctrl:W2N0", 12)]
    });

    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([sender.home, receiver.home, noLabsReceiver.home]);
      assert.lengthOf(executed, 1);
      assert.strictEqual(executed[0].fromRoom, "W0N0");
      assert.strictEqual(executed[0].toRoom, "W1N0");
      assert.strictEqual(executed[0].resource, RESOURCE_GHODIUM_HYDRIDE);
      assert.strictEqual(executed[0].amount, 12 * LAB_BOOST_MINERAL);
      assert.deepEqual(sender.sent, [[RESOURCE_GHODIUM_HYDRIDE, 360, "W1N0"]]);
    });

    const labLoadedSender = makeHome("W0N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_GHODIUM_HYDRIDE]: 3000 }
    });
    const labLoadedReceiver = makeHome("W1N0", {
      rcl: 6,
      labs: [
        { mineralType: RESOURCE_GHODIUM_HYDRIDE, store: { [RESOURCE_GHODIUM_HYDRIDE]: 360 } },
        { store: {} },
        { store: {} }
      ],
      terminal: { [RESOURCE_ENERGY]: 5000 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 12)]
    });
    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([labLoadedSender.home, labLoadedReceiver.home]);
      assert.deepEqual(executed, []);
      assert.lengthOf(labLoadedSender.sent, 0);
    });
  });

  it("reserves compound for boosted ops and does not request GH when receiver already has higher-tier XGH2O", () => {
    const sender = makeHome("W0N0", {
      rcl: 6,
      terminal: { [RESOURCE_ENERGY]: 20000, [RESOURCE_UTRIUM_HYDRIDE]: 600, [RESOURCE_GHODIUM_HYDRIDE]: 1000 },
      ops: [
        {
          id: "hunt:W2N0",
          kind: "hunt",
          room: "W0N0",
          inputs: {
            room: "W2N0",
            lairs: 3,
            boost: { mineral: RESOURCE_UTRIUM_HYDRIDE, labNodeId: "lab:W0N0" }
          },
          score: { gives: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 },
          body: { work: 0, carry: 0, move: 15, attack: 15 },
          target: 1,
          priority: 90,
          replaceLead: 0
        }
      ]
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { [RESOURCE_ENERGY]: 5000, [RESOURCE_CATALYZED_GHODIUM_ACID]: 500 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 10)],
      ops: [
        makeOp(
          "bid",
          "W1N0",
          {
            terminalNodeId: "term:W1N0",
            resource: RESOURCE_UTRIUM_HYDRIDE,
            price: 2,
            amount: 500,
            rate: 1,
            planned: 100
          },
          { priority: 50, replaceLead: 0 }
        )
      ]
    });

    withSharingGame({}, () => {
      const executed = loadMain().runMineralSharing([sender.home, receiver.home]);
      assert.lengthOf(executed, 1);
      assert.strictEqual(executed[0].resource, RESOURCE_UTRIUM_HYDRIDE);
      assert.strictEqual(executed[0].amount, 600 - 15 * LAB_BOOST_MINERAL);
      assert.deepEqual(sender.sent, [[RESOURCE_UTRIUM_HYDRIDE, 150, "W1N0"]]);
    });
  });
});

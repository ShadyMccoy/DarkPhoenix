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
  });
});

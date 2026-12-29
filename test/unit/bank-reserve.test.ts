/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { bankReserve } from "../../src/ops/stock";

const graph = (rcl: number, energyCapacityAvailable: number, store: string, filler = true): any => ({
  roomName: "W0N0",
  rooms: { W0N0: { rcl, energyCapacityAvailable } },
  spawnNode: { filler, stores: [{ structureType: store }] }
});

describe("BANK-RESERVE: what the bank keeps for the next bodies", () => {
  const CASES: [string, any, number][] = [
    ["a climbing room keeps a small float", graph(5, 1800, "storage"), 1000],
    ["never more than the spawn and extensions can take", graph(4, 550, "storage"), 550],
    ["a finished room keeps no more, so the rooms it feeds do not starve", graph(8, 12900, "storage"), 1000],
    ["none before there is a storage", graph(3, 800, "container"), 0],
    ["none without a filler, the only one who may spend it", graph(5, 1800, "storage", false), 0]
  ];
  for (const [name, g, want] of CASES) it(name, () => assert.equal(bankReserve(g), want));
});

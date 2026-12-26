import { assert } from "chai";
import { bankFlow, stockFlow } from "../../src/ops/stock";
import { CREEP_LIFE } from "../../src/primitives";

describe("ops stock: banked energy as a flow", () => {
  it("spends the whole stock over one creep life", () => {
    assert.equal(stockFlow(CREEP_LIFE * 40, 0), 40);
  });

  it("keeps only the float, and never turns a short bank into a debt", () => {
    assert.equal(stockFlow(1300 + CREEP_LIFE, 1300), 1);
    assert.equal(stockFlow(1300, 1300), 0);
    assert.equal(stockFlow(0, 1300), 0);
  });

  it("bankFlow counts hub piles/containers when no storage stands, and reads storage alone once storage stands", () => {
    const noStorage: any = {
      roomName: "W0N0",
      rooms: { W0N0: { energyCapacityAvailable: 550 } },
      spawnNode: { bufferedEnergy: 2050, stores: [{ structureType: "container", store: { energy: 2050 } }] }
    };
    assert.equal(bankFlow(noStorage), 1);

    const emptyStorageWithPostPile: any = {
      roomName: "W0N0",
      rooms: { W0N0: { energyCapacityAvailable: 1300 } },
      spawnNode: {
        bufferedEnergy: 3300,
        stores: [
          { structureType: "storage", store: { energy: 0 } },
          { structureType: "container", store: { energy: 2000 } }
        ]
      }
    };
    assert.equal(bankFlow(emptyStorageWithPostPile), 0);

    const stockedStorage: any = {
      roomName: "W0N0",
      rooms: { W0N0: { energyCapacityAvailable: 1300 } },
      spawnNode: {
        bufferedEnergy: 1300 + CREEP_LIFE * 2 + 500,
        stores: [{ structureType: "storage", store: { energy: 1300 + CREEP_LIFE * 2 } }]
      }
    };
    assert.equal(bankFlow(stockedStorage), 2);
  });
});

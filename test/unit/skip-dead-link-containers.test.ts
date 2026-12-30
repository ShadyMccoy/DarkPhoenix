/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { deadLinkContainers, leftToCrew, towerCare } from "../../src/ops/upkeep";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const cont = (
  id: string,
  x: number,
  y: number,
  health: number,
  store: Record<string, number> = {},
  roomName = "W0N0"
): any => {
  const total = Object.values(store).reduce((a, b) => a + b, 0);
  return {
    id,
    structureType: "container",
    hits: 250000 * health,
    hitsMax: 250000,
    pos: { x, y, roomName },
    store: {
      ...store,
      getUsedCapacity: (res?: string) => (res ? store[res] ?? 0 : total)
    }
  };
};

const road = (id: string, x: number, y: number, health: number, roomName = "W0N0"): any => ({
  id,
  structureType: "road",
  hits: 5000 * health,
  hitsMax: 5000,
  pos: { x, y, roomName }
});

const towerAt = (x: number, y: number): any => ({
  pos: { x, y, roomName: "W0N0" },
  store: { energy: 1000 }
});

const at = (x: number, y: number): any => ({ pos: { x, y, roomName: "W0N0" } });

describe("upkeep: skip dead containers behind built links", () => {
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

  it("skips a source container when a built link sits within range 2 of the same source", () => {
    const srcCont = cont("cs", 15, 13, 0.4, {});
    const filledEnergyCont = cont("cs_e", 15, 14, 0.4, { energy: 350 });
    const mineralCont = cont("cs_m", 15, 15, 0.4, { energy: 100, H: 50 });
    const unlinkedCont = cont("cu", 33, 33, 0.4, {});
    const dead = deadLinkContainers([srcCont, filledEnergyCont, mineralCont, unlinkedCont], {
      sources: [at(14, 13), at(34, 33)],
      links: [at(16, 12)]
    });
    assert.isTrue(dead.has("cs"));
    assert.isTrue(dead.has("cs_e"), "overflow energy in a linked source container should not trigger repairs");
    assert.isFalse(dead.has("cs_m"), "container holding non-energy resources must still be repaired");
    assert.isFalse(dead.has("cu"), "unlinked source container must still be repaired");
  });

  it("ignores links farther than range 2 from a source", () => {
    const srcCont = cont("cs", 15, 13, 0.4, {});
    const dead = deadLinkContainers([srcCont], {
      sources: [at(14, 13)],
      links: [at(17, 13)]
    });
    assert.isFalse(dead.has("cs"));
  });

  it("skips an empty controller container when a built link sits within range 2 and no non-link bridge routes to ctrl", () => {
    const ctrlCont = cont("cc", 34, 34, 0.4, {});
    const dead = deadLinkContainers([ctrlCont], {
      sources: [],
      controller: at(34, 32),
      links: [at(34, 34)],
      ctrlHaul: false
    });
    assert.isTrue(dead.has("cc"));
  });

  it("keeps a linked controller container when non-empty or when a non-link bridge routes to ctrl", () => {
    const empty = cont("cc_empty", 34, 34, 0.4, {});
    const filled = cont("cc_filled", 34, 35, 0.4, { energy: 500 });
    const deadWithEnergy = deadLinkContainers([empty, filled], {
      sources: [],
      controller: at(34, 32),
      links: [at(34, 34)],
      ctrlHaul: false
    });
    assert.isTrue(deadWithEnergy.has("cc_empty"));
    assert.isFalse(deadWithEnergy.has("cc_filled"));

    const deadWithHaul = deadLinkContainers([empty], {
      sources: [],
      controller: at(34, 32),
      links: [at(34, 34)],
      ctrlHaul: true
    });
    assert.isFalse(deadWithHaul.has("cc_empty"));
  });

  it("keeps an unlinked or range-3-only controller container", () => {
    const ctrlCont = cont("cc", 34, 34, 0.4, {});
    const unlinked = deadLinkContainers([ctrlCont], {
      sources: [],
      controller: at(34, 32),
      links: [],
      ctrlHaul: false
    });
    assert.isFalse(unlinked.has("cc"));

    const range3Link = deadLinkContainers([ctrlCont], {
      sources: [],
      controller: at(34, 32),
      links: [at(34, 35)],
      ctrlHaul: false
    });
    assert.isFalse(range3Link.has("cc"));
  });

  it("keeps an unlinked source container even if it sits within range 3 of a linked controller", () => {
    const srcContNearCtrl = cont("cu_near_ctrl", 24, 25, 0.4, {});
    const dead = deadLinkContainers([srcContNearCtrl], {
      sources: [at(23, 25)],
      controller: at(25, 28),
      links: [at(25, 29)],
      ctrlHaul: false
    });
    assert.isFalse(dead.has("cu_near_ctrl"));
  });

  it("towerCare and leftToCrew exclude dead linked containers while keeping active roads and containers", () => {
    const deadSrc = cont("cs", 26, 25, 0.4, {});
    const deadCtrl = cont("cc", 25, 27, 0.4, {});
    const liveRoad = road("r", 26, 26, 0.4);
    const liveCont = cont("cu", 24, 25, 0.4, {});
    const towers = [towerAt(25, 25)];
    const skip = deadLinkContainers([deadSrc, deadCtrl, liveRoad, liveCont], {
      sources: [at(27, 25), at(23, 25)],
      controller: at(25, 28),
      links: [at(26, 24), at(25, 29)],
      ctrlHaul: false
    });
    const care = towerCare([deadSrc, deadCtrl, liveRoad, liveCont], towers, skip);
    assert.sameMembers(
      care.worn.map(s => s.id as string),
      ["r", "cu"]
    );
    assert.isFalse(leftToCrew(deadSrc, towers, skip));
    assert.isFalse(leftToCrew(deadCtrl, towers, skip));
    assert.isFalse(leftToCrew(cont("cs", 26, 25, 0.1, {}), towers, skip));
    assert.isTrue(leftToCrew(cont("cu_breaking", 24, 25, 0.1, {}), towers, skip));
  });
});

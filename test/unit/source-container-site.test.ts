/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { STRATEGIES, Survey, propose } from "../../src/ops/sites";

const SOURCE = { id: "src0", kind: "source", room: "W0N0", x: 10, y: 24, stores: [], edges: {} };
const SPOT = { structureType: "container", x: 11, y: 24, score: 1, forNodeId: "src0" };

function survey(rcl: number): Survey {
  return {
    graph: {
      roomName: "W0N0",
      rooms: { W0N0: { rcl, energyCapacityAvailable: 1300, creeps: [] } },
      sourceNodes: [SOURCE],
      nodes: { src0: SOURCE },
      containerPositions: new Set<number>(),
      occupiedPositions: new Set<number>(),
      openSites: [],
      built: {}
    },
    placement: { sourceContainers: { src0: SPOT }, storage: null, controllerContainer: null, extensions: [] },
    ops: [],
    budget: 1300
  } as any;
}

const strategy = STRATEGIES.find(s => s.name === "sourceContainers")!;
const sites = (rcl: number) => strategy(survey(rcl)).map(o => propose("W0N0", o));

describe("ops sites: home source containers", () => {
  for (const rcl of [1, 2, 3]) {
    it(`RCL${rcl}: the pile stays on the ground, 5,000e buys growth first`, () => {
      assert.deepEqual(sites(rcl), []);
    });
  }

  it("RCL4: a source without a container is offered one on its planned spot", () => {
    const [site, ...rest] = sites(4);
    assert.equal(rest.length, 0);
    assert.deepEqual([site.x, site.y, site.forNodeId], [SPOT.x, SPOT.y, "src0"]);
    assert.isAbove(site.gainEt, 0);
  });
});

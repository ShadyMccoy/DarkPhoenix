/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const esbuild = require("esbuild");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

interface LinkOffer {
  x: number;
  y: number;
  gainEt: number;
  payback: number;
  why: string;
}

describe("ops R7-STATES spawnLink priority over competing relays", function () {
  this.timeout(60000);
  let probeFile: string;
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "r7-states-probe-"));
    probeFile = path.join(tmpDir, "probe.js");
    const root = path.resolve(__dirname, "../..");
    const code = `
      import ${JSON.stringify(path.join(root, "src/ops/ambient"))};
      import { buildNodeGraph } from ${JSON.stringify(path.join(root, "src/ops/nodes"))};
      import { computeRoomPlacement } from ${JSON.stringify(path.join(root, "src/ops/placement"))};
      import { planRoom } from ${JSON.stringify(path.join(root, "src/ops/planner"))};
      import { offeredSites, paybackTicks } from ${JSON.stringify(path.join(root, "src/ops/sites"))};

      export const loop = (): void => {
        const room = Game.rooms.W1N1;
        if (!room?.controller?.my) return;
        const graph = buildNodeGraph(room);
        const placement = computeRoomPlacement(graph);
        const plan = planRoom(graph, Memory.opsPlans?.W1N1);
        const noBrOps = plan.ops.filter(o => !((o.kind === "haul" || o.kind === "roadHaul") && o.priority === 200));
        const links = offeredSites({ graph, placement, ops: noBrOps, budget: room.energyCapacityAvailable })
          .filter(s => s.structureType === STRUCTURE_LINK)
          .sort((a, b) => paybackTicks(a) - paybackTicks(b))
          .map(s => ({ x: s.x, y: s.y, gainEt: s.gainEt, payback: paybackTicks(s), why: s.why }));
        console.log("R7_PROBE:" + JSON.stringify(links));
      };
    `;
    esbuild.buildSync({
      stdin: { contents: code, resolveDir: root, loader: "ts" },
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: probeFile
    });
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function probeFixture(fixtureName: string): LinkOffer[] {
    const snap = path.join(__dirname, "../fixtures", fixtureName);
    const sim = FastSim.loadSnapshot(snap, { botFile: probeFile, logConsole: false });
    sim.tick();
    assert.deepEqual(sim.errors, []);
    const line = (sim.consoleLines ?? []).find((l: string) => String(l).includes("R7_PROBE:"));
    assert.isDefined(line, `missing R7_PROBE output for ${fixtureName}`);
    return JSON.parse(String(line).slice(String(line).indexOf("R7_PROBE:") + "R7_PROBE:".length));
  }

  it("ranks spawnLink(27,25) ahead of competing relays on 3x3v2-rcl7-ss.json when br=[]", () => {
    const offers = probeFixture("3x3v2-rcl7-ss.json");
    assert.isAbove(offers.length, 1, "expected spawnLink and relay offers");
    const hub = offers.find(o => o.why === "core end of the wire")!;
    const relay = offers.find(o => o.why === "relay shortens remote hauls")!;
    assert.isDefined(hub);
    assert.isDefined(relay);
    assert.equal(hub.x, 27);
    assert.equal(hub.y, 25);
    assert.isBelow(
      hub.payback,
      relay.payback,
      `relay(${relay.x},${relay.y}) gain=${relay.gainEt.toFixed(3)} beat spawnLink(${hub.x},${hub.y}) gain=${hub.gainEt.toFixed(3)} on br=[]`
    );
  });

  it("ranks spawnLink(23,25) ahead of competing relays on 3x3-rcl7.json even when br=[]", () => {
    const offers = probeFixture("3x3-rcl7.json");
    const hub = offers.find(o => o.why === "core end of the wire")!;
    const relay = offers.find(o => o.why === "relay shortens remote hauls")!;
    assert.isDefined(hub);
    assert.isDefined(relay);
    assert.equal(hub.x, 23);
    assert.equal(hub.y, 25);
    assert.isBelow(
      hub.payback,
      relay.payback,
      `relay(${relay.x},${relay.y}) gain=${relay.gainEt.toFixed(3)} beat spawnLink(${hub.x},${hub.y}) gain=${hub.gainEt.toFixed(3)} on br=[]`
    );
  });
});

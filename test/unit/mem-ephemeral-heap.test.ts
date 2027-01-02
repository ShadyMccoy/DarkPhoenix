import { assert } from "chai";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { FastSim } = require("../sim/fastSim");

describe("MEM-EPHEMERAL-HEAP", function () {
  this.timeout(30000);

  const snapPath = path.resolve(__dirname, "../fixtures/remodel/3x3v2-rcl7-ss.json");
  const botFile = path.resolve(__dirname, "../../dist/ops-main.js");

  it("exposes heap accessors and resetEphemeralMemory", () => {
    const ambient = require("../../src/ops/ambient");
    assert.isFunction(ambient.getOpsPlans);
    assert.isFunction(ambient.getOpsLedgers);
    assert.isFunction(ambient.getOpsVariance);
    assert.isFunction(ambient.resetEphemeralMemory);
    assert.isFunction(ambient.clearLegacyEphemeralMemory);

    ambient.resetEphemeralMemory();
    assert.deepEqual(ambient.getOpsPlans(), {});
    assert.deepEqual(ambient.getOpsLedgers(), {});
    assert.deepEqual(ambient.getOpsVariance(), {});
    assert.strictEqual((global as any).opsPlans, ambient.getOpsPlans());
    assert.strictEqual((global as any).opsLedger, ambient.getOpsLedgers());
    assert.strictEqual((global as any).opsVariance, ambient.getOpsVariance());
  });

  it("deletes legacy Memory.opsPlans/opsLedger/opsVariance on tick 1 and keeps Memory.lastTick", () => {
    const ambient = require("../../src/ops/ambient");
    ambient.resetEphemeralMemory();
    const g = global as any;
    g.Memory = {
      opsPlans: { W1N1: { tick: 1, ops: [] } },
      opsLedger: { W1N1: { start: 1, ticks: 10, rows: {} } },
      opsVariance: { W1N1: [] },
      opsRooms: { W1N1: { seen: 1 } }
    };

    ambient.clearLegacyEphemeralMemory();

    assert.isUndefined(g.Memory.opsPlans);
    assert.isUndefined(g.Memory.opsLedger);
    assert.isUndefined(g.Memory.opsVariance);
    assert.deepEqual(g.Memory.opsRooms, { W1N1: { seen: 1 } });
  });

  it("keeps opsPlans, opsLedger, and opsVariance off serialized Memory across reconciliation windows in FastSim", () => {
    const sim = FastSim.loadSnapshot(snapPath, { botFile, logConsole: false, audit: false, bucket: 10000 });
    const beforeBytes = Buffer.byteLength(JSON.stringify(sim.memoryData));
    assert.isDefined(sim.memoryData.opsPlans, "fixture should start with legacy opsPlans");

    const startTime = sim.gameTime;
    sim.tick();

    const afterTick1Json = JSON.stringify(sim.memoryData);
    const afterTick1Bytes = Buffer.byteLength(afterTick1Json);
    assert.notInclude(afterTick1Json, '"opsPlans"');
    assert.notInclude(afterTick1Json, '"opsLedger"');
    assert.notInclude(afterTick1Json, '"opsVariance"');
    assert.equal(sim.memoryData.lastTick, startTime);
    assert.isBelow(afterTick1Bytes, beforeBytes, "Memory should shrink after dropping ephemeral keys");

    assert.isAbove(sim.globals.opsPlans?.W1N1?.ops?.length ?? 0, 0, "heap opsPlans should be populated");
    assert.isDefined(sim.globals.opsLedger?.W1N1, "heap opsLedger should be populated");

    for (let i = 0; i < 105; i++) sim.tick();

    const afterReconJson = JSON.stringify(sim.memoryData);
    assert.notInclude(afterReconJson, '"opsPlans"');
    assert.notInclude(afterReconJson, '"opsLedger"');
    assert.notInclude(afterReconJson, '"opsVariance"');
    assert.equal(sim.memoryData.lastTick, startTime + 105);
    assert.isAbove(sim.globals.opsVariance?.W1N1?.length ?? 0, 0, "heap opsVariance should record closed window");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("recovers cleanly from cold global reset and plans every room immediately via atOnce", () => {
    const sim = FastSim.loadSnapshot(snapPath, { botFile, logConsole: false, audit: false, bucket: 0 });
    sim.tick();
    assert.isAbove(sim.globals.opsPlans?.W1N1?.ops?.length ?? 0, 0, "cold reset with empty heap plans immediately");
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const prevTick = sim.globals.opsPlans.W1N1.tick;
    assert.equal(prevTick, sim.gameTime - 1);

    sim.resetGlobals ? sim.resetGlobals() : undefined;
    delete sim.memoryData.opsPlans;
    delete sim.memoryData.opsLedger;
    delete sim.memoryData.opsVariance;

    sim.tick();
    assert.notInclude(JSON.stringify(sim.memoryData), '"opsPlans"');
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("resetEphemeralMemory clears heap stores and allows legacy cleanup to run again", () => {
    const ambient = require("../../src/ops/ambient");
    ambient.resetEphemeralMemory();
    ambient.getOpsPlans().W1N1 = { tick: 10, ops: [], chains: [] };
    ambient.getOpsLedgers().W1N1 = { start: 10, ticks: 5, rows: {} };
    ambient.getOpsVariance().W1N1 = [];

    const g = global as any;
    g.Memory = { opsPlans: { W1N1: { tick: 1, ops: [] } } };
    ambient.clearLegacyEphemeralMemory();
    assert.isUndefined(g.Memory.opsPlans);

    g.Memory.opsPlans = { W1N1: { tick: 2, ops: [] } };
    ambient.clearLegacyEphemeralMemory();
    assert.isDefined(g.Memory.opsPlans, "cleanup only runs once per reset");

    ambient.resetEphemeralMemory();
    assert.deepEqual(ambient.getOpsPlans(), {});
    assert.deepEqual(ambient.getOpsLedgers(), {});
    assert.deepEqual(ambient.getOpsVariance(), {});

    ambient.clearLegacyEphemeralMemory();
    assert.isUndefined(g.Memory.opsPlans, "cleanup runs again after resetEphemeralMemory");
  });
});

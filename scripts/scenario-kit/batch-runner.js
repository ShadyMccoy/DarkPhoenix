/**
 * scripts/scenario-kit/batch-runner.js — the proven "N scenarios per world" pattern
 * (see commit "perf: batch traffic scenarios 10 per world - 4.5x speedup").
 *
 * One FastSim per batch, one room per scenario in that batch, ticked together —
 * amortizes FastSim/world setup cost across every scenario in the batch instead
 * of paying it per scenario.
 */
"use strict";

const { FastSim } = require("../../test/sim/fastSim");

/**
 * @param {object} opts
 * @param {Array<object>} opts.scenarios - flat scenario records (each needs a `ticks`).
 * @param {string} opts.botFile - path to the built bot bundle.
 * @param {(scenario: object, roomName: string) => {terrain: string, objects: object[]}} opts.buildRoom
 * @param {(sim: FastSim, scenario: object, roomName: string) => void} [opts.setupMemory] -
 *   runs after addRoom, for scenarios whose creeps need `sim.memoryData` set directly
 *   (FastSim.addRoom silently drops a `memory` field on object specs).
 * @param {number} [opts.batchSize] - scenarios per world (default 10).
 * @param {boolean} [opts.testMode] - FastSim testMode (skip movement/pathing).
 */
function runBatched({ scenarios, botFile, buildRoom, setupMemory, batchSize = 10, testMode = false }) {
  let passed = 0;
  let failed = 0;
  const errors = [];

  for (let b = 0; b < Math.ceil(scenarios.length / batchSize); b++) {
    const batch = scenarios.slice(b * batchSize, (b + 1) * batchSize);
    const sim = new FastSim({ botFile, logConsole: false, testMode });

    for (let i = 0; i < batch.length; i++) {
      const roomName = "W0N" + i;
      const room = buildRoom(batch[i], roomName);
      sim.addRoom(roomName, room.terrain, room.objects);
      if (setupMemory) setupMemory(sim, batch[i], roomName);
    }

    const ticks = batch[0].ticks || 10;
    for (let t = 0; t < ticks; t++) sim.tick();

    if (sim.errors.length === 0) {
      passed += batch.length;
    } else {
      failed += batch.length;
      errors.push(sim.errors[0]);
    }
  }

  return { passed, failed, total: scenarios.length, errors };
}

module.exports = { runBatched };

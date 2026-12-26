/**
 * scripts/scenario-kit/topics.js — the registry a scenario topic directory must
 * appear in to be built and gated.
 *
 * `test/scenarios/<topic>/*.yaml` is only ever run through the entry named
 * `<topic>` here: investigate.js, test-scenarios.js, and the ops-scenarios unit
 * test all resolve topic -> config through `topicConfig`, so adding a new op's
 * scenario kind is "add an entry here" with no other wiring. An unregistered
 * topic directory is a loud error, not a silent fall-back to the wrong room shape.
 *
 * `params` drives investigate.js's CLI and grid-generation generically - no
 * topic gets its own argv-parsing or nested-loop code. Each entry:
 *   - name: the scenario field name (also the YAML key)
 *   - flag: the CLI flag that sets it, e.g. "--distance"
 *   - defaults: value list used when the flag is omitted
 *   - step: increment used when the flag's value is a "min-max" range
 * `key(scenario)` names the YAML file a group of scenarios is saved under.
 */
"use strict";

const { makeEconomicRoom, makeTrafficRoom, trafficMemoryFor } = require("./rooms");

const TOPICS = {
  generic: {
    buildRoom: makeEconomicRoom,
    testMode: true,
    minPassRate: 1,
    params: [
      { name: "distance", flag: "--distance", defaults: [10, 20, 50], step: 5 },
      { name: "rcl", flag: "--rcl", defaults: [1, 3, 5, 7], step: 1 },
      { name: "energy", flag: "--energy", defaults: [0], step: 1 },
    ],
    key: (s) => `d${s.distance}-rcl${s.rcl}`,
  },
  traffic: {
    buildRoom: (scenario, roomName) => makeTrafficRoom(scenario, roomName),
    setupMemory(sim, scenario, roomName) {
      sim.memoryData.creeps = sim.memoryData.creeps || {};
      Object.assign(sim.memoryData.creeps, trafficMemoryFor(scenario, roomName));
    },
    testMode: false,
    minPassRate: 0.98, // movement/pathing has some inherent edge-case variance
    params: [
      { name: "workers", flag: "--workers", defaults: [2], step: 1 },
      { name: "corridorWidth", flag: "--corridor-width", defaults: [1], step: 1 },
      { name: "corridorY", flag: "--corridor-y", defaults: [25], step: 5 },
      { name: "haulerX", flag: "--hauler-x", defaults: [1], step: 1 },
    ],
    key: (s) => `w${s.workers}_cw${s.corridorWidth}_cy${s.corridorY}_hx${s.haulerX}`,
  },
};

function topicConfig(topic) {
  const config = TOPICS[topic];
  if (!config) {
    throw new Error(
      `[scenario-kit] unknown topic "${topic}" - add it to scripts/scenario-kit/topics.js before adding test/scenarios/${topic}/`
    );
  }
  return config;
}

module.exports = { TOPICS, topicConfig };

/**
 * scripts/scenario-kit/topics.js — the registry a scenario topic directory must
 * appear in to be built and gated.
 *
 * `test/scenarios/<topic>/*.yaml` is only ever run through the entry named
 * `<topic>` here: investigate.js, test-scenarios.js, and the ops-scenarios unit
 * test all resolve topic -> config through `topicConfig`, so adding a new op's
 * scenario kind is "add an entry here" with no other wiring. An unregistered
 * topic directory is a loud error, not a silent fall-back to the wrong room shape.
 */
"use strict";

const { makeEconomicRoom, makeTrafficRoom, trafficMemoryFor } = require("./rooms");

const TOPICS = {
  generic: {
    buildRoom: makeEconomicRoom,
    testMode: true,
    minPassRate: 1,
  },
  traffic: {
    buildRoom: makeTrafficRoom,
    setupMemory(sim, scenario, roomName) {
      sim.memoryData.creeps = sim.memoryData.creeps || {};
      Object.assign(sim.memoryData.creeps, trafficMemoryFor(scenario, roomName));
    },
    testMode: false,
    minPassRate: 0.98, // movement/pathing has some inherent edge-case variance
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

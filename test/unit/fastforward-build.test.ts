/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";

const { readRooms, lastingRates, planSkip, applySkip } = require("../sim/fastForward");

function makeSim(sites: Array<{ _id: string; progress: number; progressTotal: number; user?: string; room?: string }>) {
  const roomObjects: Record<string, any> = {
    ctrl: { _id: "ctrl", type: "controller", room: "W1N1", user: "bot", level: 5, progress: 0 },
    store: { _id: "store", type: "storage", room: "W1N1", user: "bot", store: { energy: 50000 } }
  };
  for (const s of sites) {
    roomObjects[s._id] = {
      type: "constructionSite",
      room: s.room || "W1N1",
      user: s.user || "bot",
      ...s
    };
  }
  return { roomObjects, user: { gcl: 0 } };
}

describe("fastForward build-event skipping (Option B)", () => {
  it("readRooms sums remaining progress across owned construction sites", () => {
    const sim = makeSim([
      { _id: "s1", progress: 1000, progressTotal: 5000 },
      { _id: "s2", progress: 200, progressTotal: 3200 },
      { _id: "enemy", progress: 0, progressTotal: 9000, user: "invader" }
    ]);
    const [r] = readRooms(sim);
    assert.equal(r.buildRem, 7000);
  });

  it("lastingRates passes through positive build rate and omits zero", () => {
    const rooms = [
      { room: "a", level: 5, progress: 0, spawns: 1, bank: 50000, bankFree: 500000, buildRem: 5000 },
      { room: "b", level: 5, progress: 0, spawns: 1, bank: 50000, bankFree: 500000, buildRem: 0 }
    ];
    const out = lastingRates(rooms, { a: { cp: 0, bank: 0, build: 10 }, b: { cp: 5, bank: 0, build: 0 } }, 500);
    assert.deepEqual(out, {
      a: { cp: 0, bank: 0, build: 10 },
      b: { cp: 5, bank: 0 }
    });
  });

  it("planSkip skips to build finish even when cp === 0", () => {
    const rooms = [{ room: "a", level: 5, progress: 0, spawns: 1, bank: 50000, bankFree: 500000, buildRem: 5100 }];
    const skip = planSkip(rooms, { a: { cp: 0, bank: 0, build: 10 } }, 100);
    assert.deepEqual(skip, { ticks: 500, room: "a", why: "build" });
  });

  it("planSkip caps a level skip at the earlier build finish event", () => {
    const rooms = [{ room: "a", level: 5, progress: 0, spawns: 1, bank: 50000, bankFree: 500000, buildRem: 2100 }];
    const skip = planSkip(rooms, { a: { cp: 1, bank: 0, build: 10 } }, 100);
    assert.deepEqual(skip, { ticks: 200, room: "a", why: "build" });
  });

  it("applySkip advances sites most-progressed first and leaves 1 progress to finish live", () => {
    const sim = makeSim([
      { _id: "s1", progress: 4000, progressTotal: 5000 },
      { _id: "s2", progress: 0, progressTotal: 3000 }
    ]);
    applySkip(sim, { W1N1: { cp: 0, bank: 0, build: 10 } }, 0, 500);
    assert.equal(sim.roomObjects.s1.progress, 4999);
    assert.equal(sim.roomObjects.s2.progress, 2999);
  });
});

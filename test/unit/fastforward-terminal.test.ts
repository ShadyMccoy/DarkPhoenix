/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readRooms, applySkip } = require("../sim/fastForward");

function makeSim(storageEnergy: number, terminalEnergy: number, terminalMineral = 0) {
  const store: any = { energy: terminalEnergy };
  if (terminalMineral > 0) store.H = terminalMineral;
  return {
    user: { gcl: 0 },
    roomObjects: {
      ctrl: { type: "controller", room: "W1N1", user: "bot", level: 6, progress: 0 },
      stor: { type: "storage", room: "W1N1", user: "bot", store: { energy: storageEnergy } },
      term: { type: "terminal", room: "W1N1", user: "bot", store }
    }
  };
}

describe("fastForward terminal energy as bank", () => {
  it("readRooms counts terminal energy and free space (minus minerals) alongside storage", () => {
    const sim = makeSim(10000, 50000, 20000);
    const [r] = readRooms(sim);
    assert.equal(r.bank, 60000);
    assert.equal(r.bankFree, C.STORAGE_CAPACITY - 10000 + (C.TERMINAL_CAPACITY - 70000));
  });

  it("applySkip drains storage first and overflows into terminal", () => {
    const sim = makeSim(10000, 50000);
    applySkip(sim, { W1N1: { cp: 0, bank: -35 } }, 0, 1000);
    assert.equal(sim.roomObjects.stor.store.energy, 0);
    assert.equal(sim.roomObjects.term.store.energy, 25000);
    assert.equal(readRooms(sim)[0].bank, 25000);
  });

  it("applySkip fills storage first and overflows into terminal respecting minerals", () => {
    const sim = makeSim(C.STORAGE_CAPACITY - 10000, 10000, 50000);
    applySkip(sim, { W1N1: { cp: 0, bank: 300 } }, 0, 1000);
    assert.equal(sim.roomObjects.stor.store.energy, C.STORAGE_CAPACITY);
    assert.equal(sim.roomObjects.term.store.energy, C.TERMINAL_CAPACITY - 50000);
    assert.equal(sim.roomObjects.term.store.H, 50000);
  });
});

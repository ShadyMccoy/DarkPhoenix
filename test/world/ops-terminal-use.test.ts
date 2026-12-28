import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
import { BORDERED_TERRAIN } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runLink } = require("../sim/links");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("ops terminal use: load, send, unload, and shipping fuel guard", function () {
  this.timeout(180000);
  const bot = opsBot("ops-terminal-use");

  it("terminal-load: full donor loads its empty terminal to feed a disconnected poor room", () => {
    const r = runLink("terminal-load", bot.file);
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.ok, `expected energy loaded, got: ${r.reading}`);
  });

  it("terminal-send: preloaded donor terminal sends energy to a disconnected poor room", () => {
    const r = runLink("terminal-send", bot.file);
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.ok, `expected energy sent, got: ${r.reading}`);
  });

  it("terminal-unload: RCL6 unloads arriving terminal energy into storage and spends >= 60%", () => {
    const r = runLink("terminal-unload", bot.file);
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.ok, `expected terminal energy used, got: ${r.reading}`);
  });

  it("term-1to1-d4: RCL8 donor yields self-upgrade and feeds disconnected RCL6 child over distance 4", () => {
    const r = runClusterCase(findCase("term-1to1-d4"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.gclPerTick, 20, `expected >20 GCL/t via terminal send, got ${r.gclPerTick.toFixed(1)}`);
  });

  it("preserves SHIPPING_FUEL (1000) in the terminal when a sellable mineral order exists", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom("W0N0", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 14, y: 21 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 26, y: 26, energy: 20000 },
      { type: "terminal", x: 24, y: 26, energy: 1000, store: { H: 500 } }
    ]);
    sim.marketOrders = [
      { id: "bidH", type: "buy", resourceType: "H", price: 10, amount: 500, remainingAmount: 500, roomName: "W1N0" }
    ];
    sim.run(200);
    assert.equal(sim.errors.length, 0, "no bot errors");
    const term = Object.values<any>(sim.roomObjects).find(o => o && o.type === "terminal");
    assert.isAtLeast(term.store.energy || 0, 1000, "unload must not drain terminal below SHIPPING_FUEL");
  });
});

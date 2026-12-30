/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

const BOT = `
  import { runUnclaim } from "./defs/unclaim";

  export const loop = (): void => {
    const room = Game.rooms["W1N0"];
    const ctrl = room?.controller;
    if (!ctrl?.my) return;
    if (Memory.unclaimedAt === undefined) {
      if (runUnclaim(ctrl, "ctrl:W1N0")) {
        Memory.unclaimedAt = Game.time;
      }
    }
  };
`;

function compileInline(dir: string, name: string, contents: string): string {
  const out = path.join(dir, `${name}.js`);
  buildSync({
    stdin: { contents, resolveDir: "src/ops", loader: "ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out
  });
  return out;
}

function ctrlUser(sim: any, room: string): string | null {
  const ctrl = Object.values(sim.roomObjects).find((o: any) => o.type === "controller" && o.room === room) as any;
  return ctrl?.user ?? null;
}

function terminalOf(sim: any, room: string): any {
  return Object.values(sim.roomObjects).find((o: any) => o.type === "terminal" && o.room === room);
}

describe("ops salvage before unclaim (SALVAGE-BEFORE-UNCLAIM)", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-salvage-unclaim-"));
    botFile = compileInline(dir, "salvage-unclaim", BOT);
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("drains an RCL6 terminal mineral and energy into an owned partner terminal before unclaiming", () => {
    const sim = new FastSim({ botFile, gclLevel: 2, logConsole: false });
    const rooms = ["W1N0", "W1N1"];
    const sends: Array<{ tick: number; from: string; to: string; resourceType: string; amount: number; cost: number }> = [];
    sim.onTerminalSend = (ev: any) => sends.push(ev);

    sim.memoryData = { opsWorld: { "ctrl:W1N0": { id: "ctrl:W1N0", kind: "controller", room: "W1N0", owned: true } } };
    sim.addRoom(
      "W1N0",
      makeClusterTerrain("W1N0", rooms),
      makeOwnedRoomObjects("W1N0", {
        rcl: 6,
        spawns: 0,
        storage: false,
        terminal: true,
        terminalEnergy: 5000,
        terminalStore: { H: 1000 }
      })
    );
    sim.addRoom(
      "W1N1",
      makeClusterTerrain("W1N1", rooms),
      makeOwnedRoomObjects("W1N1", {
        rcl: 6,
        terminal: true,
        terminalEnergy: 1000
      })
    );

    let tUnclaimed: number | null = null;
    for (let t = 1; t <= 30; t++) {
      sim.tick();
      if (tUnclaimed === null && ctrlUser(sim, "W1N0") !== "bot") {
        tUnclaimed = t;
        break;
      }
    }

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.isNotNull(tUnclaimed, "W1N0 should be unclaimed once terminal is drained");
    assert.equal(sends.length, 2, "expected mineral send followed by energy send");
    assert.equal(sends[0].resourceType, "H");
    assert.equal(sends[0].from, "W1N0");
    assert.equal(sends[0].to, "W1N1");
    assert.equal(sends[0].amount, 1000);
    assert.equal(sends[1].resourceType, "energy");
    assert.equal(sends[1].from, "W1N0");
    assert.equal(sends[1].to, "W1N1");
    assert.isAbove(sends[1].amount, 4000);
    assert.isAbove(tUnclaimed!, sends[1].tick, "unclaim must happen strictly after the final terminal transfer");

    const partnerTerm = terminalOf(sim, "W1N1");
    const shedTerm = terminalOf(sim, "W1N0");
    assert.equal(partnerTerm.store.H, 1000, "partner receives all minerals");
    assert.equal(
      partnerTerm.store.energy,
      1000 + sends[1].amount,
      "partner receives drained energy"
    );
    assert.equal(shedTerm.store.H, 0, "source terminal mineral drained");
    assert.equal(shedTerm.store.energy, 5000 - sends[0].cost - sends[1].amount - sends[1].cost);
    assert.isBelow(shedTerm.store.energy, 100, "only dust below MIN_LOT remains");
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "partner remains owned");
    assert.isFalse(sim.memoryData.opsWorld["ctrl:W1N0"].owned, "opsWorld marks controller unowned");
  });

  it("unclaims immediately without draining when spawnless, storageless, and under an active player raid", () => {
    const sim = new FastSim({ botFile, gclLevel: 2, logConsole: false });
    const rooms = ["W1N0", "W1N1"];
    const sends: any[] = [];
    sim.onTerminalSend = (ev: any) => sends.push(ev);

    sim.memoryData = {
      opsWorld: { "ctrl:W1N0": { id: "ctrl:W1N0", kind: "controller", room: "W1N0", owned: true } },
      opsRooms: { W1N0: { raid: { until: 50, hits: 500, shots: 30, heal: 0, npc: false } } }
    };
    sim.addRoom(
      "W1N0",
      makeClusterTerrain("W1N0", rooms),
      makeOwnedRoomObjects("W1N0", {
        rcl: 6,
        spawns: 0,
        storage: false,
        terminal: true,
        terminalEnergy: 5000,
        terminalStore: { H: 1000 }
      })
    );
    sim.addRoom(
      "W1N1",
      makeClusterTerrain("W1N1", rooms),
      makeOwnedRoomObjects("W1N1", {
        rcl: 6,
        terminal: true,
        terminalEnergy: 1000
      })
    );

    sim.tick();

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.equal(sends.length, 0, "must skip salvage under active player raid");
    assert.isNull(ctrlUser(sim, "W1N0"), "W1N0 unclaimed on tick 1");
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "partner remains owned");
  });
});

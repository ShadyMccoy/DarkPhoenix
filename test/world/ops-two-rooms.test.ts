import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const TICKS = 1500;

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

describe("ops: one account owns two rooms (step 0 of WORLD_PLAN)", function () {
  this.timeout(120000);
  let botFile: string;
  let tempDir: string;

  before(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "ops-two-rooms-"));
    botFile = path.join(tempDir, "bot.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile,
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(tempDir);
  });

  const home = "W1N1";
  const second = "W2N1";

  /** Run the two-room world; return the sim and the bot's console lines. */
  function runTwoRooms(): { sim: any; lines: string[] } {
    const sim = new FastSim({ botFile, logConsole: true });
    sim.addRoom(home, terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 10, y: 10 },
      { type: "source", x: 40, y: 40 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ]);
    sim.addRoom(second, terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 10, y: 40 },
      { type: "spawn", name: "Spawn2", x: 25, y: 25, energy: 300 },
    ]);
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    try {
      sim.run(TICKS);
    } finally {
      console.log = realLog;
    }
    return { sim, lines };
  }

  it("runs a spawn and a controller in each owned room", () => {
    const { sim } = runTwoRooms();
    const objects = Object.values(sim.roomObjects).filter(Boolean) as any[];
    for (const room of [home, second]) {
      const controller = objects.find(o => o.room === room && o.type === "controller");
      const creeps = objects.filter(o => o.room === room && o.type === "creep");
      assert.isTrue(controller?.user !== null && controller?.user !== undefined, `${room} controller owned`);
      assert.isAbove(controller.progress, 0, `${room} controller gained progress`);
      assert.isAbove(creeps.length, 0, `${room} has creeps`);
    }
  });

  it("mines each source from one owned room only", () => {
    const { lines } = runTwoRooms();
    const minedBy = (room: string): Set<string> => {
      const ids = new Set<string>();
      for (const l of lines) {
        if (!l.includes("[RECON]") || !l.includes(` ${room} RCL`)) continue;
        const re = /mine:(src:[0-9a-f]+)/g;
        let m = re.exec(l);
        while (m) {
          ids.add(m[1]);
          m = re.exec(l);
        }
      }
      return ids;
    };
    const a = minedBy(home);
    const b = minedBy(second);
    assert.isAbove(a.size, 0, `${home} mines a source`);
    assert.isAbove(b.size, 0, `${second} mines a source`);
    assert.deepEqual([...a].filter(id => b.has(id)), [], "no source is mined by both rooms");
  });

  it("gives a remote source to the owned spawn with the cheapest walk", () => {
    const west = "W1N1";
    const remote = "W2N1";
    const east = "W3N1";
    const sim = new FastSim({ botFile, logConsole: true });
    sim.addRoom(west, terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 10, y: 10 },
      { type: "spawn", name: "SpawnW", x: 25, y: 25, energy: 300 },
    ]);
    sim.addRoom(remote, terrain, [{ type: "source", x: 5, y: 25 }]);
    sim.addRoom(east, terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 40, y: 40 },
      { type: "spawn", name: "SpawnE", x: 25, y: 25, energy: 300 },
    ]);
    const remoteSource = Object.values(sim.roomObjects).find((o: any) => o && o.room === remote && o.type === "source") as any;
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    try {
      sim.run(TICKS);
    } finally {
      console.log = realLog;
    }
    const id = `src:${remoteSource._id}`;
    const minedIn = (room: string): boolean =>
      lines.some(l => l.includes("[RECON]") && l.includes(` ${room} RCL`) && l.includes(`mine:${id}`));
    assert.isTrue(minedIn(east), "the cheaper-walk spawn mines the remote source");
    assert.isFalse(minedIn(west), "the room a corner-to-corner count would pick does not");
  });
});

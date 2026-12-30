import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const { FastSim } = require("../sim/fastSim");
const { Recorder, writeLibrary } = require("../sim/recorder");

const TERRAIN = Array.from({ length: 50 }, () => ".".repeat(50));
const BOT = `module.exports.loop = () => {
  const spawn = Game.spawns.Spawn1;
  if (!Game.creeps.mine1) spawn.spawnCreep(["work", "carry", "move"], "mine1", { memory: { job: "mine:a" } });
  const creep = Game.creeps.mine1;
  if (creep && !creep.spawning) creep.move(RIGHT);
  if (Game.time === 30) console.log("LOOP ERROR </script> boom");
  if (Game.time === 40) throw new Error("thrown");
  const t = spawn.room.terminal;
  if (Game.time === 20) t.send("energy", 500, "W1N0");
};`;

function world() {
  const sim = new FastSim({ botCode: BOT });
  const room = (extra: object[]) => [{ type: "controller", x: 40, y: 40, owned: true, level: 8 }, ...extra];
  sim.addRoom("W0N0", TERRAIN, room([
    { type: "spawn", name: "Spawn1", x: 20, y: 20, energy: 300 }, { type: "terminal", x: 30, y: 30, store: { energy: 5000 } }
  ]));
  sim.addRoom("W1N0", TERRAIN, room([{ type: "terminal", x: 30, y: 30, store: {} }]));
  return sim;
}

function record(every = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-test-"));
  const sim = world();
  const recorder = new Recorder(sim, { name: "one", dir, ticks: 60, every });
  while (!recorder.done) {
    sim.tick();
    recorder.afterTick();
  }
  const html = fs.readFileSync(recorder.file, "utf8");
  const start = html.indexOf("const D = ") + "const D = ".length;
  const data = JSON.parse(html.slice(start, html.indexOf(";\n", start)));
  const library = fs.readFileSync(writeLibrary(dir), "utf8");
  fs.rmdirSync(dir, { recursive: true });
  return { sim, data, library };
}

const stateAt = (data: any, frame: number) => {
  const rows = new Map<number, number[]>();
  for (const [changed, gone] of data.frames.slice(0, frame + 1)) {
    for (const row of changed) rows.set(row[0], row);
    for (const id of gone) rows.delete(id);
  }
  return rows;
};

describe("sim recorder", () => {
  it("ends on the state the sim ended on, and leaves the sim as it would have been", () => {
    const { sim, data } = record();
    const control = world();
    control.run(60);
    const spots = (s: any) => Object.values(s.roomObjects).filter(Boolean).map((o: any) => `${o.type} ${o.room} ${o.x},${o.y}`).sort();
    expect(spots(sim)).to.deep.equal(spots(control));
    const drawn = [...stateAt(data, 60).values()].map(r => `${data.meta[r[0]][0]} ${data.roomNames[r[1]]} ${r[2]},${r[3]}`).sort();
    expect(drawn).to.deep.equal(spots(sim));
  });

  it("marks crashes the bot caught as well as those it threw, at their tick", () => {
    const { data } = record();
    const errors = data.events.filter((e: any) => e.kind === "error");
    expect(errors.map((e: any) => e.i)).to.deep.equal([30, 40]);
    expect(errors[0].text).to.contain("</script> boom");
  });

  it("shows a terminal send on the frame its energy lands, in a time lapse too", () => {
    for (const every of [1, 7]) {
      const { data } = record(every);
      expect(data.sends).to.have.length(1);
      const { i, from, to, n } = data.sends[0];
      expect([i, from, to, n]).to.deep.equal([Math.ceil(20 / every), "W0N0", "W1N0", 500]);
      const landed = (f: number) => [...stateAt(data, f).values()].filter(r => data.meta[r[0]][0] === "terminal" && data.roomNames[r[1]] === "W1N0")[0][4];
      expect([landed(i - 1), landed(i)]).to.deep.equal([0, 500]);
    }
  });

  it("lists the replay in the library", () => {
    expect(record().library).to.contain('"name":"one"');
  });
});

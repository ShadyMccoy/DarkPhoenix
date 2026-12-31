/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { BORDERED_TERRAIN } from "../sim/opsWorld";

const { FastSim } = require("../sim/fastSim");
const { add3x3 } = require("../sim/world3x3");
const { add3x3v2, GRID } = require("../sim/world3x3v2");
const { add5x5 } = require("../sim/world5x5");
const { addGrid } = require("../sim/gridWorld");
const { seatController, openAround, MOST_OPEN } = require("../sim/controllerRock");

const REAL = path.resolve(__dirname, "../fixtures/real-rooms");
const walls = (rows: string[]) => (x: number, y: number): boolean => rows[y][x] === "#";
const rowsOf = (sim: any, room: string): string[] =>
  Array.from({ length: 50 }, (_, y) =>
    [...sim.terrainStrings[room].slice(y * 50, y * 50 + 50)].map(c => (c === "1" ? "#" : c === "2" ? "~" : ".")).join("")
  );

function assertSeated(rows: string[], at: { x: number; y: number }, name: string): void {
  assert.isTrue(walls(rows)(at.x, at.y), `${name}: the controller stands in the open`);
  const open = openAround(walls(rows), at);
  assert.isTrue(open >= 1 && open <= MOST_OPEN, `${name}: ${open} open tiles beside the controller`);
}

/** How many tiles you can walk to from `from`. */
function reach(rows: string[], from: { x: number; y: number }): number {
  const seen = new Set([from.y * 50 + from.x]);
  const queue = [from];
  while (queue.length) {
    const { x, y } = queue.pop()!;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const t = { x: x + dx, y: y + dy };
        const i = t.y * 50 + t.x;
        if (t.x < 0 || t.y < 0 || t.x > 49 || t.y > 49 || seen.has(i) || rows[t.y][t.x] === "#") continue;
        seen.add(i);
        queue.push(t);
      }
    }
  }
  return seen.size;
}

describe("controllers sit in rock, as in real rooms", () => {
  it("every captured real room has it so, and is left as it is", () => {
    let seen = 0;
    for (const file of fs.readdirSync(REAL).filter(f => f.endsWith(".json"))) {
      const { terrain, objects } = JSON.parse(fs.readFileSync(path.join(REAL, file), "utf8"));
      const controller = objects.find((o: any) => o.type === "controller");
      if (!controller) continue;
      seen++;
      assertSeated(terrain, controller, file);
      assert.deepEqual(seatController(terrain, objects), terrain, file);
    }
    assert.isAbove(seen, 30);
  });

  const worlds: Record<string, (sim: any) => void> = {
    "3x3": sim => add3x3(sim),
    "3x3-v2": sim => add3x3v2(sim),
    "race grid": sim => add3x3v2(sim, { home: "W1N2", claimed: GRID, settled: GRID }),
    "5x5": sim => add5x5(sim),
    "open grid": sim => addGrid(sim, 3, 3),
    "one bordered room": sim =>
      sim.addRoom("W0N0", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10 },
        { type: "source", x: 40, y: 25 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25 }
      ])
  };
  for (const [name, add] of Object.entries(worlds)) {
    it(`the ${name} world`, () => {
      const sim = new FastSim({ botCode: "module.exports.loop = () => {};", logConsole: false });
      add(sim);
      const all = Object.values(sim.roomObjects) as any[];
      for (const c of all.filter(o => o.type === "controller")) assertSeated(rowsOf(sim, c.room), c, `${name} ${c.room}`);
      for (const o of all.filter(o => o.type === "spawn")) assert.isFalse(walls(rowsOf(sim, o.room))(o.x, o.y));
    });
  }

  for (const file of ["3x3v2-rcl7-ss.json", "3x3-t20000.json", "race/2x2/stage-44.97.json", "race/grid/start.json"]) {
    it(`the saved world ${file}, with nothing buried`, () => {
      const sim = FastSim.loadSnapshot(path.resolve(__dirname, "../fixtures", file), {
        botCode: "module.exports.loop = () => {};",
        logConsole: false
      });
      for (const o of Object.values(sim.roomObjects) as any[]) {
        if (o.type === "controller") assertSeated(rowsOf(sim, o.room), o, `${file} ${o.room}`);
        else if (o.type !== "source" && o.type !== "mineral" && o.type !== "extractor") {
          assert.isFalse(walls(rowsOf(sim, o.room))(o.x, o.y), `${o.type} at ${o.room} ${o.x},${o.y} is in a wall`);
        }
      }
    });
  }

  const at = { type: "controller", x: 25, y: 10 };
  const spawn = { type: "spawn", x: 25, y: 25 };
  const open = (rows: string[], range: number): number => {
    let n = 0;
    for (let y = at.y - range; y <= at.y + range; y++) for (let x = at.x - range; x <= at.x + range; x++) if (rows[y][x] !== "#") n++;
    return n;
  };

  it("leaves about as much room as the median real room, on the spawn's side", () => {
    const rows = seatController(BORDERED_TERRAIN, [at, spawn]);
    assert.deepEqual([open(rows, 1), open(rows, 2), open(rows, 3)], [3, 13, 29]);
    assert.equal(rows[11].slice(24, 27), "...");
  });

  it("buries nothing that stands beside the controller", () => {
    const things = [[24, 9], [26, 9], [24, 11], [26, 11], [25, 8]].map(([x, y]) => ({ type: "container", x, y }));
    const rows = seatController(BORDERED_TERRAIN, [at, spawn, ...things]);
    for (const { x, y } of things) assert.equal(rows[y][x], ".", `${x},${y}`);
    assert.equal(rows[at.y][at.x], "#");
  });

  it("does not shut a passage that runs by the controller", () => {
    const narrow = BORDERED_TERRAIN.map((row, y) => (y >= 8 && y <= 12 ? row : y === 0 || y === 49 ? row : `#...${"#".repeat(42)}...#`));
    const rows = seatController(narrow, [at]);
    const from = { x: 2, y: 25 };
    const lost = narrow.join("").split("#").length - rows.join("").split("#").length;
    assert.equal(reach(rows, from), reach(narrow, from) + lost);
  });

  it("changes nothing the second time", () => {
    const once = seatController(BORDERED_TERRAIN, [at, spawn]);
    assert.deepEqual(seatController(once, [at, spawn]), once);
  });
});

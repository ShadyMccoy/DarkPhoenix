/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const TICKS = 1200;
const RAWS = ["H", "O", "Z", "K", "U", "L"];
/** A plain tile takes our heaviest upgrader this long: one MOVE for up to ten parts that tire it. */
const TILE = 10;
const MINER = [...Array(5).fill("work"), "carry", "move"];
const CARRIER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const UPGRADER = [...Array(9).fill("work"), "carry", "move"];

type XY = [number, number];
interface Layout {
  name: string;
  labs: XY[];
  terminal: XY;
  walls?: XY[];
}

const LABS: XY[] = [
  [13, 13],
  [14, 14],
  [12, 13]
];
const ROCK: XY[] = [
  [11, 12],
  [12, 12],
  [13, 12],
  [14, 12],
  [15, 12],
  [11, 13],
  [14, 13],
  [15, 13],
  [15, 14],
  [15, 15],
  [11, 14]
];
const LAYOUTS: Layout[] = [
  { name: "as it stood in W0N1 of the 2x2, 30 December", labs: LABS, terminal: [14, 15] },
  {
    name: "as it stood in W1N0 of the 2x2, 30 December",
    labs: [
      [14, 13],
      [15, 14],
      [13, 13]
    ],
    terminal: [13, 15]
  },
  { name: "one free tile beside the labs", labs: LABS, terminal: [14, 15], walls: ROCK },
  { name: "nothing but the tender's tiles beside the labs", labs: LABS, terminal: [14, 15], walls: [...ROCK, [13, 15]] }
];

interface Opts {
  /** The room starts staffed, two unboosted upgraders included; the bot hires the tender. */
  crew: boolean;
  bank: number;
}

function world(botFile: string, { labs, terminal, walls = [] }: Layout, { crew: staffed, bank }: Opts): any {
  const rock = new Set(walls.map(([x, y]) => `${x},${y}`));
  const terrain = BORDERED_TERRAIN.map((row, y) => [...row].map((t, x) => (rock.has(`${x},${y}`) ? "#" : t)).join(""));
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, terrain, [
    { _id: "ctrl", type: "controller", x: 25, y: 12, owned: true, level: 6, progress: 0 },
    { _id: "east", type: "source", x: 40, y: 25 },
    { _id: "west", type: "source", x: 10, y: 35 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bank },
    { _id: "desk", type: "terminal", x: terminal[0], y: terminal[1], store: { energy: 20000 } },
    ...labs.map(([x, y], i) => ({ _id: `lab${i}`, type: "lab", x, y, store: { energy: 2000 } })),
    ...extensions(40, { energy: 50, level: 6 })
  ]);
  if (staffed) {
    const crew = {
      mine1: { job: "mine:src:east", body: MINER, x: 39, y: 25 },
      mine2: { job: "mine:src:west", body: MINER, x: 11, y: 34 },
      haul1: { job: "haul:src:east->spawn:W0N0", body: CARRIER, x: 37, y: 25 },
      haul2: { job: "haul:src:west->spawn:W0N0", body: CARRIER, x: 13, y: 33 },
      fill: { job: "fill:spawn:W0N0", body: CARRIER, x: 26, y: 23 },
      up1: { job: "upgrade:ctrl:ctrl", body: UPGRADER, x: 18, y: 17 },
      up2: { job: "upgrade:ctrl:ctrl", body: UPGRADER, x: 24, y: 22 }
    };
    sim.addRoomObjects(
      ROOM,
      Object.entries(crew).map(([name, { body, x, y }]) => ({ type: "creep", name, body, x, y, energy: 0 }))
    );
    sim.memoryData.creeps = Object.fromEntries(
      Object.entries(crew).map(([name, { job }]) => [name, { job, opRoom: ROOM, spawnedAt: 1, arrived: true }])
    );
  }
  return sim;
}

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job).split(":")[0];
const boosted = (c: any): boolean => c.body.some((p: any) => p.boost);
const besideLab = (sim: any, c: any): boolean =>
  objects(sim).some(l => l.type === "lab" && Math.max(Math.abs(l.x - c.x), Math.abs(l.y - c.y)) <= 1);

interface Watch {
  /** Ticks beside a lab, before and after the boost. */
  waited: number;
  /** Of those before it, the ticks with no tender alive. */
  unserved: number;
  lingered: number;
  upgraded: number;
  boosted: boolean;
}

/** Terminal kept full of raws and boost, so the labs react and the tender keeps stepping between its tiles. */
function watch(sim: any, ticks: number): { upgraders: Watch[]; steps: number } {
  const seen = new Map<string, Watch>();
  let steps = 0;
  let at = "";
  runFor(sim, ticks, () => {
    const { store } = sim.roomObjects.desk;
    const tended = objects(sim).some(c => c.type === "creep" && !c.spawning && jobOf(sim, c) === "react");
    for (const good of [...RAWS, "GH"]) store[good] = Math.max(store[good] || 0, 1500);
    for (const c of objects(sim)) {
      if (c.type !== "creep" || c.spawning) continue;
      const job = jobOf(sim, c);
      if (job === "react" && `${c.x},${c.y}` !== at) [steps, at] = [steps + 1, `${c.x},${c.y}`];
      if (job !== "upgrade") continue;
      const was = seen.get(c.name) ?? { waited: 0, unserved: 0, lingered: 0, upgraded: 0, boosted: false };
      was.boosted = was.boosted || boosted(c);
      if (c.actionLog?.upgradeController) was.upgraded++;
      if (besideLab(sim, c)) {
        was[was.boosted ? "lingered" : "waited"]++;
        if (!was.boosted && !tended) was.unserved++;
      }
      seen.set(c.name, was);
    }
  });
  return { upgraders: [...seen.values()], steps };
}

describe("ops: the labs do not hold up the upgraders", function () {
  this.timeout(120000);
  const bot = opsBot("ops-lab-jam");

  it("nobody waits at the labs for a tender that is not there", () => {
    const sim = world(bot.file, LAYOUTS[0], { crew: false, bank: 200000 });
    const { upgraders } = watch(sim, 700);
    assert.deepEqual(sim.errors.slice(0, 1), []);
    assert.isAbove(upgraders.length, 1, "too few upgraders to crowd the labs");
    assert.isAtMost(Math.max(...upgraders.map(u => u.unserved)), TILE, "stood waiting beside a lab with no tender");
    assert.isAbove(sim.roomObjects.ctrl.progress, 0, "nobody upgraded");
  });

  for (const layout of LAYOUTS) {
    it(`a boosted upgrader walks out, ${layout.name}`, () => {
      const sim = world(bot.file, layout, { crew: true, bank: 60000 });
      const { upgraders, steps } = watch(sim, TICKS);
      assert.deepEqual(sim.errors.slice(0, 1), []);
      assert.isAbove(steps, 5, "the tender hardly moved, so nothing was in anyone's way");
      const [first, second, ...rest] = upgraders;
      const old = [first, second];
      assert.isTrue(
        old.every(u => u.boosted),
        "somebody was never boosted"
      );
      const longest = (key: "waited" | "lingered"): number => Math.max(...[...old, ...rest].map(u => u[key]));
      assert.isAtMost(longest("waited"), 8 * TILE, "stood waiting beside the labs");
      assert.isAtMost(longest("lingered"), 4 * TILE, "still beside the labs long after the boost");
      assert.isAbove(
        Math.min(...old.map(u => u.upgraded)),
        TICKS / 3,
        "the way to the labs and back cost more than it gave"
      );
    });
  }
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W1N0";
const POST_A = { x: 28, y: 29 };
const POST_B = { x: 29, y: 29 };
const LABS: [number, number][] = [
  [28, 28],
  [28, 30],
  [29, 30],
  [30, 28],
  [30, 29],
  [30, 30]
];

describe("gym: tower/site placement protects existing lab tender posts (SITES-PROTECT-LAB-POSTS)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-sites-protect-lab-posts");

  it("never places a missing tower or site on W1N0 lab posts and keeps labNode/react alive", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 20, y: 12, owned: true, level: 7, progress: 0 },
      { type: "source", x: 10, y: 25 },
      { type: "container", x: 11, y: 25, store: { energy: 0 } },
      { type: "source", x: 40, y: 25 },
      { type: "container", x: 39, y: 25, store: { energy: 0 } },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "Spawn2", x: 24, y: 24, energy: 300 },
      { type: "storage", x: 26, y: 25, energy: 100000 },
      { type: "terminal", x: 29, y: 28, store: { energy: 20000, G: 2000, H: 2000 } },
      ...LABS.map(([x, y]) => ({ type: "lab", x, y })),
      ...extensions(50, { energy: 50, level: 7 })
    ]);

    let builtTower = false;
    let sawPostCollision = false;
    let lostLabNode = false;

    runFor(sim, 1000, tick => {
      const roomObjs = objects(sim).filter((o: any) => o.room === ROOM);
      const onPost = roomObjs.some(
        (o: any) =>
          (o.type === "constructionSite" ||
            (o.structureType || o.type) === "tower" ||
            (o.structureType || o.type) === "extension" ||
            (o.structureType || o.type) === "spawn") &&
          ((o.x === POST_A.x && o.y === POST_A.y) || (o.x === POST_B.x && o.y === POST_B.y))
      );
      if (onPost) sawPostCollision = true;
      if (roomObjs.filter((o: any) => o.type === "tower").length >= 1) builtTower = true;
      if (tick >= 100) {
        const reactOp = (plan(sim, ROOM)?.ops ?? []).find((o: any) => o.kind === "react");
        if (!reactOp) lostLabNode = true;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isFalse(sawPostCollision, "must never place a structure or construction site on lab tender posts");
    assert.isTrue(builtTower, "missing tower should be built on an alternate free tile");
    assert.isFalse(lostLabNode, "react op must stay alive while missing tower is built");
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { minerBody } from "../../src/sizing";
import { LONG_HAUL_HOME, LONG_HAUL_WALKS, addLongHaul } from "../sim/longHaulWorld";
import { objects, opsBot, plan } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const BUDGET = 550;

describe("ops long haul map", function () {
  this.timeout(60000);
  const bot = opsBot("ops-long-haul");

  let sim: any;
  let mines: { room: string; op: any }[];
  before(() => {
    sim = new FastSim({ botFile: bot.file, logConsole: false });
    addLongHaul(sim);
    for (const o of objects(sim)) if (o.type === "extension") o.store.energy = 50;
    sim.tick();
    const rooms = new Map(objects(sim).map(o => [`src:${o._id as string}`, o.room as string]));
    mines = plan(sim, LONG_HAUL_HOME)
      .ops.filter((o: any) => o.kind === "mine")
      .map((op: any) => ({ room: rooms.get(op.inputs.sourceNodeId)!, op }));
  });

  it("the bot plans the sources up to 125 tiles away, at the walks and rates it measured on shard0, and not the two at 189", () => {
    const walks: Record<string, number[]> = {};
    for (const { room, op } of mines) {
      walks[room] = [...(walks[room] ?? []), op.inputs.crew.walk].sort((a, b) => a - b);
      assert.equal(op.inputs.sourceRate, room === LONG_HAUL_HOME ? 10 : 5, room);
    }
    assert.deepEqual(walks, LONG_HAUL_WALKS);
    assert.deepEqual(sim.errors, []);
  });

  for (const [room, walks] of Object.entries(LONG_HAUL_WALKS)) {
    for (const walk of walks) {
      it(`${room}, ${walk} tiles: the miner is sized for what the source gives, not for a reserved one`, () => {
        const mine = mines.find(m => m.room === room && m.op.inputs.crew.walk === walk);
        assert.isOk(mine, "not planned");
        assert.deepEqual(mine!.op.inputs.crew.body, minerBody(BUDGET, mine!.op.inputs.sourceRate, walk) as any);
      });
    }
  }
});

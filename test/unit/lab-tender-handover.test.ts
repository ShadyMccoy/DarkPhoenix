/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planLabs } from "../../src/ops/labs";
import { runTending } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

describe("lab tender handover", () => {
  const { Game: before } = global as any;
  beforeEach(() => ((global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }));
  afterEach(() => ((global as any).Game = before));

  const terminal = { id: "terminal", x: 10, y: 10, store: {} };
  const posts = [
    { x: 11, y: 10 },
    { x: 12, y: 10 }
  ];
  const old = { id: "old", x: 12, y: 10, ttl: 5, capacity: 800, store: { O: 200 } };
  const relief = { id: "relief", x: 11, y: 10, ttl: 1400, capacity: 800, store: {} };

  it("the cargo goes to the relief itself, not to a terminal out of reach", () => {
    const given: any[] = [];
    const creepOf = (t: typeof relief | typeof old): any => ({
      id: t.id,
      memory: {},
      pos: { x: t.x, y: t.y },
      transfer: (...order: any[]) => given.push(order)
    });
    const crew = [creepOf(old), creepOf(relief)];
    const labPlan = planLabs({ labs: [], terminal, tenders: [old, relief] as any, posts }, null, null);
    runTending({ id: "lab:1", labs: [], terminal: { id: "terminal" }, posts, labPlan } as any, crew[0], crew);
    assert.deepEqual(given, [[crew[1], "O", 200]]);
  });
});

import { assert } from "chai";
import { describe as tell } from "../sim/horizon";
import { Node, propose } from "../sim/horizonNodes";
import { orderSearch } from "../sim/horizonOrder";

const controller = (id: string, x: number): Node => ({ id, x, y: 25, kind: "controller", level: 6, terminal: true });
const source = (id: string, x: number, y: number, minedBy?: string): Node => ({
  id,
  x,
  y,
  kind: "source",
  minedBy,
  reservedAt: minedBy ? undefined : `c-${id}`
});

const nodes: Node[] = [
  controller("A", 25),
  controller("B", 75),
  source("a1", 10, 20, "A"),
  source("a2", 40, 35, "A"),
  source("b1", 60, 20, "B"),
  source("b2", 90, 35, "B"),
  source("r1", 25, 80),
  source("r2", 15, 90),
  source("r3", 75, 80),
  source("r4", 85, 90),
  source("r5", 50, 100),
  source("r6", 130, 30),
  ...[7, 8, 9, 10, 11, 12, 13, 14].map(i => source(`r${i}`, 10 * i - 60, 120))
];

const taken = (ids: string[]): string[] => ids.filter(id => /^r\d+@/.test(id)).map(id => id.split("@")[0]);

describe("horizon spike: nodes propose their own ops", function () {
  this.timeout(60000);
  const problem = propose(nodes, 200000);
  const plan = orderSearch(problem);
  const finished = plan.steps.reduce<string[]>((all, s) => all.concat(s.finished), []);

  it("offers a source to every controller in reach, priced by its distance", () => {
    const offers = problem.ops.filter(o => o.takes === "r6");
    assert.lengthOf(offers, 2);
    const [far, near] = offers;
    assert.isAbove(near.gain, far.gain);
    assert.isBelow(near.parts as number, far.parts as number);
  });

  it("never lets two controllers hold one node", () => {
    const held = taken(finished);
    assert.equal(new Set(held).size, held.length);
  });

  it("needs no price on a level: reaching one makes room for more nodes", () => {
    for (const op of problem.ops.filter(o => o.grants === "level")) assert.equal(op.gain, 0);
    console.log(tell(plan));
    const firstLevel = finished.findIndex(id => id.startsWith("rcl7@"));
    assert.isAtLeast(firstLevel, 0, "a level was worth reaching");
    assert.isAbove(taken(finished.slice(firstLevel)).length, 0, "more nodes taken after it");
  });
});

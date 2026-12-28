import { assert } from "chai";
import { plan } from "../sim/imagine";

const sources = [10, 20];
const remotes = Array.from({ length: 14 }, (_, i) => 45 + 5 * i);
const at = (rcl: number) => plan({ rcl, sources, remotes });

describe("imagined rooms: what the planner says about rooms that do not exist", () => {
  it("earns more at level 7, where the second spawn mines what one could not", () => {
    assert.isAbove(at(7).net, at(6).net + 10);
  });

  it("never earns less at a higher level", () => {
    const nets = [4, 5, 6, 7, 8].map(rcl => at(rcl).net);
    for (let i = 1; i < nets.length; i++) assert.isAtLeast(nets[i], nets[i - 1] - 0.5, nets.join(" "));
  });

  it("upgrades more with energy in the bank", () => {
    assert.isAbove(plan({ rcl: 6, bank: 100000 }).expectedCpEt, 2 * plan({ rcl: 6 }).expectedCpEt);
  });

  const send = (mine: { rcl: number; bank: number }, theirs: { rcl: number; bank?: number; walk?: number }): number =>
    plan({ ...mine, neighbour: { walk: 60, ...theirs } }).sent;
  const full = { rcl: 8, bank: 500000 };

  it("sends stored energy to a neighbour that is short of it, not too far", () => {
    assert.isAbove(send(full, { rcl: 6 }), 100);
    assert.equal(send(full, { rcl: 6, walk: 300 }), 0);
  });

  it("goes by what each room has and can use, not by which level is higher", () => {
    assert.isAbove(send({ rcl: 7, bank: 100000 }, { rcl: 7 }), 0, "an equal");
    assert.isAbove(send({ rcl: 7, bank: 100000 }, { rcl: 8 }), 0, "a maxed room with nothing stored");
    assert.equal(send(full, { rcl: 8, bank: 100000 }), 0, "a maxed room with all it can burn");
  });
});

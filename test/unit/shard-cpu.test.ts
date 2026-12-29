import { assert } from "chai";
import { shareCpu } from "../../src/ops/shards";

describe("ops shard cpu", () => {
  const total = (limits: Record<string, number>): number => Object.values(limits).reduce((a, b) => a + b, 0);

  it("goes to the shards in proportion to their rooms, and the sum stays as it was", () => {
    assert.deepEqual(shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 6 }), { shard0: 225, shard1: 75 });
    const thirds = shareCpu({ shard0: 260, shard1: 20, shard2: 20 }, { shard0: 7, shard1: 7, shard2: 7 });
    assert.deepEqual(thirds, { shard0: 100, shard1: 100, shard2: 100 });
    const odd = shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 5 });
    assert.equal(total(odd!), 300);
    assert.isTrue(Object.values(odd!).every(Number.isInteger));
  });

  it("a shard with a room has 20 at least, taken from the others", () => {
    assert.deepEqual(shareCpu({ shard0: 295, shard1: 5 }, { shard0: 30, shard1: 1 }), { shard0: 280, shard1: 20 });
  });

  it("stays as it is while every shard has three quarters of its share: a change is good for twelve hours", () => {
    assert.isNull(shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 1 }));
    assert.isNull(shareCpu({ shard0: 240, shard1: 60 }, { shard0: 18, shard1: 6 }));
    assert.isNull(shareCpu({ shard0: 225, shard1: 75 }, { shard0: 18, shard1: 6 }));
  });

  it("a shard without rooms keeps what it was given, and one without CPU gets none", () => {
    const limits = { shard0: 250, shard1: 20, shard2: 30, shardX: 0 };
    assert.deepEqual(shareCpu(limits, { shard0: 10, shard1: 5, shard2: 0, shardX: 0 }), {
      shard0: 180,
      shard1: 90,
      shard2: 30,
      shardX: 0
    });
  });

  it("with rooms on one shard only there is nothing to share", () => {
    assert.isNull(shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 0 }));
    assert.isNull(shareCpu({ shard0: 300 }, { shard0: 18 }));
  });
});

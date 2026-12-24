import { assert } from "chai";
import { planSacs, Sac, SacInput, Tile } from "../../src/ops/sacs";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const fixtures = ["W12N42", "W1N6", "W13N8", "W21N9"].map(n => require(`../fixtures/real-rooms/shard3-${n}.json`));
const SPAWNS: Record<string, Tile> = {
  W12N42: { x: 26, y: 22 },
  W1N6: { x: 28, y: 30 },
  W13N8: { x: 38, y: 18 },
  W21N9: { x: 19, y: 12 }
};

const cheb = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (t: Tile) => t.x * 50 + t.y;

function terrainOf(rows: string[]) {
  return {
    get: (x: number, y: number) => {
      const c = rows[y][x];
      return c === "#" || c === "1" || c === "3" ? 1 : c === "~" || c === "2" ? 2 : 0;
    }
  };
}

const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

function openInput(): SacInput {
  return {
    terrain: terrainOf(OPEN),
    spawn: { x: 25, y: 25 },
    bank: { x: 25, y: 27 },
    controller: { x: 25, y: 10 },
    sources: [{ x: 10, y: 25 }, { x: 40, y: 25 }],
    obstacles: [],
    taken: [],
    count: 60
  };
}

function fixtureInput(fix: any): SacInput {
  const spawn = SPAWNS[fix.room];
  const ctrl = fix.objects.find((o: any) => o.type === "controller");
  const terrain = terrainOf(fix.terrain);
  const bank = [
    { x: spawn.x, y: spawn.y + 2 },
    { x: spawn.x + 2, y: spawn.y },
    { x: spawn.x, y: spawn.y - 2 },
    { x: spawn.x - 2, y: spawn.y }
  ].find(t => terrain.get(t.x, t.y) !== 1)!;
  return {
    terrain,
    spawn,
    bank,
    controller: ctrl,
    sources: fix.objects.filter((o: any) => o.type === "source"),
    obstacles: [],
    taken: [],
    count: 60
  };
}

function reachable(input: SacInput, walls: Set<number>): Set<number> {
  const seen = new Set<number>([key(input.bank)]);
  const queue = [input.bank];
  for (let i = 0; i < queue.length; i++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const n = { x: queue[i].x + dx, y: queue[i].y + dy };
        if (n.x < 0 || n.x > 49 || n.y < 0 || n.y > 49) continue;
        if (seen.has(key(n)) || walls.has(key(n)) || input.terrain.get(n.x, n.y) === 1) continue;
        seen.add(key(n));
        queue.push(n);
      }
    }
  }
  return seen;
}

function checkSacs(input: SacInput, sacs: Sac[]): void {
  const exts = sacs.reduce<Tile[]>((all, s) => all.concat(s.extensions), []);
  const extKeys = new Set(exts.map(key));
  assert.equal(extKeys.size, exts.length, "no extension claimed twice");
  assert.isAtLeast(exts.length, input.count);

  for (const sac of sacs) {
    const spine = sac.path.slice(sac.mouth);
    for (let i = 1; i < sac.path.length; i++) assert.equal(cheb(sac.path[i - 1], sac.path[i]), 1, "path is contiguous");
    assert.equal(cheb(sac.path[0], input.bank), 1, "path starts beside the bank");
    const step = spine.length > 1 ? [spine[1].x - spine[0].x, spine[1].y - spine[0].y] : [1, 1];
    assert.equal(Math.abs(step[0] * step[1]), 1, "the spine is diagonal");
    for (let i = 1; i < spine.length; i++) {
      assert.deepEqual([spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y], step, "the spine is straight");
    }
    for (const t of sac.path) {
      assert.isFalse(extKeys.has(key(t)), "no extension stands on a path");
      assert.notEqual(input.terrain.get(t.x, t.y), 1);
    }
    for (const e of sac.extensions) {
      assert.isTrue(spine.some(t => cheb(t, e) === 1), `extension ${e.x},${e.y} opens onto its spine`);
      assert.notEqual(input.terrain.get(e.x, e.y), 1);
    }
  }

  for (const e of exts) {
    assert.isAbove(cheb(e, input.bank), 2, "the teller's ground stays clear");
    assert.isAbove(cheb(e, input.spawn), 1, "the spawn keeps its ring");
    assert.isAbove(cheb(e, input.controller), 3, "upgraders keep their ground");
    for (const s of input.sources) assert.isAbove(cheb(e, s), 2, "miners keep their ground");
  }

  const open = reachable(input, extKeys);
  const bare = reachable(input, new Set());
  for (const target of [input.controller, ...input.sources]) {
    const beside = (set: Set<number>) =>
      [-1, 0, 1].some(dx => [-1, 0, 1].some(dy => set.has(key({ x: target.x + dx, y: target.y + dy }))));
    assert.equal(beside(open), beside(bare), "extensions never cut a route off");
  }
}

describe("ops sacs — diagonal extension layout", () => {
  it("an open room: diagonal spines, extensions on every open side, the first sac by the bank", () => {
    const input = openInput();
    const sacs = planSacs(input);
    checkSacs(input, sacs);
    assert.isAtLeast(sacs.length, 2, "60 extensions take more than one sac");
    assert.isAtLeast(sacs[0].extensions.length, 16, "a sac holds many extensions per tile walked");
    assert.isAtMost(sacs[0].mouth, 6, "the first mouth is near the bank");
  });

  it("extensions are listed from the mouth outward, so early ones are the near ones", () => {
    const sac = planSacs(openInput())[0];
    const spine = sac.path.slice(sac.mouth);
    const depth = sac.extensions.map(e => spine.findIndex(t => cheb(t, e) === 1));
    assert.deepEqual(depth, [...depth].sort((a, b) => a - b));
  });

  for (const fix of fixtures) {
    it(`real terrain ${fix.room}: walls and swamps still give a working layout`, () => {
      const input = fixtureInput(fix);
      checkSacs(input, planSacs(input));
    });
  }
});

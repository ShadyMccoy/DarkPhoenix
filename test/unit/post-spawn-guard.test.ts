import { assert } from "chai";
import { chooseSpawn, maxWalkTo } from "../../src/ops/planner";

const spawn = (name: string, x: number, y: number): StructureSpawn => ({ name, pos: { x, y } } as StructureSpawn);

describe("post-spawn guard", () => {
  const spawn1 = spawn("Spawn1", 25, 25);
  const spawn2 = spawn("Spawn2", 23, 22);
  const spawn3 = spawn("Spawn3", 25, 21);
  const tellerPost = { x: 24, y: 24 };
  const sourcePost = { x: 26, y: 26 };

  it("picks Spawn2 over closer post-adjacent Spawn1 for a mobile job when both are idle", () => {
    const walks = {
      Spawn1: { "site:1": 2 },
      Spawn2: { "site:1": 6 }
    };
    const chosen = chooseSpawn([spawn1, spawn2], { at: "site:1" }, walks, [tellerPost]);
    assert.equal(chosen.name, "Spawn2");
  });

  it("avoids spawns adjacent to home source post tiles when a non-post spawn is idle", () => {
    const walks = {
      Spawn1: { "site:1": 1 },
      Spawn3: { "site:1": 5 }
    };
    const chosen = chooseSpawn([spawn1, spawn3], { at: "site:1" }, walks, [sourcePost]);
    assert.equal(chosen.name, "Spawn3");
  });

  it("picks the nearest non-post spawn among multiple idle non-post spawns", () => {
    const walks = {
      Spawn1: { "site:1": 1 },
      Spawn2: { "site:1": 7 },
      Spawn3: { "site:1": 4 }
    };
    const chosen = chooseSpawn([spawn1, spawn2, spawn3], { at: "site:1" }, walks, [tellerPost]);
    assert.equal(chosen.name, "Spawn3");
  });

  it("falls back to the post-adjacent spawn when all non-post spawns are busy", () => {
    const walks = {
      Spawn1: { "site:1": 2 }
    };
    const chosen = chooseSpawn([spawn1], { at: "site:1" }, walks, [tellerPost]);
    assert.equal(chosen.name, "Spawn1");
  });

  it("keeps post-adjacent spawn eligible when the order itself has posts", () => {
    const walks = {
      Spawn1: { "spawn:W1N0": 0 },
      Spawn2: { "spawn:W1N0": 4 }
    };
    const chosen = chooseSpawn([spawn1, spawn2], { at: "spawn:W1N0", posts: [tellerPost] }, walks, [tellerPost]);
    assert.equal(chosen.name, "Spawn1");
  });

  it("falls back to nearest spawn when every idle spawn is adjacent to a post", () => {
    const adjacent2 = spawn("Spawn2", 23, 24);
    const walks = {
      Spawn1: { "site:1": 3 },
      Spawn2: { "site:1": 1 }
    };
    const chosen = chooseSpawn([spawn1, adjacent2], { at: "site:1" }, walks, [tellerPost]);
    assert.equal(chosen.name, "Spawn2");
  });

  it("maxWalkTo returns worst-case finite spawn walk and falls back to edge distance", () => {
    const graph: any = {
      spawnNode: {
        id: "spawn:W1N0",
        walks: {
          Spawn1: { "ctrl:W1N0": 14 },
          Spawn2: { "ctrl:W1N0": 11 },
          Spawn3: { "ctrl:W1N0": 10 }
        }
      },
      nodes: {}
    };
    assert.equal(maxWalkTo(graph, "ctrl:W1N0"), 14);

    const fallback: any = {
      spawnNode: { id: "spawn:W1N0", walks: {} },
      nodes: { "spawn:W1N0": { edges: { "ctrl:W1N0": { steps: 12 } } } }
    };
    assert.equal(maxWalkTo(fallback, "ctrl:W1N0"), 12);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { computeLabSite, LabSite } from "../../src/ops/labSite";
import { computeRoomPlacement } from "../../src/ops/placement";
const C = require("@screeps/common/lib/constants");

interface Tile {
  x: number;
  y: number;
}

const STAGE_PATH = path.resolve(__dirname, "../fixtures/race/2x2/stage-80.82.json");
const tileKey = (t: Tile): number => t.x * 50 + t.y;
const posStr = (t: Tile): string => `${t.x},${t.y}`;
const range = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function installGlobals(terrainStrings: Record<string, string[]>): () => void {
  const g = global as any;
  const extras: Record<string, any> = {
    ...C,
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    Game: {
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: (rn: string) => {
          const rows = terrainStrings[rn] ?? [];
          return {
            get: (x: number, y: number) => {
              const ch = rows[y]?.[x];
              return ch === "#" ? 1 : ch === "~" ? 2 : 0;
            }
          };
        }
      }
    }
  };
  const saved: Record<string, any> = {};
  for (const k of Object.keys(extras)) {
    saved[k] = g[k];
    g[k] = extras[k];
  }
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
}

function buildGraphFromStage(raw: any, roomName: string, extraTerminal?: Tile): any {
  const objs = Object.values(raw.roomObjects).filter((o: any) => o.room === roomName) as any[];
  const spawn = objs.find(o => o.type === "spawn");
  const ctrl = objs.find(o => o.type === "controller");
  const sources = objs.filter(o => o.type === "source");
  const storage = objs.find(o => o.type === "storage");
  const links = objs.filter(o => o.type === "link");
  const roads = objs.filter(o => o.type === "road");
  const spawnLink = links.find(l => range(l, spawn) <= 2);
  const ctrlLink = links.find(l => range(l, ctrl) <= 3);
  const obstacles = objs
    .filter(o => !["controller", "source", "container", "road", "creep"].includes(o.type) && o !== spawn)
    .map(tileKey);
  if (extraTerminal) obstacles.push(tileKey(extraTerminal));
  const occupied = new Set([...sources.map(tileKey), tileKey(ctrl), ...obstacles]);
  return {
    roomName,
    spawnNode: {
      id: "spawn",
      room: roomName,
      x: spawn.x,
      y: spawn.y,
      spawns: objs.filter(o => o.type === "spawn").map(s => ({ pos: { x: s.x, y: s.y } })),
      stores: storage ? [{ structureType: "storage", pos: { x: storage.x, y: storage.y } }] : [],
      link: spawnLink ? { pos: { x: spawnLink.x, y: spawnLink.y } } : undefined
    },
    controllerNode: {
      id: "ctrl",
      room: roomName,
      x: ctrl.x,
      y: ctrl.y,
      link: ctrlLink ? { pos: { x: ctrlLink.x, y: ctrlLink.y } } : undefined
    },
    sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: roomName, x: s.x, y: s.y })),
    occupiedPositions: occupied,
    obstaclePositions: new Set(obstacles),
    containerPositions: new Set(objs.filter(o => o.type === "container").map(tileKey)),
    roadPositions: new Set(roads.map(tileKey)),
    labPositions: [],
    terminalPosition: extraTerminal
  };
}

function assertValidSite(roomName: string, terrain: string[], graph: any, placement: any, site: LabSite): void {
  const term = graph.terminalPosition;
  assert.deepEqual(site.terminal, term, `${roomName}: terminal mismatch`);
  assert.isAtLeast(site.labs.length, 3, `${roomName}: expected at least 3 labs`);
  assert.isAtMost(range(site.posts[0], site.terminal), 1, `${roomName}: post[0] out of terminal range`);
  for (const lab of site.labs) {
    assert.isTrue(
      site.posts.some(p => range(p, lab) <= 1),
      `${roomName}: lab ${posStr(lab)} out of tender reach`
    );
  }
  for (const lab of site.labs.slice(2)) {
    for (const feeder of site.labs.slice(0, 2)) {
      assert.isAtMost(range(lab, feeder), 2, `${roomName}: lab ${posStr(lab)} out of reaction range`);
    }
  }
  const solid = new Set<number>(graph.obstaclePositions ?? []);
  for (const t of [
    graph.spawnNode,
    ...placement.spawns,
    placement.tellerPost,
    placement.spawnLink,
    placement.controllerLink,
    ...Object.values(placement.sourceLinks),
    ...placement.extensions,
    ...placement.towers.slice(0, 6),
    ...graph.sourceNodes,
    graph.controllerNode
  ] as (Tile | null | undefined)[]) {
    if (t) solid.add(tileKey(t));
  }
  solid.delete(tileKey(placement.storage));
  const seenLabs = new Set<number>();
  for (const lab of site.labs) {
    const k = tileKey(lab);
    assert.isFalse(seenLabs.has(k), `${roomName}: duplicate lab ${posStr(lab)}`);
    seenLabs.add(k);
    assert.notEqual(terrain[lab.y]?.[lab.x], "#", `${roomName}: lab ${posStr(lab)} in wall`);
    assert.isFalse(solid.has(k), `${roomName}: lab ${posStr(lab)} collides with solid tile`);
    assert.notEqual(k, tileKey(placement.storage), `${roomName}: lab ${posStr(lab)} on storage`);
  }
  for (const p of [...site.posts, ...site.access]) {
    assert.notEqual(terrain[p.y]?.[p.x], "#", `${roomName}: walkway ${posStr(p)} in wall`);
    assert.isFalse(solid.has(tileKey(p)), `${roomName}: walkway ${posStr(p)} collides with solid tile`);
  }
  const blocked = new Set([...solid, ...site.labs.map(tileKey)]);
  const start = placement.storage;
  const seen = new Set<number>([tileKey(start)]);
  const queue: Tile[] = [start];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const nx = at.x + dx;
        const ny = at.y + dy;
        if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
        const nk = nx * 50 + ny;
        if (terrain[ny]?.[nx] === "#" || blocked.has(nk) || seen.has(nk)) continue;
        seen.add(nk);
        queue.push({ x: nx, y: ny });
      }
    }
  }
  for (const p of site.posts) {
    assert.isTrue(seen.has(tileKey(p)), `${roomName}: post ${posStr(p)} unreachable from storage`);
  }
}

describe("labSite cramped standing terminal fallback (LAB-SITE-CRAMPED)", () => {
  const raw = JSON.parse(fs.readFileSync(STAGE_PATH, "utf8"));

  for (const roomName of ["W1N1", "W0N1", "W1N0", "W0N0"]) {
    it(`${roomName}: places a valid lab cluster when standing terminal sits among extensions`, () => {
      const restore = installGlobals(raw.terrainStrings);
      try {
        const pre = buildGraphFromStage(raw, roomName);
        const placement = computeRoomPlacement(pre);
        assert.isOk(placement.terminal, `${roomName}: expected placement.terminal`);
        const term: Tile = { x: placement.terminal!.x, y: placement.terminal!.y };
        const graph = buildGraphFromStage(raw, roomName, term);
        const site = computeLabSite(graph, placement);
        assert.isOk(site, `${roomName}: expected fallback lab site at cramped terminal ${posStr(term)}`);
        assertValidSite(roomName, raw.terrainStrings[roomName], graph, placement, site!);
      } finally {
        restore();
      }
    });
  }
});

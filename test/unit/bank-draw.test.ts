/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runUpgrading } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const at = (x: number, y: number) => ({
  x,
  y,
  roomName: ROOM,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r
});

/** What an empty upgrader takes from the storage it stands beside. */
function drawn(banked: number, hub: { reserve?: number; saving?: boolean; empty?: number }): number {
  const g = global as any;
  const before = { ...Object.fromEntries(Object.keys(C).map(k => [k, g[k]])), Game: g.Game };
  Object.assign(g, C);
  g.Game = {
    time: 1,
    cpu: { getUsed: () => 0 },
    rooms: {},
    map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] }
  };
  try {
    let taken = 0;
    const storage = { id: "bank", structureType: "storage", pos: at(26, 17), store: { energy: banked } };
    const controller = { id: "c", level: 6, my: true, pos: at(25, 14) };
    const node = { room: ROOM, edges: {}, spots: 8, live: true };
    const ctrl: any = { ...node, id: "ctrl", kind: "controller", x: 25, y: 14, bufferedEnergy: 0, controller };
    const spawn: any = {
      ...node,
      ...hub,
      id: "spawn",
      kind: "spawn",
      x: 26,
      y: 19,
      bufferedEnergy: banked,
      filler: true,
      stores: [storage],
      refills: hub.empty ? [{ structureType: "extension", store: { getFreeCapacity: () => hub.empty } }] : []
    };
    const creep: any = {
      id: "u",
      name: "u",
      my: true,
      ticksToLive: 1000,
      fatigue: 0,
      memory: { job: "upgrade:ctrl" },
      pos: at(25, 17),
      room: { name: ROOM, lookForAt: () => [], lookForAtArea: () => [] },
      store: { energy: 0, getFreeCapacity: () => 100, getCapacity: () => 100, getUsedCapacity: () => 0 },
      getActiveBodyparts: (t: string) => (t === "work" ? 15 : t === "carry" ? 2 : 1),
      withdraw: () => {
        taken += 100;
        return 0;
      },
      upgradeController: () => 0,
      moveTo: () => 0
    };
    runUpgrading(ctrl, ctrl, creep, spawn);
    return taken;
  } finally {
    Object.assign(g, before);
  }
}

describe("BANK-DRAW: an upgrader beside the storage takes from it", () => {
  const CASES: [string, number, Parameters<typeof drawn>[1], number][] = [
    ["a load from a bank with plenty", 5000, {}, 100],
    ["nothing the spawn and extensions still need", 1000, { empty: 950 }, 0],
    ["nothing of what is kept for the next bodies", 1050, { reserve: 1000 }, 0],
    ["what lies above that", 1100, { reserve: 1000 }, 100],
    ["nothing while the bank is saving up", 5000, { saving: true }, 0]
  ];
  for (const [name, banked, hub, want] of CASES) it(name, () => assert.equal(drawn(banked, hub), want));
});

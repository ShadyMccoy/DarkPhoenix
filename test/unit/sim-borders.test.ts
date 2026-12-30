/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { settleBoth } from "../sim/keeperCrew";

const fastDriver = require("../sim/fastDriver");
const { FastSim } = require("../sim/fastSim");
const { CENTRE_ROOM, HOME, KEEPER_ROOM } = require("../sim/keeperGym");

const NOOP_BOT = "module.exports.loop = () => {};";

const openRow = (ch = "."): string =>
  Array.from({ length: 50 }, (_, x) => (x < 23 || x > 30 ? "#" : ch)).join("");

const NORTH_TERRAIN = Array.from({ length: 50 }, (_, y) =>
  y === 49 ? openRow(".") : Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y === 0 ? "#" : ".")).join("")
);

const SOUTH_TERRAIN = Array.from({ length: 50 }, (_, y) => {
  if (y === 0) return openRow(".");
  if (y === 1) return Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || (x >= 23 && x <= 27) ? "#" : ".")).join("");
  return Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y === 49 ? "#" : ".")).join("");
});

function searchAlongBlockedExit(opts: Record<string, unknown>): any {
  const sim = new FastSim({ botCode: NOOP_BOT, ...opts });
  sim.addRoom("W1N2", NORTH_TERRAIN, []);
  sim.addRoom("W1N1", SOUTH_TERRAIN, []);
  const res = fastDriver.pathFinder.search(
    { x: 23, y: 0, roomName: "W1N1" },
    { pos: { x: 28, y: 0, roomName: "W1N1" }, range: 0 }
  );
  return { sim, res };
}

describe("sim borders", () => {
  afterEach(() => {
    fastDriver.setRealBorders(true);
  });

  it("defaults FastSim realBorders to true so exit searches cross through the neighbour instead of sliding along the edge", () => {
    const { res } = searchAlongBlockedExit({});
    assert.isFalse(res.incomplete);
    assert.isTrue(
      res.path.some((p: any) => p.roomName === "W1N2"),
      `expected path to cross through W1N2, got ${JSON.stringify(res.path)}`
    );
    const hasEdgeSlide = res.path.some((p: any, i: number) => {
      if (i === 0) return false;
      const prev = res.path[i - 1];
      return prev.roomName === p.roomName && prev.y === 0 && p.y === 0;
    });
    assert.isFalse(hasEdgeSlide, "default realBorders must not step along a room edge");
  });

  it("honors explicit { realBorders: false } opt-out", () => {
    const { res } = searchAlongBlockedExit({ realBorders: false });
    assert.isFalse(res.incomplete);
    assert.isTrue(
      res.path.every((p: any) => p.roomName === "W1N1" && p.y === 0),
      `expected legacy same-room edge slide, got ${JSON.stringify(res.path)}`
    );
  });

  it("settleBoth records each centre source once hauled even across separate ticks", () => {
    let t = 0;
    const roomObjects: Record<string, any> = {
      ks1: { _id: "ks1", type: "source", room: KEEPER_ROOM, x: 10, y: 10, energy: 3000 },
      k1: { _id: "k1", type: "creep", user: "3", room: KEEPER_ROOM, x: 11, y: 10 },
      h1: { _id: "h1", type: "creep", user: "bot", name: "hunter1", room: KEEPER_ROOM, x: 20, y: 20, spawning: false },
      cs1: { _id: "cs1", type: "source", room: CENTRE_ROOM, x: 10, y: 10, energy: 3000 },
      cs2: { _id: "cs2", type: "source", room: CENTRE_ROOM, x: 30, y: 30, energy: 3000 },
      cHaul1: {
        _id: "cHaul1",
        type: "creep",
        user: "bot",
        name: "haul1",
        room: HOME,
        x: 25,
        y: 25,
        store: { energy: 100 }
      },
      cHaul2: {
        _id: "cHaul2",
        type: "creep",
        user: "bot",
        name: "haul2",
        room: CENTRE_ROOM,
        x: 25,
        y: 25,
        store: { energy: 100 }
      }
    };
    const sim: any = {
      roomObjects,
      memoryData: {
        creeps: {
          hunter1: { job: `hunt:${KEEPER_ROOM}` },
          haul1: { job: `haul:src:cs1->spawn:${HOME}` },
          haul2: { job: `haul:src:cs2->spawn:${HOME}` }
        }
      },
      tick(): void {
        t++;
        if (t === 3) delete roomObjects.k1;
        if (t === 6) {
          roomObjects.cHaul1.room = CENTRE_ROOM;
          roomObjects.cHaul2.room = HOME;
        }
      }
    };
    assert.isTrue(settleBoth(sim));
  });
});

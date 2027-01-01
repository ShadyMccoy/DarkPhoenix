import { expect } from "chai";
import { buildBreachField } from "../../src/ops/flowField";
import {
  PhalanxQuadState,
  Pos2D,
  applyDir2D,
  choosePhalanxBoosts,
  classifyTowerFingerprint,
  createFlowSwarmCommander,
  createQuadState,
  isFrontHealerLinked,
  phalanxSpecialistBody,
  planAccordionTick,
  planBorderCrossTick,
  planInPlaceRotation,
  planReliefSwapTick,
  quadMatchesFacing,
  quadMaxPairDist
} from "../../src/ops/phalanx";

function makeTerrain(): Uint8Array {
  const arr = new Uint8Array(2500);
  for (let i = 0; i < 50; i++) {
    arr[i] = 1;
    arr[49 * 50 + i] = 1;
    arr[i * 50] = 1;
    arr[i * 50 + 49] = 1;
  }
  return arr;
}

describe("phalanx — 2x2 maniple formation, accordion, relief swap, and border crossing", () => {
  it("derives 50-part specialist bodies with tail MOVE and T3->T2->T1 boost fallback", () => {
    const healer = phalanxSpecialistBody("healer");
    expect(healer.length).to.equal(50);
    expect(healer[0]).to.equal("tough");
    expect(healer[healer.length - 1]).to.equal("move");
    expect(healer.filter(p => p === "tough").length).to.be.at.least(12);
    expect(healer.filter(p => p === "move").length).to.equal(10);

    const fullT3 = choosePhalanxBoosts("breach", {
      XZHO2: 3000,
      XGHO2: 3000,
      XZH2O: 3000
    });
    expect(fullT3).to.deep.equal(["XZHO2", "XGHO2", "XZH2O"]);

    const fallback = choosePhalanxBoosts("breach", {
      ZHO2: 1500,
      GO: 1500,
      ZH2O: 1500
    });
    expect(fallback).to.deep.equal(["ZHO2", "GO", "ZH2O"]);
  });

  it("rotates N->E->S->W and swaps front<->back in 1 tick while keeping maxPairDist === 1", () => {
    let positions: [Pos2D, Pos2D, Pos2D, Pos2D] = [
      { x: 20, y: 20 },
      { x: 21, y: 20 },
      { x: 20, y: 21 },
      { x: 21, y: 21 }
    ];
    expect(quadMaxPairDist(positions)).to.equal(1);
    expect(quadMatchesFacing(positions, 20, 20, 1)).to.equal(true);

    for (const facing of [3, 5, 7, 1] as const) {
      const dirs = planInPlaceRotation(positions, 20, 20, facing);
      expect(dirs).to.not.equal(null);
      positions = positions.map((p, i) => applyDir2D(p, dirs![i])) as [Pos2D, Pos2D, Pos2D, Pos2D];
      const keys = new Set(positions.map(p => `${p.x},${p.y}`));
      expect(keys.size).to.equal(4);
      expect(quadMaxPairDist(positions)).to.equal(1);
      expect(quadMatchesFacing(positions, 20, 20, facing)).to.equal(true);
    }

    const flipDirs = planInPlaceRotation(positions, 20, 20, 5, true);
    expect(flipDirs).to.not.equal(null);
    positions = positions.map((p, i) => applyDir2D(p, flipDirs![i])) as [Pos2D, Pos2D, Pos2D, Pos2D];
    expect(quadMaxPairDist(positions)).to.equal(1);
    expect(quadMatchesFacing(positions, 20, 20, 5)).to.equal(true);
  });

  it("executes a 2-tick external relief shear swap with 0 collisions and 100% maxPairDist === 1", () => {
    let contact: [Pos2D, Pos2D, Pos2D, Pos2D] = [
      { x: 20, y: 12 },
      { x: 21, y: 12 },
      { x: 20, y: 13 },
      { x: 21, y: 13 }
    ];
    let relief: [Pos2D, Pos2D, Pos2D, Pos2D] = [
      { x: 19, y: 14 },
      { x: 20, y: 14 },
      { x: 19, y: 15 },
      { x: 20, y: 15 }
    ];

    for (const phase of [0, 1] as const) {
      const step = planReliefSwapTick(
        { ax: 20, ay: 12, facing: 1 },
        contact,
        relief,
        1,
        phase
      );
      expect(step).to.not.equal(null);
      contact = contact.map((p, i) => applyDir2D(p, step!.retiringDirs[i])) as [Pos2D, Pos2D, Pos2D, Pos2D];
      relief = relief.map((p, i) => applyDir2D(p, step!.reliefDirs[i])) as [Pos2D, Pos2D, Pos2D, Pos2D];

      expect(quadMaxPairDist(contact)).to.equal(1);
      expect(quadMaxPairDist(relief)).to.equal(1);
      const all8 = new Set([...contact, ...relief].map(p => `${p.x},${p.y}`));
      expect(all8.size).to.equal(8);
    }

    expect(quadMatchesFacing(relief, 20, 12, 1)).to.equal(true);
  });

  it("accordions 2x2 -> 1x4 (F-H-F-H) -> 2x2 through both a 1-tile corridor and a 2-tile zig-zag", () => {
    for (const mode of ["corridor-1", "zigzag-2"] as const) {
      const terrain = makeTerrain();
      for (let y = 1; y < 49; y++) {
        for (let x = 20; x <= 26; x++) terrain[y * 50 + x] = 1;
      }
      if (mode === "corridor-1") {
        for (let x = 20; x <= 26; x++) terrain[20 * 50 + x] = 0;
      } else {
        for (let k = 0; k <= 6; k++) {
          const x = 20 + k;
          const y = 18 + k;
          terrain[y * 50 + x] = 0;
          terrain[y * 50 + x + 1] = 0;
        }
      }

      const field = buildBreachField({ terrain, exitPushDepth: 0 }, [{ x: 34, y: 24 }]);
      let positions: [Pos2D, Pos2D, Pos2D, Pos2D] = [
        { x: 18, y: 19 },
        { x: 19, y: 19 },
        { x: 18, y: 20 },
        { x: 19, y: 20 }
      ];
      const state: PhalanxQuadState = createQuadState("q1", "W1N1", 18, 19, 3);
      let sawSnake = false;
      let reformed = false;

      for (let t = 0; t < 35; t++) {
        const dirs = planAccordionTick(state, positions, field);
        positions = positions.map((p, i) => applyDir2D(p, dirs[i])) as [Pos2D, Pos2D, Pos2D, Pos2D];
        const uniqueTiles = new Set(positions.map(p => `${p.x},${p.y}`));
        expect(uniqueTiles.size).to.equal(4);
        expect(isFrontHealerLinked(positions)).to.equal(true);
        if (quadMaxPairDist(positions) > 1) sawSnake = true;
        if (sawSnake && state.mode === "quad" && positions.every(p => p.x >= 27) && quadMaxPairDist(positions) === 1) {
          reformed = true;
          break;
        }
      }
      expect(sawSnake, `${mode} should squeeze into 1x4`).to.equal(true);
      expect(reformed, `${mode} should reform 2x2 in far chamber`).to.equal(true);
    }
  });

  it("crosses room borders atomically (2+2 commit-cross-clear) and holds when landing is blocked", () => {
    const blocked = planBorderCrossTick(
      "W2N1",
      "W1N1",
      3,
      [
        { room: "W2N1", x: 48, y: 20 },
        { room: "W2N1", x: 48, y: 21 },
        { room: "W2N1", x: 47, y: 20 },
        { room: "W2N1", x: 47, y: 21 }
      ],
      false
    );
    expect(blocked.every(d => d === 0)).to.equal(true);

    const commit = planBorderCrossTick(
      "W2N1",
      "W1N1",
      3,
      [
        { room: "W2N1", x: 48, y: 20 },
        { room: "W2N1", x: 48, y: 21 },
        { room: "W2N1", x: 47, y: 20 },
        { room: "W2N1", x: 47, y: 21 }
      ],
      true
    );
    expect(commit).to.deep.equal([3, 3, 3, 3]);

    const midCross = planBorderCrossTick(
      "W2N1",
      "W1N1",
      3,
      [
        { room: "W1N1", x: 0, y: 20 },
        { room: "W1N1", x: 0, y: 21 },
        { room: "W2N1", x: 48, y: 20 },
        { room: "W2N1", x: 48, y: 21 }
      ],
      true
    );
    expect(midCross).to.deep.equal([3, 3, 3, 3]);
  });

  it("fingerprints enemy tower AI from EVENT_ATTACK observations", () => {
    expect(
      classifyTowerFingerprint({
        moveProbePresented: true,
        moveProbeShots: 6,
        armedProbePresented: false,
        armedProbeShots: 0
      })
    ).to.equal("overkills-chaff");

    expect(
      classifyTowerFingerprint({
        moveProbePresented: true,
        moveProbeShots: 0,
        armedProbePresented: true,
        armedProbeShots: 6
      })
    ).to.equal("baits-armed");

    expect(
      classifyTowerFingerprint({
        moveProbePresented: true,
        moveProbeShots: 0,
        armedProbePresented: true,
        armedProbeShots: 0
      })
    ).to.equal("smart-hold");
  });

  it("advances a dense single-file column of movers simultaneously via FlowSwarmCommander with zero collisions", () => {
    const raw = makeTerrain();
    const g = global as unknown as Record<string, unknown>;
    const prevGame = g.Game;
    const prevWall = g.TERRAIN_MASK_WALL;
    g.TERRAIN_MASK_WALL = 1;
    g.Game = {
      time: 10,
      rooms: {},
      creeps: {},
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => raw[y * 50 + x],
          getRawBuffer: () => raw
        })
      }
    };

    try {
      const swarm = createFlowSwarmCommander({
        goalRoom: "W1N1",
        goalSeeds: [{ x: 35, y: 25, range: 0 }]
      });
      const moves = new Map<string, number>();
      const fakeCreeps: Creep[] = [];
      for (let i = 0; i < 15; i++) {
        const name = `m_${i}`;
        fakeCreeps.push({
          id: name as Id<Creep>,
          name,
          my: true,
          spawning: false,
          fatigue: 0,
          pos: { x: 10 + i, y: 25, roomName: "W1N1" } as RoomPosition,
          move: (dir: DirectionConstant) => {
            moves.set(name, dir);
            return 0;
          }
        } as unknown as Creep);
      }

      const stats = swarm.tick(fakeCreeps);
      expect(stats.totalCreeps).to.equal(15);
      expect(stats.movedCreeps).to.equal(15);
      const nextTiles = new Set<string>();
      for (const c of fakeCreeps) {
        const d = (moves.get(c.name) ?? 0) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
        const np = applyDir2D({ x: c.pos.x, y: c.pos.y }, d);
        const key = `${np.x},${np.y}`;
        expect(nextTiles.has(key)).to.equal(false);
        nextTiles.add(key);
      }
    } finally {
      g.Game = prevGame;
      g.TERRAIN_MASK_WALL = prevWall;
    }
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps } from "../../src/ops/planner";
import { BORDERED_TERRAIN, extensions, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

describe("ops RCL8 storage cap idle (R8-STORAGE-CAP-IDLE)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-r8-storage-cap");

  function makeStorage(freeEnergy: number): any {
    return {
      structureType: STRUCTURE_STORAGE,
      store: { getFreeCapacity: () => freeEnergy }
    };
  }

  function makeAssignGraph(rcl: number, freeEnergy: number | null, creeps: any[]): any {
    const stores = freeEnergy === null ? [] : [makeStorage(freeEnergy)];
    return {
      roomName: ROOM,
      tick: 1,
      rooms: { [ROOM]: { creeps, energyAvailable: 300, energyCapacityAvailable: 12900, rcl } },
      relayNodes: [],
      sourceNodes: [],
      miningRoomOf: {},
      nodes: {
        s1: { id: "s1", kind: "source", room: ROOM, bufferedEnergy: 0, spots: 3, edges: {} },
        s2: { id: "s2", kind: "source", room: ROOM, bufferedEnergy: 0, spots: 3, edges: {} },
        spawn: { id: "spawn", kind: "spawn", room: ROOM, bufferedEnergy: 0, edges: {} },
        ctrl: { id: "ctrl", kind: "controller", room: ROOM, bufferedEnergy: 0, edges: {} }
      },
      spawnNode: { id: "spawn", bufferedEnergy: 0, edges: {}, stores },
      controllerNode: { id: "ctrl", edges: {} }
    };
  }

  function makeCreep(name: string, job: string, body: Record<string, number>): any {
    return {
      name,
      memory: { job },
      spawning: false,
      ticksToLive: 1000,
      room: { name: ROOM },
      store: { energy: 0 },
      getActiveBodyparts: (part: string) => body[part] ?? 0
    };
  }

  const makeOp = (id: string, priority: number, target: number, inputs: any): any => ({
    id,
    kind: id.split(":")[0],
    target,
    priority,
    replaceLead: 0,
    inputs,
    score: { gives: [] }
  });

  it("assignCreeps skips orphan pure-carry reassignment onto active haul ops when RCL8 storageFree < 10k", () => {
    const activeMiner = makeCreep("m1", "mine:s1", { work: 5, move: 1 });
    const activeHauler = makeCreep("h1", "roadHaul:s1->spawn", { carry: 4, move: 4 });
    const orphanHauler = makeCreep("h_orphan", "haul:s2->spawn", { carry: 4, move: 4 });
    const plan: any = {
      ops: [
        makeOp("mine:s1", 500, 1, { sourceNodeId: "s1" }),
        makeOp("roadHaul:s1->spawn", 400, 1, { supply: { at: "s1" }, toNodeId: "spawn" })
      ]
    };

    const cappedMoves = assignCreeps(makeAssignGraph(8, 5000, [activeMiner, activeHauler, orphanHauler]), plan);
    assert.isUndefined(cappedMoves.get(orphanHauler), "capped RCL8 must not dump orphan carry creep onto active roadHaul");

    const openMoves = assignCreeps(makeAssignGraph(8, 50000, [activeMiner, activeHauler, orphanHauler]), plan);
    assert.equal(openMoves.get(orphanHauler), "roadHaul:s1->spawn");

    const rcl7Moves = assignCreeps(makeAssignGraph(7, 5000, [activeMiner, activeHauler, orphanHauler]), plan);
    assert.equal(rcl7Moves.get(orphanHauler), "roadHaul:s1->spawn");
  });

  it("main loop early-idles retiring mine/haul/roadHaul creeps with zero intents when RCL8 storageFree < 10k", () => {
    function runCase(storageEnergy: number) {
      const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: false });
      sim.addRoom(ROOM, BORDERED_TERRAIN, [
        { type: "controller", x: 24, y: 12, owned: true, level: 8, progress: 0 },
        { type: "source", x: 10, y: 25, energy: 3000 },
        { type: "source", x: 38, y: 25, energy: 3000 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
        { type: "storage", x: 25, y: 23, energy: storageEnergy },
        { type: "link", x: 27, y: 25, energy: 800 },
        { type: "link", x: 23, y: 14, energy: 800 },
        ...extensions(60, { level: 8, energy: 200 }).filter(
          (e: any) =>
            !(Math.abs(e.x - 25) <= 2 && Math.abs(e.y - 25) <= 2) &&
            !(Math.abs(e.x - 24) <= 2 && Math.abs(e.y - 12) <= 2)
        )
      ]);

      // Seed one tick to populate Memory.opsPlans and real graph node ids.
      sim.tick();
      const s1ObjInit = Object.values<any>(sim.roomObjects).find(o => o && o.type === "source" && o.x === 10 && o.y === 25);
      const s2ObjInit = Object.values<any>(sim.roomObjects).find(o => o && o.type === "source" && o.x === 38 && o.y === 25);
      const ctrlObjInit = Object.values<any>(sim.roomObjects).find(o => o && o.type === "controller");
      const s1 = `src:${s1ObjInit._id}`;
      const s2 = `src:${s2ObjInit._id}`;
      const spawnId = `spawn:${ROOM}`;
      const ctrlId = `ctrl:${ctrlObjInit._id}`;

      const retiringMineId = `mine:${s1}`;
      const retiringHaulId = `haul:${s1}->${spawnId}`;
      const retiringRoadHaulId = `roadHaul:${s2}->${spawnId}`;
      const activeMineId = `mine:${s2}`;
      const activeUpId = `upgrade:${ctrlId}`;

      const addCreep = (
        name: string,
        x: number,
        y: number,
        body: string[],
        job: string,
        energy = 0
      ) => {
        sim.roomObjects[name] = {
          _id: name,
          type: "creep",
          name,
          user: "bot",
          room: ROOM,
          x,
          y,
          hits: body.length * 100,
          hitsMax: body.length * 100,
          body: body.map(type => ({ type, hits: 100 })),
          store: { energy },
          storeCapacity: body.filter(b => b === "carry").length * 50,
          fatigue: 0,
          spawning: false,
          ticksToLive: 1000
        };
        sim.memoryData.creeps = sim.memoryData.creeps ?? {};
        sim.memoryData.creeps[name] = { job, arrived: job === retiringMineId || job === activeUpId };
      };

      addCreep("retMiner", 11, 25, ["work", "work", "work", "work", "work", "move"], retiringMineId);
      addCreep("retHauler", 15, 25, ["carry", "carry", "move", "move"], retiringHaulId, 100);
      addCreep("retRoadHauler", 30, 25, ["carry", "carry", "move", "move"], retiringRoadHaulId, 100);
      addCreep("actMiner", 37, 25, ["work", "work", "work", "work", "work", "move"], activeMineId);
      addCreep("actUp", 23, 13, ["work", "work", "work", "work", "work", "carry", "carry", "move"], activeUpId, 100);

      // Keep plan fixed for a short window with explicit retiring vs active ops.
      sim.memoryData.opsPlans = sim.memoryData.opsPlans ?? {};
      sim.memoryData.opsPlans[ROOM] = {
        tick: sim.gameTime,
        expectedCpEt: 5,
        ops: [
          {
            id: retiringMineId,
            kind: "mine",
            room: ROOM,
            retiring: true,
            target: 1,
            priority: 10,
            replaceLead: 0,
            body: { work: 5, carry: 0, move: 1, claim: 0 },
            inputs: { sourceNodeId: s1, sourceRate: 10, crew: { good: "crew", at: s1, rate: 1, body: { work: 5, carry: 0, move: 1, claim: 0 }, walk: 10, arrivalTtl: 1490, deliveryTicks: 1490, spawnNodeId: spawnId } },
            score: { gives: [{ good: "energy", at: s1, rate: 10 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
          },
          {
            id: retiringHaulId,
            kind: "haul",
            room: ROOM,
            retiring: true,
            target: 1,
            priority: 10,
            replaceLead: 0,
            body: { work: 0, carry: 2, move: 2, claim: 0 },
            inputs: { toNodeId: spawnId, dist: 15, supply: { good: "energy", at: s1, rate: 10 }, crew: { good: "crew", at: spawnId, rate: 1, body: { work: 0, carry: 2, move: 2, claim: 0 }, walk: 0, arrivalTtl: 1500, deliveryTicks: 1500, spawnNodeId: spawnId } },
            score: { gives: [{ good: "energy", at: spawnId, rate: 5 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
          },
          {
            id: retiringRoadHaulId,
            kind: "roadHaul",
            room: ROOM,
            retiring: true,
            target: 1,
            priority: 10,
            replaceLead: 0,
            body: { work: 0, carry: 2, move: 2, claim: 0 },
            inputs: { toNodeId: spawnId, dist: 13, tiles: 13, supply: { good: "energy", at: s2, rate: 10 }, crew: { good: "crew", at: spawnId, rate: 1, body: { work: 0, carry: 2, move: 2, claim: 0 }, walk: 0, arrivalTtl: 1500, deliveryTicks: 1500, spawnNodeId: spawnId } },
            score: { gives: [{ good: "energy", at: spawnId, rate: 5 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
          },
          {
            id: activeMineId,
            kind: "mine",
            room: ROOM,
            heartbeat: true,
            target: 1,
            priority: 50,
            replaceLead: 0,
            body: { work: 5, carry: 0, move: 1, claim: 0 },
            inputs: { sourceNodeId: s2, sourceRate: 10, crew: { good: "crew", at: s2, rate: 1, body: { work: 5, carry: 0, move: 1, claim: 0 }, walk: 10, arrivalTtl: 1490, deliveryTicks: 1490, spawnNodeId: spawnId } },
            score: { gives: [{ good: "energy", at: s2, rate: 10 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
          },
          {
            id: activeUpId,
            kind: "upgrade",
            room: ROOM,
            target: 1,
            priority: 100,
            replaceLead: 0,
            body: { work: 5, carry: 2, move: 1, claim: 0 },
            inputs: { controllerNodeId: ctrlId, eachCap: 15, dist: 1, supply: { good: "energy", at: ctrlId, rate: 5 }, crew: { good: "crew", at: ctrlId, rate: 1, body: { work: 5, carry: 2, move: 1, claim: 0 }, walk: 10, arrivalTtl: 1490, deliveryTicks: 1490, spawnNodeId: spawnId } },
            score: { gives: [{ good: "control", at: ctrlId, rate: 5 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
          }
        ]
      };

      const startPos = {
        retMiner: { x: 11, y: 25 },
        retHauler: { x: 15, y: 25 },
        retRoadHauler: { x: 30, y: 25 }
      };
      const getUserGcl = (): number => ((sim.users && sim.users["bot"]) || sim.user)?.gcl ?? 0;
      const gclBefore = getUserGcl();
      for (let t = 0; t < 10; t++) sim.tick();
      assert.deepEqual(sim.errors, []);

      const s1Obj = Object.values<any>(sim.roomObjects).find(o => o && o.type === "source" && o.x === 10 && o.y === 25);
      const s2Obj = Object.values<any>(sim.roomObjects).find(o => o && o.type === "source" && o.x === 38 && o.y === 25);
      return {
        retMinerPos: { x: sim.roomObjects.retMiner.x, y: sim.roomObjects.retMiner.y },
        retHaulerPos: { x: sim.roomObjects.retHauler.x, y: sim.roomObjects.retHauler.y },
        retRoadHaulerPos: { x: sim.roomObjects.retRoadHauler.x, y: sim.roomObjects.retRoadHauler.y },
        retHaulerEnergy: sim.roomObjects.retHauler.store.energy,
        retRoadHaulerEnergy: sim.roomObjects.retRoadHauler.store.energy,
        startPos,
        s1Energy: s1Obj.energy,
        s2Energy: s2Obj.energy,
        gclDelta: getUserGcl() - gclBefore
      };
    }

    const capped = runCase(995000);
    assert.equal(capped.s1Energy, 3000, "retiring miner must not harvest when storageFree < 10k");
    assert.deepEqual(capped.retHaulerPos, capped.startPos.retHauler, "retiring hauler must not move when storageFree < 10k");
    assert.deepEqual(
      capped.retRoadHaulerPos,
      capped.startPos.retRoadHauler,
      "retiring roadHauler must not move when storageFree < 10k"
    );
    assert.equal(capped.retHaulerEnergy, 100, "retiring hauler must not drop cargo when storageFree < 10k");
    assert.equal(capped.retRoadHaulerEnergy, 100, "retiring roadHauler must not drop cargo when storageFree < 10k");
    assert.isBelow(capped.s2Energy, 3000, "active (non-retiring) miner must keep harvesting");
    assert.isAbove(capped.gclDelta, 0, "active upgrader must keep upgrading");

    const open = runCase(500000);
    assert.isBelow(open.s1Energy, 3000, "retiring miner should still harvest when storageFree >= 10k");
    assert.notDeepEqual(open.retHaulerPos, open.startPos.retHauler, "retiring hauler should still move when storageFree >= 10k");
  });
});

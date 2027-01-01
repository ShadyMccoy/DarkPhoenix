/**
 * Standalone bot entry point for the Phalanx Drilling & Marching Gym (docs/WAR_ECONOMY.md § 7).
 * Reads `Memory.drill` to drive PhalanxCommander, Boost Bar muster, compass wheel/swap commands,
 * chaff probes, and flow-field RoomVisual overlays.
 */
import { FacingDir, FlowSeed, drawFlowFieldVisuals } from "../../src/ops/flowField";
import {
  FlowSwarmRunner,
  MoveDir,
  PhalanxCommander,
  PhalanxRole,
  Pos2D,
  TowerFingerprint,
  TowerProbeSample,
  applyDir2D,
  choosePhalanxBoosts,
  createFlowSwarmCommander,
  observeTowerEvents,
  phalanxSpecialistBody,
  planInPlaceRotation,
  planReliefSwapTick,
  quadMaxPairDist
} from "../../src/ops/phalanx";
import { beginTraffic, installTraffic, markPhalanxCreep, resolveTraffic } from "../../src/ops/traffic";

interface SpawnOrder {
  quadId: string;
  slotIndex: 0 | 1 | 2 | 3;
  name: string;
  role: PhalanxRole;
  body?: BodyPartConstant[];
  boosts: ResourceConstant[];
}

interface QuadSpec {
  id: string;
  memberNames: [string, string, string, string];
  roles: [PhalanxRole, PhalanxRole, PhalanxRole, PhalanxRole];
  wantedBoosts?: [ResourceConstant[], ResourceConstant[], ResourceConstant[], ResourceConstant[]];
  rallyRoom: string;
  rallyAnchor: Pos2D;
  facing: FacingDir;
  goalRoom: string;
  goalSpot: Pos2D;
  mode: "muster" | "quad";
  customGoalSeeds?: FlowSeed[];
  towerWeight?: number;
  wallsImpassable?: boolean;
}

interface WheelScheduleItem {
  tick: number;
  kind: "face" | "flip" | "relief";
  facing?: FacingDir;
}

interface ChaffSpec {
  name: string;
  armed: boolean;
  targetRoom: string;
  entryY: number;
  goalX: number;
  goalY: number;
  lastId?: string;
  enteredTarget?: boolean;
}

interface DrillMemory {
  kind: string;
  quadSpecs: QuadSpec[];
  spawnQueue?: SpawnOrder[];
  wheelSchedule?: WheelScheduleItem[];
  chaff?: ChaffSpec[];
  reliefTtlThreshold?: number;
  drawVisuals?: boolean;
  respawnWaves?: boolean;
  waveCounter?: number;
  fingerprint?: TowerFingerprint;
  probeSample?: TowerProbeSample;
  wheelSwapPhase?: 0 | 1 | null;
  boostTicksByCreep?: Record<string, number>;
  completedSwaps?: number;
  totalHealed?: number;
  totalHitsDealt?: number;
  swarmGoalRoom?: string;
  swarmGoalSeeds?: FlowSeed[];
  swarmTowerWeight?: number;
  swarmMovedTotal?: number;
}

let trafficInstalled = false;
let commander: PhalanxCommander | null = null;
let swarmCommander: FlowSwarmRunner | null = null;
let initializedTick = -1;

function ensureInit(drill: DrillMemory): PhalanxCommander {
  if (!trafficInstalled && typeof Creep !== "undefined") {
    installTraffic();
    trafficInstalled = true;
  }
  if (!commander || Game.time < initializedTick) {
    commander = new PhalanxCommander({ reliefTtlThreshold: drill.reliefTtlThreshold ?? 140 });
    swarmCommander = null;
    initializedTick = Game.time;
    for (const q of drill.quadSpecs) {
      commander.registerQuad({
        id: q.id,
        memberNames: q.memberNames,
        roles: q.roles,
        wantedBoosts: q.wantedBoosts,
        rallyRoom: q.rallyRoom,
        rallyAnchor: q.rallyAnchor,
        facing: q.facing,
        goalRoom: q.goalRoom,
        goalSpot: q.goalSpot,
        mode: q.mode,
        customGoalSeeds: q.customGoalSeeds,
        towerWeight: q.towerWeight,
        wallsImpassable: q.wallsImpassable
      });
    }
  }
  return commander;
}

function runSpawnQueue(drill: DrillMemory): void {
  if (!drill.spawnQueue || drill.spawnQueue.length === 0) return;
  const spawns = Object.values(Game.spawns).filter(s => !s.spawning);
  for (const spawn of spawns) {
    if (drill.spawnQueue.length === 0) break;
    const next = drill.spawnQueue[0];
    let boosts = next.boosts;
    if (boosts.length === 0) {
      const stocks: Record<string, number> = {};
      const labs = spawn.room.find(FIND_MY_STRUCTURES).filter(s => s.structureType === STRUCTURE_LAB) as StructureLab[];
      for (const l of labs) {
        for (const res of Object.keys(l.store)) {
          if (res !== RESOURCE_ENERGY) stocks[res] = (stocks[res] ?? 0) + (l.store[res as ResourceConstant] ?? 0);
        }
      }
      boosts = choosePhalanxBoosts(next.role, stocks, 150);
    }
    const body = next.body ?? phalanxSpecialistBody(next.role);
    if (spawn.spawnCreep(body, next.name) === OK) {
      drill.spawnQueue.shift();
      const q = commander?.quads.get(next.quadId);
      if (q) {
        q.wantedBoosts[next.slotIndex] = boosts;
        q.boosted[next.slotIndex] = boosts.length === 0;
      }
    }
  }
}

function trackBoostTicks(drill: DrillMemory): void {
  const map = (drill.boostTicksByCreep = drill.boostTicksByCreep ?? {});
  for (const c of Object.values(Game.creeps)) {
    if (c.spawning) continue;
    const hasSomeBoost = c.body.some(p => Boolean(p.boost));
    const allBoosted = c.body.every(p => Boolean(p.boost));
    if (!allBoosted && hasSomeBoost) {
      map[c.name] = (map[c.name] ?? 1) + 1;
    } else if (allBoosted && map[c.name] === undefined) {
      map[c.name] = 1;
    }
  }
}

function runWheelDrill(drill: DrillMemory): void {
  const qA = drill.quadSpecs[0];
  const qB = drill.quadSpecs[1];
  const creepsA = qA.memberNames.map(n => Game.creeps[n]);
  const creepsB = qB ? qB.memberNames.map(n => Game.creeps[n]) : [];
  for (const c of [...creepsA, ...creepsB]) {
    if (c) markPhalanxCreep(c.name);
  }
  if (creepsA.some(c => !c || c.spawning || c.fatigue > 0)) return;
  const liveA = creepsA as [Creep, Creep, Creep, Creep];
  const posA = liveA.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];

  if (drill.wheelSwapPhase === 0 || drill.wheelSwapPhase === 1) {
    if (creepsB.some(c => !c || c.spawning || c.fatigue > 0)) return;
    const liveB = creepsB as [Creep, Creep, Creep, Creep];
    const posB = liveB.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];
    const step = planReliefSwapTick({ ax: 20, ay: 12, facing: 1 }, posA, posB, 1, drill.wheelSwapPhase);
    if (step) {
      for (let i = 0; i < 4; i++) {
        liveA[i].move(step.retiringDirs[i] as DirectionConstant);
        liveB[i].move(step.reliefDirs[i] as DirectionConstant);
      }
    }
    drill.wheelSwapPhase = drill.wheelSwapPhase === 0 ? 1 : null;
    if (drill.wheelSwapPhase === null) {
      drill.completedSwaps = (drill.completedSwaps ?? 0) + 1;
    }
    return;
  }

  const cmd = (drill.wheelSchedule ?? []).find(s => s.tick === Game.time);
  if (!cmd) return;

  if (cmd.kind === "relief") {
    drill.wheelSwapPhase = 0;
    if (!creepsB.some(c => !c || c.spawning || c.fatigue > 0)) {
      const liveB = creepsB as [Creep, Creep, Creep, Creep];
      const posB = liveB.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];
      const step = planReliefSwapTick({ ax: 20, ay: 12, facing: 1 }, posA, posB, 1, 0);
      if (step) {
        for (let i = 0; i < 4; i++) {
          liveA[i].move(step.retiringDirs[i] as DirectionConstant);
          liveB[i].move(step.reliefDirs[i] as DirectionConstant);
        }
        drill.wheelSwapPhase = 1;
      }
    }
    return;
  }

  if (quadMaxPairDist(posA) !== 1) return;
  const ax = Math.min(...posA.map(p => p.x));
  const ay = Math.min(...posA.map(p => p.y));
  const dirs: [MoveDir, MoveDir, MoveDir, MoveDir] | null =
    cmd.kind === "flip"
      ? planInPlaceRotation(posA, ax, ay, cmd.facing ?? qA.facing, true)
      : planInPlaceRotation(posA, ax, ay, cmd.facing ?? qA.facing, false);
  if (dirs) {
    if (cmd.facing) qA.facing = cmd.facing;
    for (let i = 0; i < 4; i++) {
      if (dirs[i] !== 0) liveA[i].move(dirs[i] as DirectionConstant);
      applyDir2D(posA[i], dirs[i]);
    }
  }
}

function runChaffProbes(drill: DrillMemory): void {
  if (!drill.chaff || drill.chaff.length === 0) return;
  const moveIds = new Set<string>();
  const armedIds = new Set<string>();
  let targetRoomObj: Room | undefined;

  const sample = (drill.probeSample = drill.probeSample ?? {
    moveProbePresented: false,
    moveProbeShots: 0,
    armedProbePresented: false,
    armedProbeShots: 0
  });

  for (const spec of drill.chaff) {
    if (spec.lastId) {
      if (spec.armed) armedIds.add(spec.lastId);
      else moveIds.add(spec.lastId);
    }
    targetRoomObj = targetRoomObj ?? Game.rooms[spec.targetRoom];
    const c = Game.creeps[spec.name];
    if (!c || c.spawning) continue;
    markPhalanxCreep(c.name);
    spec.lastId = c.id;
    if (spec.armed) armedIds.add(c.id);
    else moveIds.add(c.id);

    if (c.pos.roomName !== spec.targetRoom) {
      if (c.pos.x === 49) {
        c.move(RIGHT);
      } else {
        c.moveTo(new RoomPosition(49, spec.entryY, c.pos.roomName), { maxRooms: 1, reusePath: 4 });
      }
    } else {
      targetRoomObj = c.room;
      spec.enteredTarget = true;
      if (spec.armed) sample.armedProbePresented = true;
      else sample.moveProbePresented = true;
      if (c.pos.x === 0) c.move(RIGHT);
      else c.moveTo(new RoomPosition(spec.goalX, spec.goalY, spec.targetRoom), { maxRooms: 1, reusePath: 3 });
      const adjSite = c.room
        .find(FIND_HOSTILE_CONSTRUCTION_SITES)
        .sort((a, b) => Math.abs(a.pos.x - c.pos.x) - Math.abs(b.pos.x - c.pos.x))[0];
      if (adjSite) c.moveTo(adjSite.pos, { maxRooms: 1, reusePath: 1 });
    }
  }

  if (targetRoomObj) {
    drill.fingerprint = observeTowerEvents(targetRoomObj, moveIds, armedIds, sample);
  }
}

export function loop(): void {
  const mem = Memory as unknown as { drill?: DrillMemory };
  const drill = mem.drill;
  if (!drill) return;

  if (drill.kind === "swarm") {
    if (!swarmCommander || Game.time < initializedTick) {
      swarmCommander = createFlowSwarmCommander({
        goalRoom: drill.swarmGoalRoom ?? "W1N1",
        goalSeeds: drill.swarmGoalSeeds ?? [{ x: 25, y: 25, range: 2 }],
        towerWeight: drill.swarmTowerWeight ?? 0.03
      });
      initializedTick = Game.time;
    }
    const stats = swarmCommander.tick();
    drill.swarmMovedTotal = (drill.swarmMovedTotal ?? 0) + stats.movedCreeps;
    return;
  }

  const cmd = ensureInit(drill);
  beginTraffic();

  if (drill.kind === "wheel") {
    runWheelDrill(drill);
    resolveTraffic();
    return;
  }

  runSpawnQueue(drill);
  const prevSwaps = [...cmd.quads.values()].filter(q => q.state.retreating).length;
  const stepStats = cmd.tick();
  drill.totalHealed = (drill.totalHealed ?? 0) + stepStats.healed;
  drill.totalHitsDealt = (drill.totalHitsDealt ?? 0) + stepStats.hitsDealt;
  const nowSwaps = [...cmd.quads.values()].filter(q => q.state.retreating).length;
  if (nowSwaps > prevSwaps) {
    drill.completedSwaps = (drill.completedSwaps ?? 0) + (nowSwaps - prevSwaps);
  }

  trackBoostTicks(drill);
  runChaffProbes(drill);

  if (drill.drawVisuals) {
    for (const room of Object.values(Game.rooms)) {
      const entry = cmd.flowCache.get(room, Game.time);
      drawFlowFieldVisuals(room, entry.breachField, 3);
    }
  }

  resolveTraffic();
}

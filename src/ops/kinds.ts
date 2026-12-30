import { Crew, Hire, Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { Flow, Good, Report, amount, flow } from "./flow";
import {
  BOOST_MIN_TTL,
  INTENT_CPU,
  noteIncomingLinkShot,
  opsBodyCost,
  opsPartCount,
  prepareLabs,
  runBidding,
  runBreach,
  runBuilding,
  runClaim,
  runCoreBuster,
  runCrossing,
  runFilling,
  runGuard,
  runHauling,
  runHubKeeper,
  runHunting,
  runLink,
  runMinHaul,
  runMineralHauling,
  runMineralMining,
  runRepair,
  runReserve,
  runScout,
  runSelling,
  runSending,
  runSourceMining,
  runTeller,
  runTending,
  runTowers,
  runUnclaim,
  runUpgrading,
  runWork,
  salvageOf,
  scoreBreach,
  scoreBuild,
  scoreClaim,
  scoreHaul,
  scoreHaulMineral,
  scoreHunt,
  scoreLink,
  scoreMinHaul,
  scoreMine,
  scoreMineMineral,
  scoreReact,
  scoreRepair,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade,
  scoreWork,
  towerPower,
  unboostedWorkParts
} from "./ops";
import { crossId } from "./shards";
import { bankReserve, bankSpare } from "./stock";
import { layRoad, markFirstSpawn, spawnName } from "./sites";
import { MEND_EVERY, nextRepair, towerMend } from "./upkeep";
import type { NodeGraph, OpScore, OpsBodyShape } from "./types";
import { loadedTripTicks } from "../primitives";

/** Ticks a plan stands before the next. */
export const PLAN_INTERVAL = 25;
const DEAL_CPU = 0.2;

const NO_BODY: OpsBodyShape = { work: 0, carry: 0, move: 0 };

const crewTake = (hands: Crew): Flow<"crew"> => flow("crew", hands.at, hands.rate);

/** Lift a one-body projection to the crew delivered, capped by the supply. */
function crewed<G extends Exclude<Good, "crew">>(
  good: G,
  at: string,
  hands: Crew,
  each: (ttl: number) => OpScore,
  cap = Infinity,
  supply?: { good: Good; at: string }
): Score<G> {
  const one = each(hands.arrivalTtl);
  const rate = Math.min(cap, hands.rate * one.outputEt);
  const crewFlow = crewTake(hands);
  return {
    gives: [flow(good, at, rate)] as unknown as Score<G>["gives"],
    takes: supply ? [flow(supply.good, supply.at, rate), crewFlow] : [crewFlow],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: one.consumes.cpuPerTick
  };
}

const haulPath = (i: { supply: { at: string }; toNodeId: string }): string => `${i.supply.at}->${i.toNodeId}`;

const STEP_DIRS: [DirectionConstant, number, number][] = [
  [1, 0, -1],
  [2, 1, -1],
  [3, 1, 0],
  [4, 1, 1],
  [5, 0, 1],
  [6, -1, 1],
  [7, -1, 0],
  [8, -1, -1]
];

const isObstacleType = (type: string): boolean => (OBSTACLE_OBJECT_TYPES as string[]).includes(type);

function clearSiteTile(room: Room, site: { x: number; y: number }): void {
  const blockers = room
    .lookForAt(LOOK_CREEPS, site.x, site.y)
    .filter(c => c.my && !c.spawning && c.fatigue === 0 && c.getActiveBodyparts(MOVE) > 0);
  if (blockers.length === 0) return;
  const terrain = room.getTerrain();
  const ctrl = room.controller;
  const supplies = blockers.some(c => c.memory.job?.startsWith("upgrade:"))
    ? room.find(FIND_STRUCTURES, {
        filter: s =>
          s.structureType === STRUCTURE_CONTAINER ||
          s.structureType === STRUCTURE_STORAGE ||
          s.structureType === STRUCTURE_LINK
      })
    : [];
  for (const creep of blockers) {
    const upgrading = creep.memory.job?.startsWith("upgrade:") ?? false;
    let bestDir: DirectionConstant | undefined;
    let bestScore = -Infinity;
    for (const [dir, dx, dy] of STEP_DIRS) {
      const nx = site.x + dx;
      const ny = site.y + dy;
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      const t = terrain.get(nx, ny);
      if (t === TERRAIN_MASK_WALL) continue;
      const structs = room.lookForAt(LOOK_STRUCTURES, nx, ny);
      if (structs.some(s => isObstacleType(s.structureType))) continue;
      if (room.lookForAt(LOOK_CONSTRUCTION_SITES, nx, ny).some(cs => isObstacleType(cs.structureType))) continue;
      const occupants = room.lookForAt(LOOK_CREEPS, nx, ny);
      if (
        occupants.some(
          o =>
            !o.my ||
            o.spawning ||
            o.getActiveBodyparts(MOVE) === 0 ||
            (o.memory.job?.startsWith("mine:") ?? false) ||
            (o.memory.job?.startsWith("mineMineral:") ?? false)
        )
      ) {
        continue;
      }
      const hasRoad = structs.some(s => s.structureType === STRUCTURE_ROAD);
      const hasContainer = structs.some(s => s.structureType === STRUCTURE_CONTAINER);
      let score = occupants.length === 0 ? 1000 : 0;
      if (hasRoad) score += 20;
      else if (t !== TERRAIN_MASK_SWAMP) score += 10;
      if (!hasContainer) score += 5;
      if (upgrading && ctrl) {
        if (Math.max(Math.abs(nx - ctrl.pos.x), Math.abs(ny - ctrl.pos.y)) <= 3) score += 100;
        if (supplies.some(s => Math.max(Math.abs(s.pos.x - nx), Math.abs(s.pos.y - ny)) <= 1)) score += 50;
      }
      if (score > bestScore) {
        bestScore = score;
        bestDir = dir;
      }
    }
    if (bestDir !== undefined) creep.move(bestDir);
  }
}

export const OP_TYPES: OpTypes = {
  spawn: {
    actor: "structure",
    traits: { domain: "meta" },
    id: i => `spawn:${i.forId}`,
    score: i => {
      const born = scoreSpawn(i.body, i.walk);
      const ttl = born.arrivalTtl ?? 0;
      const perTick = ttl > 0 ? i.count / ttl : 0;
      const energyEt = opsBodyCost(i.body) * perTick;
      const hands = {
        ...flow("crew", i.at, i.count),
        body: i.body,
        walk: i.walk,
        arrivalTtl: ttl,
        deliveryTicks: born.deliveryTicks ?? 0,
        spawnNodeId: i.spawnNodeId
      } as unknown as Crew;
      return {
        gives: [hands],
        takes: [flow("energy", i.spawnNodeId, energyEt)],
        energyEt,
        spawnPartsEt: opsPartCount(i.body) * perTick,
        cpuPerBody: 0
      };
    },
    run: ({ onStation }, i) => ({ gave: [amount("crew", i.at, onStation.get(i.forId)?.length ?? 0)], cpu: 0 })
  },
  mine: {
    actor: "creep",
    traits: { domain: "energy", boundary: true },
    station: i => i.sourceNodeId,
    id: i => `mine:${i.sourceNodeId}`,
    score: i =>
      crewed(
        "energy",
        i.handTo ?? i.sourceNodeId,
        i.crew,
        ttl => scoreMine(i.crew.body, ttl, i.sourceRate),
        i.sourceRate
      ),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const crew = graph.rooms[graph.roomName].creeps.filter(c => !c.spawning);
      return source ? runSourceMining(source, creep, crew, graph.spawnNode?.refills, i.handTo) : null;
    }
  },
  haul: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `haul:${haulPath(i)}`,
    score: i =>
      crewed(
        "energy",
        i.toNodeId,
        i.crew,
        ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, false, 0)
  },
  roadHaul: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `roadHaul:${haulPath(i)}`,
    score: i =>
      crewed(
        "energy",
        i.toNodeId,
        i.crew,
        ttl => scoreRoadHaul(i.crew.body, i.dist, ttl, i.supply.rate, true, i.tiles, i.swampTiles ?? 0, i.crew.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, true, i.tiles)
  },
  link: {
    actor: "structure",
    traits: { domain: "logistics" },
    id: i => `link:${haulPath(i)}`,
    score: i => {
      const wire = scoreLink(i.supply.rate, i.range);
      return {
        gives: [flow("energy", i.toNodeId, wire.outputEt)],
        takes: [flow("energy", i.supply.at, wire.outputEt + wire.consumes.energyEt)],
        energyEt: 0,
        spawnPartsEt: 0,
        cpuPerBody: wire.consumes.cpuPerTick
      };
    },
    prepare: ({ graph }, i) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      if (!from || !to) return;
      if (from.kind === "spawn") to.linkFed = true;
      else if (from.kind === "relay") to.linkWired = true;
      if (from.kind === "spawn" || from.kind === "relay") {
        to.linkInflowEt = (to.linkInflowEt ?? 0) + scoreLink(i.supply.rate, i.range).outputEt;
      }
      noteIncomingLinkShot(from, to);
    },
    run: ({ graph }, i) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      return from && to && !from.saving ? runLink(from, to) : null;
    }
  },
  upgrade: {
    actor: "creep",
    traits: { domain: "upgrade", boundary: true },
    station: i => i.controllerNodeId,
    id: i => `upgrade:${i.controllerNodeId}`,
    score: i =>
      crewed(
        "control",
        i.controllerNodeId,
        i.crew,
        ttl => scoreUpgrade(i.crew.body, i.dist, ttl, i.eachCap),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const ctrl = graph.nodes[i.controllerNodeId];
      const labNode = i.boost ? graph.nodes[i.boost.labNodeId] : undefined;
      const boost = i.boost && labNode ? { mineral: i.boost.mineral, labNode } : undefined;
      return from && ctrl ? runUpgrading(from, ctrl, creep, graph.spawnNode, boost) : null;
    }
  },
  work: {
    actor: "creep",
    traits: { domain: "energy", boundary: true },
    station: i => i.sourceNodeId,
    id: i => `work:${i.sourceNodeId}`,
    score: i => {
      const mined = crewed("energy", i.sourceNodeId, i.crew, ttl => scoreWork(i.crew.body, i.dist, ttl));
      const bodies = i.crew.arrivalTtl > 0 ? (i.crew.rate * opsBodyCost(i.crew.body)) / i.crew.arrivalTtl : 0;
      const surplus = Math.max(0, mined.gives[0].rate - bodies);
      return { ...mined, gives: [mined.gives[0], flow("control", i.controllerNodeId, surplus)] };
    },
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const spawn = graph.nodes[i.spawnNodeId];
      const ctrl = graph.nodes[i.controllerNodeId];
      if (!source || !spawn || !ctrl) return null;
      return runWork(source, i.feedSpawn ? spawn : { ...spawn, refills: undefined }, ctrl, creep);
    }
  },
  build: {
    actor: "creep",
    traits: { domain: "build", boundary: true },
    station: i => i.site.id,
    // The builders of a new room's spawn are fed by its sources, one team each.
    id: (i, room) =>
      `build:${i.site.id}${i.site.room !== room && i.site.structureType === "spawn" ? `<${i.supply.at}` : ""}`,
    score: i =>
      crewed(
        "progress",
        i.site.id,
        i.crew,
        ttl => scoreBuild(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    prepare: ({ graph }, inputs) => {
      const { site, supply } = inputs;
      const from = graph.nodes[supply.at];
      if (from?.kind === "source") {
        const job = OP_TYPES.build.id(inputs, graph.roomName);
        const crew = graph.rooms[graph.roomName].creeps.filter(
          c => c.memory.job === job && !c.spawning && c.room.name === from.room
        );
        from.owed = crew.reduce((sum, c) => sum + c.store.getCapacity(RESOURCE_ENERGY), 0);
      }
      const room = Game.rooms[site.room];
      if (!room) return;
      if (site.tiles) return layRoad(graph, site, site.tiles);
      const settling = site.room === graph.colony?.room;
      const colonySite = graph.colony?.site;
      const obstacle = isObstacleType(site.structureType);
      const standing = [...graph.openSites, ...(colonySite ? [colonySite] : [])].some(
        s =>
          s.pos.roomName === site.room &&
          s.pos.x === site.x &&
          s.pos.y === site.y &&
          s.structureType === site.structureType
      );
      if (standing) {
        if (obstacle) clearSiteTile(room, site);
        return;
      }
      if (settling ? colonySite : graph.openSites.some(s => s.structureType !== STRUCTURE_ROAD)) return;
      if (site.structureType === STRUCTURE_STORAGE) {
        const inTheWay = room
          .lookForAt(LOOK_STRUCTURES, site.x, site.y)
          .find(s => s.structureType === STRUCTURE_CONTAINER);
        // The site goes down the tick after its container is gone.
        if (inTheWay) {
          inTheWay.destroy();
          return;
        }
      }
      if (obstacle) clearSiteTile(room, site);
      // A room's first spawn keeps the game's own name: the names given here mark the extra ones.
      if (settling) markFirstSpawn(room, site);
      else if (site.structureType === STRUCTURE_SPAWN) {
        const taken = (n: string): boolean =>
          Boolean(Game.spawns[n]) ||
          Object.values(Game.constructionSites).some(s => (s as { name?: string }).name === n);
        let k = 2;
        while (taken(spawnName(room.name, k))) k++;
        room.createConstructionSite(site.x, site.y, STRUCTURE_SPAWN, spawnName(room.name, k));
      } else room.createConstructionSite(site.x, site.y, site.structureType);
    },
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const spots = i.site.tiles ?? [i.site];
      const open = [...graph.openSites, ...(graph.colony?.site ? [graph.colony.site] : [])].filter(
        s => s.pos.roomName === i.site.room && s.structureType === i.site.structureType
      );
      const next = spots.find(t => open.some(s => s.pos.x === t.x && s.pos.y === t.y));
      const standing = next && open.find(s => s.pos.x === next.x && s.pos.y === next.y);
      return from && standing ? runBuilding(from, standing, i.site.id, creep) : null;
    }
  },
  repair: {
    actor: "creep",
    traits: { domain: "build", boundary: true },
    station: i => i.supply.at,
    id: (_, room) => `repair:${room}`,
    score: i =>
      crewed(
        "upkeep",
        i.supply.at,
        i.crew,
        ttl => scoreRepair(i.crew.body, i.dist, ttl, i.supply.rate),
        Infinity,
        i.supply
      ),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const worn = nextRepair(creep, graph.damagedRoads);
      return from && worn ? runRepair(from, worn, creep) : null;
    }
  },
  reserve: {
    actor: "creep",
    traits: { domain: "territory", dutyCycle: true },
    station: i => i.controllerNodeId,
    id: i => `reserve:${i.controllerNodeId}`,
    score: i => ({
      gives: [flow("claim", i.controllerNodeId, (i.crew.body.claim ?? 0) * i.crew.rate)],
      takes: [crewTake(i.crew)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: scoreReserve(i.crew.body, i.crew.walk, i.sources).consumes.cpuPerTick
    }),
    run: ({ graph }, i, creep) => {
      const ctrl = graph.nodes[i.controllerNodeId];
      return ctrl ? runReserve(ctrl, creep) : null;
    }
  },
  fill: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `fill:${i.supply.at}`,
    score: i =>
      crewed(
        "energy",
        i.supply.at,
        i.crew,
        ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph, sacs }, i, creep) => {
      const hub = graph.nodes[i.supply.at];
      if (!hub) return null;
      const crew = graph.rooms[graph.roomName].creeps
        .filter(c => !c.spawning && c.memory.job === creep.memory.job)
        .sort((a, b) => a.name.localeCompare(b.name));
      const slot = Math.max(
        0,
        crew.findIndex(c => c.id === creep.id)
      );
      const peers = crew
        .map((c, idx) => ({ c, idx }))
        .filter(p => p.c.id !== creep.id)
        .map(({ c, idx }) => ({
          x: c.pos.x,
          y: c.pos.y,
          energy: c.store[RESOURCE_ENERGY],
          slot: idx,
          toSpawn: Boolean(c.memory.toSpawn),
          loading: !c.memory.d,
          hasRoom: c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        }));
      return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
    }
  },
  mineMineral: {
    actor: "creep",
    traits: { domain: "mineral", boundary: true },
    station: i => i.mineralNodeId,
    id: i => `mineMineral:${i.mineralNodeId}`,
    score: i => crewed("mineral", i.mineralNodeId, i.crew, ttl => scoreMineMineral(i.crew.body, ttl), i.mineralRate),
    run: ({ graph }, i, creep) => {
      const mineral = graph.nodes[i.mineralNodeId];
      return mineral ? runMineralMining(mineral, creep) : null;
    }
  },
  haulMineral: {
    actor: "creep",
    traits: { domain: "mineral", carriesOre: true },
    station: i => i.supply.at,
    id: i => `haulMineral:${haulPath(i)}`,
    score: i =>
      crewed(
        "mineral",
        i.toNodeId,
        i.crew,
        ttl => scoreHaulMineral(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      if (!from || !to) return null;
      const steps = Math.max(1, i.dist - 1);
      const move = creep.getActiveBodyparts(MOVE);
      const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
      const tripTicks =
        wait + loadedTripTicks(creep.getActiveBodyparts(WORK), creep.getActiveBodyparts(CARRY), move, steps, false);
      const errand = graph.spawnNode && { hub: graph.spawnNode, fuel: i.fuel, spare: bankSpare(graph) };
      return runMineralHauling(from, to, creep, tripTicks, errand);
    }
  },
  minHaul: {
    actor: "creep",
    traits: { domain: "mineral", carriesOre: true },
    station: i => i.terminalNodeId,
    id: i => `minHaul:${i.terminalNodeId}`,
    score: i =>
      crewed("mineral", i.terminalNodeId, i.crew, ttl =>
        scoreMinHaul(i.crew.body, i.dist, ttl, i.resources.length > 0 || i.fuel > 0 ? Infinity : 0)
      ),
    run: ({ graph }, i, creep) => {
      const to = graph.nodes[i.terminalNodeId];
      const hub = graph.spawnNode;
      if (!to || !hub) return null;
      const spare = Math.max(0, bankSpare(graph) - bankReserve(graph));
      return runMinHaul({ hub, to, dist: i.dist, resources: i.resources, fuel: i.fuel, spare }, creep);
    }
  },
  react: {
    actor: "creep",
    traits: { domain: "mineral", carriesOre: true },
    station: i => i.labNodeId,
    id: i => `react:${i.labNodeId}`,
    score: i => crewed("compound", i.labNodeId, i.crew, ttl => scoreReact(i.crew.body, ttl, i.rate), i.rate),
    prepare: ({ graph }, i) => {
      const node = graph.nodes[i.labNodeId];
      const crew = graph.rooms[graph.roomName].creeps.filter(c => c.memory.job === `react:${i.labNodeId}`);
      if (!node) return;
      if (!i.boost) {
        prepareLabs(node, i.goal, crew);
        return;
      }
      const upgradeJob = graph.controllerNode ? `upgrade:${graph.controllerNode.id}` : "";
      const upgraders = upgradeJob ? graph.rooms[graph.roomName].creeps.filter(c => c.memory.job === upgradeJob) : [];
      const active = upgraders.some(
        c =>
          (c.spawning || (c.ticksToLive ?? 0) > BOOST_MIN_TTL) &&
          (!i.boost!.creepId || c.id === i.boost!.creepId) &&
          unboostedWorkParts(c) >= i.boost!.parts
      );
      prepareLabs(node, i.goal, crew, active ? i.boost : undefined, upgraders);
    },
    run: ({ graph }, i, creep) => {
      const node = graph.nodes[i.labNodeId];
      return node ? runTending(node, creep, graph.rooms[graph.roomName].creeps) : null;
    }
  },
  sell: {
    actor: "structure",
    traits: { domain: "mineral", boundary: true },
    id: i => `sell:${i.resource}->${i.orderId}`,
    score: i => ({
      gives: [flow("credits", i.terminalNodeId, (i.amount * i.price) / PLAN_INTERVAL)],
      takes:
        i.resource === "energy"
          ? [flow("energy", i.terminalNodeId, (i.amount * (1 + i.shipEach)) / PLAN_INTERVAL)]
          : [
              flow("mineral", i.terminalNodeId, i.amount / PLAN_INTERVAL),
              ...(i.shipEach > 0 ? [flow("energy", i.terminalNodeId, (i.amount * i.shipEach) / PLAN_INTERVAL)] : [])
            ],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: DEAL_CPU / PLAN_INTERVAL
    }),
    run: ({ graph }, i) => {
      const node = graph.nodes[i.terminalNodeId];
      return node ? runSelling(node, i, Game.market) : null;
    }
  },
  bid: {
    actor: "structure",
    traits: { domain: "mineral", boundary: true },
    id: i => `bid:${i.resource}`,
    score: i => ({
      gives: [flow("mineral", i.terminalNodeId, i.rate)],
      takes: [flow("credits", i.terminalNodeId, i.rate * i.price)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: DEAL_CPU / PLAN_INTERVAL
    }),
    run: ({ graph }, i) => {
      const node = graph.nodes[i.terminalNodeId];
      return node ? runBidding(node, i, Game.market, graph.tick) : null;
    }
  },
  send: {
    actor: "structure",
    traits: { domain: "logistics", boundary: true },
    id: i => `send:${i.toRoom}`,
    score: i => ({
      gives: [flow("energy", i.toRoom, i.amount / TERMINAL_COOLDOWN)],
      takes: [flow("energy", i.terminalNodeId, (i.amount + i.cost) / TERMINAL_COOLDOWN)],
      energyEt: i.cost / TERMINAL_COOLDOWN,
      spawnPartsEt: 0,
      cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
    }),
    run: ({ graph }, i) => {
      const node = graph.nodes[i.terminalNodeId];
      return node ? runSending(node, i) : null;
    }
  },
  claim: {
    actor: "creep",
    traits: { domain: "territory", boundary: true },
    station: i => i.controllerNodeId,
    id: i => `claim:${i.controllerNodeId}`,
    score: i => crewed("room", i.controllerNodeId, i.crew, () => scoreClaim(i.crew.body, i.crew.walk)),
    run: ({ graph }, i, creep) => {
      const ctrl = graph.nodes[i.controllerNodeId];
      return ctrl ? runClaim(ctrl, creep) : null;
    }
  },
  unclaim: {
    actor: "structure",
    traits: { domain: "territory", boundary: true },
    id: i => `unclaim:${i.room}`,
    score: i => ({
      gives: [flow("room", i.controllerNodeId, 0)],
      takes: [],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: INTENT_CPU
    }),
    run: (_ctx, i) =>
      runUnclaim(Game.rooms[i.room]?.controller, i.controllerNodeId)
        ? { gave: [amount("room", i.controllerNodeId, 1)], cpu: INTENT_CPU }
        : null
  },
  scout: {
    actor: "creep",
    traits: { domain: "meta" },
    station: i => i.homeNodeId,
    id: (_, room) => `scout:${room}`,
    // A room is fifty steps across.
    score: i => ({
      gives: [flow("sight", i.homeNodeId, i.crew.rate / 50)],
      takes: [crewTake(i.crew)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0.2
    }),
    run: ({ graph }, i, creep) => {
      const home = graph.nodes[i.homeNodeId];
      return home ? runScout(home.id, graph.unseen, creep) : null;
    }
  },
  cross: {
    actor: "creep",
    traits: { domain: "logistics", boundary: true },
    station: i => i.to,
    id: i => crossId(i.trade, i.to),
    score: i => ({ gives: [i.crew], takes: [crewTake(i.crew)], energyEt: 0, spawnPartsEt: 0, cpuPerBody: INTENT_CPU }),
    run: (_ctx, i, creep) => runCrossing(i.to, creep)
  },
  guard: {
    actor: "creep",
    traits: { domain: "defense" },
    station: i => i.room,
    id: i => `guard:${i.room}`,
    score: i => ({
      gives: [flow("damage", i.room, 10 * (i.crew.body.ranged ?? 0) * i.crew.rate)],
      takes: [crewTake(i.crew)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0.4
    }),
    run: ({ graph }, i, creep) => runGuard(i.room, graph.hostiles[i.room] ?? [], creep)
  },
  clearCore: {
    actor: "creep",
    traits: { domain: "defense" },
    station: i => i.room,
    id: i => `clearCore:${i.room}`,
    score: i => ({
      gives: [flow("damage", i.room, 30 * (i.crew.body.attack ?? 0) * i.crew.rate)],
      takes: [crewTake(i.crew)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0.3
    }),
    run: (_ctx, i, creep) => runCoreBuster(i.room, { x: i.x, y: i.y }, creep)
  },
  breach: {
    actor: "creep",
    traits: { domain: "defense" },
    station: i => i.sourceNodeId,
    id: i => `breach:${i.sourceNodeId}`,
    score: i => {
      const broken = crewed("damage", i.sourceNodeId, i.crew, () => scoreBreach(i.crew.body));
      const salvage = i.crew.rate * salvageOf(scoreBreach(i.crew.body).outputEt);
      return { ...broken, gives: [broken.gives[0], flow("energy", i.sourceNodeId, salvage)] };
    },
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      return source ? runBreach(source, i.wall, creep) : null;
    }
  },
  hunt: {
    actor: "creep",
    traits: { domain: "defense" },
    station: i => i.room,
    id: i => `hunt:${i.room}`,
    score: i => crewed("damage", i.room, i.crew, () => scoreHunt(i.lairs), scoreHunt(i.lairs).outputEt),
    run: ({ graph }, i, creep) => runHunting(i.room, graph.dens?.[i.room], creep)
  },
  tower: {
    actor: "structure",
    traits: { domain: "defense" },
    id: i => `tower:${i.room}`,
    // Promised at the far end of the room, where a raid comes in.
    score: i => ({
      gives: [
        flow("damage", i.room, i.raided ? i.count * towerPower(50) : 0),
        flow("upkeep", i.room, i.raided ? 0 : Math.min(i.decay, towerMend(0) / MEND_EVERY) / REPAIR_POWER)
      ],
      takes: [],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0.2 * i.count
    }),
    run: ({ graph }, i) => runTowers(i.room, graph.towers, graph.hostiles[i.room] ?? [], graph.towerCare?.worn)
  }
};

function haulRun(
  graph: NodeGraph,
  i: { supply: { at: string }; toNodeId: string; dist: number; leave?: number },
  creep: Creep,
  roaded: boolean,
  tiles: number
): Report<"energy"> | null {
  const from = graph.nodes[i.supply.at];
  const to = graph.nodes[i.toNodeId];
  if (!from || !to) return null;
  if (from.id === to.id && from.kind === "spawn" && from.link) {
    const ctrl = graph.controllerNode ?? undefined;
    return creep.getActiveBodyparts(MOVE) === 0 ? runTeller(from, ctrl, creep) : runHubKeeper(from, ctrl, creep);
  }
  const steps = roaded && tiles > 0 ? tiles : Math.max(1, i.dist - 1);
  const work = creep.getActiveBodyparts(WORK);
  const carry = creep.getActiveBodyparts(CARRY);
  const move = creep.getActiveBodyparts(MOVE);
  const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
  const loadedTicks = loadedTripTicks(work, carry, move, steps, roaded);
  const emptyPace = move <= 0 ? 1 : Math.max(1, Math.ceil(work / (move * (roaded ? 2 : 1))));
  const emptySteps = roaded && work * 5 <= move ? Math.max(1, Math.min(steps, i.dist - 1)) : steps;
  const tripTicks = wait + loadedTicks;
  const roundTripTicks = wait + emptySteps * emptyPace + loadedTicks;
  return runHauling(from, to, creep, tripTicks, roundTripTicks, i.leave ?? 0);
}

export function typeOf<K extends OpKind>(kind: K): OpType<K> {
  return OP_TYPES[kind] as unknown as OpType<K>;
}

export function kindOfId(id: string): OpKind | undefined {
  const idx = id.indexOf(":");
  if (idx <= 0) return undefined;
  const kind = id.slice(0, idx);
  return Object.prototype.hasOwnProperty.call(OP_TYPES, kind) ? (kind as OpKind) : undefined;
}

export function targetKindOf(op: Op): OpKind | undefined {
  return op.kind === "spawn" ? kindOfId(op.inputs.forId) : undefined;
}

/** The one way an op executes. `creep` is absent for structure ops. */
export function runOp(op: Op, ctx: RunContext, creep?: Creep): Report<Yields[OpKind]> | null {
  const type = typeOf(op.kind);
  if (type.actor === "structure") return type.run(ctx, op.inputs);
  return creep ? type.run(ctx, op.inputs, creep) : null;
}

export function prepareOp(op: Op, ctx: RunContext): void {
  typeOf(op.kind).prepare?.(ctx, op.inputs);
}

export function makeOp<K extends OpKind>(
  kind: K,
  room: string,
  inputs: Inputs[K],
  order: { priority: number; replaceLead: number | ((score: Score) => number); heartbeat?: boolean }
): OpOf<K> {
  const type = typeOf(kind);
  const score: Score = type.score(inputs);
  const hands = (inputs as { crew?: Crew }).crew;
  return {
    id: type.id(inputs, room),
    kind,
    room,
    inputs,
    score,
    body: hands?.body ?? NO_BODY,
    target: hands?.rate ?? 1,
    priority: order.priority,
    replaceLead: typeof order.replaceLead === "number" ? order.replaceLead : order.replaceLead(score),
    ...(order.heartbeat === undefined ? {} : { heartbeat: order.heartbeat })
  } as unknown as OpOf<K>;
}

const sameBody = (a: OpsBodyShape, b: OpsBodyShape): boolean =>
  a.work === b.work &&
  a.carry === b.carry &&
  a.move === b.move &&
  (a.claim ?? 0) === (b.claim ?? 0) &&
  (a.ranged ?? 0) === (b.ranged ?? 0) &&
  (a.attack ?? 0) === (b.attack ?? 0) &&
  (a.heal ?? 0) === (b.heal ?? 0);

function flowCap(op: Op): number | undefined {
  switch (op.kind) {
    case "mine":
      return op.inputs.sourceRate;
    case "haul":
    case "roadHaul":
    case "upgrade":
    case "build":
    case "fill":
    case "haulMineral":
      return op.inputs.supply.rate;
    case "mineMineral":
      return op.inputs.mineralRate;
    case "react":
      return op.inputs.rate;
    case "hunt":
      return scoreHunt(op.inputs.lairs).outputEt;
    default:
      return undefined;
  }
}

/** The op's score at the bodies on station, each counted as the share of a design body its own body yields. */
export function scoreAt(op: Op, onStation: OpsBodyShape[]): Score {
  const hands = (op.inputs as { crew?: Crew }).crew;
  if (!hands) return op.score as Score;
  if (onStation.length === hands.rate && onStation.every(b => sameBody(b, hands.body))) return op.score as Score;
  const base = op.score as Score;
  const baseTakes = base.takes ?? [];
  if (onStation.length === 0) {
    return {
      gives: base.gives.map(f => ({ ...f, rate: 0 })) as Score["gives"],
      takes: baseTakes.map(f => ({ ...f, rate: 0 })),
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0
    };
  }
  const at = (crew: Crew): Score => typeOf(op.kind).score({ ...op.inputs, crew } as never) as Score;
  const sums = base.gives.map(() => 0);
  const takesSums = baseTakes.map(() => 0);
  let energyEt = 0;
  let spawnPartsEt = 0;
  let cpuTotal = 0;
  for (const body of onStation) {
    const one = at({ ...hands, body, rate: 1 });
    for (let i = 0; i < sums.length; i++) sums[i] += one.gives[i]?.rate ?? 0;
    const oneTakes = one.takes ?? [];
    for (let i = 0; i < takesSums.length; i++) takesSums[i] += oneTakes[i]?.rate ?? 0;
    energyEt += one.energyEt;
    spawnPartsEt += one.spawnPartsEt;
    cpuTotal += one.cpuPerBody;
  }
  const cap = flowCap(op);
  const gives = base.gives.map((f, i) => ({
    ...f,
    rate: i === 0 && cap !== undefined ? Math.min(cap, sums[i]) : sums[i]
  })) as Score["gives"];
  const takes = baseTakes.map((f, i) => ({
    ...f,
    rate: f.good !== "crew" && cap !== undefined ? Math.min(cap, takesSums[i]) : takesSums[i]
  }));
  return {
    gives,
    takes,
    energyEt,
    spawnPartsEt,
    cpuPerBody: cpuTotal / onStation.length
  };
}

/** Kinds that take no crew. */
export const BODILESS = (Object.keys(OP_TYPES) as OpKind[]).filter(kind => OP_TYPES[kind].actor === "structure");

export type CrewedKind = Exclude<OpKind, "spawn" | "link" | "sell" | "bid" | "send" | "unclaim" | "tower">;

/** A creep op and the spawn op that crews it. There is no way to order one alone. */
export function makeCrewedOp<K extends CrewedKind>(
  kind: K,
  room: string,
  ordered: Omit<Inputs[K], "crew"> & Hire,
  order: Parameters<typeof makeOp>[3]
): [OpOf<"spawn">, OpOf<K>] {
  const { spawnNodeId, body, count, walk, posts, ...rest } = ordered;
  const type = typeOf(kind);
  if (type.actor !== "creep") throw new Error(`${kind} takes no crew`);
  const partial = rest as unknown as Inputs[K];
  const hire = makeOp(
    "spawn",
    room,
    {
      spawnNodeId,
      body,
      count,
      walk,
      ...(posts ? { posts } : {}),
      at: type.station(partial),
      forId: type.id(partial, room)
    },
    { priority: order.priority, replaceLead: 0 }
  );
  const inputs = { ...partial, crew: hire.score.gives[0], ...(kind === "work" ? { spawnNodeId } : {}) };
  return [hire, makeOp(kind, room, inputs, order)];
}

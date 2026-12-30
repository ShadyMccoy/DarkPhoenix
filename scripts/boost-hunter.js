#!/usr/bin/env node
"use strict";

// One hunter against the engine's own source keeper, one lair, one creep life (a few seconds).
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");
const { BORDERED_TERRAIN } = require("../test/sim/gymStrip");
const { lair, keeperSource } = require("../test/sim/keeperGym");

const ROOM = "W5N5";
const LIFE = 1400;
const LOOP = `module.exports.loop = () => {
  for (const c of Object.values(Game.creeps)) {
    const keeper = c.room.find(FIND_HOSTILE_CREEPS)[0];
    if (keeper && c.pos.isNearTo(keeper)) {
      c.attack(keeper);
      c.move(c.pos.getDirectionTo(keeper));
      continue;
    }
    if (c.hits < c.hitsMax) c.heal(c);
    if (keeper) c.moveTo(keeper);
  }
};`;

const CASES = [
  { level: 6, attack: 15, heal: 1, move: 17 },
  { level: 6, attack: 15, heal: 1, move: 17, boost: "UH" },
  { level: 6, attack: 11, heal: 2, move: 13, boost: "UH2O" },
  { level: 6, attack: 9, heal: 2, move: 12, boost: "XUH2O" },
  { level: 5, attack: 11, heal: 1, move: 13, boost: "UH2O" },
  { level: 7, attack: 18, heal: 3, move: 22 }
];

for (const { level, attack, heal, move, boost } of CASES) {
  const body = [...Array(move - 1).fill(C.MOVE), ...Array(attack).fill(C.ATTACK), C.MOVE, ...Array(heal).fill(C.HEAL)];
  const sim = new FastSim({ botCode: LOOP, logConsole: false });
  const hunter = { type: "creep", name: "hunter", body, x: 25, y: 30, energy: 0 };
  sim.addRoom(ROOM, BORDERED_TERRAIN, [lair(25, 22), keeperSource(25, 25), hunter]);
  const creeps = () => Object.values(sim.roomObjects).filter(o => o && o.type === "creep");
  const ours = () => creeps().find(o => o.name === "hunter");
  if (boost) for (const part of ours().body) if (part.type === C.ATTACK) part.boost = boost;

  let kills = 0;
  let standing = false;
  let lowest = body.length * 100;
  let died = 0;
  for (let tick = 1; tick <= LIFE && !died; tick++) {
    sim.tick();
    const stands = creeps().some(o => o.user === "3");
    if (!ours()) died = tick;
    else lowest = Math.min(lowest, ours().hits);
    if (!died && standing && !stands) kills++;
    standing = stands;
  }
  const cost = body.reduce((sum, part) => sum + C.BODYPART_COST[part], 0);
  console.log(
    `level ${level}  ${(boost || "no boost").padEnd(9)}${`${attack}A${heal}H${move}M`.padEnd(10)}${cost} energy  `,
    `${kills} keepers killed, `,
    died ? `died at tick ${died}` : `alive at ${LIFE}, lowest ${lowest} of ${body.length * 100} hits`
  );
}

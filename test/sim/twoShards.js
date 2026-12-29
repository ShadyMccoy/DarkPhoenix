"use strict";
/**
 * test/sim/twoShards.js — two FastSims joined the way the live shards are.
 *
 * Each shard runs its own copy of the bot with its own Memory and clock. A creep that steps on a portal to the other
 * shard keeps its name, body and age, lands on a free tile of the room named, and has no memory there. The copies can
 * only talk through InterShardMemory. A shard without CPU does not run the bot. The CPU can be split anew once, as in
 * the twelve hours a test never outlasts: `splits` holds each split that was accepted.
 */
const { setNextId } = require("./fastDriver");

/** Above any id a hand-built world gives out. */
const FIRST_SHARED_ID = 1e6;

const joinShards = (sims, limits) => {
  // Every new FastSim starts its ids from 1 again, so what is born later would overwrite the other world's objects.
  setNextId(FIRST_SHARED_ID);
  const notes = {};
  const splits = [];
  const sum = split => Object.values(split).reduce((a, b) => a + b, 0);
  const setLimits = split => {
    const same = Object.keys(limits).every(name => Number.isInteger(split[name]) && split[name] >= 0);
    if (!same || sum(split) !== sum(limits)) return -10;
    if (splits.length > 0) return -4;
    splits.push({ ...split });
    Object.assign(limits, split);
    return 0;
  };
  const names = Object.keys(sims);
  let landed = 0;
  for (const name of names) {
    const sim = sims[name];
    sim.shard = {
      name,
      limits,
      setLimits,
      inter: {
        getLocal: () => notes[name] || "",
        setLocal: value => {
          if (typeof value !== "string" || value.length > 100 * 1024) throw new Error("bad InterShardMemory value");
          notes[name] = value;
        },
        getRemote: shard => {
          if (!sims[shard]) throw new Error("no such shard: " + shard);
          return notes[shard] === undefined ? null : notes[shard];
        }
      },
      send: (creep, { shard, room }) => {
        const there = sims[shard];
        if (!there || !there.rooms[room]) return false;
        const { interRoom, ...body } = creep;
        const _id = `landed${++landed}`;
        const ageTime = creep.ageTime - sim.gameTime + there.gameTime;
        there.roomObjects[_id] = { ...body, _id, room, x: 20, y: 20, ageTime };
        return true;
      }
    };
  }
  return {
    notes,
    splits,
    tick: () => {
      for (const name of names) if (limits[name] > 0) sims[name].tick();
    }
  };
};

module.exports = { joinShards };

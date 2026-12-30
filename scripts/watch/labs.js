/**
 * Records a close-up of ten labs at work, on the layout the bot plans for a real captured room.
 *
 *   node scripts/watch.js labs [--room W8S26] [--target XGH2O] [--batch 300] [--ticks 3000]
 *
 * Staged: the raw minerals never run out, and a terminal next door receives every finished batch.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const C = require("@screeps/common/lib/constants");
const { layout, loadPlacement, realRooms } = require("../lab-layouts");
const { labWorld, runLabs } = require("../../test/sim/labWorld");
const { Recorder, writeCard, fill } = require("../../test/sim/recorder");

const ROOT = path.resolve(__dirname, "../..");
const ROOM = "W0N0";
const NEIGHBOUR = "W1N0";
const TERMINAL_ENERGY = 5000;
const RAW = new Set(["H", "O", "U", "L", "K", "Z", "X", "energy"]);
const held = store => Object.fromEntries(Object.entries(store || {}).filter(([, n]) => n > 0));

/** The lab bot, with a step after it that ships each finished batch. */
function shippingBot(target, batch) {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(ROOT, "test/sim/labBot.ts")], bundle: true, platform: "node", format: "cjs", write: false
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lab-watch-")), "bot.js");
  fs.writeFileSync(file, `${outputFiles[0].text}
;const labLoop = module.exports.loop;
module.exports = { loop() {
  labLoop();
  const t = Object.values(Game.structures).find(s => s.structureType === "terminal" && s.room.name === "${ROOM}");
  if ((t.store["${target}"] || 0) >= ${batch} && !t.cooldown) t.send("${target}", ${batch}, "${NEIGHBOUR}");
} };`);
  return file;
}

function recordLabs({ name, dir, room: roomName = "W8S26", target = "XGH2O", batch = 300, ticks = 3000 }) {
  Object.assign(global, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME });
  const rooms = realRooms();
  const room = rooms.find(r => r.room === roomName);
  if (!room) throw new Error(`No captured room ${roomName}. There are: ${rooms.map(r => r.room).join(", ")}`);
  const { placement, spawn } = layout(loadPlacement(), room);
  const { labSite: stamp } = placement;
  if (!stamp) throw new Error(`The bot finds no place for labs in ${roomName}`);
  const extensions = placement.extensions.slice(0, 60).map(({ x, y }) => ({ x, y }));
  const botFile = shippingBot(target, batch);
  const world = labWorld({ botFile, stamp, target, batch, terrain: room.terrain, spawn, extensions });
  world.sim.addRoom(NEIGHBOUR, room.terrain, [
    { type: "controller", x: 40, y: 40, owned: true, level: 8 }, { type: "terminal", ...stamp.terminal, store: {} }
  ]);
  world.terminal.store.energy = TERMINAL_ENERGY;

  const sends = Recorder.prototype.watchTerminals.call({ sim: world.sim, sends: [], every: 1, t0: world.sim.gameTime + 1 });
  const frames = [];
  const { busy, failures } = runLabs(world, ticks, {
    warmup: 200,
    onTick: ({ sim, labs, terminal }, now) => {
      terminal.store.energy = TERMINAL_ENERGY;
      frames.push({
        m: sim.memoryData.lab.make,
        l: labs.map(l => {
          const [mineral, n] = Object.entries(held(l.store)).find(([k]) => k !== "energy") || ["", 0];
          const ran = l.actionLog && l.actionLog.runReaction;
          return [mineral, n, Math.max(0, (l.cooldownTime || 0) - now - 1), ran ? [ran.x1, ran.y1, ran.x2, ran.y2] : 0];
        }),
        c: Object.values(sim.roomObjects).filter(o => o && o.type === "creep").map(o => [o.name, o.x, o.y, held(o.store)]),
        t: Object.fromEntries(Object.entries(held(terminal.store)).filter(([k]) => !RAW.has(k)))
      });
    }
  });
  fs.rmSync(path.dirname(botFile), { recursive: true });

  const file = path.join(dir, `${name}.html`);
  const { labs, terminal, posts } = stamp;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, fill(path.join(__dirname, "labs.html"), {
    roomName, target, batch, terrain: room.terrain, spawn, extensions, labs, terminal, posts, frames, sends
  }));
  writeCard(dir, name, {
    title: `Labs making ${target} in ${roomName}`, note: `${labs.length} labs, reacting or cooling down ${Math.round(busy * 100)}% of the time`,
    from: 1, to: ticks, rooms: 1, failed: false, errors: world.sim.errors.length + failures.length, sends: sends.length, levels: [8]
  });
  return file;
}

module.exports = { recordLabs };

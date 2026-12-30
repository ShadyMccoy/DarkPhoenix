/**
 * Records a FastSim run as one HTML file that plays in a browser.
 *
 * FastSim loads this itself when REPLAY_NAME is set, so every gym, race and world test can be watched
 * without a change to it. `scripts/watch.js` is the command for people.
 *
 *   REPLAY_NAME    file name of the replay; a second world in the same run gets -2, a third -3
 *   REPLAY_TITLE   heading of the replay (default: its name, or the name of the test)
 *   REPLAY_DIR     where replays go (default: replays/)
 *   REPLAY_TICKS   ticks to record of each world (default 3000)
 *   REPLAY_FROM    ticks to let pass before recording (default 0)
 *   REPLAY_EVERY   record one tick in this many, for a time lapse (default 1)
 *   REPLAY_WORLDS  worlds to record in one run (default 12)
 *   REPLAY_CLAIMS  folder shared by the processes of one run, to agree on names
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = path.resolve(__dirname, "../../replays");
const PLAYER = path.resolve(__dirname, "../../scripts/watch/player.html");
const LIBRARY = path.resolve(__dirname, "../../scripts/watch/library.html");

const ACTIONS = ["harvest", "build", "repair", "upgradeController", "attack", "rangedAttack", "heal", "runReaction"];
const LEVEL_UNIT = 1e8;
const ERRORS_KEPT = 200;

const jsonForScript = value => JSON.stringify(value).replace(/</g, "\\u003c");

function fill(template, value) {
  return fs.readFileSync(template, "utf8").replace("/*DATA*/ null", () => jsonForScript(value));
}

const goods = o => Object.entries(o.store || {}).filter(([, n]) => n > 0);

/** The number a thing is drawn with: a controller's level and points, a site's progress, else what it holds. */
function amount(o) {
  if (o.type === "controller") return (o.level || 0) * LEVEL_UNIT + Math.floor(o.progress || 0);
  if (o.type === "constructionSite") return Math.floor(o.progress || 0);
  if (o.type === "source") return o.energy || 0;
  if (o.store) return goods(o).reduce((sum, [, n]) => sum + n, 0);
  return o.energy || o.amount || 0;
}

function capacity(o) {
  if (o.type === "constructionSite") return o.progressTotal || 0;
  return o.storeCapacity || (o.storeCapacityResource || {}).energy || 0;
}

/** What is not energy, as text; energy alone needs no words. */
function cargo(o) {
  const held = goods(o);
  if (!held.length || (held.length === 1 && held[0][0] === "energy")) return "";
  return held.map(([k, n]) => `${n} ${k}`).join(", ");
}

function bodyText(o) {
  const count = {};
  for (const p of o.body || []) count[p.type || p] = (count[p.type || p] || 0) + 1;
  return Object.entries(count).map(([k, n]) => `${n} ${k}`).join(", ");
}

const isHostile = (sim, o) => (!o.user || o.user === sim.user._id ? 0 : 1);

class Recorder {
  constructor(sim, { name, title = name, note = "", dir = DIR, ticks = 3000, every = 1, onDone } = {}) {
    Object.assign(this, { sim, name, title, note, dir, ticks, every, onDone });
    this.t0 = sim.gameTime;
    this.left = ticks;
    this.meta = [];
    this.index = new Map();
    this.last = new Map();
    this.info = new Map();
    this.frames = [];
    this.sends = [];
    this.events = [];
    this.levels = new Map();
    this.errorsSeen = sim.errors.length;
    this.linesSeen = sim.consoleLines.length;
    this.errorCount = 0;
    this.failed = false;
    this.done = false;
    this.watchTerminals();
    this.capture();
  }

  /** Logs the sends and deals that really happened: a cooldown that started, not an intent that was refused. */
  watchTerminals() {
    const { sim } = this;
    for (const step of ["_processTerminals", "_processMarket"]) {
      const original = sim[step];
      sim[step] = (...args) => {
        const terminals = this.done ? [] : Object.values(sim.roomObjects).filter(o => o && o.type === "terminal")
          .map(o => ({ o, cooldown: o.cooldownTime || 0, send: o.send && { ...o.send }, store: { ...o.store } }));
        const deals = (step === "_processMarket" && args[0] && args[0].deal) || [];
        const traded = deals.map(d => ({ room: d.targetRoomName, res: (sim.marketOrders[d.orderId] || {}).resourceType }));
        const result = original.apply(sim, args);
        const i = Math.ceil((sim.gameTime + 1 - this.t0) / this.every);
        for (const { o, cooldown, send, store } of terminals) {
          if ((o.cooldownTime || 0) === cooldown) continue;
          const deal = traded.find(d => d.room === o.room && d.res);
          if (send) this.sends.push({ i, from: o.room, to: send.targetRoomName, res: send.resourceType, n: send.amount });
          else if (deal) {
            const n = Math.abs(((o.store || {})[deal.res] || 0) - (store[deal.res] || 0));
            this.sends.push({ i, from: o.room, to: "market", res: deal.res, n });
          }
        }
        return result;
      };
    }
    return this.sends;
  }

  /** A crash reaches sim.errors, or the bot catches it and logs LOOP ERROR; either way it did nothing that tick. */
  newErrors() {
    const { sim } = this;
    const lines = sim.consoleLines;
    const from = this.linesSeen <= lines.length ? this.linesSeen : 0;
    const found = [...sim.errors.slice(this.errorsSeen), ...lines.slice(from).filter(l => l.includes("LOOP ERROR"))];
    this.errorsSeen = sim.errors.length;
    this.linesSeen = lines.length;
    for (const text of found) {
      if (++this.errorCount <= ERRORS_KEPT) this.events.push({ i: this.frames.length, kind: "error", text: String(text).slice(0, 600) });
    }
  }

  capture() {
    const { sim, meta, index, last } = this;
    this.roomNames = Object.keys(sim.rooms);
    const rooms = new Map(this.roomNames.map((r, i) => [r, i]));
    const jobs = (!sim.strictMemory && sim.memoryData.creeps) || {};
    const seen = new Set();
    const changed = [];
    const gone = [];
    const info = [];
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o || !rooms.has(o.room)) continue;
      seen.add(id);
      if (!index.has(id)) {
        index.set(id, meta.length);
        meta.push([o.type, o.name || o.structureType || o.mineralType || o.resourceType || "", isHostile(sim, o)]);
      }
      const i = index.get(id);
      const row = [i, rooms.get(o.room), o.x, o.y, amount(o)];
      const log = o.actionLog || {};
      const did = ACTIONS.findIndex(a => log[a]);
      if (did >= 0) {
        const at = log[ACTIONS[did]];
        row.push(did, at.x === undefined ? at.x1 : at.x, at.y === undefined ? at.y1 : at.y);
        if (at.x2 !== undefined) row.push(at.x2, at.y2);
      }
      const key = row.join();
      if (last.get(id) !== key) {
        last.set(id, key);
        changed.push(row);
      }
      const about = [capacity(o)];
      if (o.type === "creep") about.push(cargo(o), (jobs[o.name] || {}).job || "", bodyText(o), o.spawning ? 1 : 0);
      else about.push(cargo(o));
      const aboutKey = about.join("|");
      if (this.info.get(id) !== aboutKey) {
        this.info.set(id, aboutKey);
        info.push([i, ...about]);
      }
      if (o.type === "controller" && o.user && !isHostile(sim, o)) this.levelUp(o);
    }
    for (const id of last.keys()) {
      if (seen.has(id)) continue;
      last.delete(id);
      this.info.delete(id);
      gone.push(index.get(id));
    }
    this.newErrors();
    this.frames.push(JSON.stringify([changed, gone, info]));
  }

  levelUp(controller) {
    const level = controller.level || 0;
    const before = this.levels.get(controller.room);
    this.levels.set(controller.room, level);
    if (before === undefined || before === level) return;
    this.events.push({ i: this.frames.length, kind: "level", text: `${controller.room} is level ${level}` });
  }

  afterTick() {
    if (this.done) return;
    if ((this.sim.gameTime - this.t0) % this.every === 0) this.capture();
    if (--this.left <= 0) this.save();
  }

  save() {
    if (this.done) return this.file;
    this.done = true;
    const { sim, name, title, note, t0, every, meta, roomNames, sends, events } = this;
    const terrain = Object.fromEntries(roomNames.map(r => [r, Array.from(sim.staticTerrainData[r]).join("")]));
    const head = jsonForScript({ title, note, t0, every, roomNames, actions: ACTIONS, terrain, meta, sends, events });
    const data = `${head.slice(0, -1)},"frames":[${this.frames.join().replace(/</g, "\\u003c")}]}`;
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, `${name}.html`);
    fs.writeFileSync(this.file, fs.readFileSync(PLAYER, "utf8").replace("/*DATA*/ null", () => data));
    writeCard(this.dir, name, {
      title, note, from: t0, to: sim.gameTime, rooms: roomNames.length, failed: this.failed,
      errors: this.errorCount, sends: sends.length,
      levels: [...this.levels.values()].sort().reverse()
    });
    this.frames = [];
    this.last.clear();
    if (this.onDone) this.onDone(this);
    return this.file;
  }
}

/** One small file per replay, so runs side by side never write the same list. */
function writeCard(dir, name, card) {
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cards", `${name}.json`), JSON.stringify({ name, at: Date.now(), ...card }));
}

/** Rebuilds the page that lists every replay in the folder. */
function writeLibrary(dir = DIR) {
  const cards = path.join(dir, "cards");
  const list = !fs.existsSync(cards) ? [] : fs.readdirSync(cards).filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(fs.readFileSync(path.join(cards, f), "utf8")))
    .filter(c => fs.existsSync(path.join(dir, `${c.name}.html`)))
    .sort((a, b) => b.at - a.at);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "index.html");
  fs.writeFileSync(file, fill(LIBRARY, list));
  return file;
}

/** Records every world that ticks in this process. */
function recordAll(FastSim, env = process.env) {
  const base = env.REPLAY_NAME;
  const dir = path.resolve(env.REPLAY_DIR || DIR);
  const number = (key, fallback) => Number(env[key] || fallback);
  const [ticks, from, every, worlds] = [
    number("REPLAY_TICKS", 3000), number("REPLAY_FROM", 0), number("REPLAY_EVERY", 1), number("REPLAY_WORLDS", 12)
  ];
  const titleOf = name => (env.REPLAY_TITLE ? env.REPLAY_TITLE + name.slice(base.length).replace("-", ", world ") : name);
  const open = new Map();
  let count = 0;
  let test = null;

  /** A gym may split its worlds over several processes; the first to make a name's file owns the name. */
  const claims = env.REPLAY_CLAIMS || fs.mkdtempSync(path.join(os.tmpdir(), "replay-"));
  const claim = () => {
    for (let n = 1; n <= worlds; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        fs.closeSync(fs.openSync(path.join(claims, name), "wx"));
        return name;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
    return null;
  };

  const tick = FastSim.prototype.tick;
  FastSim.prototype.tick = function () {
    let state = open.get(this);
    if (!state) open.set(this, (state = { wait: from, recorder: null, tests: new Set() }));
    if (state.wait > 0) state.wait--;
    else if (!state.recorder && !state.skip) {
      const name = count < worlds ? claim() : null;
      if (name) {
        count++;
        state.recorder = new Recorder(this, { name, title: test ? test.fullTitle() : titleOf(name), dir, ticks, every });
      } else state.skip = true;
    }
    if (test && state.recorder) state.tests.add(test);
    const result = tick.call(this);
    if (state.recorder) state.recorder.afterTick();
    return result;
  };

  /** Mocha is loading the file when FastSim is, so hooks set here wrap every test in it. */
  if (typeof global.beforeEach === "function" && typeof global.afterEach === "function") {
    global.beforeEach(function () {
      test = this.currentTest;
    });
    global.afterEach(function () {
      test = null;
    });
  }

  process.on("exit", () => {
    for (const { recorder, tests } of open.values()) {
      if (!recorder) continue;
      const failed = [...tests].filter(t => t.state === "failed");
      if (failed.length) {
        recorder.failed = true;
        const why = failed.map(t => `Failed: ${t.title}. ${(t.err && t.err.message) || ""}`).join("\n").slice(0, 1500);
        if (recorder.done) markFailed(recorder, why);
        else recorder.note = why;
      }
      recorder.save();
    }
  });
}

/** The recording was full before the test ended: the verdict goes into the saved card and page. */
function markFailed(recorder, note) {
  const file = path.join(recorder.dir, "cards", `${recorder.name}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), failed: true, note }));
  const html = fs.readFileSync(recorder.file, "utf8");
  fs.writeFileSync(recorder.file, html.replace(/"note":"(?:[^"\\]|\\.)*"/, () => `"note":${jsonForScript(note)}`));
}

module.exports = { Recorder, recordAll, writeCard, writeLibrary, fill, DIR };

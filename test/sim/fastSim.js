/**
 * fastSim.js — blazing-fast in-process Screeps simulator powered by the
 * REAL @screeps/engine game API and processor intent rules.
 *
 * What we drop (public-server safety overhead that local dev doesn't need):
 *   - isolated-vm V8 sandbox isolation (uses cached Node vm.Script)
 *   - 4-process IPC / socket queues (single Node process, synchronous tick)
 *   - LokiJS DB reads/writes, room history dumps, mapView, zlib terrain
 *   - per-tick JSON.stringify/parse of Memory (opt back in with strictMemory: true)
 *
 * What we KEEP 100% real:
 *   - @screeps/engine/src/game/* (exact Game, Room, Creep, Structure, Store APIs)
 *   - @screeps/engine/src/processor/intents/* (exact harvest, move, fatigue,
 *     transfer, withdraw, pickup, drop, build, repair, upgrade, spawn, link,
 *     terminal, energy decay, source regen, container/road decay, RCL progression)
 *   - Real Screeps intent CPU accounting (0.2 CPU per non-free intent) +
 *     real wall-clock execution time via process.hrtime.bigint()
 */
"use strict";

const Module = require("module");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DRIVER_PATH = path.resolve(__dirname, "fastDriver.js");
process.env.DRIVER_MODULE = DRIVER_PATH;

// Route @screeps/engine's internal `require('~runtime-driver')` to fastDriver.js
// and remember what the engine's own per-tick require() calls resolve to (a quarter of a run).
const origResolve = Module._resolveFilename;
const ENGINE_DIR = path.dirname(require.resolve("@screeps/engine/package.json"));
const engineResolved = new Map();
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "~runtime-driver") return DRIVER_PATH;
  if (options || !parent || !parent.filename || !parent.filename.startsWith(ENGINE_DIR)) {
    return origResolve.call(this, request, parent, isMain, options);
  }
  const key = `${path.dirname(parent.filename)}|${request}`;
  let file = engineResolved.get(key);
  if (file === undefined) {
    file = origResolve.call(this, request, parent, isMain, options);
    engineResolved.set(key, file);
  }
  return file;
};

const fastDriver = require(DRIVER_PATH);
const { controllerRock } = require("./controllerRock");
const C = fastDriver.constants;

// Surgical in-memory optimization of @screeps/engine modules (keeps 100% real API & physics):
{
  const gamePath = require.resolve("@screeps/engine/src/game/game");
  const creepsGamePath = require.resolve("@screeps/engine/src/game/creeps");
  const movementPath = require.resolve("@screeps/engine/src/processor/intents/movement");
  const creepTickPath = require.resolve("@screeps/engine/src/processor/intents/creeps/tick");
  const creepHarvestPath = require.resolve("@screeps/engine/src/processor/intents/creeps/harvest");
  const creepDropPath = require.resolve("@screeps/engine/src/processor/intents/creeps/drop");
  const creepIntentsPath = require.resolve("@screeps/engine/src/processor/intents/creeps/intents");
  const labsIntentsPath = require.resolve("@screeps/engine/src/processor/intents/labs/intents");
  const origCompile = Module.prototype._compile;
  Module.prototype._compile = function (content, filename) {
    if (filename === creepsGamePath) {
      let patched = content;
      const origGetter = [
        "    Object.defineProperty(Creep.prototype, 'memory', {",
        "        get: function() {",
        "            if(this.id && !this.my) {",
        "                return undefined;",
        "            }",
        "            if(_.isUndefined(globals.Memory.creeps) || globals.Memory.creeps === 'undefined') {",
        "                globals.Memory.creeps = {};",
        "            }",
        "            if(!_.isObject(globals.Memory.creeps)) {",
        "                return undefined;",
        "            }",
        "            return globals.Memory.creeps[this.name] = globals.Memory.creeps[this.name] || {};",
        "        },"
      ].join("\n");
      const fastGetter = [
        "    Object.defineProperty(Creep.prototype, 'memory', {",
        "        get: function() {",
        "            let isMy = this._isMy;",
        "            if (isMy === undefined) {",
        "                isMy = !(this.id && !this.my);",
        "                this._isMy = isMy;",
        "            }",
        "            if (!isMy) {",
        "                return undefined;",
        "            }",
        "            let mc = globals.Memory.creeps;",
        "            if (mc === undefined || mc === 'undefined') {",
        "                mc = globals.Memory.creeps = {};",
        "            }",
        "            if (!mc || (typeof mc !== 'object' && typeof mc !== 'function')) {",
        "                return undefined;",
        "            }",
        "            const cur = mc[this.name];",
        "            return cur || (mc[this.name] = {});",
        "        },"
      ].join("\n");
      if (patched.includes(origGetter)) patched = patched.replace(origGetter, fastGetter);
      return origCompile.call(this, patched, filename);
    }
    if (filename === movementPath) {
      let patched = content;
      const hoistHeader = [
        "const _createEnergy = require('./_create-energy');",
        "const _addFatigue = require('./creeps/_add-fatigue');",
        "var _byPos = null, _hasPortal = false, _obstacleSet = null;"
      ].join("\n") + "\n";
      const origCheckObstacle = [
        "function checkObstacleAtXY(x,y,object, roomIsInSafeMode) {",
        "    var hasObstacle = false, hasRoad = false;",
        "    _.forEach(roomObjects, (i) => {",
        "        if (i.x != x || i.y != y) {",
        "            return;",
        "        }",
        "        if ((i.type == 'creep' || i.type == 'powerCreep') && !objects[i._id] && (!roomIsInSafeMode || roomIsInSafeMode != object.user || roomIsInSafeMode == object.user && object.user == i.user) ||",
        "            i.type != 'creep' && i.type != 'powerCreep' && _.contains(C.OBSTACLE_OBJECT_TYPES, i.type) ||",
        "            i.type == 'rampart' && !i.isPublic && i.user != object.user ||",
        "            i.type == 'constructionSite' && i.user == object.user && _.contains(C.OBSTACLE_OBJECT_TYPES,",
        "                i.structureType)) {",
        "            hasObstacle = true;",
        "            return false;",
        "        }",
        "        if(i.type == 'road') {",
        "            hasRoad = true;",
        "        }",
        "    });",
        "    if(hasObstacle) {",
        "        return true;",
        "    }",
        "    return utils.checkTerrain(roomTerrain, x, y, C.TERRAIN_MASK_WALL) && !hasRoad;",
        "",
        "}"
      ].join("\n");
      const fastCheckObstacle = [
        "function checkObstacleAtXY(x,y,object, roomIsInSafeMode) {",
        "    if (!_obstacleSet) _obstacleSet = new Set(C.OBSTACLE_OBJECT_TYPES);",
        "    var hasObstacle = false, hasRoad = false;",
        "    var cell = _byPos ? _byPos[x * 50 + y] : null;",
        "    if (cell) {",
        "        for (var ci = 0; ci < cell.length; ci++) {",
        "            var i = cell[ci];",
        "            if (!i) continue;",
        "            var t = i.type;",
        "            if ((t == 'creep' || t == 'powerCreep') && !objects[i._id] && (!roomIsInSafeMode || roomIsInSafeMode != object.user || roomIsInSafeMode == object.user && object.user == i.user) ||",
        "                t != 'creep' && t != 'powerCreep' && _obstacleSet.has(t) ||",
        "                t == 'rampart' && !i.isPublic && i.user != object.user ||",
        "                t == 'constructionSite' && i.user == object.user && _obstacleSet.has(i.structureType)) {",
        "                hasObstacle = true;",
        "                break;",
        "            }",
        "            if (t == 'road') hasRoad = true;",
        "        }",
        "    }",
        "    if (hasObstacle) return true;",
        "    return utils.checkTerrain(roomTerrain, x, y, C.TERRAIN_MASK_WALL) && !hasRoad;",
        "}"
      ].join("\n");
      const origCalcWeight = "    var totalCarry = _.sum(creep.store), weight = 0;";
      const fastCalcWeight =
        "    var totalCarry = 0, weight = 0; if (creep.store) { for (var _k in creep.store) totalCarry += creep.store[_k] || 0; }";
      const origInit = [
        "exports.init = function(_roomObjects, _roomTerrain) {",
        "    matrix = {};",
        "    objects = {};",
        "    affectedCnt = {};",
        "    roomObjects = _roomObjects;",
        "    roomTerrain = _roomTerrain;",
        "};"
      ].join("\n");
      const fastInit = [
        "exports.init = function(_roomObjects, _roomTerrain) {",
        "    matrix = {};",
        "    objects = {};",
        "    affectedCnt = {};",
        "    roomObjects = _roomObjects;",
        "    roomTerrain = _roomTerrain;",
        "    _byPos = null;",
        "    _hasPortal = false;",
        "};",
        "exports._hasPortal = function() { return _hasPortal; };",
        "exports._atPos = function(x, y) { return _byPos ? _byPos[x * 50 + y] : null; };"
      ].join("\n");
      const origCheckHead = "exports.check = function(roomIsInSafeMode) {\n    var newMatrix = {};";
      const fastCheckHead = [
        "exports.check = function(roomIsInSafeMode) {",
        "    _byPos = Object.create(null);",
        "    _hasPortal = false;",
        "    for (var _oid in roomObjects) {",
        "        var _o = roomObjects[_oid];",
        "        if (!_o) continue;",
        "        if (_o.type === 'portal') _hasPortal = true;",
        "        var _pk = _o.x * 50 + _o.y;",
        "        var _cell = _byPos[_pk];",
        "        if (_cell) _cell.push(_o); else _byPos[_pk] = [_o];",
        "    }",
        "    var newMatrix = {};"
      ].join("\n");
      const origExecCell = "    var cellObjects = _.filter(roomObjects, (i) => i.x == move.x && i.y == move.y);";
      const fastExecCell = "    var cellObjects = (_byPos && _byPos[move.x * 50 + move.y]) || [];";
      const origFatigue = "        fatigue = _(object.body).filter((i) => i.type != C.MOVE && i.type != C.CARRY).size();";
      const fastFatigue =
        "        fatigue = 0; for (var _bi = 0; _bi < object.body.length; _bi++) { var _bt = object.body[_bi].type; if (_bt !== C.MOVE && _bt !== C.CARRY) fatigue++; }";
      if (patched.includes(origCheckObstacle) && patched.includes(origInit) && patched.includes(origCheckHead)) {
        patched =
          hoistHeader +
          patched
            .replace(origCheckObstacle, fastCheckObstacle)
            .replace(origCalcWeight, fastCalcWeight)
            .replace(origInit, fastInit)
            .replace(origCheckHead, fastCheckHead)
            .replace(origExecCell, fastExecCell)
            .replace(origFatigue, fastFatigue)
            .replace("require('./_create-energy')", "_createEnergy")
            .replace("require('./creeps/_add-fatigue')", "_addFatigue");
      }
      return origCompile.call(this, patched, filename);
    }
    if (filename === creepTickPath) {
      let patched = content;
      const hoistHeader = [
        "const _addFatigue = require('./_add-fatigue');",
        "const _recalcBody = require('./_recalc-body');",
        "const _bornCreep = require('../spawns/_born-creep');",
        "const _die = require('./_die');",
        "const _dropWithoutSpace = require('./_drop-resources-without-space');"
      ].join("\n") + "\n";
      patched =
        hoistHeader +
        patched
          .replace("require('./_add-fatigue')(object, -2*moves, scope);", "_addFatigue(object, -2*moves, scope);")
          .replace("require('./_recalc-body')(object);", "_recalcBody(object);")
          .replace("require('../spawns/_born-creep')(spawn, object, scope);", "_bornCreep(spawn, object, scope);")
          .replace(/require\('\.\/_die'\)/g, "_die")
          .replace("require('./_drop-resources-without-space')(object, scope);", "_dropWithoutSpace(object, scope);")
          .replace(
            "var spawn = _.find(roomObjects, o => o.x == object.x && o.y == object.y && (o.type == 'spawn' || o.type == 'invaderCore'));",
            "var _sc = movement._atPos && movement._atPos(object.x, object.y); var spawn = _sc ? _sc.find(o => o && (o.type == 'spawn' || o.type == 'invaderCore')) : _.find(roomObjects, o => o.x == object.x && o.y == object.y && (o.type == 'spawn' || o.type == 'invaderCore'));"
          )
          .replace(
            "        if(object.ageTime) {",
            "        if(object.ageTime && (!movement._hasPortal || movement._hasPortal())) {"
          )
          .replace(
            "        if(!_.isEqual(object.actionLog, object._actionLog)) {\n            bulk.update(object, {actionLog: object.actionLog});\n        }",
            "        if(roomObjects[object._id] !== object && !_.isEqual(object.actionLog, object._actionLog)) {\n            bulk.update(object, {actionLog: object.actionLog});\n        }"
          );
      return origCompile.call(this, patched, filename);
    }
    if (filename === creepHarvestPath) {
      const patched = "const _drop = require('./drop');\n" + content.replace(/require\('\.\/drop'\)/g, "_drop");
      return origCompile.call(this, patched, filename);
    }
    if (filename === creepDropPath) {
      const patched =
        "const _createEnergy = require('../_create-energy');\n" +
        content.replace("require('../_create-energy')", "_createEnergy");
      return origCompile.call(this, patched, filename);
    }
    if (filename === labsIntentsPath) {
      const patched =
        [
          "const _boostCreep = require('./boost-creep');",
          "const _unboostCreep = require('./unboost-creep');",
          "const _runReaction = require('./run-reaction');",
          "const _reverseReaction = require('./reverse-reaction');"
        ].join("\n") +
        "\n" +
        content
          .replace("require('./boost-creep')", "_boostCreep")
          .replace("require('./unboost-creep')", "_unboostCreep")
          .replace("require('./run-reaction')", "_runReaction")
          .replace("require('./reverse-reaction')", "_reverseReaction");
      return origCompile.call(this, patched, filename);
    }
    if (filename === creepIntentsPath) {
      let patched = content;
      const origBlock = [
        "function checkPriorities(intents, name) {",
        "    return intents[name] && (!priorities[name] || !_.any(priorities[name], i => !!intents[i]));",
        "}",
        "",
        "module.exports = function(object, objectIntents, scope) {",
        "    for(const name of creepActions) {",
        "        // the creep is already dead (e.g. suicide), its remaining actions must not be processed",
        "        if(!scope.roomObjects[object._id]) {",
        "            return;",
        "        }",
        "        if(checkPriorities(objectIntents, name)) {",
        "            modules[name](object, objectIntents[name], scope);",
        "        }",
        "    }",
        "};"
      ].join("\n");
      const fastBlock = [
        "function checkPriorities(intents, name) {",
        "    if (!intents[name]) return false;",
        "    const pri = priorities[name];",
        "    if (!pri) return true;",
        "    for (let i = 0; i < pri.length; i++) {",
        "        if (intents[pri[i]]) return false;",
        "    }",
        "    return true;",
        "}",
        "",
        "module.exports = function(object, objectIntents, scope, onAction) {",
        "    for (let ai = 0; ai < creepActions.length; ai++) {",
        "        const name = creepActions[ai];",
        "        if (!scope.roomObjects[object._id]) {",
        "            return;",
        "        }",
        "        if (checkPriorities(objectIntents, name)) {",
        "            if (onAction) {",
        "                const before = object.store ? object.store.energy || 0 : 0;",
        "                modules[name](object, objectIntents[name], scope);",
        "                const after = object.store ? object.store.energy || 0 : 0;",
        "                if (after !== before) {",
        "                    onAction(object, name, after - before);",
        "                    if (name === 'transfer' && after < before) {",
        "                        const taker = scope.roomObjects[objectIntents.transfer.id];",
        "                        if (taker && taker.type === 'creep') onAction(taker, 'receive', before - after);",
        "                    }",
        "                }",
        "            } else {",
        "                modules[name](object, objectIntents[name], scope);",
        "            }",
        "        }",
        "    }",
        "};"
      ].join("\n");
      if (patched.includes(origBlock)) patched = patched.replace(origBlock, fastBlock);
      return origCompile.call(this, patched, filename);
    }
    if (filename === gamePath) {
      let patched = content;
      if (patched.includes("reg.spatial[i] = new Array(2500);")) {
        patched = patched.replace("reg.spatial[i] = new Array(2500);", "reg.spatial[i] = Object.create(null);");
      }
      if (patched.includes("_.extend(globals, jsonParse(jsonStringify(C)));")) {
        patched = patched.replace(
          "_.extend(globals, jsonParse(jsonStringify(C)));",
          "if (!globals.__fastConstInit) { _.extend(globals, jsonParse(jsonStringify(C))); globals.__fastConstInit = true; }"
        );
      }
      // 3. Hoist the 16 per-tick require('./<type>') calls out of makeGameObject.
      const makeBlock = [
        "        require('./rooms').make(runtimeData, intents, register, globals);",
        "        require('./rooms').makePos(register, globals);",
        "        require('./creeps').make(runtimeData, intents, register, globals);",
        "        require('./structures').make(runtimeData, intents, register, globals);",
        "        require('./sources').make(runtimeData, intents, register, globals);",
        "        require('./minerals').make(runtimeData, intents, register, globals);",
        "        require('./deposits').make(runtimeData, intents, register, globals);",
        "        require('./nukes').make(runtimeData, intents, register, globals);",
        "        require('./resources').make(runtimeData, intents, register, globals);",
        "        require('./flags').make(runtimeData, intents, register, globals);",
        "        require('./tombstones').make(runtimeData, intents, register, globals);",
        "        require('./construction-sites').make(runtimeData, intents, register, globals);",
        "        require('./path-finder').make(runtimeData, intents, register, globals);",
        "        require('./power-creeps').make(runtimeData, intents, register, globals);",
        "        require('./ruins').make(runtimeData, intents, register, globals);",
        "        require('./store').make(runtimeData, intents, register, globals);"
      ].join("\n");
      if (patched.includes("customPrototypes = require('./custom-prototypes'),") && patched.includes(makeBlock)) {
        const hoistedRequires = [
          "        customPrototypes = require('./custom-prototypes'),",
          "        _modRooms = require('./rooms'),",
          "        _modCreeps = require('./creeps'),",
          "        _modStructures = require('./structures'),",
          "        _modSources = require('./sources'),",
          "        _modMinerals = require('./minerals'),",
          "        _modDeposits = require('./deposits'),",
          "        _modNukes = require('./nukes'),",
          "        _modResources = require('./resources'),",
          "        _modFlags = require('./flags'),",
          "        _modTombstones = require('./tombstones'),",
          "        _modSites = require('./construction-sites'),",
          "        _modPathFinder = require('./path-finder'),",
          "        _modPowerCreeps = require('./power-creeps'),",
          "        _modRuins = require('./ruins'),",
          "        _modStore = require('./store'),"
        ].join("\n");
        const hoistedMake = [
          "        _modRooms.make(runtimeData, intents, register, globals);",
          "        _modRooms.makePos(register, globals);",
          "        _modCreeps.make(runtimeData, intents, register, globals);",
          "        _modStructures.make(runtimeData, intents, register, globals);",
          "        _modSources.make(runtimeData, intents, register, globals);",
          "        _modMinerals.make(runtimeData, intents, register, globals);",
          "        _modDeposits.make(runtimeData, intents, register, globals);",
          "        _modNukes.make(runtimeData, intents, register, globals);",
          "        _modResources.make(runtimeData, intents, register, globals);",
          "        _modFlags.make(runtimeData, intents, register, globals);",
          "        _modTombstones.make(runtimeData, intents, register, globals);",
          "        _modSites.make(runtimeData, intents, register, globals);",
          "        _modPathFinder.make(runtimeData, intents, register, globals);",
          "        _modPowerCreeps.make(runtimeData, intents, register, globals);",
          "        _modRuins.make(runtimeData, intents, register, globals);",
          "        _modStore.make(runtimeData, intents, register, globals);"
        ].join("\n");
        patched = patched
          .replace("        customPrototypes = require('./custom-prototypes'),", hoistedRequires)
          .replace(makeBlock, hoistedMake);
      }
      return origCompile.call(this, patched, filename);
    }
    return origCompile.call(this, content, filename);
  };
}

const engineUtils = require("@screeps/engine/src/utils");
const gameEngine = require("@screeps/engine/src/game/game");

// Real @screeps/engine processor modules
const movement = require("@screeps/engine/src/processor/intents/movement");
const calcSpawns = require("@screeps/engine/src/processor/intents/_calc_spawns");
const roomIntents = require("@screeps/engine/src/processor/intents/room/intents");
const creepIntents = require("@screeps/engine/src/processor/intents/creeps/intents");
const spawnIntents = require("@screeps/engine/src/processor/intents/spawns/intents");
const linkIntents = require("@screeps/engine/src/processor/intents/links/intents");
const towerIntents = require("@screeps/engine/src/processor/intents/towers/intents");
const invaderPretick = require("@screeps/engine/src/processor/intents/creeps/invaders/pretick");
const labIntents = require("@screeps/engine/src/processor/intents/labs/intents");
const keeperPretick = require("@screeps/engine/src/processor/intents/creeps/keepers/pretick");
const marketProcessor = require("@screeps/engine/src/processor/global-intents/market");
const terminalSend = require("@screeps/engine/src/processor/intents/terminal/send");
const corePretick = require("@screeps/engine/src/processor/intents/invader-core/pretick");
const coreIntents = require("@screeps/engine/src/processor/intents/invader-core/intents");
const controllerUnclaim = require("@screeps/engine/src/processor/intents/controllers/unclaim");
const controllerSafeMode = require("@screeps/engine/src/processor/intents/controllers/activateSafeMode");

const tickHandlers = {
  energy: require("@screeps/engine/src/processor/intents/energy/tick"),
  source: require("@screeps/engine/src/processor/intents/sources/tick"),
  mineral: require("@screeps/engine/src/processor/intents/minerals/tick"),
  extractor: require("@screeps/engine/src/processor/intents/extractors/tick"),
  creep: require("@screeps/engine/src/processor/intents/creeps/tick"),
  spawn: require("@screeps/engine/src/processor/intents/spawns/tick"),
  extension: require("@screeps/engine/src/processor/intents/extensions/tick"),
  road: require("@screeps/engine/src/processor/intents/roads/tick"),
  constructionSite: require("@screeps/engine/src/processor/intents/construction-sites/tick"),
  link: require("@screeps/engine/src/processor/intents/links/tick"),
  tower: require("@screeps/engine/src/processor/intents/towers/tick"),
  controller: require("@screeps/engine/src/processor/intents/controllers/tick"),
  keeperLair: require("@screeps/engine/src/processor/intents/keeper-lairs/tick"),
  invaderCore: require("@screeps/engine/src/processor/intents/invader-core/tick"),
  container: require("@screeps/engine/src/processor/intents/containers/tick"),
  terminal: require("@screeps/engine/src/processor/intents/terminal/tick"),
  lab: require("@screeps/engine/src/processor/intents/labs/tick"),
  tombstone: require("@screeps/engine/src/processor/intents/tombstones/tick"),
  ruin: require("@screeps/engine/src/processor/intents/ruins/tick")
};

const USER_ID = "bot";
/** The engine's own ids: creeps of user "2" are run by its invader AI. */
const INVADER_ID = "2";
const KEEPER_ID = "3";
const FREE_METHODS = { say: true, pull: true };
const INTENT_CPU = 0.2;

/** Minimum raw GCL progress required to reach `level` (matches @screeps/engine calcNeededGcl). */
function gclForLevel(level) {
  const n = Math.floor(Number(level) || 1);
  return n <= 1 ? 0 : engineUtils.calcNeededGcl(n);
}

/** Convert a 50-string layout ('.', '#', '~', or '0'/'1'/'2') into a 2500-byte Uint8Array. */
function parseTerrain(terrain) {
  const arr = new Uint8Array(2500);
  if (terrain instanceof Uint8Array && terrain.length === 2500) {
    arr.set(terrain);
    return arr;
  }
  const str = Array.isArray(terrain) ? terrain.join("") : String(terrain);
  for (let i = 0; i < 2500; i++) {
    const ch = str.charCodeAt(i);
    // '0','1','2','3'
    if (ch >= 48 && ch <= 51) arr[i] = ch - 48;
    // '#' = wall, '~' = swamp, '.' = plain
    else if (ch === 35) arr[i] = C.TERRAIN_MASK_WALL;
    else if (ch === 126) arr[i] = C.TERRAIN_MASK_SWAMP;
    else arr[i] = 0;
  }
  return arr;
}

function terrainToString(arr) {
  let out = "";
  for (let i = 0; i < 2500; i++) out += String(arr[i]);
  return out;
}

/** `arr` with its controller in rock, as real rooms have it, if it stood in the open (test/sim/controllerRock.js). */
function seated(arr, objects) {
  const isWall = (x, y) => (arr[y * 50 + x] & C.TERRAIN_MASK_WALL) !== 0;
  for (const { x, y } of controllerRock(isWall, objects)) arr[y * 50 + x] = C.TERRAIN_MASK_WALL;
  return arr;
}

function makeRoomObject(roomName, spec, gameTime, userId, terrain) {
  const id = spec._id || fastDriver.makeId();
  const base = { _id: id, room: roomName, x: spec.x, y: spec.y, type: spec.type };
  switch (spec.type) {
    case "controller":
      return {
        ...base,
        level: spec.level || 0,
        progress: spec.progress || 0,
        downgradeTime: spec.downgradeTime || (spec.level ? gameTime + (C.CONTROLLER_DOWNGRADE[spec.level] || 20000) : null),
        user: spec.owned ? userId : spec.user || null,
        safeMode: spec.safeMode || null,
        safeModeAvailable: spec.safeModeAvailable !== undefined ? spec.safeModeAvailable : 1,
        safeModeCooldown: spec.safeModeCooldown || null,
        reservation: spec.reservation || null
      };
    case "source":
      return {
        ...base,
        energy: spec.energy !== undefined ? spec.energy : C.SOURCE_ENERGY_CAPACITY,
        energyCapacity: spec.energyCapacity !== undefined ? spec.energyCapacity : C.SOURCE_ENERGY_CAPACITY,
        ticksToRegeneration: C.ENERGY_REGEN_TIME,
        invaderHarvested: 0
      };
    case "mineral": {
      const density = spec.density || C.DENSITY_HIGH;
      return { ...base, mineralAmount: C.MINERAL_DENSITY[density], ...spec, density };
    }
    case "spawn":
      return {
        ...base,
        name: spec.name || "Spawn1",
        user: spec.user || userId,
        hits: C.SPAWN_HITS,
        hitsMax: C.SPAWN_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 300 },
        storeCapacityResource: { energy: C.SPAWN_ENERGY_CAPACITY },
        spawning: null,
        notifyWhenAttacked: true
      };
    case "extension": {
      const level = spec.level || 2;
      return {
        ...base,
        user: spec.user || userId,
        hits: C.EXTENSION_HITS,
        hitsMax: C.EXTENSION_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0 },
        storeCapacityResource: { energy: C.EXTENSION_ENERGY_CAPACITY[level] || 50 },
        notifyWhenAttacked: true
      };
    }
    case "container":
      return {
        ...base,
        hits: C.CONTAINER_HITS,
        hitsMax: C.CONTAINER_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0 },
        storeCapacity: C.CONTAINER_CAPACITY,
        nextDecayTime: gameTime + (spec.freezeDecay ? 1e9 : C.CONTAINER_DECAY_TIME_OWNED),
        notifyWhenAttacked: true
      };
    case "storage":
      return {
        ...base,
        user: spec.user || userId,
        hits: C.STORAGE_HITS,
        hitsMax: C.STORAGE_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0, ...spec.store },
        storeCapacity: C.STORAGE_CAPACITY,
        notifyWhenAttacked: true
      };
    case "link":
      return {
        ...base,
        user: spec.user || userId,
        hits: C.LINK_HITS,
        hitsMax: C.LINK_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0 },
        storeCapacityResource: { energy: C.LINK_CAPACITY },
        cooldown: 0,
        notifyWhenAttacked: true
      };
    case "extractor":
      return {
        ...base,
        user: spec.owned ? userId : spec.user,
        hits: C.EXTRACTOR_HITS,
        hitsMax: C.EXTRACTOR_HITS,
        cooldown: 0,
        notifyWhenAttacked: true
      };
    case "tower":
      return {
        ...base,
        user: spec.user || userId,
        hits: C.TOWER_HITS,
        hitsMax: C.TOWER_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0 },
        storeCapacityResource: { energy: C.TOWER_CAPACITY },
        notifyWhenAttacked: true
      };
    case "terminal":
      return {
        ...base,
        user: spec.user || userId,
        hits: C.TERMINAL_HITS,
        hitsMax: C.TERMINAL_HITS,
        store: { energy: spec.energy !== undefined ? spec.energy : 0, ...spec.store },
        storeCapacity: C.TERMINAL_CAPACITY,
        notifyWhenAttacked: true
      };
    case "lab": {
      const mineral = Object.keys(spec.store || {}).find(r => r !== "energy" && spec.store[r] > 0);
      return {
        ...base,
        user: spec.user || userId,
        hits: C.LAB_HITS,
        hitsMax: C.LAB_HITS,
        store: { energy: 0, ...spec.store },
        storeCapacity: mineral ? null : C.LAB_ENERGY_CAPACITY + C.LAB_MINERAL_CAPACITY,
        storeCapacityResource: {
          energy: C.LAB_ENERGY_CAPACITY,
          ...(mineral ? { [mineral]: C.LAB_MINERAL_CAPACITY } : {})
        },
        cooldownTime: 0,
        notifyWhenAttacked: true
      };
    }
    case "observer":
      return {
        ...base,
        user: spec.user || userId,
        hits: spec.hits !== undefined ? spec.hits : C.OBSERVER_HITS,
        hitsMax: C.OBSERVER_HITS,
        observeRoom: spec.observeRoom || null,
        notifyWhenAttacked: true
      };
    case "invaderCore":
      return {
        ...base,
        user: INVADER_ID,
        level: spec.level || 0,
        hits: C.INVADER_CORE_HITS,
        hitsMax: C.INVADER_CORE_HITS
      };
    case "road": {
      let defaultHitsMax = C.ROAD_HITS;
      if (terrain) {
        const code = terrain[spec.y * 50 + spec.x];
        if (code & C.TERRAIN_MASK_SWAMP) defaultHitsMax *= C.CONSTRUCTION_COST_ROAD_SWAMP_RATIO;
        if (code & C.TERRAIN_MASK_WALL) defaultHitsMax *= C.CONSTRUCTION_COST_ROAD_WALL_RATIO;
      }
      const hitsMax = spec.hitsMax !== undefined ? spec.hitsMax : defaultHitsMax;
      return {
        ...base,
        hits: spec.hits !== undefined ? spec.hits : hitsMax,
        hitsMax,
        nextDecayTime: gameTime + C.ROAD_DECAY_TIME
      };
    }
    case "energy":
      return {
        ...base,
        resourceType: "energy",
        energy: spec.amount !== undefined ? spec.amount : spec.energy || 100
      };
    case "constructionSite": {
      const total = C.CONSTRUCTION_COST[spec.structureType] || 1000;
      return {
        ...base,
        user: spec.user || userId,
        structureType: spec.structureType,
        progress: spec.progress || 0,
        progressTotal: total,
        name: spec.name
      };
    }
    case "creep": {
      const bodyArr = (spec.body || ["work", "carry", "move"]).map(t =>
        typeof t === "string" ? { type: t, hits: 100 } : t
      );
      const carry = bodyArr.filter(p => p.type === "carry").length;
      return {
        ...base,
        name: spec.name || `c_${id.slice(-6)}`,
        user: spec.user || userId,
        body: bodyArr,
        hits: bodyArr.length * 100,
        hitsMax: bodyArr.length * 100,
        store: { energy: spec.energy || 0 },
        storeCapacity: carry * C.CARRY_CAPACITY,
        ageTime: gameTime + (spec.ttl !== undefined ? spec.ttl : C.CREEP_LIFE_TIME),
        fatigue: 0,
        spawning: false,
        notifyWhenAttacked: true
      };
    }
    default:
      return { ...base, ...spec };
  }
}

class FastSim {
  /**
   * @param {object} opts
   * @param {string} [opts.botFile] Path to compiled bot JS (default dist/main.js)
   * @param {string} [opts.botCode] Raw JS code string (alternative to botFile)
   * @param {boolean} [opts.strictMemory=false] Enable JSON round-trip of Memory each tick
   * @param {boolean} [opts.logConsole=false] Forward bot console.log to stdout
   * @param {boolean} [opts.fog=false] Show the bot only rooms holding something of its own, as the live server does
   * @param {boolean} [opts.realBorders=true] Enforce native border pathfinding rules (pass false to opt out)
   * @param {boolean} [opts.deterministicCpu=true] Report only intent CPU from Game.cpu.getUsed() (pass false to include wall-clock ms)
   * @param {number} [opts.cpuLimit=500] What the bot is told its CPU limit is
   * @param {number} [opts.bucket=10000] What it is told its bucket holds
   */
  constructor(opts = {}) {
    fastDriver.resetIds();
    fastDriver.setRealBorders(opts.realBorders !== false);
    this.gameTime = 1;
    this.strictMemory = !!opts.strictMemory;
    this.logConsole = !!opts.logConsole;
    this.fog = !!opts.fog;
    this.deterministicCpu = opts.deterministicCpu !== false;
    this.observedRooms = new Set();
    this.cpuLimit = opts.cpuLimit !== undefined ? opts.cpuLimit : 500;
    this.bucket = opts.bucket !== undefined ? opts.bucket : 10000;
    /** Set by test/sim/twoShards.js: { name, limits, inter, send(creep, destination) }. */
    this.shard = null;
    this.eventLogs = {};
    /** Another player's code: (creep, roomObjects) => its intents this tick. */
    this.strangers = null;
    /** Another player's towers: (towers, roomObjects, gameTime) => ({ [towerId]: { attack|heal|repair: { id } } }). */
    this.strangerTowers = null;
    this.consoleLines = [];
    this.errors = [];
    this.intentCpuTotal = 0;
    this.wallMsTotal = 0;
    this.ticksRun = 0;
    this.auditEnabled = !!opts.audit;
    this.audit = {};
    this.testMode = !!opts.testMode; // Skip expensive cross-room ops for scenario perf testing

    this.codeModules = {
      main: opts.botCode !== undefined
        ? opts.botCode
        : fs.readFileSync(opts.botFile || path.resolve(__dirname, "../../dist/main.js"), "utf8")
    };
    this.codeTimestamp = crypto.createHash("sha1").update(this.codeModules.main).digest("hex");

    const startGcl =
      opts.initialGcl !== undefined
        ? Number(opts.initialGcl)
        : opts.gclLevel !== undefined
          ? gclForLevel(opts.gclLevel)
          : 0;

    this.user = {
      _id: USER_ID,
      username: "DarkPhoenix",
      cpu: 100,
      gcl: startGcl,
      rooms: [],
      power: 0,
      money: 0,
      resources: {}
    };
    /** Orders by id, prices in thousandths of a credit as the server keeps them. */
    this.marketOrders = {};
    this.incoming = [];
    this.outgoing = [];
    this.marketHistory = { all: [] };
    /** Terminals of trading partners, in rooms the bot cannot see. */
    this.farTerminals = {};
    this.users = {
      [USER_ID]: this.user,
      [INVADER_ID]: { _id: INVADER_ID, username: "Invader" },
      [KEEPER_ID]: { _id: KEEPER_ID, username: "Source Keeper" }
    };
    this.rooms = {};
    this.roomObjects = {};
    this.staticTerrainData = {};
    this.terrainStrings = {};
    this.roomInfo = {};
    this._accessibleRoomsJson = "{}";
    this._gridData = {};
    this._roomMetaDirty = true;

    // Persistent in-process Memory object (skips JSON serialize/parse unless strictMemory)
    this.memoryData = {};
    this.memoryJson = "{}";

    // Persistent sandbox globals (preserves module-level caches across ticks, like real Screeps)
    this.globals = Object.create(null);
    this.globals.Object = Object;
    this.globals.Array = Array;
    this.globals.Map = Map;
    this.globals.Set = Set;
    this.globals.WeakMap = WeakMap;
    this.globals.WeakSet = WeakSet;
    this.globals.Math = Math;
    this.globals.Date = Date;
    this.globals.JSON = JSON;
    this.globals.Number = Number;
    this.globals.String = String;
    this.globals.Boolean = Boolean;
    this.globals.RegExp = RegExp;
    this.globals.Error = Error;
    this.globals.TypeError = TypeError;
    this.globals.RangeError = RangeError;
    this.globals.SyntaxError = SyntaxError;
    this.globals.Uint8Array = Uint8Array;
    this.globals.Uint16Array = Uint16Array;
    this.globals.Uint32Array = Uint32Array;
    this.globals.Int16Array = Int16Array;
    this.globals.Int32Array = Int32Array;
    this.globals.Float32Array = Float32Array;
    this.globals.Float64Array = Float64Array;
    this.globals.Buffer = Buffer;
    this.globals.parseInt = parseInt;
    this.globals.parseFloat = parseFloat;
    this.globals.isNaN = isNaN;
    this.globals.isFinite = isFinite;
    this.globals.global = this.globals;
    this.globals.__vmContext = vm.createContext(this.globals);

    this.fakeConsole = {
      log: (...args) => {
        const line = args.map(a => (typeof a === "string" ? a : String(a))).join(" ");
        this.consoleLines.push(line);
        if (this.logConsole) console.log(`[t${this.gameTime}]`, line);
      },
      error: (...args) => {
        const line = args.map(a => (typeof a === "string" ? a : String(a))).join(" ");
        this.errors.push(line);
        if (this.logConsole) console.error(`[t${this.gameTime}]`, line);
      },
      warn: (...args) => this.fakeConsole.log(...args),
      commandResult: () => {}
    };
  }

  /** Set the bot account's raw GCL to the threshold for `level` (syncing both sim.user and sim.users[bot]). */
  setGclLevel(level) {
    const gcl = gclForLevel(level);
    this.user.gcl = gcl;
    if (this.users[USER_ID] && this.users[USER_ID] !== this.user) this.users[USER_ID].gcl = gcl;
    return gcl;
  }

  /** Recompute user.rooms from controllers owned by USER_ID so claimController enforces GCL accurately. */
  _syncUserRooms() {
    const rooms = [];
    const seen = new Set();
    for (const id in this.roomObjects) {
      const o = this.roomObjects[id];
      if (o && o.type === "controller" && o.user === USER_ID && !seen.has(o.room)) {
        seen.add(o.room);
        rooms.push(o.room);
      }
    }
    this.user.rooms = rooms;
    if (this.users[USER_ID] && this.users[USER_ID] !== this.user) this.users[USER_ID].rooms = rooms;
    return rooms;
  }

  addRoom(roomName, terrain, objects = []) {
    const arr = seated(parseTerrain(terrain), objects);
    this.staticTerrainData[roomName] = arr;
    this.terrainStrings[roomName] = terrainToString(arr);
    this.rooms[roomName] = { _id: roomName, status: "normal" };
    this.roomInfo[roomName] = {};
    this._roomMetaDirty = true;

    const added = [];
    for (const spec of objects) {
      const obj = makeRoomObject(roomName, spec, this.gameTime, USER_ID, arr);
      this.roomObjects[obj._id] = obj;
      added.push(obj);
    }
    this._syncUserRooms();
    fastDriver.setTerrainMap(this.staticTerrainData);
    return added;
  }

  /** Put more objects into a standing room. */
  addRoomObjects(roomName, objects) {
    return objects.map(spec => {
      const obj = makeRoomObject(roomName, spec, this.gameTime, USER_ID);
      this.roomObjects[obj._id] = obj;
      return obj;
    });
  }

  /** Load a test/integration/scenario/Scenario object directly into FastSim. */
  loadScenario(scenario) {
    for (const room of scenario.rooms) {
      const objects = [];
      const isBotRoom = scenario.bot && scenario.bot.room === room.name;
      for (const o of room.objects || []) {
        const copy = { ...o };
        if (isBotRoom && copy.type === "controller") {
          copy.owned = true;
          copy.level = (scenario.state && scenario.state.controller && scenario.state.controller.level) || 1;
          copy.progress = (scenario.state && scenario.state.controller && scenario.state.controller.progress) || 0;
        }
        objects.push(copy);
      }
      if (isBotRoom) {
        objects.push({ type: "spawn", name: "Spawn1", x: scenario.bot.x, y: scenario.bot.y, energy: 300 });
      }
      if (scenario.state && scenario.state.structures) {
        for (const s of scenario.state.structures) {
          if (s.room === room.name) {
            objects.push({
              ...s,
              level: (scenario.state.controller && scenario.state.controller.level) || 1
            });
          }
        }
      }
      this.addRoom(room.name, room.terrain, objects);
    }
    if (scenario.state && scenario.state.creeps) {
      for (const c of scenario.state.creeps) {
        const obj = makeRoomObject(c.room, { ...c, type: "creep" }, this.gameTime, USER_ID);
        this.roomObjects[obj._id] = obj;
        if (c.memory) {
          this.memoryData.creeps = this.memoryData.creeps || {};
          this.memoryData.creeps[obj.name] = c.memory;
        }
      }
    }
  }

  _makeIntents() {
    const list = Object.create(null);
    const intents = {
      list,
      cpu: 0,
      set(id, name, data) {
        list[id] = list[id] || Object.create(null);
        if (!FREE_METHODS[name] && !list[id][name]) intents.cpu += INTENT_CPU;
        list[id][name] = data;
      },
      push(name, data, maxLen) {
        list[name] = list[name] || [];
        if (maxLen && list[name].length >= maxLen) return false;
        list[name].push(data);
        intents.cpu += INTENT_CPU;
        return true;
      },
      pushByName(id, name, data, maxLen) {
        list[id] = list[id] || Object.create(null);
        list[id][name] = list[id][name] || [];
        if (maxLen && list[id][name].length >= maxLen) return false;
        list[id][name].push(data);
        intents.cpu += INTENT_CPU;
        return true;
      },
      removeNamed(id, name, subName) {
        if (list[id] && list[id][name]) delete list[id][name][subName];
      }
    };
    return intents;
  }

  get credits() {
    return this.user.money / 1000;
  }

  /** Put another player's order on the market. Returns its id. */
  addOrder({ type, resourceType, price, amount, roomName }) {
    const _id = fastDriver.makeId();
    this.marketOrders[_id] = {
      _id, type, resourceType, roomName, price: Math.round(price * 1000),
      amount, remainingAmount: amount, totalAmount: amount, created: this.gameTime, active: true
    };
    if (!this.farTerminals[roomName]) {
      this.farTerminals[roomName] = { _id: fastDriver.makeId(), type: "terminal", room: roomName, store: { energy: 0 } };
    }
    return _id;
  }

  /** Another player sells `amount` into one of our buy orders. Returns the units that changed hands. */
  sellInto(orderId, amount) {
    const order = this.marketOrders[orderId];
    const desk = Object.values(this.roomObjects).find(o => o.type === "terminal" && o.room === order.roomName);
    const units = Math.min(amount, order.remainingAmount, Math.floor(this.user.money / order.price));
    if (!desk || units <= 0) return 0;
    order.remainingAmount -= units;
    this.user.money -= units * order.price;
    desk.store[order.resourceType] = (desk.store[order.resourceType] || 0) + units;
    this.incoming.unshift({
      _id: fastDriver.makeId(), time: this.gameTime - 1, resourceType: order.resourceType, amount: units,
      from: "E9N9", to: order.roomName, order: { id: orderId, type: "buy", price: order.price / 1000 }
    });
    this.incoming.length = Math.min(this.incoming.length, 100);
    return units;
  }

  /** Another player buys `amount` from one of our sell orders. Returns the units that changed hands. */
  buyFrom(orderId, amount) {
    const order = this.marketOrders[orderId];
    if (!order || order.type !== "sell" || !order.active || !order.user) return 0;
    const desk = Object.values(this.roomObjects).find(o => o.type === "terminal" && o.room === order.roomName);
    if (!desk || !desk.store) return 0;
    const available = desk.store[order.resourceType] || 0;
    const units = Math.min(amount, order.remainingAmount, available);
    if (units <= 0) return 0;
    order.remainingAmount -= units;
    desk.store[order.resourceType] = available - units;
    this.user.money += units * order.price;
    this.outgoing.unshift({
      _id: fastDriver.makeId(), time: this.gameTime - 1, resourceType: order.resourceType, amount: units,
      from: order.roomName, to: "E9N9", order: { id: orderId, type: "sell", price: order.price / 1000 }
    });
    this.outgoing.length = Math.min(this.outgoing.length, 100);
    return units;
  }

  /** What `resourceType` traded for on each of the last days. */
  setHistory(resourceType, prices) {
    const volume = resourceType.length === 1 || resourceType === "energy" ? 500000 : 5000;
    const days = prices.map((avgPrice, i) => ({
      resourceType, date: `2026-01-${String(i + 1).padStart(2, "0")}`, transactions: 10, volume, avgPrice, stddevPrice: 0
    }));
    this.marketHistory[resourceType] = days;
    this.marketHistory.all = this.marketHistory.all.filter(d => d.resourceType !== resourceType).concat(days);
  }

  _marketView() {
    const orders = { all: {} };
    const myOrders = [];
    for (const order of Object.values(this.marketOrders)) {
      if (order.user === USER_ID) myOrders.push({ ...order });
      if (!order.active) continue;
      const { _id, ...rest } = order;
      const shown = { ...rest, id: _id };
      (orders[order.resourceType] = orders[order.resourceType] || {})[_id] = shown;
      orders.all[_id] = shown;
    }
    return { orders, myOrders, history: this.marketHistory };
  }

  _processMarket(globalIntents) {
    const terminals = Object.values(this.roomObjects).filter(o => o.type === "terminal");
    if (terminals.length === 0) return;
    const sent = {};
    for (const name of ["createOrder", "changeOrderPrice", "extendOrder", "cancelOrder", "deal"]) {
      const list = globalIntents && globalIntents[name];
      if (!list) continue;
      sent[name] = list.map(i => ({
        ...i,
        ...(i.price ? { price: Math.round(i.price * 1000) } : {}),
        ...(i.newPrice ? { newPrice: Math.round(i.newPrice * 1000) } : {})
      }));
    }
    const sink = () => fastDriver.makeBulk({});
    marketProcessor({
      orders: Object.values(this.marketOrders),
      userIntents: [{ user: USER_ID, intents: sent }],
      usersById: this.users,
      gameTime: this.gameTime,
      roomObjectsByType: { terminal: [...terminals, ...Object.values(this.farTerminals)] },
      bulkObjects: fastDriver.makeBulk(this.roomObjects),
      bulkUsers: fastDriver.makeBulk(this.users),
      bulkTransactions: sink(),
      bulkUsersMoney: sink(),
      bulkUsersResources: sink(),
      bulkMarketOrders: fastDriver.makeBulk(this.marketOrders),
      bulkMarketIntershardOrders: sink()
    });
    for (const [id, order] of Object.entries(this.marketOrders)) {
      if (!order.user && order.remainingAmount <= 0) delete this.marketOrders[id];
      delete order._skip;
    }
  }

  _makeMemoryBridge() {
    const sim = this;
    const rawMemory = {
      _parsed: null,
      segments: {},
      foreignSegment: null,
      interShardSegment: null,
      get() {
        return sim.strictMemory ? sim.memoryJson : JSON.stringify(sim.memoryData);
      },
      set(val) {
        sim.memoryJson = String(val);
        sim.memoryData = JSON.parse(sim.memoryJson || "{}");
      },
      setActiveSegments() {},
      setPublicSegments() {},
      setDefaultPublicSegment() {},
      setActiveForeignSegment() {},
      getShardSegment() { return null; }
    };
    return rawMemory;
  }

  /**
   * runtimeData.userObjects - this user's own objects, by id. The real driver
   * builds it with a `{user: userId}` query over rooms.objects
   * (@screeps/driver/lib/runtime/data.js); game.js reads it to decide
   * Game.creeps/structures/spawns membership and the per-room registers, so
   * omitting it throws inside makeGameObject. O(N) per tick, same order as the
   * bucketing pass in _processRooms.
   */
  _buildUserObjects() {
    const out = Object.create(null);
    const ids = Object.keys(this.roomObjects);
    for (let i = 0; i < ids.length; i++) {
      const obj = this.roomObjects[ids[i]];
      if (obj && obj.user === USER_ID) out[ids[i]] = obj;
    }
    return out;
  }

  /** Last tick's events by room, turned into text only if the bot reads them. */
  _eventLogView() {
    const view = {};
    for (const [room, events] of Object.entries(this.eventLogs)) {
      Object.defineProperty(view, room, { enumerable: true, get: () => JSON.stringify(events) });
    }
    return view;
  }

  /** What the bot may see this tick. */
  _view() {
    if (!this.fog) return { rooms: this.rooms, roomObjects: this.roomObjects };
    const rooms = {};
    const all = Object.values(this.roomObjects);
    for (const o of all) if (o && o.user === USER_ID && this.rooms[o.room]) rooms[o.room] = this.rooms[o.room];
    for (const r of this.observedRooms) if (this.rooms[r]) rooms[r] = this.rooms[r];
    const roomObjects = {};
    for (const o of all) if (o && rooms[o.room]) roomObjects[o._id] = o;
    return { rooms, roomObjects };
  }

  tick() {
    // The driver holds one terrain map, and two shards have rooms of the same name.
    if (this.shard) fastDriver.setTerrainMap(this.staticTerrainData);
    const t0 = process.hrtime.bigint();
    const intents = this._makeIntents();
    const rawMemory = this._makeMemoryBridge();

    const getUsedCpu = () => {
      if (this.deterministicCpu) return intents.cpu;
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      return ms + intents.cpu;
    };

    if (this._roomMetaDirty) {
      const accessibleMap = {};
      const gridData = {};
      for (const r of Object.keys(this.rooms)) {
        accessibleMap[r] = { status: "normal" };
        const t = this.staticTerrainData[r];
        let top = false, bottom = false, left = false, right = false;
        for (let i = 0; i < 50; i++) {
          if (!(t[i] & C.TERRAIN_MASK_WALL)) top = true;
          if (!(t[49 * 50 + i] & C.TERRAIN_MASK_WALL)) bottom = true;
          if (!(t[i * 50] & C.TERRAIN_MASK_WALL)) left = true;
          if (!(t[i * 50 + 49] & C.TERRAIN_MASK_WALL)) right = true;
        }
        const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r);
        if (m) {
          const x = m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]);
          const y = m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4]);
          gridData[`${x},${y}`] = { t: top, b: bottom, l: left, r: right };
        }
      }
      this._accessibleRoomsJson = JSON.stringify(accessibleMap);
      this._gridData = gridData;
      this._roomMetaDirty = false;
    }

    const runtimeData = {
      time: this.gameTime,
      cpu: this.cpuLimit,
      cpuBucket: this.bucket,
      user: this.user,
      users: this.users,
      ...this._view(),
      userObjects: this._buildUserObjects(),
      staticTerrainData: this.staticTerrainData,
      accessibleRooms: this._accessibleRoomsJson,
      mapGrid: { gridData: this._gridData },
      roomStatusData: { closed: {}, novice: {}, respawn: {} },
      flags: [],
      userPowerCreeps: {},
      userCodeTimestamp: this.codeTimestamp,
      terminalConnectivity: {},
      transactions: {
        incoming: this.incoming.map(t => ({ ...t })),
        outgoing: this.outgoing.map(t => ({ ...t }))
      },
      roomEventLog: this._eventLogView(),
      market: this._marketView()
    };

    // Build Game using the real @screeps/engine game API
    gameEngine.init(
      this.globals,
      this.codeModules,
      runtimeData,
      intents,
      rawMemory,
      this.fakeConsole,
      null,
      Infinity,
      getUsedCpu
    );

    // Fast path: hand the bot our live Memory object directly (no JSON round-trip)
    if (!this.strictMemory) {
      Object.defineProperty(this.globals, "Memory", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: this.memoryData
      });
    }

    if (this.shard) {
      this.globals.Game.shard = { name: this.shard.name, type: "normal", ptr: false };
      this.globals.Game.cpu.shardLimits = { ...this.shard.limits };
      this.globals.Game.cpu.setShardLimits = this.shard.setLimits;
      this.globals.InterShardMemory = this.shard.inter;
    }

    // Run bot loop
    try {
      gameEngine.run(USER_ID);
    } catch (err) {
      this.errors.push(err && err.stack ? err.stack : String(err));
      if (this.logConsole) console.error(`[t${this.gameTime}] BOT ERROR:`, err);
    }

    if (this.strictMemory && rawMemory._parsed) {
      this.memoryJson = JSON.stringify(rawMemory._parsed);
    }

    const botWallMs = Number(process.hrtime.bigint() - t0) / 1e6;
    this.wallMsTotal += botWallMs;
    this.intentCpuTotal += intents.cpu;

    // Process intents and tick every room using REAL @screeps/engine processor modules
    this._processRooms(intents.list);
    this._processMarket(intents.list.global);

    this.gameTime += 1;
    this.ticksRun += 1;
    return { tick: this.gameTime - 1, intentCpu: intents.cpu, wallMs: botWallMs };
  }

  _processRooms(intentList) {
    this.observedRooms = new Set();
    const bulk = fastDriver.makeBulk(this.roomObjects);
    const bulkUsers = fastDriver.makeBulk(this.users);
    const bulkFlags = fastDriver.makeBulk({});
    const bulkUsersPowerCreeps = fastDriver.makeBulk({});
    const stats = fastDriver.getRoomStatsUpdater();

    // Bucket roomObjects once per tick: O(N) instead of O(R * N).
    const objectsByRoom = Object.create(null);
    const roomNames = Object.keys(this.rooms);
    for (let i = 0; i < roomNames.length; i++) objectsByRoom[roomNames[i]] = Object.create(null);
    const allCreeps = [];
    const allObjIds = Object.keys(this.roomObjects);
    for (let i = 0; i < allObjIds.length; i++) {
      const id = allObjIds[i];
      const obj = this.roomObjects[id];
      if (!obj) continue;
      if (obj.type === "creep") allCreeps.push(obj);
      const bucket = objectsByRoom[obj.room];
      if (bucket) bucket[id] = obj;
    }

    // Bucket intents once per tick: O(I) instead of O(R * I).
    const intentsByRoom = Object.create(null);
    const roomGlobalIntents = intentList.room || null;
    const intentIds = Object.keys(intentList);
    for (let i = 0; i < intentIds.length; i++) {
      const objectId = intentIds[i];
      if (objectId === "room") continue;
      const obj = this.roomObjects[objectId];
      if (!obj) continue;
      let rb = intentsByRoom[obj.room];
      if (!rb) {
        rb = [];
        intentsByRoom[obj.room] = rb;
      }
      rb.push(objectId);
    }

    for (let ri = 0; ri < roomNames.length; ri++) {
      const roomName = roomNames[ri];
      const roomObjects = objectsByRoom[roomName];
      const roomSpawns = [];
      const roomExtensions = [];
      let roomController = null;

      const roomObjIds = Object.keys(roomObjects);
      for (let oi = 0; oi < roomObjIds.length; oi++) {
        const obj = roomObjects[roomObjIds[oi]];
        if (!obj) continue;
        if (obj.type === "creep") {
          obj._actionLog = obj.actionLog;
          obj._ticksToLive = obj.ageTime - this.gameTime;
          obj.actionLog = {
            attacked: null, healed: null, attack: null, rangedAttack: null,
            rangedMassAttack: null, rangedHeal: null, harvest: null, heal: null,
            repair: null, build: null, say: null, upgradeController: null,
            reserveController: null
          };
        } else if (obj.type === "controller") {
          roomController = obj;
        } else if (obj.type === "spawn") {
          roomSpawns.push(obj);
        } else if (obj.type === "extension") {
          roomExtensions.push(obj);
        } else if (obj.type === "link") {
          obj._actionLog = obj.actionLog;
          obj.actionLog = { transferEnergy: null };
        } else if (obj.type === "tower") {
          obj._actionLog = obj.actionLog;
          obj.actionLog = { attack: null, heal: null, repair: null };
        } else if (obj.type === "lab") {
          obj._actionLog = obj.actionLog;
          obj.actionLog = { runReaction: null, reverseReaction: null };
        } else if (obj.type === "observer") {
          obj.observeRoom = null;
        } else if (obj.type === "invaderCore") {
          obj._actionLog = obj.actionLog;
          obj.actionLog = { transferEnergy: null, reserveController: null, attackController: null, upgradeController: null };
        }
      }

      const roomTerrain = this.terrainStrings[roomName];
      const scope = {
        roomObjects,
        roomTerrain,
        bulk,
        bulkUsers,
        bulkUsersPowerCreeps,
        stats,
        flags: [],
        bulkFlags,
        gameTime: this.gameTime,
        roomInfo: this.roomInfo[roomName],
        users: this.users,
        eventLog: (this.eventLogs[roomName] = []),
        roomController
      };

      if (roomSpawns.length || roomExtensions.length) {
        calcSpawns(roomSpawns, roomExtensions, scope);
      }

      // movement.js keeps its per-tick conflict matrix as module-level state shared
      // across every FastSim instance in the process, and movement.check() below runs
      // unconditionally — so init() must always run to rebuild it for THIS room, or
      // check() reads whatever a differently-shaped room left behind (crashes on
      // undefined when that stale matrix references creeps this room doesn't have).
      movement.init(roomObjects, roomTerrain);

      // In test mode, skip expensive audit overhead for perf testing
      const auditThisRoom = this.auditEnabled && !this.testMode;
      const audit = auditThisRoom ? this._ensureAudit(roomName) : null;
      if (audit) {
        if (audit.ticks === 0) audit.bufStart = this._roomBufferEnergy(roomObjects);
        audit.ticks += 1;
      }

      const srcBefore = audit ? {} : null;
      const siteBefore = audit ? {} : null;
      let cpBefore = 0;
      if (audit) {
        for (const id of Object.keys(roomObjects)) {
          const o = roomObjects[id];
          if (o.type === "source") srcBefore[id] = o.energy || 0;
          else if (o.type === "constructionSite") siteBefore[id] = { prog: o.progress || 0, total: o.progressTotal || 0 };
        }
        cpBefore = this._controllerTotalCp(roomController);
      }

      if (roomGlobalIntents) {
        const filtered = {};
        for (const k of Object.keys(roomGlobalIntents)) {
          const arr = roomGlobalIntents[k];
          if (Array.isArray(arr)) {
            const mine = arr.filter(x => !x || !x.roomName || x.roomName === roomName);
            if (mine.length > 0) filtered[k] = mine;
          } else {
            filtered[k] = arr;
          }
        }
        if (Object.keys(filtered).length > 0) roomIntents(USER_ID, filtered, scope);
      }

      for (const id of roomObjIds) {
        const invader = roomObjects[id];
        if (!invader || invader.type !== "creep" || invader.user !== INVADER_ID) continue;
        const orders = invaderPretick(invader, scope);
        for (const actor of Object.keys(orders)) creepIntents(roomObjects[actor], orders[actor], scope);
      }

      for (const id of this.strangers ? roomObjIds : []) {
        const stranger = roomObjects[id];
        if (!stranger || stranger.type !== "creep") continue;
        if ([USER_ID, INVADER_ID, KEEPER_ID].includes(stranger.user)) continue;
        const orders = this.strangers(stranger, roomObjects);
        if (orders) creepIntents(stranger, orders, scope);
      }

      if (this.strangerTowers) {
        const foeTowers = [];
        for (const id of roomObjIds) {
          const tower = roomObjects[id];
          if (!tower || tower.type !== "tower" || !tower.user) continue;
          if ([USER_ID, INVADER_ID, KEEPER_ID].includes(tower.user)) continue;
          foeTowers.push(tower);
        }
        if (foeTowers.length > 0) {
          const ordersByTower = this.strangerTowers(foeTowers, roomObjects, this.gameTime) || {};
          for (const tower of foeTowers) {
            if (ordersByTower[tower._id]) towerIntents(tower, ordersByTower[tower._id], scope);
          }
        }
      }

      for (const id of roomObjIds) {
        const keeper = roomObjects[id];
        if (!keeper || keeper.type !== "creep" || keeper.user !== KEEPER_ID) continue;
        const orders = keeperPretick(keeper, scope);
        for (const actor of Object.keys(orders)) creepIntents(roomObjects[actor], orders[actor], scope);
      }

      for (const id of roomObjIds) {
        const core = roomObjects[id];
        if (!core || core.type !== "invaderCore") continue;
        const orders = corePretick(core, scope) || {};
        if (orders[id]) coreIntents(core, orders[id], scope);
      }

      const roomIntentIds = intentsByRoom[roomName];
      for (let ii = 0; roomIntentIds && ii < roomIntentIds.length; ii++) {
        const objectId = roomIntentIds[ii];
        const objIntents = intentList[objectId];
        const obj = roomObjects[objectId];
        if (!obj || obj._skip) continue;
        if (obj.user && obj.user !== USER_ID) continue;

        if (obj.type === "creep") {
          if (audit) {
            const eBefore = obj.store ? obj.store.energy || 0 : 0;
            this._creepIntents(obj, objIntents, scope);
            if (objIntents.build) {
              // Site completion removes the site object from roomObjects; delta tracked below.
            }
            if (objIntents.repair) {
              const eAfter = obj.store ? obj.store.energy || 0 : 0;
              if (eAfter < eBefore && !objIntents.transfer && !objIntents.drop && !objIntents.upgradeController && !objIntents.build) {
                audit.repaired += eBefore - eAfter;
              }
            }
          } else {
            this._creepIntents(obj, objIntents, scope);
          }
        } else if (obj.type === "spawn") {
          if (audit && objIntents.createCreep) {
            const availBefore = this._spawnExtEnergy(roomSpawns, roomExtensions);
            const namesBefore = new Set(Object.keys(roomObjects));
            spawnIntents(obj, objIntents, scope);
            const availAfter = this._spawnExtEnergy(roomSpawns, roomExtensions);
            const spent = availBefore - availAfter;
            if (spent > 0) {
              audit.spawnedTotal += spent;
              let job = "other";
              const cc = objIntents.createCreep;
              const mem = cc && cc.name && this.memoryData.creeps ? this.memoryData.creeps[cc.name] : null;
              if (mem && mem.job) job = mem.job;
              else {
                for (const id of Object.keys(roomObjects)) {
                  if (!namesBefore.has(id) && roomObjects[id].type === "creep") {
                    const m = this.memoryData.creeps && this.memoryData.creeps[roomObjects[id].name];
                    if (m && m.job) job = m.job;
                    break;
                  }
                }
              }
              const bucket = this._classifyJob(job);
              audit.spawnedByOp[bucket] = (audit.spawnedByOp[bucket] || 0) + spent;
              audit.spawnCountByOp[bucket] = (audit.spawnCountByOp[bucket] || 0) + 1;
            }
          } else {
            spawnIntents(obj, objIntents, scope);
          }
        } else if (obj.type === "link") {
          if (audit && objIntents.transfer) {
            const fromBefore = obj.store ? obj.store.energy || 0 : 0;
            const totalBefore = this._allLinkEnergy(roomObjects);
            linkIntents(obj, objIntents, scope);
            const fromAfter = obj.store ? obj.store.energy || 0 : 0;
            const totalAfter = this._allLinkEnergy(roomObjects);
            const sent = fromBefore - fromAfter;
            const tax = totalBefore - totalAfter;
            if (sent > 0) {
              audit.linkSent += sent;
              audit.linkShots += 1;
              audit.linkTax += tax;
              if (this.onLinkSend) this.onLinkSend(obj, sent);
            }
          } else {
            linkIntents(obj, objIntents, scope);
          }
        } else if (obj.type === "tower") towerIntents(obj, objIntents, scope);
        else if (obj.type === "lab") labIntents(obj, objIntents, scope);
        else if (obj.type === "terminal" && objIntents.send) terminalSend(obj, objIntents.send, scope);
        else if (obj.type === "observer" && objIntents.observeRoom) {
          this._processObserverIntent(obj, objIntents.observeRoom, roomObjects, roomController);
        }
        else if (obj.type === "controller") {
          if (objIntents.unclaim) controllerUnclaim(obj, objIntents.unclaim, scope);
          if (objIntents.activateSafeMode) controllerSafeMode(obj, objIntents.activateSafeMode, scope);
        }
      }

      if (audit) {
        for (const id of Object.keys(srcBefore)) {
          const cur = roomObjects[id] ? roomObjects[id].energy || 0 : 0;
          if (cur < srcBefore[id]) audit.harvested += srcBefore[id] - cur;
        }
        const cpAfter = this._controllerTotalCp(roomController);
        if (cpAfter > cpBefore) audit.upgraded += cpAfter - cpBefore;
        for (const id of Object.keys(siteBefore)) {
          const s = siteBefore[id];
          if (roomObjects[id] && roomObjects[id].type === "constructionSite") {
            const cur = roomObjects[id].progress || 0;
            if (cur > s.prog) audit.built += cur - s.prog;
          } else {
            // Site finished this tick (converted to structure) — count remaining progress!
            audit.built += Math.max(0, s.total - s.prog);
          }
        }
      }

      movement.check(
        roomController && roomController.safeMode > this.gameTime ? roomController.user : false
      );

      let energyAvailable = 0;
      for (let oi = 0; oi < roomObjIds.length; oi++) {
        const o = roomObjects[roomObjIds[oi]];
        if (o && !o.off && (o.type === "spawn" || o.type === "extension") && o.store) {
          energyAvailable += o.store.energy || 0;
        }
      }
      scope.energyAvailable = energyAvailable;

      for (let oi = 0; oi < roomObjIds.length; oi++) {
        const id = roomObjIds[oi];
        const o = roomObjects[id];
        if (!o || o._skip) continue;
        const handler = tickHandlers[o.type];
        if (!handler) continue;
        if (audit) {
          if (o.type === "energy") {
            const b = o.energy || 0;
            handler(o, scope);
            const a = roomObjects[id] ? roomObjects[id].energy || 0 : 0;
            if (a < b) {
              audit.pileDecay += b - a;
              if (this.onPileDecay) this.onPileDecay(o, b, b - a);
            }
          } else if (o.type === "tombstone") {
            // When a tombstone expires, Screeps moves its energy into a ground pile
            // rather than destroying it immediately (decay happens on energy/tick!).
            const b = o.store ? o.store.energy || 0 : 0;
            handler(o, scope);
            const a = roomObjects[id] && roomObjects[id].store ? roomObjects[id].store.energy || 0 : 0;
            if (a < b && roomObjects[id]) audit.tombstoneDecay += b - a;
            else if (!roomObjects[id] && b > 0) audit.tombstoneToPile += b;
          } else if (o.type === "spawn") {
            const b = o.store ? o.store.energy || 0 : 0;
            handler(o, scope);
            const a = roomObjects[id] && roomObjects[id].store ? roomObjects[id].store.energy || 0 : 0;
            if (a > b) audit.spawnRegen += a - b;
          } else if (o.type === "source") {
            const b = o.energy || 0;
            handler(o, scope);
            const a = roomObjects[id] ? roomObjects[id].energy || 0 : 0;
            if (a > b) audit.unminedRegen += b;
          } else if (o.type === "creep") {
            handler(o, scope);
          } else {
            handler(o, scope);
          }
        } else {
          handler(o, scope);
        }
      }

      if (audit) {
        // Tombstones/piles inserted via bulk during this tick are now visible in this.roomObjects after bulk.execute().
        audit._bufDirty = true;
      }
    }

    // Apply all mutations directly into this.roomObjects (zero DB round-trip!)
    bulk.execute();
    bulkUsers.execute();
    bulkFlags.execute();

    // The engine scribbles per-tick scratch on objects as _keys; a real server drops
    // them by reloading from the DB, so drop them here too (_id is the DB key).
    for (const id in this.roomObjects) {
      const o = this.roomObjects[id];
      for (const key in o) {
        if (key[0] === "_" && key !== "_id") delete o[key];
      }
      // Body parts too, or a broken part fights on for good. The engine marks all of a body's parts at once.
      if (o.body && o.body.length > 0 && o.body[0]._oldHits !== undefined) for (const p of o.body) delete p._oldHits;
    }

    // Commit cross-room creep border transitions (interRoom set by creeps/tick.js)
    for (let ci = 0; ci < allCreeps.length; ci++) {
      const o = allCreeps[ci];
      if (o && o.interRoom) {
        const dest = o.interRoom;
        if (dest.shard) {
          if (this.shard && this.shard.send(o, dest)) delete this.roomObjects[o._id];
        } else if (this.rooms[dest.room]) {
          o.room = dest.room;
          o.x = dest.x;
          o.y = dest.y;
        }
        delete o.interRoom;
      }
    }

    // Execute queued cross-room terminal.send transfers (matches global-intents/market.js)
    this._processTerminals();
  }

  _processTerminals() {
    const terminalsByRoom = Object.create(null);
    const senders = [];
    for (const id in this.roomObjects) {
      const o = this.roomObjects[id];
      if (!o || o.type !== "terminal") continue;
      if (o.user) terminalsByRoom[o.room] = o;
      if (o.send) senders.push(o);
    }
    if (senders.length === 0) return;

    const auditActive = this.auditEnabled && !this.testMode;
    for (let i = 0; i < senders.length; i++) {
      const from = senders[i];
      const intent = from.send;
      from.send = null;
      if (!intent || !intent.targetRoomName) continue;
      if ((from.cooldownTime || 0) > this.gameTime) continue;

      const to = terminalsByRoom[intent.targetRoomName];
      if (!to || !to.user || !(to.storeCapacity > 0)) continue;

      const res = intent.resourceType;
      const have = (from.store && from.store[res]) || 0;
      if (!(intent.amount > 0) || have < intent.amount) continue;

      const toUsed = engineUtils.calcResources(to);
      const freeSpace = Math.max(0, to.storeCapacity - toUsed);
      const amount = Math.min(intent.amount, freeSpace);
      if (!(amount > 0)) continue;

      const range = engineUtils.calcRoomsDistance(from.room, to.room, true);
      const cost = engineUtils.calcTerminalEnergyCost(amount, range);
      const fromEnergy = (from.store && from.store.energy) || 0;
      if (res === C.RESOURCE_ENERGY ? fromEnergy < amount + cost : fromEnergy < cost) continue;

      from.store[res] = have - amount;
      from.store.energy = (from.store.energy || 0) - cost;
      to.store = to.store || {};
      to.store[res] = (to.store[res] || 0) + amount;
      from.cooldownTime = this.gameTime + C.TERMINAL_COOLDOWN;

      if (auditActive) {
        const aFrom = this._ensureAudit(from.room);
        aFrom.terminalTax += cost;
        aFrom.terminalSends += 1;
        if (res === C.RESOURCE_ENERGY) aFrom.terminalSent += amount;
        aFrom._bufDirty = true;

        const aTo = this._ensureAudit(to.room);
        if (res === C.RESOURCE_ENERGY) aTo.terminalReceived += amount;
        aTo._bufDirty = true;
      }

      if (this.onTerminalSend) {
        this.onTerminalSend({
          tick: this.gameTime,
          from: from.room,
          to: to.room,
          resourceType: res,
          amount,
          cost
        });
      }
    }
  }

  _processObserverIntent(obj, intent, roomObjects, roomController) {
    if (!obj || obj.user !== USER_ID) return;
    if (!roomController || roomController.user !== USER_ID || (roomController.level || 0) < 8) return;
    if (!engineUtils.checkStructureAgainstController(obj, roomObjects, roomController)) return;
    const roomName = intent && intent.roomName;
    if (typeof roomName !== "string" || !/^(W|E)\d+(S|N)\d+$/.test(roomName)) return;
    const [tx, ty] = engineUtils.roomNameToXY(roomName);
    const [x, y] = engineUtils.roomNameToXY(obj.room);
    const effect =
      Array.isArray(obj.effects) &&
      obj.effects.find(e => e && e.power === C.PWR_OPERATE_OBSERVER && e.ticksRemaining > 0);
    if (!effect && (Math.abs(tx - x) > C.OBSERVER_RANGE || Math.abs(ty - y) > C.OBSERVER_RANGE)) return;
    obj.observeRoom = roomName;
    this.observedRooms.add(roomName);
  }

  _controllerTotalCp(controller) {
    if (!controller) return 0;
    let total = controller.progress || 0;
    for (let l = 1; l < (controller.level || 0); l++) total += C.CONTROLLER_LEVELS[l] || 0;
    return total;
  }

  _spawnExtEnergy(spawns, exts) {
    let s = 0;
    for (const o of spawns) if (o.store) s += o.store.energy || 0;
    for (const o of exts) if (o.store) s += o.store.energy || 0;
    return s;
  }

  _allLinkEnergy(roomObjects) {
    let s = 0;
    for (const id of Object.keys(roomObjects)) {
      const o = roomObjects[id];
      if (o && o.type === "link" && o.store) s += o.store.energy || 0;
    }
    return s;
  }

  _allTombEnergy(roomObjects) {
    let s = 0;
    for (const id of Object.keys(roomObjects)) {
      const o = roomObjects[id];
      if (o && o.type === "tombstone" && o.store) s += o.store.energy || 0;
    }
    return s;
  }

  _roomBufferEnergy(roomObjects, roomName) {
    let s = 0;
    for (const id of Object.keys(roomObjects)) {
      const o = roomObjects[id];
      if (!o || (roomName !== undefined && o.room !== roomName)) continue;
      if (o.type === "energy") s += o.energy || 0;
      else if (
        o.type === "spawn" || o.type === "extension" || o.type === "storage" ||
        o.type === "container" || o.type === "link" || o.type === "terminal" ||
        o.type === "creep" || o.type === "tombstone" || o.type === "ruin"
      ) {
        if (o.store) s += o.store.energy || 0;
      }
    }
    return s;
  }

  /** The engine invokes onAction immediately after each intent that changes creep energy. */
  _creepIntents(obj, objIntents, scope) {
    return creepIntents(obj, objIntents, scope, this.onCreepAction || null);
  }

  _classifyJob(job) {
    if (!job || job === "other") return "other";
    if (job.startsWith("mine:")) return "mine";
    if (job.startsWith("upgrade:")) return "upgrade";
    if (job.startsWith("build:")) return "build";
    if (job.startsWith("work:")) return "work";
    if (job.startsWith("mineMineral:") || job.startsWith("haulMineral:")) return "mineral";
    if (job.startsWith("minHaul:")) return "minHaul";
    if (job.startsWith("react:")) return "react";
    if (job.startsWith("haul:")) {
      const parts = job.slice(5).split("->");
      if (parts[0] === parts[1]) return "tender";
      if (parts[0].startsWith("spawn:") && parts[1].startsWith("ctrl:")) return "bridge(spawn->ctrl)";
      if (parts[1].startsWith("ctrl:")) return "haul(src->ctrl)";
      return "haul(src->spawn)";
    }
    return "other";
  }

  _ensureAudit(roomName) {
    if (!this.audit[roomName]) {
      this.audit[roomName] = {
        ticks: 0,
        harvested: 0,
        unminedRegen: 0,
        spawnRegen: 0,
        upgraded: 0,
        built: 0,
        repaired: 0,
        spawnedTotal: 0,
        spawnedByOp: {},
        spawnCountByOp: {},
        pileDecay: 0,
        linkTax: 0,
        linkSent: 0,
        linkShots: 0,
        terminalTax: 0,
        terminalSent: 0,
        terminalReceived: 0,
        terminalSends: 0,
        tombstoneDecay: 0,
        tombstoneToPile: 0,
        otherDeathLoss: 0,
        bufStart: 0,
        bufEnd: 0
      };
    }
    return this.audit[roomName];
  }

  resetAudit(roomName) {
    if (roomName) delete this.audit[roomName];
    else this.audit = {};
  }

  getEnergyAudit(roomName) {
    const a = this._ensureAudit(roomName);
    if (a._bufDirty) {
      delete a._bufDirty;
      a.bufEnd = this._roomBufferEnergy(this.roomObjects, roomName);
    }
    const sources = Object.values(this.roomObjects).filter(o => o && o.room === roomName && o.type === "source").length;
    const potential = sources * 10 * a.ticks;
    const bufDelta = a.bufEnd - a.bufStart;
    const accountedOut =
      a.upgraded + a.built + a.repaired + a.spawnedTotal +
      a.pileDecay + a.linkTax + a.terminalTax + a.terminalSent +
      a.tombstoneDecay + a.otherDeathLoss + bufDelta;
    const inflows = a.harvested + a.spawnRegen + a.terminalReceived;
    const residual = inflows - accountedOut;
    return { ...a, sources, potential, unminedGap: potential - a.harvested, bufDelta, inflows, accountedOut, residual };
  }

  run(ticks, stopFn) {
    const start = process.hrtime.bigint();
    for (let i = 0; i < ticks; i++) {
      this.tick();
      if (stopFn && stopFn(this)) break;
    }
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    return {
      ticks: this.ticksRun,
      elapsedMs,
      ticksPerSec: this.ticksRun > 0 ? (this.ticksRun / (elapsedMs / 1000)) : 0,
      avgIntentCpu: this.ticksRun > 0 ? this.intentCpuTotal / this.ticksRun : 0,
      avgWallMs: this.ticksRun > 0 ? this.wallMsTotal / this.ticksRun : 0
    };
  }

  roomSummary(roomName) {
    const objs = Object.values(this.roomObjects).filter(o => o && o.room === roomName);
    const controller = objs.find(o => o.type === "controller");
    const creeps = objs.filter(o => o.type === "creep");
    const structures = objs.filter(o => o.type !== "creep" && o.type !== "source" && o.type !== "energy" && o.type !== "controller" && o.type !== "constructionSite");
    const sites = objs.filter(o => o.type === "constructionSite");
    const piles = objs.filter(o => o.type === "energy");
    const rcl = controller ? controller.level : 0;
    const progress = controller ? controller.progress : 0;
    let totalCp = progress;
    for (let l = 1; l < rcl; l++) totalCp += C.CONTROLLER_LEVELS[l] || 0;
    return {
      tick: this.gameTime - 1,
      rcl,
      progress,
      totalCp,
      creeps: creeps.length,
      structures: structures.length,
      sites: sites.length,
      pileEnergy: piles.reduce((s, p) => s + (p.energy || 0), 0),
      errors: this.errors.length
    };
  }

  /** Serialize the full simulation state to a JSON snapshot so any challenger bot
   * can resume directly from this tick in milliseconds (no 15k-tick re-sim!). */
  saveSnapshot(filePath) {
    const abs = path.resolve(filePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const terrainHex = {};
    for (const [r, arr] of Object.entries(this.staticTerrainData)) {
      terrainHex[r] = Buffer.from(arr).toString("base64");
    }
    const snap = {
      version: 1,
      gameTime: this.gameTime,
      nextId: fastDriver.getNextId(),
      user: this.user,
      users: this.users,
      rooms: this.rooms,
      roomObjects: this.roomObjects,
      roomInfo: this.roomInfo,
      terrainBase64: terrainHex,
      terrainStrings: this.terrainStrings,
      memoryData: this.memoryData,
      marketOrders: this.marketOrders,
      marketHistory: this.marketHistory,
      incoming: this.incoming,
      outgoing: this.outgoing,
      farTerminals: this.farTerminals,
      observedRooms: [...this.observedRooms]
    };
    fs.writeFileSync(abs, JSON.stringify(snap));
    return abs;
  }

  /** Restore a saved snapshot into a fresh FastSim instance running `opts.botFile` / `opts.botCode`. */
  static loadSnapshot(filePath, opts = {}) {
    const raw = fs.readFileSync(path.resolve(filePath), "utf8");
    const snap = JSON.parse(raw);
    const sim = new FastSim(opts);
    sim.gameTime = snap.gameTime;
    sim.users = snap.users || {};
    // Keep sim.user and sim.users[USER_ID] aliased to the same object after JSON deserialization.
    const loadedUser = sim.users[USER_ID] || snap.user || sim.user;
    if (snap.user && loadedUser !== snap.user && (snap.user.gcl || 0) > (loadedUser.gcl || 0)) {
      loadedUser.gcl = snap.user.gcl;
    }
    if (!Number.isFinite(loadedUser.money)) {
      loadedUser.money = snap.user && Number.isFinite(snap.user.money) ? snap.user.money : 0;
    }
    sim.user = loadedUser;
    sim.users[USER_ID] = loadedUser;
    sim.rooms = snap.rooms;
    sim.roomObjects = snap.roomObjects;
    sim.roomInfo = snap.roomInfo || {};
    sim.terrainStrings = { ...snap.terrainStrings };
    sim.staticTerrainData = {};
    const standing = Object.values(snap.roomObjects).filter(Boolean);
    for (const [r, b64] of Object.entries(snap.terrainBase64 || {})) {
      const arr = seated(new Uint8Array(Buffer.from(b64, "base64")), standing.filter(o => o.room === r));
      sim.staticTerrainData[r] = arr;
      sim.terrainStrings[r] = terrainToString(arr);
    }
    sim.memoryData = JSON.parse(JSON.stringify(snap.memoryData || {}));
    sim.marketOrders =
      snap.marketOrders && typeof snap.marketOrders === "object" && !Array.isArray(snap.marketOrders)
        ? snap.marketOrders
        : {};
    const loadedHistory =
      snap.marketHistory && typeof snap.marketHistory === "object" && !Array.isArray(snap.marketHistory)
        ? snap.marketHistory
        : {};
    sim.marketHistory = {
      ...loadedHistory,
      all: Array.isArray(loadedHistory.all) ? loadedHistory.all : []
    };
    sim.incoming = Array.isArray(snap.incoming) ? snap.incoming : [];
    sim.outgoing = Array.isArray(snap.outgoing) ? snap.outgoing : [];
    sim.farTerminals =
      snap.farTerminals && typeof snap.farTerminals === "object" && !Array.isArray(snap.farTerminals)
        ? snap.farTerminals
        : {};
    sim.observedRooms = new Set(Array.isArray(snap.observedRooms) ? snap.observedRooms : []);
    sim._syncUserRooms();
    if (opts.initialGcl !== undefined) sim.user.gcl = Number(opts.initialGcl);
    else if (opts.gclLevel !== undefined) sim.setGclLevel(opts.gclLevel);
    sim._roomMetaDirty = true;
    fastDriver.setTerrainMap(sim.staticTerrainData);
    fastDriver.setNextId(snap.nextId || 1);
    return sim;
  }
}

if (process.env.REPLAY_NAME) require("./recorder").recordAll(FastSim);

module.exports = { FastSim, parseTerrain, gclForLevel };

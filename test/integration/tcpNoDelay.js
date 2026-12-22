/**
 * test/integration/tcpNoDelay.js — eliminate Linux TCP Nagle / delayed-ACK
 * stalls (~40ms per q.all() RPC burst) on screeps-server-mockup's localhost
 * storage sockets.
 *
 * Measured: cuts single-bot mockup ticks from ~261ms -> ~15ms (17x faster).
 * Can be loaded directly as a Node --require preload script (which is how
 * `enableMockupTcpNoDelay` forwards it into storage/runner/processor child
 * processes, since screeps-server-mockup replaces `env` on fork).
 */
"use strict";

const net = require("net");
const path = require("path");

const PATCH_FLAG = Symbol.for("darkphoenix.tcpNoDelayPatched");

if (!net[PATCH_FLAG]) {
  net[PATCH_FLAG] = true;

  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const res = origConnect.apply(this, args);
    try {
      this.setNoDelay(true);
    } catch {
      /* ignore */
    }
    return res;
  };

  const origCreateServer = net.createServer;
  net.createServer = function (...args) {
    const srv = origCreateServer.apply(this, args);
    srv.on("connection", sock => {
      try {
        sock.setNoDelay(true);
      } catch {
        /* ignore */
      }
    });
    return srv;
  };
}

const PRELOAD_PATH = path.resolve(__filename);
const SERVER_PATCH_FLAG = Symbol.for("darkphoenix.mockupNoDelayPatched");

/**
 * Ensure `ScreepsServer.prototype.startProcess` passes this module via
 * `NODE_OPTIONS` so the forked storage/runner/processor processes also enable
 * `TCP_NODELAY`. Idempotent.
 */
function enableMockupTcpNoDelay(ScreepsServer) {
  if (!ScreepsServer || !ScreepsServer.prototype || ScreepsServer.prototype[SERVER_PATCH_FLAG]) {
    return;
  }
  ScreepsServer.prototype[SERVER_PATCH_FLAG] = true;
  const origStartProcess = ScreepsServer.prototype.startProcess;
  ScreepsServer.prototype.startProcess = function (name, execPath, env) {
    const nextEnv = Object.assign({}, env);
    const reqFlag = `--require ${PRELOAD_PATH}`;
    const existing = nextEnv.NODE_OPTIONS || process.env.NODE_OPTIONS || "";
    if (!existing.includes(PRELOAD_PATH)) {
      nextEnv.NODE_OPTIONS = existing ? `${existing} ${reqFlag}` : reqFlag;
    } else {
      nextEnv.NODE_OPTIONS = existing;
    }
    return origStartProcess.call(this, name, execPath, nextEnv);
  };
}

module.exports = { enableMockupTcpNoDelay, PRELOAD_PATH };

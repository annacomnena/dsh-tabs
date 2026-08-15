"use strict";

/**
 * lib/log.js — append-only ISO logger with size-rotation, plus atomic pidfile
 * management. Dependency-free (Node builtins only).
 */

const fs = require("node:fs");
const path = require("node:path");

// Plan §6: rotate once the live log exceeds ~10MB.
const MAX_LOG_BYTES = 10 * 1024 * 1024;

let _state = null; // lazily initialised { dir, logPath } once setup() is called.

/**
 * Configure the run-directory where daemon.log / daemon.pid / daemon.lock live.
 * Must be called before append() / writePidFile() (index.run() calls it).
 */
function setup(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  _state = {
    dir,
    logPath: path.join(dir, "daemon.log"),
    pidPath: path.join(dir, "daemon.pid"),
    lockPath: path.join(dir, "daemon.lock"),
  };
}

function logPath() {
  return _state ? _state.logPath : null;
}
function pidPath() {
  return _state ? _state.pidPath : null;
}
function lockPath() {
  return _state ? _state.lockPath : null;
}

/**
 * Append one ISO-timestamped line `ISO | <type> | <message>\n` to daemon.log.
 * Rotates before each append if the file is over the size limit.
 * @param {{type:string, message:string}} entry
 */
function append(entry) {
  if (!_state) return; // no-op before setup; index.run always sets state first.
  try {
    rotateIfNeeded();
    const ts = new Date().toISOString();
    const line = `${ts} | ${entry.type} | ${entry.message}\n`;
    fs.appendFileSync(_state.logPath, line, "utf8");
  } catch (_err) {
    // Never let logging crash the daemon; swallow and continue.
  }
}

/**
 * If live daemon.log > MAX_LOG_BYTES, rotate: rename daemon.log -> daemon.log.1
 * and start a fresh daemon.log.
 */
function rotateIfNeeded() {
  if (!_state) return;
  try {
    const log = _state.logPath;
    if (fs.existsSync(log) && fs.statSync(log).size > MAX_LOG_BYTES) {
      const rotated = `${log}.1`;
      if (fs.existsSync(rotated)) fs.rmSync(rotated, { force: true });
      fs.renameSync(log, rotated);
    }
  } catch (_err) {
    // best-effort; ignore rotation errors.
  }
}

/**
 * Write daemon.pid ATOMICALLY (temp file + rename). JSON:
 *   { daemonPid, childPid, port, startedAt, restarts }
 * @param {{daemonPid:number|null, childPid:number|null, port:number|null,
 *          startedAt:string, restarts:number}} data
 */
function writePidFile(data) {
  if (!_state) return;
  const json = JSON.stringify(
    {
      daemonPid: data.daemonPid,
      childPid: data.childPid,
      port: data.port,
      startedAt: data.startedAt,
      restarts: data.restarts,
    },
    null,
    2)
    + "\n";
  const tmp = `${_state.pidPath}.tmp`;
  fs.writeFileSync(tmp, json, "utf8");
  fs.renameSync(tmp, _state.pidPath);
}

/**
 * Rewrite daemon.pid with childPid:null (keeps daemon metadata; called on
 * child exit / stop before final cleanup).
 */
function clearChildPid() {
  if (!_state) return;
  const existing = readPidFile();
  writePidFile({
    daemonPid: existing ? existing.daemonPid : process.pid,
    childPid: null,
    port: existing ? existing.port : null,
    startedAt: existing ? existing.startedAt : new Date().toISOString(),
    restarts: existing ? existing.restarts : 0,
  });
}

/**
 * Read + parse daemon.pid, or null if absent/invalid.
 * @returns {object|null}
 */
function readPidFile() {
  if (!_state) return null;
  try {
    const raw = fs.readFileSync(_state.pidPath, "utf8");
    return JSON.parse(raw);
  } catch (_err) {
    return null;
  }
}

/** Remove daemon.pid entirely (final cleanup after a full stop). */
function removePidFile() {
  if (!_state) return;
  try {
    // A foreign pidfile that is not ours should never be removed by us; but a
    // daemonPid on disk that isn't alive is stale and safe to drop.
    fs.rmSync(_state.pidPath, { force: true });
  } catch (_err) {
    /* ignore */
  }
}

module.exports = {
  setup,
  logPath,
  pidPath,
  lockPath,
  append,
  rotateIfNeeded,
  writePidFile,
  clearChildPid,
  readPidFile,
  removePidFile,
  MAX_LOG_BYTES,
};

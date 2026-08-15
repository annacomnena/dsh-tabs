"use strict";

/**
 * lib/lock-and-pid.js — single-instance lockfile management (start/stop guard +
 * stale reclaim) and process-liveness probes. Dependency-free.
 */

const fs = require("node:fs");
const child_process = require("node:child_process");
const log = require("./log");

// A tiny proc-existence check that works on Windows. process.kill(pid, 0) does
// NOT raise EPERM for a *running* process we can signal-broadcast; on Windows a
// living process returns success. A dead/missing pid throws ESRCH.
function processAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM"; // exists but not ours -> alive
  }
}

/**
 * Create daemon.lock with O_EXCL semantics ({pid, pwd, createdAt}). Returns
 * true if acquired, false if it already exists / on error.
 * @returns {boolean}
 */
function acquireLock() {
  try {
    const payload = JSON.stringify({
      pid: process.pid,
      pwd: process.cwd(),
      createdAt: new Date().toISOString(),
    });
    const fd = fs.openSync(log.lockPath(), "wx", 0o644); // 'wx' == O_CREAT|O_EXCL
    fs.writeFileSync(fd, payload, "utf8");
    fs.closeSync(fd);
    log.append({ type: "lock", message: `lock acquired (pid ${process.pid})` });
    return true;
  } catch (_err) {
    return false; // already exists or write failed
  }
}

/** Remove daemon.lock. */
function releaseLock() {
  try {
    fs.rmSync(log.lockPath(), { force: true });
    log.append({ type: "lock", message: `lock released` });
  } catch (_err) {
    /* ignore */
  }
}

/**
 * Read the lockfile holder info, if any.
 * @returns {object|null} {pid,pwd,createdAt}
 */
function readLock() {
  try {
    return JSON.parse(fs.readFileSync(log.lockPath(), "utf8"));
  } catch (_err) {
    return null;
  }
}

/**
 * Reclaim a stale lock. The lock is stale if the holding daemon PID is not
 * alive, OR if `force` is set (user explicitly overrides a live hold).
 * Also, the daemon writes its own pidfile with the same daemonPid; if that
 * pidfile is absent while a lock exists, the lock is stale too.
 * @param {boolean} force - override a live holder.
 * @returns {boolean} true if the lock was removed (or should be treated as free).
 */
function reclaimStaleLock(force) {
  const holder = readLock();
  if (!holder) return true; // no lock at all -> free
  const alive = processAlive(holder.pid);
  const pidfile = log.readPidFile();
  const noPidfile = !pidfile || Number(pidfile.daemonPid) !== Number(holder.pid);
  if (force || !alive || noPidfile) {
    log.append({
      type: "lock",
      message: `reclaiming stale lock (holderPid=${holder.pid}, alive=${alive}, force=${force})`,
    });
    fs.rmSync(log.lockPath(), { force: true });
    return true;
  }
  return false; // a live daemon holds it
}

/**
 * Read the pidfile, if any.
 * @returns {object|null}
 */
function readPidFile() {
  return log.readPidFile();
}

/**
 * Is `pid` (a live process) still alive on the system?
 * @param {number} pid
 */
function childStillAlive(pid) {
  return processAlive(pid);
}

module.exports = {
  acquireLock,
  releaseLock,
  readLock,
  reclaimStaleLock,
  readPidFile,
  childStillAlive,
  processAlive,
};

"use strict";

/**
 * index.js — Daemon orchestrator (the long-lived process when started).
 *
 * Owns the restart/backoff/health/stop state machine and coordinates the
 * lib/ modules. When invoked with `node index.js <opts JSON>` it runs the daemon
 * loop; exports its functions for cli.js and programmatic use.
 *
 * Top-level loop (plan §5):
 *   run():
 *     acquire lock (with stale reclaim)
 *     loop:
 *       ensurePortClean()            # only verified (pidfile childPid + cmdline) kills
 *       child = spawn(...)
 *       port  = resolveProbePort(...) # fixed fast-path; stdout line only for --port 0
 *       arm health watchUntilHung
 *       await exit | hung
 *       handleExit(): classify intentional vs crash; restart+backoff or fatal or stop
 */

const fs = require("node:fs");
const path = require("node:path");

const log = require("./lib/log");
const lockMgr = require("./lib/lock-and-pid");
const spawnLib = require("./lib/spawn");
const portLib = require("./lib/port");
const health = require("./lib/health");

// --- Tunables -------------------------------------------------------------

const CRASH_LOOP_WINDOW = 5_000;        // < 5s uptime = immediate-crash signal
const MAX_IMMEDIATE_CRASHES = 10;       // consecutive immediate crashes -> fatal
const MAX_BACKOFF_MS = 60_000;
const STOP_RELEASE_TIMEOUT_MS = 5_000;  // wait for port release / child exit on stop
const HEALTH_INTERVAL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 3_000;
const PORT_LEARN_TIMEOUT_MS = 30_000;

// --- Small helpers --------------------------------------------------------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Wait up to `timeoutMs` for `fn()` to return a truthy value (poll 100ms). */
async function waitFor(fn, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await sleep(100);
  }
  return Boolean(fn());
}

// --- Initialisation -------------------------------------------------------

function initContext(opts) {
  const ctx = {
    child: null,
    // The configured probe port. For a fixed port this is known up front so
    // ensurePortClean() can run before the very first spawn. For --port 0 it
    // is 0 (skip cleanup) and later replaced by the learned port.
    port: opts.port,
    resolvedPort: null,
    spawnTime: 0,
    restarts: 0,
    sentinelMisses: 0,   // consecutive health failures
    intentionalStop: false,
    opts,
    daemonCwd: opts.workdir,
    stdoutLogPath: path.join(opts.workdir, "web-stdout.log"),
    stderrLogPath: path.join(opts.workdir, "web-stderr.log"),
    lastEvent: "initialized",
    gen: 0, // increments on each respawn so stale health/exit handlers bail
    fatal: false,
  };
  return ctx;
}

/** Path of the cross-process "please stop" marker written by `cli stop`. */
function stopRequestPath(workdir) {
  return path.join(workdir, "stop.request");
}

/**
 * Resolve the dsh bin (throws on missing) and record the resolved path on ctx
 * for the identity gate. Populated once at run() time.
 */
function resolveBinFor(ctx) {
  ctx.dshBin = spawnLib.resolveDshBin(ctx.opts);
}

// --- Port cleanup (verified identity only) -------------------------------

/**
 * ensurePortClean — before each spawn and on crash, verify the owner of the
 * probe port and tree-kill it ONLY when it is OUR child (pidfile childPid +
 * CommandLine bin/web gate). Never kill an unverified PID.
 */
async function ensurePortClean(ctx) {
  if (ctx.port === null || ctx.port === 0) return; // nothing to probe yet
  const pid = portLib.findOwner(ctx.port);
  if (pid === null) return; // port free
  const pidfileChildPid = log.readPidFile() ? log.readPidFile().childPid : null;
  const ours = portLib.isOurChild(pid, pidfileChildPid, { dshBin: ctx.dshBin });
  if (!ours) {
    log.append({
      type: "port",
      message: `port ${ctx.port} in use by pid ${pid}; not identified as our child — not touching`,
    });
    return;
  }
  log.append({
    type: "port",
    message: `port ${ctx.port} held by our child pid ${pid} — tree-killing stale holder`,
  });
  portLib.forceKillPid(pid, "stale-our-child");
  // small grace so taskkill settles before the spawn retries the bind
  await sleep(200);
}

// --- Child spawn + port resolution ---------------------------------------

/**
 * startChild — spawn the dsh child, resolve the probe port, record spawnTime,
 * write the pidfile childPid. Returns the resolved port, or null on a
 * learn-during-boot failure (caller runs the crash/backoff path). Also returns
 * an exit-promise that settles when THIS generation's child process exits.
 * @returns {Promise<{port:number, exited:Promise<{code:number|null, signal:string|null}>}|null>}
 */
async function startChild(opts, ctx) {
  await ensurePortClean(ctx);

  // Truncate the stdout/stderr logs before a --port 0 learn so the earlier run
  // doesn't leak a stale URL line. (For fixed ports this is harmless.)
  fs.writeFileSync(ctx.stdoutLogPath, "");

  const spec = spawnLib.buildSpawnSpec({
    dshBin: ctx.dshBin,
    port: opts.port,
    workdir: ctx.daemonCwd,
  });

  const child = require("node:child_process").spawn(spec.cmd, spec.args, spec.options);
  ctx.child = child;
  ctx.spawnTime = Date.now();
  ctx.gen += 1;
  const gen = ctx.gen;

  // Record stdout/stderr paths on ctx for trace access.
  ctx.stdoutLogPath = spec.stdoutPath;
  ctx.stderrLogPath = spec.stderrPath;

  // Authoritative child identity in the pidfile. daemonPid is ALWAYS this
  // process's pid — never inherited from a stale pidfile left by a previously
  // hard-killed daemon (preserving that would make `stop`/`status` target a
  // dead pid and could wedge the lock). startChild only ever runs inside the
  // alive daemon process that owns the child, so process.pid is always right.
  log.writePidFile({
    daemonPid: process.pid,
    childPid: child.pid,
    port: opts.port === 0 ? null : opts.port,
    startedAt: new Date().toISOString(),
    restarts: ctx.restarts,
  });

  // A promise resolving on THIS generation's exit, wired at spawn so there is
  // no window where an already-exited child is missed.
  let settle;
  const exited = new Promise((res) => { settle = res; });
  child.once("exit", (code, signal) => {
    settle({ code, signal });
    if (gen !== ctx.gen) return; // superseded by a newer child
    ctx.lastExit = { code, signal };
    ctx.child = null;
    log.clearChildPid();
  });
  child.once("error", (err) => {
    // spawn ENOENT / permission errors surface here.
    settle({ code: -1, signal: `spawn:${err.code}` });
    if (gen === ctx.gen) {
      ctx.lastExit = { code: -1, signal: `spawn:${err.code}` };
      ctx.child = null;
    }
  });

  log.append({
    type: "start",
    message: `spawned child pid ${child.pid} (${spec.cmd} ${spec.args.join(" ")}), gen=${gen}`,
  });

  let port;
  try {
    port = await portLib.resolveProbePort(opts, ctx.stdoutLogPath, PORT_LEARN_TIMEOUT_MS);
  } catch (err) {
    // e.g. --port 0 timed out before the URL line appeared.
    log.append({ type: "crashed", message: `port not learned: ${err.message}` });
    child.kill("SIGTERM"); // best-effort clean up a stub that couldn't report a port
    return null;
  }
  ctx.port = port;
  ctx.resolvedPort = port;

  // Update pidfile with the real port when it was OS-assigned.
  if (opts.port === 0) {
    log.writePidFile({
      daemonPid: process.pid,
      childPid: child.pid,
      port: port,
      startedAt: new Date().toISOString(),
      restarts: ctx.restarts,
    });
  }

  log.append({ type: "start", message: `child ready, listening on 127.0.0.1:${port}` });
  return { port, exited };
}

// --- Restart/backoff ------------------------------------------------------

/**
 * restartBackoff — decide the delay before the next spawn and whether this is
 * a fatal crash-loop. Updates ctx.restarts per plan §5.
 * @returns {{delayMs:number, fatal:boolean}}
 */
function restartBackoff(exitCode, ctx) {
  const uptime = Date.now() - ctx.spawnTime;
  if (uptime < CRASH_LOOP_WINDOW) {
    ctx.restarts += 1;
    // Delay sequence 2s, 4s, 8s … capped at 60s (plan §5 acceptance #5). The
    // first crash yields 2000ms, doubling each subsequent immediate crash.
    const exponent = Math.max(0, ctx.restarts - 1); // 0-based exponent
    const delay = Math.min(2000 * Math.pow(2, exponent), MAX_BACKOFF_MS);
    const fatal = ctx.restarts > MAX_IMMEDIATE_CRASHES;
    return { delayMs: delay, fatal };
  }
  // stable child: reset counter
  ctx.restarts = 0;
  return { delayMs: 0, fatal: false };
}

// --- Stop -----------------------------------------------------------------

/**
 * requestStop — best-effort hard stop on Windows (SIGTERM maps to a HARD kill).
 * Kill → wait ≤5s for child exit + port release → fallback taskkill tree kill.
 */
async function requestStop(ctx) {
  ctx.intentionalStop = true;
  log.append({ type: "stopped", message: "stop requested" });

  const child = ctx.child;
  const childPid = child && child.pid ? child.pid : null;
  if (childPid) {
    log.append({ type: "stopped", message: `sending kill(SIGTERM) to child pid ${childPid}` });
    try {
      child.kill("SIGTERM"); // Windows: hard TerminateProcess (not graceful)
    } catch (err) {
      log.append({ type: "stopped", message: `kill(${childPid}) failed: ${err.message}` });
    }
  }

  const started = Date.now();
  // Wait up to STOP_RELEASE_TIMEOUT_MS for the child process to be gone AND
  // (when we know a port) for the OS to release that port.
  await waitFor(() => {
    const processGone = childPid ? !lockMgr.childStillAlive(childPid) : true;
    if (ctx.port === null || ctx.port === 0) return processGone; // no port to verify
    const portFree = portLib.findOwner(ctx.port) === null;
    return processGone && portFree;
  }, STOP_RELEASE_TIMEOUT_MS);

  const processGone = childPid ? !lockMgr.childStillAlive(childPid) : true;
  const portHeld = ctx.port !== null && ctx.port !== 0 && portLib.findOwner(ctx.port) !== null;
  if (!processGone || portHeld) {
    // Fallback tree-kill. Preference order:
    //  1. our own childPid (always authorized — it is the child we spawned;
    //     taskkill /T covers its grandchildren too).
    //  2. the port owner ONLY if the two-layer identity gate verifies it is our
    //     child (prevents taskkilling a foreign holder now occupying the freed
    //     port after our child exited).
    let pid = null;
    if (childPid) {
      pid = childPid;
    } else if (portHeld) {
      const owner = portLib.findOwner(ctx.port);
      if (owner) {
        const pf = log.readPidFile();
        const pidfileChildPid = pf ? pf.childPid : null;
        if (portLib.isOurChild(owner, pidfileChildPid, { dshBin: ctx.dshBin })) {
          pid = owner;
        }
      }
    }
    if (pid) {
      log.append({ type: "stopped", message: `force taskkill /T /F on pid ${pid}` });
      portLib.forceKillPid(pid, "stop-fallback");
      await sleep(300);
    }
  }

  ctx.child = null;
  log.clearChildPid();
  log.append({ type: "stopped", message: (Date.now() - started) + "ms stop sequence done" });

  // Final drain: ensure any residual owner of our port is cleaned (only ours).
  if (ctx.port !== null && ctx.port !== 0) {
    const owner = portLib.findOwner(ctx.port);
    if (owner !== null) {
      const pidfileChildPid = log.readPidFile() ? log.readPidFile().childPid : null;
      if (portLib.isOurChild(owner, pidfileChildPid, { dshBin: ctx.dshBin })) {
        portLib.forceKillPid(owner, "stop-final-drain");
      }
    }
  }

  await sleep(200);
  log.removePidFile();
}

// --- Status ---------------------------------------------------------------

/**
 * status — report the running state from disk (pidfile / lock / health probe).
 * Should not require an in-process ctx; usable from a separate `daemon status`.
 * @returns {string} human-readable status lines.
 */
async function status(opts = {}) {
  const pidfile = log.readPidFile();
  const lock = lockMgr.readLock();
  if (!pidfile) return "dsh-web-daemon: not running (no pidfile)";

  const daemonPid = pidfile.daemonPid;
  const daemonAlive = lockMgr.childStillAlive(daemonPid);
  let childAlive = false;
  if (pidfile.childPid) childAlive = lockMgr.childStillAlive(pidfile.childPid);

  const uptimeMs = pidfile.startedAt
    ? Date.now() - new Date(pidfile.startedAt).getTime()
    : 0;

  const lines = [];
  lines.push("dsh-web-daemon: " + (daemonAlive ? "RUNNING" : "NOT RUNNING (stale pidfile)"));
  lines.push(`  daemonPid : ${daemonPid}${daemonAlive ? "" : " (dead)"}`);
  lines.push(`  childPid  : ${pidfile.childPid ?? "-"}${childAlive ? "" : pidfile.childPid ? " (dead)" : ""}`);
  lines.push(`  port      : ${pidfile.port ?? "-"}`);
  lines.push(`  startedAt : ${pidfile.startedAt ?? "-"}`);
  lines.push(`  uptime    : ${Math.round(uptimeMs / 1000)}s`);
  lines.push(`  restarts  : ${pidfile.restarts ?? 0}`);
  lines.push(`  lock      : ${lock ? `held by pid ${lock.pid}` : "none"}`);

  if (daemonAlive && pidfile.port) {
    const reachable = await health.checkHealth(pidfile.port, HEALTH_TIMEOUT_MS);
    lines.push(`  http      : ${reachable ? "reachable" : "NOT reachable"} (127.0.0.1:${pidfile.port})`);
  }

  return lines.join("\n");
}

// --- The main daemon loop -------------------------------------------------

/**
 * run — the long-lived daemon loop (used by `start` after lock acquisition).
 * @param {object} opts {port, dshBin?, workdir?, daemon?}
 * @returns {Promise<number>} process exit code: 0 on a normal stop,
 *                            1 on a fatal crash-loop (too many immediate crashes).
 */
async function run(opts) {
  log.setup(opts.workdir);
  log.append({ type: "start", message: `daemon starting (port=${opts.port}, workdir=${opts.workdir})` });

  const ctx = initContext(opts);
  resolveBinFor(ctx);

  // Single-instance lock. First reclaim a STALE lock (holder daemon dead, or a
  // --force override) so a hard-killed daemon's leftover daemon.lock never
  // wedges a future `start`. Then O_EXCL acquire. Without the reclaim, a stale
  // lock file left on disk after a forced kill would make startChild/run() fail
  // acquireLock() forever.
  lockMgr.reclaimStaleLock(opts.force);
  if (!lockMgr.acquireLock()) {
    log.append({ type: "lock", message: "lock held — refusing to start" });
    throw new LockError("already running");
  }

  let stopMonitor = null;
  let onSelfSignal = null;

  try {
    // --- cross-process stop-monitor + self signal handling
    const stopPath = stopRequestPath(opts.workdir);
    fs.rmSync(stopPath, { force: true }); // clear any stale request
    stopMonitor = setInterval(() => {
      if (ctx.intentionalStop) return;
      if (fs.existsSync(stopPath)) {
        fs.rmSync(stopPath, { force: true });
        log.append({ type: "stopped", message: "stop.request seen — stopping" });
        void requestStop(ctx); // async; the main loop observes intentionalStop
      }
    }, 400);
    onSelfSignal = () => {
      if (ctx.intentionalStop) return;
      log.append({ type: "stopped", message: "received shutdown signal (SIGINT/SIGTERM)" });
      void requestStop(ctx);
    };
    process.on("SIGINT", onSelfSignal);
    process.on("SIGTERM", onSelfSignal);

    for (;;) {
      // --- stop guard: do NOT spawn a fresh child after a stop was requested.
      // Without this, a stop signalled while the loop was asleep in backoff
      // would wake up, spawn a new (unwanted) child, and leave it running as an
      // orphan holding the port after the daemon exits.
      if (ctx.intentionalStop) break;

      // --- spawn + port resolution
      const childResult = await startChild(opts, ctx);
      if (childResult === null) {
        // Could not learn/resolve a port (e.g. --port 0 timed out) -> crash path.
        const back = restartBackoff(-1, ctx);
        if (back.fatal) {
          await fatalExit(ctx, "port never resolved; too many immediate crashes");
          return 1;
        }
        log.append({
          type: "restarting",
          message: `port not resolved; backing off ${back.delayMs}ms`,
        });
        await sleep(back.delayMs);
        continue;
      }

      const { port, exited } = childResult;
      ctx.resolvedPort = port;
      const gen = ctx.gen;

      // --- race child exit vs health-hung
      const stopped = () => ctx.intentionalStop || gen !== ctx.gen;
      const hungPromise = health.watchUntilHung(port, ctx, HEALTH_INTERVAL_MS, stopped);
      const exitPromise = exited;

      const result = await Promise.race([
        hungPromise.then((h) => (h ? "hung" : "ok")),
        exitPromise.then((e) => ({ kind: "exit", e })),
      ]);

      if (gen !== ctx.gen) continue; // a newer generation took over via restart

      if (result === "hung") {
        await onSentinelHit(ctx);
      }

      if (ctx.intentionalStop) {
        log.append({ type: "stopped", message: "intentional stop — not restarting" });
        break;
      }

      // --- classify exit / crash
      const code = result.kind === "exit" ? result.e.code : ctx.lastExit ? ctx.lastExit.code : null;
      const signal = result.kind === "exit" ? result.e.signal : ctx.lastExit ? ctx.lastExit.signal : null;
      const failure = classifyFailure(ctx, code, signal);

      // We only reach here on a crash (or an unreachable port), so respawn.
      const back = restartBackoff(code === null || code === undefined ? -1 : code, ctx);
      if (back.fatal) {
        await fatalExit(ctx, failure);
        return 1;
      }
      log.append({
        type: "restarting",
        message: `${failure}; backing off ${back.delayMs}ms (restarts=${ctx.restarts})`,
      });
      await sleep(back.delayMs);
      // loop re-runs: ensurePortClean + spawn
    }
  } finally {
    // Stop the cross-process monitor + detach the self-signal handlers.
    if (stopMonitor) clearInterval(stopMonitor);
    if (fs.existsSync(stopRequestPath(opts.workdir))) fs.rmSync(stopRequestPath(opts.workdir), { force: true });
    if (onSelfSignal) {
      process.removeListener("SIGINT", onSelfSignal);
      process.removeListener("SIGTERM", onSelfSignal);
    }
    // best-effort release path
    try {
      lockMgr.releaseLock();
      log.removePidFile();
    } catch (_err) {
      /* ignore */
    }
  }

  log.append({ type: "stopped", message: "daemon exited" });
  return ctx.fatal ? 1 : 0;
}

function classifyFailure(ctx, code, signal) {
  if (ctx.lastExit === undefined) return "port never restored after health failure";
  const stderr = readTail(ctx.stderrLogPath);
  if (stderr.includes(portLib.FATAL_MARKER)) {
    return `child exited with fatal load failure (code=${code || "-"}, signal=${signal || "-"})`;
  }
  return `child exited (code=${code === null || code === undefined ? "-" : code}, signal=${signal || "-"})`;
}

function readTail(p, maxBytes = 4096) {
  try {
    const fsN = require("node:fs");
    const st = fsN.statSync(p);
    const size = st.size;
    const bytes = Math.min(size, maxBytes);
    const fd = fsN.openSync(p, "r");
    const buf = Buffer.alloc(bytes);
    fsN.readSync(fd, buf, 0, bytes, size - bytes);
    fsN.closeSync(fd);
    return buf.toString("utf8");
  } catch (_err) {
    return "";
  }
}

async function onSentinelHit(ctx) {
  log.append({
    type: "health_check",
    message: `3 consecutive health failures on ${ctx.port} — marking hung, tree-killing child`,
  });
  // Primary target: the live child we spawned (ctx.child.pid is our child).
  let pid = ctx.child && ctx.child.pid ? ctx.child.pid : null;
  if (!pid) {
    // Fallback: child already exited (exit handler nulled ctx.child). Reclaim
    // the port owner ONLY if it positively matches our child via the two-layer
    // identity gate. NEVER kill an unverified PID here — a manual `dsh web` or
    // a real app could be holding the port.
    const owner = portLib.findOwner(ctx.port);
    if (owner) {
      const pf = log.readPidFile();
      const pidfileChildPid = pf ? pf.childPid : null;
      if (portLib.isOurChild(owner, pidfileChildPid, { dshBin: ctx.dshBin })) {
        pid = owner;
      }
    }
  }
  if (pid) portLib.forceKillPid(pid, "hung-health");
  await sleep(500); // let the kill settle
  // classify as a crash in the main loop (ctx.lastExit may not be set if the
  // exit handler raced; force classify via a marker):
  ctx.lastExit = ctx.lastExit || { code: null, signal: "hung" };
}

async function fatalExit(ctx, reason) {
  ctx.fatal = true;
  log.append({ type: "fatal", message: `dsh-web-daemon: FATAL too many immediate crashes — ${reason}` });
}

class LockError extends Error {
  constructor(msg) {
    super(msg);
    this.name = "LockError";
  }
}

// --- Programmatic surface --------------------------------------------------

module.exports = {
  run,
  startChild,
  requestStop,
  status,
  ensurePortClean,
  stopRequestPath,
  LockError,
};

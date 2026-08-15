"use strict";

/**
 * cli.js — command-line entry for the dsh-web-daemon.
 *
 * Commands: start | stop | restart | status
 * Flags:    --port <n>, --dsh-bin <path>, --force, --install-boot,
 *           --uninstall-boot, --help, --version
 *
 * `start` spawns a detached daemon subprocess running index.js's run() so the
 * calling terminal returns. `stop` signals the running daemon via a stop.request
 * marker and waits for it to exit. `status` reads daemon.pid / daemon.lock.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const daemon = require("./index");
const log = require("./lib/log");
const lockMgr = require("./lib/lock-and-pid");
const spawnLib = require("./lib/spawn");

const DEFAULTPORT = 3080;

function parseArgs(argv) {
  const opts = { port: DEFAULTPORT, command: null, force: false, dshBin: null, workdir: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--port":
        opts.port = Number(argv[++i]);
        if (!Number.isInteger(opts.port) || opts.port < 0) {
          throw new Error(`--port must be a non-negative integer, got ${argv[i - 1]}`);
        }
        break;
      case "--dsh-bin":
        opts.dshBin = argv[++i];
        break;
      case "--force":
        opts.force = true;
        break;
      case "--workdir":
        opts.workdir = argv[++i];
        break;
      case "--install-boot":
        opts.installBoot = true;
        break;
      case "--uninstall-boot":
        opts.uninstallBoot = true;
        break;
      case "--daemon":
        opts.daemon = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      case "--version":
      case "-v":
        opts.version = true;
        break;
      default:
        if (a.startsWith("-") && a !== "-") throw new Error(`unknown flag: ${a}`);
        positional.push(a);
    }
  }
  if (positional.length) opts.command = positional[positional.length - 1];
  return opts;
}

function printHelp() {
  const help = `
dsh-web-daemon — standalone Node daemon that hosts & auto-restarts the DeepSeek Harness \`dsh web\`.

Usage:
  node cli.js <command> [options]

Commands:
  start                  Start the daemon + dsh web child (detached) and return.
  stop                   Stop the daemon and its dsh web child (best-effort + tree-kill).
  restart                Stop then start.
  status                 Report running state: child pid, port, uptime, restarts.
  --install-boot         Create a .cmd wrapper + schtasks ONLOGON boot-start task.
  --uninstall-boot       Delete the ONLOGON boot-start task.

Options:
  --port <n>             Listener port passed to \`dsh web\` (default ${DEFAULTPORT};
                         0 = OS-assigned; then the port is learned from dsh's stdout).
  --dsh-bin <path>       Override the resolved @deepseek-ai/dsh/lib/bin.js path.
  --force                Override an in-use lockfile (interactive restart).
  --workdir <dir>        Run directory (log/pid/lock files). Defaults to the DSH web profile.
  --help, -h             Show this help.
  --version, -v          Show the version.
`;
  process.stdout.write(help);
}

function resolveRunConfig(opts) {
  // Resolve the run directory first (needed for log.setup before status/etc.).
  const workdir = opts.workdir || spawnLib.resolveWorkdir({});
  log.setup(workdir);
  return { ...opts, workdir };
}

/**
 * Start: ensure no live daemon already holds the lock, then spawn a detached
 * daemon that acquires the lock itself and runs daemon.run().
 */
async function commandStart(opts) {
  const already = lockMgr.readLock();
  if (already && lockMgr.childStillAlive(already.pid)) {
    if (!opts.force) {
      process.stdout.write(
        `dsh-web-daemon: already running (lock held by pid ${already.pid}).\n` +
          (await daemon.status(opts)) +
          "\n"
      );
      return 1;
    }
    // --force: stop the currently-running daemon FIRST so we never end up with
    // two daemons fighting over the same child and port. Just removing its lock
    // (reclaimStaleLock(true)) while the old daemon is alive would let a second
    // daemon start and both would kill each other's dsh child (Layer A identity
    // passes against the same pidfile childPid). A clean stop first avoids that.
    process.stdout.write(
      `dsh-web-daemon: --force given; stopping existing daemon ${already.pid} first\n`
    );
    await commandStop(opts);
  }

  // Resolve the dsh bin now so a bogus --dsh-bin is caught before detaching.
  let dshBin;
  try {
    dshBin = spawnLib.resolveDshBin(opts);
  } catch (err) {
    process.stderr.write(`dsh-web-daemon: ${err.message}\n`);
    return 1;
  }

  const daemonEntry = path.join(__dirname, "cli.js");
  const args = [daemonEntry, "--daemon", "--port", String(opts.port), "--workdir", opts.workdir];
  if (dshBin) {
    args.push("--dsh-bin", dshBin);
  }

  log.append({ type: "start", message: `start: detaching daemon node ${daemonEntry} ${args.join(" ")}` });

  const child = spawn(process.execPath, args, {
    cwd: opts.workdir,
    windowsHide: true,
    detached: true,
    stdio: "ignore",
  });
  child.unref(); // allow this terminal process to exit without killing the daemon.

  // Wait ~5s for the daemon to acquire the lock + latch the pidfile port.
  const ok = await waitForPidfilePort(opts, 5000);

  process.stdout.write(
    ok
      ? `dsh-web-daemon: started (daemon detached; port ${opts.port === 0 ? "OS-assigned" : opts.port})\n`
      : "dsh-web-daemon: started, but the daemon did not report a serving child within 5s — check daemon.log and `status`.\n"
  );
  return ok ? 0 : 1;
}

async function waitForPidfilePort(opts, timeoutMs) {
  const start = Date.now();
  return new Promise((resolve) => {
    const t = setInterval(() => {
      const pf = log.readPidFile();
      // Resolve when a child is latched with a known port (fixed port set
      // immediately; --port 0 set once the URL line is learned).
      if (pf && pf.childPid && pf.port !== null) {
        clearInterval(t);
        return resolve(true);
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(t);
        return resolve(false);
      }
    }, 200);
  });
}

/**
 * stop: read pidfile -> daemonPid; write stop.request marker; wait for the
 * daemon to exit; if it doesn't, hard-cleanup the child + daemon.
 */
async function commandStop(opts) {
  const pf = log.readPidFile();
  if (!pf || !pf.daemonPid) {
    process.stdout.write("dsh-web-daemon: not running (no pidfile)\n");
    return 0;
  }
  const daemonPid = pf.daemonPid;
  const daemonAlive = lockMgr.childStillAlive(daemonPid);
  if (!daemonAlive) {
    process.stdout.write(`dsh-web-daemon: pidfile stale (daemon ${daemonPid} not running); cleaning up\n`);
    log.removePidFile();
    lockMgr.releaseLock();
    return 0;
  }

  // Signal the running daemon to stop intentionally.
  const stopPath = daemon.stopRequestPath(opts.workdir);
  fs.writeFileSync(stopPath, new Date().toISOString());
  log.append({ type: "stopped", message: `stop: sent stop.request to daemon ${daemonPid}` });

  // Wait up to ~20s for the daemon to exit.
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (!lockMgr.childStillAlive(daemonPid)) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  const stopped = !lockMgr.childStillAlive(daemonPid);
  if (!stopped) {
    // Hard cleanup fallback: kill the recorded child and the daemon process.
    process.stdout.write(`dsh-web-daemon: daemon ${daemonPid} did not exit in time; forcing cleanup\n`);
    if (pf.childPid && lockMgr.childStillAlive(pf.childPid)) {
      const { forceKillPid } = require("./lib/port");
      forceKillPid(pf.childPid, "stop-fallback");
    }
    try {
      process.kill(daemonPid);
    } catch (_err) {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 500));
    log.removePidFile();
    lockMgr.releaseLock();
    return 0;
  }

  // Daemon gone: pidfile removed by the daemon itself; tidy any residue.
  if (fs.existsSync(log.pidPath())) log.removePidFile();
  lockMgr.releaseLock();
  process.stdout.write("dsh-web-daemon: stopped\n");
  return 0;
}

/** restart: stop then start (exit code reflects final start). */
async function commandRestart(opts) {
  const stopCode = await commandStop(opts);
  return commandStart(resolveRunConfig(opts));
}

/** status: read pidfile + lock and print. */
async function commandStatus(opts) {
  process.stdout.write((await daemon.status(opts)) + "\n");
  return 0;
}

// --- boot helpers ---------------------------------------------------------

function commandInstallBoot(opts) {
  let dshBin;
  try {
    dshBin = spawnLib.resolveDshBin(opts);
  } catch (err) {
    process.stderr.write(`dsh-web-daemon: ${err.message}\n`);
    return 1;
  }
  const node = process.execPath;
  const cliPath = path.join(__dirname, "cli.js");
  const cmdDir = path.join(__dirname, "bin");
  fs.mkdirSync(cmdDir, { recursive: true });
  const cmdPath = path.join(cmdDir, "dsh-web-daemon.cmd");
  // Absolute node + dsh-bin paths for reproducibility (plan §8).
  const dshArg = dshBin ? ` --dsh-bin "${dshBin}"` : "";
  const body = [
    "@echo off",
    `"${node}" "${cliPath}" start --port ${opts.port} --workdir "${opts.workdir}"${dshArg}`,
  ];
  fs.writeFileSync(cmdPath, body.join("\r\n") + "\r\n");

  const res = require("node:child_process").spawnSync(
    "schtasks",
    ["/Create", "/SC", "ONLOGON", "/TN", "dsh-web-daemon", "/TR", `"${cmdPath}"`, "/F"],
    { windowsHide: true, encoding: "utf8" }
  );
  if (res.status !== 0) {
    process.stderr.write(`schtasks failed: ${res.stdout || res.stderr}\n`);
    return 1;
  }
  process.stdout.write(`dsh-web-daemon: boot task installed (wrapper ${cmdPath})\n`);
  return 0;
}

function commandUninstallBoot() {
  const res = require("node:child_process").spawnSync(
    "schtasks",
    ["/Delete", "/TN", "dsh-web-daemon", "/F"],
    { windowsHide: true, encoding: "utf8" }
  );
  if (res.status !== 0) {
    process.stderr.write(`schtasks delete failed: ${res.stdout || res.stderr}\n`);
    return 1;
  }
  process.stdout.write("dsh-web-daemon: boot task removed\n");
  return 0;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`dsh-web-daemon: ${err.message}\n`);
    printHelp();
    return 1;
  }

  if (opts.version) {
    const pkg = require("./package.json");
    process.stdout.write(`dsh-web-daemon ${pkg.version}\n`);
    return 0;
  }
  if (opts.help) {
    printHelp();
    return 0;
  }
  if (opts.installBoot) return commandInstallBoot(resolveRunConfig(opts));
  if (opts.uninstallBoot) return commandUninstallBoot();

  resolveRunConfig(opts);

  // Internal detached-daemon entry: `node cli.js --daemon --port ... --workdir ...`
  if (opts.daemon) {
    const logDaemon = require("./lib/log");
    const pkg = require("./package.json");
    process.on("uncaughtException", (err) => {
      try { logDaemon.append({ type: "fatal", message: `uncaughtException: ${err.stack || err.message}` }); } catch (_e) { /* ignore */ }
      process.exit(1);
    });
    process.on("unhandledRejection", (reason) => {
      try { logDaemon.append({ type: "fatal", message: `unhandledRejection: ${String(reason)}` }); } catch (_e) { /* ignore */ }
    });
    logDaemon.append({ type: "start", message: `daemon entry (version ${pkg.version}) starting run()` });
    // run() resolves to the daemon's exit code (1 on a fatal crash-loop), so the
    // caller's terminal/observer sees a non-zero exit on fatal — required by plan.
    const exitCode = await daemon.run({ port: opts.port, dshBin: opts.dshBin, workdir: opts.workdir });
    return exitCode;
  }

  switch (opts.command) {
    case "start":
      return commandStart(opts);
    case "stop":
      return commandStop(opts);
    case "restart":
      return commandRestart(opts);
    case "status":
      return commandStatus(opts);
    default:
      process.stderr.write("dsh-web-daemon: unknown/unspecified command.\n");
      printHelp();
      return 1;
  }
}

module.exports = { main };

// Direct invocation: `node cli.js ...`
if (require.main === module) {
  const argv = process.argv.slice(2);
  main(argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`dsh-web-daemon: ${err.stack || err.message}\n`);
      process.exitCode = 1;
    });
}

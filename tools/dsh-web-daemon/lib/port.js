"use strict";

/**
 * lib/port.js — known-port resolution + ownership verification/cleanup.
 *
 * Responsibilities (plan §4/§5/§9):
 *  - resolveProbePort: fixed-port fast path by default; only for `--port 0`
 *    tail web-stdout.log for the `dsh web: http://127.0.0.1:<port>` line.
 *  - findOwner: which PID holds 127.0.0.1:port (netstat).
 *  - isOurChild: TWO-layer identity gate — (A) pid === pidfile childPid AND
 *    (B) CommandLine contains our resolved dsh bin path AND 'web'. Only when
 *    BOTH match is a kill authorized. Never kill an unverified PID (protects a
 *    manually-started legit `dsh web`, which shares bin path + 'web' with ours).
 *  - forceKillPid: taskkill /PID <pid> /T /F, tree-style.
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");

// Regex matched against dsh's stdout line:
//   dsh web: http://127.0.0.1:<port>  (optional ` (LAN: http://<ip>:<port>)` suffix).
const URL_LINE = /dsh web:\s*http:\/\/127\.0\.0\.1:(\d+)/;

/** A fatal startup marker printed by dsh's app-boot on load failure. */
const FATAL_MARKER = "dsh: fatal load failure";

/**
 * Determine the port to health-check.
 * Default: the fixed port passed on the CLI (known up front — no stdout
 * parsing). Only when opts.port === 0 do we learn it from the stdout log line.
 * @param {{port:number}} opts
 * @param {string} stdoutLogPath
 * @param {number} timeoutMs
 * @returns {Promise<number>}
 */
async function resolveProbePort(opts, stdoutLogPath, timeoutMs) {
  if (opts.port !== 0) return opts.port; // fast path, no file tailing.
  return learnPortFromLogFile(stdoutLogPath, timeoutMs);
}

/**
 * OPTIONAL mode ONLY (used when --port 0). dsh prints the URL line to its
 * stdout, which we redirect to web-stdout.log (a plain file FD, not a pipe).
 * Tail-search the file to extract the port.
 * @param {string} logPath
 * @param {number} timeoutMs
 * @returns {Promise<number>}
 */
function learnPortFromLogFile(logPath, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      try {
        if (fs.existsSync(logPath)) {
          const content = fs.readFileSync(logPath, "utf8");
          const m = content.match(URL_LINE);
          if (m) {
            clearInterval(timer);
            resolve(Number(m[1]));
            return;
          }
        }
        // stderr may hold a fatal marker -> the caller classifies via its stderr
        // read when learning fails; index.js checks the fatal marker separately.
      } catch (_err) {
        /* keep polling */
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for dsh web URL line in ${logPath}`));
      }
    }, 250);
    if (typeof timeoutMs === "number" && timeoutMs <= 0) {
      clearInterval(timer);
      reject(new Error(`Timeout ${timeoutMs}ms is not positive`));
    }
  });
}

/**
 * Find the PID owning `port` on 127.0.0.1 via netstat.
 * @param {number} port
 * @returns {number|null} owning PID or null
 */
function findOwner(port) {
  try {
    const res = spawnSync("netstat", ["-ano"], { windowsHide: true, encoding: "utf8" });
    if (res.status !== 0) return null;
    const want = `:${port}`;
    const lines = res.stdout.split(/\r?\n/);
    for (const line of lines) {
      // netstat -ano row:   TCP    127.0.0.1:3080    0.0.0.0:0    LISTENING    12345
      // Only a LISTENING row on the exact local address is an authoritative
      // "owner". A row in another state on the same port is a still-active
      // client connection; its last PID is the client process, NOT the owner,
      // so it must not be reported (avoids a spurious stale-owner or
      // port-held result from an established 127.0.0.1:<client>->127.0.0.1:port row).
      if (line.trim().startsWith("TCP") && line.includes("127.0.0.1" + want) && line.includes("LISTENING")) {
        const parts = line.trim().split(/\s+/);
        const pid = Number(parts[parts.length - 1]);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
    }
    return null;
  } catch (_err) {
    return null;
  }
}

/**
 * Confirmatory identity gate: does `pid`'s CommandLine contain our resolved dsh
 * bin path AND the literal token `web`? Uses Get-CimInstance Win32_Process.
 * @param {number} pid
 * @param {object} opts
 * @param {string} opts.dshBin
 * @returns {boolean}
 */
function commandLineMatchesOurChild(pid, opts = {}) {
  try {
    const res = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ],
      { windowsHide: true, encoding: "utf8", timeout: 5000 }
    );
    if (res.status !== 0 || !res.stdout) return false;
    const cmdline = res.stdout.trim();
    if (!cmdline) return false;
    const bin = (opts.dshBin || "").toLowerCase().replace(/\//g, "\\");
    const lower = cmdline.toLowerCase().replace(/\//g, "\\");
    if (bin && !lower.includes(bin)) return false;
    if (!/\bweb\b/.test(lower)) return false;
    return true;
  } catch (_err) {
    return false;
  }
}

/**
 * AUTHORITATIVE identity check: is `pid` the child WE spawned?
 * Layer A — AUTHORITATIVE: pid === pidfile childPid (the exact child this
 *   daemon started). A PID that owns the port but is not our recorded child is
 *   never ours.
 * Layer B — CONFIRMATORY GATE: CommandLine contains our resolved dsh bin path
 *   AND 'web' (guard against a stale pidfile pointing at a recycled PID).
 * BOTH must be true to authorize a kill. NEVER rely on Layer B alone (a manual
 * `dsh web` rides the same bin + 'web' command line).
 * @param {number} pid
 * @param {number|null} pidfileChildPid
 * @param {object} opts
 * @returns {boolean}
 */
function isOurChild(pid, pidfileChildPid, opts = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  // Layer A (authoritative)
  const layerA = Number(pidfileChildPid) === Number(pid);
  if (!layerA) return false;
  // Layer B (confirmatory gate)
  return commandLineMatchesOurChild(pid, opts);
}

/**
 * Kill a stale holder, tree-style. NEVER call on an unverified PID.
 * @param {number} pid
 * @param {string} [reason]
 * @returns {boolean} true if taskkill exited 0.
 */
function forceKillPid(pid, reason = "") {
  const res = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
    windowsHide: true,
    encoding: "utf8",
  });
  const ok = res.status === 0;
  return ok;
}

module.exports = {
  resolveProbePort,
  learnPortFromLogFile,
  findOwner,
  isOurChild,
  forceKillPid,
  commandLineMatchesOurChild,
  URL_LINE,
  FATAL_MARKER,
};

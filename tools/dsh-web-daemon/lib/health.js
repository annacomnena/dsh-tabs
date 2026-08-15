"use strict";

/**
 * lib/health.js — port liveness poll.
 *
 * checkHealth: http.get toward http://127.0.0.1:<port> with a timeout; any HTTP
 * response (even 4xx/5xx) counts as reachable. ECONNREFUSED / ETIMEDOUT / our
 * own timeout => not reachable.
 *
 * watchUntilHung: polls every intervalMs until 3 CONSECUTIVE failures (hung).
 * Resets the consecutive-failure counter on a success. Callers only await this
 * while the child is up (never mid-restart/backoff), so failures here genuinely
 * mean the server stopped answering.
 *
 * Uses node:http + setTimeout + request.destroy on timeout (no extra deps).
 */

const http = require("node:http");

/**
 * Probe http://127.0.0.1:<port> once.
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true if reachable.
 */
function checkHealth(port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/", timeout: timeoutMs },
      (res) => {
        res.resume(); // drain so the socket can be reused/handled
        resolve(true); // any response => server is up (reachability, not status)
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("health timeout"));
    });
    req.on("error", () => {
      resolve(false); // ECONNREFUSED / ETIMEDOUT / abort
    });
  });
}

/**
 * Poll until 3 consecutive failures => resolve (meaning "hung").
 * @param {number} port
 * @param {object} ctx — { restarts, } etc.; only uses ctx to avoid a loop while
 *                       a new child is booting is handled by the caller.
 * @param {number} intervalMs
 * @param {() => boolean} [shouldStop] — optional: when it returns true, stop polling
 *                                       and resolve with `false` (not hung).
 * @returns {Promise<boolean>} true = hung (3 consecutive failures).
 */
async function watchUntilHung(port, ctx, intervalMs = 10_000, shouldStop) {
  let misses = 0;
  const CONSECUTIVE = 3;
  for (;;) {
    if (shouldStop && shouldStop()) return false;
    const ok = await checkHealth(port, 3000);
    if (shouldStop && shouldStop()) return false;
    if (ok) {
      if (misses > 0) {
        ctx.healthMisses = misses;
        misses = 0;
      }
      // stay silent on stable success; log transitions only.
      await sleep(intervalMs);
      continue;
    }
    misses += 1;
    ctx.healthMisses = misses;
    if (misses >= CONSECUTIVE) {
      ctx.lastHealthMisses = misses;
      return true; // hung
    }
    // single/retry misses — keep polling.
    await sleep(intervalMs);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { checkHealth, watchUntilHung };

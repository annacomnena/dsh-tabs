"use strict";

/**
 * lib/spawn.js — resolve the dsh bin to an absolute node-entry path and build
 * the spawn spec for `node <dsh bin> web --port <port>` with file FDs.
 *
 * No extra identity marker flag is passed to the child. Child identity is
 * established by the pidfile childPid (authoritative) + a CommandLine
 * bin-path check (confirmatory gate), per plan §4/§5. Invocation is always
 * `node <bin> web`, never `npx`.
 */

const fs = require("node:fs");
const path = require("node:path");

/**
 * The default known dsh bin under the npx cache. Environment-specific (the
 * hash changes on npm updates); re-resolved via require.resolve when running
 * from a project that has @deepseek-ai/dsh installed. See --dsh-bin and README.
 * @type {string}
 */
const DEFAULT_NPX_DSH_BIN =
  "C:\\Users\\Annacomnena\\AppData\\Local\\npm-cache\\_npx\\1e7f6d9597241db0\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js";

/**
 * Resolve the dsh bin to an absolute node-entry path.
 * Ordered attempts (plan §4):
 *   a. opts.dshBin (explicit --dsh-bin) — highest precedence.
 *   b. require.resolve('@deepseek-ai/dsh/lib/bin.js') from an installed project.
 *   c. the known npx-cache absolute path (default).
 * @param {object} [opts]
 * @returns {string} absolute path to the dsh entry file.
 */
function resolveDshBin(opts = {}) {
  if (opts.dshBin) {
    if (!fs.existsSync(opts.dshBin)) {
      throw new Error(
        `dsh-bin not found at the given path: ${opts.dshBin}. ` +
          "Set --dsh-bin to an existing @deepseek-ai/dsh/lib/bin.js, or run from " +
          "a project that has @deepseek-ai/dsh installed."
      );
    }
    return opts.dshBin;
  }

  try {
    const resolved = require.resolve("@deepseek-ai/dsh/lib/bin.js");
    if (resolved && fs.existsSync(resolved)) return resolved;
  } catch (_err) {
    /* fall through */
  }

  if (fs.existsSync(DEFAULT_NPX_DSH_BIN)) return DEFAULT_NPX_DSH_BIN;

  throw new Error(
    "@deepseek-ai/dsh not found. Run from a project that has @deepseek-ai/dsh installed, " +
      "or pass --dsh-bin <absolute path to @deepseek-ai/dsh/lib/bin.js>."
  );
}

/**
 * Build the argument list for spawning the dsh web child.
 * @param {string} dshBin
 * @param {number} port
 * @returns {string[]} ['<dshBin>', 'web', '--port', '<port>']
 */
function buildSpawnArgs(dshBin, port) {
  return [dshBin, "web", "--port", String(port)];
}

/**
 * Compute the daemon run-directory (child cwd + our log/pid/lock files).
 * Default: the DSH web profile dir, falling back to DSH_HOME when the profile
 * does not exist. Honours an explicit opts.workdir override (tests).
 * @param {object} [opts]
 * @returns {string}
 */
function resolveWorkdir(opts = {}) {
  if (opts.workdir) return opts.workdir;
  const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || "", ".dsh");
  const profile = path.join(home, "profiles", "web");
  if (fs.existsSync(profile)) return profile;
  if (fs.existsSync(home)) return home;
  return process.cwd();
}

/**
 * Build the spawn spec for `node <dshBin> web --port <port>`.
 * Opens append-mode file FDs for the child's stdout/stderr (deliberately NOT
 * pipes, to avoid Windows pipe-buffer backpressure deadlock/EPERM) and returns
 * those paths so index.js can tail web-stdout.log for `--port 0` and read
 * web-stderr.log for the fatal marker.
 *
 * @param {{dshBin:string, port:number, workdir:string}} arg
 * @returns {{cmd:string, args:string[], options:object,
 *            stdoutPath:string, stderrPath:string, stdoutFd:number, stderrFd:number}}
 */
function buildSpawnSpec({ dshBin, port, workdir }) {
  const stdoutPath = path.join(workdir, "web-stdout.log");
  const stderrPath = path.join(workdir, "web-stderr.log");
  const stdoutFd = fs.openSync(stdoutPath, "a");
  const stderrFd = fs.openSync(stderrPath, "a");

  return {
    cmd: process.execPath, // the same Node that is running the daemon
    args: buildSpawnArgs(dshBin, port),
    options: {
      cwd: workdir,
      windowsHide: true,
      detached: false,
      stdio: ["ignore", stdoutFd, stderrFd],
    },
    stdoutPath,
    stderrPath,
    stdoutFd,
    stderrFd,
  };
}

module.exports = {
  resolveDshBin,
  buildSpawnArgs,
  buildSpawnSpec,
  resolveWorkdir,
  DEFAULT_NPX_DSH_BIN,
};

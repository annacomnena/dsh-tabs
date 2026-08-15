# 2026-08-15 — dsh-web-daemon: Standalone Node daemon that hosts & auto-restarts `dsh web`

Status: **PLAN ONLY — no implementation yet.**

A NEW, independent tool (NOT a DSH plugin) located at `G:\code\dsh-tabs\tools\dsh-web-daemon\`.
Its single job: spawn the real `dsh web` process, learn its port, keep it alive (restart on crash, health-check, kill hung instances), and expose a tiny `start / stop / restart / status` CLI. It is NOT a Windows service and does NOT use PM2.

All "VERIFIED FACTS" below are from completed research and are trusted as ground truth for this plan.

---

## 1. Goal, Non-Goals, User-facing Commands

### Goal
A pure-Node (single small codebase) daemon in `tools/dsh-web-daemon/` that:
1. Spawns the real DSH web server (`node <dsh bin> web`) directly (not via `npx`).
2. Uses a FIXED `--port` (default 3080) and probes that known port directly for health/restart — stdout parsing is an OPTIONAL mode used only when the user runs `--port 0` (OS-assigned), where the real port must be read from the stdout line.
3. Auto-restarts when the child crashes (with a crash-loop guard + exponential backoff).
4. Health-checks the port and force-restarts hung instances.
5. Cleans up the port/child on stop so no orphan holds 3080.
6. Logs everything with ISO timestamps and persists a pidfile.

### Non-goals (explicitly rejected to keep scope tight)
- Windows service / systemd / PM2. (Optional `schtasks` boot-start is a helper, listed below, not the daemon.)
- Editing/rebuilding DSH web itself. The GUI feature-space is out of scope.
- Managing per-session GUI "workspace" cwd — that is DSH web's own per-session state and unrelated to the daemon's cwd.
- Ports other than the default 127.0.0.1:3080 unless overridden (see §7 Config). Default is a FIXED port probed directly; `--port 0` is supported but requires the stdout-parse mode (§4).
- Anything beyond the single dsh child: no health-checking of the GUI content, only port reachability.

### User-facing commands (CLI surface)
Implemented by `cli.js` (thin) delegating to `index.js` / `lib/*`.

| Command | Behavior |
|---|---|
| `daemon start` | If already running → refuse (print status). Else acquire lockfile, spawn child, wait for port, write pidfile+lockfile. |
| `daemon stop` | If pidfile present → read daemonPid, send stop, wait for port release ≤5s (fallback to `taskkill /T /F`), clear pidfile. Else "not running". |
| `daemon restart` | `stop` then `start` (atomic-ish: exit code reflects final `start`). |
| `daemon status` | Print running state: child pid, port, uptime, last event, crash-restart count. |
| `daemon --install-boot` | Create a `.cmd` wrapper + `schtasks /Create /SC ONLOGON` (optional boot-start; see §8). |
| `daemon --uninstall-boot` | Delete the schtask (optional). |

Flags:
- `--port 3080` overrides the listener port (default 3080).
- `--dsh-bin <path>` overrides the resolved dsh bin path (reproducibility; e.g. tests).
- `--force` optionally overrides an in-use lockfile (interactive users; see §4 edge case).

---

## 2. File tree under `tools/dsh-web-daemon/`

```
tools/dsh-web-daemon/
├── index.js                 # Daemon entry: spawn orchestration, state machine, event loop
├── cli.js                   # arg parsing + command dispatch to index.js APIs
├── package.json             # name, "bin": {"dsh-web-daemon":"./cli.js"}, type:commonjs, node>=20
├── README.md                # usage, install-boot, troubleshooting
├── lib/
│   ├── spawn.js             # resolve dsh bin + build spawn spec + write FDs
│   ├── port.js              # probe-port resolution (fixed by default, stdout line for --port 0); verify/find+kill stale owner
│   ├── health.js            # HTTP poll loop on the resolved port
│   ├── log.js               # append-only ISO logger + size-rotate + atomic pidfile write
│   └── lock-and-pid.js      # single-instance lockfile mgmt (start/stop guard + stale reclaim)
└── bin/
    └── dsh-web-daemon.cmd   # optional ONLOGON wrapper (created by --install-boot)
```

Keep it dependency-free (Node builtins only: `node:child_process`, `node:net`, `node:http`, `node:fs`, `node:path`, `node:os`, `node:events`, `node:crypto`). No npm install required to run.

---

## 3. Per-module responsibilities + function-level signatures

### `index.js` — Daemon orchestrator (the long-lived process when started)
Responsibilities: build/acquire the child, own the restart/backoff/health/stop state machine, coordinate the modules below.

Key functions (CommonJS, `module.exports` shapes inline):

```js
// Spawn the child with the correct spec; returns childHandle {child, port, spawnTime}.
async function startChild(opts, ctx) -> Promise<{port}>
    // 1. ensurePortClean() — verify any holder is OUR child (pidfile childPid) before killing
    // 2. spawn via lib/spawn.js
    // 3. resolve probe port via port.resolveProbePort (fixed port fast-path, or stdout line for --port 0)
    // 4. record spawnTime=Date.now(), restarts accounting for crash-loop guard

// Core state machine owner.
async function run(opts) -> Promise<void>   // sets up fds, logs, subscribes 'exit', runs health loop
function onChildExit(code, signal, ctx)      // classify intentional vs crash, restart or fatal
function restartBackoff(exitCode, ctx) -> {delayMs, fatal:boolean}
function onSentinelHit(ctx)                  // 3 consecutive health fails -> hung -> tree-kill + restart
function alreadyRunningReport(ctx) -> void

// Stop path (called from CLI stop or received shutdown signal).
async function requestStop(ctx) -> Promise<void>

module.exports = { run, startChild, requestStop, status };
```

`ctx` (mutable state object) fields: `{ child, port, spawnTime, restarts, sentinelMisses, intentionalStop, fds, opts, daemonCwd }`.

### `lib/spawn.js` — bin resolution + spawn spec
Responsibilities: locate the real `dsh` bin; produce the exact `spawn` spec with file FDs (no pipes). No identity marker is injected — child identity comes from the pidfile childPid + a verified CommandLine gate (§5), avoiding any unknown dsh flag.

```js
// Resolve the dsh bin to an absolute node-entry path.
function resolveDshBin() -> string
    // Ordered attempts (see §5):
    //  a. opts.dshBin (set by --dsh-bin) if provided
    //  b. require.resolve('@deepseek-ai/dsh/lib/bin.js') from a project that has it
    //  c. the known npx-cache absolute path (documented; user-editable)
    // Verification of the resolved file is optional but recommended in debug mode.

function buildSpawnArgs(dshBin, port) -> string[]
    // ['<dshBin>', 'web', '--port', String(port)]
    // NOTE: no extra marker flag is passed. Child identity is established by the
    // pidfile childPid (authoritative) + CommandLine bin-path check (gate).

// Build the spawn spec. Returns the options object for node:child_process.spawn.
function buildSpawnSpec({dshBin, port, stdoutFd, stderrFd, workdir}) -> {cmd, args, options}
    // options = { cwd: workdir, windowsHide:true, detached:false,
    //             stdio:['ignore', stdoutFd, stderrFd] }

module.exports = { resolveDshBin, buildSpawnArgs, buildSpawnSpec };
```

### `lib/port.js` — known-port resolution + ownership verification/cleanup
Responsibilities: resolve the actual listening port ahead of the health check (known fixed port by default, or learned from the stdout line ONLY for `--port 0`); detect stale owners of the port and kill them ONLY when positively identified as OUR dsh child.

```js
// Determine the port to health-check. Default: the fixed port passed on the CLI
// (known up front — NO stdout parsing needed). Only when port === 0 do we learn
// it from the stdout log line (see learnPortFromLogFile below).
function resolveProbePort(opts, stdoutLogPath, timeoutMs) -> Promise<number>
    // if opts.port !== 0 -> return opts.port immediately (fast path, no file tailing)
    // else -> learnPortFromLogFile(stdoutLogPath, timeoutMs)

// OPTIONAL mode ONLY (used when --port 0). Because stdout is a plain file FD
// (not a pipe), dsh's `console.log("dsh web: http://127.0.0.1:<port>")` lands in
// the file too. Poll the file tail to extract the port line.
async function learnPortFromLogFile(logPath, timeoutMs) -> Promise<number>
    // Tail-search for /dsh web: http:\/\/127\.0\.0\.1:(\d+)/ in the stdout log file.
    // Resolve once matched; reject on timeout or fatal marker in stderr.

// Find the PID owning `port` on 127.0.0.1 via netstat.
function findOwner(port) -> number | null

// AUTHORITATIVE identity check: is `pid` the child WE spawned? First consult the
// pidfile childPid (the exact child this daemon started). If pid !== childPid it
// is NOT ours — do NOT kill. As a CONFIRMATORY safety gate, additionally require
// the CommandLine to contain our resolved dsh bin path AND 'web' (via
// `Get-CimInstance Win32_Process`). Both must be true to authorize a kill.
// This prevents killing a legit `dsh web` started manually (rides the SAME bin +
// same command line, so the path check alone is NOT sufficient).
function isOurChild(pid, pidfileChildPid, opts) -> boolean

// Kill a stale holder, tree-style. NEVER called on an unverified pid.
async function forceKillPid(pid, reason) -> Promise<void>
    // spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'])

module.exports = { resolveProbePort, learnPortFromLogFile, findOwner, isOurChild, forceKillPid };
```

### `lib/health.js` — port liveness poll
```js
// Poll the resolved port every intervalMs (default 10_000), http.get with
// timeoutMs (default 3000). Returns boolean reachable.
async function checkHealth(port, timeoutMs) -> Promise<boolean>
    // resolves true on 2xx/any HTTP response; false on ECONNREFUSED/ETIMEDOUT/timeout.
    // Any response (even 4xx/5xx) counts as "server is up" — reachability, not status code.

// Poll until 3 consecutive failures -> resolve true "hung".
async function watchUntilHung(port, ctx, intervalMs) -> Promise<void>
    // resets counters on a success; tolerates failures during backoff because
    // callers only `await` this while the child is up (no poll-check mid-restart).

module.exports = { checkHealth, watchUntilHung };
```

### `lib/log.js` — ISO logger, rotation, atomic pidfile
```js
function append(entry) -> void          // {ts,type,message} => `ISO | <type> | <msg>\n` appended to daemon.log
function rotateIfNeeded() -> void       // if daemon.log > ~10MB, rename to daemon.log.1 then start fresh
function writePidFile({daemonPid, childPid, port, startedAt, restarts}) -> void  // atomic temp+rename to daemon.pid (JSON)
function clearChildPid() -> void        // rewrite daemon.pid with childPid:null
function removePidFile() -> void
module.exports = { append, rotateIfNeeded, writePidFile, clearChildPid, removePidFile };
```

### `lib/lock-and-pid.js` — single-instance guard
```js
function acquireLock() -> bool          // O_EXCL create of daemon.lock writing {pid,pwd,ts}; false if exists
function releaseLock() -> void
function reclaimStaleLock(myselfUnchallenged) -> bool  // if lockholder proc dead OR --force, remove lock
function readPidFile() -> object | null
function childStillAlive(pid) -> bool   // Get-Process guard / process.kill(pid,0) semantics
module.exports = { acquireLock, releaseLock, reclaimStaleLock, readPidFile, childStillAlive };
```

### `cli.js` — arg parsing + dispatch
```js
// argv[1] in {start|stop|restart|status}; flags --port, --dsh-bin, --force, --install-boot, --uninstall-boot, --daemon (internal).
function main(argv) -> int              // 0 ok, non-zero on failure.
```

---

## 4. Spawn command, bin resolution, port learning

### Exact spawn
Per the advisory checklist (point 1 — follows ADVICE exactly):

```js
const child = spawn(nodeExe, [dshBin, 'web', '--port', String(port)],
  {
    cwd: workdir,               // = profile-or-home; DSH GUI workspace is unrelated to daemon cwd
    windowsHide: true,
    detached: false,
    stdio: ['ignore', stdoutFd, stderrFd],   // stdout/stderr = open file FDs, NOT pipes
  });
```

- `nodeExe`: `process.execPath` of the daemon (the same Node running the daemon is fine).
- `stdoutFd` / `stderrFd`: `fs.openSync(join(logsDir,'web-stdout.log'),'a')` and `...web-stderr.log` opened append mode. This deliberately avoids `'pipe'` to prevent Windows pipe-buffer backpressure deadlock/EPERM. The daemon never captures via an untaken pipe.
- `detached:false` keeps the child a sibling so `taskkill /T` can be used and the daemon can own the restart. (We still use `taskkill` for tree-kill on stop.)

### Resolving the dsh bin (do NOT use `npx`)
The last/main process (`node .../dsh/lib/bin.js web`) owns the socket. Resolve that entry file:

1. `--dsh-bin` if the user set it explicitly (highest precedence for reproducibility / tests).
2. `require.resolve('@deepseek-ai/dsh/lib/bin.js')` — available when running from a project that has dsh installed.
3. **Default** known absolute path under the npx cache, e.g.
   `C:\Users\Annacomnena\AppData\Local\npm-cache\_npx\<hash>\node_modules\@deepseek-ai\dsh\lib\bin.js`.
   The plan notes this hash is environment-specific; `--install-boot` writes whatever was resolved at install time, and the README documents how to find it (`Get-ChildItem ...\_npx\*\node_modules\@deepseek-ai\dsh\lib\bin.js`).

`buildSpawnArgs` verifies the resolved file exists; if not, it errors with a clear "run from a project that has @deepseek-ai/dsh installed, or set dshBin" message.

### Port: FIXED by default, stdout-parse optional (only for `--port 0`)
The daemon uses a **fixed `--port`** (default 127.0.0.1:3080) by default. Because the port is known up front, the health check and stale-port cleanup probe `ctx.port` directly — **no stdout parsing is needed for the normal case.** This is the recommended, simplest, most health-check-friendly path.

`dsh web --port <n>` is a documented, real flag (verified: `dsh-web-app/lib/startup.js` declares `--port <port>`, "pass 0 to let the OS pick a free one"). So the daemon always passes `--port <n>`; the only question is whether it has to later LEARN the port.

- **Default path (fixed port, e.g. 3080):** `ctx.port = opts.port` immediately. `resolveProbePort` returns it without touching the stdout log. Health check and pidfile use it directly. Simplest and unambiguous.
- **`--port 0` path (OS-assigned, OPTIONAL):** the real port is unknown until bind. The daemon then polls the tail of the stdout log file for the regex `dsh web: http:\/\/127\.0\.0\.1:(\d+)`. Verified format: `dsh web` prints `dsh web: http://127.0.0.1:<port>` (with an optional ` (LAN: http://<ip>:<port>)` suffix that does not break the regex) at `dsh-web-app/lib/index.js:107`.

Since the default is a fixed port, the stdout-tail port-learn path is implemented but is only armed when `--port 0` is passed. Timeline for that optional path:
1. Spawn child with an empty/truncated stdout log file (rotate on start).
2. Poll the file every ~250ms up to a timeout (default 30s).
3. First match resolves the port; store it on `ctx.port` and write pidfile.
4. If the child exits (fatal marker) before matching → classify as crash, restart/backoff.

Port binding notes (verified against `dsh-web-app`):
- `--port <n>` is passed through to the web app and configures the listener.
- `--host` is NOT daemon-overridable: `dsh web` rejects `--host 0.0.0.0` for safety (`startup.js`). The daemon binds 127.0.0.1 only and exposes only `--port`.
- The daemon's own `--port` default is 3080; `--port 0` means OS-assigned and selects the stdout-parse path.

---

## 5. Restart / backoff / health / stop state machine

Guard ordering (mirrors ADVICE point 2–5, applied verbatim):

### Exit classification
- `ctx.intentionalStop === true` → do NOT restart; this is a deliberate stop (from `stop`/`restart`/shutdown signal).
- Child exited with the **fatal marker** `dsh: fatal load failure` on stderr (dsh-app-boot lib/index.js:1042-1066) → treated as crash; restart with the backoff path below.
- Otherwise a nonzero exit while not stopping → crash → restart.

### Crash-loop guard + exponential backoff (ADVICE #3, exact)
- On each spawn record `ctx.spawnTime = Date.now()`.
- On exit: `uptime = Date.now() - ctx.spawnTime`.
- If `uptime < 5000ms` (crash-loop signal):
  - `ctx.restarts += 1`
  - delay = `Math.min(2000 * 2 ** ctx.restarts, 60_000)` ms
  - if `ctx.restarts > 10` consecutive immediate crashes → **fatal-exit**: write `fatal` marker to daemon.log with last exit code, log `dsh-web-daemon: FATAL too many crashes`, stop re-spawning, exit non-zero.
- If `uptime >= 5000ms` (stable child): `ctx.restarts = 0` (reset the counter).
- Log `start|crashed|restarting` events with the computed delay.

### Port cleanup + child-identity verification (ADVICE #4, hardened)
Before each spawn, and on crash before re-spawn:
1. `findOwner(port)` — netstat lookup.
2. If a PID owns the port, verify identity via `isOurChild` BEFORE killing. **NEVER kill an unverified PID.**
3. Identity check is TWO layers (both must pass to authorize a `taskkill`):
   - **Layer A — AUTHORITATIVE:** the PID must equal the pidfile `childPid` (the exact child this daemon spawned). This is the true "is it OUR child" test. A PID that owns the port but is NOT our recorded child is never ours.
   - **Layer B — CONFIRMATORY GATE:** the PID's CommandLine (via `Get-CimInstance Win32_Process`) must contain our resolved **dsh bin path** AND `web`. This guards against a stale pidfile pointing at a recycled PID and is cheap to check.
4. If BOTH layers match → `forceKillPid` via `taskkill /PID <pid> /T /F` (tree kill), log the reason. If EITHER fails → skip and log "port <port> in use by pid <pid>; not identified as our child — not touching".

**Why Layer A is required (do not rely on Layer B alone).** A `dsh web` started manually by the user runs `node <dshBin> web --port 3080` — the exact same bin path and `web` token as our spawned child. The CommandLine check therefore CANNOT distinguish a manual `dsh web` from ours. Only the pidfile `childPid` can. Killing on the path check alone would wrongly kill a user's manually-started `dsh web` that happens to be holding port 3080. Requiring `pid === pidfile.childPid` closes that hole.

This also means the daemon does NOT proactively kill an unrelated process blocking port 3080 — it re-arms, crashes, and ultimately goes FATAL, leaving the foreign holder untouched (see §9 edge case 2).

### Health check (ADVICE #5)
- After a successful spawn + port resolve, start `watchUntilHung(port, ctx)`.
- Poll every 10s with `http.get` timeout 3000ms toward `http://127.0.0.1:<port>`.
- `ECONNREFUSED` / timeout → failure. **Any** HTTP response (even 4xx/5xx) → success (reachability).
- 3 consecutive failures → treat as hung → `forceKillPid(child.pid)` → classify as crash (restart/backoff).
- **Tolerate during backoff/restart**: the daemon does not run a health poll while a restart is in progress; it re-arms only after the new child's port is resolved.
- Log each transition (`health_check` event on state changes, not on every poll).

### Stop sequence (Windows reality — best-effort, NOT graceful)
`requestStop` (do NOT promise graceful shutdown on Windows; this is a best-effort hard stop):
1. Set `ctx.intentionalStop = true`.
2. `child.kill('SIGTERM')` as a best-effort first attempt. On Windows this maps to a HARD `TerminateProcess` — it is NOT a graceful signal, so set README expectation: shutdown is not soft.
3. Wait up to 5s for the child `exit` event **and** the port to release (`verifyPortReleased` — poll `findOwner` until null, or the child exit). Polling is the real gate: the child may exit but leave a lingering socket, or vice-versa.
4. If not released within 5s → `forceKillPid(child.pid)` via `taskkill /PID <pid> /T /F` (tree kill, covers any grandchildren).
5. `clearChildPid()` (set childPid null), log `stopped`, `releaseLock()`.

### State machine summary (top-level loop)
```
run():
  acquire lock
  loop:
    ensurePortClean()            # only verified (pidfile childPid + CommandLine) kills
    child = spawn(...)
    port = resolveProbePort(...)  # fixed port fast-path; stdout line only for --port 0
    arm health watchUntilHung
    await events:
       exit  -> handleExit()   (classify; restart or fatal or stop)
       hung  -> forceKill + handleExit()
       (stop/shutdown -> requestStop -> break)

handleExit():
  if intentionalStop: break / no restart
  log crashed; compute backoff; await delay; loop
```

---

## 6. Logging & pidfile details

- **`daemon.log`**: append lines `ISO | <type> | <message>`. Event types: `start`, `crashed`, `restarting`, `stopped`, `health_check`, `fatal`, `lock`, `port`. `rotateIfNeeded()` before each append; if file > ~10MB, rename to `daemon.log.1` and open a fresh one.
- **Child stdout/stderr**: `web-stdout.log`, `web-stderr.log` (append FDs). The stdout log is the port source ONLY when running `--port 0`; otherwise the port is fixed. Also used for fatal-marker detection.
- **`daemon.pid`** (written atomically: write `daemon.pid.tmp`, then `fs.renameSync` to `daemon.pid`), JSON:
  ```json
  { "daemonPid": 12345, "childPid": 23456, "port": 3080, "startedAt": "iso", "restarts": 0 }
  ```
  On `stop`: `childPid:null` then on full exit `removePidFile()`.
- **`daemon.lock`**: O_EXCL create with `{pid, pwd, createdAt}`. Running `status`/`stop` reads pidfile/lock and consults `childStillAlive(daemonPid)`; if the holder is dead, `reclaimStaleLock` removes it (with `--force` overriding a live hold for interactive restarts).

---

## 7. Config surface

- No config file. Plain CLI flags only:
  - default port 3080; override with `--port <n>`.
  - `--dsh-bin <path>` overrides the resolved dsh bin (highest precedence; see §4). Also used by the crash-loop acceptance test to force a bogus path.
- The daemon inherits default 3080 when no port flag is given. `--port 0` is allowed; then the real port is learned from the stdout line (see §4).
- Package.json optional (see title): recommend `{ name:"dsh-web-daemon", private:true, type:"commonjs", engines:{ node: ">=20" } }` with `"bin": {"dsh-web-daemon":"./cli.js"}` so `npx dsh-web-daemon ...` works after install.

---

## 8. Optional boot-start (`--install-boot` / `--uninstall-boot`)

Optional, documented, off by default:
- `--install-boot` writes `bin/dsh-web-daemon.cmd` wrapper that resolves the absolute `node` (e.g. `%SystemRoot%\...` or the npx-hosted node) + the dsh bin path + runs `cli.js start`, then runs
  `schtasks /Create /SC ONLOGON /TN "dsh-web-daemon" /TR "<path to wrapper>" /F`.
- `--uninstall-boot` runs `schtasks /Delete /TN "dsh-web-daemon" /F` and removes the wrapper.
- README documents that `schtasks /Query` shows it under Task Scheduler and how to disable.

---

## 9. Edge cases

| # | Situation | Handling |
|---|---|---|
| 1 | Child crash-loop from a bad config/port-in-use | Backoff ramps to 60s; after 10 immediate crashes → FATAL stop (log + exit non-zero). User must fix port/dshBin then `start`. |
| 2 | Port held by an *unverified* process (e.g. a real app, OR a `dsh web` started manually, not by us) | Never kill; log warning, skip. The daemon re-arms and crash-loops → fatal, leaving the foreign holder untouched. |
| 3 | Port held by our own previous child (daemon was hard-killed) | The holder's PID matches the pidfile `childPid` (Layer A) AND its CommandLine shows our dsh bin path + `web` (Layer B) → verified → `taskkill /T /F` on restart. |
| 4 | Stale lockfile after daemon crash | `status`/`stop` reclaim when `daemonPid` is not alive; `--force` overrides a live hold. |
| 5 | `--port 0` | OS-assigned port learned from the stdout line (`resolveProbePort`); pidfile/health all use the learned port. Default fixed port needs no stdout parsing. |
| 6 | Health poll is running while restart begins | Daemon only arms health after a new port is resolved; never polls mid-restart. |
| 7 | `stop` produces an ignored/hard-killed child | 5s port-release wait, then `taskkill /T /F` — no orphan survives to hold 3080. |
| 8 | Someone runs `daemon start` twice | Lockfile guard → refuse with status output. |
| 9 | stdout/stderr file FD rotation races with child writes | Rotate is bounded (~10MB); acceptable for a host tool; documented. |
| 10 | dsh bin hash/path changes after npm updates | `resolveDshBin` re-resolves via require.resolve when running from an installed project; README notes stale-cache fix (clear `_npx` hash or reinstall). |
| 11 | Legit `dsh web` started manually holds 3080 | Same bin path + `web` as ours, so the CommandLine check alone cannot tell them apart. Layer A (PID === pidfile childPid) fails → NOT killed. Logged as foreign holder. |

---

## 10. Acceptance test steps (implementer must verify)

Prereq: `@deepseek-ai/dsh` installed (npx cache path per §4). From `tools/dsh-web-daemon/`:

1. **Start & status**
   - `node cli.js start` → exits after child ready; `daemon.log` shows `start`, pidfile has `{daemonPid, childPid, port:3080}`.
   - `node cli.js status` → reports child pid + port + uptime.
   - `Invoke-WebRequest http://127.0.0.1:3080/` returns 2xx.
2. **Auto-restart on crash**
   - `taskkill /PID <childPid> /F` (overrides graceful; simulates a hard crash).
   - Within backoff, `status` shows restarted; port 3080 reachable again; `daemon.log` shows `crashed` then `restarting`.
3. **No orphan on stop**
   - `node cli.js stop` → daemon exits; `daemon.pid` removed.
   - `Get-NetTCPConnection -LocalPort 3080` → **empty** (no orphan holds 3080). `Get-Process` shows no leftover dsh node.
4. **Restart command**
   - `node cli.js restart` → clean stop then start; `status` shows new childPid/uptime ~0.
5. **Crash-loop guard**
   - `node cli.js start --dsh-bin C:\nonexistent\bin.js` (bogus bin → immediate crash each time) → watch backoff delays grow (2s, 4s, 8s… capped at 60s), then `fatal` after 10 quick crashes; daemon exits non-zero.
6. **Single instance**
   - While running, `node cli.js start` refuses; `status` still valid.
7. **Boot helpers** (optional)
   - `node cli.js --install-boot` creates schtask; `schtasks /Query /TN dsh-web-daemon` lists it; `--uninstall-boot` removes it.

---

## 11. Implementation order (for the implementer)

1. Skeleton `package.json`, `lib/log.js`, `lib/lock-and-pid.js`.
2. `lib/spawn.js` (bin resolution + spawn spec).
3. `lib/port.js` (resolveProbePort, learnPortFromLogFile, findOwner, isOurChild, forceKillPid) — verify the two-layer identity logic (pidfile childPid + CommandLine) first.
4. `index.js` state machine (start->exit->backoff->fatal; stop path).
5. `lib/health.js` + wire `watchUntilHung`.
6. `cli.js` command dispatch + flags.
7. README + `--install-boot` helpers.
8. Run the §10 acceptance suite.
```

# dsh-web-daemon

A standalone Node.js daemon that hosts and auto-restarts the DeepSeek Harness
`dsh web` process — keeps it alive, health-checks it, kills hung instances and
cleans up orphaned ports. Dependency-free (Node builtins only, CommonJS,
Node >= 20). NOT a Windows service and does NOT use PM2.

It is an independent host tool; it does **not** edit or rebuild DSH web itself.

## What it does

- Spawns the real `dsh web` as `node <dsh bin> web --port <port>` inline
  (never `npx`), with the child's cwd set to the DSH web profile directory and
  its stdout/stderr redirected to append-mode **file** descriptors (no pipes →
  no Windows pipe-buffer backpressure deadlock).
- Resolves the `dsh bin` in this order:
  1. `--dsh-bin <path>` (highest precedence),
  2. `require.resolve('@deepseek-ai/dsh/lib/bin.js')` when running from a
     project that has it installed,
  3. a default known npx-cache absolute path
     (`%LOCALAPPDATA%\npm-cache\_npx\<hash>\node_modules\@deepseek-ai\dsh\lib\bin.js`).
- Health-checks `http://127.0.0.1:<port>` every ~10s (3s timeout); 3 consecutive
  failures ⇒ treat as hung ⇒ tree-kill + restart.
- Restarts on crash with a crash-loop guard: if a child exits in under 5s,
  back off by `min(2s * 2^restarts, 60s)`; after **10 consecutive immediate
  crashes** it logs a `fatal` marker and stops re-spawning (exit non-zero).
  Surviving > 5s resets the crash counter.
- On stop: best-effort `kill(SIGTERM)` (a hard kill on Windows) → wait ≤ 5s for
  exit + port release → fallback `taskkill /PID <pid> /T /F`.
- Persists `daemon.pid` (atomic temp+rename), `daemon.lock` (O_EXCL
  single-instance guard), and an ISO-timestamped `daemon.log` (rotated at
  ~10 MB).

## Usage

From `tools/dsh-web-daemon/`:

```
node cli.js start              # start daemon + dsh web (detached), return
node cli.js status             # child pid, port, uptime, restarts, reachability
node cli.js restart            # stop then start
node cli.js stop               # stop daemon + dsh web (no orphan holds the port)
```

Flags:

```
--port <n>        Listener port passed to `dsh web` (default 3080; 0 = OS-assigned,
                  then port is learned from dsh's stdout "dsh web:" line).
--dsh-bin <path>  Override the resolved @deepseek-ai/dsh/lib/bin.js path.
--force           Override an in-use lockfile (interactive restart of a live daemon).
--workdir <dir>   Run directory for daemon.log / daemon.pid / daemon.lock
                  (default: the DSH web profile, e.g. %USERPROFILE%\.dsh\profiles\web).
```

`status` / `stop` / `restart` are safe to run from any launch directory because
they read the absolute `daemon.pid` in the default profile — but to be
deterministic, run them with the same `--workdir` used at `start`.

## Port-release / identity safety

Before each spawn (and on crash) the daemon finds whatever holds the target
port and tree-kills it **only** if BOTH are true:

1. Layer A (authoritative): the pid equals the `daemon.pid` `childPid` for the
   child it actually spawned, AND
2. Layer B (confirmatory gate): the process `CommandLine` (via
   `Get-CimInstance Win32_Process`) contains the resolved dsh bin path and the
   token `web`.

A `dsh web` started manually by you runs the *same* bin + `web` command line,
so the CommandLine gate alone is **not** sufficient — only a matching pidfile
`childPid` authorises a kill. An unverified holder (your real app, or a manual
`dsh web`) is never touched; the daemon logs it as a foreign holder, restart-
loops, and ultimately goes `fatal` rather than kill something it cannot verify.

## Optional boot-start (`--install-boot` / `--uninstall-boot`)

Off by default. `--install-boot` writes `bin/dsh-web-daemon.cmd` (a wrapper that
invokes the resolved absolute node + dsh-bin paths) and creates a
`schtasks /Create /SC ONLOGON /TN dsh-web-daemon` task so the daemon starts at
logon. `--uninstall-boot` deletes the task. Inspect with
`schtasks /Query /TN dsh-web-daemon` and disable in Task Scheduler.

## Troubleshooting

- **"dsh bin not found"** — run from a project that has `@deepseek-ai/dsh`
  installed, or pass `--dsh-bin`. To find the npx-cache path:
  `Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx\*\node_modules\@deepseek-ai\dsh\lib\bin.js"`.
- **Stale lock after a hard kill** — `status`/`stop` reclaim it when the listed
  `daemonPid` is dead; use `--force` to override a live hold.
- **Port held by a legit manual `dsh web`** — the daemon will *not* kill it and
  will crash-loop to `fatal`. Stop the manual instance (or pick another `--port`)
  and `start` again.
- **Logs** — `daemon.log` (daemon events), `web-stdout.log` / `web-stderr.log`
  (child stdout/stderr, the source of the `dsh web:` URL line for `--port 0`).

## Acceptance suite (plan §10)

```
node cli.js start                                   # start; Invoke-WebRequest http://127.0.0.1:3080/
taskkill /PID <childPid> /F                          # simulate crash -> auto-restart
node cli.js status                                   # restarted, port 3080 reachable
Get-NetTCPConnection -LocalPort 3080 | Measure-Object  # empty after stop
node cli.js start --dsh-bin C:\nonexistent\bin.js    # crash-loop -> fatal after ~10 tries
```

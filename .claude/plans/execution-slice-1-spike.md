# Execution slice 1, phase 1 spike: the hub runs a command in a workspace

Current-state findings for the planner of phase 2 (2026-11-03). Throwaway scripts, deleted after;
nothing under `server/` changed.

## How it was run

- Script: a Bun file that replicates `sandboxArgs` in `server/modules/claude/confine.ts` exactly
  (`--unshare-all --share-net --unshare-user --disable-userns --die-with-parent --new-session
  --cap-drop ALL`, `/usr` and `/etc` read-only, fresh `/proc` and `/dev`, fresh per-run HOME bound at
  `/home/bun` and `/tmp`, project bound at its own path, `--remount-ro /`, `--chdir`), with the
  Claude CLI replaced by `/bin/sh -c <command>`. It spawns with `Bun.spawn(['bwrap', ...], { env,
  stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout, killSignal: 'SIGKILL' })`, the same
  shape as `git.ts` `run`, reading both streams into a capped tail.
- Command: `docker compose --env-file .env --env-file .env.worktree run --rm -T --no-deps -v
  <scratch>/spike:/spike:ro server bun /spike/spike.ts` (project `planning-tool-bbe2cf67`; the
  running `server` service was not touched, no other compose project or database was touched).
  `run` uses the `server` service definition, so it carried the service's `security_opt` (seccomp,
  apparmor, systempaths) and the hub's full environment, secrets included.
- Fixture projects: `/workspaces/<uuid>` (a direct child of `PROJECTS_ROOT`, which is what
  `isWorkspacePath` accepts), created in the run container's `projects_data` volume and removed at
  the end of the script.

## Answers

Predicted vs actual, then the evidence.

### 1. Can the server spawn bwrap with the recipe and read exit code, capped tail, duration, kill on timeout?

Predicted yes. Actual: yes, all four.

- `echo hello; echo err >&2; exit 3` returned `exit=3`, stdout `hello`, stderr `err`, 4 ms.
- `yes line-of-output | head -c 3000000; echo END` with a 2000-char tail kept the last 2000 chars,
  ending in `END`, `truncated=true`; the pipe was drained so nothing blocked.
- `sleep 30; echo never` with `timeout: 1500` returned `exit=137 signal=SIGKILL ms=1501`.
- Kill reaches the sandbox's children: after `sleep 4711` (alone) and `sleep 4712 & sleep 4712`
  (a backgrounded grandchild) were killed by timeout, a scan of every `/proc/*/cmdline` in the
  container found 0 surviving processes for each (`--die-with-parent` plus the PID namespace taking
  everything down with bwrap). The image has no `ps`; the scan reads `/proc` directly.
- Writes outside the project, HOME and `/tmp` fail: `touch /usr/x`, `/etc/x`, `/x` returned
  `Read-only file system`; `/tmp`, `$HOME` and the project accepted writes.

Notes for phase 2: Bun reports `exitCode` 137 together with `signalCode` `SIGKILL` on a timeout, so
a timeout is told apart by `signalCode !== null`, as `git.ts` does. The spike kept stdout and stderr
as two tails; a check's result wants one merged tail (spawn with the shell's `2>&1`, or read both
into one buffer in arrival order). Durations were single-digit milliseconds for a tiny command, so
bwrap start-up is not a cost worth budgeting.

### 2. Does a project's own test command run in the sandbox? Read-only or read-write?

Predicted tests need a writable bind. Actual: not for `bun test` itself; only for tests that write.

- Fixture with `pass.test.ts` and `fail.test.ts`, no dependencies, `package.json` with `"test":
  "bun test"`. `bun test pass.test.ts`: `exit=0`, `1 pass 0 fail`. `bun test fail.test.ts`: `exit=1`,
  `Expected: 3 Received: 2`, `1 fail`. Identical results with the project bound read-write and
  read-only. `bun run test pass.test.ts` (package script) read-only: `exit=0`.
- A test that writes a file into the project (`writeFileSync('out.txt', ...)`): read-only bind gives
  `error: EROFS: read-only file system, open 'out.txt'`, `exit=1`; read-write bind passes.
- HOME and `/tmp` are writable scratch (`drwxr-xr-x bun bun`), so caches that go to HOME never need
  the project writable.

Consequence for phase 2: the prediction was half wrong. A read-only project bind is enough for a
plain test run and is the safer default (a check cannot dirty the worker's tree), but any project
whose tests write into their own directory (snapshots, generated files, a local sqlite) fails there
with a check failure the worker did not cause. Not tested: a project with installed dependencies
(`node_modules` inside the project would be visible and fine; a check that runs `bun install` needs
the network and a writable project or a cache, and the fresh HOME means the package cache starts
empty on every run).

### 3. What can the sandboxed command see?

Predicted env clean by construction. Actual: clean only if the spawner passes a clean env; bwrap does
not clean it.

- Environment, spawned with an allowlist env `{PATH, HOME, LANG}`: `env` printed exactly `HOME`,
  `LANG`, `PATH`, `PWD`. Scanning every visible process's `/proc/<pid>/environ` for
  `POSTGRES_PASSWORD|DRAGONFLY|OAUTH|TESSA|GITHUB_TOKEN|SPIKE_SECRET` found 0 matches, with the hub's
  own process holding all of them (`SPIKE_SECRET` set in the spawner).
- Worst case, the spawner passing `process.env` straight through: `env` printed `POSTGRES_PASSWORD`,
  `DRAGONFLY_PASSWORD`, `DRAGONFLY_URL`, `CLAUDE_CODE_OAUTH_TOKEN`, `GITHUB_TOKEN`,
  `TESSA_SECRETS_KEY`, `AUTH_STUB_USER_ID` and the rest. The runner must build its env from an
  allowlist, as `git.ts` does and as the agent path does (`claude/settings.ts`).
- Processes: `/proc` lists PIDs `1 2 3 4 5` only (sandbox's own); the hub is not visible.
- Files: `/app`, `/work`, `/gitdir`, `/root`, `/var`, `/opt`, `/mnt`, `/srv` do not exist inside;
  `/workspaces` holds only the bound project directory (a second project did not appear); `/home`
  holds the empty fresh `bun` home. `git`, `bun`, `curl`, `sh`, `bash` are present (from `/usr` and
  `/usr/local/bin`); uid is `bun` (1000), the hub's user.
- Network (bash `/dev/tcp`, `dash` has none): with `--share-net` the command reached `postgres:5432`,
  `dragonfly:6379` and `example.com:80`; `curl https://example.com` returned 200. DNS resolves the
  compose service names (`postgres` 172.29.0.2, `dragonfly` 172.29.0.3). Without `--share-net`
  nothing resolves or connects (`NOT reachable`, `no-dns`). This is the parked "shared network"
  gap, unchanged: a hub-run check can reach the hub's own database and cache hosts, as an agent's
  Bash call already can. `--unshare-net` for checks works and would close it for checks whose
  commands need no network (a project test suite usually does not); that is a phase-2 decision, and
  it breaks any check that installs or fetches.

### 4. Can the run name the tree it checked, without touching the worker's index?

Predicted yes. Actual: yes, with a temporary index.

Recipe, run by the hub (outside the sandbox) with a clean env: `GIT_INDEX_FILE=<temp file>`,
`GIT_DIR=<project>/.git`, `GIT_WORK_TREE=<project>`, `GIT_CONFIG_GLOBAL=/dev/null`; then
`git read-tree HEAD`, `git add -A`, `git write-tree`, delete the temp index.

- Clean checkout: the result `1a01b683...` equals `git rev-parse HEAD^{tree}`.
- After editing a tracked file, adding an untracked file and an ignored directory: new tree
  `33758739...`; the untracked file is in the listing (`.gitignore, a.txt, new.txt`), the ignored
  directory is not; running it twice returns the same tree; the worker's real `.git/index` bytes
  are unchanged and `git status --porcelain` still reads `M a.txt` / `?? new.txt`.
- `git stash create` (tracked changes only, prints a commit) returned a commit for the dirty tree
  and left `git stash list` empty, but it ignores untracked files, so it cannot name a tree a new
  file is part of. The temporary-index route is the one to use.
- A check run that writes into the project (`generated.txt`, read-write bind) changed the tree:
  before `1543e5d7...`, after `f23bf904...`. A result is tied to the tree taken before the run; a
  read-only bind makes before and after equal by construction (see question 2), and with a
  read-write bind the runner would compare the two and mark the run as having altered the tree.
- `git` runs inside the sandbox without a `safe.directory` complaint (same uid), if a check's
  command needs git.

## What this means for phase 2

- The seam holds: no fallback needed. The hub can run a project command under the agent's bwrap
  recipe, read its exit code and a capped tail, kill it on timeout, and name the tree it checked.
- Build the runner from an allowlist env, never `process.env`.
- Decide read-only (default; plain test runs) versus read-write per check, and decide shared network
  versus `--unshare-net` for checks, knowing both are one flag each in the recipe.
- Merge stdout and stderr into one capped tail.
- Take the tree (`read-tree HEAD`, `add -A`, `write-tree` on a temporary index) before the run, and
  again after when the bind is read-write.
- The ledger entry for the shared network and superuser database role is unchanged; the runner
  inherits it and must not widen it.

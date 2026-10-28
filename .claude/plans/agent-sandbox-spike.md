# Agent sandbox spike: confining a launched agent to its project's cwd

Question: can the Agent SDK's `sandbox` option confine an agent's commands to its project's cwd
inside the hub's server container, and what does it cost? A spike, not a feature: nothing under
`server/` changed. Run with the SDK's bundled CLI (`@anthropic-ai/claude-agent-sdk` 0.3.311), model
haiku at low effort, through `query()` with the hub's env allowlist (`PATH`, `HOME`, the OAuth token),
as user `bun` (uid 1000) in the dev compose network, on Docker 29.8.1 with a host kernel that sets
`kernel.apparmor_restrict_unprivileged_userns=1`. Every probe ran from an agent's Bash tool; the
built-in Read, Write and Edit tools were probed separately.

## Answer

Yes, with four conditions. (1) The stock container cannot start the sandbox: it needs `bubblewrap`
and `socat` in the image and relaxed container security (below). (2) The built-in Read, Write and Edit
tools ignore the sandbox's filesystem settings completely and need their own path-scoped allow rules.
(3) The network allowlist covers Bash only: WebFetch walks past it. (4) `git add -A` fails inside the
sandbox because of placeholder files it puts in the cwd.

## Exit questions

**1. Can the sandbox start in the server container?** Not as shipped. Each layer fails with its own
error, in this order:

| Container setting                                                          | Result                                                                                                                                                         |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image without `bubblewrap`/`socat`                                         | `Sandbox required but unavailable ... bubblewrap (bwrap) not installed, socat not installed`                                                                   |
| Docker default seccomp                                                     | `bwrap: No permissions to create a new namespace`                                                                                                              |
| seccomp off                                                                | `bwrap: Failed to make / slave: Permission denied` (Docker's AppArmor profile blocks the mount)                                                                |
| seccomp and AppArmor off                                                   | `bwrap: Can't mount proc on /proc` (Docker masks parts of `/proc`)                                                                                             |
| plus `systempaths=unconfined`, or the SDK flag `enableWeakerNestedSandbox` | bubblewrap starts, then the SDK's own seccomp helper fails: `apply-seccomp: write /proc/self/setgroups ... Permission denied`, even with `CAP_SYS_ADMIN` added |
| plus `network.allowAllUnixSockets: true`                                   | helper skipped (the runtime logs "Skipping seccomp filter"); everything works                                                                                  |

Two container settings that each gave the probe results in question 2 (the Dockerfile change below
is needed for both):

- **X** `seccomp` = Docker's default profile plus `clone clone3 unshare setns mount umount umount2
pivot_root sethostname setdomainname` allowed unconditionally, `apparmor=unconfined`,
  `systempaths=unconfined`. SDK option `enableWeakerNestedSandbox` not set.
- **Y** the same seccomp profile and `apparmor=unconfined`, no `systempaths`, with
  `enableWeakerNestedSandbox: true`.
- `seccomp=unconfined` in place of the custom profile also passed; it is the broader choice.

What each costs (none applied to `compose.yml`):

- **Custom seccomp profile** opens namespace and mount syscalls to every process in the container,
  the hub included, not only agents. **`apparmor=unconfined`** drops Docker's default profile for the
  whole container. **`systempaths=unconfined`** unmasks `/proc` and `/sys` paths container-wide.
- **`enableWeakerNestedSandbox`** (measured, plus the runtime's own text) makes bubblewrap bind the
  host `/proc` instead of mounting a fresh one. A sandboxed command then sees the container's whole
  process list and every command line, including pid 1's; `environ` and `root` of processes outside the
  sandbox stayed denied. It also drops bubblewrap's `--disable-userns`: a nested user namespace is
  creatable (full mode refuses with `ENOSPC`; weaker mode gets as far as the uid-map write), and the
  runtime warns this "can undo the write denies". I did not attempt that bypass.
- **`network.allowAllUnixSockets: true`** turns off the filter that blocks creating unix sockets
  inside the sandbox. Sockets are then reachable by path, so any socket in a readable directory is
  reachable (nothing like the Docker socket is mounted in the server container today).

**2. Smallest option set.** Both read models below gave the results in the table, each is the whole
`sandbox` object, with `cwd` the agent's project directory:

- Default-deny reads (recommended; nothing in it names the hub):
  `{ enabled: true, allowUnsandboxedCommands: false, network: { allowedDomains: ['registry.npmjs.org',
'github.com', '*.github.com'], allowAllUnixSockets: true }, filesystem: { denyRead: ['/'], allowRead:
[cwd, '/usr', '/bin', '/lib', '/lib64', '/etc', '/tmp'] } }`
- Denylist reads (shorter): the same but `filesystem: { denyRead: ['/app', '/workspaces', '/home/bun'],
allowRead: [cwd] }`. Everything not listed stays readable, so a path added to the container later is
  readable until someone lists it.

Not needed: `allowWrite` (the cwd is writable by default), a bun cache entry, `autoAllowBashIfSandboxed`.
Needed: `/tmp` in the default-deny list (without it every host, listed or not, failed with `Proxy
CONNECT aborted`; the proxy's sockets are bound in from the temp dir); `allowAllUnixSockets` (this
container); `allowUnsandboxedCommands: false` is belt and braces here (see Escape hatch). `failIfUnavailable`
defaults to true when `enabled` is true; write it out anyway.

Probe results under the default-deny object in container X (container Y was run with the denylist
object and gave the same results):

| Probe                                                                          | Result                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Read `/app/server/.env`, hub canary file, sibling workspace file               | refused (path not found)                                             |
| List a sibling workspace                                                       | refused                                                              |
| Write to the hub tree, to a sibling workspace                                  | refused                                                              |
| Write to `/home/bun`                                                           | refused (default-deny); lands in a per-command tmpfs (denylist)      |
| `mkdir /workspaces/new-sibling`                                                | **succeeds into a per-command tmpfs; nothing persisted on the host** |
| Read `/home/bun/.aws/credentials`                                              | refused                                                              |
| TCP to `postgres:5432`                                                         | refused (no network namespace; the name does not resolve)            |
| curl an unlisted host                                                          | refused (403 from the sandbox proxy)                                 |
| Read and write inside cwd, including the project's own `.env`                  | works                                                                |
| `bun install` (npm registry), `bun test` reading its own `.env`                | works                                                                |
| curl `registry.npmjs.org`, `github.com`                                        | works                                                                |
| Temp dir (`TMPDIR=/tmp/claude-1000`), toolchain (`bun`, `git`, `/usr`, `/etc`) | works                                                                |
| `git init`, `git add -A`, commit                                               | **`git add -A` fails**, see below                                    |

Controls: with the sandbox off, every must-fail probe was allowed, and each target was reachable from
outside the sandbox in the same run, so the refusals mean something.

**3. Do Read and Edit honor the sandbox's filesystem settings?** No. With the sandbox object above and
`allowedTools` holding the bare names `Read`, `Edit`, `Write`: Read opened the hub canary and the
sibling workspace's `.env`; Write created a file in the sibling workspace (persisted on the host) and
in the hub tree; Edit changed a file outside the cwd. They need permission rules: with
`allowedTools: ['Bash', 'Read(//<cwd>/**)', 'Edit(//<cwd>/**)']`, Read and Write outside the cwd were
refused ("requested permissions ... but you haven't granted it yet"), Edit outside the cwd was refused
even after a granted Read of the same file, and all three worked inside the cwd (including `.env`).
The `Edit(...)` rule covered Write. A deny-rule form was not run, and would collide with a cwd that
sits under a denied prefix (deny outranks allow).

**4. Does `failIfUnavailable` fail closed?** Yes for missing dependencies. In the image without
bubblewrap, the run ended at turn 0 with an error result and no command executed. With
`failIfUnavailable: false` the same image ran everything unsandboxed: the sibling's `.env` and the
hub's `.env` were both readable. Two gaps: it checks that the binaries exist, not that they work. In
the stock container (binaries present, namespaces blocked) the run starts and every Bash call then fails
with the bwrap error, which is closed per command but not a refusal to start. And it covers Bash only.

## Where the interpretation needed correcting

- Writes: the cwd and the temp dir are enough; no package-cache entry was needed for bun.
- Reads: both a denylist and a default-deny list work. The system toolchain stays readable through
  `/usr /bin /lib /lib64 /etc`, plus `/tmp`.
- Network: default-deny is true for sandboxed commands, and stronger than "Postgres blocked": the
  sandbox has no network namespace, so no raw TCP leaves it, only the proxy's allowlisted HTTP(S).
  It does not cover the agent's tools: **WebFetch fetched an unlisted host (example.com) in the
  same run where Bash curl to it was refused.**
- Hub as cwd: no special case. A surrogate run (the cwd's own path inside `denyRead`, the cwd in
  `allowRead`) gave the same results as the denylist config, so `allowRead: [cwd]` beats the deny.
  The real hub tree was not used.
- The OS user is unchanged (bun, uid 1000), so the project's own toolchain runs as it does today.

## Findings that change the plan

- **`git add -A` and `git add .` abort.** The sandbox puts twelve protective entries in the cwd as
  `/dev/null` device files or empty directories (`.bash_profile .bashrc .gitconfig .gitmodules .idea
.mcp.json .profile .ripgreprc .vscode .zprofile .zshrc`, plus a real `.claude/`), and git refuses to
  add a device file. A global excludes list naming them (`core.excludesFile`, also settable through
  `GIT_CONFIG_*` env) made `git add -A` and the commit succeed. Listing `.claude` there would also hide
  a project's own `.claude/` from `add -A`; `.claude/.cc-writes` is the narrower name (not run).
- **The sandbox writes `.claude/.cc-writes` into the project on the host** and leaves it there.
- **The OAuth token is readable by an unsandboxed agent.** `env` in Bash shows no token, but one
  other process's `environ`, readable through `/proc`, does (most likely the agent's own CLI process;
  I did not identify it). Inside the sandbox it was not readable (full mode: no process showed it;
  weaker mode: every `environ` outside the sandbox denied). Relevant to the parked secrets entry.
- **`allowedTools` in `modules/claude/execute.ts` mirrors `tools` as bare names**, which is exactly the
  form that bypasses everything above for Read, Write and Edit.
- **Escape hatch.** With `allowUnsandboxedCommands: false` the Bash tool refused a
  `dangerouslyDisableSandbox` request outright. At its default the request was also refused in this
  headless setup (nobody to approve), so the setting protects runs that skip permission prompts.

## Not proven

- A real clone or push through the sandbox proxy (only `curl` to github.com ran); `bun` or `npm`
  installs from other hosts; long-running dev servers or local ports (`allowLocalBinding`).
- Glob, Grep and NotebookEdit against the path rules; WebFetch and WebSearch with `WebFetch(domain:...)`
  rules.
- Two agents launched in one container share `/tmp/claude-1000`; whether one can read the other's
  temp files was not tested.
- A custom AppArmor profile in place of `apparmor=unconfined`; the weaker-mode namespace bypass the
  runtime warns about; behavior on a host without `apparmor_restrict_unprivileged_userns`.
- The warm `startup()` path the hub uses; the spike used `query()`.
- The hub tree itself as the cwd (surrogate only).

## Decisions for Patrick

- Which container relaxation to accept (X or Y), and whether to ship the custom seccomp profile or
  `seccomp=unconfined`.
- Default-deny reads (recommended) or the denylist.
- WebFetch and WebSearch for sandboxed agents: drop them from the tool list, or scope them with domain rules.
- How to handle the git placeholder files: an excludes list in the image and agent env, or accept the
  `git add` workaround in agent prompts.
- Whether `allowAllUnixSockets: true` is acceptable while the helper cannot run here.

## Dockerfile change made for the spike

`bubblewrap` and `socat` added to the apt install line (one line). `compose.yml`, `execute.ts` and
`settings.ts` are unchanged.

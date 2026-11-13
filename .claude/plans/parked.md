# Parked

## checkRepo's digest cache hashes other bytes than git lists, and reads the config unbounded

- **What** — Two gaps in the safe-config cache of `checkRepo` (`server/modules/git/repoGitRun.ts`).
  (A) The digest comes from the hub's own reads of the config (before and after the listing),
  while git lists the file in a read of its own in between, so a writer alternating unsafe, safe,
  unsafe bytes can get an unsafe file's digest kept as safe, for every repository with those bytes
  until the hub restarts. The fix is to hash and list the same bytes (hand them to git on stdin
  with `git config --file -`, or list a copy only the hub can write) and drop the second read.
  (B) `digestOf` reads with no size limit, no regular-file check and no timeout, so a config that
  is a FIFO, or a symlink to `/dev/zero`, hangs the check or exhausts the hub's memory. The fix is
  an lstat that refuses anything but a regular file, and a byte limit on the read.
- **Why deferred** — Neither is reachable today: an agent gets the repository bound read-only
  (`server/modules/claude/confine.ts` 259), `sandboxed()` makes only the worktree's own git folder
  writable, and `checkTree` walks a conversion's scratch repository before the hub runs git in it.
  The cache removes 62 of pr_merge's 125 git spawns; reverting the commit that added it (debf3ac)
  is the other way out.
- **Cost later** — Once anything untrusted can write a repository's config, (A) lets git run on a config
  holding keys outside SAFE_KEYS, which the check exists to refuse, and (B) lets it stall
  every git of that project or take the hub down. Fixing both is about an hour: stdin on the
  listing spawn, an lstat and a capped read.
- **Trigger** — Any change that lets an agent or another untrusted process write a repository's
  own config (a change to the sandbox's binds or to `sandboxed()`), or the next edit to `checkRepo`.

## The push audience check can leave a fresh page stale, and reads oddly at its edges

- **What** — Four notes on the "no client, no read" check of pushed rows
  (`server/modules/library/rowUpdated.ts` `hasListener`, used by `pushView` in
  `server/modules/sessions/sessions.ts` and `pushAgents` in `server/modules/library/agentStatus.ts`).
  (1) A socket's first open reports `afterGap=false`, so a change that commits in the few
  milliseconds around a fresh page's first open is skipped and stays stale until the next change to that row or a reload; the fix is
  to check for a listener after the read, or to re-read on a first open. (2) The module's default
  audience is `() => false` while no publisher was ever set, but `() => true` for a publisher set
  without one, and the comment above `setRowUpdatePublisher` reads as if the second were the only
  default. (3) `hasListener` swallows an error from the audience silently; it should log it. (4)
  The doc comment above `pushing` in `sessions.ts` has a 163-character line.
- **Why deferred** — The review graded the change clear: (1) needs a page load and a write landing
  in the same few milliseconds, and the row heals on its next change; (2) to (4) are wording and a
  log line, none of them a wrong value.
- **Cost later** — An owner who opens a page as an agent saves can see one row a step behind until
  it changes again or the page reloads; a broken audience function fails quietly, every push then
  read as if someone listened. Each fix is minutes; (1) is the only one with a design choice.
- **Trigger** — The first report of a stale row right after a page load, or the next edit to
  `rowUpdated.ts`.

## Three things the suite speed pass left untested

- **What** — (1) The `afterEach` in `server/test/worktree-reconcile.test.ts` marks every live
  worktree row removed after each test, so the sweep test no longer shows that live rows it did not
  make survive the pass, and a test that leaks a live row goes unseen. (2) Nothing tests that
  `pushView` and `pushAgents` read nothing when the owner has no client connected. (3) Nothing tests
  that `checkRepo`'s cache is keyed on the config's bytes and not its path: a test that checks a
  repository safe, then plants an unsafe key in the same repository's config and expects a refusal.
- **Why deferred** — The round's review graded the tests clear; each is a new test, and (1) needs a
  live row of another test's kind kept on purpose rather than the old leftovers, which made the
  sweep pass reconcile 188 gits.
- **Cost later** — A change that keys the cache on the path, or that drops the listener check, or a
  sweep that deletes a live folder outside its own test's rows, passes the suite. Each test is
  under an hour.
- **Trigger** — The next edit to `worktree-reconcile.test.ts`, to the push functions' tests, or to
  `checkRepo`.

## Agent sandbox: what the confinement leaves open

- **What** — Every agent process now runs inside bubblewrap (`server/modules/claude/confine.ts`,
  wired as the SDK's spawn hook in `execute.ts`), and so does every editor's VS Code server, with
  the same recipe, environment and egress, and so the same openings listed here
  (`editor/launch.ts`): it sees its project's shared folder read-only,
  with the hub-owned repository it is checked out of read-only beside it once the project is on
  the hub's layout (`worktrees/shared.ts`; a launch there asking for read-write is refused), or a
  session with a git worktree sees that worktree read-write instead, with the same repository
  read-only beside it (`worktrees/store.ts placeOf`), or a no-project session its scratch folder
  read-write; `/usr` and `/etc` read-only, a per-launch HOME and `/tmp`, and a fresh PID namespace.
  The conversion's reads of an old workspace's `.git` run in the same sandbox with no network
  (`confine.ts confinedGit`). Proven by
  haiku runs through `startTurn` (with a resume turn) and plain `query()`: the hub's tree and
  the root `.env` (a stand-in file was planted for the proof), a sibling workspace and the hub's processes are unreachable from Bash and from
  the Read and Write tools, and the OAuth token is in no process environment inside the sandbox
  (it reaches the CLI on a file descriptor). The token is the one of the Claude account the turn
  resolved (`sessions/account.ts`), read from the secrets store as the turn starts; the hub's own
  environment holds no Claude or GitHub token. A session's project secrets are put in the agent's
  environment on purpose (`execute.ts`, proven through the real sandbox by
  `server/test/agent-env.test.ts`), so the agent and every command it runs can read them: they are
  meant for dev and test values only, and a stored name the agent's own environment owns (HOME,
  PATH, CLAUDE_*, the token's descriptor) is dropped. The sandbox has a network namespace of its
  own (`sandbox/egress.ts`, proven by `server/test/sandbox-egress.test.ts`): the hub's API, Postgres,
  Dragonfly, the host and every private address are out of reach, and only public hosts over the
  egress proxy and the services a launch allows get through. What stays open: (1) a public host is
  reachable, so a project secret or anything the agent reads can leave over HTTPS (a domain
  allow-list in `sandbox/policy.ts` closes it), and "public" is decided by address, so a listener
  on a public address of the host itself would be reachable; (2) on a resume the SDK copies the hub's `~/.claude.json` and `~/.claude/settings.json`
  (and `~/.claude/.credentials.json` if one ever exists) into the resume directory the agent can
  read; none holds a secret today; (3) the container runs with Docker's default seccomp profile
  plus the namespace and mount calls, `apparmor=unconfined` and `systempaths=unconfined`
  (`compose.yml`), for the hub process as well as the agents; (4) the agent's own CLI holds its
  account's OAuth token and can read its project's secrets, so anything the agent does is billed
  to that account and anything it writes can carry those values (scrubbed from what the hub stores
  and shows, `secrets/redact.ts`, within that pass's limits), and a stdio MCP server or plugin
  directory outside the project would not be visible inside the sandbox. The one MCP server agents
  get today is the hub's own (`server/modules/claude/tools/`): an in-process SDK server whose calls
  travel over the CLI's stdio, so the sandbox needs no route to the hub, and whose handlers run in
  the hub process with the hub's privileges. That makes every handler trusted code: each one is
  built per run around the calling session's user and session id, which the model cannot change,
  and every lookup in it is scoped to that user (`sessions/hubOps.ts`).
- **Why deferred** — (1) an allow-list needs the list of hosts a real turn, a package install and
  a git fetch use, which no run has read yet (the entry "Sandbox egress: what the build has not
  run"); (2) carries no secret and no caller today; (3) is the price of running
  bubblewrap in this container, and a custom AppArmor profile in its place was not built or run.
  Today the only user is the owner, who already has every one of these secrets.
- **Cost later** — (1) A secret that leaves cannot be called back; the fix is the allow-list, one
  function in the proxy's policy. (2) A
  credentials file in the hub's home would reach every resumed agent. (3) A hole in the hub process
  has more kernel surface to use than under Docker's defaults. Fixes: keep the hub's home free of
  credentials or strip the copies from the resume directory before the spawn; write and test an
  AppArmor profile that allows only bwrap's mounts.
- **Trigger** — A project secret that is not a dev or test value, publishing the hub or any
  service on a public address of the host, a `.credentials.json` appearing in the hub's home, the first caller passing
  `plugins` or an MCP server that is not the hub's in-process one (stdio, http, sse), a hub tool
  handler that reads anything not scoped to the caller's user, any deploy beyond the local compose
  stack, or a second user.
  The per-project secrets rule holds: the agent's runs get scoped dev and test secrets only (the
  Secrets page says so where they are added), and real ones are injected by the hub at deploy,
  never through a process the agent can read.

## A confined agent cannot reach an ssh server

- **What** — The image ships no ssh client, and the toolchains catalog (docs/toolchains.md) has none
  either, but the missing client is not the blocker: the sandbox's egress proxy tunnels only to
  ports 443 and 80, so an agent in a sandbox has no route to an ssh server at all. A project that
  needs one (a dev box to deploy to, a git remote that is not GitHub) cannot get it from the hub.
  GitHub needs none of this, since git goes through the hub's git tools.
- **Why deferred** — Reaching a server over ssh is a change to the sandbox's network boundary and to
  what an agent can hold, not a catalog entry. It needs a per-project outbound allow-list of exact
  host:port pairs (the address checks still apply, so private ranges stay blocked) with a
  ProxyCommand over the proxy, an ssh client in the image or the catalog, and a write-only ssh key
  secret kind for dev and test keys only (an agent holding a key can act on that server). It is off
  by default. No project has asked for it, and the toolchains work touches neither the proxy nor the
  secrets.
- **Cost later** — Until it exists, an agent that has to run a command on a server cannot, and the
  owner does that step by hand outside the hub. Building it is the allow-list setting and its
  enforcement in `server/modules/sandbox/policy.ts`, the ProxyCommand, the client, and the secret
  kind, with a test that a host:port pair outside the list is still refused.
- **Trigger** — The first project whose agent needs an ssh connection (a deploy target or a remote
  that is not GitHub), or any change that lets the proxy tunnel to a port other than 443 and 80.

## The image tools' versions on the Toolchains page are typed in the client

- **What** — Settings › Toolchains lists Bun, git, curl and ImageMagick under "Built into the image"
  with a version each. The hub reports no tool versions, so they are constants in
  `client/src/features/toolchains/logic/catalogText.tsx` (`imageTools`), set from what the image's
  `bun`, `git`, `curl` and `magick` print.
- **Why deferred** — Reading them from the image means the hub running each `--version` at its start
  (or the build writing them down) and a new field in `GET /toolchains` for four values that change
  only when the base image or Debian's package list does; the page was built client-only.
- **Cost later** — A base-image bump that moves git, curl or Bun, or a Debian security update that
  moves ImageMagick (7.1.1-43 is `+deb13u14`, and a rebuild takes the newest), leaves the page naming
  versions the image no longer has, a wrong claim on a page about what agents run. The fix is the hub
  reading the versions and sending them in `ToolchainsView`, and the client dropping the constants.
- **Trigger** — A change that moves git, curl, Bun or ImageMagick (a base-image bump, an image
  rebuild that takes a newer Debian package, or an apt list change that reinstalls them), or a fifth
  tool listed under "Built into the image". Checked when ImageMagick, the fourth, was added with the
  media toolchains' apt layer: git 2.47.3, curl 8.14.1 and Bun 1.4.4 were unchanged, and ImageMagick
  was added as 7.1.1-43.

## Toolchain caches are neither counted nor capped

- **What** — A project's toolchain caches (`/toolchains/.cache/<projectId>/<name>`,
  `server/modules/toolchains/launch.ts`) grow with every module, crate and build a writable launch
  adds, and nothing measures or limits them: the Settings page's disk total counts installs only
  (each install's pin carries its size; a cache has none), and no cap stops one project filling the
  volume, which every install shares. A deleted project's caches go with it (`removeProjectCaches`).
- **Why deferred** — Measuring a cache means walking it (a Go build cache is tens of thousands of
  files) or a background accounting job, and a cap needs a quota mechanism the volume does not have
  (ext4 project quotas need the host's mount options). Neither has a measured need yet: the spike's
  Go cache was 57 MB after one small build (.claude/spikes/toolchains-findings.md §5).
- **Cost later** — The owner cannot see which project's caches use the disk, and a full volume
  fails every install with `noDiskSpace` and every writable launch's package manager. The fix is a
  periodic size walk per project cache shown on the project's toolchain page with a clear button,
  then a quota if a cap is wanted.
- **Trigger** — The first `noDiskSpace` refusal, a cache over 5 GB found by hand, or a design of the
  project's Toolchains tab that draws a cache size and a clear button (the approved one,
  `docs/mockups/toolchains/ProjectToolchains.dc.html`, draws neither, so the tab shipped without).

## A launch's toolchains block is not in the agent's context breakdown

- **What** — The system prompt's `toolchains` block (`server/modules/toolchains/prompt.ts`) is
  worked out per launch, from the project's picks and what installed, while the context breakdown
  (`server/modules/claude/context/contextBreakdown.ts`) is worked out per agent and has no project,
  so it leaves the block out and reads a few hundred tokens low for an agent working in a project
  that picks toolchains.
- **Why deferred** — The breakdown would need a project to measure against, and an agent works in
  many; the block is small next to the CLI's own system prompt and the tool schemas.
- **Cost later** — An owner reading the breakdown sees slightly fewer tokens than a launch sends.
  The fix is a per-project line in the breakdown, or a note on it naming the block.
- **Trigger** — The breakdown gains a per-project view, or the block grows past about 1,000 tokens.

## The install row shows no progress, no last use, and no in-flight disk

- **What** — The approved mockups draw an install in numbers: "Downloading · 212 of 342 MB",
  "Checking the download · 342 MB" and "Unpacking · 71%" under a bar that fills
  (`docs/mockups/toolchains/ToolchainsStates.dc.html`), "Last used 3 hours ago" on an installed
  version, a Disk cell that shows the bytes written so far ("212 MB") and a disk total that counts a
  download in progress ("1.73 GB", "4 installed, 1 downloading"). The server reports none of them,
  so the page stands in: `stateLine` and `InstallBar` in
  `client/src/features/toolchains/components/VersionRow.tsx` write "Downloading, checking and
  unpacking" under an indeterminate sweeping bar, and "Installed <time> ago" from `installedAt`
  (when the install finished, not when a project last used it); the Disk cell reads "none" until the
  install ends; `diskTotal` and `toolchainBytes` in `logic/summary.ts` (shown by `DiskPanel` in
  `ToolchainsPage.tsx`) sum finished installs only.
- **Why deferred** — Each needs a new thing the hub does not have. Progress needs the installer
  (`server/modules/toolchains/install.ts`, which already counts the bytes it streams and knows the
  answer's Content-Length) to report its step and its counts, a field on `ToolchainVersionView`, and
  a throttled push of the toolchain's row to every signed-in client while it runs. A last-used time
  needs a write on each launch that mounts a version (a column or table, so a migration). The first
  build shipped the row the hub can truthfully describe rather than numbers it would invent.
- **Cost later** — An install of a few hundred megabytes (Rust's is 861 MB on disk) takes minutes
  behind a bar that does not move, so the owner cannot tell a slow download from a hung one. "Installed
  3 days ago" does not say whether anything still uses the version, which is what the owner decides
  by when choosing what to remove to free space. A download that fills the cache is invisible in the
  total until it fails with `noDiskSpace`. The fix is the reporting above, then the client dropping
  the stand-ins.
- **Trigger** — The owner asking for install progress or a last-used time, or the first install the
  owner finds slow enough to wonder whether it is hung.

## Deleting a project leaves an open Settings › Toolchains page stale

- **What** — `deleteProject` (`server/modules/projects/projects.ts`) destroys the project row inside
  its transaction, and the project's picks go with it through `ON DELETE CASCADE` on
  `projectToolchains.projectId` (migration `server/database/migrations/80-toolchains.ts`). Nothing
  pushes the toolchain rows those picks belonged to, so a Settings › Toolchains page that is already
  open keeps "used by <deleted project>" on each version the project picked, and keeps blocking
  "Turn off" and "Remove from list" on the strength of it. The hub's own answer is right; only the
  page's copy is old, until the page is reloaded or the socket reconnects (both re-read over GET).
- **Why deferred** — The fix is for `deleteProject` to read which toolchains the project picked
  before the destroy and call `publishToolchain` (`toolchains/settings.ts`) for each after the
  transaction commits. That adds a call from the projects module into the toolchains module on a
  delete path that already reaches worktrees, services and the cache removal, for a label that a
  reload clears and that one owner on one tab sees.
- **Cost later** — An owner who deletes a project and then tries to switch a toolchain off or remove
  a version from the page already open is told it is in use by a project that no longer exists, with
  nothing on the page saying why; the cure is a reload nobody is told to do. The fix is about ten
  lines in `deleteProject` and one test (delete a project that picks a version, expect the toolchain
  row pushed without it).
- **Trigger** — The next edit to `deleteProject`, the first report of a stale "used by" after a
  delete, or a second user (a second open tab of the owner's already shows it).

## A remembered install failure outlives the version's removal from the list

- **What** — The failure the hub remembers for a version (`failed` in `createInstallStates`,
  `server/modules/toolchains/state.ts`) is forgotten only when `install()` runs again, which is a
  Retry. Removing a version from the list and adding it again does not touch it, so the re-added
  version still reads failed with the old message, and a launch skips it (a launch never retries a
  failed version, `launch.ts installFor`) until the owner presses Retry on the row.
- **Why deferred** — Forgetting needs a new method on `InstallStates` and a call to it from the add
  or remove path in `toolchains/settings.ts`, with a decision on which of the two clears it (removal
  is the cleaner moment: the old failure then belongs to a version no longer listed). It touches the
  install state's contract, which the launch and the Settings page both read, and a failed version
  has a one-click remedy in the row.
- **Cost later** — An owner who removes a version after a vendor outage and adds it back sees the
  outage's error on a version that was never tried again, and every launch of a project that picks
  it starts without it and tells the agent it "could not be installed", until Retry. No data is at
  risk. The fix is the method, its call, and one test (fail an install, remove from the list, add
  again, expect notInstalled).
- **Trigger** — The next edit to `state.ts` or to the add or remove version functions in
  `settings.ts`, or the first report of an old failure on a version that was re-added.

## An install's "installing" row can overwrite the push that said it failed

- **What** — `swapToolchain` (`client/src/features/toolchains/api/cache.ts`) keeps an incoming
  toolchain row when its `updatedAt` is the same as or later than the held one's. An install's
  start or end does not move `updatedAt` (it moves only when the toolchain's settings change), so
  for rows about installs the order of arrival decides. If the response to the install request,
  carrying the row that says "installing", reaches the client after the pushed row that says
  "failed", the card goes back to "installing" and stays there until the page is reloaded. It takes
  a failure fast enough to overtake the response, such as a vendor 404 on a version the hub could
  not verify.
- **Why deferred** — The fix is a version on the row that orders it: the hub stamps `updatedAt` (or
  a counter) on every install-state change, `ToolchainView` carries it, and the client compares
  it. That changes the shared view type, the server's row builder and the client comparison, each
  with its tests, to close a window that needs both messages inside a few milliseconds, and the
  reload recovers it.
- **Cost later** — A card stuck on "installing" for a version that failed: no Retry button, its
  projects' launches reading it as missing, and an owner waiting on an install that is over. The
  fix is the stamp and its comparison, plus one test (apply the failed row, then the installing row
  with the same time, expect failed).
- **Trigger** — The next edit to `swapToolchain` or to `ToolchainView`'s time field, the first
  report of a card stuck on installing, or a second user installing from another tab.

## The version-form check is written three times

- **What** — The same check, "this is not a `<label>` version" (`ToolchainsError`, `invalid`,
  `versionInvalid`, against `definition.versionPattern`), is written out in `checkForm`
  (`server/modules/toolchains/settings.ts`), in `checkVersion` (`install.ts`) and inline in
  `check` (`versions.ts`), word for word.
- **Why deferred** — One shared function has to live somewhere all three import: beside
  `versionPattern` in `definition.ts`, or exported from `install.ts`, which `settings.ts` does not
  import for this today. Which place owns it is a small design choice, and moving it touches three
  modules this round's review fixes do not otherwise change.
- **Cost later** — The three can drift: a changed message or code in one gives a different
  `versionInvalid` answer depending on which route the version came in by, and a test of one proves
  nothing of the other two. The fix is one helper and three one-line calls, with the existing tests
  covering it.
- **Trigger** — The next edit to any of the three, any change to the `versionInvalid` message or
  code, or a fourth place that checks a version's form.

## A pick ticked while a save is in flight is dropped without a word

- **What** — On a project's Toolchains tab, the tick handler in
  `client/src/features/toolchains/components/ProjectToolchains.tsx` (`onPick`) does nothing while a
  save is pending. The boxes keep showing the picks of the save in flight, so nothing wrong is on the
  screen, but the second tick is lost: the owner must notice it did not take and tick again.
- **Why deferred** — Each cure has a cost. Disabling the boxes during a save greys the whole list
  on every tick. Queueing the second tick behind the first has to be ordered against the pushed
  `projectToolchains` row. Sending one change per tick instead of the whole list changes the
  endpoint's contract (the save replaces the picks, `docs/toolchains.md`). The save is one short
  request, so the window is two ticks inside its round trip.
- **Cost later** — On a slow connection, an owner who ticks Node and then Go quickly gets Node only,
  with no message, and may start a session without the toolchain they meant to pick. The fix is
  one of the three above plus a test of two quick ticks.
- **Trigger** — The next edit to `onPick` or `useSavePicks`, a save seen taking over a second, or the
  first report of a tick that did not stick.

## A worktree removed while its agent runs is deleted by path

- **What** — `worktree_remove` on a clean worktree removes it during the agent's own turn
  (`server/modules/sessions/hubGitLocal.ts` to `git/repoGit.ts dropWorktree`), while the agent's
  processes still run. The folder is deleted by the platform's recursive `rm`, which walks by path,
  so a process swapping a folder inside the worktree for a symlink at the right moment could steer
  a deletion outside it, to anything the hub's user may delete. The writable-making walk
  `sandbox/removeTree.ts` adds when that `rm` is refused is race-free (handles opened with
  `O_PATH | O_NOFOLLOW`, changed through `/proc/self/fd`); the `rm` itself is the one every
  worktree removal has always used.
- **Why deferred** — It predates the toolchains work and is found, not made, by it (the security
  review of `git log --grep=toolchains-launch`). A fix is a deletion done the same handle-relative
  way, or run inside a sandbox binding only the worktree as `confine.ts confinedGit` does, or a
  removal held until the turn's process has exited; each changes the worktree lifecycle's timing,
  which its own tests pin.
- **Cost later** — A hostile agent that wins the race deletes hub-owned files outside its worktree.
- **Trigger** — The next change to `dropWorktree` or the worktree lifecycle, or any finding of a
  file the hub deleted outside a worktree. Fired by the Editor's server slice, which changed the
  lifecycle: `removeWorktree` now stops an editor open on the worktree and waits for its process to
  end before `dropWorktree` runs, so the editor (long-lived, the owner's terminal and extensions in
  it) adds no window of its own. The agent half above is not built and stays as written.

## A glob rule touched by a subagent reaches only the subagent

- **What** — `globRules.ts` sends a rule the first time a Read, Edit or Write matches its globs and
  records it per session id (`sessionRuleInjections`). A subagent's tool call carries its parent's
  `session_id`, so a subagent touching a matching file records the rule and receives the text,
  and the main thread never gets it. Nothing exercises this today: `claudeTools` does not offer the
  `Agent` tool, so a hub agent has no subagents.
- **Why deferred** — No agent can spawn a subagent yet, and the right record (one per agent, keyed by
  the hook's agent id as well as the session) needs the hook's subagent fields checked by a run.
- **Cost later** — A rule that should govern the main thread silently never reaches it once a
  subagent touched a matching file first, and nothing shows it.
- **Trigger** — The first hub agent given the `Agent` tool, or a hook input type that carries an
  agent id for the main thread.

## Sandbox egress: what the build has not run

- **What** — The egress proxy (`server/modules/sandbox/egress.ts`) is proven by tests through the
  real sandbox with stand-ins, never by a real agent turn. Not run: (1) a real OAuth turn of the
  Claude CLI through the proxy, and the hosts it uses beyond `api.anthropic.com` (the spike saw
  `http-intake.logs.us5.datadoghq.com` telemetry; token refresh, any Statsig or Sentry host,
  WebFetch and WebSearch, MCP over HTTP are unread); (2) throughput: all agent traffic now crosses
  the hub's event loop twice (relay and proxy), and only a one-package install was timed in the
  spike; (3) an IPv6 path (the compose network has none), and with it the container's IPv6
  gateway, which the proxy never adds to the addresses it refuses (`localAddresses` in `egress.ts`
  reads only `/proc/net/route`, the IPv4 table; `/proc/net/ipv6_route` is the other); (4) the connect, head and idle timeouts
  (`CONNECT_TIMEOUT_MS` 10 s, `HEAD_TIMEOUT_MS` 30 s, `IDLE_TIMEOUT_MS` 10 min) are untested,
  since proving them needs fake timers over real sockets or real waits the 1 s test limit forbids;
  (5) the Bun relay costs about 24 MB per running session (socat would be 1 to 2 MB, a Dockerfile
  change).
- **Why deferred** — (1) needs a Claude token, which a scratch stack does not hold; (2) and (3)
  need a large install and an IPv6 network that no stack here has; (4) each timeout is one
  constant on one standard socket call; (5) the Dockerfile belongs to the services foundation
  phase built beside this one.
- **Cost later** — (1) A host the CLI needs and the policy refuses shows as a failed feature
  (telemetry dropped, a WebFetch refused) until someone reads the hub's log, where every refusal is
  a `Sandbox egress refused <host>:<port>` line and every upstream failure a `Sandbox egress could
not reach` line; (2) a slow `bun install` or `git clone` inside a session, fixed by measuring and
  then batching or moving the proxy off the main loop; (3) an IPv6-only host unreachable, and once
  the network has IPv6, a public IPv6 gateway (the host) reachable through the proxy, which reading
  `/proc/net/ipv6_route` into the refused set closes; (4) a
  timeout that never fires holds a connection slot until the launch ends; (5) about 190 MB at 8
  running sessions, and about 25 MB more per open editor, which runs the same relay.
- **Trigger** — (1) the first real agent turn on a stack with this change: read the hub's log for
  refusals, check `api.anthropic.com` answered and the telemetry host was refused or allowed as the
  owner wants, and that WebFetch to a public page works; (2) a session install or clone the owner
  calls slow; (3) the first IPv6 network on a stack; (4) a slot leak seen in a long session; (5)
  memory pressure with many sessions running, or the next Dockerfile edit.

## A recovery that outlasts the 10 minute cap starts over every time

- **What** — A container still `starting` at the cap (`STARTING_CAP_MS`, `server/modules/services/
definition.ts`) fails its start like any other, and the failed start's stop ends the service
  mid-recovery; the next start begins the replay again. Postgres crash recovery makes no restart
  point of its own, so a replay needing more than 10 minutes can never finish through the hub.
- **Why deferred** — The cap is the owner's number (10 minutes) and the one replay seen took 126 s;
  a larger or per-service cap, or a wait that never ends while a log line keeps arriving, is a
  decision about how long a stuck database may hold an agent's turn.
- **Cost later** — A project whose database needs a longer replay is unusable until someone
  recovers it by hand in the daemon, with no hint in the UI beyond the capped failure and the
  recovery's last log lines (its `redo in progress` line shows the replay moving).
- **Trigger** — The first start that fails with "It was still starting after 600 s, the longest the hub waits" while its log
  shows progress.

## A daemon call the hub gave up on can still be carried out

- **What** — Every call to the services daemon is bounded (30 s; a stop gets its grace plus 30 s).
  When the client's timeout fires on `createContainer` or `startContainer`, the daemon may still
  finish the request. The failed start's stop then finds nothing running, and the daemon completes
  the start: a running `unless-stopped` container behind a `failed` row, with no idle timer
  (`server/modules/services/start.ts`, `daemon.ts`). The abort signal cannot reach this case; it is
  the class of a deadline that leaks work past it.
- **Why deferred** — It needs a daemon that takes over 30 s to start one container, which the spike
  never saw (Postgres and Dragonfly 1 to 2 s, MySQL 12 to 20 s cold), and the next hub boot's
  reconcile adopts the container. A fix that is not itself racy (force-remove after a wait, or poll
  until the daemon settles) needs the daemon's behaviour under overload measured first.
- **Cost later** — A stray database container holding memory and a port until someone presses Stop
  or the hub restarts; no data is lost.
- **Trigger** — The first observed daemon call that timed out on a create or a start in real use (a
  failure reading "did not answer POST /containers/... within 30 s"), or a periodic reconcile being
  built (see "Reconcile runs once, at the hub's start"). The start timeout seen in real use so far
  was the health wait, not a call: a Postgres replaying its log after a crash, stopped at 60 s
  (services-recovery); the longer health wait adds only inspect polls, each its own bounded call,
  and makes no create or start.

## Services lifecycle: small review notes

- **What** — (1) `Instances.close()`, the module's close, wired to nothing but tests today
  (`reconcile.ts`, `services.ts`): called during a start in flight it makes `failStart` write
  `failed` and stop a healthy container, so the hub's shutdown does not call it yet. (2) The
  deadline can hold the instance lock for a long time: a container still `starting` is waited for
  up to 10 minutes from the start's beginning (`STARTING_CAP_MS`), then the hooks' own 60 s, then
  the call in flight and the failure path's own bounded calls (about 100 s). A Stop of an instance
  that shows a recovery ends the start first (`instances.ts` stop, `start.ts` `stopped`); a Wipe
  still queues behind the wait, up to the cap. (3) A start the owner's Stop ended throws
  `ServiceStartError` (`start.ts` `endStopped`), the same class as a start that really failed, so
  `services_start` (`projectTools.ts` `coolsDown`) puts the instance on its retry cooldown and the
  agent's next `services_start` is refused until it runs out; and a second caller that joins the
  ended start (`instances.ts` `start`, shared `done`) is answered "did not start: It was stopped
  while it was starting" rather than with the stopped instance. (4) The instance's recovery entry
  (`instances.ts` `recoveries`) is cleared only by `finishStart` or a failure, so it stays set
  through the start hooks after the health check passes: the page shows Recovering, with its
  clock, for up to the hooks' 60 s after the database is healthy.
- **Why deferred** — Each is latent or bounded; none loses data or leaves a container unmanaged.
  (2) The Services page offers Stop, not Wipe data, on a recovering instance, so no button waits;
  a wipe that aborted the start would have to judge its lease refusal before ending the start.
  (3) Telling a stopped start apart needs its own error code through `ServicesError`, the tool's
  cooldown and its description (the tool-descriptions rule), a change to the tool contract this
  fix round was not reviewed for. (4) Clearing it at the health check moves the recovered log's
  end before the hooks, which decides what "took 6 min 40 s" measures; the hooks run a few
  provisioning statements, so the wrong label lasts that long in the normal case.
- **Cost later** — (1) a wrong `failed` row on shutdown once `close()` is wired; (2) a Wipe sent
  through the REST route while an instance recovers answers only when the start ends, up to 10
  minutes. The fix is the stop's: abort the start through `startStops` once the lease check passes.
  (3) An agent whose owner pressed Stop on a recovering database waits out a cooldown before it
  may start it again, and tells its owner the start failed when it was stopped. The fix is an
  error code for a stopped start that `coolsDown` skips, and its words in the tool description.
  (4) A row that reads Recovering a few seconds after it is in fact ready; a hook that hangs shows
  Recovering for its full 60 s.
- **Trigger** — (1) wiring `close()` into the hub's shutdown; (2) the services page offering Wipe
  data on an instance that shows a recovery, or an observed wipe waiting behind a start; (3) the
  next edit to `coolsDown` or `endStopped`, or an agent seen refused by a cooldown after its
  owner's Stop; (4) the next edit to `finishStart` or `runHooks`, or a start hook measured taking
  over a second.

## A wipe whose volume removal fails leaves old data behind a container made with a new password

- **What** — A wipe or a removal (`instances.ts` `stopLocked` with `remove`) removes the
  instance's containers, then its volume. When the volume removal fails (the daemon refuses or does
  not answer within its 30 s), the container that held the admin password is gone and the old data
  is still there. The next start finds no container, makes one with a new password over that
  volume, and Postgres and MySQL keep the password their data directory was made with, so the
  start hooks' admin connection fails and the start fails until the owner wipes again. Found while
  fixing the same shape in the stale-container replacement (`containers.ts` `replaceContainer`).
- **Why deferred** — The wipe's own retry cures it, and the data it leaves is data the owner asked
  to delete, so no credential or data the owner wants is lost. A real fix needs the start to know a
  volume is a half-wiped one (a row column, so a migration) or the wipe to remove the volume before
  the container, which the daemon refuses while a container mounts it.
- **Cost later** — An owner whose wipe failed part-way sees the next start fail with an
  authentication error rather than a clear "the wipe did not finish", and has to wipe again.
- **Trigger** — The first wipe or removal seen failing at its volume removal in real use, or the
  next migration that touches `serviceInstances`.

## The Services page's start log: three small review notes

- **What** — (1) A GET of the instances answered after a push that already merged newer lines
  (`client/src/features/services/api/queries.ts` `useServiceInstances`, `startLogs.ts` `nextLog`)
  carries the older last ten lines, and `mergeLog` finds no overlap at the end of what is held, so
  it can append lines already shown, out of order. The cache's `updatedAt` ordering guard does not
  cover it, since a recovery push does not move `updatedAt`. The recovery clock is not affected: it
  only moves forward on a newer report. (2) `dropInstance` (`api/cache.ts`), on a removed instance,
  leaves that instance's entry in the start log store (`startLogs.ts`), held until the page reloads.
  (3) After a websocket reconnect, the GET carries the hub's stored `elapsedMs`, a snapshot from the
  last report (up to about 5 s old), and the clock (`startLogs.ts` `nextLog`, `logic/instances.ts`)
  accepts it as newer than its own running count, so the visible clock steps back by up to that much
  until the next push.
- **Why deferred** — (1) needs a GET to be answered after a push about the same start, a window of
  one request's round trip once in each five-second report; the cure is an order on the recovery
  itself (a report number or `elapsedMs` compared before the merge), a change to the merge this
  round did not review. (2) is one small entry per removed instance, gone on reload. (3) is a
  display step the next push corrects, and no stored value is wrong; the cure is either computing
  `elapsedMs` when the hub answers (`viewOf`, a server change) or keeping the larger of the running
  count and the new report (a client change), and each belongs with the merge change in (1).
- **Cost later** — (1) A few repeated log lines in a recovering start's live log after a reconnect
  or a page focus refetch, and a paused log's "N new lines" counting them. (2) Memory held for
  removed instances in a tab kept open for days. (3) A recovery clock that jumps back by up to 5 s
  after a reconnect or a fresh page load.
- **Trigger** — (1) A repeated or out-of-order line seen in a recovering start's log, or the next
  edit to `nextLog` or `mergeLog`; (2) the next edit to `dropInstance` or to the start log store;
  (3) a recovery clock seen jumping back, or the next edit to `viewOf`.

## A clone has no size limit

- **What** — A clone from GitHub (`modules/projects/projects.ts`, `runClone`) runs after the response
  and has a 5 minute kill (`modules/git/git.ts`), but nothing caps the size of a clone or of the
  `/workspaces` volume.
- **Why deferred** — The owner's own repositories clone in seconds, and a cap needs a decision (a
  shallow clone loses history an agent may want; a quota needs a per-user figure) that the status
  column and the "row updated" push, built now, did not settle.
- **Cost later** — A very large clone fills the volume, after which every project's git operations
  fail with ENOSPC. The fix is either a shallow clone or a quota, checked while git runs.
- **Trigger** — The first clone that takes over a minute, or the volume passing half full.

## What the CLI adds to a request, and tool counts that overstate it

- **What** — The context breakdown on the agent's GET (`server/modules/claude/context/contextBreakdown.ts`)
  matches a real turn's API usage to the token (gap 0) for agents with no tools, with Read and Bash,
  and with Read, Bash, a runbook and an always-on rule, on haiku, sonnet, opus and fable (the user's
  message, 10 tokens, taken out); measured again on 2026-10-29 through a hub turn and the agent GET
  (12 runs on SDK 0.3.311 and 12 on 0.3.312, which a reinstall in the worktree installed while
  this was being measured: all gap 0 with the same constants). Measured again on 2026-11-01, on SDK
  0.3.312 and haiku only, with the system prompt's parts wrapped in tags (each wrapper counted as a
  measured text of its own): a constant gap of 4 tokens, a real turn above the breakdown, the same
  for an agent with no tools and no project, with only a runbook, with only a rule, and with Read,
  Bash, a runbook and a rule; the code before the tags read 4 for the no-tools agent and 6 for the
  last. The 4 is not the wrapper's, and which constant moved (the environment block, its date, the
  model behind the alias) was not isolated, so gap 0 above no longer holds today. The numbers the CLI owns are literals in `contextConstants.ts`, because the
  token meter cannot see them: the system line (28), 23 more tokens that a real turn reports and a
  copy of its request sent through a proxy does not (cause not found; constant across every agent
  measured), the placeholder tool (83, added whenever an agent has tools, not when it has none), the
  environment block (296 to 300 by model, plus the folder's path measured per project), and the
  framing around an injected glob rule (16). A relevance rule's framing is the hub's own `<rules>`
  block, measured like the hub's other texts. They were first measured on SDK 0.3.311 (Claude Code
  2.1.311) and the environment block then read 8 tokens low on every model, with and without tools,
  at every effort and with messages of 10 and 31 tokens, once haiku, sonnet and opus resolved to
  claude-haiku-5-5, claude-sonnet-5-5 and claude-opus-5-5: so the numbers drift with the model an
  alias points at, with the CLI unchanged, not only with a CLI bump. The 8 are in the environment
  block's constants (the first message's attachments: platform lines, model identity, a token-budget
  reminder, the date); which attachment grew was not isolated, because the proxy capture of the
  request that would show it failed in the probe (a response-decoding fault, not pursued). The first
  end-to-end reading of "model-dependent" was wrong: the gap was the same on every model. One thing
  is left unfixed: a stored `toolsTokens` is too high for tool lists that include WebFetch, NotebookEdit or WebSearch
  beside other tools: the CLI's context view counts them in a second token-count call that carries
  the tool-use overhead again (Read + WebFetch + NotebookEdit comes out 296 over a real turn, Read +
  WebSearch 161 over). The breakdown inherits it, in the safe direction (it overstates). The hub's
  own tools go the other way: the context view's MCP row reads 204 tokens under a real turn, the
  same for one, two and four hub tools, so `HUB_TOOLS_REQUEST_TOKENS` (204) is added once for an
  agent with any of them (gap 0 on haiku for all three). Measured on claude-haiku-5-5 only, and not
  for an agent with hub tools and none of the SDK's, where the placeholder tool's 83 is assumed.
  A message the CLI takes into a running run at a tool boundary (a nudge) costs its text plus 81
  tokens of the CLI's framing (`MID_RUN_MESSAGE_TOKENS`), read from the prompt's step-to-step growth
  in two real haiku runs (run nudge 84 + 81 = 165, context nudge 96 + 81 = 177, both gap 0); a
  wake-up delivered mid-run is still counted with one join, as if it started a run.
- **Why deferred** — The constants are worth what a CLI version and the models behind the aliases
  are worth: they cannot be derived at run time, so a bump or an alias move needs a person to
  re-measure them. The tool overcount needs a decision
  before a fix: the SDK's context view cannot count a tool list as one request, so the fix is a
  token-count call of the hub's own (with the account's token), which changes how every stored
  `toolsTokens` is made.
- **Cost later** — After a CLI bump or an alias move the breakdown can drift by tens of tokens without any test
  failing, and a size limit enforced on it would then be off by that much. The tool overcount is
  100 to 300 tokens on an agent with those tools, 5 to 10 percent of what such an agent sends.
  Re-measuring is one real turn per agent shape (no tools, tools, runbooks and rules, each model)
  against its breakdown, as the first build of the breakdown did: the gap should read 0, and a
  nonzero constant gap names the constant that moved.
- **Trigger** — The `@anthropic-ai/claude-agent-sdk` version in bun.lock moving past 0.3.312 (the
  versions measured: 0.3.311 and 0.3.312), a model alias (`haiku`, `sonnet`, `opus`, `fable`) resolving to a new model
  (the init message's model names it), a context-size limit being enforced on the breakdown's
  numbers, a tool being added to `claudeTools` or `hubTools` (shared/validation/Claude.ts), a hub
  tool's description or schema changing, a nudge's text changing (`sessions/hubMessage.ts`), or
  the first manager agent on a model other than haiku.

## A message dropped by the CLI is still reported delivered

- **What** — `trackDelivery` in `server/modules/claude/execute.ts` emits `messageDelivered` for a
  mid-turn message on the SDK's `started` lifecycle event, and, for the messages an interrupt carries
  into the next turn, on the `started` of that turn's first message (seen live: the carried message
  reported about 2 s after the interrupt, once). A stopped turn's stream is read only to its aborted
  result, so a message the CLI starts after the stop is never reported by the stopped turn; it is
  listed undelivered and carried instead. A spike showed a UserPromptSubmit hook
  that times out makes the CLI drop the user's message while the stream still reports it started
  and completed, so the hub would announce a message the model never read. The relevance picker no
  longer runs as a hook, so nothing triggers it today; any hook added later could.
- **Why deferred** — No hook on the user's message exists now (the only hook is the glob rules'
  PostToolUse), and telling a dropped message from a delivered one needs a check of the transcript
  or the model's next request, which no run has shown how to do reliably.
- **Cost later** — A user's message silently lost while the UI shows it delivered, with nothing in
  the undelivered list to resend it.
- **Trigger** — Any UserPromptSubmit hook (or other hook on a user message) added to an agent's
  run options.

## Each relevance pick spawns a CLI process

- **What** — `haikuPicker.ts` calls the SDK's `query()` per message, which spawns a CLI process each
  time: about 0.7 s of the 1.4 to 2.5 s a pick took in the spike. A warm `startup()` handle kept per
  process would save about 0.4 s a pick. Not built. The first pick in a process is the slowest: in
  the eval run (`bun run eval:relevance`) it hit the 2.5 s cap and missed its rule, while the rest
  took 1.4 to 1.9 s.
- **Why deferred** — The pick runs while a running turn keeps working, and a new turn's first answer
  takes seconds anyway; a warm handle needs a pool, recovery when the process dies, and its own
  measurement of whether the cache still reads.
- **Cost later** — About 0.4 s on every message that has RELEVANCE rules to pick from, and an
  occasional timeout (no rules for that message) on the first pick after a restart.
- **Trigger** — The tracker showing a timeout rate above a few percent, or a p95 latency the owner
  calls too slow. Fired once already: the cap went from 2.5 s to 4 s for it (`git log
--grep="raise the picker's cap"`), and the warm handle is still unbuilt.

## The relevance picker sees one message, never the conversation

- **What** — By design the picker is shown only the message being sent and the rules' names and
  descriptions. A message whose subject lives in earlier turns ("do the same for the other
  endpoint") matches nothing, so a rule it needs is not sent.
- **Why deferred** — History makes every pick slower and costlier and breaks the cached prefix per
  session; the rule that must never be missed is an ALWAYS rule, and a rule already sent stays in
  the conversation, so most follow-ups already have it.
- **Cost later** — A follow-up that changes topic only by reference gets no rule; the agent works
  without it.
- **Trigger** — A missed rule traced to a message that referred back, or the owner asking for the
  picker to read recent turns.

## A reloaded session shows no rule names, notices or turn figures

- **What** — `GET /api/v1/sessions/:id/messages` (`modules/sessions/transcript.ts`) returns the user's
  and the agent's words, its thinking and the main conversation's tool calls in order, with the
  `<rules>` block the hub appends (`context/relevanceRules.ts`) cut off the user's text and a
  `rulesAdded` flag where one was cut. It does not say which rules came with a message: `sessionRuleInjections` holds rule
  ids per session with no link to a message, and the names cannot be read back out of the block (a
  rule's own content may hold `### ` lines, and a renamed or deleted rule no longer matches).
  `rulesInjected`, `turnNotice`, cost and context events, a thinking block's duration, and a turn's
  time and tokens (turnEnd's `durationMs`, `inputTokens`, `outputTokens`) are not returned either, so a client that
  reconnects can rebuild the conversation and its steps but not the rest of the live view. A turn's
  time and tokens are in its usage rows, keyed by `resultUuid`, but nothing stored ties a transcript
  entry to a `resultUuid` (the CLI's own `last-prompt` entry names the turn's last entry and its
  `cost-state` entry holds the session's running token totals, which a reload could read instead,
  but not the result's `duration_ms`). There is no `/sessions/:id/events` route.
- **Why deferred** — No UI exists yet, and the rule names need a record of which rules went with
  which message, which is a migration and a write in the dispatch path (`sessions/relevance.ts`)
  for a view nobody has asked for.
- **Cost later** — A history view cannot show "these rules came with this message" after a reload,
  only that some did. Fix: store the injected rule ids with the message (a column or a table keyed
  by the transcript entry), and return them in the transcript; a turn's figures need its
  `resultUuid` stored where the transcript can join it (on the runs row, with the run's last transcript entry).
- **Trigger** — The first history view that shows which rules came with a message or a turn's
  figures after a reload. The Sessions page is a history view and shows the rules a message got and
  notices live from the socket, then drops them once the turn is stored (a stop or safety notice
  outlives it), so after a reload they are gone: this trigger has fired and the fix is the
  server-side persistence above. Thinking is returned now (`git log --grep=history-thinking`).

## A cancelled turn can take a picked rule with it

- **What** — A rule is recorded as sent in the session (`sessionRuleInjections`) before its message
  is handed over. A mid-turn message the model never reached is dropped when the turn is
  cancelled with a plain cancel (`sessions/turns.ts`), and the rule recorded for it is then never
  sent in that session. An interrupt does not drop it: the stopped turn's undelivered messages,
  rules block included, are carried into the next turn's first message (`stopTurn`), so this is
  the plain cancel only.
- **Why deferred** — It needs a plain cancel during the seconds between a mid-turn send and the next
  tool boundary, after a pick that found a rule; undoing the record on a drop needs the turn to
  report which dropped messages carried which rules. Carrying the messages, as an interrupt does,
  would contradict a cancel, which means stop.
- **Cost later** — The rule is missing for the rest of that session, silently.
- **Trigger** — Cancel being exposed in a UI, or a missed rule traced to a cancelled turn.

## The picker's accuracy is measured only by hand

- **What** — How well the relevance picker picks is measured only by `scripts/relevance-picker-eval.ts`
  (`bun run eval:relevance`): real model calls over a fixed library and prompt set. Nothing runs it
  automatically.
- **Why deferred** — It is paid (about 30 haiku calls on the owner's subscription) and
  nondeterministic, so it stays out of every test and check lane.
- **Cost later** — A model or instruction change can silently lower recall; only drift in the
  tracker's picks per message and empty-pick rate would hint at it.
- **Trigger** — Any change to the picker's instructions, its model id (`PICKER_MODEL`) or the index
  format, or an SDK or CLI version bump.

## Nothing runs the migrations when a stack starts

- **What** — Nothing runs `bun run migrate` when compose starts: a fresh database needs it by hand,
  and until then the hub does not start (its boot reads the tables). After it the database has no
  users; whoever signs up first (`POST /api/v1/auth/signup`) gets a user and its default Claude
  account, with no token until they add one in Settings › Secrets.
- **Why deferred** — The owner runs the command once per new database. Running it at every start
  would work (the migrations take an advisory lock) but changes how the hub starts, which is the
  owner's call.
- **Cost later** — Every new deploy or throwaway test stack needs the command, and a deploy that
  forgets it never starts.
- **Trigger** — The first deploy to a new database.

## A glob rule is not triggered by a write made through Bash

- **What** — The GLOB hook matches `Read|Edit|Write` (`modules/claude/context/globRules.ts`). An
  agent that edits a matching file with `printf` or `sed` through Bash never triggers the rule; the
  run saw the README edited that way and the rule only applied because an earlier Read had already
  sent it. The note for rule authors exists now (the comment above `RuleTriggerSchema` in
  `shared/validation/Rule.ts`: GLOB fires on the three tools, and a rule that must apply however a
  file is changed is an ALWAYS rule); the UI is to show it when it is built.
- **Why deferred** — Most edits go through the edit tools, and a Bash command's target file is hard
  to read reliably from the command.
- **Cost later** — A GLOB rule can silently not apply on a fresh session that edits through Bash,
  for an author the note did not reach. Fix: find the paths a Bash command writes, or show the note
  where a rule's trigger is chosen.
- **Trigger** — A GLOB rule seen missed on a Bash-made edit, an agent given Bash but not the edit
  tools, or the rule editor in the UI being built (the note goes beside the GLOB choice).

## The safety-stop notice is checked against fixtures only

- **What** — `turnNotice` with kind `classifierStop` (`modules/claude/turnNotice.ts`) reads the
  CLI's `model_refusal_fallback` and `model_refusal_no_fallback` system messages (typed in the SDK)
  and the result's `safety_stops` count, a field the SDK's types do not declare. The model-change
  notice reads `model_usage_since_last_result`, also undeclared, because `modelUsage` is cumulative
  and on a resumed session still names every model the session used. No classifier stop could be
  provoked live (the documented refusal test string did not trigger one on sonnet 5.5), so the stop
  path is tested against a stream fixture, not a capture; the model-change path was seen only as
  silence (no notice on 12 real turns, tools included).
- **Why deferred** — A real stop needs the kind of prompt that hit it once, which is not worth
  provoking on the owner's account.
- **Cost later** — If the real message differs from the type definitions, or an SDK bump renames the
  undeclared fields, a stop goes unannounced (the notice is silent, not wrong), and a missing
  `model_usage_since_last_result` makes every turn of a session that ever changed model announce
  `modelChanged` again.
- **Trigger** — The first real classifier stop (compare its stream with the fixture in
  `server/test/turn-notices.test.ts`), or the SDK version in bun.lock moving past 0.3.312.

## A stopped generation's tokens and cost are reported as zero

- **What** — When an interrupt (or a cancel) stops the model mid-generation, the SDK's result
  reports no usage for the call it aborted: no usage row at all, or a row of zeros
  (`claude/usage.ts`), and the `cost` event says 0 for that turn. The live run stopped a 400-line
  Write about 6 s into its generation (the control run that finished it spent 11,265 output tokens
  and 99.9 s, about $0.16 by the SDK's estimate), and the stopped turn recorded nothing. So usage
  and the cost event under-report every stopped generation by what it had produced, about 120 output
  tokens per second of generation at that rate.
- **Why deferred** — The hub has no number to record: the SDK does not report the partial call, and
  estimating it from the streamed deltas would be an invented figure in a table read as tokens. The
  Usage page's tokens-per-1% estimate (`claude/planLimitHistory.ts`) was the "budget or quota
  feature reading the usage table" this entry waited for; when it came, the answer was to document
  the gap there, since there is still nothing to record.
- **Cost later** — Session totals, the dashboard and any budget built on them read low for sessions
  that interrupt often; the plan limit is still spent. The Usage page reads the usage table, so its
  tokens-per-1% estimate inherits the under-count: the estimate runs low in weeks with many
  interrupts, and every share of the week divided by it reads slightly high.
- **Trigger** — An SDK release that reports an aborted call's usage.

## An interrupted command can leave half-done changes

- **What** — An interrupt kills the running tool part-way, and its tool result says the call was
  rejected, which the model reads as "nothing ran" (a resumed agent said the killed command "was
  rejected and never completed"). A command that wrote files can leave them half-written. The hub's
  note tells the agent to check the state (`sessions/interruptNote.ts`); nothing checks it for the
  agent. In the confined hub nothing survives the stop: the live run killed a foreground command
  within 0.5 s and a `setsid`-detached one with it, because the hub closes the stopped turn's CLI
  and bubblewrap's PID namespace (`--unshare-all`, `--die-with-parent`, `claude/confine.ts`) ends
  every process in the sandbox. The spike's surviving `setsid` process was unconfined. The same
  holds at the end of every turn: a command the agent started in the background dies with its turn's
  CLI.
- **Why deferred** — What a killed command left behind depends on the command; only the agent can
  judge it, and the note asks it to.
- **Cost later** — An agent that ignores the note works on top of a half-written file or a
  half-run migration.
- **Trigger** — A half-done change traced to an interrupt. (The dispatch tool's `interrupt`
  description carries the same warning, `claude/tools/dispatchAgent.ts`.)

## An interrupt restarts the agent process instead of keeping the query alive

- **What** — An interrupt cancels the running turn and starts a new resumed turn with a fresh CLI
  (option B). Keeping the query alive and pushing the message into it after `interrupt()` (option
  A, spiked: 14 of 14 runs answered 0.8 to 1.0 s after the push) is not built. Measured through the
  confined hub: the stopped turn ends within about 0.6 s, the pick takes 1.3 to 2.2 s alongside it,
  and the new turn's first token comes 2.5 to 3.7 s after the pick, so 4.1 to 5.9 s from the send
  to the first token, against about 0.8 s plus the pick for option A. A resume also writes about
  500 to 1,000 cache tokens (each new turn's `cacheCreationTokens` in the run: 487 to 986).
- **Why deferred** — Option A needs the turn loop to outlive an aborted result and keep delivery
  and usage honest across it. The loop now reads every result of a run (a late turn the CLI runs
  after the first result is drained, recorded as its own usage rows and counted in the outcome), but
  it still ends the run when a result is cancelled, and it closes the CLI's input after the first
  result; option B reuses the cancel and resume paths every turn already takes.
- **Cost later** — About 2 to 3 s more per interrupt, and 500 to 1,000 cache tokens written.
- **Trigger** — The owner calling the interrupt slow, or the manager agent interrupting often
  enough that the restart shows in usage.

## Any signed-in user may change the hub's settings

- **What** — `PATCH /api/v1/settings` (`server/transport/http/settings.ts`) lets any signed-in user
  change the settings every agent and every user runs under: the width limit, the tool timeout, the
  nudges and the stall watchdog. The services settings routes (`server/transport/http/services.ts`)
  are the same: any signed-in user may switch a service on or off, change its allowed versions and
  the idle timeout. (Instances are not: an account starts, stops and wipes only the instances its
  projects own or attach, docs/services.md "Who sees an instance".) With no owner, a shared
  instance nothing attaches is nobody's, so a leftover database on it (a deleted project's) can only
  be cleared by attaching a project there and wiping, which another account's attachment refuses.
- **Why deferred** — Sign-in is real now (`server/transport/http/auth.ts`), but signing up is open
  and users have no roles (the owner's scope for the login work: email, password and name only), so
  there is no owner or admin to check against. The hub's own port is published on loopback, but with
  the `lan` profile on, Caddy serves it on the home network (docs/lan.md), so anyone on that network
  can sign up. Patrick took closing sign-up and roles out of the LAN work as a decision of their own;
  until he makes it, this stays open to every device on the home network. An agent's sandbox cannot
  reach either address (private addresses are outside its egress).
- **Cost later** — Anyone who signs up can raise the width limit (more agents on the owner's
  subscription at once), switch the stall watchdog off for everyone, or switch a service off (which
  the guards refuse while a project attaches it). A leftover name on a shared server stays refused
  for every account until an owner can wipe. The fix is one check in the route (an owner or admin
  role on the user) and a 403, plus an owner's wipe of an instance nothing attaches; the modules
  need no other change.
- **Trigger** — Patrick's decision on closing sign-up or adding roles, the hub reachable from beyond
  the home network, or a second person given access to the hub. (The port published beyond loopback
  fired with the LAN front door and was re-parked on that decision.)

## Reconcile runs once, at the hub's start, so two daemon states after it go unseen

- **What** — `server/modules/services/reconcile.ts` judges the rows against the daemon once, when
  the hub starts. Two cases it gets wrong because it never looks again: (1) after a start at which
  the daemon did not answer (every up row written `failed`), the daemon comes back and restarts its
  `unless-stopped` containers, which then run behind rows that read `failed`, with no idle timer, so
  nothing stops them until someone presses Start or Stop; (2) a row left `stopping` at the hub's
  start (the hub went down mid-stop) whose container is still up inside its stop grace period is
  adopted as `running`, undoing the owner's Stop until the idle timer stops it.
- **Why deferred** — Both need the hub to see the daemon change after its start: a periodic
  reconcile, or one run when the daemon's connection comes back. Neither exists, and bolting a
  second run onto the boot-only reconcile would guess at how that loop holds the per-instance lock
  against the routes and the idle timers. The second case also needs the hub to know a Stop was
  under way and finish it, which is the same loop's job.
- **Cost later** — In case 1 a container runs and holds memory under the daemon's one shared cap
  until the owner acts, while Settings shows the instance failed; in case 2 an instance the owner
  stopped runs for up to the idle timeout (30 minutes by default). The fix is that loop: a failed
  row whose container is up and healthy is adopted (its hooks run again through the one door, since
  the restart dropped what they made), and a `stopping` row is stopped, not adopted.
- **Trigger** — The first periodic reconcile or daemon-reconnect handling built in the services
  module.

## Every agent process belongs to the services socket's group

- **What** — The hub joins group 2000 (`compose.yml` `group_add`) to use the services daemon's
  socket (mode 0660, uid and gid 2000), and bubblewrap cannot shed a supplementary group, so every
  sandboxed agent process, and every editor's server (`editor/launch.ts`), runs with group 2000 too. Nothing reaches the socket today: its volume is
  mounted at `/services-sock`, which no sandbox binds.
- **Why deferred** — No path from the sandbox reaches the socket, and shedding the group needs the
  hub to reach the daemon some other way (a separate process holding the group, passing a
  descriptor), a design of its own.
- **Cost later** — The first bind of that directory, or of a volume group 2000 can write, into a
  sandbox would hand the agent the daemon, which is every project's services and their data. The
  fix is a broker process that holds the group, or a socket the hub opens before the sandbox's
  spawn drops it.
- **Trigger** — The first change that binds the socket's directory into a sandbox, or the first
  sandbox given a volume.

## The three service definitions repeat their admin connection

- **What** — `server/modules/services/definitions/postgres.ts`, `mysql.ts` and `dragonfly.ts` each
  write `withAdmin` nearly line for line, and Postgres's and MySQL's `exposedValues` differ only in
  the URL's scheme and MySQL's TLS parameter. The wall-clock deadline every copy needs is already
  one shared helper (`definition.ts adminDeadline`); each copy still sets its own lock and statement
  timeouts in its own dialect.
- **Why deferred** — Three copies read plainly, and the right shared shape (which options vary,
  which client) shows only with a fourth service to compare against.
- **Cost later** — A fix to one connection's timeouts or TLS made in one copy and missed in the
  others. The fix is a helper per client kind in `definition.ts`.
- **Trigger** — The fourth service.

## Every launch of a session-scoped project lists its server's databases

- **What** — A launch of a project with a session-scoped attachment runs the sweep of ended
  sessions' copies (`server/modules/services/runtimeEnv.ts sweepSessionDatabases`) inside the
  launch, under the project's lock: per session-scoped attachment one admin connection that lists
  every database on the server, one query
  for the project's live sessions, and a drop only when a copy is dead. Each admin connection is bounded (`definition.ts ADMIN_WORK_MS`), so it cannot hang a
  launch.
- **Why deferred** — The sweep's correctness rests on the project's lock that launches take their
  leases under (the server's list is read before the sessions); a sweep moved off the launch would
  take that same lock and only move the wait to the next launch, and nobody has measured the cost
  yet: one list of a server with tens of databases is milliseconds.
- **Cost later** — With many sessions or a slow server, every turn of that project starts later by
  the sweep's time. The fix is to sweep at most once per interval per project (a timestamp in
  process memory), or on a session's retire and move instead of on every launch.
- **Trigger** — A measured launch where the sweep takes more than 500 ms, or a project with more
  than 200 session copies on one server.

## The settings guards' refusals name every account's projects

- **What** — Switching a service off, or taking a version off its allowed list, while projects
  attach it is refused (`server/modules/services/settings.ts`, `serviceInUse`, `versionInUse`), and
  the refusal names every project that attaches it, any account's. The start hook's log line names
  a project id, in the hub's log only.
- **Why deferred** — The settings routes are open to any signed-in account today and carry no
  caller to judge by; who may change the hub's settings belongs with roles (see "Any signed-in user
  may change the hub's settings").
- **Cost later** — By switching a service off, one account learns the names of the projects
  another account attaches it to. The fix is a guard that counts other accounts' projects instead of
  naming them, once the routes pass the caller.
- **Trigger** — Roles being added, or a third account on one hub.

## A Postgres role that cannot be dropped is left NOLOGIN for good

- **What** — Removing a database drops its role (`server/modules/services/definitions/postgres.ts
dropRole`); a role that still owns something (a database its agent made under a name no attachment
  names, or any object another statement left) cannot be dropped (2BP01), and is kept `NOLOGIN` with
  no password instead. No hub path ever drops it later, and the 2BP01 catch does not check what the
  dependent object is.
- **Why deferred** — Dropping it would mean dropping or reassigning data the hub does not name, and
  the removal must not lose data it was not asked to drop. A NOLOGIN role with no password is
  inert: nobody can sign in as it.
- **Cost later** — A per-project Postgres instance collects one inert role per removed database
  whose agent made an unrelated database, plus what it owns, until the instance is wiped or its
  attachment removed (which removes the whole instance). The fix is a sweep that reassigns such a
  role's leftovers to the attachment's own role and drops it, under the instance's lock.
- **Trigger** — An owner asking where a database went, a removal leaving more than a few roles on
  one instance, or the first instance whose catalog the hub lists to the owner.

## A migrated Postgres database's scratch databases stay with the attachment's role

- **What** — When provisioning moves a database that migration 89 left on the attachment's own role
  to the database's own role (`definitions/postgres.ts serveDatabase`), it moves that one named
  database and every object in it, never the role's other databases. A scratch database the agent
  made beside it before the migration (`reports_t1`, made by the attachment's role) stays with the
  attachment's role, so removing `reports` later does not drop `reports_t1` (the drop takes the
  databases its own role owns).
- **Why deferred** — The move is limited to named databases on purpose (one transaction per named
  database, no cluster-wide REASSIGN), and a scratch database is test data that its suite makes
  again; moving databases by name pattern would reach ones the hub does not name.
- **Cost later** — A few leftover test databases on a per-project instance after removing a
  migrated database, holding disk until the instance is wiped or removed. The fix is the removal
  also dropping, by databasesToDrop's rule, the scratch databases the attachment's own role owns.
- **Trigger** — The first removal of a database that existed before migration 89 whose owner
  reports leftover scratch databases, or a per-project instance near its disk.

## A lease that expires mid-turn leaves the sandbox's routes up

- **What** — A turn's routes into the sandbox (`server/modules/claude/turnAccess.ts`,
  `sandbox/egress.ts`) stay up for the whole turn. If the turn's lease on an instance ever expires
  (the keeper takes it again at the next beat, `keeper.ts hold`) and the instance is stopped and its
  port handed to a new instance meanwhile, the route would reach that other instance until the turn
  ends.
- **Why deferred** — The lease is now beaten from the moment it is taken and taken again when found
  expired, so the window needs an event loop stalled past the lease's 90 s and an idle stop, a
  removal and a new instance on the same port inside it; a port is only handed out again after a
  removal, and a removal is refused under a lease. Defence in depth, not a reachable path today.
- **Cost later** — An agent could reach another project's instance on a reused port with the wrong
  password, which the server refuses, but the connection itself crosses projects. The fix is a lease
  expiry event that tears the turn's routes down (or the turn) when a lease could not be taken again.
- **Trigger** — Any lease-expiry event observed in a log (`had expired; taking it again`), or a
  change that hands a port out again without a removal.

## serviceInstances.projectId stays nullable until every shared row is retired

- **What** — Every instance is one project's, but `serviceInstances.projectId` stays nullable, and
  with it the generated `projectKey`, the `UNIQUE NULLS NOT DISTINCT` key and
  `serviceAttachments.instanceProjectId` (now held equal to `projectId`). A row with no project is
  a shared MySQL instance migration 96 left for reconcile to retire (`reconcile.ts retireLocked`),
  and `instances.ts viewOf` throws on one.
- **Why deferred** — The migration cannot reach the services daemon, so a shared row it deleted
  would leave its container and volume with no row naming them; the hub's start removes the
  container, the volume and the row, in that order. Until every hub has started once with its
  daemon answering, the column must accept the rows waiting to be retired.
- **Cost later** — One migration: `projectId` SET NOT NULL, drop `projectKey` and
  `instanceProjectId`, and point the attachments' instance key at (`id`, `service`, `version`,
  `projectId`); then delete `retireLocked`, the null guard in `viewOf` and the model's `| null`.
- **Trigger** — The next migration that touches `serviceInstances` or `serviceAttachments`, once
  the live hub holds no row with `projectId` NULL (`SELECT count(*) FROM "serviceInstances" WHERE
"projectId" IS NULL` is 0).

## An edit and an attach start a cold instance under the project's lock

- **What** — Adding databases to an attachment (`server/modules/services/attachmentEdit.ts
editOnServer`) and the attach's second `ensureRunning` inside `provisionAndWrite`
  (`attachments.ts`) start the instance while they hold the project's lock (and the instance's). A
  cold start takes up to 60 s plus an image pull, and every launch of that project waits for the
  same lock to take its leases.
- **Why deferred** — It is a stall, never a deadlock: the start hook takes only attachment locks,
  which nothing holds while waiting for a start (attachmentRows.ts AttachmentCtx), and a launch's
  Stop ends its wait for the lock at once. Moving the starts out from under the lock means
  re-planning each operation after the start, as the attach's first start already does, which is a
  restructuring of two paths with no observed stall to measure it against.
- **Cost later** — An owner who edits while the instance is stopped holds that project's turns for
  up to a minute (longer with a pull), each showing as starting.
- **Trigger** — The first observed stall of a launch behind one of these, or the next restructuring
  of the locks in `attachments.ts` or `attachmentEdit.ts`.

## A failed attach can remove the instance a second attach of the same version has just found

- **What** — An attach finds or makes its instance (`attachments.ts attachWith`, `findOrCreate`) and
  only then takes its lease (`holdLeases`). In that gap, a second attach of the same project and
  version that failed runs `removeUnused`, which sees no attachment and no lease and removes the
  instance; the first attach then fails with "No service instance N".
- **Why deferred** — Nothing leaks and nothing is lost: the first attach fails cleanly and a retry
  makes the instance again. It needs the same project to attach the same version twice at once, one
  failing, inside a gap of one database round trip; the dialog sends one. Closing it means taking
  the lease inside `findOrCreate`'s transaction or having `removeUnused` take the instance's lock
  before the count, which changes `removeUnused`'s contract.
- **Cost later** — A rare spurious attach failure the owner retries.
- **Trigger** — The next change to `removeUnused`'s behaviour or to how an attach takes its lease.

## Migration 76's EXCLUSIVE lock on projects has no test

- **What** — Migration 76 (`server/database/migrations/76-service-attachments.ts`) takes `LOCK TABLE
"projects" IN EXCLUSIVE MODE` so its up and down cannot deadlock with a project's delete. Nothing
  tests the mode: a weaker lock would pass the chain test and the rehearsal.
- **Why deferred** — Showing the deadlock needs two connections racing the migration against a
  delete, with timing a 1 s test cannot hold reliably, for a lock the code review read correct and
  that only matters while the migration runs.
- **Cost later** — A later edit that weakens the mode reopens a deadlock between a deploy's
  migration and an owner's project delete, seen as a failed deploy.
- **Trigger** — The next edit of that lock statement or of migration 76's header about it.

## A plain Stop followed quickly by an interrupt can bring back the stopped turn's first message

- **What** — A plain Stop cancels the turn, and the turn's own clean-up then drops its leftovers
  and their senders (`server/modules/sessions/turns.ts`, about lines 376 to 380). An interrupt that
  arrives after that Stop but before the stopped turn has ended calls `stopTurn` on it, which marks
  the leftovers as the interrupt's, so `sessions/startInterrupted.ts` starts the next turn with the
  first message the owner meant to stop.
- **Why deferred** — The window runs from the Stop to the turn's end, which for a turn waiting on
  its services is at once (the wait ends on the abort), the same narrow window every ordinary turn's
  Stop and interrupt share today; closing it means making a plain Stop and an interrupt one ordered
  decision in `stopTurn`, a change to the turn loop with no observed case.
- **Cost later** — Rarely, a message the owner stopped runs anyway in the next turn.
- **Trigger** — The next change to `stopTurn` or to how an interrupt reads a stopped turn.

## A turn stopped before its agent starts still counts as an interruption in reports

- **What** — `server/modules/sessions/reports.ts cutShort` (about line 106) counts every interrupted,
  cancelled run, including one stopped while it waited for its services, which the model never saw
  and which cut nothing short.
- **Why deferred** — It changes a count in a report, not what any agent receives, and the run's own
  record already says it was stopped before the spawn; the right rule (a run with `unopened`) needs
  the field the report reads to carry it.
- **Cost later** — A report that overstates how often the owner cut an agent short.
- **Trigger** — The next change to `reports.ts` or to what a run records about its end.

## Retry work a Stop abandons runs without a lease

- **What** — A launch's Stop ends its wait at once (`server/modules/services/runtimeEnv.ts`, the
  `refuseBroken` retry at about line 301 and `provisionSession` at about line 323) and releases its
  leases, but the provisioning it was waiting on goes on, under its admin deadline, with no lease
  on the instance: the idle timer could stop the instance under its statements. `services_start`'s
  retry of a broken attachment (`projectTools.ts`, the same `refuseBroken`) is a second case: a
  Stop, or the tool's wait running out, leaves it running after the turn's lease is released.
- **Why deferred** — The work ends within its 30 s admin deadline and is idempotent: a stop under it
  fails it, and the next launch tries again. Keeping a lease until abandoned work settles means
  handing the lease to the work rather than the launch, with no spurious failure observed.
- **Cost later** — A broken attachment's retry or a session copy failing once, spuriously, when an
  idle stop lands in that window.
- **Trigger** — Any observed provisioning failure whose cause is an instance stopping under it.

## execute.ts is exactly at the 750-line limit

- **What** — `server/modules/claude/execute.ts` is 750 lines, the lint's `max-lines` limit, so any
  added line fails the lint.
- **Why deferred** — Nothing in this round needed a line there; splitting a module of the turn loop
  is a refactor with its own review, not a services fix.
- **Cost later** — The next edit of the turn loop starts with a split under time pressure.
- **Trigger** — The next edit of `execute.ts`.

## A log well's caption and its Copy collide at 320 px, and its lines are larger than the boards'

- **What** — `client/src/components/ui/CodeBlock.tsx` sets the caption ("Last lines from the
  container") absolutely at the top left and Copy at the top right; at 320 px (400% zoom) the two
  overlap on Settings › Services' failed instance and the attach dialog's failed-start foot. Its
  lines are `text-label` (12.5 px) where the Services boards draw the log well at 12 px, and a
  container line the server indents (Postgres's `DETAIL:` continuation) keeps its leading spaces
  under `whitespace-pre-wrap`, so on a phone it wraps with a ragged gap.
- **Why deferred** — The atom is the transcript's code block too; moving its header into flow, its
  size, or how it keeps whitespace changes every code block the chat renders, which the Services
  boards do not draw, and a code block must keep a program's indentation.
- **Cost later** — At 400% zoom the caption's last words sit under Copy; the lines themselves read.
  A failed instance's well reads half a point larger than the board, and an indented line wraps
  unevenly on a phone. The fix is a log-well look of the atom (`look="log"`: 12 px, continuation
  lines' indent folded) beside the transcript's.
- **Trigger** — The next change to CodeBlock, an accessibility pass on the transcript, or a second
  surface that shows container or process logs.

## The danger-solid button's text and the crit text colour miss 4.5:1

- **What** — Measured on the dialog and panel surfaces: `Button variant="danger-solid"` text
  (`text-on-crit` on `bg-crit`) is 3.37:1, and `text-crit` as text on the page background is
  4.23:1; both are app-wide tokens (`client/src/styles/index.css`), and normal text needs 4.5:1.
  The Services round stopped using them where it could (its destructive confirms are the outlined
  `danger` button, as the boards draw Wipe and the Secrets delete; the header's failed count is the
  prose colour with a red mark) and left the tokens as they are.
- **Why deferred** — Changing a colour token changes every refusal line, error and red confirm in
  the app, which is a design call for the owner and a sweep across every screen, not a side effect
  of the Services interface.
- **Cost later** — Every red line of text (field errors, refusals, the failed lines) and any
  `danger-solid` button elsewhere stay below 4.5:1 for a low-vision owner, and each new screen
  copies them.
- **Trigger** — The next change to the crit tokens in `styles/index.css`, the next screen that
  reaches for `danger-solid`, an accessibility pass over any page, or the owner approving a darker
  or lighter crit.

## Remove is an amber two-step and Wipe a red modal: which weight a destructive confirm gets

- **What** — Removing an attachment (it deletes its databases, and on Postgres and Dragonfly the
  project's whole instance) confirms inline in the edit dialog's
  foot with an amber warning and a second button; wiping an instance's data confirms in a red modal
  of its own. Both delete data that cannot come back, and they look unlike each other.
- **Why deferred** — The boards draw them this way, and which weight each deserves is the owner's
  call, not a defect: both name what goes and need a second press.
- **Cost later** — An owner who has learned that red means data goes may read the amber Remove as
  milder than it is.
- **Trigger** — The owner ruling on the two weights, or a third destructive confirm in Services.

## The phone top nav clips Library

- **What** — At about 400 px wide the app shell's top nav (`client/src/app/AppShell.tsx`) cuts off
  the Library entry.
- **Why deferred** — It is the app shell's, outside the Services interface, and found while
  rendering the Services boards.
- **Cost later** — On a phone, the Library link is partly hidden.
- **Trigger** — The next change to the app shell.

## The real DROP loop, MySQL's REVOKE and the record's revert run only in the smoke script

- **What** — The statements that drop a project's databases and revoke its grants on a real server
  (`definitions/postgres.ts` and `mysql.ts` `dropDatabases`, `revert`, and MySQL's `provision`
  revoking a sibling user's grants) are proven only by `scripts/services-smoke.ts` with
  `services-smoke-remove.ts` and `services-smoke-failures.ts`, against a real `services-host`, and
  so is the admin variables' reach (a read-only login made as `DB_ADMIN_USER`). The suite reads
  Postgres's choices from the real catalog (`postgresChoicesForTests`) and runs the flows against
  `server/test/fakeServiceServers.ts`; nothing in any lane runs the smoke.
- **Why deferred** — The smoke needs the rootless services daemon and real MySQL and Postgres
  images, which no hook or CI lane can start today; a Postgres DROP DATABASE also waits for a
  checkpoint, longer than the suite's 1 s limit.
- **Cost later** — A change to one of those statements (a quoting slip, a REVOKE on the wrong
  pattern, an ordering change in the orphan's revoke) passes the gate and is caught only when
  someone runs the smoke by hand, or by a project losing a grant or a database.
- **Trigger** — The first CI lane that can run the services daemon, or the first regression that
  only the smoke would have caught.

## On Postgres, a removed name's session copy can outlive it when the attachment keeps a name that extends it

- **What** — Postgres lets one attachment hold `shop` and `shop_s<12 hex>` (a name that extends
  another is refused only on MySQL). Removing `shop` then keeps `shop_s<12 hex>`, since
  the drop gives each database to its most specific owner among the names
  (`definition.ts databasesToDrop`), and a session copy of the removed `shop` that shares that name
  is kept as the other database; nothing later sweeps it, since the attachment owns the name.
- **Why deferred** — It needs an owner to name a database exactly as a session copy of another of
  the same attachment's names, which the dialog never suggests, and the kept database is the one the
  attachment names; nothing is lost or reached across projects.
- **Cost later** — A dead copy that sits under a kept name and holds a removed session's data. The
  fix is refusing a database name of the form `<other>_s<12 hex>` beside `<other>` at attach and
  edit (`attachmentPlan.ts databaseRefusals`).
- **Trigger** — Any report of an unswept copy, or the next change to the session suffix.

## An acceptance check gets no services, and a consultant gets them read-write

- **What** — Two launches with a project's environment that differ from a session's turn
  (`server/modules/claude/turnAccess.ts turnServices`, the one caller of `projectRuntimeEnv` for the
  sandbox). (1) An acceptance check (`server/modules/checks/run.ts`) runs with no network and an
  environment of PATH, HOME and LANG, so a check whose command runs a test suite against the
  project's database fails to connect. (2) A consultant's session (`sessions/runOptions.ts`,
  `readOnlyProject`) mounts the project read-only but gets the project's services like any session
  of it, with the project's own database user, which can write.
- **Why deferred** — (1) A check is a proof of the tree alone by design; giving it services means
  a lease and routes per check run and a decision on which database it may touch (the project's, or
  a scratch copy), which no plan has made. (2) Each project has one user per instance; a read-only
  grant is a second user per project and instance, with its own provisioning, which nothing asks
  for yet, and a consultant already gets the project's typed secrets the same way.
- **Cost later** — (1) A card whose acceptance check needs the database cannot be checked by the
  hub; the fix is a `services` route set on the check's sandbox from a `projectRuntimeEnv` of its
  own, with a session-scoped copy so a check never writes the project's data. (2) A consultant's
  command can change the project's dev data; the fix is a read-only user per attachment, provisioned
  beside the project's, and `turnServices` choosing it for a read-only launch.
- **Trigger** — (1) The first acceptance check written to run a suite that needs the project's
  database; (2) a consultant changing a project's data, or a read-only grant built for any other
  reason.

## The top bar scrolls sideways on a phone

- **What** — At 390 px the top bar (`client/src/app/TopBar.tsx`) keeps its full tab row, clips at
  Library and scrolls sideways, so Org and Settings sit off-screen and the active tab is not
  visible. The settings mockup (`docs/mockups/settings-phone.html`) shows the bar collapsed to a
  title and a menu button.
- **Why deferred** — The bar is the app shell, shared by every page and designed once for all of
  them; collapsing it into a menu is its own design with its own mockup, and the settings page
  neither causes nor depends on it. Every tab stays reachable by scrolling the bar.
- **Cost later** — One shell component and its tests, plus a mockup the owner approves first. Each
  new tab makes the clipped part longer.
- **Trigger** — The next tab added to the bar, or the owner using the hub from a phone for real.

## A job keeps its agents' memory until the work is done

- **What** — A session already keeps its full memory and resumes by id. Missing: a job (the tree
  under a root session, linked by the parent session column the dispatch build adds); a close
  tool, and a kill tool, that mark the tree finished and make the hub refuse further messages to
  its sessions so new agents are dispatched; a debrief, the agent's closing reply as a short
  checklist of items done and items not done, which is the same text the dispatcher is woken with,
  the handoff given to a fresh agent dispatched into the same job, and the close summary.
  Out-of-scope and non-blocker findings go to the separate parking system (the entry "Agents file
  out-of-scope findings in a parking system, not the debrief"). The hub defines no completion
  criteria: review agents decide, using the tools and hooks, so another owner's idea of done
  changes nothing in the hub. Built already: the two soft nudges (run time and context size) and
  the stall watchdog (`server/modules/claude/runWatch.ts`, global settings in
  `server/modules/settings/`); the nudges ask for the same checklist the debrief is to be. The
  only hard stops are the dispatcher killing an agent, an interrupt, and the stall watchdog.
- **Why deferred** — Completion belongs to the org and hooks work, which is not designed; the
  dispatch build's parent link and its continue-or-fresh guidance carry the seam, so none of this
  needs a rewrite.
- **Cost later** — Additive: a nullable closed marker on sessions and two tools. Until then nothing
  ends a session: idle ones cost database rows, and resuming an old one
  after its cache expired rewrites its whole context at full price.
- **Trigger** — The org chart or hooks work, or a dispatcher reusing a finished agent in real use.

## Plan tools read the run times to size phases

- **What** — No second timer: the run time nudge above is the only one. When agents regularly
  hit it on one plan phase, that says the nudge is too short or the phase is too big, and the plan
  and plan-execution tools will read the stored run times and usage to say so.
- **Why deferred** — A phase is a plan concept and the hub has no plans.
- **Cost later** — None to the hub: the run times and usage are stored already.
- **Trigger** — Building the planning and plan-execution tools.

## The breakdown shows what one hub text costs, not how often a session received it

- **What** — The context breakdown lists the hub's per-use texts (`perUse`: the interrupt note,
  for an agent with the dispatch tool the fixed text of a wake-up, and the run and context nudges
  while their settings are on) with what one use adds. How many times a session received each is
  not shown: the breakdown is built per agent, on the agent's
  GET, and no view of one session's context exists. The wake-up's report (the child's closing reply,
  the hub's figures and, above the context nudge setting, the hub's note on the child's context,
  `contextNoteText` in `claude/tools/contract.ts`) varies per use and is not counted, only said to
  come on top. The context nudge is sent once per session (`sessions.contextNudgedAt`), so its count
  per session is 0 or 1.
- **Why deferred** — Per-session counts need a session view of the breakdown, a different read than
  the per-agent one, and a record of which messages carried a note or a wake-up; the transcript can
  tell them apart (`interrupted`, `fromHub`; a nudge is `fromHub` too, told from a wake-up by its
  fixed text), so the data is already stored.
- **Cost later** — The owner cannot see how much of one session's context went to hub texts; with
  frequent wake-ups a manager's context grows by their reports unseen in any total. Fix: count the
  `interrupted` and `fromHub` entries of the session's transcript and multiply by the per-use cost,
  plus the reports' own measured lengths. A nudge sent into a run that ended before its next tool
  boundary was never delivered and costs nothing; only the transcript's entries count.
- **Trigger** — A session view of the context breakdown being built, or a manager session whose
  context the owner cannot account for.

## A dispatched agent's pending report is held in process memory until it is handed back

- **What** — Each run's outcome and closing reply are stored (`runs`, migration 34,
  `sessions/runLog.ts`), and the hub closes every run a restart cut off as failed before it answers.
  Still kept only in the hub process (`sessions/reports.ts`): who is waiting on a session, which
  dispatcher a session reports to, and the report not yet handed over. A hub restart drops them: a
  child that was working dies with the process, its run now reads failed, kind restart, with "The
  hub restarted while this run was going.", and its dispatcher is never told. A wake-up whose dispatcher session
  can no longer run (its agent or project deleted or detached since) is logged and dropped.
- **Why deferred** — The dispatcher is cut off by the same restart, so telling it needs a
  recovery pass that wakes each dispatcher with its children's stored outcomes and replies, and a
  record of who reports to whom; for one owner who restarts the hub by hand, the sessions list and
  the tree route already show the failed runs.
- **Cost later** — After a restart mid-job a manager is never told that a child died. Fix: persist
  the dispatcher link with each dispatched run, and at start wake each dispatcher with the stored
  outcome and reply of the runs the restart closed.
- **Trigger** — Any deploy that restarts the hub while agents work (an automatic restart, a crash
  loop), or the job and close tools (the entry above) being built, which need the record anyway.

## A dispatched agent's spend counts toward no budget of its dispatcher's

- **What** — `GET /api/v1/sessions/:id/tree` returns each session's own cost and its subtree's
  total, so a view can show what a manager spent through its agents. Everywhere else a session's
  usage rows and `cost` events are its own: no budget or quota reads a subtree total, and a
  dispatcher learns what a child spent only from the report's token figures.
- **Why deferred** — No budget or quota exists to enforce one.
- **Cost later** — A budget enforced per session would not see what a manager spends through its
  agents. Fix: enforce it on the subtree total the tree route already sums.
- **Trigger** — A budget or quota feature, or the job tools above.

## Stopping an agent while its message is still being handed over does not stop that run

- **What** — `stop_agent` cancels the session's running turn, exactly as the user's own cancel
  does. A message that is still being handed over when the stop arrives (its relevance pick
  running, about 2 s) is not cancelled: it starts its run after the stop, and stop_agent answers
  "not running". The same gap exists for the user's cancel.
- **Why deferred** — It needs a pending hand-over to be cancellable, which touches the session
  order queue every message goes through; the window is the pick's few seconds and only opens
  when the stop comes right after a dispatch.
- **Cost later** — A dispatcher that stops an agent it has only just dispatched may see it run
  anyway, and has to stop it again.
- **Trigger** — A stop seen to miss its run in real use, or the "Stop and send" UI control (the
  user's cancel then needs the same fix).

## A tool call has no hub timeout and no way for an agent to check on it

- **What** — No hub setting bounds a single tool call; the CLI's own Bash timeout applies (2 minutes
  unless the agent asks for more, 10 at most). A candidate is a global `toolTimeoutSeconds` passed
  to the agent process as the CLI's Bash timeout variables, `BASH_DEFAULT_TIMEOUT_MS` and
  `BASH_MAX_TIMEOUT_MS` (both read by the installed CLI, SDK 0.3.312; the process environment is
  the allowlist `cliEnv` in `server/modules/claude/settings.ts`, which bubblewrap passes through).
  No monitor exists either for an agent to check in on a tool call that is still running; one, the
  other or both are options to discuss. The longer idea: every tool call runs in the background and
  the agent waits on it, with the hub keeping the run alive; the dispatch spike saw that background
  work dies when its run ends, so this is a run-loop redesign, not a setting.
- **Why deferred** — Patrick wants to choose between the options first, and background-by-default
  changes how every agent works.
- **Cost later** — The setting and a status tool are additive; background-by-default is a
  redesign.
- **Trigger** — A run bound by a very long or hung tool call (a stalling test suite), or the first
  multi-hour job that runs long tests.

## Agents file out-of-scope findings in a parking system, not the debrief

- **What** — A parking store, like the repo's parked ledger, where agents file out-of-scope and
  non-blocker findings. They stay out of the done/not-done debrief checklist (the checklist the
  nudges ask for, `server/modules/sessions/hubMessage.ts`) so nothing is reported twice, unless a
  finding should be on it.
- **Why deferred** — Its own feature; design not started.
- **Cost later** — A store and a tool, additive.
- **Trigger** — The job close and handoff build, or the first agent run whose closing reply carries
  out-of-scope findings.

## The Library's Tools tab shows no token cost per tool

- **What** — The agent editor's Tools tab lists tools grouped built-in or custom and by category,
  with group checkboxes, but no tool, group or attached-tools summary shows what it adds to the
  agent's context. The tool catalog response carries no cost field.
- **Why deferred** — Patrick's call, to keep the first Library deliverable to the editors, roles and
  bulk edit. Per-tool costs come from the context breakdown (`contextBreakdown.ts`), whose tool
  counts overstate a real request (see "What the CLI adds to a request, and tool counts that
  overstate it"), so a per-tool number needs that settled first.
- **Cost later** — Attaching tools is done blind to their context cost, the one thing the rest of
  the attach lists show. The fix is a cost field on the catalog response, the group and summary
  totals in the Tools tab, and the bulk-save preview's token deltas counting tools.
- **Trigger** — The next piece of work after the first Library deliverable lands; Patrick asked for
  it to be picked up immediately.

## The hub page still needs atoms

- **What** — The Sessions page's atoms are built (message bubbles, queued message, event rows,
  dispatch cards, the agent tree, the approval box, the composer, code blocks, chart legends), and
  so are the Inbox's (kind tag, diff rows, line note, changed-fields table, tool chips; see the
  client README). The Hub page (draft-4's other page) still needs stat tiles (`.stats`) and limit
  bars with a projection (`.pbar .proj`, `.lim`).
- **Why deferred** — Neither appears on the Library, Sessions or Inbox page, and an atom built before
  the page that first uses it gets shaped by guesses instead of that page's needs.
- **Cost later** — A page built without them hand-rolls each one, and the next page rolls its own
  differently. That is the drift the atom set exists to stop. The fix is to build them as shared
  atoms on /dev/ui, ported from the draft-4 classes named above, before any screen of that page.
- **Trigger** — Work starting on the Hub page: the atoms come first, as that work's opening step.

## A zombie bwrap process is left behind by each agent turn

- **What** — In the first end-to-end run (a throwaway stack) every agent turn left one defunct
  `bwrap` process, adopted by the container's main process: three turns left three of them, and
  six turns left six. The container's main process is `bun start` (not an init) and compose.yml
  has no `init: true`;
  the likely cause is orphans nobody reaps, which `init: true` would fix. Not confirmed: a count in
  the owner's hub container right after a restart read zero, and nothing was run in it since.
- **Why deferred** — The diagnosis is a guess until a count after real turns shows the same
  growth; changing the container's init on a guess is a fix for something not yet seen there.
- **Cost later** — One process-table entry per turn, never freed until the container restarts;
  harmless for days, a process-limit failure only after a very large number of turns. The fix is
  one line plus a container recreate.
- **Trigger** — The next count of defunct processes in `dev-server-1` after a few agent runs
  (`/proc/*/stat` state Z) showing any, or a spawn failure from the process limit.

## The UI warns when a run's cache miss was not expected

- **What** — The warning in the UI. Everything under it is built: every API request of a session's
  main conversation is recorded with its own token counts (`sessionRequests`, migration 33,
  `server/modules/claude/requestLog.ts`), the detector stores on each request how many cached
  tokens it missed, why a miss was expected (first request, model change, cache past its time to
  live, new CLI version, compaction) and an alarm flag (`server/modules/claude/cacheMiss.ts`), and a
  run with an unexplained miss above the `cacheMissTokens` setting sends one `turnNotice` of kind
  `cacheMiss`. `GET /api/v1/sessions/:id/requests` returns the rows. What remains is a UI that shows
  the notice next to the run and the per-request numbers. The Sessions page shows the notice in the
  stream while the session is open, and it is gone after a reload (the words-only entry above); the
  per-request numbers are not shown anywhere.
- **Why deferred** — The page shows the notice only because the socket sends it; the numbers need
  a view over `GET /sessions/:id/requests` that nobody has designed. The Usage page was built
  without it: it shows rollups per agent, chat, task and plan, never one session's requests, and
  its approved design (`docs/mockups/usage.html`) has no per-request view to put the warning in.
- **Cost later** — A miss seen after a reload is seen only in the server log and the rows, and a
  miss on a very large conversation (500,000 tokens) costs about 1.9 times that many base-input
  tokens with nobody looking.
- **Trigger** — A screen that shows one session's per-request usage.

## A hub tool's description edit may not reach a resumed session

- **What** — The CLI replays the system prompt and the tool definitions it stored when a session
  started (checked on a live session for the system prompt: `git log --grep='frozen at its first
turn'`). Edits to a definition, ALWAYS rules and runbook lines now reach a running session as a
  note with its next message (`git log --grep='live library'`), but a hub tool's own description is
  not part of that note. Whether the CLI replays an MCP tool's description, as it replays the system
  prompt, is not known: the spike showed the tool list updating (a built-in tool added to an agent
  was usable on the next turn), not a description changing. If it does replay it, an edit to a hub
  tool's description, or the wait cap written into it, reaches only sessions started after it, and
  the hub enforces the new cap while the model reads the old one.
- **Why deferred** — Not verified, and the wait cap's text can be made number-free without knowing:
  the description can say the hub's limit without a figure, so the text cannot go out of date.
- **Cost later** — A session started before a description edit may call a tool by its old
  description, or wait the old cap and be refused at the new one. The check is one live run: edit a
  hub tool's description between two turns of one session and ask the agent to quote it.
- **Trigger** — The next edit to a hub tool's description or a limit written into one
  (`server/modules/claude/tools/`), or the first report of an agent using a tool by its old text.

## A cleared tool result saved to a file may point at a deleted path

- **What** — Read in the CLI's code, not run: when the CLI clears old tool results after an idle
  stretch, it may save them to a file and tell the agent the path to read them back. A hub agent's
  HOME and /tmp are per launch and deleted when the process exits (`server/modules/claude/confine.ts`),
  so on the next launch (every resume is one) that path no longer exists.
- **Why deferred** — Unverified; the clearing was not triggered in the cache spike (it needs a long
  idle gap), and whether the CLI writes such a file in this mode is not known.
- **Cost later** — An agent that tries to read back an old result gets a missing file and may redo
  work or give a wrong answer. A fix keeps those files somewhere that lives as long as the session.
- **Trigger** — A run that shows a cleared tool result with a file path, or the first long-lived
  session test (see "What the cache spike did not exercise").

## The API's own cache diagnostics came back empty

- **What** — The API response's `diagnostics` field and the CLI's `cache-diagnosis-2026-04-07`
  beta, tried through the recording proxy in the cache spike, returned null on every request, so
  the hub's detector works from the token counts alone and cannot name the block that changed.
- **Why deferred** — The counts were enough to find and fix the reorder cause, and the detector's
  reasons cover every miss the spike produced.
- **Cost later** — A miss with no known reason needs a proxy run to trace by hand
  (`spike-analyze.py` compared the prompt blocks of consecutive requests).
- **Trigger** — An alarm the detector raises that none of its expected reasons explains and the
  owner wants traced, or the field starting to carry data.

## What the cache spike did not exercise

- **What** — Prompt-cache behaviour the spike did not run, so the detector's handling of it is
  reasoning, not measurement: a gap past the 1-hour time to live; the CLI's clearing of old tool
  results after about 65 idle minutes; an auto-compaction, and what it costs; the date changing at
  midnight (the date is frozen at session start in the cached prefix); images and very large
  messages; and the stall-kill path (a run killed with no result).
- **Why deferred** — Each needs a long-lived session or a contrived run; none has happened in use.
- **Cost later** — A miss from one of these could be flagged as unexpected (a false alarm the owner
  chases) or excused when it should not be. A run of the kept spike harness answers each.
- **Trigger** — The first long-lived session, or a real miss the detector flags that one of these
  could explain.

## A transitive delegate line, so a seat can reach everything below it

- **What** — The org chart's delegate line reaches only the seat it is drawn to (direct reach, a
  chain of command: the chief of staff dispatches the tech lead, and the lead dispatches the
  workers). A second line type would let a seat reach every seat below its target, skipping the
  levels between. The two contradict each other, so the editor allows only one at a time between
  the same pair of seats, and refuses a direct line to a seat already covered by a transitive one
  above it. The owner picks per line when building the chart.
- **Why deferred** — A good feature that nothing needs yet, and a direct line is the safer default:
  the lead sees all of its workers' work and each agent's injected context describes only its own
  direct lines, the chain of command above it and that chain's consult partners, never the seats
  below its targets.
- **Cost later** — Additive: one more line type, a reach check that walks the delegate lines below
  the target, and the context text for it; nothing built now has to change. The editor's one
  handle-to-kind mapping (`useLineDraw.ts` `pressHandle`: bottom handle delegate, side handle
  consult) gives way to a kind picker on release, with its mockup approved first (a third kind
  cannot fit on two handles).
- **Trigger** — The owner wanting a seat to dispatch past an intermediate level, or a chart where a
  consult line is being used to skip a level.

## Bulk role preview loads every agent on each tick

- **What** — `planBulk` in `server/modules/library/bulkItemRoles.ts` loads and resolves all of the
  user's agents on every preview request, which the client re-asks on each staged tick. The agent
  precedent (`bulkAgents.ts`) loads only the selected agents.
- **Why deferred** — A rule's reach is every agent that has the role, so the agents that matter are
  not known until the item and roles are; narrowing the query to agents holding one of the changed
  roles is a separate query shape to build and test, with no measured slowness yet.
- **Cost later** — Preview latency grows with the agent count, and each tick pays it. Fix is to load
  only agents holding a role in `roles.add` or `roles.remove`.
- **Trigger** — The agent count passes about 200, or the review dialog or side panel is seen waiting
  on the preview.

## Bulk role save reads agents in its transaction without locking them

- **What** — `bulkItemRoles.ts` reads the agents inside the save's transaction to decide which
  agents to push, but does not lock them, so a concurrent agent role edit between the read and the
  commit can leave an affected agent out of the `rowUpdated` pushes. The item writes are unaffected
  (the items are locked in id order).
- **Why deferred** — The push is a freshness aid, not the source of truth: the client reloads over
  GET on page load and after every reconnect (`.claude/rules/transport-and-state.md`). Locking every
  agent of a user for a bulk save would serialise unrelated agent edits behind it.
- **Cost later** — An open client can show a stale agent prompt total until its next reload.
- **Trigger** — A stale agent prompt reported after a bulk role save.

## The rules and runbooks bulk code is copied twice

- **What** — The rule and runbook `KindOps` objects in `bulkItemRoles.ts` are line-for-line copies
  differing in model and link table, and `movedText` in `bulk/ReviewDialog.tsx` repeats the token
  wording of `deltaText` in the same file.
- **Why deferred** — The two kinds' models and typings differ enough that a generic factory needs
  a typed table adapter; doing it blind alongside the feature risked an unproven abstraction.
- **Cost later** — A fix to one copy is easy to miss in the other; the wording can drift between the
  agent and item reviews.
- **Trigger** — The next edit to either `KindOps` object or to `movedText` or `deltaText`.

## Loose ends in the consult session's context and wording

- **What** — Four small gaps left by the consult tool. A consult session's context breakdown still
  lists a `hubTools` item though the consultant gets none. An agent that has `consult_agent` but
  not `dispatch_agent` gets wake-ups, but its breakdown has no wake-up item. The cap refusals and the
  wake-up text say "dispatch" even when the session is a consultant. What the SDK does when the
  consult hook times out (set to 5 s) was not checked; the read-only mount still stops any write,
  and the hook denies WebFetch and WebSearch while it runs.
- **Why deferred** — None of them changes what a consultant can do; they are wording and breakdown
  accuracy, and the owner asked for no scope beyond the consult tool.
- **Cost later** — A breakdown that overstates a consultant's tools by one item, and refusals that
  read slightly wrong. The hook timeout is the only one that could matter: a hook that never
  answers might let a WebFetch through, though no write.
- **Trigger** — The breakdown or the wake-up text being edited next, or a consultant that is given
  WebFetch or WebSearch on its definition.

## Anything the hub injects shows on the agent's settings as locked, with the reason

- **What** — The line-granted hub tools entry above is one case of a rule for the whole screen:
  anything the hub puts into an agent by itself, and the owner cannot edit on the agent, is shown
  there, never hidden. That covers every future tool that works the way hub tools now do (granted
  by something other than the agent's own tool list), and the hub's hard-coded text: the platform
  prompt and the line-context blocks (who it may dispatch, consult or ask). Each shows as present
  (checked, or listed) but disabled, with a tooltip saying where it comes from and where to change
  it (for example "Injected automatically from the org lines drawn to and from this agent"). The
  owner never has to guess whether an agent has a tool or an instruction, or why he cannot untick
  it. The context breakdown already counts these with their tokens; the settings screen is where
  they have to be visible too. Project rules and runbooks follow it: the agent's Rules and Runbooks
  tabs list each attached project's own items in a locked "In <project>" group
  (`library/agent/RoleItemsTab.tsx`).
- **Why deferred** — The UI is another session's, and each new injected thing is only known when it
  is built; the rule is recorded now so every one of them lands on the screen the same way.
- **Cost later** — An injected tool or text the settings screen does not show is an agent
  behaviour the owner cannot see or explain, and each one added without the pattern is a rework of
  the screen.
- **Trigger** — The library UI's agent settings screen being designed or built, and again whenever
  a new hub tool, hub-written text block or other injected item is added.

## Loose ends from the ask and answer tools

- **What** — Two small gaps. A manager's wait that is cut off after a question woke it counts the
  question as heard, so no hub message follows and it is seen again only on the manager's next wait
  or `agent_status`. The question message is missing from the context breakdown's per-use list.
- **Why deferred** — None changes what an agent can do on a normal run, and the owner asked for no
  scope beyond the ask and answer tools and the report-routing fix.
- **Cost later** — A swallowed question looks like a manager that ignored a worker.
- **Trigger** — The wait or the breakdown's per-use list being edited next.

## Loose ends from granting hub tools by org lines

- **What** — Three gaps. A seat with only a consult line is granted `consult_agent` and nothing
  else, so it cannot call `agent_status` or `stop_agent` on a consultant it started (the owner can
  still stop it from the tree, and the stall watchdog still ends a frozen run). The context
  breakdown's "report of a dispatched agent" item shows only when `dispatch_agent` is granted, so a
  consult-only seat, which also receives answers as hub messages, has that cost understated.
  Sessions started before migration 36 with hub tools ticked on their definition have no stored
  line blocks, so migration 38 gave them no hub tools when resumed.
- **Why deferred** — A read-only consultant that runs long does no harm and the owner can stop it;
  the understated cost is a breakdown detail; the old sessions are a handful of dev test sessions.
- **Cost later** — A chart where consultants are used heavily needs `agent_status` and
  `stop_agent` in the consult grant (two names in `toolsGrantedByLines`, `shared/utils/orgChart.ts`,
  which `grantedHubTools` and the Inbox's account of an org change both read) plus a line in the
  consult block's text.
- **Trigger** — A consultant that runs away or a seat that needs to stop one, or the consult block
  being edited next.

## A paused session's held messages live in process memory

- **What** — While a session is paused (`sessions/pause.ts`), what is sent to it (the owner's
  messages, a dispatcher's, the reports of agents it dispatched, questions asked of it, the hub's
  nudges) is held in the hub process (`sessions/turns.ts`, `holding`). The pause itself is stored
  (`sessions.paused`, migration 43) and restored at start, so a restart keeps the session paused
  but drops everything it held: the owner's messages, already acked with `sent`, never arrive, and
  a report that waited for a paused dispatcher never reaches it.
- **Why deferred** — Patrick scoped pause to a stored flag with the held messages in memory, like
  every queued message today (a running turn's queued sends die with the process too). Keeping them
  needs a table of held messages and a restart path that rebuilds each session's turn starter.
- **Cost later** — A `heldMessages` table (session, position, id, blocks, carried ids, sender)
  written on hold and deleted on release, and a restart path that builds the starter from the
  session row the way `continueSession` does (`sessions/dispatch.ts`); the report recovery in "A
  dispatched agent's pending report is held in process memory" needs the same kind of record.
- **Trigger** — A restart while a session is paused losing a message someone noticed, or the report
  recovery above being built.

## A dispatcher is not told that an agent it waits on is paused

- **What** — `wait_for_agents` lists a paused child whose run has ended as "idle; its last result
  already reached you", whether or not messages are held for it; only `agent_status` says it is
  paused. A dispatcher that pauses a child, sends it more work and then waits gets nothing back and
  nothing saying why, and one that waits again in a loop spends a call per round. A wait does not
  hang until the hub tool cap in general: a paused child is not busy (`sessions/turns.ts`
  `isBusy`), so the wait answers at once. It does wait out the cap in one case: a wait that starts
  while a message is still being handed to the paused child (its relevance pick running) waits for
  a report, and the hand-over ends in a hold that produces none. The guard in place is one sentence
  each in the descriptions of `pause_agent` and `wait_for_agents`.
- **Why deferred** — Telling the dispatcher needs a new wait entry state (paused, with how many
  messages are held) in the tool contract (`claude/tools/contract.ts` `WaitEntry`) and its text,
  outside the scope Patrick set for pause.
- **Cost later** — A `paused` entry in `createWait` (`sessions/hubOps.ts`), read from `isPaused` and
  `heldCount`, with a settle that ends in a hold answering the waiter instead of leaving it, its
  line in `waitForAgents.ts`, and a row in the existing results test.
- **Trigger** — A dispatcher seen waiting on, or waiting again on, a child it paused; or the next
  change to `wait_for_agents`.

## Loose ends from pushing a session's state over the websocket

- **What** — `createAsk` (`sessions/hubOps.ts`) opens a question and withdraws it with no
  `finally`, so an exception between the two leaves the question open: the session's `asking`
  field then stays true and `wait_for_agents` keeps returning at once for its dispatcher.
- **Why deferred** — The leak needs an exception in a short window and a hub restart clears it
  (questions live in process memory).
- **Cost later** — A stuck `asking` shows a canvas node as asking forever, and a dispatcher that
  keeps waking with nothing to do. The fix is a `try`/`finally` around the withdraw.
- **Trigger** — A node stuck on asking.

## A session reads idle while its message waits for the relevance pick

- **What** — A session's `state` reads `running` from the moment its turn is registered until its
  run's close has landed (`sessions/runState.ts`, `sessions/runLog.ts` hasUnclosedRun), so it is
  one consistent reading with the run's outcome and count. A message held for the relevance pick
  (`sessions/relevance.ts`, a model call before the turn starts) has no turn yet, so the session
  reads `idle` until the pick returns. Found while fixing the "dispatch answers at once" race;
  whether a dispatched child's first message goes through the pick was not checked.
- **Why deferred** — The pick lasts seconds, the row corrects itself when the turn registers, and
  the product fix for the dispatch race was scoped to a dispatch call returning.
- **Cost later** — The Sessions tree or canvas can show a session idle for a few seconds right after
  a message was sent to it. The fix is a "pending" marker held from acceptance to the turn
  registering, read by `stateOf` and pushed as a session row.
- **Trigger** — The front end seeing a just-messaged session flash idle, or a second flaky
  failure in the dispatch tests.

## Running view review notes: push-during-load race, long back briefs, motion

- **What** — Three notes from the Running view's review. (1) The board and Inbox caches are fixed:
  both run on one shared live cache (`client/src/lib/liveCache.ts`), where a push that lands during a
  read is held under that read's own token and laid over its answer, a read that is superseded or
  fails never clears the live read's queue, and every write response (the Inbox's approve and reject
  included) goes through the same version rule. Still open: `swapSession` on the `every` cache
  (`client/src/features/sessions/api/cache.ts`) does nothing while the first GET is pending, so a
  `rowUpdated` that lands mid-load can be overwritten by a response built before it; the same race
  the Sessions list already has, closed by moving it onto the shared helper. (2) `isActive` in `useRunning.ts` drops a tree 30 minutes after its
  last run, even when a back brief in it is still waiting for the user, so its "needs you" goes with
  it. (3) Seat arrivals and line draw-in (`styles/index.css`, `node-in` and `line-draw`) animate
  under `prefers-reduced-motion`; only flows honour it.
- **Why deferred** — None is a defect a user hits in normal use: (1) needs a push inside a GET's
  window and the next push corrects it, (2) is the 30-minute rule Patrick set, applied as written,
  and (3) is a short decorative animation.
- **Cost later** — Small each: move the sessions cache onto the shared live cache, keep `briefReady` trees
  active, and wrap the two animations in a motion-safe media query.
- **Trigger** — A session seen stale on the Running view after a reconnect or the next change to the sessions cache (1), a back brief Patrick
  misses because its tree left the chart (2), or any accessibility pass over the org page (3).

## Loose ends from Pause

- **What** — Five gaps around held messages (`sessions/turns.ts`, `sessions/pause.ts`). (1) A
  question that reaches a paused dispatcher through the inbox is never marked delivered once the
  dispatcher resumes. (2) A held nudge becomes a block in the resume turn's first message: no `nudge`
  event is sent for it, and its "this run has been going a long time" text opens a fresh run. A
  held context nudge is recorded as sent on the session (`contextNudgedAt`) when it is held, so the
  resumed run, which starts over the threshold, does not ask again.
  (3) The resume turn's first message is stored as one row with one sender (the last held message's),
  the same as an interrupt's, so earlier held senders read as the last one (its fix is the kill in
  "A merged message row records one sender for all its messages"). (4) A held message's
  `rulesInjected.delivery` describes where it was held, not where it finally lands. (5) The hold
  record of a session deleted while paused stays in memory until a restart, and the `holdNudge`
  line inside `startTurn` is covered only through the stub's direct call, not a real turn. (6) The
  `pause_agent` result (`sessions/pause.ts`) and `agent_status` (`sessions/hubOps.ts`) still derive
  pausing from the turn held in memory, so for the few milliseconds a run's close takes to commit
  they say `paused` while the session's view says `pausing`.
- **Why deferred** — None loses or reorders a message: (1) leaves a stale "undelivered" flag that a
  later wait reads once, (2) to (4) are labelling on a rare path (a nudge or a mixed-sender hold
  across a pause), and (5) is a few bytes with no session delete to trigger it.
- **Cost later** — Small each: mark inbox questions delivered in `resume`, drop nudges older than the
  pause from the hold, a `from` per held block, the delivery label read at resume, and a hold
  cleanup in the same place a session delete would go.
- **Trigger** — An answered question that a dispatcher keeps being woken for after a pause (1), a
  nudge text seen opening a resumed run (2), a mislabelled sender on a resumed message (3), or a
  session delete route being built (5).

## Sessions send acks: three edges the reply order cannot settle

- **What** — Three edges in matching socket replies to sends (`client/src/features/sessions/logic/live.ts`).
  (1) A send made while the client still thinks a turn is open, just as the server's turn ends,
  becomes a turn opener on the server: its ack carries the opening id and no `messageDelivered`
  follows, so the bubble stays "You · queued" until the next reload. (2) A textless Force send gets
  no reply when accepted, so it has no `awaiting` entry; if it is refused (an unknown session) its
  `error` consumes the oldest real send's entry and later acks land one bubble early. (3) A `sent`
  frame that fails `SentMessageSchema` is ignored silently, with the same one-off shift.
- **Why deferred** — Each needs a send inside a narrow window or a contract violation, and none
  can be fixed reliably from replies that carry no request id; (1) and (2) are closed properly by
  the server echoing a client-chosen id on `send`, `sent` and `error`, which is a contract change
  for Patrick, not a client patch.
- **Cost later** — An echoed id in the socket contract and a key swap in the reducer's `awaiting`
  list; the order-based pairing is then deleted.
- **Trigger** — A queued bubble seen stuck after its turn ended, a mislabelled bubble after a
  Force send, or the next change to the socket's `send` contract.

## The transcript query was not measured on a large transcript

- **What** — `GET /api/v1/sessions/:id/messages` (`sessions/transcript.ts`) expands every user
  and assistant row's content blocks into tool entries as well as messages. It parses each stored
  row once (a MATERIALIZED CTE). Timed by the chat-images change on 4,000 entries of tool calls
  (4 KB results, 2 KB inputs): about 285 ms a page with the host at load 9, the same before and
  after that change, which made image-heavy rows cheaper only (`git log --grep=chat-images`).
  Timed again when the tool-call capture moved the "stored" and "blocks" CTEs into
  `sessions/transcriptSql.ts` (`git log --grep=toolCalls`): 480 to 495 ms a page on 4,000 entries
  (2,000 calls, 2 KB commands, 4 KB results) at load 2.5, the same as the query before the move
  (478 to 488 ms, both run side by side on the same rows). The tool calls now also have rows of
  their own (`toolCalls`, migration 98), written at each run's end, which the reload does not read.
- **Why deferred** — A personal hub's sessions are small, and the page size caps what a request
  returns; a number from a real long session is worth more than a guess at an index.
- **Cost later** — A slow reload of a long session. The fix is a cheaper projection of the
  content blocks, or storing the tool entries as rows of their own at write time.
- **Trigger** — A reload of a real long session taking over a second, or the next change to
  `transcript.ts`.

## Sessions tool rows: four presentation shortcuts from the tool-events review

- **What** — (1) The session list's step line (`present.ts` `stepLine`) reads live events only, so after
  a reconnect it can disagree with the card and stream until the next tool call. (2) A child's card
  is a fabricated `ToolCall` told apart by a `card-` key prefix (`transcript.ts` `cardCall`) rather
  than its own atom kind. (3) A running call's time is the client clock minus the server's
  `startedAt`, so clock skew shows as a wrong time. (4) Turn figures attach to the final answer whose
  text matches the turn's last answer block; two turns ending in identical text could swap footers,
  and a footer is dropped rather than misplaced whenever the text does not match.
- **Why deferred** — None shows wrong work: (1) self-corrects on the next call, (2) holds while no
  stored or live key starts with `card-`, (3) is presentation within normal clock drift, and (4)
  needs the server to link a transcript entry to its turn, which the backend parked.
- **Cost later** — Small each: read the transcript in `stepLine`, a `card` atom kind, a server
  `now` offset, and a turn id on transcript entries replacing the text match.
- **Trigger** — A step line seen wrong after a reconnect (1), a new key scheme (2), a running time
  seen off by more than a few seconds (3), or the backend storing a turn id per entry (4).

## New-session and Pause: four edges the hub's replies cannot settle yet

- **What** — (1) Messages held by a paused session exist on the client only as live bubbles, so a
  reconnect or reload while paused drops them from view although the hub still holds them; they
  reappear once delivered, and the user may resend them meanwhile. (2) A pause or resume refused for a
  session the user does not own, or a subscribe naming one, answers with an id-less `error`, which
  the client pairs as the refusal of the start or send waiting for a reply. (3) A half-open socket
  (or a `sent` frame that fails its schema) leaves the start panel reading "Starting the session…" with no way out until the
  socket closes. (4) The start panel's "Agent" and "First message" labels copy `Field`'s
  label-with-tip styling rather than using it, because a radiogroup has no control id for `htmlFor`.
- **Why deferred** — (1) needs the hub to expose held messages (a field or a route), (2) and (3) are
  closed by the server echoing a client request id on every reply (the same fix the send-ack edges
  entry names), and (4) is a cosmetic reuse miss with no behaviour behind it.
- **Cost later** — (1) a held-messages field on SessionView plus rendering it; (2)(3) the echoed id
  and a key swap in the reply pairing; (4) a `Field` variant labelling a group.
- **Trigger** — A paused session seen without its held messages after a reload (1), a refused start
  or send that the user did not cause (2), a start panel stuck on "Starting" (3), or the next change
  to `Field` (4).

## Loose ends from session hand-over

- **What** — Three gaps. (1) After a take-back the handed session's withdrawn `ask_agent` returns
  the generic withdrawn text ("had not reached the agent… it may be busy", or "did not answer it
  within N s"), which never says the session was taken back (`sessions/questions.ts`,
  `claude/tools/askAgent.ts`). (2) A note, wake-up or question that starts a run for the receiver
  takes no place under the width limit or the seat's cap, now including runs started for a session
  idle since a restart (`sessions/dispatch.ts` `sendHubMessage`). (3) A run the hub starts that way
  is given a publish-only attach, so the sessions it dispatches are not followed by any connection
  until a client subscribes to them, where a run started from a socket subscribes the owner.
- **Why deferred** — (1) is wording the asking agent reads once and recovers from, (2) matches what
  every wake-up already does and nothing has hit a cap that way, and (3) costs the client one
  `subscribe` on open, which the Sessions page does for any session it shows.
- **Cost later** — A reason carried on the withdrawal; a cap check in the one hub-message function;
  an optional follow-the-owner subscription in the attach factory.
- **Trigger** — An agent confused by a withdrawn ask after a take-back (1), a hub-woken run pushing
  the running total past the width limit (2), or a dispatched child of a hub-woken run that the
  owner's page does not show live (3).

## Every startHarness file still migrates its own database, and its afterAll drop waits on a checkpoint

- **What** — `startHarness` (`server/test/harness.ts`) creates an empty scratch database per file and
  runs the whole chain into it with `migrate()`, about 25 files at once, and its `stop()` awaits a
  `DROP DATABASE`, which waits on a forced checkpoint (over a second mid-suite). Those files keep
  the 120 s `beforeAll` and 60 s `afterAll` limits that predate the 1 s rule, as do the four files
  that call `migrate()` on a `startScratchDatabase` themselves (`seed`, `runs`, `run-watch`,
  `turn-notices`).
- **Why deferred** — Changing how `startHarness` builds its database changes the setup of every
  endpoint test, and the migration chain test was moved out of the suite on its own.
- **Cost later** — One database migrated to the latest with `migrate()` before the test processes
  start (so it carries the `sequelizeMeta` rows the app reads), cloned per file with
  `CREATE DATABASE ... TEMPLATE`, and each file's drop sent without being awaited; then the limits
  on those files can go.
- **Trigger** — Patrick's review of the setup timeouts that predate the 1 s rule, or the next
  endpoint test file that cannot meet 1 s without a limit.

## Hand-over and no-project UI: six small edges from their review

- **What** — (1) A hand-over or take-back answer merges over the held tree entry (`swapSessionView`),
  so a push that landed in the same few milliseconds can be overwritten by the older answer's
  state or title until the next push. (2) The hand-over dialog's Cancel and Escape stay live while
  the POST is pending; the hand-over still lands. (3) `depthOf` in `org/running/layout.ts` recurses
  over chief parents with no loop guard. (4) The Sessions page now always reads `GET /sessions`
  (every session) to name a hand-over receiver. (5) The Running view's project count is computed
  twice (`RunningView.tsx`, `RunningSide.tsx`). (6) After a hand-over the "Hand to…" trigger
  unmounts and focus drops to the page body.
- **Why deferred** — None shows wrong work in use: (1) self-corrects on the next push, (2) does what
  was asked, (3) needs a dispatch loop the server prevents, (4) is one cached read, (5) is two
  identical lines, and (6) is a focus nicety.
- **Cost later** — Small each: compare `updatedAt` before merging, disable Cancel while pending, a
  visited set in `depthOf`, a receivers route carrying the names and ages, one count helper, and
  moving focus to Take back.
- **Trigger** — A header seen showing stale state right after a hand-over (1), a user surprised by a
  hand-over after Cancel (2), any server change that could allow a dispatch loop (3), the sessions
  list growing large (4), the next edit to the count (5), or an accessibility pass over the
  Sessions page (6).

## Running view: a chief's no-project kids can land on a nested chief's row

- **What** — The no-project sessions below a chief that started no lead stand in a column to the
  right of it, in the chief's own row and down (`org/running/layout.ts`, `GAP_KIDS`, `KID_PITCH`).
  Room is kept to the right of the chief's last tree, but nothing keeps the column clear of a
  nested chief standing one row down, so a chief with kids and a nested chief can draw boxes over
  each other.
- **Why deferred** — It needs a no-project chief with live kids and a no-project chief nested under
  it at once, a shape no agent is set up to make today, and the fix (reserving the column's height
  in the row below, or placing a nested chief's row by its kids) is a layout change worth drawing
  from a real case.
- **Cost later** — Small: one more extent in `treesTopOf` and the nested chief's row, and one
  screenshot of the case.
- **Trigger** — A Running view seen with two chief rows and kids on the upper one, or the next edit
  to `placeChief`.

## Running view lines: the side-line kind rides on an id lookup, and the loop guards are untested

- **What** — (1) `routeSideLines` in `components/canvas/routing.ts` finds each line's kind by looking
  its id up in a map, with a `'consult'` fallback, when the kind could ride on the plan the line is
  routed from. (2) The loop guards added with the no-project work (`hangsInTree` and the `seen` sets
  in `kidsOf` in `org/running/sessionTrees.ts`) have no test that feeds them a dispatch loop.
- **Why deferred** — (1) Every caller passes a kind, so the fallback never fires and the lookup is
  correct today. (2) The server prevents dispatch loops, so no real data reaches a guard, and a test
  would feed it rows no path produces.
- **Cost later** — Small each: carry `kind` on `ConsultPlan` and drop the map and fallback, and one
  table row per guard with a two-session loop.
- **Trigger** — The next edit to `routeSideLines` or `planConsult` (1), and any server change that
  could allow a dispatch loop, or the next edit to those guards (2).

## A message that carries others shows only once its turn is stored

- **What** — A delivered message goes out live with its words and sender (`messageDelivered`,
  `sessions/turns.ts` takeWords) only when it is one text. A turn's first message that carries
  others is several blocks and goes out with no words: an interrupt's (the hub's note, the carried
  messages, the new one) and the one a resume starts with the held messages, whose carried ids are
  reported with no words either. So a report or question held while its receiver was paused, and
  released into a new turn, shows on a page that did not send it only when the transcript is read at
  the turn's end (released into a turn still running, it goes out with its words).
- **Why deferred** — The page that sent an interrupt shows it already, and the case left is a
  message from another agent or another tab into a paused session or an interrupt. Showing it means
  keeping each held message's words under its id through the hold and the re-delivery, which
  touches every path of the hold (`keep`, `releaseDeliveries`) for a case nobody has seen yet.
- **Cost later** — A report into a paused dispatcher, once resumed, appears in the live view only
  when that turn ends. Fix: `sayFor` each held text when it is kept, under its id, and let
  `releaseDeliveries` keep those words for the carried ids instead of dropping them.
- **Trigger** — A held or interrupting message seen missing from a live view until its turn ended,
  or the next change to how `releaseDeliveries` starts a turn.

## The owner box has about eight line lanes above the top row, so a very wide fan from You may refuse

- **What** — The You node sits 80 px above the highest seat (`ownerBox` in
  `client/src/features/org/logic/chart.ts`). Lines from You to a flat row of roughly 16 or more
  seats run out of dogleg lanes in that gap, and the later ones are refused with "No clear path".
  Unmeasured: the count comes from reading `routing.ts`, not from a run.
- **Why deferred** — The chart today has two or three lines from You, and widening the gap moves
  the owner and every seat's relation to it; the right gap depends on how many seats Patrick
  attaches to himself in real use, which no run has shown yet.
- **Cost later** — Small: raise the gap with the line count in `ownerBox`, plus one test that
  draws 20 lines from You and expects no refusal.
- **Trigger** — A line from You refused with "No clear path" on a chart whose seats have a clear
  row below the owner, or more than 12 lines from You in one chart.

## The prompt view cannot show the CLI-owned text, and three of its notes

- **What** — The library's prompt view (budget bullets and View entire prompt) shows no text for the
  Claude Code system line, the environment block and the built-in tool schemas: the CLI owns them
  and the hub holds only stored token counts (`contextConstants.ts`). Capturing a real request
  through a proxy would give the text (the measurement behind "What the CLI adds to a request" did
  that), but a capture is of one CLI version and does not update when the CLI does. Three notes from
  the fidelity review: the Tools and CLI note wording is longer than the mockup's, the real page
  header is about 10px taller than the mockup's, and a phone-width shot of the dashed CLI divider
  is missing for the mockup.
- **Why deferred** — The owner asked to skip it if hard. A captured text goes stale the next time
  the CLI changes and would need a re-capture per CLI version; until then a wrong text would read
  as the truth, which is worse than a note saying the CLI owns it. The three notes are wording and
  chrome, not defects the owner would see.
- **Cost later** — A capture step per CLI version (run a turn through the proxy, store the text
  beside the constants, show it with the version it came from), and the 23 request tokens nothing
  accounts for would be found on the way.
- **Trigger** — The next Claude Code SDK bump that re-measures the constants in `contextConstants.ts`,
  or the owner wanting to read the system line or a tool schema in the hub.

## The 1-second test limit fails under load, in tests nobody is changing

- **What** — With the machine loaded (load average 20 to 25 from other worktrees' stacks), a full
  gate failed on 1000 ms timeouts in unrelated tests, two the first time and seven the second,
  among them the org REST test (`drawing a delegate line saves it`, 875 to 1044 ms), the session
  store migration test, and client tests for bulk editing and saving an agent. They pass at light
  load, but the org test passes at 875 ms, so it sits within 15% of its limit even when it passes.
  The class recurs, so it is a diagnosis to make, not a limit to raise.
- **Why deferred** — The limit is a design check the owner set (`running-checks.md`), so the fix is
  less setup in the slow tests, not a longer limit, and that is a per-test job with no deliverable
  waiting on it. Waiting for load to drop and rerunning the whole gate once got every landing
  through.
- **Cost later** — A landing on a busy machine costs one or two extra gate runs, and a red that is
  load looks the same as a red that is a bug until the log is read.
- **Trigger** — A third landing held up by 1000 ms timeouts, or the next edit to the org REST test
  or the session store migration test.

## The rehearsal's declarations are coarse and it does not capture views, enums or other schemas

- **What** — Four things the rehearsal (`scripts/migrate-rehearse.sh`, `server/database/rehearsal-*.ts`)
  accepts today. (1) A declaration in a step excuses any change to the object it names: one column
  entry covers a drop, a retype, a nullability change and rewritten values in every row; one
  `declares.tables` entry covers the table gone, its values not compared, the table made unlogged and
  its row level security switched, all together; a constraint or function declaration accepts any
  new definition (a redefined check declared like step 39 would accept `CHECK (true)`). (2) An unused declaration is a note, not a failure, so the chain test shows
  each declaration covers what changed, not that it is needed. (3) One `rowLoss` count has to match
  both the chain test's seeds and the real database. (4) Views, materialized views, enums, domains,
  extensions, policies, other schemas and column collation are not captured, and owners, privileges,
  database settings, roles and live locks are not compared (the report header says so).
- **Why deferred** — None of the 50 migrations needs any of it: no migration declares a row loss, none
  creates a view, enum, domain, extension, policy or second schema, and each of the six declarations
  was checked exact. Finer declarations (the kind of change plus the expected definition or count) and
  capture for each new object kind are design work with no migration waiting on them.
- **Cost later** — Moderate and additive: a `kind` and an expected definition or count on each
  declaration, a failure for a declaration that matched nothing, and one catalog query per object
  kind in `rehearsal-snapshot.ts`; until then a migration that changes one of these passes the
  rehearsal with a note at most.
- **Trigger** — The first migration that creates a view, materialized view, enum, domain, extension,
  policy or schema other than public; the first step that declares a column, constraint or function
  change or a `rowLoss`; or the first rehearsal on a database whose owners or privileges differ from
  the scratch copy.

## The Inbox list lacks the mockup's unread dot and summary counts, and reads each waiting request whole

- **What** — Three gaps between the Inbox list and the approved mockup (`docs/mockups/inbox-library-changes.html`).
  (1) No unread dot: a request you have not opened looks like one you have. (2) A row's summary line
  names the fields a request touches ("agent Doc Reviewer: description, tools, definition"), where the
  mockup also gives the tools added and removed and the line counts ("tools +Bash −WebSearch,
  definition +3 −2"). This costs most on a request that widens permissions (adds tools or
  projects): in the list it reads like any other, and the "Permissions widened" box shows only once
  the request is opened, where every approval is made. (3) A row's "Stale" tag comes from reading every waiting request whole
  (`useStaleIds`, `client/src/features/inbox/api/queries.ts`), one GET each, because the list entry
  carries neither `stale` nor the diff.
- **Why deferred** — The list endpoint carries none of the three: there is no read state on the
  server, and a mark kept in the browser would disagree between the phone and the desktop you read
  on; the counts and `stale` live in the request read whole, which for the decided history would
  mean one GET per row. The pending requests are few (an agent holds at most 25), so (3) costs a
  handful of small reads today.
- **Cost later** — Small each, all on the server's entry shape (`shared/validation/LibraryChange.ts`,
  `server/modules/library/changes.ts`): a `readAt` column with a route and a `libraryChange` push for
  (1); a short summary written with `changedFields` when the row is stored for (2); `stale` on the
  waiting entries for (3), after which `useStaleIds` goes. Until then a long waiting list means a
  long burst of reads on page load.
- **Trigger** — A new request missed among the waiting ones, a request that widens permissions
  approved without the owner having noticed the widening, the waiting list passing about 50
  requests, or the next change to the library change entry's shape.

## Chat windowing: notes from the performance and code reviews of commit cbef487

- **What** — (1) The follow-the-tail step runs on a React render only, so a pinned row that grows
  with no render (a pane resize that re-wraps text, markdown that finishes late) leaves the last
  lines below the fold until the next streamed word; the fix is `follow` in `onResize` when pinned
  (`useRowWindow.ts` `onResize`). (2) Cached heights of unmounted rows keep their old-width values
  after the pane is resized, so the scrollbar can jump when scrolling back up. (3) Per streamed
  word the work is still O(all rows): `flattenEntries`, two `sizesOf` passes, `rowsInView` scanning
  from row 0 when pinned, `assembleTranscript`, and `stepTool`'s second `toolCalls` pass; each
  scroll event reads up to 120 row rects. (4) The spacing around the loading spinner, the error
  notice and a queued bubble lost the old `gap-3.5`/`gap-0.5` wrapper gap
  (`SessionStream.tsx` around the row list), unchecked against the old build. (5) The window,
  measurement cache and open-state store reset only by remount; both callers key the stream by
  `session.id`, a third caller that did not would show one session's state on another. (6) An open
  tool or thinking row collapses when its live key settles into the stored one (`live-N` to
  `m<idx>`), as before this change.
- **Why deferred** — Reviewers found no blocker: nothing here is felt on the sessions measured
  (1,704 entries, 14 ms per word on a dev build), and (3) needs incremental assembly, which is a
  design of its own and not a one-line memo; (4) needs a look in the real UI before it is called
  a defect.
- **Cost later** — Small each for (1), (2), (4), (5): a few lines in `useRowWindow.ts` and the
  stream's wrapper. (3) grows with chat length (about 6x the measured cost at 10,000 entries) and
  is an incremental `assembleTranscript` plus a pinned-end walk in `window.ts`.
- **Trigger** — The last lines of a streaming answer sitting below the fold, a scrollbar jump after
  a resize, spacing that looks cramped around the spinner, error or queued bubble (fix (4) the
  moment it is seen), a chat past about 5,000 entries or a word that feels slow, or a third caller
  of `SessionStream`.

## Task board: review leftovers

- **What** — The end-of-task gate's in-memory `asked` map (`sessions/boardWake.ts`) keeps a deleted
  session's entry until the process restarts, when the session was deleted between the gate's ask and
  that run's settle and never settles again. `watchWakes` (`sessions/reports.ts`) is not a leak: every
  settle takes or deletes its entry.
- **Why deferred** — No session-end or session-delete hook exists to hang the cleanup on: a session
  is deleted only by the database cascade of its agent or project (`deleteAgent`, `deleteProject`),
  which tells no module. An entry is a few numbers, and a deleted session's next settle, which holds no
  card, forgets it.
- **Cost later** — Slow growth in process memory on a long-running hub; the fix is one `delete` from
  the first session-delete path the app gets (or an app-level delete of an agent's or project's
  sessions), not a timer.
- **Trigger** — The first app-level session delete path, or a memory profile showing the map.

- **What** — Card titles and move reasons written by any agent that may edit a card reach the
  sessions watching it inside a hub message (`boardWakeMessage`). That is a cross-agent injection
  channel, limited to cards the watcher sees.
- **Why deferred** — The owner parks non-dire security; the reach is bounded by visibility and the
  only users are the owner's own agents.
- **Cost later** — A compromised or misled agent steers a watcher's session through a card it can
  edit. The fix is to quote card text as data in the message and cap its length, plus a review of
  what a hub message may carry.
- **Trigger** — The next security pass on hub messages.

- **What** — `taskWatches.targetId` has no foreign key, because it points at a card or a plan by
  `targetKind`. A deleted card or plan leaves its watches behind.
- **Why deferred** — No delete path for cards or plans exists yet (cards are cancelled, not
  removed), so nothing can orphan a row today.
- **Cost later** — Orphan watches wake nobody but pile up; the fix is deleting the watches in the
  same transaction as the card or plan.
- **Trigger** — The first card or plan delete path.

## The plan page: plans, artifacts and notes as linked pages in the hub

- **What** — Patrick wants a plan page in the hub, "kind of like your artifact builder", where plans,
  artifacts and notes each have their own page, are linked, and "are mechanically in sync all the
  time as tasks get checked off". The board already stores plans in `boardPlans` with a markdown
  `body`, and status flows one way (the plan holds intent, the board holds state), so the page reads
  live card status rather than writing it. When the page exists, the Inbox's lesson detail links
  its plan to it: the "from plan P-n <title>" in the status line and the plan under "Where it came
  from" are plain text until then, because there is nowhere for them to go
  (`docs/mockups/inbox-library-changes.html`).
- **Why deferred** — It is its own deliverable with its own approved design; the task board ships
  first and lays the table the page is written against.
- **Cost later** — Until it exists a plan's body is set and read through the API and the board's plan
  rows only; nobody can read a plan beside its live cards in one view.
- **Trigger** — The task board landing on main, or the planning tool's work starting.

## Main's suite runs near the 1 s limit, so a loaded host fails a random test

- **What** — Under 28 CPU burners (load 30 to 40) the full suite still has about 90 tests over 400
  ms that carry no timeout of their own (132 before the speed pass); a landing went red at 1000.67
  ms on one at load 38. What is left, by producer: the client page tests (LibraryPage, SessionsPage,
  BoardPage, DesignView, RunningView: about 55) cost 100 to 200 ms alone and 1 to 3 s in the full
  parallel run, because a React page render plus user-event steps is CPU-bound, and cutting a round
  trip does not touch it; hub-tools "library changes wait for the owner" (about 30 tests, 250 to 750
  ms) and board-watch (13), where the production dispatch, accept and approve calls are the
  contract; rehearsal-guards, which spawns bun per case. The speed pass cut the seeded worlds
  (harness `newProject`, `newAgent`, `newSeat`, `newLine`), the owner socket per test, queued and
  parked cards, and split one 5 s client test. Tests on explicit pre-rule timeouts (`LIVENESS`, 30
  s; the picker folder's 30 s) pass at 2 to 18 s under that load and wait on Patrick.
  A second pass (plan suite-speed-two) made the hub-tools library read test seed its roles, rules,
  runbooks and agent links with inserts (harness `newRole`, `newRule`, `newRunbook`, and
  `newAgent` taking description, roles, rules, runbooks and exclusions): 422 ms to 232 ms alone.
  board-watch's end-of-task gate tests share the owner socket instead of opening one per test; that
  test is 100 ms alone, and what is left of it is the real dispatch, accept, pause and resume,
  which are the contract. Both still cost 3 to 4 times that at load 24. An "unhandled error:
  websocket refused" in a red run is not a leak of its own: a test body that outlives its timeout
  keeps running, and when it opens a socket after the file's afterAll stopped the harness, the
  refusal is unhandled (reproduced with a 60 ms timeout); it goes away with the timeout.
  A third pass (branch fix-slow-tests) measured the three tests that failed every red gate at load
  about 7. The sweep test (`worktree-reconcile.test.ts`) spent 300 ms reconciling every earlier
  test's live worktree (188 gits), since reconcileAll judges the whole database: each test's live
  rows are now retired after it, 450 to 160 ms in its file. Every hub git ran a second git first
  (checkRepo's config listing, 62 of pr_merge's 125 spawns): checkRepo now skips bytes it already
  found safe, pr_merge 500 to 430 ms alone. pushView and pushAgents read whole rows for an owner with
  no client connected; they now read nothing then, and the hub-tools tests start a session without
  an owner socket unless they read pushes (each start 54 to 30 queries; the org-chart test 380 to
  320 ms alone). Still over 300 ms alone, by producer: the org-chart test (`hub-tools.test.ts`
  "reaches only what its own delegate lines point at") is about 330 ms of CPU, most of it Sequelize
  over about 400 queries of real dispatches, tool calls and a handover, plus 100 ms for its first
  two worlds in a cold process; lineContextBlocks reads delegateReach and delegatorReach three times
  each per build, and a liveness push recomputes the agent's prompt totals. The Editor flow test
  (`ProjectEditor.test.tsx`, 500 ms alone, 290 ms when a second copy runs in the same process) is a
  Projects page render, 200 ms of it first-run cost in a fresh process that a generic warm-up render
  does not remove. The worktree tool tests (pr_merge, git_push, git_sync, worktree_remove, about 430
  to 460 ms alone) are a fresh project, a held dispatch, the hub's create, commit and push, and the
  fake host's http-backend fetches (about 30 ms each). Under four `yes` burners a full run still
  failed the Editor test and two worktree-tools tests.
- **Why deferred** — The rest is not setup done by production writes that can become an insert: it
  is render cost or the contract itself, and a faster suite there means a lighter page test
  harness (a client test that renders less, or a shared rendered page per file), which changes what
  those tests prove, or fewer queries per session start (one read of each line per lineContext
  build, liveness pushes that do not recompute prompt totals), a change to production's start path.
- **Cost later** — Every branch's landing gate can still go red at random on a very busy host
  (load 30 and up), which invites reruns until green, the habit the testing rule forbids, or an
  override per landing.
- **Trigger** — The next landing whose only red is a non-owned test timing out near 1 s, or Patrick
  asking for another speed pass.

## Task board and Inbox approvals: accessibility should-fixes

- **What** — Nine gaps from the accessibility review of the board and the Inbox's approvals, none of
  them fixed. (1) The status menu (`PanelHead.tsx`) carries `role="menu"` and `menuitem` but none of
  the menu keys: no arrow-key movement, no Home and End, no Escape. (2) The phone sheet
  (`Phone.tsx` `Sheet`) is `role="dialog"` with no focus trap, no Escape and no return of focus to
  the card that opened it. (3) On desktop, focus does not move to the panel when a card opens.
  (4) Focus is lost when the status menu, the Blocked or Park forms, the title edit or the composer
  unmount: it falls back to the page body. (5) The "Saved" mark is not in a live region. (6)
  Validation messages (a missing reason, a missing note, an empty trigger) are not tied to their
  fields with `aria-describedby` (the Park form sets `aria-invalid` only). (7) A move the server
  pushes (an agent moves a card) is never announced. (8) The contrast of `st-cancelled`,
  `st-backlog` and `faint` text as small text on the dark surfaces is under 4.5:1. (9) Several touch
  targets are under 24px (the close and plus buttons, the link and dependency chip removers).
- **Why deferred** — The round was the review's blockers (races, silent overwrite, errors off-screen,
  lost drafts, undefined classes); each item here is a keyboard or screen-reader gap that needs a
  design decision of its own (a shared menu and dialog pattern, a focus rule per surface, a colour
  change that moves the approved palette), and the board is used by one owner with a mouse.
- **Cost later** — A keyboard-only or screen-reader user cannot work the card panel. The menu and
  sheet want one shared roving-focus menu and one focus-trapped dialog (Radix already backs
  `Dialog.tsx`); the rest is a handful of attributes and a live region, and the contrast items are
  token changes in `styles/index.css` that the mockups need to approve.
- **Trigger** — The next accessibility pass, a second user on the hub, or the next change to the card
  panel's menu, sheet or forms.

## Task board and Inbox approvals: UX notes

- **What** — Six small gaps. (1) No confirmation after a board approve: the card leaves Held and the
  panel shows the next state, with nothing saying it was approved (the Inbox shows a banner). (2)
  When the board fails to load there is no retry control, only the failure text. (3) Clearing the
  title and saving reverts it silently. (4) A `?card=` link to a card that does not exist (deleted
  or in another project's board) shows an empty panel and says nothing. (5) The board and the Inbox
  derive the session link differently (the board from the card's history, the Inbox from
  `acceptedSessionId`), so the two can name different sessions for one card. (6) The Inbox's Decided
  list holds only this session's answers and is empty after a reload.
- **Why deferred** — None loses data or blocks a task: each is a missing nicety or a rare path, and (5)
  and (6) need a backend answer (one canonical "asking session" on the card, and a server list of
  answered cards).
- **Cost later** — (1) to (4) are an hour each in the page; (5) wants the card to carry the session
  that blocked it; (6) wants `GET /board/waiting` to have a decided counterpart or a stored answer.
- **Trigger** — The card's asking session being added to the backend (5), the Inbox's Decided list
  being asked to survive a reload (6), or any user report of an approve that seemed not to land
  (1).

## Task board and Inbox approvals: code notes

- **What** — Five loose ends in the client. (1) The plan-conflict branch in `useMoveTask.onError`
  (`board/api/queries.ts`) cannot run today: a move never answers a plan's 409. (2) A card that moves
  into a project board through a push arrives without its steps (`applyTodo` drops a step whose card
  it does not hold, and the push carries only the card), so its checklist is missing until the next
  read. (3) A push the version rule drops (a stale `task` frame) still invalidates the card's
  history query (`applyBoardPush`). (4) The Inbox's `usePlanTitle` types its answer by hand
  (`{ title: string }`) instead of the shared plan schema. (5) The library socket's fan-out
  (`library/api/cache.ts` `applyRowUpdated`) imports `board/api/cache` and `inbox/api/cache`, so the
  base feature depends on two features built on it; the shared live cache moved to `lib/` in this
  round but the socket routing was left where it was.
- **Why deferred** — None is reachable as a defect today ((1)), or each costs one extra read that
  corrects itself ((2), (3)), or is a type or layering tidy with no behaviour behind it ((4), (5)).
- **Cost later** — (2) needs the card's steps read on arrival or carried in the push; (3) is an
  `if` on whether the push was applied; (4) is a schema import; (5) is a small row-updated router
  in `lib/` that the board, the Inbox and the library each register with.
- **Trigger** — A plan-conflict 409 on a move (1), a card seen without its steps after a project
  change (2), the next change to `applyBoardPush` or the sockets (3 and 5), or the next change to
  the Inbox's queries (4).

## Task board and Inbox approvals: visual notes

- **What** — Three gaps against the approved mockups. (1) The notes-conflict banner does not name who
  saved the notes ("These notes changed while you were editing" where the mockup says which agent);
  the card carries no notes author. (2) The Inbox's "from session" link is missing when no session
  was recorded on the card, where the mockup always shows one. (3) The Inbox's decision box for a
  library change (`DecisionBlock.tsx`) sets its sentence in `text-ui`, whose line height is 1, so a
  wrapped sentence is as cramped as the approvals' box was before it was given the mockup's 1.5
  leading; it was left alone because the library-change flows were closed to change this round.
- **Why deferred** — (1) needs a backend field (the actor of the last notes write) and (2) has no
  data to show; (3) is the library's code, outside this round's scope.
- **Cost later** — (1) is a `notesBy` on the task view and one clause in the banner; (2) is the same
  banner without the clause; (3) is one class.
- **Trigger** — The next change to the task view's shape (1), a card answered with no recorded
  session (2), or the next edit to `DecisionBlock.tsx` (3).

## Undefined Tailwind utilities pass every check silently (kill, not built)

- **What** — `styles/index.css` clears the colour and radius scales (`--color-*: initial`,
  `--radius-*: initial`), so a utility class outside the theme (`bg-black/55`, `rounded-t-2xl`,
  `text-white!`) compiles to nothing, and no check notices: lint, type-check, format and every test
  pass while the element renders without it. It shipped three times in the board (the phone sheet's
  scrim and radius, the rejection button's text colour). The kill is a check in `validate` that
  fails on any class in `client/src/` that the theme does not emit, built on Tailwind's own
  compiler (`@tailwindcss/node` `compile` over the class tokens in the sources, flagging each token
  that yields no CSS).
- **Why deferred** — The round fixed the three instances and swept the board and the Inbox by hand
  with that compiler; the check itself needs a decision on how to tell a class from a word in a
  string (the sweep needed an allow-list for ids and test data) and on where it runs (`validate` is
  the pre-commit lane, with a 15 s budget).
- **Cost later** — Until it exists the same class recurs in any UI feature and surfaces only in a
  screenshot, which is the late and expensive place to find it. Roughly half a day to write, with an
  allow-list.
- **Trigger** — The next UI feature, before its first component is written.

## Inbox approvals: client-clock answered stamp, and approval/change detail panes repeat each other

- **What** — Two notes from the board's re-review. (1) `recordDecision` in
  `client/src/features/inbox/api/waitingCache.ts` stamps an answered card with the browser's clock
  (`new Date()`), though the response row already carries `statusChangedAt`, so two windows label the
  same "Moved on" or answered row at different times. (2) `ApprovalDetail.tsx` repeats about 35 lines
  of `ChangeDetail.tsx`'s reject, scroll, focus and fresh-banner handling, and its `CardLink` repeats
  the board's `LinkItem` in `board/components/Properties.tsx`.
- **Why deferred** — Neither is a defect Patrick hits: the Decided list is window-local by an
  existing parked entry, so (1) only shows when two windows are compared, and (2) behaves correctly
  in both places today.
- **Cost later** — (1) is a one-line swap to the row's stamp. (2) is about an hour to pull the shared
  reject handling into one piece; until then a fix to one pane can miss the other.
- **Trigger** — The next edit to the Inbox Decided list (1), or the next change to either detail
  pane's reject flow (2).

## The two board grant writers race each other

- **What** — PUT /board/grants (`server/modules/board/grants.ts` replaceGrants) and PUT /agents/:id
  (`server/modules/library/agents.ts` updateAgentWithGrants) both delete an agent's boardGrants rows
  and insert new ones, in separate READ COMMITTED transactions. replaceGrants takes no agent-row
  lock, so two writes landing together end in a unique violation (500) on the second; the first is
  saved intact. PUT /board/grants already races itself the same way. Fix: in replaceGrants, replace
  the `Agent.count` with `Agent.findAll({ attributes: ['id'], where: { userId }, order: [['id','ASC']],
lock: transaction.LOCK.UPDATE, transaction })` and check ownership against that set; never
  `ignoreDuplicates`, which turns last-write-wins into a union.
- **Why deferred** — No client calls PUT /board/grants (the Library Board tab saves through the
  agent PUT), so it takes two hand-made REST writes in the same moment; it can't widen access or
  corrupt rows. Not a blocker under the delivery rule.
- **Cost later** — A 500 on a save with nothing lost, and one lock added in one function.
- **Trigger** — Anything starting to call PUT /board/grants, or the next edit to `grants.ts`.

## Nothing tests that an approved write_agent request can't set board grants

- **What** — `AgentUpdateSchema` accepts `boardGrants` since the Library Board tab backend, and the
  change-request path validates with it. The only thing keeping an agent's approved proposal from
  setting its own board edit access is the named field list in `agentFields`
  (`server/modules/library/changeKinds.ts`). An edit that spreads the whole object would open it
  silently. Fix: one High-tier negative test (propose with `boardGrants`, approve, assert the rows
  unchanged), or validate proposals with a schema that has no `boardGrants` at all.
- **Why deferred** — The guard works today; reviewers graded it should-fix, not blocker.
- **Cost later** — An authz hole that opens with no failing test the day `agentFields` changes.
- **Trigger** — The next edit to `agentFields`, `applyOf` or `AgentUpdateSchema`.

## Doc nits from the Library Board tab backend

- **What** — `readAgent.ts` description says "each with its ids" over a list that now includes
  boardScope and boardGrants, which have none; "which only the owner sets" names no surface; and
  "Board read access (boardScope): reach" reads as access although reach alone grants no board tool.
  The `shared/validation/Claude.ts` hubTools comment says board settings grant all three tools,
  where move_task needs a grant. The `boardHeldTools` comment says "in hubTools order" but returns
  move_task first (the caller sorts).
- **Why deferred** — Wording only; every claim can be recovered from the code it points at.
- **Cost later** — An agent misreading reach as read access; minutes to fix.
- **Trigger** — The next edit to readAgent.ts or boardHeldTools.

## The Library's Tools tab is unreadable at phone width

- **What** — At 400 px the Tools tab's "What it does" column shrinks to about 20 px, so each description
  shows as one letter and the tool identifiers cut to "mc…". It is the same on main before the Board
  tab (seen on the live Library, 2 Nov), and the Rules and Runbooks tabs share the row layout. Found by
  the visual-fidelity review of the Board tab, which graded it a blocker before it was traced to main.
- **Why deferred** — It predates the Board tab, and the fix is a layout decision for every dense row
  in the editor (drop the column at phone width and leave the description to the opened row, or stack
  it under the name), which wants its own look approved, not a choice made inside the Board tab round.
- **Cost later** — On a phone the owner cannot read what a tool does without opening each row; the
  names, states and lock tooltips still read.
- **Trigger** — The next change to the Library editor's row layout (`DenseRow` or the Tools, Rules or
  Runbooks tab), or Patrick using the Library on a phone.

## A session from before the live library has no record of what its frozen prompt held

- **What** — A session started before migration 58 has `deliveredLibrary` null. Its first message
  after the migration stores the library as it stands then and sends no note, so an edit made to its
  agent's definition, ALWAYS rules, runbook lines or org chart text between its start and that
  message is never delivered to it (`server/modules/sessions/libraryDelivery.ts`, claimLibrary).
- **Why deferred** — Nothing stored says what such a session's frozen prompt held: the hub never
  recorded the parts a turn sent. A note for everything that differs from the library now would
  repeat the whole prompt, and a guess at what changed would be wrong in both directions.
- **Cost later** — Those sessions run on the older text until they end; the sessions that matter for
  testing the library are the ones started after the migration, which start with a record.
- **Trigger** — None needed: they age out. If Patrick wants one carried, a migration can backfill
  the record from the `prompt_snapshot` entry the CLI stored in the session's transcript
  (`sessionMessages`, an attachment whose `systemPrompt` is the text it started with).

## A session that moved itself waits for the next message instead of carrying on

- **What** — After a run in which an agent called `change_project` ends, nothing wakes the session
  in its new folder: it waits for the next message from the owner or from the agent that dispatched
  it. The tool's description tells the agent to end its turn after a move and says the move applies
  from its next message.
- **Why deferred** — The end of a run is observable (`sessions/reports.ts` onSettledHolding says
  whether a session settled normally, stopped or paused), but a wake sent there loses the worker's
  real result: the settle that ends the moving run reports to the session's dispatcher and clears
  it (`reports.ts` hand), so the run the wake starts settles with nobody to report to. A correct
  wake keeps the dispatcher across the move (and a wait the dispatcher is in), which changes how
  reports are owed.
- **Cost later** — A leader dispatched to work in another project stops after the move and its
  dispatcher, or Patrick, sends it a continue message. About a day with tests: carry the dispatcher
  over, wake once per move, never wake a stopped or paused session.
- **Trigger** — A dispatcher or Patrick found a worker that moved and then sat idle, or the next
  change to how a session's report is owed (`reports.ts` dispatchers).

## A usage counter that reads low restarts every counter of its family

- **What** — `recordUsage` (`server/modules/claude/usage.ts`) treats a result as a restarted process
  when any one counter of a family reports less than its baseline, and then stores every counter of
  that family as reported, including the ones that did not go down. A counter that falls alone (the
  CLI reports no `thinkingTokens` after an older version's baseline held some) records the other
  counters' whole running totals as one turn's usage.
- **Why deferred** — No result has been seen where one counter falls and the others do not; the
  cases known are a zeroed crash result and a `/clear`, where all of them fall. A per-counter
  fallback would take a lone dip in `thinkingTokens` or `webSearchRequests` for a real count and
  hide a true restart in which only some counters are non-zero.
- **Cost later** — A family's row overstates cost by the baseline's size on the one result that
  trips it, once per occurrence; the first one is found only by a usage total that looks too high.
- **Trigger** — A usage row for a session whose cost is above the CLI's own `cost-state` total, or a
  CLI release that changes which counters `modelUsage` carries.

## A drained result's usage can go unrecorded without a trace

- **What** — In the drain after a turn's first result, a failure of `record()` (usage.ts) is logged
  only when the run was not aborted (`server/modules/claude/execute.ts`, the catch in readStream),
  so a Stop or stall abort swallows it silently. Even when it is logged, the message names no result
  uuid or cost, so a paid result with no usage row leaves nothing to find it by.
- **Why deferred** — A record failure in the drain needs a database fault at the moment of a late
  turn, and the abort path is where the read is expected to throw, which is why the catch is quiet
  there. Telling the two apart needs `record()` failures raised apart from stream errors.
- **Cost later** — Spend that the CLI reports and no row holds; the session's total reads low, and
  the gap shows only against the CLI's own cost-state total.
- **Trigger** — A session whose usage rows sum below its CLI `cost-state` total by about a result's
  worth, or the next change to readStream's error handling.

## A usage row can be written that the turn's sum leaves out

- **What** — `recordUsage` (`server/modules/claude/usage.ts`) writes the rows with `bulkCreate` and
  then reads the session's total in a second query. If the write succeeds and the read fails, the
  row exists, the tracker's baseline has not advanced, and the turn's reported cost omits it.
- **Why deferred** — The two statements are not in one transaction, and a retry of the same result
  is safe because the rows are keyed by (resultUuid, model); a failure between them needs a database
  fault in that gap.
- **Cost later** — One turn's cost event reads low, and the retry (which drops the duplicate rows)
  reports a zero share for that result; the stored rows themselves are right.
- **Trigger** — The next change to recordUsage, or a report of a turn cost that does not match its
  rows.

## The stats footer takes a run's summed figures from the first turn's answer

- **What** — The client's stats row (`client/src/features/sessions/logic/live.ts`, the turnEnd
  handler) attaches the run's summed duration and tokens, and a drain-only error, to the answer the
  first turn streamed, because the drain's events are not streamed (the transcript holds them). The
  late turn's own answer shows no figures of its own, and a later error shows beside the first answer.
- **Why deferred** — The drain's blocks are not sent live, so there is no streamed answer to hang
  the late turn's figures on; showing them there would need the drain to stream.
- **Cost later** — A footer that counts more than the answer above it, until a reload shows the
  transcript's own entries.
- **Trigger** — The drain streaming its events, or a report that a footer's figures do not match
  its answer.

## Usage recording across a drained run has untested edges

- **What** — Not tested: a later `record()` throwing in the drain, the first `record()` throwing
  (the turn fails), Stop during the drain after an errored result (cancelled outranks the error, see
  the turnEnd contract), and the single-result turn's two rows and its turnEnd as the identity case
  the drained-run test is read against.
- **Why deferred** — Each needs a fault injected into the recorder or a precisely timed Stop, and the
  paths are small; the drained-run and tracker tests cover the arithmetic these edges sit on.
- **Cost later** — A change to noteResult or the catch in readStream could break an edge unseen.
- **Trigger** — The next edit to noteResult, runOutcome.ts or readStream's catch.

## The recompute tool's witness accepts any earlier cost-state

- **What** — When the cost-states cannot judge a row, `usageRecompute.ts` (`impliesAStoredState`)
  changes it if the baseline the transcript's share implies, the row's total minus the share, is
  exactly some cost-state the session stored before the turn began. It does not ask which one. A
  window that wrongly holds the calls of one unrecorded turn (a late turn of the process before)
  gives a share that is too large, and its implied baseline can still equal an older state of the
  session, so the row is cut below the truth and passes.
- **Why deferred** — Telling which process made a call needs an identity the stored calls do not
  carry; the exact match across every counter makes a false pass unlikely, and none has been seen
  (28 of 28 live matches, and the overlap guard refuses a call in two windows).
- **Cost later** — One call's price (cents) taken off a row, and the session's total short by it,
  with the row looking corroborated.
- **Trigger** — The next edit to `impliesAStoredState`, or a session whose changed rows add up to
  less than the price of its calls.

## The recompute tool's isolation level and per-session print have no test

- **What** — `planRecompute` reads in one repeatable-read, read-only transaction, and `applyPlan`
  reports each session as it commits (`onSessionApplied`, printed by `scripts/recompute-usage.ts`).
  No test checks either: that a write to the table mid-plan does not reach the plan, or that a
  session is reported after its commit and not before.
- **Why deferred** — The first needs a second connection changing a row between two of the plan's
  reads, and the second a hook at the commit; each is two statements in the code, and the
  compare-and-set test covers what a drifting row does at write time.
- **Cost later** — A regression to read committed lets a plan mix two moments of the table; a
  progress line printed before its commit hides where a failed run stopped.
- **Trigger** — The next edit to `planRecompute` or `applyPlan`, or the first real `--apply`.

## No engine-level guard on destructive agent actions

- **What** — The planning-tool research found nothing in the hub separating environments or gating
  destructive actions (dropping data, deleting branches, force pushes) for agents beyond each
  agent's tool list. A guard would sit in the hub's permission layer, not the planning tool. For
  git on GitHub this is partly overtaken: the git tools never force-push, never push to the default
  or a protected branch, delete a branch on GitHub only as a merged pull request's own head when
  pr_merge asked, and pushes, merges, pull requests, issues and the removal of a worktree holding
  unsaved work wait for the owner's approval unless the project is set to 'auto'
  (`worktrees/gated.ts`). Bash in a project workspace, and anything outside git, is still not gated.
- **Why deferred** — Not dire, and the owner's standing call is that non-dire security work is
  parked, not scoped into other work.
- **Cost later** — One agent with Bash and a bad step can destroy work the tools can't restore.
- **Trigger** — The first agent given write access to anything outside its own worktree or
  scratch database, or the execution tool's design reaching destructive steps.

## Nothing checks an approved lesson's end state

- **What** — The owner can approve a lesson and send it to an agent from the Lessons tab
  (`POST /lessons/:id/send`, `server/modules/board/lessonSend.ts`), and the agent is told to make the
  change and report back with evidence. Nothing checks the end state the lesson names: the owner
  reads the report and marks the lesson applied by hand, and nothing links the agent's report back
  to the lesson beyond the session the lesson names.
- **Why deferred** — The owner's call in the approved design (`docs/mockups/lessons-page.html`,
  "Why the agent cannot mark it applied"): applied means the end state was checked by someone other
  than the agent whose work it was, and no checker exists to do that yet.
- **Cost later** — Each sent lesson waits on the owner to read its session and mark it applied; a
  report that never comes leaves the lesson approved and sent with no reminder.
- **Trigger** — The first sent lesson whose session ended without a report, or the owner wanting
  a verifier to check a lesson's end state.

## Lesson write gaps from the foundation review

- **What** — Two gaps in `server/modules/board/lessons.ts`. (1) `moveLesson` overwrites
  `statusReason` and the reviewer on every move (an owner restore loses the archive reason; marking
  applied replaces the agent approver), so review history is lost. (2) Nothing writes `applied`
  plan links, and a lesson can be marked applied with none.
- **Why deferred** — No reader of lesson history exists yet; the review graded both should-fix or
  minor, not blockers.
- **Cost later** — Lost reasons can't be recovered.
- **Trigger** — The after action review applying a lesson, or the next edit to `moveLesson`.

## record_lesson and review_lesson descriptions miss rule items

- **What** — Against `.claude/rules/tool-descriptions.md`, in `server/modules/claude/tools/lessons.ts`:
  `cost`, `instanceTaskId` and `instanceSessionId` don't say what omitting them does, and the zod
  input refuses null although `shared/validation/Lesson.ts` accepts it; `instanceSessionId` doesn't
  say it is a UUID; record_lesson doesn't say the writer is never told the review's outcome (no path
  notifies it); "never deleted" in the tool, `Lesson.ts` and the migration header overclaims (the
  user delete cascades); "3 is the default"
  implies a setting; the reason field doesn't say approving clears a parked reason; whitespace-only
  text is refused unsaid.
- **Why deferred** — Wording and one null-handling mismatch; graded should-fix, no blocker.
- **Cost later** — An agent refused for passing null or a non-UUID, or waiting for a review answer
  that never comes.
- **Trigger** — The next edit to `tools/lessons.ts`, or the after action review tool calling
  record_lesson.

## Migration 62 notes from the foundation review

- **What** — `server/database/migrations/62-planning-foundation.ts`: the down drops every lesson,
  plan link, paragraph, measure, intent and budget without naming the loss (migration 55 names its
  losses); `boardPlans_intentMessage_fkey` takes a SHARE ROW EXCLUSIVE lock on `sessionMessages`
  while boardPlans is ACCESS EXCLUSIVE, so a migrate during live sessions waits behind transcript
  writes (fix: add it NOT VALID and validate separately, or migrate before serving); that key has no
  `userId`, so only `assertIntentMessage` keeps a plan's message inside its user; the step sets the
  deferred key's mode itself instead of asserting `condeferred`, so a change to INITIALLY IMMEDIATE
  would pass the step and then refuse real user deletes at COMMIT; `assertLink` in `plans.ts`
  interpolates the column name (a closed type today; a lookup to fixed SQL is safer).
- **Why deferred** — None ships wrong: boardPlans is small, no plan or user delete path exists, and
  every plan write goes through `assertReferences`.
- **Cost later** — A migrate under load stalls plan reads; a future plan-delete path gets its refusal
  at commit, not on the DELETE.
- **Trigger** — The first plan or user delete path, a new plan write path, or running migration 62
  against a database with live sessions.

## The Projects page's leftovers: stat strip, branch tag, rename and remove, accessibility, tests

- **What** — (1) The Library tab has no Project / Global / Available stat strip, and none of the
  mockup's All / Project / Global chips: the tab now lists the project's own items only, by
  Patrick's call, so a strip would read one number; a token total of the project's items is all it
  could add. (2) The header and rail show no git
  branch (projects do not store one). (3) A ready project cannot be renamed or removed: only a failed
  one has Remove, and there is no update hook in the client. (4) Accessibility, all should-fix for one
  owner on a mouse: an invalid focused `TextInput` shows no focus ring (`ui/TextInput.tsx`), the
  attach-failed strip is not a live region when it arrives, focus drops to the page when the
  attach strip buttons unmount, `text-faint` body text is about 3:1 on the rail and
  dialog (extends the contrast note above), the dialog's first focus lands on Close. (5) Test notes:
  `cache.ts` wiring beyond `upsertLatestRow` and an unparsable `updatedAt` are untested,
  `activityByProject` and the form's refusal paths have no test. (6) Closed: Talk to lead's focus
  went with the lead chat, and the Sessions tab takes it once and forgets the request.
  (7) The Inbox's `upsertEntry` has the same unguarded replace the library cache had. (8)
  `projects/createProject.ts` keeps every settled attach mutation in the query cache for the
  session, because its observer pins it; only a refusal needs to stay, so a successful attach
  should remove its mutation. (9) The New project dialog's busy lock has no way out if the POST
  never answers, as the request has no timeout (a timeout in `makeRequest`, or an unlock after a
  delay). (10) A 5xx on the attach reads "not confirmed, check before trying again" beside a Try
  again button, although retrying an attach is safe; and the composer hint "Enter new line · Ctrl +
  Enter sends" is hidden in a centre column under 700 px. (11) A small look the third visual review
  left against `docs/mockups/project-page.html`: the header forces Open in Editor onto a second row
  above 520 px, where the mockup wraps naturally, so at 2560 px the design's one-row header is a row
  taller. (12) Two older grips are still
  hand-written beside the shared `ui/Splitter`: the session pane's tree grip
  (`sessions/components/AgentPane.tsx` SplitGrip, in percent) and the text box grip
  (`ui/TextArea.tsx`); `ui/Splitter` has no user until one of them moves onto it. (13) The Library's bulk role edit
  of rules or runbooks still lets a project
  item be ticked; adding a role to it is refused by the server (409, its own message shown in the
  review), where the list could leave project items unticked.
- **Why deferred** — None ships wrong for the single owner; each is a small, separate change.
- **Cost later** — A typo'd project name stays; a keyboard or screen-reader user meets the gaps; a
  regression in the cache wiring or the rail's state priority passes the suite; a long session
  holds one small cached mutation per attach; a POST that hangs leaves the dialog shut only by a
  reload; a 5xx attach reads as riskier than it is; two grips drift from the shared splitter's
  keys and look; a bulk
  role edit that includes a project item is refused whole.
- **Trigger** — The first request to rename or remove a project, a second user, or the next edit to
  `projects/NewProjectDialog.tsx`, `projects/projectActivity.ts`, `projects/createProject.ts` or
  `makeRequest` in `library/api/http.tsx`; for (12), the next edit to `AgentPane.tsx` or
  `TextArea.tsx`'s grips; for
  (13), the next edit to `BulkItemEditor.tsx`.

## Decided lessons filter on the client

- **What** — The Inbox's Decided list reads every archived lesson (`GET /lessons?status=archived`)
  and keeps the ones with `reviewedByKind === 'owner'` on the client; the lessons route has no
  reviewer filter.
- **Why deferred** — Archived lessons are few today, and the filter is a backend route change owned
  by the backend session, not this client build.
- **Cost later** — One query param plus a where clause on `GET /lessons`, then the client drops its
  filter in `useDismissedLessons`.
- **Trigger** — Archived lessons passing about 200, or the next edit to the lessons route.

## A merged message row records one sender for all its messages

- **What** — `server/modules/sessions/turns.ts` starts a turn whose first message carries others as
  blocks of one message: an interrupt's (the hub's note, the messages the stopped turn never
  delivered, the new one) and a resume's (every message held while the session was paused,
  `releaseDeliveries`). The CLI stores that as one `sessionMessages` row, and the row records one
  sender, `fromSessionId`, the last message's (`register` notes `last.from` under the opening id).
  Who sent each earlier block is lost. This is the owner-typed-text class, third occurrence:
  phase 1 of the sequence engine judged the row whole, phase 3 judged each block but trusted the
  row's one sender for all of them (`git log --grep=sequence-engine`). The kill is a sender per
  block: each carried message keeps its sender to the stored row (a `blockSenders` list beside
  `fromSessionId`, or one row per carried message), and `transcript.ts` labels and the planning
  quote checks read it. Until then the quote checks (`planning/quotes.ts` `findOwnerQuote`, through
  `transcript.ts` `typedWords`) skip any row
  that merged more than one message (`transcript.ts` `mergedRow`), and the same rule judges the
  opening message of a running turn (`sessions/openingMessage.ts`), and the transcript still labels every block of such a row with the
  last sender. Item (3) of "Loose ends from Pause" is the same producer.
- **Why deferred** — The kill needs a migration and a change to how the session store writes the
  sender (`claude/sessionStore.ts` notes one sender per message id), across every path that starts a
  turn with carried messages; the guard closes the one place a wrong sender grants anything (a quote
  taken as the owner's intent) for the cost of refusing quotes from those
  rare rows.
- **Cost later** — An owner's words sent as an interrupt that carried other messages, or
  released after a pause, cannot be quoted: the planner must ask for them again. A transcript shows a
  carried dispatcher's or child's text as the owner's (or as the last sender's). Fix: a migration for
  the per-block senders, `register` passing each carried message's sender with its block, the
  session store writing them, and `mergedRow` replaced by a per-block sender check.
- **Trigger** — A planner refused a quote the owner typed into an interrupt or during a pause, a
  transcript seen labelling a carried message with the wrong sender, a new check that trusts a
  stored row's sender, or the next change to how `releaseDeliveries` or an interrupt builds a
  turn's first message.

## Planning engine review notes

- **What** — Notes from the four sequence-engine review rounds, none a blocker:
  `findOwnerQuote` answers yes or no on whether a phrase of three or more words appears in any of the
  owner's sessions, including ones the agent can't see; `findOwn` scopes plan sessions by user and
  agent, not run, so a second run of the same agent in another project checks R4 paths and files the
  approval card against its own run's project; the run's project lookup is written three times
  (`planning/sessions.ts`, `finish.ts`, `checks.ts`) and stored JSON is cast (`as StoredIntent`,
  `as OverlapAnswer`) where neighbours `v.parse`; `answeredIn` is repeated in
  `planning/rapid.ts` to dodge an import cycle; the O1 overlap flags are read outside the answer's
  transaction, so a plan created in that window goes unflagged until the next read; the hub's
  auto-queue history line credits the hub when an editor removed the last dependency; changing the
  dependency-gate setting doesn't re-check cards already waiting; `pathsOverlap` doesn't collapse
  `a//b`; `boardWake.ts` `wakePlanWatchers` runs `planWatchers` and `heldPlanners` in one
  `Promise.all`, so a failure in either drops both; `plan-tools.test.ts` ~698 says the run "watches
  the plan it waited on" (it no longer does) and pins no negative case (a card change in a held plan
  wakes nothing; a committed or abandoned session isn't woken); a message sent into a turn that is
  already running is stored as a queued-command entry that neither quote check reads
  (`planning/quotes.ts`), so an owner message sent mid-turn cannot be quoted, stored or not
  (the plan tool descriptions say so; the fix reads `attachment` entries of type `queued_command`
  as messages and keeps every message handed to the running turn in
  `sessions/openingMessage.ts`, not only the first).
- **Why deferred** — None ships wrong or breaks the build; each was graded should-fix or minor, and
  the delivery rule keeps notes out of fix rounds.
- **Cost later** — Small each; the run-scoping one files a card in the wrong project if an agent
  plans from two projects at once.
- **Trigger** — The next edit to `server/modules/planning/`, an agent planning across two projects,
  or the smoke test hitting any of them.

## Project-scoped rules: server leftovers

- **What** — Four gaps the server build of project rules and runbooks left (commit d37b052).
  (i) Two saves that race can leave a hand link on a project item: the agent save checks
  `assertNotProjectItems` without locking the rule or runbook row, so an item made a project item
  between that check and the agent's commit keeps the link. Sessions are unaffected (the resolver
  ignores any link a project item has); the agent's `ruleIds` or `runbookIds` shows it.
  (ii) `GET /roles/:id/join-preview` for a project item answers 404 "No such rule" instead of
  saying a project item takes no roles. (iii) `read_agent` lists the agent's global items only and
  does not mention the project items its sessions get. (iv) No test covers the library note when a
  session changes project mid-conversation (the note `sessions/libraryDelivery.ts` builds after
  `change_project`).
- **Why deferred** — None changes what a session gets: (i) is a stray row the resolver ignores,
  (ii) is unreachable from the client (the editor hides roles on a project item), (iii) leaves an
  agent less informed, not misinformed about its global items, and (iv) is a test gap on code the
  move test exercises in part. Each wants its own small change against server code this client
  round does not touch.
- **Cost later** — (i) a phantom link the agent's page lists and a later save may refuse (a
  `SELECT ... FOR UPDATE` on the item in the agent save, plus a race test); (ii) a misleading
  refusal for any future caller; (iii) an agent asking why a project rule appeared; (iv) a
  regression in the note on a move ships unseen.
- **Trigger** — (i) the first report of a phantom link on a project item, or the next change to
  the agent save (`library/agents.ts`); (ii) the next edit to join-preview; (iii) the next edit to
  `read_agent` (`claude/tools/readAgent.ts`); (iv) the next edit to `sessions/libraryDelivery.ts`'s
  note or to `claude/tools/changeProject.ts`.

## Project rules: review notes

- **What** — Notes the seven-seat review of the project rules and runbooks build left (commits
  d37b052 and 1fb5c71), none a blocker. Each item has its own trigger below.
  (1) Moving a global item into a project while an agent excludes it is refused with "Detach it from
  them first", but the item page cannot show which agent excludes it (`ItemSide` lists only the
  agents that get the item), and the editor does not warn before Save that hand attachments block
  the move.
  (2) Saving a new project item from the project's Library tab lands on the Library page with no way
  back to the project (`go()` drops `projectId`).
  (3) The notice that a move into a project clears the item's roles shows only for a saved global
  item and does not name the roles; a stale `?projectId=` reads "No such project" without saying to
  change the Project field.
  (4) The Library page's own New ignores the active "Show rules from" project scope, so a rule made
  while ai-hub is picked starts global.
  (5) Accessibility: the `Splitter`'s resting grip is about 1.2:1 against the panel (the composer's
  grip has the same style); a double-click reset has no keyboard equivalent (Enter could reset);
  modifier keys such as Alt+Left are swallowed by its key handler; the hit target is 9 px; pointer
  down takes any mouse button; the locked checkbox's explanation lives only in a tooltip on a
  disabled control; the editor's notice that Roles swapped for Project is not announced; the remove
  dialog's counts load after it opens.
  (6) Migration 65's chain-test step never runs the down over an item that has a project (wants a
  `beforeDown` that sets `projectId` outside a probe and an `afterDown` that checks both rows
  survive); the down does not log how many items lost their project or say to deploy the older code
  first; the header's claim that a project item reaches no agent can be false while a racing hand
  link exists (item (i) of "Project-scoped rules: server leftovers").
  (7) Test gaps: the refusal table has no runbook rows (runbook create with roles, update from
  attached or excluded, bulk roles, `write_runbook`'s project refusal); nothing tests that
  `continueSession` passes `session.projectId`, or that the `change_project` swap keeps or drops
  project items on the next message (the library note on a move is item (iv) of the server
  leftovers); `read_rule` and `read_runbook`'s project text, and the context breakdown of a project
  session, are untested; the `Splitter` test is labelled High tier though it is layout (Low) and its
  pointer wiring is untested; the `ProjectsPage` test pins request counts.
  (8) Code notes: (a) a message that arrives in the last seconds of a turn that calls
  `change_project` can get the old project's relevance rule or note once (`dispatch.ts` hand-over
  against prepare); (b) `assertProjectOwned` is a plain count, so a project deleted mid-save answers
  500 instead of 404, and its header comment claims more; (c) `loadRelevanceRules` re-reads rows
  `readLibrary` just loaded, two extra queries per message; (d) a pending change request saved
  before migration 65 has no `projectId` in its base, so a later move into a project does not mark
  it stale; (e) a GLOB or RELEVANCE rule already injected stays in the conversation after
  `change_project`, and nothing tells the agent it no longer applies (the same class exists for a
  detached global rule).
  (9) Visual: the project Library's sort row lacks the mockup's "Sort" label; plan names truncate in
  the narrow plan strip; the phone nav clips "Library" to "Li" (global chrome, not this build).
- **Why deferred** — None ships wrong for the single owner or breaks the build: each is a confusing
  message, a missing link back, a test gap, a one-message race, two extra queries, or a small look,
  and the delivery rule keeps notes out of fix rounds.
- **Cost later** — (1)-(4) an owner who hits a refusal or loses his place has to work out the next
  step; (5) a keyboard or low-vision user meets each gap; (6) a broken down migration for project
  items ships unseen, and a rollback loses projects silently; (7) a regression in runbook refusals,
  a session's project on continue, or the swap ships unseen; (8a) one message gets the wrong
  project's rule, (8b) a misleading 500, (8c) per-message query cost, (8d) an approved change can
  undo a move, (8e) an agent keeps following a rule that no longer applies; (9) small looks against
  the mockup.
- **Trigger** — (1) the next edit to `ItemEditor` or `ItemSide`, or a report of the refusal
  confusing him; (2) the next edit to `ItemEditor`'s `onCreated` or the New flow; (3) the next edit
  to `ItemEditor`'s `RolesField` or `ProjectField`; (4) the next edit to `LibrarySidebar`'s
  `ScopePicker`; (5) the next edit to `ui/Splitter.tsx`, or the touch and accessibility pass; (6)
  the next edit to migration 65's step (`server/migration-tests/steps/65-project-library.ts`), or
  the first rollback of migration 65; (7) the next edit to `dispatch.ts`'s `continueSession` or
  `change_project` handling, or to the refusal paths in `library/projectItems.ts`; (8a) and (8c) the
  next edit to `dispatch.ts`'s message path, (8b) the next edit to `projectItems.ts`, (8d) the first
  report of a stale approved change, (8e) the first `change_project` used in a real project
  session; (9) the next edit to `ProjectLibrary`'s sort bar or to the phone nav.

## The canvas camera's refit: three small gaps

- **What** — The refit added in 2c16e81 (`components/canvas/useCanvasCamera.ts`: fit again when the
  frame resizes, until the user moves the camera) has three gaps the code review found. (1) An
  auto-fit calls `show`, which fires `onViewChange` like a user move, so `OrgPage` stores it as a
  saved view (`OrgPage.tsx` `cameras.current[view]`); after a trip to another Org view and back, the
  canvas remounts with that saved view, stops refitting, and a window resize leaves it stale until
  Fit is pressed. (2) A pan or zoom made on an empty or loading canvas disarms the refit, so the
  first fit when items arrive is never followed by a refit. (3) The fit-or-keep state machine
  (`fitted`, `follows`, `framedAt`, `initialView`) has no test.
- **Why deferred** — (1) shows only on the Org page after switching views and resizing, and Fit
  fixes it. Fixing (1) means deciding what a saved view stores (a fitted flag), a
  change to what `OrgPage` persists.
- **Cost later** — A chart left at an old size after a window resize on the Org page; an unnoticed
  regression of which actions count as a user move.
- **Trigger** — The next edit to `useCanvasCamera.ts` or `OrgPage.tsx`'s camera cache, or a report
  of a chart not refitting after a view switch.

## Phase 6 review notes: the in-flight quote link

- **What** — From the phase 6 code and security reviews, none a blocker. A plan row is written
  `quoted` with `intentMessageId` null until `linkIntentMessages` (`planning/lookups.ts`) finds the
  stored row on a later turn end; a crash or lost message mid-turn leaves it unlinked for good, and
  the select-then-write takes no lock (an owner edit to `intentSource` in between can pair a link with
  a non-quoted plan; one throw stops the loop; two overlapping turn ends write twice). The function
  runs on every turn end of every session, joining on `answer->>'messageUuid'` with no index.
  `WAIT_TEXT` (`claude/tools/planning.ts`) and `WAIT_NAMES` (`planning/sessions.ts`) are one map
  twice. `plan-tools.test.ts`'s `eventually` repeats `until` and real-time polls. Untested:
  `forgetOpening`'s id guard, an interrupt- or resume-started turn quoting the owner, a non-lead
  agent session as a first message's sender, and the `command` wait's wake.
- **Why deferred** — The quote itself is checked against the hub's copy, so intent is never forged;
  only the provenance link is lost. The delivery rule keeps notes out of fix rounds.
- **Cost later** — An unlinked quoted plan breaks the board's "quoted needs a message id" reading for
  anything that later trusts it; the uuid join grows with every turn end.
- **Trigger** — Anything that reads `intentMessageId` to show or verify a plan's source, a turn-end
  measurement showing `linkIntentMessages` in the profile, or the next edit to
  `planning/lookups.ts` `linkIntentMessages`.

## Creating an MCP server must offer "requires secret"

- **What** — The MCP section does not exist yet, and neither does an MCP group of secrets: the
  secrets store has three kinds (model, git, project) and no way for anything to declare that it
  needs a credential. When the MCP section is built, its create and edit flow needs a "requires
  secret" option, and the Secrets page must then grow an MCP group: each server that requires a
  secret listed there, with a Required card until a credential is saved, and the same flow taking
  the credential in place so nobody leaves the page to add it. The server side needs a new secret
  kind (or a link from the server's row to a secret) and the hub loading that secret when it starts
  the server, so it never reaches the agent. Servers that need no credential never appear in the
  group.
- **Why deferred** — There is no MCP section to put the option in, and no MCP server for a group to
  list: the one server agents get is the hub's in-process one, which needs no credential.
- **Cost later** — Without the flag, a server that needs a credential is invisible to the Secrets
  page, and its credential ends up in the server's own config in plain text or back in the root
  `.env`, which is the thing the Secrets page exists to end.
- **Trigger** — The first MCP server create or edit form being built, or the first MCP server that
  is not the hub's in-process one (the sandbox entry above names the same event).

## Redaction catches only the secret values the hub holds

- **What** — Every secret value the secrets store holds for a user (a project variable marked plain
  is configuration, not a secret, and is left as written) is scrubbed by exact match from session
  transcripts, session events and the agent's stderr before they are stored or sent to the client
  (`server/modules/secrets/redact.ts`; its own limits are the entry below). A credential
  the hub does not hold (a token an agent finds in a file, a key pasted into chat) passes through.
  Catching those means guessing by pattern: known prefixes (`sk-`, `ghp_`, `AKIA`), private key
  blocks, long high-entropy strings.
- **Why deferred** — A pattern scanner is a heuristic, not a guarantee. It masks commit hashes,
  UUIDs and checksums, and misses custom formats, so shipping it beside the exact-match pass would
  read as a promise it cannot keep. Choosing a scanner and judging its false positives needs real
  transcripts.
- **Cost later** — A credential an agent finds stays in a stored transcript in plain text and shows
  on the Projects page. Masking afterward means rewriting stored rows.
- **Trigger** — A real credential seen in a stored transcript, or a second user, whichever comes
  first.

## What the exact-match redaction cannot catch

- **What** — `server/modules/secrets/redact.ts` scrubs a user's stored values from a turn's
  transcript (both ways), its events (streamed deltas included, split values held back), a run's
  reply, a reloaded transcript, a new session's title and the agent process's stderr in the log.
  It does not catch: a value shorter than 8 characters after trimming (skipped on purpose, so a
  port or a short word does not wreck ordinary text); a transformed value (base64, hex, URL- or
  JSON-escaped, split into pieces by the model, reversed, its case changed); a value saved after the
  turn it appears in had started (scrubbed from the next turn and every reload, not from that
  turn's live events); text agents write through hub tools into the board, the library or plans
  (stored as written); and a session's title the owner renames to hold a value. Transcripts stored
  before the pass existed are scrubbed when read, not rewritten.
- **Why deferred** — Each needs a different mechanism (decoding guesses, a scrub on every hub-tool
  write, a rewrite of stored rows), and none has a seen case; the exact pass covers every path a
  turn's own text takes, which is where values appear.
- **Cost later** — A value in one of those forms stays in a stored row or on screen in plain text;
  fixing it afterward means rewriting stored rows as well as adding the scrub.
- **Trigger** — A real value found in a stored row or a pushed event in one of these forms, a hub
  tool added that stores agent text a person reads, or a second user.

## No automatic failover when an account is rate limited

- **What** — A turn runs on the one account its session resolves (pin, ancestor's pin, project,
  default). When that account hits its plan's limit, the turn fails or waits as the CLI decides; the
  hub does not retry it on another account, and the session keeps resolving to the limited one.
- **Why deferred** — Failing over decides which account a user's work is billed to without them,
  and moves the session's prompt cache (the entry below); which accounts may stand in for which is
  a choice about accounts and limits nobody has made.
- **Cost later** — A limited account stops every session that resolves to it until its window
  resets or the owner pins those sessions elsewhere by hand (PATCH /sessions/:id/account).
- **Trigger** — A turn seen failing on a limit while another of the owner's accounts had room, or
  the owner asking for failover.

## The first turn after an account switch starts with a cold prompt cache

- **What** — The prompt cache lives with the account. A session whose account changes between turns
  (a pin, a project's account, a new default) sends its whole conversation uncached on the next
  turn, and the cache-miss notice (`cacheMiss.ts`) may report it as unexplained.
- **Why deferred** — Inherent to running on another account; the only fixes are telling the owner
  before they switch, or labelling the miss, and neither has been asked for.
- **Cost later** — One full-price turn per switch per session, more on a long conversation; a
  cache-miss notice the owner may chase for nothing.
- **Trigger** — A cache-miss notice traced to an account switch, or the session UI's account picker
  being built (the place to warn).

## Secrets and accounts: performance notes from the review

- **What** — Six costs that grow with a user's data, none measured: (1) an account change (a new
  default, a project moved, a rename, a delete, a token removed) resolves every session the user
  has through the recursive walk (`sessions/account.ts` allEffectiveAccounts, called by
  `sessions/sessionAccount.ts` sessionsResolving and pushResolving) to pick the ones it moved, then
  re-reads those for their views (`sessions/sessions.ts` publishSessionsUpdated, batches of 200,
  not awaited); (2) every turn opens the account's token and the project's secrets twice, once for
  the scrubbing set (`secrets/store.ts` redactionEntries, which opens every secret the user has)
  and once to use them (readSecret, projectEnvironment), and a project with N secrets sends N
  "row updated" pushes per turn; (3) `deep()` in `secrets/redact.ts` allocates a copy of every
  object it walks, and a resume scrubs the whole stored transcript on its way back to the CLI
  (`claude/turnAccess.ts` redactingStore.load); (4) the account and secret views match rows with
  `find` and `filter` per row (`secrets/accounts.ts` viewsOf, `secrets/store.ts` secretViews);
  (5) the delete check's session count ORs an id with a subquery over usage
  (`secrets/accounts.ts` sessionCounts), which no single index serves; (6) the walk resolves each
  session on its own, so siblings walk their shared ancestors again.
- **Why deferred** — A user today has tens of sessions and a handful of secrets, where each of these
  is a few milliseconds; fixing them (a walk that resolves a tree once, one read of the secrets per
  turn shared by the scrub and the environment, one batched push, maps instead of scans) changes
  the shape of the account resolution and the turn's start, which is a design change with no
  measurement asking for it.
- **Cost later** — An account change that takes seconds and floods the socket for a user with
  thousands of sessions; a turn start that grows with every secret saved; a resume of a long
  session that spends its first second scrubbing.
- **Trigger** — A user with thousands of sessions, any measured slow account change or turn start,
  or dispatch chains of hundreds of levels (for (6)).

## Secrets: redaction gaps from the review

- **What** — Five ways a value or ordinary text is handled worse than it should be: (1) a session's
  title is scrubbed when the session is made (`sessions/dispatch.ts`) but not when it is read, so a
  title stored before the value was saved, or one the owner typed it into, shows it; (2)
  `secrets/store.ts` redactionEntries leaves out a row that will not open, so a changed
  SECRETS_ENCRYPTION_KEY quietly stops scrubbing that value from every transcript read back; (3)
  the scrubbing set and the injected environment come from two reads at the turn's start
  (`claude/execute.ts`), so a project secret saved between them reaches the agent but is not
  scrubbed from that turn; (4) `secrets/userRedactor.ts` keeps the last set loaded per user, and two
  loads that race can leave the older one in place, which `sessions/noting.ts` then scrubs with
  until the next load; (5) a short common value saved as a secret (a password like `postgres`, at
  the 8-character floor) is replaced in every transcript stored after it, so ordinary text that
  happens to match is lost from those rows for good, even once the secret is deleted.
- **Why deferred** — None has a seen case. (1) and (2) need a decision about what a read does when
  scrubbing cannot be trusted (refuse, flag, or show); (3) and (4) need the turn's secrets read once
  and versioned; (5) needs a rule about which values are worth scrubbing beyond length, which is the
  pattern question the entry "Redaction catches only the secret values the hub holds" defers.
- **Cost later** — A value shown in a session list or a reloaded transcript; ordinary text in stored
  rows replaced by a secret's name with no way back.
- **Trigger** — A key rotation or a changed SECRETS_ENCRYPTION_KEY, a value seen in a title or a
  reloaded transcript, a secret saved mid-turn being reported, or a second user.

## Secrets and accounts: code notes from the review

- **What** — Seven small defects: (1) `secrets/store.ts` readSecret awaits its lastUsedAt stamp, so
  a failed stamp fails the turn or the clone that only wanted the value; (2)
  `sessions/account.ts` defaultAccountToken restates the SQL fallback (default first, else the
  oldest) in JavaScript instead of reusing the walk's; (3) rows read with VIEW_ATTRIBUTES (no
  ciphertext) are typed as whole Secret rows, so the type allows reading a field that is not there;
  (4) `secrets/accounts.ts` lockAccounts is the fifth hand-written advisory lock
  (`org/org.ts`, `board/tasks.ts`, `board/plans.ts`, `database/migration-utils.ts`); (5) the import
  answers a repeated variable with "Listed more than once; only the first was used" even when the
  first copy was rejected and nothing was used (`secrets/import.ts`); (6) nothing caps the total
  size of a project's secrets, each up to 32 KiB, so enough of them make the agent's exec fail with
  E2BIG; (7) a turn on another user's session id reads, and stamps, the caller's own token before
  claimSession refuses the id (`claude/execute.ts`).
- **Why deferred** — Each is a wrong detail with no seen failure: (1) needs a database error at the
  stamp, (6) needs well over a megabyte of variables, (7) changes only the caller's own lastUsedAt.
  They are cheap but each touches a different file the client round is not in.
- **Cost later** — A turn failed by bookkeeping; a misleading import message; a project whose agent
  cannot start, with an exec error that names no secret.
- **Trigger** — The next change to readSecret, the import or the advisory locks; a project with more
  than 50 secrets; a turn failing on a lastUsedAt write.

## Secrets migrations 67 and 68: notes from the review

- **What** — (1) The database does not hold an account's secret to kind 'model':
  `accounts_secret_fkey` names (id, userId) only, so a row written around the store could point an
  account at a git or project secret, whose value would then run turns; (2) migration 68 adds the
  column, its key and its index in one transaction, holding an ACCESS EXCLUSIVE lock on sessions
  while the key is checked and the index is built over every row; (3) 70's down drops every pin,
  with no refusal while pins exist.
- **Why deferred** — (1) Only the store writes accounts.secretId and it writes model secrets only;
  a kind check needs the kind on the key (a composite key with a constant) or a trigger. (2) The
  sessions table is small and the hub is stopped to migrate (67's header). (3) A pin is the owner's
  choice to redo, not data that cannot be recreated.
- **Cost later** — (1) A hand-edited row running turns on the wrong credential; (2) a long lock on a
  large sessions table; (3) every pin lost on a rollback, to be set again by hand.
- **Trigger** — A second writer of accounts.secretId, a sessions table past a million rows or a
  migration run with the hub up, or a rollback of 70 on a database with pins.

## Secrets: test gaps the review listed and the fix round did not close

- **What** — Untested: the scrub of message and thinking entries of old rows on reload
  (`sessions/transcript.ts`; tool labels and outputs of old rows are tested), the title scrub
  (`sessions/dispatch.ts`), the messageDelivered words (`sessions/noting.ts`), thinking deltas
  through the block stream, a turn cancelled mid-block (one whose stream dies is tested),
  `secrets/store.ts` redactionEntries on its own, `guarded`'s generic branch, the import table's
  remaining rows, the allowed side of delete-in-use (a git token with no GitHub project, a model
  secret no account runs on), projectEnvironment stamping lastUsedAt, and the full constraint list
  in the 69 step. Weak: `accounts.test.ts` checks only that the Test's spawn hook is a function,
  and `agent-env.test.ts`'s HOME check would pass without the reserved-name filter, since the
  hub's own HOME is set after the project's variables (the planted loader and runtime names beside
  it are what prove the filter).
- **Why deferred** — The fix round closed the gaps a reviewer graded as tests that cannot fail;
  these pass a test that exists elsewhere or guard paths with no seen defect.
- **Cost later** — A regression in one of these paths ships unseen until a value shows somewhere.
- **Trigger** — The next change to any of those paths (the test lands with it), or a value seen
  where one of them should have scrubbed it.

## The shared Checkbox's unticked edge is about 2.8:1, under the 3:1 a control's edge needs

- **What** — `client/src/components/ui/Checkbox.tsx` draws an unticked box as a 1.5px `ring-faint`
  (`#5d636b`) edge, which measures about 2.8:1 against the dialog and panel surfaces it sits on; a
  control's boundary needs 3:1 (WCAG 1.4.11). The import dialog (`secrets/components/ImportDialog.tsx`)
  works around it by passing `ring-dim!` (`#8b9199`, the dimmer text colour) on its unticked boxes;
  every other Checkbox in the app still draws the faint edge.
- **Why deferred** — The fix is one token in the atom, but it changes the look of every attach
  list (the Library's agent tabs, bulk edit, the project and role pickers), and that is a design call
  for the owner, not a side effect of the Secrets section.
- **Cost later** — Until then an unticked box is hard to see for a low-vision owner everywhere but
  the import dialog, and the dialog's override has to be removed by hand when the atom changes.
- **Trigger** — The next change to `Checkbox.tsx`, an accessibility review of any attach list, or
  the owner approving the brighter edge.

## The Claude token check crashes the hub when the default account's token is refused

- **What** — `server/modules/claude/tokenMeter.ts` `measureTokens` starts `sdkPrefix(token)` and
  awaits it only after other awaits. When the CLI refuses the token (seen live with a sample token
  on the default account), that prefix promise rejects while nothing is awaiting it, the rejection
  is unhandled (`Context usage reported no system_prompt row`, line 59), and the server process
  exits. `measureMissing` re-measures every unmeasured agent at boot, so the hub then crash-loops on
  start until the default account's token works or is removed. Reproduced on the secrets-section
  worktree stack by creating one agent while the default account held a refused token.
- **Why deferred** — It is server code, outside the client round that found it; the server's fix
  round owns it.
- **Cost later** — A user who pastes a wrong or revoked token into the default account and creates
  or edits an agent takes the whole hub down, and it will not start again on its own.
- **Trigger** — The next server fix round on the secrets branch (graded blocker: the hub stops
  running), or the next edit to `tokenMeter.ts`.

## The secrets change log names no one, and a refused Test says no more than "refused"

- **What** — `SecretEventView` (`shared/validation/Secret.ts`) has no actor (the signed-in user's
  own name is at `GET /api/v1/auth/me`), so every line of the change log reads "You …" with a person
  mark instead of the mockup's "Patrick …" with initials. A token Test answers only
  `testResult: 'refused'`, so the card says "Refused: Claude did not accept the token" where the
  mockup shows the service's own reason ("GitHub says the token is revoked").
- **Why deferred** — One user writes every line today, so "You" is true; the reason text needs the
  server to keep what the check was told, which is a contract change for the server round.
- **Cost later** — With a second user the log cannot say who changed what without an `actorId`
  column (a migration and a backfill to the owner); a refused token's cause takes a manual check.
- **Trigger** — A second user, or the server adding a test
  reason or an actor to the secrets views.

## Shared atoms' contrast: field edges, faint text and the unticked Checkbox

- **What** — The Secrets client round fixed the contrast of what it adds and left the shared atoms
  as they are. Measured on the dialog and panel surfaces: `TextInput` and the other field edges
  (`ring-line`, the `fieldSurface` hairline) are 1.2 to 1.4:1 where a control's boundary needs 3:1
  (WCAG 1.4.11); `text-faint` is about 3:1 where informative text needs 4.5:1 (the
  `FilterChip` count, the `Field` "optional" mark, `Menu` and `Combobox` secondary text, a
  `CollapsibleGroupHeader` count unless `countTone="dim"` is passed, placeholders); the unticked
  `Checkbox` ring is 2.9 to 3.25:1 (the Checkbox entry below has the import dialog's `ring-dim!`
  workaround). The Secrets pages pass `text-dim` for their own hints, counts and option details.
- **Why deferred** — The fix is a handful of tokens in the atoms, but it changes the look of every
  form, filter row and attach list in the app, which is a design call for the owner and a sweep
  across every screen, not a side effect of one section.
- **Cost later** — Until then a low-vision owner cannot see where a field starts or an unticked box
  is, anywhere in the app, and every new screen copies the faint pattern; each page-level
  `text-dim` override has to be removed by hand when the atoms change.
- **Trigger** — The next change to `TextInput.tsx`, `Field.tsx`, `FilterChip.tsx`, `Checkbox.tsx`
  or `styles/index.css` colour tokens, an accessibility pass over any form, or the owner approving
  a brighter field edge.

## Secrets client: code notes from the fix round

- **What** — (1) The account dialog judges its Save against the account as it opened (so a
  rename-only Save never sends a project list), but its project picker is not refreshed by a push
  while it is open: when the owner does change the project set, Save sends the set as picked from
  the older list and can take a project that moved onto the account meanwhile off again. (2)
  `parseEnvFile` (`secrets/logic/envFile.ts`) rescans the whole body for each line of a quoted value
  that never closes, so a large file with one unclosed quote is quadratic; the import dialog parses
  once per change of the text (`useMemo`), which does not change the cost of one parse. (3)
  `leadWanted` (`projects/ProjectsPage.tsx`) is never cleared once set, so a later visit to
  Overview starts a lead session the owner did not ask for again. (4) The Edit dialog sends a
  whitespace-only New value as a replacement, where Replace and Add refuse it.
- **Why deferred** — None has a seen defect with one user: (1) needs two windows editing one
  account's projects at once, (2) needs a pasted file of many thousands of lines with a broken
  quote, (3) needs a second visit, and (4) needs the owner to type only spaces.
- **Cost later** — (1) moves a project back silently; (2) freezes the dialog while it parses; (3) a
  surprise session; (4) a secret replaced by blanks, which breaks whatever reads it.
- **Trigger** — The next change to the account dialog's project field, to `parseEnvFile`, to the
  Projects page's lead-session effect, or to the Edit dialog's patch.

## Secrets client: UX minors from the review

- **What** — (1) The Credentials section's load failure has no retry button (the Secrets page has
  one). (2) "Make default" on an account card says nothing about which projects change (the ones
  following the default). (3) Remove token takes effect at once while the rest of the account dialog
  waits for Save, so the dialog holds two kinds of change. (4) An expiry is only a reminder (nothing
  stops using an expired secret) and the dialogs do not say so. (5) "Import .env" is on the page
  header and again on the project zone. (6) "Follow project" reads wrongly on a child session,
  whose picker already says "the session above". (7) A retired session still gets the account
  picker. (8) The account tag on a session row has no tooltip on touch.
- **Why deferred** — Each is wording or placement a reviewer rated below a blocker; none loses data
  or blocks a task.
- **Cost later** — A few more questions to the owner and a few wrong guesses about what a button
  moves; (3) can leave the owner believing a token is still saved until they read the card.
- **Trigger** — The next change to the account dialog, the account card, the session account
  picker or the session row's tag, or the owner's next click-through of those screens.

## Secrets client: accessibility minors from the review

- **What** — (1) Field errors are not tied to their field with `aria-describedby`. (2) A group header
  (`CollapsibleGroupHeader`) and the "Nothing matches" line are `role="row"` with no cells inside the
  Secrets table, so assistive technology reads rows with no cells. (3) The dialogs have no initial focus
  beyond Radix's default first control. (4) The project chip's remove button is 16 px. (5) Heading
  levels skip (the zone headers, the h3 and h4 under them). (6) The disabled Account item in the
  Settings sidebar keeps its reason in a tooltip that a phone never shows.
- **Why deferred** — Each is graded below blocker (the controls work from the keyboard and read in a
  screen reader's tree); (1) and (4) touch shared atoms.
- **Cost later** — A screen reader user hears an error without knowing its field; a touch user
  misses a 16 px target.
- **Trigger** — The next change to `dialogParts.tsx`, `AccountDialog.tsx`'s chips, the zone
  headers or `SettingsLayout.tsx`, or an accessibility review of the Secrets page.

## Secrets client: visual minors from the review

- **What** — The project groups on the Secrets page are ordered by project id, not by what needs
  attention first, and a few strings on the account cards read differently from the boards ("No
  project runs on it yet…", "Last used", the Default badge's place). The owner asked for Remove
  token, the "sessions on it now" block and the account tag on the project rail, which the boards do
  not show; they are intended deviations.
- **Why deferred** — Taste calls that the owner has not made; no defect.
- **Cost later** — A second look when the owner compares the page to the boards.
- **Trigger** — The owner's next visual pass over Settings › Secrets.

## Secrets client: test gaps the fix round did not close

- **What** — Untested: the secrets socket's other frames (a pushed project or session landing on an
  account card or in the account dialog's live sessions), the reload of the projects list after a
  socket gap (`useSecretsSocket`; the harness's socket cannot close and reopen inside one second),
  the Library deep link and the unknown-section
  redirect on the Projects page, and the `/settings` redirect to Limits. The new account push is tested at both ends; the plan meters' account names after an
  account write are not.
- **Why deferred** — Each guards a path with no seen defect; the flows that carry the money and the
  secrets are covered.
- **Cost later** — A regression in one of these ships unseen until the owner sees a stale card or a
  wrong redirect.
- **Trigger** — The next change to `useSecretsSocket.ts`, `SessionAccountPicker.tsx`,
  `router.tsx` or `planLimits.tsx`.

## The Git access card does not list the token permissions the git tools need

- **What** — The GitHub token card (Settings › Secrets and the project's credentials) says nothing of
  what the git tools need on a fine-grained token: Contents, Pull requests and Issues read and write;
  Checks, Commit statuses and Actions read; Actions write as well for `ci_rerun_failed`; Metadata
  read (always on). A missing one shows only when an agent's call is refused (`github/client.ts`
  names the permission GitHub reports in `x-accepted-github-permissions`).
- **Why deferred** — Client work, outside the git tools task.
- **Cost later** — The owner learns each missing permission from a refused agent call, one at a time.
- **Trigger** — The next change to the GitHub token card or its Test.

## Worktrees: the hub-owned repository and what a worktree session can read

- **What** — Worktrees are checked out of a hub-owned bare repository per project
  (`WORKTREES_ROOT/.repos/<projectId>.git`, fetched from GitHub), not of the project's workspace,
  whose `.git` any agent working in the project can write (decided: hostile config and hooks there
  cannot be fully neutralised by `-c` overrides; `git log --grep=worktree`). Costs: a second copy
  of every project's history on disk; a fetch of every branch on every `worktree_create`,
  `git_sync`, `git_push` and `worktree_remove`, again right before any removal deletes (the merge
  clean-up, the reconcile pass and the owner's removal included), and at most once a minute per
  project in the reconcile pass (at the hub's start, every 5 minutes, and after each run of a
  session that has a worktree), each followed, for a project on the hub's layout, by an
  `ls-remote` for GitHub's default branch and a checkout of it into the shared folder
  (`worktrees/fetch.ts fetchRepo`). Work shows in the shared folder once it is on the default
  branch as the hub last fetched it (or, with no GitHub repository, once git_merge lands it).
  Every worktree's local branch and commits live in that one bare repository, which the sandbox
  mounts whole and read-only beside a worktree and beside the shared folder, so every session of
  the project can read every branch, other sessions' committed but unpushed work included, and
  the other worktrees' metadata (their HEAD and index); only their uncommitted files, in their own
  folders, are out of reach.
- **Why deferred** — The exposure is read-only and stays inside one user's own project; a linked
  object store (alternates into the workspace) would read objects an agent can write, and hiding
  other sessions' branches needs a repository per worktree.
- **Cost later** — Disk use doubling for large repositories; mounting only the worktree's own
  metadata needs a per-worktree common-dir layout.
- **Trigger** — A repository over a few GB, or a project whose sessions must not see each other's
  branches.

## Worktrees: loose ends from building the git tools

- **What** — (1) A gated action approved in the Inbox runs inside the approval's database
  transaction (`library/changes.ts approveChange`), so a push or merge holds a connection while it
  runs. An approval of `issue_create` that failed after GitHub made the issue finds it again on a
  retry by the request's key in its body, through GitHub's search and then among the 300 newest
  issues, so a search that has not indexed it yet with more than 300 issues opened in between (or
  the key edited out of the body) opens a second one. (2) Making or removing
  a worktree interrupts the session's step to restart it in the new folder (`dispatch.ts
moveSession`); a dispatched child can be started in one instead (`dispatch_agent`'s worktree
  field, `sessions/childWorktree.ts`). (3) The reconcile pass runs at the hub's start, every 5 minutes and
  after each run of a session; not when a new session starts. (4) `git_commit` adds the trailers
  the agent passes; the hub does not read the project's rules for a trailer convention.
  (5) `change_project` refuses while the session has a live worktree (`sessions/hubProject.ts`), so
  a session holding unpushed work cannot move until it pushes and removes the worktree or the
  owner approves the removal. (6) Git LFS and submodules are not handled: LFS files stay pointers,
  submodules are not checked out, and a commit that would stage one is refused.
- **Why deferred** — (1) moving the run out of the transaction needs a claimed-but-not-applied
  state on requests; (2) a session that makes its own worktree mid-run has started already; (3) a
  new session has no worktree yet, so a pass then has nothing new to judge; (4) the trailer
  convention lives in prose rules the hub does not parse; (5) carrying a worktree into another
  project would leave it reachable from neither (worktree tools work in the session's own project
  only), and moving it without the work being safe would lose it; (6) no project uses LFS or
  submodules.
- **Cost later** — (1) a held connection per running approval under many concurrent approvals, and
  a duplicate issue on a rare retry; (2) one interrupted step per worktree an agent makes itself; (3) a worktree whose
  trigger fired waits up to 5 minutes for its clean-up; (4) a commit missing a trailer the
  project's rules ask for when the agent forgets it; (5) a session stuck in its project until its
  worktree is safe to remove; (6) an LFS project's files committed as pointers, a submodule's
  content missing from the worktree.
- **Trigger** — (1) the approval path's next change or a second hub process; (2) an owner report
  of a step lost to the restart; (3) an owner report of a worktree clean-up that
  came late, or the next change to the reconcile schedule; (4) the first project rule that asks for
  a commit trailer; (5) the next change to `change_project`, or a session that must move with
  unpushed work; (6) the first project using LFS or submodules.

## Worktrees: costs and gaps the review round parked

- **What** — (1) The hub-owned bare repositories get no `gc`, `repack` or `prune` (gc.auto is off
  on every run) and every fetch takes every branch of the project. (2) No ETag caching of GitHub
  reads: the reconcile pass and `wait_for_checks` spend full requests on unchanged answers.
  (3) `GET /api/v1/worktrees?status=all` returns every row the user ever had, sorted by createdAt
  with no index for that sort. (4) Git-ignored files (a `.env.local`, a build cache) count as
  clean: a worktree holding only those is removed without approval. (5) The read-only repository
  mount shows a session every branch of its project, other sessions' local unpushed commits
  included (same user only). (6) Duplicated small helpers across the worktree code: path checks
  (`exists` follows a link, `hasPath` does not, `isDirectory` twice) and GitHub request headers
  twice (`short` and `DiffMode` are one each since git-enforcement, and the live-status list is
  the one `liveWorktreeStatuses`). (7) The `GitOps` stub in
  `claude/tools/index.ts` is built with a cast.
- **Why deferred** — None ships wrong for the push-and-PR flow; each is a cost, a narrower
  exposure inside one user's own data, or tidying the review asked to park.
- **Cost later** — (1) repositories that grow without bound and slower fetches; (2) GitHub's 5000/h
  limit reached sooner with many live worktrees; (3) a slow list for a long-lived user; (4) an ignored
  local file thrown away; (5) a session reading another's draft commits; (6)/(7) the next change
  made in one copy only.
- **Trigger** — (1) a hub repository over 1 GB or a fetch over 30 s; (2) a rate-limited reconcile
  pass in the log; (3) a user with more than 500 worktree rows; (4) the first owner report of a
  lost ignored file; (5) two users' work in one project, or the owner asking for sessions not to
  see each other's branches; (6)/(7) the next change to those files.

## Secrets client: minors from the second review that the final round did not do

- **What** — (1) The Credentials section's load failure has no retry button, and the change log's
  failed-load line reads as a page error rather than "the log could not be loaded, try again". (2)
  Import preselects the first project, so a paste into the wrong project is one click away; the
  dialog opened from a project's row is already right. (3) After a partial import the saved rows
  re-classify as "Replaces existing" and can be ticked again, and a rejected row's reason shows only
  in the results table, not on its row in the preview. (4) The expanded change history on a phone is
  a long scroll. (5) Every account write refetches the plan meters twice (the mutation and the pushed
  account both invalidate them), and `useLogRefresh` refetches every loaded page of every open
  change log rather than the first. (6) `ImportDialog` keeps the parsed values in memory until the
  dialog unmounts. (7) The dialog's notice slot (a refusal under the footer) does not scroll into
  view at a short viewport. (8) A few accessible names differ from the visible text ("Edit
  NPM_TOKEN" on a button that reads the variable name; "Replace the token for Claude · Work" on
  "Replace token"), which voice-control users must say in full. (9) Heading order skips levels in the
  zones and cards.
- **Why deferred** — Each is graded below a blocker by the review: none loses data, blocks a task or
  breaks the build, and (5) and (6) have no measured cost.
- **Cost later** — A few extra clicks and reads for the owner; a doubled request per account write;
  a longer scroll on a phone; voice-control and screen-reader users meet names that do not match the
  screen.
- **Trigger** — The next change to the Credentials load state, `ImportDialog.tsx`, `RecentChanges.tsx`,
  `queries.ts`' refresh helpers, `Dialog.tsx`, the shared `Button`, or an accessibility pass over
  the Secrets page.

## Worktrees: what round two of the review left

- **What** — (1) Git-ignored files (`.env.local`, build output) still count as clean, so a worktree
  holding only those is removed without approval. (2) `git_status` and `git_log` run git status
  twice per call (once for the listing, once inside the loss count). (3) Duplicated pieces:
  `isAncestor` in repoGit.ts beside hubRepo.ts `isAncestorOf` (the fetch wrapper and `remoteRefOf`
  are one each since git-enforcement). (4) `issue_list` does not say when its 10-page cap cut the scan short. (5) The CI snapshot
  ignores the `more` flag of a list cut at 20 pages. (6) `Math.random()` job ids in
  github-tools.test.ts.
- **Why deferred** — None is a defect a user meets on the push-and-PR path today; (1) is a narrow
  window, the rest cost or tidiness the review asked to park.
- **Cost later** — (1) an ignored local file thrown away; (2) twice the git work on two reads;
  (3) a fix made in one copy only; (4)/(5) a list or CI answer that looks complete and is not past
  2,000 items; (6) a flaky id clash in one test.
- **Trigger** — (1) the first owner report of a lost ignored file; (2) a slow-read complaint or a
  profile of these tools; (3) the next change to either copy; (4)/(5) a repository with that many
  issues or checks; (6) that test failing once.

## Shared folders: what the read-only layout leaves

- **What** — (1) An agent with no worktree_create attached can change nothing in a project: its
  shared folder is read-only, and nothing but the git tools' descriptions and the kernel's
  read-only error tells a session so (no prompt block says it). (2) The workspace conversion
  (`projects/convert.ts`, `bun run workspaces:convert`) runs in its own process, outside the hub's
  in-process project locks, so it is safe only with the hub stopped, which its header and the CLI
  say but nothing enforces. (3) A shared-folder refresh that fails is only logged: the folder stays
  at its last tip with no sign in the UI. (4) A file trigger set before its project was converted
  holds a since-sha from the agent's old repository; if the hub repository lacks that commit the
  card waits, logged once, until it is re-armed. (5) In a project with no GitHub repository a
  worktree's base is always the default branch, and git_merge fast-forwards or makes a merge
  commit, never squashes. (6) While a project is not converted yet, its sessions see its old folder
  read-only with its own `.git`, which an agent wrote, and worktree_create refuses in it when it has
  no GitHub repository.
- **Why deferred** — (1) a prompt block reaches every session's context and its cache, and which
  agents should get worktree_create is the owner's call on each agent; (2) running the conversion
  inside the hub needs an owner-only route the hub does not have; (3) and (4) nothing has been seen
  to fail; (5) a squash would leave the branch's commits off the default branch, so the hub could
  no longer tell that removing the worktree loses nothing; (6) the conversion is the owner's
  explicit step, by decision.
- **Cost later** — (1) an agent asked to edit files fails and has to work out why; (2) a
  conversion run with the hub up can race a session's git on the same hub repository or rebuild a
  folder a session is reading; (3) agents read stale files without knowing; (4) a card that never
  fires; (5) squash-merged history needs a recorded "landed" marker before removal can trust it;
  (6) none once the conversion has run.
- **Trigger** — (1) an owner report of an agent stuck on a read-only folder, or the next change to
  the platform prompt; (2) a second user, or the conversion needed again on a running hub;
  (3) a stale shared folder reported; (4) a converted project's card that never fires; (5) the
  owner asking for squash merges in a project without GitHub; (6) the conversion run on the live
  hub.

## Shared folders and the conversion: what the review's fix round left

- **What** — (1) `syncShared` checks the new tip out over the shared folder in place, so a session
  reading it during a refresh can see a mix of two commits. (2) `localMerge` (`worktrees/gated.ts`)
  reads the worktree's `removedAt` before it takes the project's lock. (3) `git merge-tree` runs
  without `--allow-unrelated-histories`, so merging a branch with no common history (an imported
  submodule branch, say) is refused with git's generic text, not a reason. (4) `gitTokenOf(...)
.catch(() => null)` in `projects/convert.ts refreshConverted` (and the same token-or-null shape
  in `hubGitLocal.ts` and the start-up path) takes a database or decryption failure for "no token".
  (5) An `ls-remote` that fails after a good fetch fails `fetchHeld` as a whole, so the pass counts
  the project as not fetched. (6) A shared folder deleted on disk while git still registers its
  checkout never heals: `syncShared` keeps failing on the missing folder, logged every refresh.
  (7) Small duplicated helpers: token-or-null, and "the hub repository exists" (`hasPath(HEAD)`)
  in shared.ts, convert.ts and lifecycle.ts. (8) A failed local create's `project.destroy()` that
  itself fails leaves the row; `failInterruptedClones` leaves a failed clone's hub repository for
  the sweep. (9) A dry run of a GitHub project reads the owner's token, which stamps its
  `lastUsedAt`. (10) A first commit's list of what is not kept misses edge cases: a node_modules
  below the top (inside a collapsed untracked folder), a file someone force-added past
  .gitignore, and an index entry added then deleted (`AD`). (11) Tests not written yet: the local
  merge's approval re-checks (default branch changed since, worktree gone, a retry after it
  landed, a refusal leaving the request pending), the worktree's removal after a local merge, the
  merge commit's branch side, and the rest of shared.ts and fetch.ts (the start-up refresh, the
  refusal of a non-empty folder that is not a checkout, its logging, an empty default branch).
  (12) A conversion run that fails after moving a folder aside leaves it at
  `PROJECTS_ROOT/.scratch/.converted-<project id>-<uuid>` (`/workspaces/.scratch/...` on the live
  hub), which the hub's start-up sweep leaves alone: the conversion's rerun deletes it once it has
  finished the project, and otherwise it is the owner's to delete. (13) A workspace branch whose
  name and commit match a branch the hub repository holds already (a live session worktree's
  branch) is reported "already in the hub repository" and not imported again; it stays visible,
  since that worktree's approved removal names its commits. (14) The planted-hook test row
  decorates three hook files though only the fsmonitor program can run on the conversion's path.
- **Why deferred** — (1) the folder is bind-mounted into running sandboxes, so it cannot be
  swapped by a rename; (2), (3), (5), (6), (8) and (9) are edges nobody has met, each a refusal or a
  log line rather than lost work; (4) and (7) are tidying the review asked to park; (10) the owner
  keeps a full backup and the conversion is run once; (11) the review took these as the next test
  round; (12) deleting a moved folder a failed run left is the owner's call once it has read the
  report; (13) and (14) the review asked to park them.
- **Cost later** — (1) a read during a refresh sees files from two commits; (2) a retried approval
  can misjudge a worktree removed meanwhile; (3) an owner or agent left without a reason; (4) a
  broken secrets store read as "no token", so a refresh quietly stops; (5) a reconcile pass that
  says GitHub could not be asked when it could; (6) a log line every few minutes and a folder that
  stays gone until fixed by hand; (7) a fix made in one copy only; (8) a row or a repository left
  for the owner; (9) a Secrets page showing the token used by a dry run; (10) a file lost without
  a line in the report; (11) a regression in those paths not caught; (12) disk held by a folder
  nobody deletes; (13) none while that worktree lives; (14) a reader looking for hooks that do
  nothing.
- **Trigger** — (1) an owner report of a session reading a half-refreshed folder; (2) the next
  change to `localMerge`; (3) the first unrelated-history merge asked for; (4) the next change to a
  token read; (5) a reconcile log line counting a fetched project as unfetched; (6) a shared folder
  found missing; (7) the next change to those helpers; (8) a failed local create or interrupted
  clone seen in the log; (9) the next change to the dry run; (10) the conversion's next run; (11)
  the next change to `gated.ts localMerge`, `shared.ts` or `fetch.ts`; (12) a conversion report
  that names a moved folder, or the live conversion's run; (13) a session worktree's branch found
  "already in the hub repository" in a report; (14) the next change to that test row.

## Plain-or-secret variables: notes from the review of the first cut

- **What** — (1) The Edit and import flips to Plain warn less than the Add dialog does: the Edit
  dialog has only the dim hint (`SecretDialog.tsx`, `kindHint` in `dialogParts.tsx`) and no
  `ReadableNotice`, it does not say the saved value is shown and copyable at once, and the import
  row's Secret/Plain meanings live in tooltips only (`ImportDialog.tsx`); the import result says
  "Replaced" without saying the variable also turned plain. (2) The words for the same behavior
  differ: "hidden in agents' output", "masked in transcripts and logs". (3) A view built while
  another request flips the variable reads `plain: true, value: null`, so the page says "cannot be
  read, replace it" until the pushed row arrives (`plainValues.ts` re-queries
  `plain: true`). (4) A flip to secret does not refresh `userRedactor.ts`'s cached set until the
  next turn or a transcript read (the same gap a newly created secret has). (5) Migration 78's down
  logs the flip lines it deletes but not how many plain variables it turned back into secrets, and
  its step does not say the deletion is deliberate. (6) The `KindChoice` comment names a `compact`
  prop that does not exist, and the Edit dialog's `footMessage` field list leaves out `plain`.
  (7) No screenshots of the Secrets page or the import dialog at desktop and 400 px exist, and there
  was no mockup; the visual-fidelity seat did not run.
- **Why deferred** — None ships a wrong value or breaks the build; each is wording, a rare
  race window or a missing log line, and the owner asked for the cut in one pass.
- **Cost later** — An owner can flip a real credential to Plain with less warning than adding one
  gives; a wrong "cannot be read" message shows for a moment; a rollback cannot say how many
  variables it reverted; the narrow import pane may not fit the Kind control.
- **Trigger** — The next edit to the Kind control in `SecretDialog.tsx` or `ImportDialog.tsx`,
  `plainValues.ts`, or migration 78; (7) is the owner's first look at the page.

## Attaching GitHub to a local project: what the first version leaves

- **What** — (1) A project attached to an empty GitHub repository is half-published until its first
  push: worktrees start from the hub's own default branch (`worktrees/project.ts
unpublishedDefault`), its board file triggers wait (they read GitHub's default branch, which has
  no commit yet), and `worktree_status` and `git_status` count as not on GitHub only the branch's
  own commits, not the default branch's, which sit in the hub repository until the first push.
  (2) After an attach whose GitHub default branch has another name than the hub's (`master` against
  `main`), worktrees made before it keep `main` as their base, which GitHub lacks: their git_sync and
  base diff are refused until they are removed. (3) The hub's own `refs/heads/<default>` stays in
  the repository after an attach that fast-forwarded the shared folder; nothing reads it then.
  (4) A local project holding only the hub's empty first commit, attached to a GitHub repository
  made with a README, is refused as unrelated history, though nothing would be lost. (5) The
  Credentials attach form has no client test (Low tier) and no approved mockup or screenshot pair.
- **Why deferred** — (1) the window closes with the first approved push, which the attach's own
  answer and the git tools' descriptions name; (2) and (4) need an owner decision (re-basing rows,
  or adopting GitHub's history over an empty one) that the brief settled as refuse or leave; (3) a
  stale ref costs nothing; (5) Low tier with no named bug.
- **Cost later** — (1) a card that waits until the first push; (2) old worktrees that must be
  removed and made again; (3) none until a tool reads local heads of a GitHub project; (4) the owner
  makes an empty repository instead; (5) a regression of the form found by hand.
- **Trigger** — (1) an owner report of a card or status read wrong before the first push; (2) the
  first attach to a repository whose default branch is not the hub's; (3) a tool that lists a GitHub
  project's local branches; (4) the owner asking to attach a README-only repository; (5) the next
  change to `ProjectCredentials.tsx`'s attach form, or a mockup for it.

## Attaching GitHub and dispatch worktrees: the code review's should-fix and minor findings

- **What** — (1) Four paths read whether a project is on GitHub before they take the project lock, so an
  attach that holds the lock can flip it under them: `gated.ts localMerge`, `lifecycle.ts
createWorktree`, `hubGitLocal.ts` git_sync and `reconcile.ts`; a git_merge approved at the same
  moment as an attach merges into the hub-local default branch and the agent is told "Merged". Fix:
  re-read the project inside the lock. (2) A dispatch refused after `Worktree.create` (a leftover local
  branch with commits not on GitHub) leaves a `removed` worktree row with a null session in `GET
/worktrees?status=all` (`childWorktree.ts`, `lifecycle.ts abandonCreate`). (3) `childWorktree.ts`
  quotes git's and GitHub's words with `shownText`, not the fenced text the git tools use. (4) The
  GitHub address is split into owner and slug by hand in `hubGitLocal.ts` and `attach.ts` beside
  `githubOf`, and the tool-side checks copy `refuseUnfit` without its `status` check. (5)
  `dispatch_agent`'s `worktree.branch` and `base` have no stated name rule (`branchField` in `git.ts`
  has one), its description leaves out the leftover-branch and base-in-an-empty-project refusals and
  says "not on the hub's repository yet" of every project, and `git_attach_github`'s leaves out the
  not-ready and no-default-branch refusals and the 300-character cap. (6) The stored address compares
  case-sensitively. (7) The worktree note is appended to the dispatcher's own message text. (8)
  `githubUrl` is optional on every git action and checked only at runtime; the `{ branch; base? }`
  shape is declared three times.
- **Why deferred** — The owner took the blocker alone; the rest ship nothing wrong a person sees in
  the first use, except (1)'s narrow window of an approval at the same moment as an attach.
- **Cost later** — (1) a "Merged" that did not reach GitHub; (2) a stray row in a list; (3) quoted
  remote text reaching an agent unfenced; (4) three copies to edit; (5) an agent finds a rule by
  refusal; (6) a re-attach with other casing refused as "another repository".
- **Trigger** — (1) the next change to `gated.ts`, `lifecycle.ts createWorktree` or `reconcile.ts`;
  (2) and (3) the next change to `childWorktree.ts`; (4) the next change to the address rule; (5) the
  next change to either tool's description; (6) an owner report of a refused re-attach.

## Tests at half to two thirds of the 1 s limit fail under load, and tear the database down under their own tail

- **What** — Two full `bun run test` runs at once (12 runs) each failed 11 to 15 tests that pass on an
  idle host, all by `--timeout=1000`: seven fail in every loaded run (`server/test/hub-tools.test.ts`
  "what the org chart lets a dispatcher reach", 645 ms idle; `worktree-gate.test.ts` "an 'ask'
  project's gated tools wait for the owner" and "unpushed work is never thrown away", about 650 ms;
  `plan-tools.test.ts` "a rapid operational plan"; `worktree-reconcile.test.ts` "the sweep >
  reconcileAll"), and about a dozen more now and then (the Editor tab's flow test,
  `client/src/features/editor/ProjectEditor.test.tsx`, takes 580 to 690 ms alone, most of it the
  Projects page's first render, like the other Projects page flows at about 500 ms)
  (`board-watch.test.ts`, client `SessionsPage`, `LibraryPage` and Credentials tests, and
  `services-provision.test.ts` "an edit naming the agent's analytics", 479 ms in a full run, once in
  12). A timed-out test's file runs its `afterAll` (`harness.ts` `stop`, which closes Sequelize) while
  the test's body goes on, and what it calls then throws "ConnectionManager.getConnection was called
  after the connection manager was closed!" (`sessions.ts` 286, `agentStatus.ts` 36 to 69): the nine
  failures the security seat saw once. The same message is logged without failing anything on every
  run, an idle one included (34 times), by five files whose fire-and-forget pushes outlive their
  `afterAll`: `hub-tools`, `plan-tools`, `backbrief`, `github-tools` and `board-watch`
  (`pushView` in `sessions.ts`, `pushAgents` in `agentStatus.ts`, the wake-ups in `agents.ts`,
  `org/reach.ts`, `dispatch.ts`, `projects/launch.ts`). No services, hub-tool or turn test of the
  Services work is among them; its `status shows only the calling session's project` test was one
  (556 ms in a full run) and now takes under 200 ms. Since branch fix-slow-tests, `pushView` and
  `pushAgents` read nothing for an owner with no client connected, and the hub-tools tests open an
  owner socket only where they read pushes, so the message is logged about 11 times a run instead
  of 32 (files with an owner socket open still log it); the sweep test takes about 160 ms in its
  file; the org-chart test about 320 ms alone (see "Main's suite runs near the 1 s limit").
- **Why deferred** — Both halves are other features' tests (about ten files) and the harness: slowing
  the suite down to see them is not a Services change, and the idle gate is green. Draining the
  pushes before `h.stop()` needs a registry of in-flight background work that nothing keeps, and
  slimming each near-limit test means reading each one.
- **Cost later** — A gate run beside another suite or an agent's own run goes red with failures that
  look like database bugs, and a reviewer or a seat chases the message instead of the timeout.
- **Trigger** — The next edit of `server/test/harness.ts`, or the next gate run that goes red on a
  1 s timeout of a test that passes alone: then `h.stop()` drains the background pushes (or waits for
  them to settle) and the seven near-limit tests lose setup until they take a third of the limit.

## The test harness's HTTP port races under a full gate run

- **What** — A full `bun run test` run has twice failed one endpoint test on a connection error that
  passes on rerun: `freePort` EADDRINUSE/ECONNRESET during the execution-tool cut, and ECONNRESET in
  `server/test/board-http.test.ts` during the AAR tool's gate. Neither run touched the harness. The
  likely producer is `freePort` in `server/test/harness.ts` choosing a port that another file's
  server takes, or closes, before this file binds it.
- **Why deferred** — The fix is the harness's port handout (bind port 0 and read the bound port back,
  rather than probe-then-bind). That changes every endpoint test's setup, and it isn't the AAR
  change. Both failures passed on a clean rerun, and the gate went green.
- **Cost later** — A red gate that looks like a bug in whatever endpoint lost the race, so a fixer
  chases the wrong file. Each rerun costs a full suite.
- **Trigger** — A third occurrence, or the next edit of `server/test/harness.ts`. Then the server
  listens on port 0 and the harness reads its address, removing the probe-then-bind window.

## Editor: what no run has shown yet

- **What** — The Editor's server side (`server/modules/editor/`, docs/editor.md) was run with the
  real openvscode-server 1.109.5 through the hub's launcher and proxy by a scripted client only: the
  workbench page, its 13 MB script and a font byte-identical to a direct fetch, the remote
  protocol's first exchange over the proxied websocket, a foreign Origin refused, a stop leaving no
  process or scratch. Not run: (1) a database query from the editor's terminal through a service
  route (the spike saw the route's port accept, with no service behind it); (2) a project's
  toolchains mounted into an editor launch (`launchLayout` builds them as for a writable agent
  launch, and no editor test picks a toolchain); (3) saving the workbench's unsaved buffers from
  outside its frame, which the close prompt needs, and how the hub bar talks to the workbench at
  all; (4) the proxy under a rate limiter: it has none (the hub's YinzerFlow limiter never sees
  it), and the workbench's burst on load and on reconnects was not measured against any limit;
  (5) a real browser through the hub-built proxy, in part: the Editor tab in a headless Chromium
  against an image with openvscode-server showed the workbench, TypeScript colours, an edit saved to
  the worktree, the integrated terminal on `/bin/bash` (`pwd`, `ls`, `bun --version`), `git add` and
  `git commit` refused in it, a hub-bar commit, the close prompt and an editor stop that leaves no
  process; still not seen there: an Open VSX install, and the TypeScript server's diagnostics.
- **Why deferred** — (1) needs a service attachment and a running instance in the stack; (2) needs a
  toolchain installed (a vendor download) in a stack; (3) belongs to the hub bar and close-prompt
  slices, which are not built; (4) a limit needs the burst measured first, and there is one user on
  loopback; (5) the image has no browser, and the spike's browser run used a throwaway root
  container.
- **Cost later** — (1) a project whose database the editor's terminal cannot reach, found by the
  owner; (2) an editor missing the project's Node or Python, found the same way; (3) unsaved edits
  lost to a close (an idle stop needs every window closed for the idle timeout, so an open window
  never loses them to it); (4) a runaway client is bounded only by the sign-in check and the window
  cap; (5) an extension install that fails in a browser although every scripted check passes.
- **Trigger** — (1) the first project with an attached service opened in the editor; (2) the first
  project with a toolchain pick opened in the editor; (3) fired with the Editor tab's client slice
  and is not closed by it: its close prompt counts files on disk only, so a buffer VS Code has not
  saved is invisible to it and goes with the stop (switching sections or worktrees stops nothing,
  which keeps the window and its buffers). It comes back on the first browser session that types, leaves the buffer
  unsaved and closes the editor: whether the workbench keeps unsaved buffers across a stop (its own
  backups in the editor origin's storage) decides whether the close prompt needs a way to ask the
  workbench to save; (5) comes back on the first Open VSX install in a browser;
  (4) the editor names reachable from beyond the home network, or a client other than the owner's
  own browsers seen on them. It fired when Caddy put the proxy on the home network (docs/lan.md)
  and was re-parked: Caddy core has no rate limiter, and the one person on that network is the
  owner. (5) advanced there: the workbench, its websockets and a sign-out closing them ran through
  Caddy in Chromium, Firefox and WebKit.

## Editor: the editors share one cookie scope

- **What** — Each worktree's editor has a host of its own under one base
  (`w<worktreeId>.editor.localhost` by default, docs/editor.md "## How the browser reaches it"), and
  the proxy drops every Set-Cookie from the editor and the Cookie header on the way in. What it
  cannot reach: a script on one worktree's editor page can still write a cookie with
  `Domain=editor.localhost` through `document.cookie`, which a script on any other worktree's editor
  page can read, since the browser counts every host under the base as one site (read from the
  cookie rules, not run in a browser). The proxy's own `hub_editor` cookie is HttpOnly and
  host-only, so no page script reads it.
- **Why deferred** — It is browser-side: no proxy header stops a page writing a cookie for its own
  parent domain, and the proxy forwards no cookie to the editor and drops every one it sets, so the
  editor's server never sees such a cookie and has none of its own to lose; closing it fully needs
  each worktree under a base of its own registrable domain, which needs a real domain on the public
  suffix list.
- **Cost later** — Two projects' editor pages can pass data to each other through a cookie if code
  in both is hostile; nothing of the hub's or VS Code's rides on it.
- **Trigger** — An extension or workbench feature that keeps state in cookies.

It fired a second time with the home-network setup (docs/lan.md), where it is wider: the hub
(`hub.redact.digital`) and every editor (`w<id>.edit.redact.digital`) share one registrable
domain, so an editor page can write a cookie the browser sends to the hub.

Session fixation and forced sign-out through a planted `hub_session` are closed: on a non-loopback
Host the hub sets and reads only `__Host-hub_session` (`server/transport/sessionCookie.ts`), a name
a browser refuses from any host but the hub's own. Before that, a page could plant
`hub_session=<its own account's token>; Domain=redact.digital; Path=/api`, which the browser sent
ahead of the real one, and the owner's browser acted as the planter's account (secrets saved went
into it, and a sign-out did not clear it); a junk value signed the owner out instead. What is left:

- **What** — A cookie flood. A script on an editor page can still set many `Domain=redact.digital`
  cookies: about 9 KB of them pushes the Cookie header of every request to the hub past the
  server's 8192-character header limit, so each is refused and the owner is locked out of the hub
  in that browser; or enough of them evicts the real `__Host-hub_session` from the browser's
  per-domain cookie jar, signing the owner out. Nothing the hub reads can stop either, since the
  browser sends or drops these cookies before the hub sees the request.
- **Why deferred** — Only serving the editors from a registrable domain of their own (a second
  domain, `w<id>.<editor-domain>` with no shared parent with the hub) closes it, and that needs a
  second domain bought and its DNS and certificate set up, plus every editor origin's browser
  storage moving. The attack needs code the owner runs in a project's editor to be hostile, and its
  worst result is a lockout the owner clears by deleting the domain's cookies; nothing is read or
  written as the owner.
- **Cost later** — Buying and wiring a second domain (Cloudflare zone, a DNS-01 token scoped to it,
  `EDITOR_DOMAIN` and the Caddyfile's editor site on it, about an hour), and each editor's VS Code
  settings in browser storage start over once on the new origin.
- **Trigger** — An unexplained "request header too large" or sign-out on the home-network setup,
  code the owner does not trust run in a project's editor, a second user on the hub, or the hub
  reachable from beyond the home network.

Two more things the security read found in the proxy, neither reachable without a launch id and the
right host name, and neither run in a browser:

- **Candidate for the above** — A base of `http://localhost:3300` (editors at `w<id>.localhost`)
  may leave each worktree its own registrable domain, since `localhost` is not on the public suffix
  list and a browser then treats the last label as the suffix; `Domain=localhost` cookies are
  refused outright. Worth a run in Chromium and Firefox before the default base changes.
- **The editor's own headers are forwarded as it sends them** — `Access-Control-Allow-Origin` with
  credentials, `Clear-Site-Data`, `Link` and `Refresh` pass through, and the real server reflects a
  request's Origin on `/vscode-remote-resource` when its webview matcher accepts it. Stripping CORS
  would break webviews that fetch resources from the editor's origin, so it waits for a run that
  shows which headers the workbench needs. Another origin can read a file this way only with the
  target's launch id, which only the owner's browser holds, and the `hub_editor` cookie is
  Partitioned to the hub as top-level site. Trigger: a second user, or code the owner does not
  trust in a project's sandbox.

## Rate limits key each IPv6 client by its full address

- **What** — The hub's rate limiters key a client by its exact address (`server/transport/
clientAddress.ts`), not masked to a prefix as the library's default key masks IPv6. One IPv6
  client holds a /64 or more, so behind an IPv6 path it could take a fresh budget per address and
  sign-in guessing would not be slowed.
- **Why deferred** — Nothing reaches the hub over IPv6: the compose networks are IPv4 and Caddy is
  published on one IPv4 address, so every key is an IPv4 address and a mask would change nothing
  today.
- **Cost later** — Masking IPv6 keys to /64 in `rateLimitKey` (an IPv4 key stays whole), with a
  table test of mapped, full and short forms: about an hour.
- **Trigger** — The day the hub, or Caddy in front of it, binds an IPv6 address.

## Editor sign-in: review notes left open

- **What** — From the review of the editor's ticket sign-in (`server/modules/editor/signIn.ts`,
  `proxy.ts`): (a) a proxied HTTP request that passed its check keeps streaming after a sign-out;
  `endHubSession` closes only websockets. (b) When the 1024 global ceiling sheds, ties between the
  heaviest users go against the earliest signer, so someone holding about 1024 accounts, each with
  an editor, could push out another user's newest editor session. (c) Dead editor sessions count
  toward both caps: each frame load redeems a new ticket and the browser's cookie replaces the old
  session, which stays held; "oldest" is the oldest made, not the least recently used. (d) The
  `ended` map is pruned only in `startSession`, so a hub that signs users out (or ends their other
  sessions with a password change) but never starts an
  editor session keeps one small entry per sign-out. (e) The upgrade's `end` guard covers only the
  wait for the session read; once `windowOpened` takes the editor's lease, only the client's
  `close` releases it, and whether Bun emits only `end` after that point (a half-closed browser
  socket) is unconfirmed. (f) Concurrent uncached hub-session reads are not coalesced: an editor's
  load sends about 30 reads at the moment its cached read lapses. (g) `authenticate` does not
  check the editor session is still held after its read, so one request is honoured after a cap
  shed drops it.
- **Why deferred** — None ships wrong for the one owner on loopback: each needs either a second
  user who is hostile (b), a sign-out mid-download (a), or volumes a single browser does not reach
  (c, d, f). Each fix adds state or bookkeeping to the sign-in path (per-request tracking for (a),
  last-use ordering for (c), a promise map for (f), a test rig that half-closes a live socket under
  Bun for (e)) that nothing yet needs.
- **Cost later** — (a) a file or an extension download still running for seconds after a
  sign-out; (b) a crafted multi-account flood signs one user out of their editor; (c) a long-lived
  editor tab reloaded often holds up to 64 dead sessions and can lose a live one to the cap; (d)
  a few bytes per sign-out until the next editor sign-in; (e) a window lease held until the
  editor stops, so a half-closed socket could keep an editor from idling out; (f) a burst of about
  30 indexed lookups every few seconds of activity; (g) one request after a shed.
- **Trigger** — A second user on the hub, Patrick's decision on closing sign-up (b needs
  accounts anyone on the network can make today), or the hub reachable from beyond the home
  network (a, b, g; served beyond loopback fired with docs/lan.md and was re-parked: one owner on
  the home network still reaches none of them); an editor
  stopped by the owner because it never idled out, or any change to how the proxy closes sockets
  (e); sign-in lookups showing in the database's slow log or its connection count (f); the next
  change to the editor session store (c, d).

## Editor: Safari cannot sign in to an editor

- **What** — The Editor does not open in WebKit (Safari): its frame shows the proxy's 401. The
  editor signs in with a `hub_editor` cookie set inside the hub page's frame
  (`server/modules/editor/signIn.ts`), and WebKit keeps no cookie a cross-site frame sets, whatever
  its attributes; over plain http it also refuses `Secure`, which `SameSite=None` needs (measured:
  `.claude/spikes/editor-cookie-findings.md`). Chromium and Firefox work end to end.
- **Why deferred** — No cookie attribute fixes it. The one design found that would is serving the
  hub on the editors' site (the hub at `editor.localhost`, editors under it), which makes the frame
  first-party but puts every project's editor page on the hub's own site, where the browser sends
  the hub's SameSite=Strict `hub_session` with their requests to the hub; that trades a browser for
  a weaker boundary, which is Patrick's call. The other way out, a sign-in token in the editor's
  URL path instead of a cookie, needs the token in VS Code's server base path, which is fixed per
  launch.
- **Cost later** — The owner cannot use the Editor from Safari or any WebKit browser, and the frame
  says only "Not signed in". Changing the hub's host later moves every stored hub sign-in and every
  editor origin's browser storage (VS Code's User settings) with it.
- **Trigger** — The owner using the hub from Safari or an iPad on loopback, or any change to the
  hub's or the editors' host names (`EDITOR_PUBLIC_ORIGIN`, the client's host). The home-network
  names (docs/lan.md) fired it and answered it there: the hub and the editors are one site over
  https, and WebKit signed in to an editor and ran the workbench (Playwright 1.63). What is left is
  loopback only.

## Editor: webviews load from vscode-cdn.net

- **What** — openvscode-server's `product.json` points webviews (Markdown preview, extension
  webviews) at `https://<uuid>.vscode-cdn.net/...`, so the owner's browser fetches them from a
  third party, and they fail offline. Left as the release ships it.
- **Why deferred** — Serving the webview files from the hub needs another origin of its own and a
  product setting the root-owned install does not take from the command line; the brief did not
  choose, and no webview is in the tab's first slice.
- **Cost later** — A third party sees when the owner opens a webview; a Markdown preview blank
  offline. The fix is a webview origin on the proxy and an override of
  `webviewContentExternalBaseUrlTemplate`.
- **Trigger** — The owner asking for the editor offline or without third-party requests, or the
  first webview feature the Editor tab relies on.

## Editor: the owner's worktree is never pushed or merged

- **What** — A worktree of the owner's own (kind owner, migration 86; docs/editor.md, "## The
  owner's own worktrees") is made, edited, committed in and removed from the Editor, and nothing
  else: (1) nothing pushes its branch, opens a pull request from it or merges it into its base, so
  its commits leave the hub only by hand, and in a project on GitHub every commit on it counts as
  unsaved; (2) no Settings or clean-up page lists the owner's worktrees across projects, so one is
  found and removed only from its project's Editor picker; (3) the Editor tab counts the uncommitted
  files of the worktree the section has open, which after a reload is the owner's newest, so files
  kept for later in an agent's worktree or in an older one of the owner's stop showing on the tab
  until that worktree is picked again (the parked owner entry this replaces had the tab count the
  first agent's instead); (4) a project's delete refused for an owner worktree holding commits says
  "Push it, or remove those worktrees" (`projects/projects.ts clearWorktrees`), and only the removal
  applies; (5) its commits sit in the project's hub repository, which every agent's sandbox mounts
  read-only, so an agent can read them by branch name, as it can any branch; (6) a commit from the
  hub bar stages the owner's files with `git add` before it commits (`git/repoGit.ts`, the owner's
  commit), and when the commit then fails (a refused submodule entry is unstaged, any other failure
  is not), the staged content stays in that worktree's index under
  `.repos/<id>.git/worktrees/<uuid>/` and as objects in the repository, which the same read-only
  mount lets an agent read: the owner's uncommitted files, never committed and never shown to an
  agent otherwise.
- **Why deferred** — The brief built the owner's worktree for editing and left landing its work to a
  later feature: pushing needs a decision on who pushes (the owner's token through a hub route, or a
  hand-off to an agent) and on the pull request flow, and a cross-project page needs a design. None
  ships wrong: nothing is lost unasked, and the removal names what it would throw away. (6) waits
  for the same answer as (5): a reset alone leaves the staged objects readable, so the fix that
  closes it is a repository the agents do not mount.
- **Cost later** — Until then the owner lands their own work by hand or through an agent's branch.
  The push is one route over the agents' existing push (gated.ts) with the owner's approval implied;
  (3) is a count summed over the owner's worktrees, one changes read each; (4) is one sentence;
  (5) needs a repository per owner worktree or ref hiding, which the read-only mount cannot do;
  (6) is a `git reset` of the staged paths on every failed commit (the objects stay until git's
  garbage collection, so a full fix is a repository the agents do not mount), or the same separate
  repository as (5). Until then an agent that goes looking can read files the owner had staged.
- **Trigger** — The first time the owner wants to land a commit from their own worktree, or Patrick
  asking for a pull request from it; (3) the owner losing track of kept files in a second worktree;
  (5) an agent found reading an owner branch it was not pointed at; (6) the first failed commit from
  the hub bar seen in a log, or any work on what an agent's sandbox mounts.

## Editor tab: small gaps the client slice left

- **What** — (1) A discard deletes untracked files by name, so a folder that held only those stays
  behind empty, and a nested repository (an untracked folder with its own `.git`) is skipped by
  `git clean` and stays listed; the answer's `discarded` names only what went. (2) Keep for later
  shows no toast; the mockup's says the Editor tab keeps showing the files. (3) Escape or Close on
  the discard's second ask goes back to the first ask; the mockup's Close there stays in the editor.
  (4) The commit dialog (a message over the files) is not in the mockup, which leaves Commit… as a
  toast. (5) Switching worktrees in the picker leaves the previous one's editor running until its
  idle stop (30 minutes with no window), one VS Code server and sandbox per worktree visited. (6)
  The open worktree's changes are read again every 10 seconds while the section shows: a git
  status, a diff against HEAD and a read of each untracked file up to 256 KiB, unmeasured on a large
  worktree.
- **Why deferred** — None ships wrong: nothing is lost or committed unasked; (1) keeps the
  discard to exactly the paths the owner saw, (5) keeps unsaved buffers alive while their fate is
  unproven (the entry "Editor: what no run has shown yet").
- **Cost later** — Empty folders in the explorer after a discard; one missing confirmation line;
  memory held by idle editors for up to 30 minutes; a slow changes read on a worktree with thousands
  of untracked files.
- **Trigger** — (1) the owner asking for emptied folders to go; (2)/(3)/(4) the next visual review
  of the Editor tab against the mockup; (5) a host short of memory with editors open, or the unsaved
  buffers question answered; (6) a changes read over 1 s in the hub's log.

## Editor settings: what the hub does not keep

- **What** — The hub keeps each user's Editor settings through the server's machine settings file
  (docs/editor.md, "## Settings"; `server/modules/editor/settings.ts`). Not kept: (1) settings
  changed on the Settings editor's User tab: openvscode-server 1.109.5's workbench stores them in
  the browser's own storage for the editor's origin (shown by a run: a theme picked with no machine
  settings landed in the browser, and only its local history copy on the server), so they stay in
  that browser for that worktree's editor alone (each worktree's editor has an origin of its own,
  kept across its launches); only the Remote tab and the colour theme picker reach the hub; (2)
  anything off the allowlist: extensions' settings, language blocks such as
  `[typescript]`, keybindings and snippets; (3) a user has no way to reset the stored row except by
  changing each setting back to the default in the editor. Not run live: the last read-back on an
  idle stop, a worktree's removal, the hub's shutdown and a server that exits on its own. They share
  one path with the owner's stop (the launch's process end, `launch.ts` onEnd), which was run.
- **Why deferred** — (1) no server flag of this build was found that moves User settings to the
  server, and making the Remote tab the Settings editor's default would mean changing the
  workbench the root-owned install ships; (2) each name added widens what one project's code can
  write into the user's other projects' editors, so every addition needs its own look; keybindings
  can bind a key to a command with arguments, which runs code; (3) no Settings page in the hub was
  asked for.
- **Cost later** — (1) a font size changed on the User tab is lost to another browser and is
  shadowed by the Remote tab where both set it, which reads as "my setting did nothing"; (2)
  extension and language settings set again in every project; (3) a row cleared only by hand in the
  database.
- **Trigger** — (1) the owner reporting a setting that did not stick, or a release of
  openvscode-server with a user-data-on-server option; (2) the owner asking for a setting or a
  keybinding to carry across projects; (3) the owner asking to reset the Editor's settings; the
  idle and removal read-backs come back on the first idle stop or worktree removal looked at in the
  hub's log after a settings change.

## Editor settings: one project's sandbox can set the owner's allowlisted settings everywhere

- **What** — The sandbox writes the machine settings file, so code in one project (an extension, the
  terminal, an agent) can set any allowlisted value in the owner's row, or delete every stored key by
  writing `{}`; the next editor of any project starts with it. Nothing on the allowlist runs code.
  Two effects found by the security read (a run for the filter, none for the marketplace): (1)
  `workbench.colorTheme` set to a theme name only an attacker has published makes VS Code offer to
  install it from Open VSX in the next editor, a click of the owner's away; (2)
  `chat.disableAIFeatures: false` brings the chat panel and its Copilot sign-in offer back; (3) a
  number has no range (`window.zoomLevel: -1e308` passes the filter).
- **Why deferred** — Closing it means telling a project's own change from a hostile one, which the
  hub cannot do while the sandbox is the owner's editor; the alternatives (a read-only machine file,
  or confirming each change in the hub) remove the theme picker's write-back, the point of the row.
  Nothing here reaches code execution or another host file without the owner's click.
- **Cost later** — A hostile project can make the owner's other editors ugly, unusable by zoom, or
  offer a marketplace install; a wiped row is rebuilt by hand.
- **Trigger** — A second user or untrusted code in a project's sandbox (an agent working a repository
  the owner does not trust); a range check on the numbers is a few lines whenever one is wanted.

## Sign-in: what the login work left

- **What** — (1) A session that ends under an open page unmounts the app and loses an open unsaved
  edit; nothing signs in again in place. Sessions slide (`server/modules/auth/sessions.ts`), so only
  a sign-out from another browser, a password change made in another browser (it ends every session
  of the user but its own), a deleted user or the 90-day cap can still cause it. (2) The
  auth links' dashed underline contrast and the focused-invalid ring, both as the approved mockup
  (`docs/mockups/login.html`) and the shared `TextInput` draw them. (3) The `SignedInAs` fixture is
  copied into three test harnesses (`client/src/features/{board,inbox,lessons}/testServer.tsx`).
  (4) A proxy failure shows "The server answered 502" (`library/api/http.tsx readError`). (5) A
  field's error stays until the next submit, even once the field is fixed; the Password card on
  Settings › Account (`client/src/features/auth/components/PasswordCard.tsx`) follows the same rule,
  as its approved mockup (`docs/mockups/account.html`) draws it.
  (6) A previous user's mutation still in flight when the signed-in user changes can write into the
  next user's cache: the gate empties the caches, but the request's answer arrives after and its
  `onSuccess` writes anyway (`client/src/features/inbox/api/cache.ts swapChange` does an
  unconditional `setQueryData`), and no query key carries the user.
- **Why deferred** — (1) needs a design (a sign-in over the page that keeps its drafts, or drafts
  kept across a reload), and sliding sessions leave it rare; (2) changing them departs from the
  approved design and every form that uses `TextInput`, which is a design round, not a fix; (3)
  moving the fixture into one shared helper makes three feature harnesses depend on the auth
  feature's test code, a coupling between features the copies avoid while the fixture is two
  lines; (4) the message is `readError`'s fallback for every route, and better copy per status
  (502, 503, 504) is a wording decision for every page at once, not the login's; (5) clearing an
  error on edit means each form tracks which field changed since the answer, and the approved
  mockup shows errors only after a submit, so it is a design change; (6) the fix is query keys
  that carry the user id, or one QueryClient per signed-in user, which touches every feature's
  cache code, and the window is one request's latency at the moment of a user switch on one
  browser.
- **Cost later** — (1) a lost draft each time; (2) a contrast fix touches every form at once; (3)
  three copies edited when the fixture changes; (4) a message that means nothing to the owner; (5)
  a fixed field still reads as wrong until the next submit; (6) one row of the last user's shown
  to the next until its query refetches, and the later fix grows with every feature's cache code.
- **Trigger** — (1) the owner losing an edit to a sign-out (multi-device use arrived with the
  home-network setup and was re-parked: each browser holds a session of its own, so a second device
  ends no one else's); (2) the next
  design pass on the shared inputs or an accessibility audit; (3) the fixture's next change; (4)
  the next change to `readError`; (5) the owner asking, or the next change to the auth forms; (6)
  a second person signing in on a browser the owner uses, or the next change to how query keys
  are built.

## Chat images: the media listener's three openings

- **What** — (1) The media listener (`server/modules/images/media.ts`) counts requests per user
  only after the sign-in check, so requests with no cookie, or a wrong one, are not limited at all.
  (2) An image is served `Cache-Control: private, max-age=31536000, immutable`, so a browser keeps
  it for a year after its user signs out. (3) `main.ts` drops the `close` that
  `startMediaListener` returns, as it drops the editor proxy's, so a shutdown does not close the
  listener before the process exits.
- **Why deferred** — (1) the listener is not published: only the compose network and the client's
  dev proxy reach it, the same reach as the API, and an unsigned request costs one session lookup;
  (2) a private cache on the owner's own browser is the point of the immutable header (a session
  reloads every image it holds), and `Clear-Site-Data` on sign-out is a change to the auth flow;
  (3) the hub has no graceful shutdown for any listener: the process exits and the sockets go with
  it.
- **Cost later** — (1) a pre-auth limiter keyed by address, a few lines; (2) `Clear-Site-Data:
"cache"` on logout, plus a check that it reaches the images' origin; (3) a shutdown handler that
  closes the app, the editor proxy and this listener together.
- **Trigger** — (1) the listener published on any port, or a deployment where something other
  than the dev proxy fronts it; (2) a shared or public computer in use, or the next change to
  sign-out; (3) the hub getting a graceful shutdown, or a test that needs main.ts's listeners
  closed.

## Chat images: four code shortcuts

- **What** — (1) The uuid regex is written twice (`server/modules/images/store.ts` `UUID`,
  `server/modules/sessions/transcript.ts` `UUID_PATTERN`). (2) The client casts the upload and
  image answers (`client/src/features/sessions/api/uploads.ts` `uploadOf`, `imageOf`) instead of
  parsing them with the valibot schemas in `shared/validation/SessionImage.ts`. (3) The gallery's
  order jumps on a refetch: `withImage` (`client/src/features/sessions/api/images.ts`) appends an
  image an event brings, while the server lists by `createdAt`. (4) An upload that failed is not
  discarded when its composer unmounts (`client/src/features/sessions/useAttachments.ts`).
- **Why deferred** — (1) a shared helper is a third module both import for one line; (2) a
  schema mismatch shows as a refused chip today, not as wrong data; (3) the jump is between two
  correct orders after a reconnect; (4) the server's sweep deletes an unfinished upload a day
  after it began, and the user's cap (16) is what an abandoned one costs meanwhile.
- **Cost later** — (1) two patterns to change together; (2) a silent field mismatch if the
  server's answer changes; (3) a gallery image that moves once; (4) up to 16 slots held a day.
- **Trigger** — (1) a third uuid check, or the next change to either file; (2) the next change to
  the upload answers; (3) the owner noticing the jump, or the next change to `withImage`; (4) a
  user hitting the 16-upload cap.

## Chat images: migration 88's edges

- **What** — (1) Migration 88's down drops the three tables with every image in them, with no
  refusal like 86's for data that would be lost (the same as 87, and said in its header). (2)
  `imageUploads.imageId` is not tied to the same session and user as the upload (a plain foreign
  key to `sessionImages.id`, not a composite one). (3) No migration sets a `lock_timeout`.
- **Why deferred** — (1) a down on a live hub is a recovery tool the owner runs on purpose, and
  the rehearsal reports the rows a down would lose; (2) only `store.ts finish` writes it, inside
  the transaction that made the image from that same upload; (3) the hub's migrations run on a
  stopped hub's database, where nothing holds a lock.
- **Cost later** — (1) a refusal like 86's in the down; (2) a composite key and a unique
  `(id, sessionId, userId)` on `sessionImages`, one migration; (3) a `SET lock_timeout` in
  migrate.ts.
- **Trigger** — (1) a down run on a database whose images matter; (2) a second writer of
  `imageId`; (3) migrations run against a live hub.

## Chat images: tests not written

- **What** — (1) No end-to-end test of share_image → imageAdded → socket → the transcript's
  `_meta` join (each step is tested apart). (2) No unit tests of the client's live, rows and
  transcript image handling. (3) `viewer.test` does not tell the agents filter apart from the
  sender and minute grouping. (4) The 10 MB + 1 boundary is checked at the announcement only. (5)
  `imageLayout.test` restates the implementation's constants. (6) The CORP header and an agent
  image's DELETE 409 are not asserted.
- **Why deferred** — the round fixed blockers and the decided ride-alongs; each is a test gap on a
  path already covered piecewise or by review, with no shipped bug behind it.
- **Cost later** — (1) one integration test through the hub tools; (2) a few pure-function tests;
  (3)-(6) a line or two each.
- **Trigger** — a bug found on any of these paths, or the next change to the file each names.

## Chat images: accessibility notes from the review

- **What** — Fourteen notes from the accessibility review of the chat-images client: no live-region
  announcements for stepping through the viewer or for a chip's state; focus not placed after a
  chip is removed, after the grid and the lightbox swap, or after Jump to message; the unseen ring
  on the Images button is color alone; `text-faint` at 3.1:1 on small text; single-key F and G
  shortcuts; a 22 px remove button; an unnamed Retry; the Images button's accessible name not
  matching its visible "Images N"; filter names that run together ("All12"); a flood of section
  landmarks; unnamed thumbnail-strip items; and disabled previous and next buttons losing
  arrow-key focus.
- **Why deferred** — the round took blockers only; none of these stops a keyboard or screen-reader
  user from attaching, sending or viewing an image, and several (contrast, single-key shortcuts)
  are design-system decisions across pages.
- **Cost later** — a pass over the viewer, the chips and the Images button: labels, focus moves,
  one live region, a target size and a contrast token.
- **Trigger** — the next change to the image viewer or the composer's chips, or an accessibility
  audit of the sessions page.

## Chat images: round-two review notes

- **What** — (1) Two finishes of one upload racing, where the first refuses the image, leave the
  second answering "not found" instead of the refusal (`server/modules/images/store.ts` `finish`).
  (2) `finish` joins the chunks and decodes before it checks under the lock whether the upload is
  already finished, so several requests on one fully uploaded file each load up to 10 MB, and the
  decode queue (`decode.ts` `decodeSlot`) has no hub-wide length limit. (3) A run's scratch record
  is saved before `spawn()` in `server/modules/claude/confine.ts:254`, so a spawn that throws leaves
  it behind, alongside the scratch folder and egress sockets that path already leaked. (4) The
  finish-on-GET path has no cross-user test of its own. (5) A refusal that comes before the hub
  claimed the images names no freed images, so the user attaches them again although they are
  still unsent on the server. (6) Visual notes on a phone: the image set is narrower than the text
  column; gallery tiles are not confirmed square; the too-many notice has a border the mockup's
  hint lacks; refused-chip text wraps a word earlier; composer gutters are 16 px against 12 px.
- **Why deferred** — the round-cap was spent on blockers; none of these is wrong on a normal path or
  reachable by another user (security round two graded each minor).
- **Cost later** — (1) and (2): an unlocked "already finished?" read before the join, plus a cap on
  waiting decodes; (3) move the record after `spawn` returns; (4) one test; (5) the frame names
  still-free images on a refused claim; (6) CSS each.
- **Trigger** — a hub memory alarm or a slow finish under load for (2); the next change to
  `finish`, `confine.ts` launch, or the composer chips for the rest.

## Sign-in: what the account menu and password change left

- **What** — (1) A Sign out from the account menu that fails says nothing: the row goes back from
  "Signing out…" to "Sign out" (`client/src/features/auth/useAccountMenu.ts`, `app/TopBar.tsx`) and
  the menu shows no error. (2) The password change's limit (`server/transport/http/auth.ts`
  `attemptLimit('password', …)`) counts per client address, like sign-in's, not per user, so
  every browser behind one address shares one budget, and a thief on another address gets a fresh
  one. (3) The session that changes the password keeps its token: a change ends every other
  session, but a hub_session cookie stolen from the same browser before the change still works
  after it. (4) Menu keyboard polish (`client/src/components/ui/Menu.tsx`): no Home and End, Down on
  the closed button does not open it, a checked row (the session account picker,
  `features/sessions/components/SessionAccountPicker.tsx`) is a plain `menuitem` with no
  `aria-checked` (a `menuitemradio` would say which account is in use), and the hint line sits
  inside the `role="menu"` element, where only items belong. (5) The avatar's accessible name,
  "Account menu, <name>", does not contain its visible initials ("PR"), so a voice-control user who
  says what they see does not reach it (WCAG 2.5.3 label in name).
- **Why deferred** — (1) the approved mockup (`docs/mockups/account.html`) draws no error state
  for the menu, so where and how the failure shows is a design decision, and the Account page's own
  Sign out already shows one; (2, 3) the hub serves one owner on loopback, so there is no second
  user's budget to protect and no remote thief to lock out; a per-user limit needs the user id
  before the limit runs and a key per user in Dragonfly, and rotating the caller's token means
  setting a new cookie in the change's answer and the client keeping the swap; (4) each predates
  this work or is APG polish no current menu needs: the menus are two to a few rows; (5) the label
  and the initials are both the approved mockup's, so changing either is a design round.
- **Cost later** — (1) an owner who clicks Sign out on a failing network stays signed in without
  knowing it; (2) a guesser holding a stolen session gets ten tries a minute from each address it
  uses, and a shared address (an office, a VPN) shares one budget between its users; (3) a cookie
  copied out of the browser before the change outlives the change meant to cut it off; (4) a
  keyboard user on a long menu walks every row; a screen reader does not hear which account is
  checked, and reads the hint as part of the menu; (5) "click PR" in voice control does nothing.
- **Trigger** — (1) the next change to the account menu, or a reported failed sign-out; (2, 3) the
  hub exposed beyond loopback, or a second user on it; (4) the next change to `Menu.tsx`; (5) the
  next design pass on the top bar, or an accessibility audit.

## Sign-in: notes from the password-change re-grade

- **What** — (1) A websocket whose upgrade is in flight when its session ends is re-checked once
  after `open` (`server/transport/ws/register.ts`, `closeIfEnded`); if that one database read
  fails, the socket stays open on its expiry timer, which can be days away, where the timer's own
  recheck retries every `RETRY_MS`. (2) `handlers.open` subscribes the socket to the user's channel
  before that recheck returns, so for one database round trip a socket on an ended session
  receives the user's events and its `send` and `cancel` messages are handled. (3) After a
  successful password change the form moves focus to Current password whatever has focus by then
  (`client/src/features/auth/components/PasswordCard.tsx`), so a keyboard user who tabbed away
  while the request ran is pulled back, and the screen reader's field announcement can cut across
  the "Password changed" status.
- **Why deferred** — (1, 2) each needs the revocation to land inside one upgrade and, for (1), a
  database failure on top; the same few-millisecond window already exists for every socket between
  a commit and the close sweep, so this adds no new exposure; (3) the fix is a one-line condition
  (move focus only when it is on the body or inside the form) but it is a behaviour the approved
  mockup's spec strip does not state, and the status text stays readable either way.
- **Cost later** — (1) one browser keeps receiving a user's live events on an ended session until
  its original expiry, only after a double fault; (2) a few milliseconds of events and
  commands on an ended session; (3) a keyboard user who tabs away mid-request has focus moved back
  once.
- **Trigger** — (1, 2) the next change to the websocket open path, or the hub exposed beyond
  loopback; (3) the next change to the Password card.

## The home-network front door: what it leaves

- **What** — From the Caddy work (docs/lan.md, compose.yml `caddy`): (1) the real certificate was
  never issued: Let's Encrypt over Cloudflare's DNS needs Patrick's token, so only `caddy validate`
  with the module loaded, a missing-token refusal and the whole path on Caddy's internal CA ran;
  (2) `worktree-birth.sh` copies `EDITOR_DOMAIN` into each worktree's `.env`, so a worktree stack's
  editors point at the main checkout's hub unless started with `EDITOR_DOMAIN=`; (3)
  `client-build` empties `client/dist` at the start of each rebuild, so a page load inside that
  second can get a 404 for a script; (4) that nothing but Caddy answers on 10.1.4.4 was checked
  from this machine only, not from another device on the network.
- **Why deferred** — (1) cannot run without the token; (2) the copy is the user-level worktree
  tooling's, outside this repository, and the hub cannot tell which checkout it runs in; (3) an
  atomic swap of the build folder needs a build script of its own for a one-second window on one
  reload; (4) needs a second device on the network.
- **Cost later** — (1) a token or DNS mistake shows at Patrick's first start, which the staging
  step in docs/lan.md is there to catch; (2) a worktree's editor that opens the wrong hub's 404;
  (3) a blank page until the next reload; (4) a loopback port reachable from the network unnoticed.
- **Trigger** — (1) Patrick's first start with the token, whose `certificate obtained` lines close
  it; (2) the next change to `worktree-birth.sh`'s `.env` copy, or a worktree editor seen opening
  on the wrong hub; (3) a blank page seen after a change; (4) the first check from the laptop
  (`curl http://10.1.4.4:3200/` should fail to connect), or a Docker upgrade.

## Playwright pages that load from the internet have no route out

- **What** — The Playwright toolchain (docs/toolchains.md, "Playwright") runs the browser in the
  agent's sandbox, whose only way out is the egress proxy, and Playwright is not told to use it:
  a page that loads an external script, font or image shows it missing, and `playwright screenshot
https://example.com` was not tried. The prompt says so (`definitions/playwright.ts` launchNote).
- **Why deferred** — Pointing the browser at the proxy (`--proxy-server` toward the relay's loopback
  port) was not run, and it makes untrusted page content part of the agent's blast radius while
  Chromium's own sandbox is off (`--no-sandbox`, findings §3); the first use is local files and a
  dev server on loopback.
- **Cost later** — An agent that screenshots or tests a page with a CDN dependency gets blanks and
  no way to fix it from the prompt; one spike run to find the flags, and a prompt line.
- **Trigger** — The first request to screenshot or test a page that needs the internet, or a project
  whose dev server proxies to an external API.

## Playwright toolchain, share_image always-on: tests the review found missing

- **What** — (3) The always-on `share_image` grant has no negative
  for another user's or a deleted agent (the `exists` guard in `org/reach.ts`) and none for a
  consult run, which gets no hub tools. (4) The tool catalog expectation in `library-roles.test.ts`
  is built from `alwaysOnHubTools`, the list the code under test reads, so it cannot fail on a wrong
  list. (Items 1 and 2, the zip reader's refusals and the malformed pinned browser sha256, were done
  with the media toolchains: `zip.test.ts` and one row in `install.test.ts`, which Inkscape's fonts
  zip made the trigger.)
- **Why deferred** — The review graded none a blocker: each is a short branch with the same shape as
  a row that exists.
- **Cost later** — A grant guard that stops holding gives a deleted agent's session the tool. A
  couple of rows.
- **Trigger** — The next change to the grants in `org/reach.ts` `grantedHubTools`.

## Playwright toolchain: code notes from the review

- **What** — (5) A pin written in the new form (`algorithm` and `digest`) cannot be read by an older
  hub, so a rollback reads every install made since as not installed by the hub (`notHubInstall`).
  (6) Stale text: `contextBreakdown.ts` line 407's note says hub tools come from org lines or
  attaching, where `share_image` now comes to every agent. (Items 1 to 4 and the `errors.ts` half of
  6 were done with the media toolchains: one `staysInside` check for every path a definition names,
  `zip.ts`'s race between a CRC failure and the time limit and its file with no read bit, and a note
  that the 16-bit entry count and the refusal of zip64 already cap a zip's entries at 65,534.)
- **Why deferred** — The older reader requires `sha256` in a pin, which only a rollback meets; the
  other is wording with no user-visible effect today.
- **Cost later** — A rollback needs the owner to remove and reinstall each toolchain version.
- **Trigger** — The next edit to `contextBreakdown.ts`, or the first planned hub rollback across this
  change.

## Playwright toolchain, share_image: documentation notes from the review

- **What** — The `share_image` description (`server/modules/claude/tools/shareImage.ts`) names no "your session has
  no working directory" refusal, which `sessions/hubImages.ts` can return, and
  `.claude/rules/tool-descriptions.md` asks for every refusal the agent can get. (The five
  `docs/toolchains.md` wording gaps of this entry were fixed with the media toolchains, whose edit of
  that file was the trigger.)
- **Why deferred** — A wording gap that no reader acts wrongly on today; the review found no claim
  that is false.
- **Cost later** — An agent meets the no-working-directory refusal without the description naming it.
- **Trigger** — The next edit to `server/modules/claude/tools/shareImage.ts`.

## npm's sha512 for playwright-core proves integrity, not authenticity

- **What** — The Playwright definition reads the registry's `dist.integrity` at install time from
  the same host as the tarball, so it proves the download is what npm serves, not who published it.
  The registry's ECDSA signatures and the package's provenance attestation, both listed beside
  `integrity`, are not checked (the same stand Node's and Rust's OpenPGP signatures have).
- **Why deferred** — Checking them needs the registry's public keys and a signature verifier in the
  hub, one more moving trust anchor; the other toolchains stop at integrity as well, and the
  browser zip's pin is ours.
- **Cost later** — A compromised registry could serve a hostile playwright-core with a matching
  digest to a hub installing it for the first time; an installed version is unaffected. Pinning the
  tarball's sha512 in `RELEASES` beside the zip's sha256 closes it for one row of data.
- **Trigger** — The next Playwright version row added (pin the core's sha512 in the row then), or
  any change that gives the hub a way to verify npm signatures.

## ImageMagick's policy: the build checks four attacks, the wider battery is run by hand

- **What** — `docker/imagemagick-policy.xml` stops an agent's `magick` from reading a file named in a
  label (`label:@file`), running an MSL script, taking a pipe, fetching a URL, rendering SVG or
  drawing past a size limit. The image build fails unless four of those are blocked
  (`docker/imagemagick-policy-check.sh`: msl:, a pipe write and a 20,000 px canvas, which Debian's
  own policy lets through, and label:@file, which it blocks too). The rest of the battery
  (`docker/imagemagick-policy-proof.sh`, 13 rows blocked by the policy and 5 more that
  read blocked for want of a coder, output in `.claude/spikes/media-tools/out/`) runs only when
  someone runs it; nothing in `bun run test` or the sealed checks does, since they need the image's
  `magick`.
- **Why deferred** — The testing rules write no tests for config files, and the four build probes
  are the cheap guard that fits the live exposure; the full battery needs a sandbox runner (the
  spike's was deleted, `git show c4144c8`) that does not fit the build.
- **Cost later** — A policy edited to allow SVG or `text:` or a Debian update that makes ImageMagick
  read the policy differently ships with the attack open and nothing red. Re-running the script is a
  minute.
- **Trigger** — Any rebuild of the image (a Debian package update arrives with it), and the next edit
  to `docker/imagemagick-policy.xml` or `docker/imagemagick-policy-check.sh`: run
  `docker/imagemagick-policy-proof.sh` in a sandbox and read every row, then compare with Debian's own policy.

## Blender's and Inkscape's version lookup reads "unverified" whenever the vendor's host is down

- **What** — A pinned-row definition looks a carried version up with a HEAD of its archive
  (`versionSource` in `definitions/blender.ts`, on the first mirror, and `definitions/inkscape.ts`,
  on inkscape.org, which answers 502 for minutes at a time). A refusal or a 5xx reads `unverified`, so
  Settings shows a warning on a version the hub has pinned and can install. The install does not
  depend on the lookup: it has mirrors (Blender's four, Inkscape's `media.inkscape.org`).
- **Why deferred** — For a carried version the answer is already known (the row is the proof the
  version exists), so the HEAD only says whether the vendor is reachable now; dropping it, or trying
  the mirrors in turn, changes `versions.ts`'s contract for every definition, which the review did
  not grade a blocker.
- **Cost later** — An owner adding Inkscape 1.4.4 while inkscape.org is down sees "couldn't check"
  on a version that installs fine. Fix: `carried` true answers `found` without a request, or the
  lookup follows `Archive.mirrors`.
- **Trigger** — The next edit to `versions.ts` or `VersionSource`, a third pinned-row definition, or
  the first report of an owner stopped by the warning.

## The media toolchains' installer tests: spots known to be thin

- **What** — (1) `install.test.ts` "a setuid file never arrives with its bit" takes either of two
  outcomes (refused, or installed without the bit), so the refusal branch is never run: unsquashfs as
  the hub's user always drops the bit. (2) The time-limit rows (`ms: 1` for tar and unsquashfs, `ms: 0`
  for zip) depend on a timer firing before a child process finishes: they hold because spawning
  takes longer than a millisecond, not by construction. (3) `xz --memlimit-decompress=512MiB` has no
  row (no xz stream that needs more than the limit is built). (4) The unsquashfs refusal rows assert
  unsquashfs's own words ("invalid characters in name", "unsquashfs could not read it"), which a
  squashfs-tools update can reword. (5) Mirror failover is tested with a 404 on the first mirror
  only, not a 5xx, a connection that does not answer, or a redirect off the origins.
- **Why deferred** — Each needs either a fixture the tools cannot make (a setuid file kept by
  unsquashfs needs root; a 600 MB xz dictionary), a clock the installer does not take, or more rows
  past the High-tier cap for the same branch; the review graded none a blocker.
- **Cost later** — (1) the refusal path could rot unseen; (2) a faster spawn makes a time-limit row
  flaky; (3) a bad memlimit flag ships untested; (4) a package update turns a row red for wording;
  (5) a failover bug that only shows on a hung mirror reaches an install.
- **Trigger** — The next edit to `unpack.ts`, `appimage.ts` or `firstAnswer` in `install.ts`, a
  squashfs-tools or xz-utils update that turns a row red, or the first install that fails on a hung
  mirror.

## `zip.ts` refusals that still have no row

- **What** — After `zip.test.ts` (14 rows): a name that is not UTF-8; a central directory outside the
  file; an entry that says it is a folder and a file at once; a local header not where the directory
  says; a deflate entry with no data; an entry that is not valid deflate; two entries colliding on
  the disk (a file and a folder of one name).
- **Why deferred** — Each is a short branch of the same shape as a row that exists, and rows past the
  High-tier cap of about 8 need a written justification that `zip.test.ts` already spends on the 14.
- **Cost later** — A refusal that stops refusing installs a broken tree whose checksum passed; a
  zip is only ever a pinned Chrome for Testing or font archive.
- **Trigger** — The next edit to `zip.ts`, or a toolchain definition that takes a zip the hub does not
  pin.

## The LAN front door trusts a proxy by name, and the media listener has no per-address limit

- **What** — (1) `server/transport/clientAddress.ts` trusts `X-Forwarded-For` from whatever address
  the name `caddy` (`HUB_TRUSTED_PROXY_HOST`, `compose.yml`) resolves to, looked up again every 10 s.
  Any container that gets that name on the `edge` network is believed about every client's address.
  A fixed address for `caddy` on `edge` would pin it. (2) The media listener
  (`server/modules/images/media.ts`, port 3201, reached through Caddy's `/api/v1/media`) is outside
  the app's rate limiter. It checks the sign-in cookie first and counts per signed-in user
  (`PUTS_PER_MINUTE`, `GETS_PER_MINUTE`), so a caller who is not signed in is refused with 401 but
  never counted by address.
- **Why deferred** — (1) Only `caddy` and the hub sit on `edge` today, and a fixed address means
  declaring the network's subnet in `compose.yml`. (2) A request
  with no live sign-in is answered before any image work; a limit by address would need the
  trusted-proxy key from (1) shared with a second listener. Not verified: whether the sign-in check
  costs a database read per request, which sets how much unlimited 401s cost.
- **Cost later** — (1) A container added to `edge` by mistake could pick any client's rate-limit
  budget, which un-throttles sign-in guessing. The fix is an `ipv4_address` for `caddy` and the hub
  trusting that address. (2) Unsigned traffic to port 3201 is unbounded, through Caddy from the LAN.
  The fix is a per-address counter in `media.ts` keyed by `rateLimitKey`.
- **Trigger** — (1) Any other service joining the `edge` network. (2) The first sign-up by a second
  person, or a 401 flood seen in the media listener's log.

## Caddy front door: small code and wording notes

- **What** — (a) `server/transport/clientAddress.test.ts` moves the clock but always calls
  `refresh()` itself, so nothing tests that `keyOf` starts a re-lookup once the last one is
  `LOOKUP_EVERY_MS` old, that a lookup past `LOOKUP_TIMEOUT_MS` keeps the last answer, or that
  concurrent callers share one lookup (`pending`). (b) The unset-host guard sits in `refresh`
  (line 106), not in `keyOf` (line 114): with `HUB_TRUSTED_PROXY_HOST` unset, `lookedUpAt` never
  moves, so every request calls `refresh()` and gets nothing from it. (c) The header of
  `server/modules/images/media.ts` says the client's dev server is the only thing that forwards
  `/api/v1/media` to the listener; Caddy does too (`docker/caddy/Caddyfile`). No other stale line
  in that file was found. (d) `compose.yml` disagrees with itself over `HUB_DOMAIN` and
  `EDITOR_DOMAIN`, not with `docs/lan.md`: the `caddy` service defaults them to `hub.redact.digital`
  and `edit.redact.digital` (lines 187 and 188), so it serves those names with nothing set, but the
  hub adds the hub origin to `WS_ALLOWED_ORIGINS` only when `HUB_DOMAIN` is set (line 95, `:+`) and
  moves the editors only when `EDITOR_DOMAIN` is set (line 133). With nothing set, Caddy answers
  and the hub refuses every write from that page. `docs/lan.md` step 3 already says to set both.
- **Why deferred** — None changes behaviour a user meets once `.env` is set as the doc says; (a) is
  a test of untested but simple code, (b) is one wasted call, and (d) wants a decision between
  defaulting the hub side too and having Caddy default to nothing.
- **Cost later** — (a) A change to the re-lookup passes the suite and is seen as every LAN client
  sharing Caddy's budget. (b) and (c) mislead a reader. (d) A fresh clone with the `lan` profile
  and no `.env` lines serves a page that cannot write.
- **Trigger** — The next edit of `clientAddress.ts` (a and b), `media.ts` (c), or the `caddy`
  service or `HUB_DOMAIN` lines in `compose.yml` (d).

## Migration 89's minor notes

- **What** — In `server/database/migrations/89-service-database-users.ts`: (1) The index
  `serviceDatabases_attachment_user_key` (one bare `hub_p<n>` database per attachment) is no longer
  needed if both databases are on one instance, since `serviceDatabases_instance_dbUser_key`
  (`instanceId`, `dbUser`) already refuses two rows with the same user there. Not verified: that a
  row's `instanceId` always equals its attachment's. (2) The order the up takes its locks is not
  written down: `serviceDatabases` (explicit), `serviceAttachments` (the new unique key), then
  `secrets` (the foreign key). What order a project delete takes them in was not checked. (3) The
  header says the `secrets` lock blocks writes "for the moment the existing rows are checked". The
  code takes no explicit lock there: adding the foreign key takes it, and a lock taken inside the
  migration's transaction lasts until commit. (4) Nothing in the schema requires a row on the bare
  `hub_p<n>` user to hold the attachment's own secret; `serviceDatabases_secret_fkey` only requires
  some `service` secret of the same user and project.
- **Why deferred** — An applied migration is not edited, so fixing (1) or (4) is a new migration,
  and none of the four gives a wrong result today: the tables are one row per attachment,
  database and secret.
- **Cost later** — (1) A dead index written on every database insert. (2) A later migration
  that locks the same tables in the other order can deadlock a deploy. (3) A reader trusts the
  header and holds the wrong picture of what is blocked. (4) A code path that wrote a bare user a
  different project secret would pass the constraints.
- **Trigger** — The next migration that touches `serviceDatabases`, `serviceAttachments` or
  `secrets`: it drops the index, adds the constraint for (4) if wanted, and states its lock order
  in its own header.

## The scrubbers of another account's names: a gap in one display, and the same code twice

- **What** — (1) An account whose attach fails reads its own database user as `[another account]`
  in the failed attach's text. Not verified, and a suspected cause: the text is scrubbed while the
  attachment row that would mark the user as the account's own may not be written yet
  (`instanceAccess.ts startTextsFor`, `scrubberForViewer`). (2) `instanceAccess.ts` and
  `projectTools.ts` each carry their own copy of the regex escape (`escaped`) and the longest-first
  sort of names (`toSorted((a, b) => b.length - a.length)`), and the two have already drifted: the
  end-of-name boundary is `(?![A-Za-z0-9_])` in one and `(?![A-Za-z0-9])` in the other.
- **Why deferred** — (1) The wrong word is shown to the account that caused the failure and
  names nothing of anyone else's. (2) A shared helper is a refactor of two security-facing
  scrubbers with no change to what they do.
- **Cost later** — (1) A confusing failure message. (2) A fix to the escape or the matching made
  in one copy and missed in the other, which leaks a name through the one left behind.
- **Trigger** — The next edit to either scrubber, or a third place that scrubs names.

## Per-database users made before their row is written, and provisioning on every launch

- **What** — (1) The edit that adds a database makes its user on the server before its row exists.
  A crash between the two leaves a user nothing names. `attachmentProvision.ts` provisions from the
  rows, never from what the server holds, so it never finds that user. An attach takes back such a
  user for its own project, but whether an edit's orphan is ever reused was not verified. (2)
  `ensureServed` (`attachmentProvision.ts`) provisions every attachment of a project at every launch
  and every `services_start`, and each database costs its own admin calls. (A related entry covers
  the launch-time sweep of session copies: "Every launch of a session-scoped project lists its
  server's databases".)
- **Why deferred** — (1) A crash inside that window has not been seen, and the leftover is a user
  with a password nobody holds. (2) Provisioning twice leaves the same state, and the attachment
  counts are small; nothing has measured the cost.
- **Cost later** — (1) Stray users on a server, and a later database of the same name meeting a user
  that already exists. (2) Every turn of a project with many databases starts later by the
  provisioning time. The fix is a pass that lists the server's `hub_p<n>_d<id>` users against the
  rows, and provisioning only what a row says changed.
- **Trigger** — (1) Any hub crash seen during an edit, or a user on a server that no row names.
  (2) A launch measured over 500 ms in provisioning, or a project with more than 20 databases.

## Service tests: noise and an unproven double move left by the ownership rewrite

- **What** — (1) After the access tests, closed connections write noise to the log. Not verified:
  which test or connection. (2) That a Postgres database moved twice reaches the same end state is
  proven against the test double and not against a real instance that ran the unreleased partial
  build of migration 89.
- **Why deferred** — (1) Noise only. (2) Only an instance that ran the partial build can show it,
  and `scripts/services-smoke.ts` (which needs the services daemon) is the place for a real-server
  run.
- **Cost later** — (1) Real errors hide among it. (2) A database left half-moved by the partial
  build stays so, found by its owner losing access.
- **Trigger** — (1) The next time a log is read to find a failure. (2) Running `bun run migrate` on
  the database that ran the partial build, which is the moment to run the smoke on it first.

## The hub, services and toolchain settings are global, not per account

- **What** — `HubSettings`, `ServicesSettings` and `ToolchainSetting` (`server/database/models`)
  carry no `userId`: a change on those settings pages changes it for every account. (Who may
  change them is a separate entry: "Any signed-in user may change the hub's settings".)
- **Why deferred** — Every account on the hub is Patrick's today, so one value serves all.
- **Cost later** — Per-account values need a `userId` column on each table, a migration that gives
  the existing row to Patrick's account, and each reader choosing the caller's row; the settings the
  hub reads outside a request (the stall watchdog, the idle timeout) need a rule for whose value
  applies. The longer the tables are global, the more readers assume one row.
- **Trigger** — The first time a second real person, not Patrick, is given an account that can
  reach those settings pages.

## Strategic plans: the Marketing Director's risk checks

- **What** — Three checks a marketing review asked for on strategic plans
  (`server/modules/planning/strategicCommit.ts`, `parent.ts`), none built: (1) a parent plan with no
  child plan running N days after its commit (a goal nobody is working); (2) expiry flags: S3's own
  data past its `expires` date, and the parent past its S7 `reviewBy` date, shown on the plan and to
  the owner; (3) two experiment rounds running on the same segment or channel at once, which muddies
  both readouts.
- **Why deferred** — Each needs a clock that wakes on a date (the board's date triggers could carry
  it) or a read across every open round, and no strategic plan has run yet to say which of the
  three bites first or what N is.
- **Cost later** — A stalled goal, stale evidence or two colliding rounds go unseen until someone
  reads the plan. Fix: a date trigger per parent for (1) and (2) filed at the commit, and a check
  in E2 that refuses a cell whose segment and channel an open round of the same parent already uses.
- **Trigger** — The first strategic plan the owner commits for a launched app, or a round's
  readout spoiled by another round on the same audience.

## Program and campaign child types for a strategic line

- **What** — S7's child types are the built sequences that write an operational plan
  (`shared/planning/sequences.ts` `childTypes`: rapid and experiment today). An always-on program
  (a channel run week after week) and a fixed-date campaign have no sequence, so a line cannot name
  them.
- **Why deferred** — No plan needs them yet; the experiment sequence finds what works before
  anything runs always-on, and a sequence written before its first use guesses its questions.
- **Cost later** — A line that should run always-on is planned as repeated experiment rounds, each
  past the round cap going to the owner. Fix: a `program` and a `campaign` sequence as rows in
  `sequences.ts` with their finishers, `sequencePlans` entries at the operational level (which adds
  them to `childTypes` with no other change), and their style records in
  `shared/validation/PlanStyles.ts`.
- **Trigger** — The first plan for the owner's launched app that needs always-on work or a
  fixed-date campaign.

## A revised parent's flagged children show only as text on the Plan tab

- **What** — `plan_revise_parent` (`server/modules/planning/revise.ts`) flags each open child plan
  in its situation paragraph and each open card in its notes. The Plan tab renders that text like
  any paragraph: no badge, no filter, nothing on the board card.
- **Why deferred** — A visible flag is a UI change, and no approved mockup exists for it
  (`.claude/rules` design fidelity: a UI phase starts with its design).
- **Cost later** — A worker on a flagged card sees the flag only by reading its notes. Fix: a
  mockup, then a flag field the board view carries and the Plan tab and card show.
- **Trigger** — The first plan_revise_parent call on a live plan, or the owner asking for it.

## Re-answering a reopened parent answer

- **What** — `plan_revise_parent` reopens a strategic plan's answer (its record's `reopened` list
  and `revisions` keep the finding and the old answer), but no planning sequence answers it again:
  the owner edits the plan by hand (PATCH /plans/:id with its style record) or a new strategic plan
  supersedes it, and `reopened` keeps the entry.
- **Why deferred** — The brief asked for the reopen, the version bump, the kept answer and the
  flags; a re-answer session (plan_start naming the plan to revise, seeded with its answers, the
  reopened ones and those built on them reopened, committing onto the same row) is its own change
  to the commit path.
- **Cost later** — A reopened answer stays reopened in the record however it is fixed by hand.
  Fix: the re-answer session above, clearing the entry as it commits.
- **Trigger** — The first plan_revise_parent on a live plan, or a second reopen of the same answer.

## Spend tracked against a plan's cap

- **What** — The cap guard counts what is committed against the spend cap the owner gave a
  strategic plan at S2 (S2's `committed` plus each experiment round's declared cost,
  `server/modules/planning/parent.ts` `parentFacts`), never what was spent. Nothing records spend,
  and the cap's period is stored with the plan and shown but no window resets it.
- **Why deferred** — Spend lives in the channels' own accounts; the hub has no feed of it, and a
  hand-entered number is a second record that drifts.
- **Cost later** — A round that spends more than it declared, or a cap period that has rolled
  over, is not seen. Fix: a spent field per round written from its readout card, summed beside
  committed, and the period's start stored with the plan's cap.
- **Trigger** — A round's readout showing spend over its declared cost, or a second period of the
  same cap.

## Lessons page wrinkles from the live test

- **What** — Two things a live test of the Lessons page found: (1) the Send panel offers a project
  whose folder is missing, and the send is then refused; (2) "Written by" shows "a deleted agent"
  for a moment while the agents load.
- **Why deferred** — Both are client polish on a page that works; neither loses a lesson or sends
  one wrong.
- **Cost later** — An owner picks a project the hub cannot send to and has to pick again; a reader
  sees a false "deleted" flash. Fix: the Send panel leaves out projects whose workspace is not
  ready, and "Written by" waits for the agents to load.
- **Trigger** — The next edit to the Lessons page's Send panel or its "Written by" line.

## An archived plan still blocks its project's delete, and no plan can be deleted

- **What** — Migration 93 makes every plan belong to a project, and the project delete refuses
  while it has any plan (409, `server/modules/projects/projects.ts` assertNoPlans, which counts
  plans of every status). `archive_plan` landed and settled nothing here: it is cancel, which keeps
  the plan's `projectId` (`server/modules/board/agentPlans.ts`), so a project whose plans were all
  archived is refused exactly as before. The hub still has no way to delete a plan, so the only way
  to delete such a project is to move each plan, cancelled ones included, to another project first,
  and a user's only project holding plans can never be deleted.
- **Why deferred** — What a project's delete does to its plans (move them, ignore the cancelled
  ones, cancel the live ones, remove them all) is the owner's call, and the options trade against
  each other: removing plans loses the history the after action reviews, lineage and superseded
  links read, and leaving cancelled plans in place leaves rows nobody sees. Building a delete route
  now would decide it first.
- **Cost later** — An owner who wants a project gone moves its plans one by one, the hidden
  cancelled ones too. Fix: assertNoPlans ignores cancelled plans and the delete moves them to the
  user's first project, or a plan-delete route, or a project delete that cancels and moves its
  plans.
- **Trigger** — The first request to delete a project whose plans are all cancelled or archived,
  or the next edit to `assertNoPlans` or to the plan PATCH's project move.

## The single-card route of guided planning is not held for the owner's approval

- **What** — When routing ends at one card (one area, one agent, no unknowns, nothing hard to undo;
  `server/modules/planning/finish.ts` makeCard), the hub makes one unassigned backlog card with no
  plan, and nothing asks the owner before it is started. The rapid operational, strategic and
  experiment commits are approved by the owner at their draft review (O14, S8, E8) and need no
  card; this route has no draft review and makes no plan, so it is the one path where the owner
  sees nothing before work can start. The research, simulation, marketing and MDMP routes make
  nothing of their own (R7 sends them to rapid, which is reviewed, or abandons them).
- **Why deferred** — The owner scoped the approval to plans. The hold is a plan's state
  (`boardPlans.approval`), and this route makes no plan, so gating it needs a card-level hold
  instead, a second mechanism for the smallest kind of work, which reaches no one but its own agent
  until a lead or the owner assigns and queues it.
- **Cost later** — Small work can start without the owner having seen it. The fix is to make the
  route file an approval card with the card's own text and hold the card on it (a held flag on the
  card read by `write.ts` setStatus beside `holdingPlan`), about half a day with tests.
- **Trigger** — The next edit to the card route in `finish.ts` makeCard, or the owner asking to see
  single-card work before it starts.

## Plans and cards from before migration 94 are not held for the owner's approval

- **What** — Migration 94 adds `boardPlans.approval` as null for every existing plan, so every plan
  and card that existed before it, queued or not, can start as before; nothing was backfilled.
- **Why deferred** — The owner asked for existing work to be grandfathered: a backfill would rewrite
  stored rows and stop work already planned and running, and the owner already saw these plans
  the way they were planned before.
- **Cost later** — An old queued plan nobody approved can still be started. Holding one later is
  not possible through the app: nothing answers an "Approve plan" card now (see "A plan left pending
  has no way out"), so it takes a way for the owner to release a held plan first.
- **Trigger** — The owner wanting an old plan reviewed before it goes on, or the first old plan
  found started that the owner would have stopped.

## Cards an agent makes with create_task are not held, and the owner's approval does not freeze the plan after it commits

- **What** — create_task (`server/modules/claude/tools/boardWrite.ts`, `server/modules/board/tasks.ts`
  createTask) makes a card with no plan, or on any plan, and a lead can assign and queue it for an
  agent to accept; no approval card is filed. That includes a card put on the plan row a rapid
  session writes at O1 (`server/modules/planning/rapid.ts` createRow), whose approval is null until
  the session commits it approved, so such a card can be started before the plan is committed. A
  card put on a held plan is held with it (`write.ts` holdingPlan), and the only held plans now are
  those left pending before the fold. The owner's own REST and UI writes (POST /plans, PATCH
  /plans/:id, POST /tasks, a move) are the owner's act and need no gate. Related: the owner approved
  the draft, not the plan as it stands later. Once it commits, its planner or a lead can rewrite its
  cards' titles, notes and exit tests (update_task, `tasks.ts` updateTaskAsAgent) and create_task can
  add cards to it, with nothing held and nothing to compare against the draft the owner saw.
- **Why deferred** — The owner scoped the approval to the planning commits; create_task is how a
  lead hands out work it already owns, and gating it means an Inbox card per card, which the owner
  did not ask for. Freezing an approved plan is a second rule over every card edit, and nothing yet
  edits an approved plan's cards in practice.
- **Cost later** — An agent can start work outside any plan the owner approved, or start work the
  owner approved only in an earlier wording. Fixes, each small: set the rapid plan row pending from
  O1 with no card, and let the commit's approveAtReview release it (cleared again when an abandon
  keeps the plan); route agent-made cards through an approval card where the owner wants one;
  refuse an agent's field edits and new cards on a plan after its commit (one `holdingPlan`-style
  read in updateTaskAsAgent and insertTask), or fingerprint the cards at the commit and refuse
  later edits.
- **Trigger** — The next edit to create_task, to the update path in `tasks.ts` updateTaskAsAgent or
  to rapid.ts createRow, an agent found starting work on a plan row before its commit, or the first
  time an agent edits or adds a card on an approved plan in a real run.

## A plan left pending has no way out

- **What** — Nothing in the hub answers an "Approve plan" card any more (the answer path was deleted
  once no plan was pending: `git log --grep=planning-chat-first`), yet the hold on a plan whose
  `boardPlans.approval` is `pending` stays: `server/modules/board/write.ts` holdingPlan and heldText,
  the pending-parent refusal in `server/modules/planning/parent.ts` openLine, the 'pending' value in
  migration 94's CHECK, and the pending line of `server/modules/claude/tools/boardRead.ts`. A plan
  written pending (a database restored from a backup older than the fold) would hold its cards, and
  its lines' child plans, for good. `rejected` is written by nothing either; the plans that carry it
  are the cancelled ones, and the hold on them is the point.
- **Why deferred** — The owner's hub has no pending plan (`SELECT count(*) FROM "boardPlans" WHERE
"approval" = 'pending'` was 0 when the path was deleted) and nothing writes one; dropping
  `pending` from the CHECK is a migration, which the deletion did not need.
- **Cost later** — A restored pending plan can only be released by an UPDATE on the row, and the
  refusal texts tell its agents to do nothing on it. Fix: drop `pending` from the hold query, from
  openLine, from boardRead's approvalText and from the CHECK with a migration that first sets any
  pending row to approved or rejected.
- **Trigger** — A pending plan found on any hub, or the next migration that touches `boardPlans`.

## Moves between working statuses skip the plan hold

- **What** — The hold refuses only a move from a status before work into inProgress, needsReview,
  inReview or done (`server/modules/board/write.ts` setStatus). A card already done when a hold
  reached its plan (the owner re-parenting a plan, or an agent moving a done card onto a held plan)
  can be reopened done to inProgress by the owner, its lead or a grant holder on done. And an agent
  may move an inProgress card onto a held plan (`server/modules/board/tasks.ts` updateTaskAsAgent
  refuses only moving a card off one), so a later rejection cancels work the owner never saw on
  the plan's approval card. Only a plan left pending or rejected holds, so this no longer reaches a
  plan committed after the fold.
- **Why deferred** — Both need a card that started outside the gate and was then put on a held
  plan; neither starts unapproved work from a plan's own cards.
- **Cost later** — Rare reopened or cancelled work. Fix: hold every move into a working status, not
  only those from before work, and refuse an agent moving a started card onto a held plan.
- **Trigger** — The next edit to `write.ts` setStatus or to the update path in `tasks.ts`, or the
  first card seen reopened or cancelled this way.

## Cancelled plans: gaps left when archive_plan landed

- **What** — Four loose ends around a cancelled plan. (1) Nothing stops a card being created on, or
  moved onto, a cancelled plan; archive_plan's lock only holds while the cancel runs. (2) The owner's
  REST PATCH can cancel a plan that still has open cards and records no reason, so the Plan tab hides
  cards the board still shows. (3) A cancelled plan's reason is found by reading the last
  `**Cancelled**` line out of its text (`board/agentPlans.ts`), since no column holds it. (4) The
  closed-cards list's Plans filter (`ClosedList.tsx`) still offers cancelled plans.
- **Why deferred** — archive_plan's contract was the owner's call (cancel is the archive, hidden by
  default) and each loose end sits outside it: (1) and (2) change the owner's write path and the
  card writes, (3) needs a migration, (4) is a client filter on a list that works.
- **Cost later** — (1) and (2): a live card under a hidden plan that nobody sees on the Plan tab.
  (3): a hand-edited paragraph can lose the reason. Fix: card writes refuse a cancelled plan, the
  PATCH to cancelled runs the open-cards check and takes a reason, and a `cancelReason` column
  replaces the text parse. (4): an owner picks a plan that is hidden everywhere else.
- **Trigger** — The first card found under a cancelled plan, the next edit to the plan PATCH or to
  card create and move, or the next migration that touches `boardPlans`.

## An agent that changes its instance's admin password breaks the instance, and the advice says retry

- **What** — Every attachment hands its project the instance's admin login, and the instance's
  health check signs in with the password it read from the container's own environment
  (`definitions/mysql.ts` `healthcheck`, `definitions/dragonfly.ts`). An agent that changes MySQL
  root's or Dragonfly's default password makes the container unhealthy at its next start, the
  instance goes to `failed`, and every launch of that project fails with a `service` turn error. The
  agent-facing cure text for a provision failure (`attachmentProvision.ts` `cureOf`, kind
  `provision`) tells the agent that `services_start` tries again, which cannot cure it. The only cure
  is a wipe. Postgres is unaffected, since `pg_isready` needs no password.
- **Why deferred** — The tool descriptions and `docs/services.md` already tell agents not to change
  the admin password. A fix has to choose between a health check that does not need the password
  (a TCP or protocol ping), a hub-side reset of the admin password, or a refusal the instance can
  give before the change; none was chosen, and a wipe loses only testing data.
- **Cost later** — An agent that ignores the warning loses a project's services until the owner
  wipes them, and is told a retry will help. Fix: a password-free health check per definition and
  a `cureOf` line that says the owner must wipe the instance.
- **Trigger** — The first session or review that finds an agent changed an admin password, or the
  next edit to `healthcheck` in any definition or to `cureOf`.

## A Postgres or MySQL admin in a service container can run code in the services daemon's network

- **What** — The admin login is a superuser on its own instance. On Postgres that includes
  `COPY ... FROM PROGRAM`, which runs a command inside the service container, outside the sandbox's
  per-instance relay limits. `docs/services.md` says a rule in the daemon's network namespace drops
  new connections from the container bridge to the hub and the host. What that container can still
  reach on the daemon's network (other projects' published service ports) was not checked.
- **Why deferred** — The owner chose admin access on a dedicated instance deliberately, and every
  other instance's admin password is a random 32-character value, so what is open is network reach,
  not credential reach. Testing it needs a run inside the real services daemon.
- **Cost later** — If a service container can open connections to another project's instance, an
  agent with `COPY ... FROM PROGRAM` can try that instance's users from inside it. Fix: a drop rule
  between service containers on the daemon bridge, proven by one container dialling another.
- **Trigger** — The next change to the daemon's network rules or to what a service container's
  bridge can reach, or the first project whose agent runs shell commands from inside a service.

## Migration 96: a name clash on the renamed admin variable, an untested down branch, and a down header that leaves out two facts

- **What** — Four loose ends in `server/database/migrations/96-own-instances.ts` and its step.
  (1) A renamed admin variable (`DB_ADMIN_USER_<attachment id>`, lines 176-179) is never checked
  against the names the project already holds. A project with a typed secret `DB_ADMIN_USER` and a
  variable already named `DB_ADMIN_USER_<id>` makes the insert violate
  `serviceEnvEntries_project_envName_key`; the migration rolls back and the deploy waits for a hand
  edit. (2) The step's down only runs while the shared row still exists, so the branch that makes a
  new shared row (lines 270-281, the one a real rollback takes after the hub's first start has reaped
  the old one) never runs in the test. (3) The down's header does not say that after the first hub
  start a rollback hands each attachment an empty shared server (reconcile already deleted the data),
  or that it must run with the hub stopped. (4) The migration locks the service tables before the
  `projects` row, the reverse of migration 76's order, so a project delete during a migration with the
  hub up could deadlock; the 10 s `lock_timeout` makes it fail loudly and roll back.
- **Why deferred** — None ships wrong or breaks the build. (1) needs a name no hub makes; the rehearsal
  fails before the real migrate, and nothing is lost when it rolls back. (2) reads correctly. (3) and
  (4) are comments and a lock order that only matters with the hub up, which the deploy order rules out.
- **Cost later** — (1) A stuck deploy until someone renames a variable by hand; fix: loop until the
  suffixed name is free, or fail naming it. Before a live migrate, check no `secrets.envName` or
  `serviceEnvEntries.envName` matches `^(DB|REDIS)_ADMIN_(USER|PASSWORD)(_[0-9]+)?$`. (2) A wrong down
  found at the first real rollback; fix: a `beforeDown` that deletes the shared row. (3) A rollback that
  surprises the person running it. (4) A rolled-back migration under a concurrent project delete.
- **Trigger** — The next edit to migration 96 or its step, the first rehearsal that reports a name
  clash on those variables, or the first rollback of 96.

## A project's Sessions tab opens any session its address names

- **What** — `SessionsPage` takes `?id=` from the address and opens that session whatever project it
  belongs to, so `/projects/1/sessions?id=<a session of project 2>` shows project 2's session under
  project 1's tab, with no row of the list selected.
- **Why deferred** — The sessions are the owner's own, so nothing is exposed, and the UI never builds
  such an address (every link into the tab is made from a session of that project).
- **Cost later** — A pasted or stale address reads as a project's session that is not its own;
  closing it means checking the opened session's `projectId` against the tab's and showing the
  not-found state, or redirecting to the right project's tab.
- **Trigger** — The next edit to how `SessionsPage` reads `?id=`, or a link into the tab built from
  anything but a session of the project.

## The Sessions tab's list and the links into it use different session sets

- **What** — The tab's list is `useSessions()` (`topLevel=true`: what the owner started), while
  `newestLead` (`projects/leadSession.ts`, Talk to lead) and the Overview's dock tiles read every
  session, dispatched ones included. A dock tile for a dispatched agent, or a lead a chief dispatched,
  opens that session in the tab although the tab's list does not show it, so no row is highlighted.
- **Why deferred** — The conversation and the agents pane open correctly from `?id=`; only the list
  highlight is missing, and the global Sessions page has the same gap for `/sessions?id=<agent>`.
- **Cost later** — A link lands on a conversation with nothing selected in the list. The fix is to
  highlight the row of the session's top-level ancestor (and select the agent in the tree), or to make
  the tile and Talk to lead link to that ancestor with the agent picked.
- **Trigger** — The next edit to `SessionsPage.tsx`'s selection, `leadSession.ts` or the dock's link,
  or a report of a tile that opens an unselected list.

## The Sessions tab holds a second session socket while it shows

- **What** — `SessionsPage` runs `useSessionActions`, which opens its own session socket (it follows
  the open tree and carries the live store), beside the project page's one running-state socket. The
  tab shows two sockets while it is open and one again when it hides, as the tab is not kept mounted.
- **Why deferred** — It is how `useSessionSocket` works for the global page too, the two carry
  different subscriptions, and nothing a user sees differs. Sharing one connection means a socket
  provider above both pages.
- **Cost later** — Twice the reconnect work and subscriptions while the tab shows.
- **Trigger** — A third view on the project page that needs a session socket, or the next edit to
  `useSessionSocket.ts` or `useReconnectingSocket.ts`.

## The Usage page's reviewer query scans taskVerifications for the user's reviewers

- **What** — The Agents lens's reviewer figures (`server/modules/usageStats/agents.ts`, `reviewers`)
  start from `SELECT DISTINCT "agentId" FROM "taskVerifications" WHERE "userId" = $1`, and no index
  on `taskVerifications` leads with `userId` (it has `("taskId", "round")` and the unique
  `"sessionId"`), so Postgres reads the whole table on every Agents lens and agent detail request.
  The fix is a migration adding an index on `("userId", "agentId")`, with its chain-test step.
- **Why deferred** — A verification row is one per verifier session, so the table grows with
  verifier runs only and is small; a scan of it costs less than a migration, its step file and a
  rehearsal before the next live migrate, and nothing has measured the query as slow.
- **Cost later** — The scan grows linearly with every verification of every user, and runs on each
  Agents lens and agent detail read. The fix is one additive index migration (no data change, about
  an hour with its step file), plus the rehearsal before it reaches a live database.
- **Trigger** — The usage endpoints (`/api/v1/usage/*`) take over 300 ms at the 95th percentile, or
  `taskVerifications` passes 50,000 rows.

## planLimitReports: a rollback drops the history uncounted, the no-duplicate guard rests on one queue, and nothing prunes

- **What** — Three loose ends in the plan-limit history (`server/database/migrations/100-plan-limit-reports.ts`,
  `server/modules/claude/planLimitHistory.ts`). (1) The migration's `down` is `DROP TABLE` with no count
  of the rows it deletes, so a rollback silently resets the Usage page's tokens-per-1% estimate to
  learning. (2) `recordReport` writes a row only when the newest stored one differs, and that check
  and the insert are not one atomic step: nothing in the table stops two writers from storing the
  same figures twice. What prevents it today is the single in-process queue in `planLimits.ts`; there
  is no unique key behind it. (3) Nothing deletes old rows; every change of either window adds one.
- **Why deferred** — The hub runs as one process, so the queue serializes every write; a unique key
  needs a rule for what makes two reports "the same" across a window's reset that nobody has needed
  to state. Rows are a few per day per account, so the table is small, and a rollback of 97 is a
  decision made with the rehearsal's report in hand.
- **Cost later** — (1) A rollback costs weeks of calibration (about an hour to say so in the down's
  header and log the count). (2) A second process writing the table would store duplicates, which
  count twice in the list of reports and, for samples, in the pooled estimate; fixing it means a
  unique index on `(accountId, window, resetsAt, percent, measuredAt)` or an upsert, plus a chain-test
  step. (3) Growth is linear and slow; a prune by age is one statement.
- **Trigger** — A second hub process sharing a database, the table passing 100,000 rows, or the first
  rollback of 97.

## The Usage page's parent-chain walks carry no user filter

- **What** — The recursive queries that climb a session's parents to its chat root
  (`server/modules/usageStats/attribution.ts` `ATTRIBUTED`, `agents.ts` `runsOf`, `chats.ts`
  `liveRoot`) join `sessions` on `parentSessionId` alone, with no `userId` condition on the recursive
  step. The usage rows and the starting sessions are filtered by user; the parents above them are not.
- **Why deferred** — Nothing in the hub can parent a session to another user's session today (a
  dispatch is made from the caller's own session), so no query can reach a foreign row.
- **Cost later** — If a change ever lets a session be parented across users, another user's session
  title and id would reach the caller's chat names and roots. Adding `AND s."userId" = $1` to each
  recursive step is about an hour and costs one index-friendly condition per level.
- **Trigger** — Any change that lets a session be parented across users, or the next security pass
  over these queries.

## Accessibility notes on the Usage page

- **What** — Findings from the accessibility review of the Usage page that this round did not fix.
  Faint text (`#5d636b` on `#0c0d0f`, about 3.2 to 1) is below AA across the Cost column, counts, card
  labels and axis ticks, and the token is project-wide. The scatter dots are smaller than the 24px
  minimum target (the same action exists on every row and card). Some information lives only in
  tooltips a keyboard cannot reach: the token share percentage, the status badge tips (a verifier's
  findings are page text now) and the model chip. The dot used for an empty cell is read aloud as "middle dot". Sub-agent nesting is conveyed by
  indent only. The share bar is a focusable image inside a row that toggles on Enter (the tab sparklines were
  made plain images in the Usage review's fix round; this bar is the same class and was left). The idle sort
  arrow shows only on hover. Heading levels in the lens list and the estimate panel skip a level.
  Escape in the search box pulls focus out of it.
- **Why deferred** — None breaks a task: every action has a keyboard path, and the contrast token is
  shared by every page, so changing it for this one page would make it the odd one out.
- **Cost later** — The faint token is a design decision across the whole app (about half a day to
  pick and check a lighter value against every surface); the rest are small edits, about two hours
  together, each in one component.
- **Trigger** — The next change to the project's colour tokens, or an accessibility pass on the page.

## The Usage page's summary, lenses and agent detail are read separately

- **What** — Three reconciliation gaps in the usage endpoints (`server/modules/usageStats`). (1) The
  summary and each lens are separate requests with their own `now`, so while a run is writing the
  Tokens tile and a lens total can differ by a few rows. (2) The Agents lens answer carries `total`
  and `noAgent`; the client reads only `total.runs` (`LensList.tsx`, to show "nothing ran" for an
  empty range) and never renders `noAgent` or the total's figures, so its column cannot be reconciled
  with the tile the way the other three lenses' outside rows can. (3) `agentUsageDetail` runs the whole Agents lens
  to build one agent's row.
- **Why deferred** — (1) settles on the next read and no figure is wrong for more than a few seconds;
  fixing it means one endpoint answering everything at one `now`, a contract change for the client.
  (2) is data the page does not show, not a wrong figure. (3) is one extra query set per detail open, on a table the
  indexes serve.
- **Cost later** — (1) A user comparing two numbers mid-run sees a small mismatch and reports a bug.
  (2) Showing a "No agent" row in the Agents lens needs the client to render `noAgent`, about an
  hour. (3) The detail endpoint's time grows with the number of agents; computing one agent's row
  directly is about half a day with the tests.
- **Trigger** — A report that the totals disagree, or the detail endpoint (`/api/v1/usage/agents/:id`)
  passing 300 ms at the 95th percentile.

## The Usage page differs from its mockup in two places the estimator decides

- **What** — Two differences from `docs/mockups/usage.html`, recorded as the current state. The list of
  plan-limit reports in the right-hand column shows each report's reported percent where the mockup
  shows a from-to rise (the built estimator pools tokens from the window's start, so a rise between
  two reports is not a quantity it has). When the estimate is learning, the weekly chart plots tokens
  where the mockup plots percent (with no estimate there is no percent).
- **Why deferred** — Matching the mockup needs a decision on what the estimator should be: a rise
  between consecutive reports would pair each report's tokens with the span since the previous one, a
  different estimator from the pooled one. The percent axis cannot exist without an estimate.
- **Cost later** — A from-to rise means a new estimator, its tests and a change to the reports query,
  about a day; showing percent while learning would need a stand-in estimate the hub does not have.
- **Trigger** — The owner asking for either to match the mockup.

## A run records no account

- **What** — `runs` has no `accountId`, so the Usage page's Reliability tab, and the Efficiency tab's
  API requests (`sessionRequests`, which carry none either), place a run on an account through its
  usage rows: those of its session written from its start up to the next run's start
  (`server/modules/usageStats/sql.ts` `RUN_RESULT`, `RUN_ACCOUNT`). A run that wrote no usage row
  (one that failed or was stopped before its first result) takes `sessions.accountId`, the account
  the session ran on last, so such a run of a session that has since moved accounts is counted on
  the later account. The fix is a migration adding `runs.accountId`, written when the run starts
  (`server/modules/sessions/runLog.ts`), with a backfill from the usage rows for the runs that have
  them, and its chain-test step; the two SQL pieces then read the column.
- **Why deferred** — The usage-tabs work order forbids a migration unless a query cannot run
  without one, and these queries run. Only runs with no usage row on a session that changed
  accounts are misplaced, and a session changes account only when a pin, its project's account or
  the default changes.
- **Cost later** — An early failure (an `auth` or `service` error, say) of a session that has since
  moved is shown on the other account's Reliability tab, where it reads as that account's error.
  The fix is about half a day: the migration, the backfill with its rehearsal, the write in
  `runLog.ts`, and the two SQL pieces.
- **Trigger** — The next migration that touches `runs`, a report of a run shown on the wrong
  account, or the first feature that needs a run's account on its own (a per-account run list or
  budget).

## The Usage page's `all` range re-reads every usage row once per figure

- **What** — Measured on a scratch database of 360,000 usage rows (two models per result), 7,200
  runs and 21,600 requests over 60 days: on `week` every usage read takes under 300 ms (Efficiency
  about 280 ms, Reliability 97 ms, Trends 17 to 55 ms, the Spend tab's summary and lenses 80 to
  125 ms); on `all` Efficiency takes about 2.2 s, Reliability 0.9 s, the chats lens 1.1 s, the
  agents lens 0.76 s and the summary 0.45 s (0.19 s, 0.45 s and 0.51 s for those three before each
  result's time was counted once). Each query recomputes the span's usage rows with the window that
  picks each result's lead row (`sql.ts` `LEAD`, a sort of every row by `resultUuid`), and
  Efficiency runs five such queries (usage, runs, requests, the misses' agents, the alarms list),
  each from the same CTEs. The fix is either a `lead` flag on `usage` written at record time
  (`claude/usage.ts` `recordUsage` knows each result's rows; a migration with a backfill), which
  turns the window into a column read, or one query per tab that computes the CTEs once.
- **Why deferred** — `week` is the page's default and answers well inside the page's budget; `all`
  is read on demand. The flag needs a migration, which the usage-tabs order allows only when a
  query cannot run without one.
- **Cost later** — An `all` read of the Efficiency tab grows with every usage row, about 6 µs a
  row today. The flag with its backfill and rehearsal is about half a day; merging Efficiency's
  queries is about the same, with the tests in `usage-tabs.test.ts` unchanged.
- **Trigger** — Any `/api/v1/usage/*` read on the real database taking over 3 s, or `usage`
  passing 500,000 rows.

## The Quality and Waiting tabs work out each card's account from usage on every read

- **What** — A card has no account, so the Usage page's Quality and Waiting tabs
  (`server/modules/usageStats/quality.ts`, `waiting.ts`) place each card on the account holding most
  of its workers' tokens, read on every request from the usage rows its worker sessions wrote while
  they held it (`cards.ts` `cardWork`). Measured on a scratch database of 6,000 cards (about 100 a
  day), 49,800 card events, 21,600 verifier runs and 428,000 usage rows: on `week` Quality takes
  about 400 ms (two statements of about 225 ms each, the first resolving the accounts of the 4 weeks
  of cards its recurring findings read) and Waiting 220 ms; on `all` Quality 1.3 s and Waiting
  0.6 s. The fix is a stored card account: a column on `tasks` written as worker usage is recorded
  (`claude/usage.ts` `recordUsage` knows the session; the card is the one it holds in inProgress),
  with a backfill from the usage rows and its chain-test step, after which both tabs read the column.
- **Why deferred** — The usage-tabs work order forbids a migration unless a query cannot run without
  one, and these run; `week`, the page's default, answers in under half a second on a board far
  busier than today's.
- **Cost later** — Each read grows with the cards in the range and the four weeks before it, about
  0.15 ms a card on Quality. The column, its write in `recordUsage`, the backfill with its rehearsal
  and the two queries' rewrite are about a day, with `usage-tabs-cards.test.ts` unchanged.
- **Trigger** — A Quality or Waiting read (`/api/v1/usage/tabs/quality`, `/tabs/waiting`) on the
  real database taking over 300 ms on `week` or 3 s on `all`, or `tasks` passing 20,000 rows.

## The Tools tab's `all` range sorts every call the account's runs made

- **What** — The Usage page's Tools tab (`server/modules/usageStats/tools.ts`) and Efficiency's time
  in tools (`efficiency.ts` `toolGroups`) read every call of the range's runs from `toolCalls` and
  work out each run's time in tools (the union of its calls' intervals, `runToolMs`) with two window
  functions over the calls sorted by run and start. Measured on a scratch database of 499,200 calls
  over 2,400 runs (about 208 a run, 60 days): on `week` the Tools tab takes 250 to 290 ms and
  Efficiency 180 to 190 ms; on `all` the Tools tab about 2.0 s and Efficiency about 1.3 s, of which
  the union over every call is about 1.1 s. The fix is a run's time in tools stored once, when its
  calls are captured (a column on `runs`, or a row per run, written by `toolCapture.ts` with a
  backfill), so both tabs add stored figures; the per-call figures stay as they are.
- **Why deferred** — `week`, the page's default, answers in under 300 ms on a history far longer
  than the hub has; the stored figure needs a second migration and a backfill, and the union's
  definition (calls side by side counted once) was decided in this order, so it is better stored
  once the client has shown it is the figure wanted.
- **Cost later** — An `all` read grows with every call, about 4 µs a call on the Tools tab. The
  column, its write in the capture, the backfill and the two queries' rewrite are about half a day,
  with `usage-tools.test.ts` unchanged.
- **Trigger** — A Tools or Efficiency read (`/api/v1/usage/tabs/tools`, `/tabs/efficiency`) on the
  real database taking over 3 s on `all` or 300 ms on `week`, or `toolCalls` passing 500,000 rows.

## A run's tool calls that its own capture cannot see wait for the backfill

- **What** — Each run's end captures the calls stored since the run started, less a minute
  (`server/modules/usageStats/toolCapture.ts` `startToolCallCapture`). Two kinds of call are left
  out until `bun run tools:capture --all` is run by hand: those of a run whose capture failed (it is
  logged, "capturing the tool calls of run … failed"), and a call whose tool_use entry was stored
  more than a minute before the run that stored its result started (a call left waiting across
  runs). Both stay in the transcript, so `--all` takes them, and no call is ever written twice.
- **Why deferred** — Neither has been seen: a capture fails only when the database does, and the CLI
  writes an interrupted call's result in the same run. Reaching back further on every run's end
  would re-read a session's whole transcript each time (300 ms on 4,000 entries against 3 ms for
  one run's rows), work that grows with the session for calls that are not there.
- **Cost later** — Until `--all` runs, the Tools tab and Efficiency's In tools read those calls as
  never made. A retry of a failed capture at the next run's end (remembering the failed run's start)
  is about an hour.
- **Trigger** — The first "capturing the tool calls of run … failed" line in the hub's log, or a run
  whose Tools figures miss a call its session view shows.

## The Tools tab shows tool labels as they were scrubbed when the run closed

- **What** — A tool call's label is scrubbed once, with the session owner's redactor as it stood
  when the call was captured (`server/modules/usageStats/toolCapture.ts`, where `toolLabel` runs
  with `loadRedactor` and the labels are written), and the Tools tab returns it as stored
  (`server/modules/usageStats/tools.ts`: a group's `slowestLabel`, a call's `label`, a test
  command's `testKey`, which is derived from the label). The session view scrubs on every read
  (`server/modules/secrets/redact.ts` says so), so a secret the owner registers after a call was
  captured shows in plain text on the Tools tab and nowhere else. Only the owner can read his Tools
  tab. Beside it: a session whose `userId` is null is captured with no redaction at all
  (`NO_REDACTION`), since it has no owner whose secrets could be loaded.
- **Why deferred** — Patrick ruled it parked, not fixed, in the Usage review's fix round
  (`git log --grep=usage-review`): the exposure is to the owner alone, of a secret he typed into a command
  before registering it, and the fix touches every Tools read path.
- **Cost later** — Scrubbing with the current redactor in the Tools read paths (the slowest label,
  the call lists and the test commands' keys), plus a test that seeds a label holding a secret
  registered after the capture: about an hour. A `testKey` grouped before the scrub would also need
  the grouping to run on the scrubbed text.
- **Trigger** — The owner registering a secret that already appears in a Bash command, or any change
  to the Tools tab's read paths, whichever comes first.

## The plan-limit estimate re-sums usage once per weekly report

- **What** — `tokensPerPercent` (`server/modules/claude/planLimitHistory.ts`) reads every sevenDay
  report of the account with no LIMIT, and for each one sums the account's usage over that report's
  window (`SAMPLE_TOKENS`, a correlated subquery per report). Reports land about 96 times a week,
  so each read of the Usage summary sums a week of usage once per report ever stored, and the cost
  grows every week.
- **Why deferred** — The history is weeks old, so the read is a few dozen sums over the (accountId,
  createdAt) index, which the index's INCLUDE columns answer without the table; nothing has
  measured it as slow.
- **Cost later** — The summary's read grows linearly with weeks of history. The fix is to keep only
  each window's last report as a sample (one per reset), or to cap the samples at the newest N
  windows, with the estimator's tests rerun: about two hours.
- **Trigger** — The Usage summary read (`/api/v1/usage/summary`) over 300 ms, or 20 weeks of
  reports on one account.

## The picker tab's cap changes read every call before the range's end

- **What** — `capChangesOver` (`server/modules/usageStats/picker.ts`) runs `lag()` over all of the
  user's picker calls of the purpose from the first one up to the range's end, to find where the
  timeout cap changed, whatever the range.
- **Why deferred** — Picker calls are one per message sent, so the table is small, and the window
  needs every earlier call to know the cap before the range's first one.
- **Cost later** — Every Rules and picker read sorts the whole history of calls. The fix is a
  lateral read of the one call before the range's start plus the range's own calls, about an hour
  with `usage-picker.test.ts` unchanged.
- **Trigger** — A Rules or picker tab read over 300 ms, or 20,000 picker calls for one user.

## The rules' effect reads sessionRuleInjections by time with no index on it

- **What** — `sessionRuleInjections` is indexed on `ruleId` alone (migration 19), while the Rules
  tab's effect query (`server/modules/usageStats/ruleEffect.ts`) filters it by `createdAt` over
  the range, so Postgres reads the whole table on every Rules read.
- **Why deferred** — An injection is a rule sent into a session, a few per session, so the table
  is small; an index is a migration with its chain-test step and a rehearsal before the next live
  migrate, for a scan nobody has measured.
- **Cost later** — The scan grows with every injection of every user. The fix is one additive index
  migration on `("userId", "createdAt")` (or `("createdAt")`) with its step file, about an hour.
- **Trigger** — 50,000 rows in `sessionRuleInjections`, or the Rules read over 300 ms.

## runs has no index for a user's runs by start

- **What** — The Usage tabs read a user's runs started in the range (`server/modules/usageStats/tools.ts`
  `SPAN_RUNS`, Reliability, Efficiency's tool time) with `"userId" = $1 AND "startedAt"` in the
  range, and `runs` is indexed on `("sessionId", "id")` and its open rows only, so each read scans
  the table.
- **Why deferred** — The table is one row per run, tens of thousands a year, and the scan is
  cheap at that size; an index is a migration and a rehearsal.
- **Cost later** — Every such read grows with all runs of all users. The fix is one additive index
  on `("userId", "startedAt")` with its step file, about an hour.
- **Trigger** — 50,000 rows in `runs`, or any `/api/v1/usage/*` read over 300 ms.

## The Chats, Tasks and Plans lenses answer every row at once

- **What** — The Spend tab's Chats, Tasks and Plans lenses (`server/modules/usageStats/chats.ts`,
  `tasks.ts`, `plans.ts`) return every row of the range in one answer, with no page or cap, and the
  client filters and sorts them in memory.
- **Why deferred** — The rows are a few dozen to a few hundred a week; paging needs the client's
  search and sort to move to the server.
- **Cost later** — A long range on a busy account sends thousands of rows and a search keystroke
  re-filters them all. Paging with server-side search and sort is about a day across both sides.
- **Trigger** — A lens answering over about 1,000 rows, or a search keystroke visibly lagging.

## A replaced token keeps learning from the old plan's reports

- **What** — Removing an account's token (`server/modules/secrets/accounts.ts` `removeToken`)
  keeps the account and its `planLimitReports`. A token for another plan added to the same account
  then calibrates the tokens-per-1% estimate (`planLimitHistory.ts` `tokensPerPercent`) from the old
  plan's samples pooled with its own, so a share of the weekly limit reads against the wrong plan
  for as long as the old reports are kept, and nothing prunes them.
- **Why deferred** — An account's token is replaced for a different plan rarely, and the hub has no
  record of which plan a report came from to tell the samples apart.
- **Cost later** — Weeks of wrong weekly-limit shares after such a change. The fix is to delete the
  account's reports when its token is removed (or to stamp each report with the token's plan and
  read only the current one's), with a test, about two hours.
- **Trigger** — An account's token replaced with one for a different plan.

## A tool call's run is matched on runId alone

- **What** — `toolCalls.runId` references `runs ("runId")` alone, not `("runId", "sessionId")`, so
  the schema lets a call name a run of another session; only the capture
  (`server/modules/usageStats/toolCapture.ts`, which picks the run among the call's own session's)
  keeps a call and its run in one session.
- **Why deferred** — The capture is the only writer, and it cannot name another session's run. A
  composite key is a migration (a unique key on runs over both columns, and the new foreign key)
  with its step file and rehearsal.
- **Cost later** — A second writer that gets the run wrong would put one session's calls on another
  session's run, and the Tools tab would read them under the wrong agent and project. The migration
  is about two hours.
- **Trigger** — A second writer of `toolCalls`.

## Client test debts the Usage review found

- **What** — From the Usage page's review, in `client/src/features/usage`: (1) tests with no line
  naming the bug they catch and their tier; (2) date-dependent tests that assume the host's time
  zone; (3) the per-tab flow tests repeat the same render-and-switch setup in each file; (4) no
  test joins a real server answer to the client's valibot schemas, so the two sides' shapes are
  checked only against hand-written fixtures.
- **Why deferred** — None is a wrong figure on the page; each is suite hygiene, and (4) needs a
  fixture pipeline from server answers to client tests that nobody has designed.
- **Cost later** — (1) Tests no reviewer can grade for tier; (2) a red suite on a machine in
  another zone; (3) every flow change edited in each file; (4) a server answer that drifts from the
  client schema fails only in the browser. (1) to (3) are about half a day; (4) about a day.
- **Trigger** — The first shape drift between a server answer and its client schema, or the next
  edit to the usage feature's tests.

## The Usage page finds each worker row's run with a sort per row

- **What** — The row attribution (`server/modules/usageStats/attribution.ts` `heldCards`, the
  `"<name>_r"` CTE) finds the run holding each usage row with a lateral `ORDER BY "startedAt" DESC
LIMIT 1` over `runs`, served by the `("sessionId", "id")` index, so each row reads and sorts every
  run of its session. An index on `runs ("sessionId", "startedAt")` would make it one backward probe.
- **Why deferred** — A worker session has a few runs, so the per-row sort is over a handful of rows;
  the index is a migration with its chain-test step and a rehearsal before the next live migrate,
  for a cost nobody has measured.
- **Cost later** — Every Tasks, Plans, Quality and Waiting read pays a sort per worker row that grows
  with the session's runs. The index migration and its step file are about an hour, with no query
  change.
- **Trigger** — A worker session with a run count in the hundreds, or the Tasks or Plans lens taking
  more than about a second at `all`.

## The card-account read rejoins usage for columns it already read past

- **What** — `cardWork` (`server/modules/usageStats/cards.ts`) reads the usage rows of its worker
  sessions in `"cw_u"` with only id, session and time, then `"cw"` joins `usage` again by id for
  `accountId` and the tokens. Selecting those in `"cw_u"` and dropping the rejoin reads each row
  once.
- **Why deferred** — The rejoin is by primary key over the rows the attribution kept, and the Quality
  and Waiting reads are measured well under their budgets at today's size.
- **Cost later** — A second index probe per worker row on every Quality and Waiting read. The change
  is a few lines with `usage-tabs-cards.test.ts` unchanged, about half an hour.
- **Trigger** — The Quality or Waiting read over 500 ms at `all`.

## A run whose close write failed stays open until the next restart

- **What** — When a run's close write fails, `finish` in `server/modules/sessions/runLog.ts` logs it
  ("Session <id>: … run <runId> failed") and moves on, so the row keeps a null `endedAt` until the
  next start's `reconcileRuns` closes it. Meanwhile a later usage row of the same session that no
  newer run holds can take its start from that old open run (`attribution.ts` `heldCards` reads the
  run whose start and end, or open end, hold the row), stretching the row's span back to the old
  run's start.
- **Why deferred** — It needs two failures in a row, the close write and the next run's row, and the
  restart's `reconcileRuns` ends it; neither has been reported.
- **Cost later** — Until a restart, such a row can be given to a card the session held earlier in the
  old run's span. A retry of the close, or closing a session's older open runs when its next run
  opens, is about an hour with a test in `runs.test.ts`.
- **Trigger** — A second report of a run left open without a restart.

## The Tools tab writes the epoch expression more than once per call

- **What** — `callSpan` in `server/modules/usageStats/tools.ts` builds `extract(epoch FROM …)` for a
  call's start and its run's end and repeats each inside `least(…)` twice, so Postgres works each out
  more than once per call.
- **Why deferred** — At about 27,000 calls the repeated arithmetic is noise against the reads around
  it.
- **Cost later** — A few redundant expressions per call on every Tools and Efficiency read. Computing
  the two epochs once in a subquery is about half an hour with `usage-tools.test.ts` unchanged.
- **Trigger** — `toolCalls` past a few million rows.

## The hub records no reassignment, so the Usage page credits a card reassigned in work to its first worker

- **What** — A lead changing a card's assignee (`server/modules/board/tasks.ts` `applyFields` through
  `updateTaskAsAgent` or the owner's `updateTask`, and `verify.ts` `escalateTask`) keeps the card's
  status and writes no `taskEvents` row for the assignee, and `tasks.acceptedSessionId` has no
  history. `server/modules/usageStats/attribution.ts` `holds` takes a stretch's worker from its
  accept, so a card reassigned from W to W2 while in work stays W's on the Usage page: W2's turns on
  it count for no card in the Tasks and Plans lenses and Quality's worker tokens, and W2 is not
  listed as its worker, until the card is queued and W2 accepts it. The fixture "a card reassigned
  while in work stays with the agent that accepted it" in `server/test/usage-stats-lenses.test.ts`
  pins this.
- **Why deferred** — The page cannot credit a worker the hub never recorded; fixing it means a new
  board event (or an assignee column on `taskEvents`) written by every reassigning path, a migration
  and its chain step, and a rule that reads it, which is board work, not a Usage page fix. On the real
  hub database no stretch has shown this (of 127 working stretches every one an agent began came
  from queued), and every lens still adds up to the Tokens tile, so the cost is a smaller card figure,
  never a wrong total.
- **Cost later** — An "assigned" history line written in `applyFields` and `escalateTask` (with
  `actorKind`, the old and new assignee), a migration with its step file, and `holds` taking the
  worker from the latest of accept or reassignment in the stretch, about half a day with a fixture per
  path. Every reassignment made before it lands stays uncredited, since there is nothing to backfill
  from.
- **Trigger** — The first card reassigned while in work on the real hub (a reassignment while the
  card's status is inProgress, needsReview, inReview or blocked), or the next change to how the board
  reassigns a card, whichever comes first.

## The Usage page's per-card worker lookups rescan the computed holds once per card

- **What** — Two statements in the attribution rule's users rescan an indexless CTE per row where
  the rule it replaced used an index. `tasks.ts` (lines 52 and 59 to 62) reads each card's worker
  from a correlated scalar subquery over the materialised holds (`wk`), so it runs once per card:
  measured on a scratch database, 47 ms at 264 cards and 3,123 ms at 2,640, about 66 times slower for
  10 times the cards. `attribution.ts` `cardOf` with `chats.ts` line 174 scans `worked_h` per usage
  row of a chat detail. The side panels' `tookBy` reads have the same shape but are bounded by their
  page limits.
- **Why deferred** — About 264 cards and 805 events today, so the Tasks lens costs 30 to 50 ms and a
  chat detail is a few hundred thousand comparisons; nothing is felt, and the review graded neither a
  blocker.
- **Cost later** — At about 10 times today's cards the Tasks lens takes seconds and at 100 times
  minutes. Computing the worker once per card in a CTE (`DISTINCT ON ("taskId")` over `wk` where
  `take`, newest first) and joining it, and aggregating a chat's usage per session before joining
  `cardOf` once, is about two hours with the exactness tests unchanged.
- **Trigger** — The Tasks lens taking more than 300 ms at `all`, or `tasks` passing about 1,000
  cards, or the next change to `holds`, whichever comes first.

## The Usage page's `until` frame and holds are computed twice and re-scan a long card

- **What** — The `min() … ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING` window that gives a
  hold's end has no inverse transition, so its cost is quadratic in one card's events, and the Tasks
  lens (`worked_h` and `wk`) and Quality and Waiting (`cw_h` and `workers_h`) each compute `holds`
  twice over overlapping card sets.
- **Why deferred** — A card has about three events today; the doubled pass is a small multiple of a
  few hundred rows.
- **Cost later** — A card with several hundred events (a long block, unblock and take loop) makes its
  own hold slow, and every read pays the second pass. Reusing one `holds` per statement and a bounded
  frame is about an hour.
- **Trigger** — A card with more than 100 events, or the next change to `holds`.

## Two small notes from the Usage review's last round

- **What** — (A) `client/src/features/usage/components/TabCards.tsx` lines 53 and 59 wrap the row's
  name cell and its chip in one id, so a screen reader hears the name twice, once in the label and
  again at the start of the description; `LensCards.tsx` gives each chip its own id and does it
  right. (B) `server/modules/usageStats/agents.ts` line 284 (`runsOf`) keeps its own copy of
  `placeWith`'s `"up"` and `"root"` next to `tookBy`; `placeWith('"page"')` covers it.
- **Why deferred** — (A) is a repeated name on a phone card, not a lost control; (B) repeats a
  duplication that was already there. Neither ships wrong.
- **Cost later** — (A) one id per chip in `TabCards.tsx`, about 20 minutes with the card-description
  test. (B) one call to `placeWith`, about 20 minutes.
- **Trigger** — The next edit to `TabCards.tsx` or `agents.ts`.

## Owner-facing agent text is still plain text on several hub surfaces

- **What** — Agent-written text the owner reads that the client shows as plain text, so markdown
  marks arrive literal and a long reason reads as one block. (A) Inbox change-request reasons
  (git, library, org, project and service requests): `client/src/features/inbox/components/ChangeDetail.tsx`
  renders `detail.reason` through `Quote` (`white-space: pre-wrap`), while a blocked card's approval
  request already uses `QuotedMarkdown`. (B) Plan viewer fields: a card's `exitTest`, a claim's
  criterion and evidence, and a check's findings (`client/src/features/plan/components/ItemPanes.tsx`),
  and `exitTest` in `client/src/features/board/components/Properties.tsx`. (C) The older planning
  waits (R3 intent, S1 mission, S2 spend cap, E4 round, R5 hard-to-undo, filed in
  `server/modules/planning/record.ts`) got the new chat footer from `chatQuestionOf` but not an
  "On this card" list, because their reason and detail are single sentences built there. (D) Not
  checked: lesson fields, the `report_understanding` restatement and unclear points, and board
  history reasons. The tool descriptions for A's reasons (`reasonField`, the library, org, project
  and service `reason` fields) carry no markdown guidance, because the client would show it literal.
- **Why deferred** — Patrick approved markdown for the `ask_user_question` card and for the plan
  viewer's reading of the intent and its questions only (`git log --grep=readable-owner-text`).
  The rest are separate surfaces he has not approved, and each needs the render change and the
  matching description change together, or an agent is told to write markup the screen shows as marks.
- **Cost later** — A long agent-written reason, exit test or finding on these surfaces reads as one
  mashed block with literal markdown marks, the complaint that started the owner-text work. Each
  surface is a small change (swap the component for `Markdown`, add the shared four-property text to
  the tool description, one assertion in its existing test), about an hour each; D also needs a
  first look at how each field renders.
- **Trigger** — The next edit to `ChangeDetail.tsx`, `ItemPanes.tsx` or `Properties.tsx`, or to
  the intent, mission, cap, round or hard-to-undo asks in `record.ts`, or Patrick reporting any one
  of these unreadable.

## Eager transcript flush writes one row per entry, and a mid-turn open can show a row twice

- **What** — Two notes on `sessionStoreFlush: 'eager'` (`server/modules/claude/spawnCli.ts`).
  (A) Each transcript entry is its own `sessionStore.append` (`server/modules/claude/sessionStore.ts`)
  and so its own INSERT, where the SDK's default batches a turn's entries into a few. If that ever
  measures slow, the move is a live feed that already exists (the session socket) plus batched
  writes behind it, with Redis only if one process's batching is not enough. (B) The Sessions page
  assumed the stored transcript never holds the open turn (`useTranscript` in
  `client/src/features/sessions/api/queries.ts`), so a page opened mid-turn can show an entry twice
  when it was stored between the page subscribing and its first transcript read; the live copy
  drops at the turn's end, so it clears itself. (C) The Overview's Activity dock follows working
  sessions through its own live store (`useRunning`), so at a turn's end a session's cached
  transcript is re-read once by the dock's socket and once by the Sessions page's, and the dock
  folds the full thinking and answer text it never shows.
- **Why deferred** — (A) Patrick judged one small INSERT per entry cheap for Postgres, and no
  measurement says otherwise. (B) Not seen yet, short-lived, and fixing it means the client merge
  dedupes live items against stored ones by entry, which is a change to `live.ts` and
  `transcript.ts` with nothing yet showing the need.
- **Cost later** — (A) Longer turns and many agents at once raise insert count and lock traffic on
  `sessionMessages`; moving to batched writes behind the feed is about a day. (B) A repeated
  thinking or answer block on a page opened mid-turn until the turn ends; the dedupe is about half a day.
- **Trigger** — (A) Append latency over 50 ms at p95, or more than 200 inserts a second sustained,
  read from the server's logs. (B) Patrick or anyone seeing a row twice in a session opened
  mid-turn, or the next edit to `useTranscript` or the live and stored merge.

## A relevance note about the notes feature itself can be missed

- **What** — On a message that asks about a note and also tells the agent to report what reached it,
  the picker answers `{"rules":[],"notes":[]}` about one time in nine (8 of 9 picked the note on the
  live prompt, at effort low). The miss is Haiku's quick answer with no thinking: with `thinking:
{type: 'disabled'}` the same messages picked the note 3 of 12 times, so thinking stays on. The
  instructions were not the cause: 12 of 12 plain questions picked their note on the current
  wording, which was left alone. `bun run eval:relevance -- --notes-only` holds both shapes.
- **Why deferred** — Telling a wording line (`Pick a note when the message is about what its
read-when line names, a question included.`) or `effort: 'medium'` (longer thinking on every
  pick, toward the 4 s cap) from noise takes about 20 calls per arm on the owner's subscription,
  and the one live miss was a message written to test the notes feature.
- **Cost later** — A matching note is missed on roughly one message in nine of that shape, and the
  tracker cannot show it: an empty pick looks the same as a correct one.
- **Trigger** — The next edit to `PICKER_INSTRUCTIONS_WITH_NOTES` or to the picker's `effort` or
  `thinking` options, or anyone seeing a note not arrive on a plain question; run the notes-only
  eval with `--runs=5` before and after.

## The idle hour before a finished worktree is removed is a constant, not a setting

- **What** — `FINISHED_IDLE_MS` (`server/modules/worktrees/reconcile.ts`) is 1 hour, fixed in code. The
  sibling `worktreeIdleDays` is a `hubSettings` column the owner can change; this one is not.
- **Why deferred** — A `hubSettings` column needs a migration (with its chain-test step and a settings
  page entry), and nobody has asked to tune the grace.
- **Cost later** — Changing the hour is a code change and a deploy instead of a setting; adding the
  column afterwards is one migration plus the settings text, about half a day.
- **Trigger** — The owner wanting a different grace, or a second place needing the same value.

## Hub suggestions are owner-only until the hub has an admin

- **What** — Hub suggestions (`server/modules/board/hubSuggestions.ts`, the Lessons page's Hub
  suggestions tab) are visible only to the user whose agent wrote them. The hub has no admin role:
  `users` has no role column and nothing reads one. When the hub goes public, the suggestions from
  every user's agents should reach the hub's owner or admin.
- **Why deferred** — With one user there is no one else to see them, and an admin role is its own
  piece of work: a migration, a check on every cross-user read, and care that one user's agent text
  never reaches another user's agents.
- **Cost later** — A role column, a cross-user read path guarded by an admin check, and a rule for
  what an ordinary user sees of their own suggestions. Rows already record the submitting user and
  agent, so nothing is lost meanwhile.
- **Trigger** — A second user signing up on a hub that is not the owner's alone, or the hub being
  opened to the public.

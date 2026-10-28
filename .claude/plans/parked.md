# Parked

## Agent sandbox: what the confinement leaves open

- **What** — Every agent process now runs inside bubblewrap (`server/modules/claude/confine.ts`,
  wired as the SDK's spawn hook in `execute.ts`): it sees its own project directory read-write,
  `/usr` and `/etc` read-only, a per-launch HOME and `/tmp`, and a fresh PID namespace. Proven by
  haiku runs through `startTurn` (with a resume turn) and plain `query()`: the hub's tree and
  `server/.env`, a sibling workspace and the hub's processes are unreachable from Bash and from
  the Read and Write tools, and the OAuth token is in no process environment inside the sandbox
  (it reaches the CLI on a file descriptor). What stays open: (1) the network, in its own entry
  below; (2) on a resume the SDK copies the hub's `~/.claude.json` and `~/.claude/settings.json`
  (and `~/.claude/.credentials.json` if one ever exists) into the resume directory the agent can
  read; none holds a secret today; (3) the container runs with Docker's default seccomp profile
  plus the namespace and mount calls, `apparmor=unconfined` and `systempaths=unconfined`
  (`compose.yml`), for the hub process as well as the agents; (4) the agent's own CLI uses the
  OAuth token, so anything the agent does is billed to it, and a stdio MCP server or plugin
  directory outside the project would not be visible inside the sandbox.
- **Why deferred** — (2) and (4) carry no secret and no caller today; (3) is the price of running
  bubblewrap in this container, and a custom AppArmor profile in its place was not built or run.
  Today the only user is the owner, who already has every one of these secrets.
- **Cost later** — (2) A credentials file in the hub's home would reach every resumed agent. (3) A
  hole in the hub process has more kernel surface to use than under Docker's defaults. Fixes:
  keep the hub's home free of credentials or strip the copies from the resume directory before
  the spawn; write and test an AppArmor profile that allows only bwrap's mounts.
- **Trigger** — A `.credentials.json` appearing in the hub's home, the first caller passing
  `plugins` or `mcpServers`, any deploy beyond the local compose stack, or a second real account.
  The per-project secrets table's rule still holds: the agent's runs get scoped dev and test
  secrets only, and real ones are injected by the hub at deploy, never through a process the agent
  can read.

## A confined agent can still reach Postgres and Dragonfly

- **What** — The agent sandbox shares the container's network on purpose (the network stays as it
  was). From inside it, a TCP connection to `postgres:5432` succeeds (probe run), and Postgres
  takes the `admin`/`password` that `compose.yml` sets, so an agent can read and write the hub's
  whole database: every user's rows, the `accounts.token` column and the session transcripts.
  Dragonfly (`dragonfly:6379`) has no password (a PING from inside the sandbox got PONG), so the
  rate limiter's counters are writable too.
- **Why deferred** — Patrick ruled network policy out of the confinement work: the agent keeps
  open network for registries, git and the web. Closing these two services needs either a
  network-level split (the agent sandbox on its own network namespace with only outbound
  internet) or real credentials kept out of the agent's reach, and both change how the stack is
  wired.
- **Cost later** — One injected instruction in a cloned repository's files reads or rewrites any
  account's data and tokens in the database. The fix is a non-default Postgres password held only in
  the hub's `server/.env` (now unreadable to agents) plus a Dragonfly password, or a network
  namespace for the sandbox that cannot route to the compose services; rotating whatever the
  database held is the cleanup after an incident.
- **Trigger** — The first agent dispatch being built (the first real agent run), a second real account,
  the first cloned repository an agent works in, or any deploy beyond the local compose stack,
  whichever comes first.

## A confined agent has only the tools the image ships

- **What** — The agent sandbox mounts the system folders read-only, so an agent runs what the server
  image ships: `bun`, a Bun-backed `node`, `git` and `curl`. There is no npm, Python, make, gcc or
  Docker, and a project has no way to declare the tools it needs.
- **Why deferred** — The owner accepts the image's toolset for now. A per-project install cannot run
  inside the sandbox (everything outside the project folder is read-only there), so it would have to
  run before the sandbox starts, and run from a repository's own config that is that repository's
  code running unconfined.
- **Cost later** — A project that needs another toolchain cannot run until the image changes for
  every project. Giving agents Docker would need a separate locked-down daemon of their own, because
  mounting the host's socket is root on the machine and ends the isolation.
- **Trigger** — The first project that needs a tool the image lacks, or the first agent that needs
  containers.

## Auth is a stub

- **What** — `server/transport/hooks/auth.ts` has no login: `resolveUser()` returns the user id in
  `AUTH_STUB_USER_ID` without checking anything about the caller. Every `/api` route trusts it.
- **Why deferred** — The owner is the only user for a long time; other users arrive only if the hub is
  opened up or made public. Login is cheaper built once, against the real UI, than twice.
- **Cost later** — A login endpoint, the cookie parser and signed sessions, and a CSRF posture
  (`sameSite: 'strict'`, a CORS origin allowlist, the websocket's `allowedOrigins`). Contained: every
  route reads the user through `userIdOf(ctx)` and the socket will call the same `resolveUser`, so
  swapping the stub is one function plus the endpoint. Live guards taken now: it fails closed (unset
  env means every request is a 401, and nothing defaults it) and compose publishes the
  port on `127.0.0.1` only. Anyone who can reach the port acts as that user, with the owner's OAuth
  token and the agents' Bash tool, so neither guard may be loosened first.
- **Trigger** — A second user, any deploy beyond the local compose stack, publishing the port beyond
  loopback, or the first browser client that needs to sign in.

## Three library behaviors still have no test

- **What** — The test target exists (`server/test/harness.ts`: a scratch Postgres database, the real
  migrations, the real app on a random port, two users) and covers projects, the address validator
  and one cross-user negative per library type. Still untested: (1) the compare-and-set in
  `tokenCounts.ts` that keeps a token count from landing on edited text; (2) an agent save that
  links another user's rule or runbook (the project half is tested, `assertOwned` in `agents.ts`);
  (3) the 409 a duplicate rule or runbook name answers with.
- **Why deferred** — The older resources got the Backend SOP minimum on purpose, so the target
  could land with the projects work. (1) also needs a concurrent-write setup of its own, which is
  more than a test of a status code.
- **Cost later** — (1) is High tier: a regression stores a count for text the row no longer holds,
  and the context limits the owner plans trust that number. Nothing shows it. (2) The composite
  foreign keys in the database refuse a cross-user link anyway, so a regression there surfaces as a
  500 instead of a 404, not as a leak. (3) A duplicate name answers 500 instead of 409.
- **Trigger** — The next change to `tokenCounts.ts`, `countWorker.ts`, the link functions in
  `agents.ts` or `transport/errors.ts`, whichever comes first; or the first second user.

## Every clone uses the owner's GitHub token

- **What** — `server/modules/git/git.ts` reads one `GITHUB_TOKEN` from `server/.env` for every
  clone, whoever asks. Patrick asked for it that way for now.
- **Why deferred** — The hub has one user (see "Auth is a stub"), so the token's reach and the
  caller's are the same. A per-user token needs the encrypted secrets store (`TESSA_SECRETS_KEY`),
  which does not exist yet.
- **Cost later** — With a second user, that user can clone any private repository the owner's token
  reads into their own project and read it. Contained: `clone` in `modules/git/git.ts` is the only reader of the
  token, so the fix is one argument (the token of the caller or of the project's account) and a
  refusal when there is none.
- **Trigger** — A second user, the auth stub being replaced, or the secrets store being built,
  whichever comes first.

## A clone runs inside its request, with a time limit and no size limit

- **What** — `POST /api/v1/projects` with a `githubUrl` answers only after git finishes, with a
  5 minute kill (`modules/git/git.ts`). Nothing caps the size of a clone or of the `/workspaces` volume.
- **Why deferred** — The transport rule's way (answer at once, push the finished row as a "row
  updated" websocket message) needs a status on the project row and the websocket route, and
  neither exists. The owner's own repositories clone in seconds.
- **Cost later** — A client that gives up before the server finishes sees a failure while the
  project is created anyway. A very large clone fills the volume, after which every project's git
  operations fail with ENOSPC. The fix is a status column (a migration), the websocket message, and
  either a shallow clone or a quota.
- **Trigger** — The websocket route being built (it carries the message), the first clone that
  takes over a minute, or the volume passing half full.

## YinzerFlow hook matching can be bypassed

- **What** — YinzerFlow 0.8.0 matches `routesToInclude` / `routesToExclude` against the raw request
  path (query string, trailing slash and percent-encoding included) while the router matches a more
  lenient form. Confirmed on a bare app: an include-list hook on `/admin` is skipped for
  `/admin?x=1`, `/admin/` and `/admin?`, and an exclusion `/public/*` lets `/public/..%2fsecret` skip
  the hook and still reach `/secret`. We work around it: `publicRoutes` (hooks/index.ts) is exact
  paths only and empty, we never use include lists or wildcard exclusions, and an exact exclusion
  fails closed.
- **Why deferred** — The fix belongs in the library (one canonical path for routing and hook
  matching), and the owner prefers to make it there. Nothing in the hub is exposed meanwhile.
- **Cost later** — Adding a wildcard exclusion, an include-list hook, or a public route under a
  wildcard before the library is fixed would open an authentication bypass that no test of ours
  would catch.
- **Trigger** — The first entry added to `publicRoutes` (login), any use of `routesToInclude`, or a
  YinzerFlow release that fixes the matching, at which point the workaround comment goes and the pin
  is bumped.
- **Verification spike (run when the pin is bumped)** — A throwaway script on a bare `YinzerFlow`
  app, deleted after it runs, with a hook that answers 401 so 401 means "the hook ran" and 200 means
  "skipped". Passes only if all of these hold. Include list `routesToInclude: ['/admin']`: `/admin`,
  `/admin?x=1`, `/admin?`, `/admin/` and `//admin` all 401. Exclusion `routesToExclude: ['/public/*']`
  with routes `/public/x` and `/secret`: `/public/x` is 200 and every one of `/secret`,
  `/public/../secret`, `/public/%2e%2e/secret`, `/public/..%2fsecret`, `/public/%2e%2e%2fsecret`,
  `/public//../secret` and `/public/./../secret` is 401 or a rejection, never 200. Exact exclusion
  `['/login']`: `/login` and `/login?x=1` are 200, `/login/` is 200 or 401, `/secret` is 401. Also: a
  bare `new YinzerFlow({ rateLimit: { max: 3 } })` returns 429 on the fourth request without
  `enabled: true`, and `app.beforeAll([hook], { routesToExclude: ['/health'] })` typechecks with no
  `routesToInclude`. Then drop the `enabled: true` comment in `transport/app.ts` and the
  `routesToInclude: []` comment in `transport/hooks/index.ts` if the library no longer needs them.
  Also from "YinzerFlow skips global hooks on unmatched routes" below: a burst past the limit on a
  made-up path must end in 429, not 404 all the way.

## YinzerFlow skips global hooks on unmatched routes

- **What** — YinzerFlow 0.8.0 runs routing before its global before-hooks and returns early when no
  route matches (`RequestHandlerImpl.ts`, ahead of the before-all step), so no `beforeAll` hook runs
  for an unmatched path, and the rate limiter is one of them. Confirmed live with a limit of 8: a
  burst of 14 on a real route returned 429 from the ninth request, while 14 requests to a made-up
  path returned 404 every time.
- **Why deferred** — The fix belongs in the library and is under way there. Nothing in the hub depends
  on it: a 404 is cheap for the server, and auth fails safe because an unmatched path reaches no
  handler.
- **Cost later** — Route scanning and 404 floods are never throttled, and any future global hook that
  assumes it sees every request (an audit log, a request counter, a security header added in a
  before-hook) silently misses the unmatched ones.
- **Trigger** — A YinzerFlow release that runs global hooks on unmatched routes (verify with the burst
  check in the spike above), or the first hub hook that must see every request.

## The context breakdown waits for the composer

- **What** — The UI will show, for an agent, everything that is sent to the model before the
  conversation starts: each piece, what kind it is, its token count, in the order it is sent, and a
  running total. The per-piece counts already sit on the rows (a rule or runbook has `headerTokens`
  and `contentTokens`, an agent `definitionTokens` and `toolsTokens`). What does not exist is the one
  function that decides which pieces an agent's turn includes and in what order, because nothing
  injects rules or runbooks into a session yet. `describeInjection` in `modules/claude/injection.ts`
  is a stopgap with no caller: it knows only the CLI prefix, the hub blocks, the definition and the
  tools, and it re-measures the whole system prompt on every call.
- **Why deferred** — A breakdown built before injection exists would describe a prompt nobody sends.
  Its right shape also falls out of the injection code, so building the two apart gets it wrong.
- **Cost later** — If the injector and the breakdown are written separately they drift apart, and the
  UI shows a total that is not what was sent. That defeats the limits on context size the owner plans
  to enforce on it.
- **Trigger** — The first time rules or runbooks are injected into a session (the composer piece).
- **The plan when it fires** — One function, `composeContext(agent, rules, runbooks)`, returns the
  ordered pieces, each with its kind, label, token count and text. The injector sends the texts. The
  breakdown is the same pieces without the text, returned as a field on the agent's GET and computed
  from the stored count columns plus constants measured once per process (the CLI prefix, the hub
  blocks, and the tokens where pieces join), so it costs no measuring. What a piece contributes
  follows its trigger: an ALWAYS rule its full content, a RELEVANCE rule its header (if the header
  plus load tool is chosen), a GLOB rule nothing up front. Default order: hub blocks, the agent's
  definition, then rules by name; a position column is the alternative if the owner wants drag to
  reorder. How runbooks are injected is not decided. The same commit deletes `describeInjection`. The
  joins become an estimate of one separator each, off by a token or two where today's per-call
  measurement is exact.

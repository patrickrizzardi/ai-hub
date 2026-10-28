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
- **Fired** — The dispatch seam (`modules/sessions/dispatch.ts`) is that first agent dispatch. The
  Postgres and Dragonfly password change happens as its own step right after that build and before
  the full run; meanwhile the build's proof runs used a benign prompt, with no tools, in a scratch
  project.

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
  updated" websocket message) needs a status on the project row and the "row updated" push. The
  websocket route now exists (`/api/v1/ws`, built with the dispatch seam, which fired the earlier
  trigger) but carries session events only: there is no per-user channel and no "row updated"
  message yet, and moving clones to a background job has to be built on that push, so it waits
  for it. The owner's own repositories clone in seconds.
- **Cost later** — A client that gives up before the server finishes sees a failure while the
  project is created anyway. A very large clone fills the volume, after which every project's git
  operations fail with ENOSPC. The fix is a status column (a migration), the websocket message, and
  either a shallow clone or a quota.
- **Trigger** — The "row updated" websocket message being built (the first server change pushed
  to a user, such as token counts), the first clone that takes over a minute, or the volume
  passing half full.

## YinzerFlow has no hook stage for every request after the rate limiter

- **What** — In YinzerFlow 0.9.0 `beforeAll` and `afterAll` skip a path with no route (documented, and
  confirmed by a run: a `beforeAll` hook answering 401 answered 401 on a real route while a made-up
  path got 404), and `beforeRouting` runs for every request but ahead of the rate limiter, so an
  answer given there is never throttled. Nothing runs on every request after the limiter. Two
  effects: an unauthenticated caller gets 401 on a protected route and 404 on a made-up one, which
  maps the routes; and a hook that must see every request (an audit log, a counter) either misses
  the unmatched ones in `beforeAll` or runs unthrottled in `beforeRouting`. `requireUser`
  (hooks/index.ts) is a `beforeAll` hook. The owner is proposing an opt-in stage in the library.
- **Why deferred** — The fix belongs in the library. Nothing in the hub is exposed meanwhile: the
  port is published on loopback only and the one caller is the owner. The only workaround, auth in
  `beforeRouting`, leaves failed logins unthrottled, which is worse than a route map.
- **Cost later** — Once anyone but the owner can reach the hub, the route map is visible to them, and
  every hook that needs the unmatched requests too has to pick between being skipped and being
  unthrottled.
- **Trigger** — A YinzerFlow release carrying the opt-in, the first public route (login), the hub
  being reachable beyond loopback, or the first hub hook that must see every request.
- **Verification spike (run when the pin is bumped)** — A throwaway script on a bare `YinzerFlow`
  app, deleted after it runs, with the new option on a hook that answers 401 and a route `/real`.
  Record the name the library gives it. Passes only if all of these hold: `/real`, `/real?x=1` and
  `/nope` all answer 401 (never 404); with `rateLimit: { max: 3 }` and eight requests to `/nope`,
  the first three are 401 and the rest are 429, so the limiter still runs first and counts them; a
  traversal such as `/public/../secret` is still 400; a hook on the same stage that returns nothing
  lets `/nope` reach the not-found handler and answer 404.
- **The code change when it fires** — All of it lands in the commit that removes this entry. (1) Bump
  the pin in `package.json` and `bun.lock`. (2) In `registerHooks` (hooks/index.ts) register
  `requireUser` on the new stage instead of `beforeAll`, keeping `routesToExclude: publicRoutes`,
  and rewrite that file's header comment (the hook order and the note that `beforeAll` skips
  unmatched paths) to match. (3) Add one test through the harness (`server/test/harness.ts` runs
  the real `createApp` with `requireUser` swapped for a header-driven one): an unauthenticated
  request to a made-up path is 401, a signed-in one is 404. The bug it catches is the route map,
  and no other test would, since every existing request targets a real route. Authentication is
  High tier, so that pair is the whole test.

## YinzerFlow websockets skip hooks and mishandle errors

- **What** — A spike of YinzerFlow 0.8.0 websockets (`app.ws`, port 3298, real runs) found:
  (1) an upgrade never goes through `beforeAll` hooks, so a ws route with no `upgrade` handler
  connected with a 101 and answered messages while REST on the same app answered 401; (2) a
  throwing `message` handler with no `wsBeforeMessage` hook wedges the connection, because the
  failing frame is redelivered on every later read (a client sending 1, 2, 3 made the handler see
  1, 1, 1); (3) a throw inside `upgrade` drops the socket with no HTTP response; (4) a refused
  upgrade can only be a 403 (`upgrade` returns `false`), never a 401; (5) `ws.send` returns
  `undefined`, never throws and reports no backpressure, and after the client is gone it silently
  does nothing; (6) a `wsBeforeMessage` hook can block a message only by throwing, which the
  library logs as an error; (7) the rate limiter never sees upgrades or messages (10 upgrades and
  300 messages passed while REST answered 429); (8) `websocket.allowedOrigins` defaults to `[]`,
  which allows every origin, and once a list is set a request with no Origin header is refused.
  Re-run on 0.9.0 (the same spike scripts, before the dispatch seam was built): all eight are
  unchanged, and as before any `wsBeforeMessage` hook stops the wedge (1, 2, 3 seen once each). New
  in 0.9.0 and confirmed by runs: the server pings every connection every 30 s and closes one that
  does not answer ("Heartbeat timeout" at 60 s), so a listen-only client that answers pings, as
  browsers do, stays connected (held past 135 s); `websocket.messageRateLimit` limits messages
  per connection, closing with 1008 "Message rate limit exceeded"; and a throwing
  `wsBeforeMessage` hook drops only that one message.
  We work around the rest: every ws route goes through one registration helper
  (`server/transport/ws/register.ts`) that always installs an authenticating `upgrade` that never
  throws, a no-op `wsBeforeMessage` hook and try/catch in each handler, and fails closed when
  `WS_ALLOWED_ORIGINS` is unset; the per-connection message limit is the library's own.
- **Why deferred** — The fixes belong in the library and the owner is making them there. The helper
  keeps the hub safe meanwhile: nothing is exposed as long as no ws route is registered outside it.
- **Cost later** — A ws route registered outside the helper is open to anyone, with no test of ours
  to say so, and a throwing handler outside it takes its connection down silently. The helper's
  workarounds are comments to delete only after the fix is proven, not before.
- **Trigger** — The YinzerFlow release that carries the websocket fixes (bump the pin and run the
  spike below), or the first ws route someone wants to register outside the helper.
- **Verification spike (run when the pin is bumped)** — A throwaway script on a bare `YinzerFlow`
  app with a `beforeAll` hook that answers 401, deleted after it runs, with a client that sends an
  Origin header. Record each result against its fix:
  - Upgrade and hooks: a ws route with no `upgrade` handler must refuse the upgrade (401 or 403),
    never 101. A route whose `upgrade` returns `false` is refused, and the status is recorded.
  - Wedge: a `message` handler that throws on every call, with no `wsBeforeMessage` hook, and a
    client sending 1, 2, 3 must see the handler called with 1, 2, 3 once each (never 1, 1, 1), and
    the connection must stay usable or close cleanly.
  - Throwing `upgrade`: the client gets an HTTP response (500 or 403), not a dropped socket.
  - 401: record whether `upgrade` can now refuse with a 401.
  - `send`: after the client closes, and with a stalled reader past the backpressure limit, record
    whether `send` throws, returns a status, or still does nothing.
  - Blocking in `wsBeforeMessage`: record whether a message can be dropped without throwing and
    without an error log line.
  - Rate limit: with `rateLimit: { max: 5 }`, record whether upgrades and messages past the limit
    are refused or counted.
  - Origins: record the default `allowedOrigins` behavior and what a request with no Origin header
    gets when a list is set.
  - Idle timeout: passed on 0.9.0 (server pings); keep a run in the spike so a later release that
    drops the heartbeat is caught.
  - Afterwards: drop the helper's workaround comments for each item that passes, keep the
    authenticating `upgrade` as defense in depth, and keep the fail-closed origin list.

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

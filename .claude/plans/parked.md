# Parked

## Agent subprocess can read the hub's own secrets

- **What** — The agent subprocess started in `server/claude/execute.ts` can read the hub's secrets
  three ways: `defaultSettings.env` passes the whole host environment (including
  `CLAUDE_CODE_OAUTH_TOKEN` and `TESSA_SECRETS_KEY`, which Bun loads from `server/.env`); the Read
  tool can open `server/.env` while the agent's `cwd` is inside the hub's tree; and Bash can reach
  Postgres at host `postgres` with the default `admin`/`password`.
- **Why deferred** — Today one developer runs the hub locally, with the agent's `cwd` set to the hub's
  own repo, so the agent sees nothing the developer's own session does not. The DB credentials are
  local test defaults that a production deploy overrides. An environment allowlist alone buys nothing
  while `server/.env` is readable from `cwd`.
- **Cost later** — Once agents run for other accounts or in other project directories, a prompt that
  makes the agent print its environment or read the hub's `.env` hands out the OAuth token (billing
  and account access) and the key behind stored secrets. Rotating both is the cleanup.
- **Trigger** — The first run whose agent `cwd` is outside the hub's tree, a second real account,
  any deploy beyond the local compose stack, or the first row written to the per-project secrets
  table. That table's rule: the agent's runs get scoped dev and test secrets only, and real ones are
  injected by the hub at deploy, never through a process the agent can read (same-user processes
  expose `/proc/<pid>/environ`). The cheap half, an allowlist
  (`env: { PATH, HOME, CLAUDE_CODE_OAUTH_TOKEN }`, optionally with
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` once a real Bash `env` call proves it strips the token), goes in
  with that trigger at the latest.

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

## No automated tests on the HTTP layer

- **What** — The `/api/v1/rules` endpoints, the save path and the token-count writers were proven by
  live runs against a scratch database, not by tests. The repo has no test database target.
- **Why deferred** — The testing rules call for a real database, so a test target (a container the
  suite starts) has to exist first, and that is its own piece of work.
- **Cost later** — The ownership checks (`where: { id, userId }`), the compare-and-set that keeps a
  count from landing on edited text, and the status mapping are High-tier behavior with nothing
  catching a regression. Each endpoint added before the target exists adds to the pile.
- **Trigger** — The next resource's endpoints (runbooks), or the next change to `rules.ts`,
  `runbooks.ts`, `tokenCounts.ts` or `transport/errors.ts`, whichever comes first. FIRED when the
  runbooks endpoints were built; Patrick chose to finish the library transports first and re-parked
  it. New trigger: the last library transport (agents and the attach endpoints) is built, before the
  websocket piece or any other resource starts.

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

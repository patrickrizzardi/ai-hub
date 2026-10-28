# Parked

## Agent subprocess can read the hub's own secrets

- **What** — The agent subprocess (`server/modules/claude/execute.ts`) can still read the hub's secrets
  three ways. (1) Its Read and Bash tools are not confined to `cwd`, so an agent launched in a
  project (`/workspaces/<uuid>`, outside the hub's tree) can open the hub's `server/.env` by absolute
  path; that file holds `CLAUDE_CODE_OAUTH_TOKEN`, `TESSA_SECRETS_KEY` and, once the owner sets it
  for project clones, `GITHUB_TOKEN`. (2) Bash can reach Postgres at host `postgres` with the
  `admin`/`password` that `compose.yml` sets. (3) `defaultSettings.env` carries
  `CLAUDE_CODE_OAUTH_TOKEN` into the subprocess because it needs it, and Bash children inherit it
  unless `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips it (not set; never proven by a real Bash `env`
  call). Already done: `defaultSettings.env` is an allowlist (`PATH`, `HOME`, the OAuth token), so
  `TESSA_SECRETS_KEY` and `GITHUB_TOKEN` are not in the agent's environment, and project
  workspaces live outside the hub's tree.
- **Why deferred** — A real decision with a tradeoff, left to Patrick: confining the agent costs
  either a sandbox (the SDK's sandbox option, if it confines Bash's filesystem and network, which
  must be checked before relying on it) or deny rules (cheap, but they cover the Read tool and not
  `cat` in Bash). Today the only user is the owner, who already has every one of these secrets.
- **Cost later** — Once an agent runs for anyone but the owner, or reads untrusted text (a cloned
  repository's files are untrusted input to a prompt), one injected instruction hands out the OAuth
  token (billing and account access), the key behind stored secrets, the GitHub token (read access
  to the owner's private repositories) and the database. Rotating all four is the cleanup.
- **Trigger** — FIRED when the projects module landed: `resolveLaunchProject`
  (`server/modules/projects/launch.ts`) hands out a `cwd` outside the hub's tree. Exposure begins
  at the first real launch, which nothing performs yet (no launch endpoint), so the decision is due
  before that endpoint is built. Also: a second real account, any deploy beyond the local compose
  stack, or the first row written to the per-project secrets table. That table's rule: the agent's
  runs get scoped dev and test secrets only, and real ones are injected by the hub at deploy, never
  through a process the agent can read (same-user processes expose `/proc/<pid>/environ`).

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

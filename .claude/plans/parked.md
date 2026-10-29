# Parked

## Agent sandbox: what the confinement leaves open

- **What** — Every agent process now runs inside bubblewrap (`server/modules/claude/confine.ts`,
  wired as the SDK's spawn hook in `execute.ts`): it sees its own project directory read-write,
  `/usr` and `/etc` read-only, a per-launch HOME and `/tmp`, and a fresh PID namespace. Proven by
  haiku runs through `startTurn` (with a resume turn) and plain `query()`: the hub's tree and
  the root `.env` (a stand-in file was planted for the proof), a sibling workspace and the hub's processes are unreachable from Bash and from
  the Read and Write tools, and the OAuth token is in no process environment inside the sandbox
  (it reaches the CLI on a file descriptor). What stays open: (1) the network stays open, so a
  confined agent can reach Postgres and Dragonfly's ports; only their long random passwords (in the
  root `.env`, passed to the hub process by `compose.yml`, unreadable inside the sandbox) stand
  between it and the data, and the hub's database role `admin` is a superuser, so a leaked password
  is total access; (2) on a resume the SDK copies the hub's `~/.claude.json` and `~/.claude/settings.json`
  (and `~/.claude/.credentials.json` if one ever exists) into the resume directory the agent can
  read; none holds a secret today; (3) the container runs with Docker's default seccomp profile
  plus the namespace and mount calls, `apparmor=unconfined` and `systempaths=unconfined`
  (`compose.yml`), for the hub process as well as the agents; (4) the agent's own CLI uses the
  OAuth token, so anything the agent does is billed to it, and a stdio MCP server or plugin
  directory outside the project would not be visible inside the sandbox.
- **Why deferred** — (2) and (4) carry no secret and no caller today; (3) is the price of running
  bubblewrap in this container, and a custom AppArmor profile in its place was not built or run.
  Today the only user is the owner, who already has every one of these secrets.
- **Cost later** — (1) A password that leaks (a log line, a backup of the root `.env`) gives
  superuser access to every user's data; the fix is a least-privilege database role for the hub,
  or a network namespace for the sandbox that cannot route to the compose services. (2) A
  credentials file in the hub's home would reach every resumed agent. (3) A hole in the hub process
  has more kernel surface to use than under Docker's defaults. Fixes: keep the hub's home free of
  credentials or strip the copies from the resume directory before the spawn; write and test an
  AppArmor profile that allows only bwrap's mounts.
- **Trigger** — A `.credentials.json` appearing in the hub's home, the first caller passing
  `plugins` or `mcpServers`, any deploy beyond the local compose stack, or a second real account.
  The per-project secrets table's rule still holds: the agent's runs get scoped dev and test
  secrets only, and real ones are injected by the hub at deploy, never through a process the agent
  can read.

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

## Auth is a stub

- **What** — `server/transport/hooks/auth.ts` has no login: `resolveUser()` returns the user id in
  `AUTH_STUB_USER_ID` without checking anything about the caller. Every `/api` route trusts it.
- **Why deferred** — The owner is the only user for a long time; other users arrive only if the hub is
  opened up or made public. Login is cheaper built once, against the real UI, than twice.
- **Cost later** — A login endpoint, the cookie parser and signed sessions, and a CSRF posture
  (`sameSite: 'strict'`, a CORS origin allowlist, the websocket's `allowedOrigins`). Contained: every
  route reads the user through `userIdOf(ctx)` and the socket calls the same `resolveUser`, so
  swapping the stub is one function plus the endpoint. Live guards taken now: it fails closed (unset
  env means every request is a 401, and nothing defaults it) and compose publishes the
  port on `127.0.0.1` only. Anyone who can reach the port acts as that user, with the owner's OAuth
  token and the agents' Bash tool, so neither guard may be loosened first.
- **Trigger** — A second user, any deploy beyond the local compose stack, publishing the port beyond
  loopback, or the first browser client that needs to sign in.

## Two library behaviors still have no test

- **What** — The test target exists (`server/test/harness.ts`: a scratch Postgres database, the real
  migrations, the real app on a random port, two users) and covers projects, the address validator,
  one cross-user negative per library type and the compare-and-set in `tokenCounts.ts`. Two
  behaviors are still untested: (1) an agent save that links another user's rule or runbook (the
  project half is tested, `assertOwned` in `agents.ts`); (2) the 409 a duplicate rule or runbook
  name answers with.
- **Why deferred** — The older resources got the Backend SOP minimum on purpose, so the target
  could land with the projects work.
- **Cost later** — (1) The composite foreign keys in the database refuse a cross-user link anyway,
  so a regression there surfaces as a 500 instead of a 404, not as a leak. (2) A duplicate name
  answers 500 instead of 409.
- **Trigger** — The next change to the link functions in `agents.ts` or to `transport/errors.ts`,
  whichever comes first; or the first second user.

## Every clone uses the owner's GitHub token

- **What** — `server/modules/git/git.ts` reads one `GITHUB_TOKEN` from the environment (the root `.env`, passed in by `compose.yml`) for every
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

## What the CLI adds to a request, and tool counts that overstate it

- **What** — The context breakdown on the agent's GET (`server/modules/claude/context/contextBreakdown.ts`)
  is built and matches a real turn's API usage to the token (gap 0) for agents with no tools, with
  Read, and with Read and Bash, each with and without runbooks and always-on rules, on haiku,
  sonnet and opus, in project folders of two different uuids (the user's message, 18 tokens, taken
  out). Two things are left. First, the numbers the CLI owns are literals
  in `contextConstants.ts`, measured on SDK 0.3.311 (Claude Code 2.1.311) because the token meter
  cannot see them: the system line (28), 23 more tokens that a real turn reports and a copy of its
  request sent through a proxy does not (cause not found; constant across every agent measured),
  the placeholder tool (83, added whenever an agent has tools, not when it has none), the
  environment block (288 to 292 by model, plus the folder's path measured per project), and the
  framing around an injected glob rule (16). A relevance rule's framing is the hub's own `<rules>`
  block, measured like the hub's other texts. Second, a stored `toolsTokens` is too
  high for tool lists that include WebFetch, NotebookEdit or WebSearch beside other tools: the
  CLI's context view counts them in a second token-count call that carries the tool-use overhead
  again (Read + WebFetch + NotebookEdit comes out 296 over a real turn, Read + WebSearch 161 over).
  The breakdown inherits it, in the safe direction (it overstates).
- **Why deferred** — The constants are worth what a CLI version is worth: they cannot be derived
  at run time, so a bump needs a person to re-measure them. The tool overcount needs a decision
  before a fix: the SDK's context view cannot count a tool list as one request, so the fix is a
  token-count call of the hub's own (with the account's token), which changes how every stored
  `toolsTokens` is made.
- **Cost later** — After a CLI bump the breakdown can drift by tens of tokens without any test
  failing, and a size limit enforced on it would then be off by that much. The tool overcount is
  100 to 300 tokens on an agent with those tools, 5 to 10 percent of what such an agent sends.
  Re-measuring is one real turn per agent shape (no tools, tools, runbooks and rules, each model)
  against its breakdown, as the first build of the breakdown did: the gap should read 0, and a
  nonzero constant gap names the constant that moved.
- **Trigger** — The `@anthropic-ai/claude-agent-sdk` version in bun.lock moving off 0.3.311 (the
  version measured), a context-size limit being enforced on the breakdown's
  numbers, or a tool being added to `claudeTools` (shared/validation/Claude.ts).

## The relevance picker's numbers need a place on the dashboard or an analysis tab

- **What** — The Haiku relevance picker records one row per call in `modelCalls` (migration 21),
  and `GET /api/v1/model-calls/summary` sums them per user: tokens (input, cache write, cache read, output), latency, outcome
  (ok, timeout, error), the timeout in force, the rule ids it picked, and the SDK's estimated
  dollars. When the UI is built, show them on the dashboard or an analysis tab: calls, tokens,
  estimated dollars, average and p95 latency, the timeout rate, picks per message and the
  empty-answer rate.
- **Why deferred** — No UI exists yet. The table and the summary endpoint are built with the
  picker, so the data is collected from the first call and the view can come later without losing
  history.
- **Cost later** — Without the view the numbers fill a table nobody reads: the owner cannot tell how
  often the picker times out (and so whether to raise its 2.5 s cap), whether it over-picks rules the
  agent did not need (the scope creep it exists to prevent), or whether to switch it to another model
  or remove it. The dollar figure is the SDK's estimate from a bundled price table, not a bill, so
  the view must label it so; tokens are the hard numbers.
- **Trigger** — The first dashboard or analysis page being built, or the picker serving a week of
  real traffic, whichever comes first.

## A message dropped by the CLI is still reported delivered

- **What** — `trackDelivery` in `server/modules/claude/execute.ts` emits `messageDelivered` for a
  mid-turn message on the SDK's `started` lifecycle event. A spike showed a UserPromptSubmit hook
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
  calls too slow.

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

## A mid-turn message waits for the next tool boundary

- **What** — The CLI takes a message sent into a running turn only at its next tool boundary, so an
  urgent message waits the whole length of a long tool call (a 20 s `sleep` delayed one by 16 s in
  the live check, of which the pick was 1.4 s). The UI should show such a message as queued until
  `messageDelivered` arrives. Interrupting the turn for it is a separate feature.
- **Why deferred** — It is the CLI's behaviour, not the hub's; the hub already reports delivery and
  the UI does not exist yet.
- **Cost later** — A user who sees no reaction for many seconds sends again or cancels.
- **Trigger** — The session UI being built, or the owner asking for an interrupt.

## A transcript shows appended rules inside the user's message

- **What** — The hub appends relevance rules to the text the agent receives, in a `<rules>` block
  after the user's words (`context/relevanceRules.ts`), and the SDK stores that whole text as the
  user's message in the transcript (`sessionMessages`). A history view that renders the transcript
  as is shows the rules as if the user typed them. The `rulesInjected` event carries the rule names
  for the live view.
- **Why deferred** — No history view exists yet.
- **Cost later** — A history view must strip the `<rules>` block from user messages (the text up to
  the hub's block is the user's own) and show the rules apart, or it misattributes them.
- **Trigger** — The first view that renders a stored transcript.

## A cancelled turn can take a picked rule with it

- **What** — A rule is recorded as sent in the session (`sessionRuleInjections`) before its message
  is handed over. A mid-turn message the model never reached is dropped when the turn is
  cancelled (`sessions/turns.ts`), and the rule recorded for it is then never sent in that session.
- **Why deferred** — It needs a cancel during the seconds between a mid-turn send and the next tool
  boundary, after a pick that found a rule; undoing the record on a drop needs the turn to report
  which dropped messages carried which rules.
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

## No route returns a session's transcript or missed events

- **What** — `shared/validation/Socket.ts` and `transport/ws/sessions.ts` say a reconnecting client
  reloads what it missed over REST, but `transport/http/sessions.ts` has only the session list and
  the single-session GET. `/sessions/:id/messages` and `/sessions/:id/events` answer 404. The first
  end-to-end run saw a turn finish while the client was disconnected and had no route to read it.
- **Why deferred** — No UI exists yet and the run's client resubscribed on its own.
- **Cost later** — A UI cannot rebuild a missed turn, and the route has to strip the `<rules>` block
  the picker appends to a user message (see the transcript entry above). A read of `sessionMessages`
  behind the existing ownership check, plus the strip.
- **Trigger** — The first UI that shows a session, or any client that reconnects mid-turn.

## A fresh database has no user or account, and nothing creates them

- **What** — A new database 401s or fails a foreign key until a `users` row and an `accounts` row
  with the id in `AUTH_STUB_USER_ID` are inserted by hand (`createdAt` has no database default, so
  the insert needs explicit timestamps). No route and no seed does it. `Account.token` is never read:
  agents run on the token in the environment (`modules/sessions/account.ts` only needs the row).
- **Why deferred** — One owner on one database that already has the rows; login is parked with the
  auth stub.
- **Cost later** — Every fresh deploy and every throwaway test stack needs the SQL. Fix: a
  `bun run seed` that is safe to repeat, or drop the unused token column when auth is built.
- **Trigger** — The first deploy to a new database, or the auth stub being replaced.

## A safety-classifier stop ends a turn as completed and changes the model

- **What** — When the CLI's safety classifier stops a request, the turn ends with `isError` false
  and `terminalReason` completed, the answer text says it was stopped, and later turns run on the
  fallback model `claude-sonnet-5` instead of the requested `claude-sonnet-5-5`, rewriting about
  9,600 cached tokens. Nothing in the hub notices (`finishTurn` and `readStream` in
  `modules/claude/execute.ts`).
- **Why deferred** — Only the owner's recon-style prompts hit it so far.
- **Cost later** — A user sees an answer that quietly came from a different model, and the cost
  and cache numbers shift without a cause. Fix: when `modelUsage` names a model other than the one
  requested, or the stop text appears, log it and send a session event the UI can show.
- **Trigger** — The first agent used for real work by someone other than the owner, or any
  unexplained model change in the tracker or the usage numbers.

## The server has no health route and compose has no healthcheck

- **What** — `/health` and `/api/v1/health` both answer 404, and `publicRoutes` is empty
  (`transport/hooks/index.ts`). A booting or wedged hub cannot be told apart from a running one by
  anything but its logs.
- **Why deferred** — A single local compose stack, watched by its owner.
- **Cost later** — No deploy check, no orchestrator readiness, and a test stack cannot wait on it.
  Fix: one unauthenticated route listed in `publicRoutes` plus a compose healthcheck on it.
- **Trigger** — Any deploy beyond the local compose stack, or a test stack that needs to wait for
  the hub.

## A glob rule is not triggered by a write made through Bash

- **What** — The GLOB hook matches `Read|Edit|Write` (`modules/claude/context/globRules.ts`). An
  agent that edits a matching file with `printf` or `sed` through Bash never triggers the rule; the
  run saw the README edited that way and the rule only applied because an earlier Read had already
  sent it.
- **Why deferred** — Most edits go through the edit tools, and a Bash command's target file is hard
  to read reliably from the command.
- **Cost later** — A GLOB rule can silently not apply on a fresh session that edits through Bash.
  Fix: tell rule authors a must-apply rule is ALWAYS, or find the paths a Bash command writes.
- **Trigger** — A GLOB rule seen missed on a Bash-made edit, or an agent given Bash but not the
  edit tools.

## The image installs an unpinned CLI the hub never uses

- **What** — `Dockerfile` fetches `claude.ai/install.sh` and gets the latest CLI (2.1.312 in the
  run) while the SDK spawns its own bundled 2.1.311, the version the token constants were measured on.
- **Why deferred** — Harmless today, since the installed one is not spawned.
- **Cost later** — A rebuild can change an installed binary nobody asked for and invites confusion
  about which version ran. Fix: pin it or drop the install.
- **Trigger** — The next Dockerfile edit, or an SDK bump.

## Small leftovers from the first end-to-end run

- **What** — (1) The picker's per-process temp directory `hub-picker-*`
  (`modules/relevance/haikuPicker.ts`) is never removed. (2) pg logs a DeprecationWarning for a
  query issued while another runs on one client (the `Promise.all` in `assertOwned`, `agents.ts`;
  breaks at pg 9; see "Two library behaviors"). (3) The context breakdown read 8 tokens below the
  API's first-call usage on sonnet 5.5 (5,316 expected, 5,299 shown) against a gap of 0 on haiku,
  sonnet and opus earlier, so one constant is model-dependent. (4) The picker's index of 7 short
  rules never reads its cache (about 660 tokens written each call): under the minimum cacheable
  length, so cost-neutral.
- **Why deferred** — None changes an answer; (3) sits below any limit that could be enforced.
- **Cost later** — (1) grows by one empty directory per hub start; (2) a hard error after a pg
  upgrade; (3) an enforced context limit would be off by a few tokens on that model.
- **Trigger** — (1) and (2) the next edit to those files; (3) a context-size limit being enforced or
  the next SDK or model bump; (4) a library with enough rules to pass the cache minimum.

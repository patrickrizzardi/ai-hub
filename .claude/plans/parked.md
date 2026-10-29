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
  framing around an injected glob or relevance rule (16). Second, a stored `toolsTokens` is too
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

## Rule saves stall the event loop while rules are embedded

- **What** — A RELEVANCE rule is embedded in the hub's own process, in the count worker's pass
  (`library/ruleEmbeddings.ts`), and the model blocks the event loop while it runs: about 20 ms
  for one short rule (the 12 fixture rules took 430 ms with the model load), and the spike measured
  100 to 250 ms for a batch of 50. A Bun Worker was tried
  in the spike and produced no output; whether one can work is unverified. Per-turn query embeds
  (3 to 30 ms) stay in-process.
- **Why deferred** — One rule at a time keeps each stall short, a rule is saved rarely, and the
  owner is the only user. A Worker needs its own copy of the model (about 230 MB more memory) and
  a message protocol, and the spike gave no evidence it runs under Bun.
- **Cost later** — While a batch is embedded, every request and every streamed token waits (up to
  a quarter of a second at 50 rules, and a recipe change re-embeds every rule at once). The fix is
  embedding in a Worker, or a sidecar container (the spike showed none is needed for speed).
- **Trigger** — Bulk creation or an import of rules, a change to `EMBEDDING_RECIPE` on a library
  with more than about 20 RELEVANCE rules, a second user, or any stutter in a live turn that lines
  up with a rule save.

## Rules and messages longer than the model reads

- **What** — The model reads 512 tokens. A rule longer than that is cut into chunks, each headed
  with the rule's `name: description` and stored as its own vector (`relevance/embedder.ts`), and
  the best chunk scores; but only the first 16 chunks (about 6,000 tokens) are embedded, so text
  past that is never matched. A user message longer than 512 tokens is truncated by the tokenizer
  and only its start is matched, so a pasted log or stack trace followed by the actual question
  at the end is matched on the log.
- **Why deferred** — A rule past 6,000 tokens costs more to inject than the match is worth, and no
  rule in the library is near it. Matching only a message's start is the cheap, predictable
  behaviour; the tail-aware version (also embed the last 512 tokens and take the better score) was
  not built or measured.
- **Cost later** — A rule's late sections are invisible to matching; a message whose ask sits after
  a long paste misses its rule silently. The fix is small (one more query vector from the message's
  tail, and a raised or removed chunk cap), but the constants must be re-tuned on the fixture after.
- **Trigger** — A rule longer than 6,000 tokens being saved, or a missed match traced to a long
  pasted message.

## Stored vectors are tied to one model recipe, and the constants to the same recipe

- **What** — A rule's vectors are valid for the model, its weights, 8-bit quantization, CLS pooling,
  normalization, the `name: description content` text, the chunking and the query prefix, all named
  by `EMBEDDING_RECIPE` (`relevance/embedder.ts`); the weights are pinned to a model commit and
  SHA-256 in `relevance/model.ts` and baked into the image (`Dockerfile`, `bake.ts`). The floor,
  margin and top-k in `relevance/findRelevantRules.ts` are tuned on `server/test/relevanceFixture.ts`
  for that recipe only. Vectors of another recipe are never compared (`loadRuleVectors` filters on
  the recipe), so a stale rule is silently unmatched until it is embedded again.
- **Why deferred** — Not a defect: the coupling is inherent to vectors, and the recipe string, the
  worker's re-embedding and the fixture test are the guard. Listed so a change is made knowingly.
- **Cost later** — Any change to the model, quantization, pooling, query prefix, text recipe or
  chunking means bumping the recipe, re-embedding every RELEVANCE rule (see the event-loop entry),
  rebuilding the image, and re-tuning the three constants on the fixture, or relevance matching
  quietly degrades.
- **Trigger** — Any edit to `model.ts`, the rule text layout, `QUERY_PREFIX` or the chunk size, a
  `@huggingface/transformers` upgrade (the fixture test is the alarm), or the fixture test failing.

## The embedding build was tested on Debian and glibc only

- **What** — `@huggingface/transformers` with the ONNX CPU runtime (`onnxruntime-node`, 288 MB
  installed, plus `onnxruntime-web` 141 MB and `sharp`) was run on the `oven/bun:1.4.4` image
  (Debian, glibc, x86-64), including the image's offline model bake and an embed with no network.
  Alpine (musl) and arm64 were not tried; the runtime ships prebuilt glibc binaries and no musl
  ones.
- **Why deferred** — The hub image is Debian today and nothing else is planned.
- **Cost later** — On another base image or architecture the runtime may not load. The hook
  catches that and logs it, so a turn still runs, but RELEVANCE rules then never inject and
  nothing in the UI shows it.
- **Trigger** — A change of the server image's base (Alpine or distroless), a deploy to an
  arm64 host, or a move of embedding to a separate service.

## A relevance match is a ranking: technical off-topic messages still bring rules

- **What** — On the 12-rule, 26-message fixture at floor 0.54, margin 0.12, top 3, every message
  that calls for rules gets them and every non-technical message gets none, but 4 of 6 technical
  messages that no rule covers still bring one to three rules (for example "how does the JavaScript
  event loop work" brings Logging conventions at 0.599). No floor separates them: the weakest
  true match scored 0.554 and the highest false one 0.604. A message about a rule's topic matches
  it whether or not it asks for work: with a time-zone rule in the fixture, "what time is it in
  Tokyo" scored 0.558, above a true match, so that rule was left out of the fixture.
- **Why deferred** — Generous is the chosen side: a rule sent for nothing costs a few hundred
  tokens once per session, and one missed costs correctness. The fixes (a per-rule correction for
  rules that attract everything, a second-stage check, keyword triggers or a new rule field) are
  decisions the owner has not made and need a real library to measure on.
- **Cost later** — Each false match adds its rule's tokens to the session until the session ends,
  up to three rules per message; a rule that attracts many unrelated messages is paid for in every
  session.
- **Trigger** — The context breakdown showing relevance rules as a large share of a session, a
  rule seen injected where it obviously does not apply, or the owner deciding on keyword triggers.

## The relevance picker's numbers need a place on the dashboard or an analysis tab

- **What** — The Haiku relevance picker (replacing the vector matcher, built next) records one row
  per call in its usage table: tokens (input, cache write, cache read, output), latency, outcome
  (ok, timeout, error), the timeout in force, the rule ids it picked, and the SDK's estimated
  dollars. When the UI is built, show them on the dashboard or an analysis tab: calls, tokens,
  estimated dollars, average and p95 latency, the timeout rate, picks per message and the
  empty-answer rate.
- **Why deferred** — No UI exists yet. The table is built with the picker, so the data is collected
  from the first call and the view can come later without losing history.
- **Cost later** — Without the view the numbers fill a table nobody reads: the owner cannot tell how
  often the picker times out (and so whether to raise its 2.5 s cap), whether it over-picks rules the
  agent did not need (the scope creep it exists to prevent), or whether to switch it to another model
  or remove it. The dollar figure is the SDK's estimate from a bundled price table, not a bill, so
  the view must label it so; tokens are the hard numbers.
- **Trigger** — The first dashboard or analysis page being built, or the picker serving a week of
  real traffic, whichever comes first.

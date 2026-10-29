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
  matches a real turn's API usage to the token (gap 0) for agents with no tools, with Read and Bash,
  and with Read, Bash, a runbook and an always-on rule, on haiku, sonnet, opus and fable (the user's
  message, 10 tokens, taken out); measured again on 2026-10-29 through a hub turn and the agent GET
  (12 runs on SDK 0.3.311 and 12 on 0.3.312, which a reinstall in the worktree installed while
  this was being measured: all gap 0 with the same constants). The numbers the CLI owns are literals in `contextConstants.ts`, because the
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
  WebSearch 161 over). The breakdown inherits it, in the safe direction (it overstates).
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
  `messageDelivered` arrives. The way past the wait exists now: a send with `interrupt`
  (`sessions/dispatch.ts`) stops the step and delivers at once; the "Stop and send" entry below is
  the UI for it.
- **Why deferred** — It is the CLI's behaviour, not the hub's; the hub already reports delivery and
  the UI does not exist yet.
- **Cost later** — A user who sees no reaction for many seconds sends again or cancels.
- **Trigger** — The session UI being built.

## A reloaded session shows the words only: no rule names, tool calls, thinking or notices

- **What** — `GET /api/v1/sessions/:id/messages` (`modules/sessions/transcript.ts`) returns the user's
  and the agent's words in order, with the `<rules>` block the hub appends (`context/relevanceRules.ts`)
  cut off the user's text and a `rulesAdded` flag where one was cut. It does not say which rules
  came with a message: `sessionRuleInjections` holds rule ids per session with no link to a message,
  and the names cannot be read back out of the block (a rule's own content may hold `### ` lines,
  and a renamed or deleted rule no longer matches). Tool calls, thinking, `rulesInjected`,
  `turnNotice`, cost and context events are not returned either, so a client that reconnects mid-turn
  can rebuild the conversation but not the live view's extras. There is no `/sessions/:id/events`
  route.
- **Why deferred** — No UI exists yet, and the rule names need a record of which rules went with
  which message, which is a migration and a write in the dispatch path (`sessions/relevance.ts`)
  for a view nobody has asked for.
- **Cost later** — A history view cannot show "these rules came with this message" after a reload,
  only that some did. Fix: store the injected rule ids with the message (a column or a table keyed
  by the transcript entry), and return them in the transcript; tool calls and thinking can be read
  from the same `sessionMessages` rows the route already reads.
- **Trigger** — The first history view that shows which rules came with a message, tool calls or
  thinking after a reload.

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

## Nothing runs the migrations or the seed when a stack starts, and the account token is empty

- **What** — `bun run seed` (`database/seed.ts`) creates the `users` row and the `accounts` row for
  `AUTH_STUB_USER_ID`, safe to repeat, and fails closed without a usable id. Two things remain.
  First, nothing runs `bun run migrate` or `bun run seed` when compose starts: a fresh database
  still needs both by hand before the hub answers anything but the health route. Second,
  `Account.token` is kept on purpose and the seed writes it empty: agents run on the
  `CLAUDE_CODE_OAUTH_TOKEN` in the hub's environment (`modules/sessions/account.ts` only needs the
  row), and the column is for the per-account tokens the encrypted secrets store will hold, never
  the environment's token copied in plain text.
- **Why deferred** — The owner runs the two commands once per new database. Running them at every
  start would work (the migrations take an advisory lock, the seed is idempotent) but changes how
  the hub starts, which is the owner's call; the token column waits for the secrets store
  (`TESSA_SECRETS_KEY`), which does not exist yet.
- **Cost later** — Every new deploy or throwaway test stack needs the two commands, and a
  deploy that forgets them serves 401s or foreign-key errors with the health route still green. An
  empty token column that something starts reading would send an empty credential.
- **Trigger** — The first deploy to a new database, or the secrets store being built (the seed then
  writes the account's real token, or drops the column if per-account tokens are not wanted).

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

## The picker's short rule index never reads its cache

- **What** — The picker's index of 7 short rules never reads its cache (about 660 tokens written
  each call): the call is under the minimum cacheable length, so it is cost-neutral.
- **Why deferred** — It changes no answer and costs the same either way (about $0.00015 a call).
- **Cost later** — None until a library is large enough to pass the cache minimum, when the same
  index starts reading the cache without any change here.
- **Trigger** — A library with enough rules to pass the cache minimum.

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

## The UI needs a "Stop and send" control for a queued message

- **What** — A dispatch can carry `interrupt` (`sessions/dispatch.ts`, the socket's `send`): the
  running step is stopped and the new message is delivered at once, instead of waiting for the next
  tool boundary. The `turnInterrupted` event marks where the stopped turn's streamed text becomes
  discarded, and the transcript flags the message `interrupted`. The UI
  shows nothing about it on the first send. Once a message is queued (the agent is still working),
  that queued message gets its own "Stop and send" control, not a changed send button. Clicking it
  asks to confirm: "Stop the agent's current step and send this now? A running command is killed
  and may leave a half-done state, and text the agent was still writing is discarded." Text the
  agent had streamed to the screen before the stop is marked discarded in the transcript view,
  because the model never sees it.
- **Why deferred** — No UI exists; the hub option comes first so the control is a thin caller.
- **Cost later** — With only the queued path, a user who changes direction while the agent writes a
  large file waits for the whole generation and ends with the unwanted file on disk (the spike
  measured 7,850 output tokens and about 30 s against about 1,540 tokens and 0.8 s with a stop,
  and the queued path leaves the file in history for every later call).
- **Trigger** — The first UI that sends a message to an agent.

## Agents that dispatch must be able to interrupt as a first-class option

- **What** — The manager agent's hub dispatch tool (not built) must offer `interrupt` next to the
  message, with the same meaning as the user's control, because agents will use it for most
  mid-run changes and the user will mostly tell them to. The hub writes the line telling the
  target its previous step was interrupted. The tool's description must say when to use it (the new
  instruction invalidates work in progress) and when plain queueing is better (an addition that
  keeps the work).
- **Why deferred** — The tool does not exist yet; the dispatch function's `interrupt` option is
  built, so the tool only passes it through.
- **Cost later** — A tool shaped without it gets a breaking change later, and agents are stuck on
  the slow queued path in the meantime.
- **Trigger** — The manager agent's dispatch tool being built (the second caller of dispatch).
- **The wording, short on purpose** (the interrupt build uses the second text as the line the hub
  puts in front of the force-sent message; the tool uses the first as its `interrupt` description)
  - Tool description: "interrupt: stop the target's current step, then deliver this message. Use it
    only when the target's running work is no longer wanted: a long job that must be stopped or
    restarted, new information makes finishing the job pointless, or the target has only just
    started a long message or file write and the direction has changed (stopping early saves
    context). To add to the work, send normally: that queues the message for the next step and
    keeps the work. An interrupt is not a clean undo: a command killed part-way can leave
    half-finished changes even though its result says the call was rejected, and a process started
    detached keeps running. Text the target was still writing is discarded. The target is told it
    was interrupted; tell it what to check or undo."
  - Line to the target: "The hub interrupted your previous step because a new message arrived. A
    command that was running was killed part-way and may have left partial changes, even if its
    result says it was rejected; text you were still writing was discarded. Check the state before
    you continue." (`INTERRUPT_NOTE` in `sessions/interruptNote.ts`)

## A stopped generation's tokens and cost are reported as zero

- **What** — When an interrupt (or a cancel) stops the model mid-generation, the SDK's result
  reports no usage for the call it aborted: no usage row at all, or a row of zeros
  (`claude/usage.ts`), and the `cost` event says 0 for that turn. The live run stopped a 400-line
  Write about 6 s into its generation (the control run that finished it spent 11,265 output tokens
  and 99.9 s, about $0.16 by the SDK's estimate), and the stopped turn recorded nothing. So usage
  and the cost event under-report every stopped generation by what it had produced, about 120 output
  tokens per second of generation at that rate.
- **Why deferred** — The hub has no number to record: the SDK does not report the partial call, and
  estimating it from the streamed deltas would be an invented figure in a table read as tokens.
- **Cost later** — Session totals, the dashboard and any budget built on them read low for sessions
  that interrupt often; the plan limit is still spent.
- **Trigger** — A budget or quota feature reading the usage table, or an SDK release that reports
  an aborted call's usage.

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
- **Trigger** — A half-done change traced to an interrupt, or the manager agent's dispatch tool
  being built (its description must carry the same warning).

## An interrupt restarts the agent process instead of keeping the query alive

- **What** — An interrupt cancels the running turn and starts a new resumed turn with a fresh CLI
  (option B). Keeping the query alive and pushing the message into it after `interrupt()` (option
  A, spiked: 14 of 14 runs answered 0.8 to 1.0 s after the push) is not built. Measured through the
  confined hub: the stopped turn ends within about 0.6 s, the pick takes 1.3 to 2.2 s alongside it,
  and the new turn's first token comes 2.5 to 3.7 s after the pick, so 4.1 to 5.9 s from the send
  to the first token, against about 0.8 s plus the pick for option A. A resume also writes about
  500 to 1,000 cache tokens (each new turn's `cacheCreationTokens` in the run: 487 to 986).
- **Why deferred** — Option A needs the turn loop to outlive an aborted result (it ends the turn at
  the first result today) and to keep delivery and usage honest across it; option B reuses the
  cancel and resume paths every turn already takes.
- **Cost later** — About 2 to 3 s more per interrupt, and 500 to 1,000 cache tokens written.
- **Trigger** — The owner calling the interrupt slow, or the manager agent interrupting often
  enough that the restart shows in usage.

## The transcript lists the CLI's interruption marker as a user message

- **What** — When a turn is stopped, the CLI writes a user entry "[Request interrupted by user]" or
  "[Request interrupted by user for tool use]" into the transcript, and
  `GET /api/v1/sessions/:id/messages` (`sessions/transcript.ts`) returns it as a user message,
  though the user never wrote it. Seen live after every interrupt and cancel.
- **Why deferred** — Dropping it hides that a plain cancel happened (an interrupt's next message
  already carries `interrupted`); turning it into a flag on the stopped answer is a choice of what
  a history view shows, and no view exists.
- **Cost later** — A history view shows the marker as if the user had typed it. Fix: leave out a
  user entry whose whole text is one of the two markers, or return it as a `stopped` flag; indexes
  after it shift once, which matters only to a client already holding them.
- **Trigger** — The first history view built on the transcript route.

## The most agents running at once is set in the environment, not on a settings page

- **What** — The dispatch tool's limit on how many agent sessions one user may have running at the
  same time (the horizontal cap; depth is the org chart's job) is read from an environment
  variable with a default. It belongs on an org settings page, or a hub settings page for global
  settings, stored in the database.
- **Why deferred** — No settings or org UI exists and no settings table either; an environment
  variable is enough for one owner, and the limit itself is not deferred, only where it lives.
- **Cost later** — Changing the limit means editing the environment and restarting the hub; when
  the page lands, the variable becomes the default for a missing row and the read moves to the
  stored value.
- **Trigger** — The first settings or org page in the UI, or a second owner of the hub.

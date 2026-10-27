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

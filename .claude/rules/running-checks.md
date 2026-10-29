## Running checks and tests

- Nothing runs on the host. Every command runs in the compose `server` service (or `client`), with
  `docker compose exec` when the stack is up and `docker compose run --rm` when it is not.
- The official verdict is `~/.claude/scripts/green-check.sh`, which runs the sealed
  `.claude/checks.conf`: `bun run validate`, then `bun run test`.
- Tests run through `bun run test`, never bare `bun test`. The script carries the flags the suite
  depends on, and bare `bun test <dir>` runs a subset that passes when the full suite does not.
- When green-check cannot start (Docker out of networks, a port taken), fix what blocks it and run it
  again. A check run some other way is not a verdict.

# Server access: grants

Current state. The tool handlers (T4, T6), the servers table and SSH switch (T12) and the UI (T8b)
are separate; today each server tool is a stub that refuses "not built yet" and runs nothing.

## Model

A user grants one of their agents access to one of their servers (`serverGrants`, migration 101).
Only the user does, through REST. No agent tool creates, changes or revokes a grant, and another
user's agent, server, card, plan or grant answers 404.

| Field       | Values                                                                                 |
| ----------- | -------------------------------------------------------------------------------------- |
| `level`     | `observe` (default) or `admin`                                                         |
| `until`     | `hours` (1 to 720, sets `expiresAt`), `card` (`taskId`), `plan` (`planId`), `standing` |
| `revokedAt` | set by a revoke; the row stays as the record                                           |

A grant is active when it is not revoked, not past `expiresAt`, its card or plan has not been done or
cancelled since it was made, and the user's SSH switch is on. This is worked out on every call
(`hostAccess/grantState.ts`), never by a job. An end is final: a trigger on `tasks` and `boardPlans`
stamps `endedAt` on the move into done or cancelled, so reopening the card or plan does not revive
the grant. Granting again for the same agent and server replaces
the live grant. A grant applies to every session of the agent.

## Tools

Granted by grants only: the tool list cannot name them.

| Tool                       | Needs                                       |
| -------------------------- | ------------------------------------------- |
| `mcp__hub__server_list`    | any active grant                            |
| `mcp__hub__server_observe` | an active grant on the named server         |
| `mcp__hub__server_run`     | an active `admin` grant on the named server |

`AgentToolsSchema` refuses these names, so the agent save, bulk edit and `write_agent` (at propose
and at approval) all refuse them. Each call re-checks the grant (`hostAccess/serverCall.ts`) and
names why it refused (revoked at, expired at, card or plan ended, observe-only, SSH off).

## REST

| Route                                 | Does                                                                  |
| ------------------------------------- | --------------------------------------------------------------------- |
| `GET /agents/:agentId/server-grants`  | the agent's grants that are not revoked, each with `status`           |
| `POST /agents/:agentId/server-grants` | grant (body: `ServerGrantInputSchema`); 201                           |
| `PATCH /server-grants/:id`            | `{level}` flips observe and admin, timer unchanged; 409 if not active |
| `DELETE /server-grants/:id`           | revokes; answers the row                                              |

Every answer is the full row (`ServerGrantViewSchema`), with `status` (`active`, `revoked`,
`expired`, `ended`) and `inactiveReason`.

## Seams

- `hostAccess/serverSeam.ts` (`ownServer`, `sshSwitchOn`) fails closed until the servers feature is
  wired in: no server is the user's, SSH is off.
- `serverGrants.serverId` has no foreign key yet; a later card adds it.
- `HUB_ADMIN_USER_ID` (`hostAccess/hubAdmin.ts`) names the hub admin, exempt from the address policy
  (T11). Unset means nobody; a set value that is not a positive whole number stops startup.

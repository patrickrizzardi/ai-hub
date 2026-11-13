# Host access: who may be given the host tools

Current state of the grant (the tools' handlers are separate work; today each is a stub that
refuses with "not built yet" and runs nothing).

## The setting

`HUB_ADMIN_USER_ID` names the one hub admin user (`server/modules/hostAccess/hubAdmin.ts`).
Sign-up is open, so every user owns agents; "the owner" is not enough.

| Value                            | Effect                                                             |
| -------------------------------- | ------------------------------------------------------------------ |
| unset or empty                   | valid; nobody is the admin, so nobody may have host tools          |
| a positive whole number          | that user is the admin                                             |
| anything else (`0`, `-1`, `abc`) | the hub refuses to start with a message naming `HUB_ADMIN_USER_ID` |

Every refusal for a missing admin names the setting. There is no default admin.

## The tools

`mcp__hub__host_observe`, `mcp__hub__host_admin_run`, `mcp__hub__host_admin_status`,
`mcp__hub__host_admin_end` (`hubAdminOnlyTools` in `shared/validation/Claude.ts`). They are
attach-granted: the admin ticks them on an agent's Tools tab.

## What refuses a non-admin, and how

| Where                                                  | Refusal                                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `POST/PUT /agents`, `PUT /agents/bulk` and its preview | `409`, `tools: <names> refused: <reason>`; nothing is stored                                    |
| `GET /tools` (the picker's catalog)                    | host tools are listed for the admin only                                                        |
| `grantedHubTools` (`org/reach.ts`)                     | a non-admin's agent is granted none, whatever its `tools` list holds                            |
| each tool call (`sessions/hubGrant.ts`)                | tool error naming the reason; a tool unticked mid-run is refused on its next call               |
| `write_agent` create or update                         | `409` at propose when it adds a host tool not in the agent's current `tools`; no request stored |
| approving a pending request                            | the same rule is checked again; the request stays pending                                       |

A request that keeps or removes a host tool the agent already has is accepted. `read_tools` never
lists host tools to an agent.

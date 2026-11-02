---
status: active
sessions:
  - 0c6b85ad-b44e-42de-b293-9e95d7749b3b
---

# Library Board tab: backend

## Situation

The frontend (worktree library-board) is building a sixth agent editor tab, Board, from the
approved mockup `docs/mockups/library-board.html` (lands with the frontend). It edits
defaultWatch, boardScope and boardGrants. Stored names do not change. This is the backend half.

### Foundation

- grantedHubTools as the one producer of an agent's hub tools: proven by the org-line grant tests and live board smokes, which launch sessions with its output.
- boardGrants rows and PUT /board/grants: proven by server/test/board-*.test.ts.
- PATCH /agents/:id transaction and rowUpdated frame: proven by the existing agents HTTP tests.
- shared state: the agent's held board tools, owned by the server (grantedHubTools reads the stored rows on every launch and view); the client's draft preview calls the same pure function, and the saved view is the server's answer. Proof: the PATCH test reads the agent view back after saving.

### Parked

- `## Anything the hub injects shows on the agent's settings as locked, with the reason` fired: board settings become a new way tools are injected. The backend's share is the `by` reason from boardHeldTools and the tools appearing in the agent view's grantedHubTools; the frontend shows the lock and tooltip.

## Phase 1: the four changes

1. **Board settings grant hub tools.** In `shared/validation/Board.ts` add one pure function,
   `boardHeldTools({ boardScope, grants }): Array<{ tool: HubToolName; by: 'scope' | 'grants' }>`:
   - any grant (grants non-empty) → read_board, read_task, move_task, by 'grants';
   - boardScope 'all' → read_board, read_task, by 'scope';
   - both → each tool listed once (pick one `by` deterministically and say which in the comment);
   - neither → [].
     Call it inside `grantedHubTools` in `server/modules/org/reach.ts`, so session launch,
     contextBreakdown and the agent view all get the tools. A grant only adds: a tool already in the
     agent's own tools list stays its own. Read the agent's boardScope and its boardGrants rows in
     the same Promise.all as the existing reads. Update the reach.ts and shared/validation/Claude.ts
     comments that say how hub tools are granted.
2. **The agent view carries `boardGrants: TaskStatus[]`** (shared/validation/Agent.ts view schema,
   server/transport/http/agents.ts), in the board's status order.
3. **PATCH /agents/:id accepts optional `boardGrants: TaskStatus[]`.** Omitted keeps the rows,
   [] clears them, a list replaces that agent's rows only, in the same transaction as the agent
   write. Returns the full row. The agent's rowUpdated frame fires when only its grants change.
   PUT /board/grants stays as it is.
4. **read_agent** (`server/modules/claude/tools/readAgent.ts`): rename the "Board scope:" line to
   "Board read access (boardScope):" and add "Board edit access (boardGrants):" listing the
   statuses (or none). Update its description in the same commit (rules: tool-descriptions.md).
   write_agent's field names do not change.

## Tests (rules/testing.md; name the bug and tier on each test)

- `boardHeldTools`: High tier (authz), one table-driven test over its edges: no grants + reach,
  grants only, scope all only, both.
- Extend an existing agents HTTP test: PATCH with boardGrants replaces, [] clears, omitted keeps,
  another agent's rows untouched, and the agent view's grantedHubTools then includes the held
  tools. One cross-user negative if the existing tests don't already cover PATCH on another
  user's agent.
- No per-test timeouts. Tests only on this worktree's own stack (compose project
  board-decisions-bbe2cf67, booted with `docker compose --env-file .env --env-file .env.worktree
up -d`); never the `ai-hub` project or any other database.

## Exit

- Commits on branch board-decisions, staged by name, gitmoji conventional style like the log.
- `bun run validate` and the relevant test files pass in the server service. The conductor runs
  the full green-check.

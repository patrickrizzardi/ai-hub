---
status: active
sessions:
  - session_01PsoDbfEEB75RRu4JkDvFLq
---

# Planning foundation: plan record and lessons

## Situation

The settled design is `.claude/plans/planning-tool-decisions.md` (read it whole first). This
phase lays the data the planning tool, the execution tool and the after action review are written
against: the plan record's new fields, and lessons with the agent tools that write and review them.
The guided-session tables (sequence state, answers) are not in this phase: their shape is set by
the sequence engine that writes them, which is the next slice.

### Foundation

- boardPlans table, PATCH /plans/:id with `version`, rowUpdated boardPlan frames: proven by
  server/test/board-*.test.ts.
- Migration chain and step files: proven by `bun run test:migrations` (server/migration-tests).
- Hub tool grant and org lead reach (who leads whom): proven by the board tool tests and
  org/reach.ts grant tests.
- shared state: lesson status and plan fields, owned by the server (Postgres rows, versioned
  writes); clients read over GET and rowUpdated. Proof: the REST test reads the row back after a
  write by another actor.

### Parked

- `## The plan page: plans, artifacts and notes as linked pages in the hub` fired (planning work
  started). Not built here: it is its own deliverable with its own mockup. This phase keeps
  `body` as the plan's rendered markdown so the page has one field to read.
- `## Plan tools read the run times to size phases` fired. This phase stores only the budget;
  actual time and cost come from the session run times and usage already stored, read by the
  reference-class work later. No second timer.

## Phase 1: plan record and lessons

### 1. Migration 61 (server/database/migrations/61-planning-foundation.ts, plus its step file)

- **boardPlans gains**, all nullable or defaulted so existing rows and the existing create_plan
  path keep working:
  - `level` TEXT, CHECK in (strategic, operational, tactical), nullable;
  - `style` TEXT, nullable (validated in shared code, not a CHECK, since styles are added as data);
  - `rigor` TEXT NOT NULL DEFAULT 'standard', CHECK in (standard, precision);
  - `parentPlanId`, `supersedesPlanId`: BIGINT, composite FK to boardPlans (id, userId) like the
    existing ones, ON DELETE SET NULL on the id column only;
  - `paragraphs` JSONB nullable: the OPORD paragraphs, keys situation, mission, intent, execution,
    support, commandSignal, each a string;
  - `intentSource` TEXT nullable, CHECK in (quoted, approved), and `intentMessageId` (the stored
    owner message a quoted intent came from; nullable; match the session-message id type);
  - `styleFields` JSONB nullable (validated per style in shared code);
  - `measures` JSONB NOT NULL DEFAULT '[]': array of { kind: effectiveness | performance, text };
  - `budgetMinutes` INTEGER nullable, `budgetCostUsd` NUMERIC nullable.
- **lessons** table: id, userId, class TEXT, cause TEXT, appliesWhen TEXT, changeTargetKind TEXT
  CHECK in (planQuestion, rule, runbook, agent, tool, check), changeTarget TEXT, endState TEXT,
  cost TEXT nullable, instanceTaskId and instanceSessionId nullable references, status TEXT CHECK
  in (pending, approved, parked, applied, archived) default pending, statusReason TEXT nullable,
  writtenByAgentId, reviewedByAgentId nullable, reviewedBy actor (agent or owner) nullable,
  version, createdAt, updatedAt. Owned by user (composite keys like the board tables).
- **lessonPlans** link table: lessonId, planId, userId, kind CHECK in (from, applied); primary key
  (lessonId, planId, kind). Every lesson has exactly one `from` row (enforced in the write path,
  tested).

### 2. Shared schemas (shared/validation/Board.ts or a new shared/validation/Lesson.ts)

- Plan create/update schemas and views carry the new fields. `paragraphs` and `measures` validated;
  `intentSource` 'quoted' requires `intentMessageId`. The light BoardPlanView adds level, style,
  rigor, parentPlanId, supersedesPlanId; the page view adds the rest.
- `body`: when `paragraphs` is set, the server renders `body` from it (one markdown section per
  paragraph, in OPORD order) on every write, so readers keep one field. A plan with no paragraphs
  keeps its hand-written body.
- Lesson create/review schemas and LessonView (with its from and applied plan ids).

### 3. Lessons: tools and routes

- **record_lesson** (hub tool, attach-granted, "Task board" catalog group): writes one pending
  lesson from a plan's after action review. Requires class, cause, appliesWhen, change target kind
  and target, endState, the `from` plan id (a plan the agent can see), optional cost, task and
  session instance. The fourth and later lesson on one `from` plan is stored as parked, and the
  answer says so. Its description says what makes a lesson (a class, not an instance; no change
  target means it isn't one) and that zero lessons is fine.
- **review_lesson** (hub tool, attach-granted): approve or archive a pending or parked lesson,
  archive needs a reason. Only an agent that leads the writer (the board's lead reach) may review;
  refused otherwise, and the description says so.
- **REST**: GET /lessons (filter by status, plan), GET /lessons/:id, PATCH /lessons/:id for the
  owner (status to approved, archived with a reason, or applied; carries `version`, 409 with
  `{error, current}` like the board). Owner-only, scoped by userId. rowUpdated kind `lesson`.
- Archived lessons are never deleted; GET returns them with their reason.
- Add both tools to `hubTools` and `attachedHubTools` (shared/validation/Claude.ts) and the
  catalog group; update the comment that lists hub tools.

## Tests (rules/testing.md; name the bug and tier on each test)

- Migration: the step file declares what it adds; `bun run test:migrations` passes (High tier).
- Lessons authz (High): review_lesson refused for an agent that doesn't lead the writer; one
  cross-user negative on GET/PATCH /lessons/:id.
- Lessons contract (Medium, one integration test): record four on one plan (fourth is parked),
  review approve and archive (reason required), owner PATCH with stale version gets 409, archived
  still readable, rowUpdated fires.
- Plan fields (Medium, extend an existing board-http test): PATCH paragraphs renders body; quoted
  intent without a message id is a 400; parent and supersedes links round-trip.
- No per-test timeouts. Tests only on this worktree's own stack, its own compose project (set by
  `.env.worktree`; boot with `docker compose --env-file .env --env-file .env.worktree up -d` after
  giving `.env` host ports no other worktree uses). Never the `ai-hub` compose project or any other
  database.

## Exit

- Commits on branch planning-tool, staged by name, gitmoji conventional style like the log, the
  last one carrying `Plan-Phase: planning-foundation#1`.
- `bun run validate`, the touched test files, and `bun run test:migrations` pass in the server
  service. The conductor runs the full green-check.

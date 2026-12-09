import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../../database/models';
import type { ChecklistLine } from '../../../../shared/validation/SessionChecklist';

export const TODO_WRITE_TOOL = 'TodoWrite';

const TodoWriteBlockSchema = v.object({
  type: v.literal('tool_use'),
  name: v.literal(TODO_WRITE_TOOL),
  input: v.object({
    todos: v.array(
      v.object({
        content: v.string(),
        status: v.picklist(['pending', 'in_progress', 'completed']),
        activeForm: v.string(),
      }),
    ),
  }),
});

const AssistantEntrySchema = v.object({
  message: v.object({ content: v.array(v.unknown()) }),
});

export const ALL_STEPS_DONE_TEXT = 'All steps done';

export const lineOfTodoWriteEntry = (payload: unknown, changedAt: Date): ChecklistLine | null => {
  const entry = v.safeParse(AssistantEntrySchema, payload);
  if (!entry.success) return null;
  const calls = entry.output.message.content.flatMap((block) => {
    const call = v.safeParse(TodoWriteBlockSchema, block);
    return call.success ? [call.output] : [];
  });
  const newest = calls.at(-1);
  if (newest === undefined || newest.input.todos.length === 0) return null;
  const { todos } = newest.input;
  const current = todos.find((todo) => todo.status === 'in_progress');
  const next = todos.find((todo) => todo.status === 'pending');
  return {
    text: current?.activeForm ?? next?.content ?? ALL_STEPS_DONE_TEXT,
    progress: {
      done: todos.filter((todo) => todo.status === 'completed').length,
      total: todos.length,
    },
    changedAt: changedAt.toISOString(),
  };
};

interface EntryRow {
  payload: unknown;
  createdAt: Date;
}

const newestTodoWriteEntry = async (sessionId: string): Promise<EntryRow | null> => {
  const [row] = await sequelize.query<EntryRow>(
    `SELECT "payload", "createdAt" FROM "sessionMessages"
     WHERE "sessionId" = :sessionId AND "type" = 'assistant' AND "subpath" = ''
       AND "payload"::text LIKE '%"name":"TodoWrite"%'
     ORDER BY "id" DESC LIMIT 1`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  return row ?? null;
};

export const todoWriteLines = async (
  sessionIds: ReadonlyArray<string>,
): Promise<Map<string, ChecklistLine>> => {
  const entries = await Promise.all(
    [...new Set(sessionIds)].map(async (sessionId) => {
      const row = await newestTodoWriteEntry(sessionId);
      return [
        sessionId,
        row === null ? null : lineOfTodoWriteEntry(row.payload, row.createdAt),
      ] as const;
    }),
  );
  const lines = new Map<string, ChecklistLine>();
  for (const [sessionId, line] of entries) {
    if (line !== null) lines.set(sessionId, line);
  }
  return lines;
};

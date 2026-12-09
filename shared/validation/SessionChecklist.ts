import * as v from 'valibot';
import { blockedByValues, taskStatuses } from './Board';

export const ChecklistLineSchema = v.object({
  text: v.string(),
  progress: v.nullable(v.object({ done: v.number(), total: v.number() })),
  changedAt: v.string(),
});

export type ChecklistLine = v.InferOutput<typeof ChecklistLineSchema>;

export const ChecklistItemSchema = v.object({
  id: v.number(),
  title: v.string(),
  status: v.picklist(taskStatuses),
  statusChangedAt: v.string(),
  dependsOn: v.array(v.number()),
  assignedAgentName: v.nullable(v.string()),
  blockedBy: v.nullable(v.picklist(blockedByValues)),
  line: v.nullable(ChecklistLineSchema),
});

export type ChecklistItem = v.InferOutput<typeof ChecklistItemSchema>;

export const SessionChecklistSchema = v.object({ items: v.array(ChecklistItemSchema) });

export type SessionChecklist = v.InferOutput<typeof SessionChecklistSchema>;

export const ChecklistLinePushSchema = v.object({
  taskId: v.number(),
  line: v.nullable(ChecklistLineSchema),
});

export type ChecklistLinePush = v.InferOutput<typeof ChecklistLinePushSchema>;

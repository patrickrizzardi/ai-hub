import type { Optional } from 'sequelize';
import * as v from 'valibot';

export const claudeModel = {
  HAIKU: 'haiku',
  SONNET: 'sonnet',
  OPUS: 'opus',
  FABLE: 'fable',
} as const;

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;

export const AgentSchema = v.object({
  id: v.number(),
  name: v.string(),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  rules: v.array(v.number()),
  runbooks: v.array(v.number()),
  projects: v.array(v.number()),
  tools: v.array(v.string()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type AgentAttributes = v.InferOutput<typeof AgentSchema>;

export type AgentCreationAttributes = Optional<AgentAttributes, 'id' | 'createdAt' | 'updatedAt'>;

import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { claudeEffort, claudeModel } from './Claude';

// An agent's rules, runbooks and projects are join tables (AgentRule, AgentRunbook, AgentProject),
// so each link carries a foreign key.
export const AgentSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.array(v.string()),
  // tokens of the definition and of the tools' schemas; null until measured, and again after
  // either changes (migration 16)
  definitionTokens: v.nullable(v.number()),
  toolsTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type AgentAttributes = v.InferOutput<typeof AgentSchema>;

export type AgentCreationAttributes = Optional<
  AgentAttributes,
  'id' | 'tools' | 'definitionTokens' | 'toolsTokens' | 'createdAt' | 'updatedAt'
>;

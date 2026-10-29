import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { LibraryNameSchema } from './LibraryItem';

/*
 * A role: a name a user gives a set of rules and runbooks, and the agents that should load them.
 * Roles are their own table, not project tags: a tag only labels, a role changes what an agent
 * loads. An agent, a rule and a runbook each have any number of roles (none included: every
 * existing row starts with none); the agent gets the rules and runbooks that share a role with it.
 */

// The same name rules as a rule or a runbook (trimmed, one line, 1 to 120 characters), and runs of
// whitespace inside collapse to one space, so "Front  end" and "Front end" are one name.
export const RoleNameSchema = v.pipe(
  LibraryNameSchema,
  v.transform((name) => name.replaceAll(/\s+/g, ' ')),
);

// Names are unique per user ignoring case: "QA" and "qa" are one role, and the database's unique
// index is on (userId, lower(name)). The stored name keeps the case it was typed in. A client
// deciding whether a typed name already exists (the "Create role" row) compares by this key.
export const roleNameKey = (name: string): string => name.toLowerCase();

export const RoleSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// What a user submits to create a role (POST) or rename one (PUT); the output is what gets stored.
// A name another of the user's roles already has, ignoring case, is a 409 the module reports.
export const RoleInputSchema = v.object({
  name: RoleNameSchema,
});

export type RoleInput = v.InferOutput<typeof RoleInputSchema>;

export type RoleAttributes = v.InferOutput<typeof RoleSchema>;

// Just enough of a role to name it, as in "via <role>".
export const RoleSummarySchema = v.pick(RoleSchema, ['id', 'name']);

export type RoleSummary = v.InferOutput<typeof RoleSummarySchema>;

export type RoleCreationAttributes = Optional<RoleAttributes, 'id' | 'createdAt' | 'updatedAt'>;

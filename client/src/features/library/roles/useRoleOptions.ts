import type { Role } from '../api/types';
import { useAgents, useRoles, useRules, useRunbooks } from '../api/queries';
import { roleUsage } from '../logic/libraryLists';

/** Every role, and where each is used, for a role picker. */
export const useRoleOptions = (): {
  roles: ReadonlyArray<Role>;
  usage: ReadonlyMap<number, string>;
} => {
  const roles = useRoles().data ?? [];
  const agents = useAgents().data ?? [];
  const rules = useRules().data ?? [];
  const runbooks = useRunbooks().data ?? [];
  return {
    roles,
    usage: new Map(roles.map((role) => [role.id, roleUsage(role, agents, rules, runbooks)])),
  };
};

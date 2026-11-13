import { isHubAdminOnlyTool } from '../../../shared/validation/Claude';
import { LibraryError } from '../library/errors';
import { hubAdminUserId, isHubAdmin } from './hubAdmin';

/*
 * Who may have the host access tools (shared/validation/Claude.ts hubAdminOnlyTools): the hub admin
 * user named by HUB_ADMIN_USER_ID (hubAdmin.ts) and no one else. Sign-up is open, so "the owner of
 * the agent" is not enough. Every refusal here names its reason, and a hub with no admin set refuses
 * everyone with the reason that the setting is missing; nothing falls back to a default admin.
 *
 * Three places enforce it, each calling this module: the agent save (library/agents.ts, which the
 * REST routes, the bulk edit and an approved library change all go through), the grant
 * (org/reach.ts grantedHubTools, and sessions/hubGrant.ts on every call), and the library change
 * requests (library/changeKinds.ts), which refuse a request that adds one for any user, admin
 * included, since an agent may not widen its own host access.
 */

export const HUB_ADMIN_SETTING = 'HUB_ADMIN_USER_ID';

// Thrown at startup by checkHubAdminSetting for a set but unusable HUB_ADMIN_USER_ID.
export class HubAdminSettingError extends Error {
  override readonly name = 'HubAdminSettingError';
}

/*
 * The startup check (server/main.ts): HUB_ADMIN_USER_ID may be unset or empty (nobody is the hub
 * admin, and no one is granted host tools), but a value that is set must be a positive whole
 * number, so a typo stops the hub instead of quietly leaving the admin without host tools.
 */
export const checkHubAdminSetting = (): void => {
  const raw = process.env[HUB_ADMIN_SETTING];
  if (raw === undefined || raw === '') return;
  if (hubAdminUserId() === null) {
    throw new HubAdminSettingError(
      `${HUB_ADMIN_SETTING} must be the hub admin's user id, a positive whole number such as 1; it is ${JSON.stringify(raw)}. Unset it to give no one host tools.`,
    );
  }
};

// The host tools among a tool list.
export const hostToolsIn = (tools: ReadonlyArray<string>): Array<string> =>
  tools.filter(isHubAdminOnlyTool);

// Why the user may not have host tools, or null for the hub admin.
export const hostToolRefusalFor = (userId: number): string | null => {
  if (hubAdminUserId() === null) {
    return `${HUB_ADMIN_SETTING} is not set (or is not a positive whole number), so this hub has no hub admin and no one may have host tools`;
  }
  return isHubAdmin(userId) ? null : 'host tools can be given only by the hub admin user';
};

// Refuses (a LibraryError, 'conflict') a tool list that names a host tool for a user who may not.
export const assertHostToolsAllowed = (userId: number, tools: ReadonlyArray<string>): void => {
  const named = hostToolsIn(tools);
  const refusal = named.length === 0 ? null : hostToolRefusalFor(userId);
  if (refusal !== null) {
    throw new LibraryError(`tools: ${named.join(', ')} refused: ${refusal}`, 'conflict');
  }
};

// The host tools a tool list adds over the base's (every one for a create, whose base is null).
export const hostToolsAdded = (
  baseTools: ReadonlyArray<string> | null,
  proposedTools: ReadonlyArray<string>,
): Array<string> => hostToolsIn(proposedTools).filter((name) => !(baseTools ?? []).includes(name));

// The refusal of a library change request that adds host tools, or null when it adds none.
export const hostToolsByRequestRefusal = (
  baseTools: ReadonlyArray<string> | null,
  proposedTools: ReadonlyArray<string>,
): string | null => {
  const added = hostToolsAdded(baseTools, proposedTools);
  return added.length === 0
    ? null
    : `tools: ${added.join(', ')} cannot be added by a request: host tools are granted by the hub admin on the agent's Tools tab only. Leave them out of the tools you propose.`;
};

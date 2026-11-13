import * as v from 'valibot';
import ServerSettings from '../../database/models/ServerSettings';
import { SshSettingsPatchSchema } from '../../../shared/validation/Server';
import type { SshSettingsView } from '../../../shared/validation/Server';

/*
 * A user's SSH switch (migration 104): with it off, no server tool of theirs runs and their grants
 * are kept but inactive. It starts off: a user with no row has never turned it on, which is the
 * contract's default, not a fallback.
 */

export const sshEnabledFor = async (userId: number): Promise<boolean> =>
  (await ServerSettings.findByPk(userId))?.sshEnabled ?? false;

export const findSshSettings = async (userId: number): Promise<SshSettingsView> => {
  const row = await ServerSettings.findByPk(userId);
  return {
    sshEnabled: row?.sshEnabled ?? false,
    updatedAt: row === null ? null : row.updatedAt.toISOString(),
    withdrawnRequestIds: [],
  };
};

// Turns the switch on or off (shared/validation/Server.ts SshSettingsPatchSchema); answers the row.
export const updateSshSettings = async (
  userId: number,
  input: unknown,
): Promise<SshSettingsView> => {
  const { sshEnabled } = v.parse(SshSettingsPatchSchema, input);
  const [row] = await ServerSettings.upsert({ userId, sshEnabled }, { returning: true });
  // the requests it withdrew are the caller's to add (sessions/sshAccessRequests.ts changeSshSwitch)
  return {
    sshEnabled: row.sshEnabled,
    updatedAt: row.updatedAt.toISOString(),
    withdrawnRequestIds: [],
  };
};

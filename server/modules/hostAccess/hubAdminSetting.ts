import { hubAdminUserId } from './hubAdmin';

/*
 * The startup check of HUB_ADMIN_USER_ID (hubAdmin.ts; server/main.ts calls it before the hub does
 * any work). The hub admin is not what gates the server tools (every user grants their own servers,
 * serverGrants.ts); it is the one user exempt from the address policy that blocks internal
 * addresses.
 */

export const HUB_ADMIN_SETTING = 'HUB_ADMIN_USER_ID';

// Thrown at startup by checkHubAdminSetting for a set but unusable HUB_ADMIN_USER_ID.
export class HubAdminSettingError extends Error {
  override readonly name = 'HubAdminSettingError';
}

/*
 * HUB_ADMIN_USER_ID may be unset or empty (nobody is the hub admin), but a value that is set must be
 * a positive whole number, so a typo stops the hub instead of quietly leaving the admin without
 * their exemption.
 */
export const checkHubAdminSetting = (): void => {
  const raw = process.env[HUB_ADMIN_SETTING];
  if (raw === undefined || raw === '') return;
  if (hubAdminUserId() === null) {
    throw new HubAdminSettingError(
      `${HUB_ADMIN_SETTING} must be the hub admin's user id, a positive whole number such as 1; it is ${JSON.stringify(raw)}. Unset it to name no hub admin.`,
    );
  }
};

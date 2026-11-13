/*
 * The one hub admin user, named by HUB_ADMIN_USER_ID: the only user whose agents may hold the host
 * access tools, and the only one who may open admin host sessions or read the host command log.
 * Unset or not a positive integer, nobody is the hub admin.
 */
export const hubAdminUserId = (): number | null => {
  const raw = process.env['HUB_ADMIN_USER_ID'];
  if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) return null;
  return Number(raw);
};

export const isHubAdmin = (userId: number): boolean => hubAdminUserId() === userId;

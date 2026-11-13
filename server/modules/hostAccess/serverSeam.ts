/*
 * What the server grants need from the servers feature, which is built apart (the `servers` table,
 * the user's sealed key and the user's SSH switch). Until it is wired in, both answers fail closed:
 * no server is the user's, so a grant cannot be made (the route answers 404), and the SSH switch is
 * off, so every server tool is refused with that reason. The card that merges the servers feature
 * replaces the two bodies and nothing else here.
 */

// Whether the server is one of the user's own.
export const ownServer = async (_userId: number, _serverId: number): Promise<boolean> =>
  Promise.resolve(false);

// Whether the user has switched SSH access on; off, no server tool of theirs runs.
export const sshSwitchOn = async (_userId: number): Promise<boolean> => Promise.resolve(false);

import type { KeyConnection } from '../api/types';

const adviceKinds: ReadonlyArray<string> = ['unreachable', 'refused', 'timeout'];

const withoutFinalStop = (text: string): string => text.replace(/\.$/, '');

export const hostKeyReadFailure = (connection: KeyConnection | null): string => {
  if (connection === null || connection.ok) {
    return 'The hub could not read the host key.';
  }
  const reason = `The hub could not read the host key: ${withoutFinalStop(connection.message)}`;
  return adviceKinds.includes(connection.kind)
    ? `${reason}. Check the host and port, and that the bastion’s security group lets the hub in.`
    : `${reason}.`;
};

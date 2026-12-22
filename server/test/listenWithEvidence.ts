import { readFile } from 'node:fs/promises';
import type { YinzerFlow } from 'yinzerflow';

const TCP_STATES: Record<string, string> = {
  '01': 'ESTABLISHED',
  '02': 'SYN_SENT',
  '03': 'SYN_RECV',
  '04': 'FIN_WAIT1',
  '05': 'FIN_WAIT2',
  '06': 'TIME_WAIT',
  '07': 'CLOSE',
  '08': 'CLOSE_WAIT',
  '09': 'LAST_ACK',
  '0A': 'LISTEN',
  '0B': 'CLOSING',
};

const readOrReason = async (path: string): Promise<string> => {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch (error) {
    return `unreadable (${error instanceof Error ? error.message : String(error)})`;
  }
};

const socketsByState = async (): Promise<string> => {
  const counts = new Map<string, number>();
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const text = await readOrReason(table);
    if (text.startsWith('unreadable')) return `${table} ${text}`;
    for (const line of text.split('\n').slice(1)) {
      const code = line.trim().split(/\s+/)[3] ?? '';
      const state = TCP_STATES[code] ?? code;
      counts.set(state, (counts.get(state) ?? 0) + 1);
    }
  }
  return [...counts].map(([state, count]) => `${state}=${count}`).join(' ');
};

export const listenWithEvidence = async (app: YinzerFlow): Promise<void> => {
  try {
    await app.listen();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const evidence = [
      `ephemeral port range: ${await readOrReason('/proc/sys/net/ipv4/ip_local_port_range')}`,
      `tcp sockets by state: ${await socketsByState()}`,
      `sockstat: ${await readOrReason('/proc/net/sockstat')}`,
    ].join('\n');
    throw new Error(
      `${reason}\nThe harness listen on port 0 failed. State of the box:\n${evidence}`,
      {
        cause: error,
      },
    );
  }
};

import { readdirSync, readFileSync } from 'node:fs';

const LISTEN_STATE = '0A';
const MAX_PROCESSES_SHOWN = 20;

export interface InsideProcess {
  pid: number;
  parentPid: number;
  name: string;
  state: string;
}

export const listeningPorts = (table: string): Array<number> =>
  table
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const [, local = '', , state = ''] = line.trim().split(/\s+/);
      const port = Number.parseInt(local.slice(local.lastIndexOf(':') + 1), 16);
      return state === LISTEN_STATE && Number.isInteger(port) ? [port] : [];
    });

const readProcess = (pid: number): InsideProcess | null => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    const [state = '?', parentPid = ''] = stat.slice(close + 2).split(' ');
    return { pid, parentPid: Number(parentPid), name: stat.slice(open + 1, close), state };
  } catch {
    return null;
  }
};

const descendantsOf = (rootPid: number): Array<InsideProcess> => {
  const everyone = readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      const found = readProcess(Number(name));
      return found === null ? [] : [found];
    });
  const wanted = new Set([rootPid]);
  const found: Array<InsideProcess> = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const entry of everyone) {
      if (wanted.has(entry.parentPid) && !wanted.has(entry.pid)) {
        wanted.add(entry.pid);
        found.push(entry);
        grew = true;
      }
    }
  }
  return found;
};

const portsIn = (pid: number): Array<number> =>
  [`/proc/${pid}/net/tcp`, `/proc/${pid}/net/tcp6`].flatMap((path) => {
    try {
      return listeningPorts(readFileSync(path, 'utf8'));
    } catch {
      return [];
    }
  });

export interface InsideReport {
  processes: string;
  listening: string;
}

export const describeInside = (bubblewrapPid: number, devtoolsPort: number): InsideReport => {
  const listed = ((): Array<InsideProcess> | string => {
    try {
      return descendantsOf(bubblewrapPid);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  })();
  if (typeof listed === 'string') {
    return { processes: `could not be listed: ${listed}`, listening: 'unknown' };
  }
  const inside = listed;
  if (inside.length === 0) return { processes: 'none', listening: 'unknown (no process inside)' };
  const shown = inside
    .slice(0, MAX_PROCESSES_SHOWN)
    .map((entry) => `${entry.name}(${entry.state})`)
    .join(' ');
  const more =
    inside.length > MAX_PROCESSES_SHOWN ? ` and ${inside.length - MAX_PROCESSES_SHOWN} more` : '';
  const ports = new Set<number>();
  let read = false;
  for (const entry of inside) {
    try {
      readFileSync(`/proc/${entry.pid}/net/tcp`, 'utf8');
    } catch {
      continue;
    }
    read = true;
    for (const port of portsIn(entry.pid)) ports.add(port);
    break;
  }
  const listening = read
    ? `${[...ports].toSorted((a, b) => a - b).join(', ') || 'no port'}; DevTools port ${devtoolsPort} ${ports.has(devtoolsPort) ? 'IS' : 'is NOT'} listening`
    : 'unknown (the browser namespace could not be read)';
  return { processes: `${shown}${more}`, listening };
};

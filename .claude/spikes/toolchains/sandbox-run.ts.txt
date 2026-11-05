// Spike: run one shell script inside the agent's real sandbox recipe (sandboxArgs from
// server/modules/sandbox/bwrap.ts, with the egress proxy and relay from sandbox/egress.ts), with
// toolchain folders bound read-only at their own path and put on PATH, the way the Toolchains
// feature would. confine.ts confinedSpawn is not called because it also needs the Claude CLI and
// a token; everything it hands sandboxArgs is reproduced here (HOME bound from a fresh scratch,
// the project folder read-write, extra read-only binds).
//   bun sandbox-run.ts --cwd /worktrees/x [--ro /toolchains/go/1.27.3] [--path /toolchains/go/1.27.3/bin]
//                      [--env K=V] -- 'shell script'
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dropScratch, newScratch, sandboxArgs } from '../../../server/modules/sandbox/bwrap';
import { openEgress } from '../../../server/modules/sandbox/egress';

const argv = process.argv.slice(2);
const ro: Array<string> = [];
const path: Array<string> = [];
const env: Record<string, string> = {};
let cwd = '';
while (argv.length > 0 && argv[0] !== '--') {
  const flag = argv.shift();
  const value = argv.shift() ?? '';
  if (flag === '--cwd') cwd = value;
  else if (flag === '--ro') ro.push(value);
  else if (flag === '--path') path.push(value);
  else if (flag === '--env') {
    const at = value.indexOf('=');
    env[value.slice(0, at)] = value.slice(at + 1);
  }
}
argv.shift();
const script = argv.join(' ');
const home = '/home/bun';

const scratch = newScratch('agent-');
mkdirSync(join(scratch, 'net'));
const egress = openEgress(join(scratch, 'net'), []);
await egress.ready;
const args = sandboxArgs({
  cwd,
  readOnly: false,
  network: egress.network,
  home,
  scratch,
  binds: ro.map((p) => ({ path: p, readOnly: true })),
  command: '/bin/sh',
});
const started = performance.now();
// the relay closes descriptor 3 unconditionally (relay.ts closeSync(TOKEN_FD), confine.ts's token
// pipe), so a caller must hand it one: without it the relay closed one of Bun's own descriptors and
// spun at 100% CPU after the command exited (observed in this spike)
const timer =
  't() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $1 $2: $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; return $r; }; ';
const child = spawn('bwrap', [...args, '-c', timer + script], {
  cwd,
  env: { PATH: [...path, '/usr/local/bin', '/usr/bin', '/bin'].join(':'), HOME: home, ...env },
  stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
});
(child.stdio[3])?.end();
const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
console.log(`[sandbox-run] exit ${code} in ${Math.round(performance.now() - started)}ms`);
egress.close();
dropScratch(scratch);
process.exit(code ?? 1);

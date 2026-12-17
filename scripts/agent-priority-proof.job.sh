# Runs inside a bench-on-dell.sh copy's server container (see that script for how jobs are fed).
# Part 1: ps -o ni of the hub process against every process of a real sandbox launch.
# Part 2: the benchmark with 16 CPU hogs at the hub's priority (before) and at agent priority (after).
cd /app
export PORT=3299
cat > /tmp/ni-proof.ts <<'TS'
import type { ChildProcess } from 'node:child_process';
import { confinedSpawn } from '/app/server/modules/claude/confine';
import { makeScratch } from '/app/server/modules/projects/workspace';

const child = confinedSpawn(makeScratch(crypto.randomUUID()), { readOnly: false, token: 'unused' })({
  command: '/usr/bin/dash',
  args: ['-c', 'sleep 31 & sleep 32 & sh -c "sleep 33; true" & wait'],
  env: { PATH: '/usr/bin:/bin', HOME: '/tmp' },
  signal: new AbortController().signal,
}) as unknown as ChildProcess;
child.on('error', () => undefined);
await Bun.sleep(4000);
const listing = await Bun.$`ps -eo pid,ppid,ni,args`.text();
console.log(`hub stand-in (this bun, pid ${process.pid}):`);
console.log(listing.split('\n').filter((line, at) => at === 0 || line.includes(` ${process.pid} `) || /bwrap|relay|sleep 3[123]|sh -c/.test(line)).join('\n'));
child.kill();
process.exit(0);
TS
bun /tmp/ni-proof.ts
POSTGRES_USER=$DB_ADMIN_USER POSTGRES_PASSWORD=$DB_ADMIN_PASSWORD DRAGONFLY_URL=$REDIS_URL bun run test server/test/sandbox-egress.test.ts
bun scripts/bench-endpoints.ts --reseal-secrets --only decide,loaded --parallel 1,4 --reps 8 --burn 16 --json /tmp/bench-before.json
bun scripts/bench-endpoints.ts --only decide,loaded --parallel 1,4 --reps 8 --burn 16 --burn-at-agent-priority --json /tmp/bench-after.json

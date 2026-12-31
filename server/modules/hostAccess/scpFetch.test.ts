import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { loadSshdFixtures } from '../../test/sshdFixtures';
import type { SshdFixtures } from '../../test/sshdFixtures';
import { createDirectSsh } from './directSsh';
import type { DirectSshConnector } from './directSsh';
import { succeeded } from './transport';
import { openWorkFolder } from './workFolder';

/*
 * The file copy of the direct connector (scpFetch.ts, DirectSshConnector.copyFrom) against the real
 * sshd test service, through the real scp. High tier (untrusted input: a remote path and the bytes
 * of whatever it names). Remote files are made by commands on the server, so the same tests run
 * against the compose sshd-test service, whose file system is not this one.
 */

const MIB = 1024 * 1024;
const CAP_BYTES = 2 * MIB;
// a sparse file on the server, so a copy that was not ended would run for seconds
const HUGE_BYTES = 1024 * MIB;

let fixtures: SshdFixtures;
let connector: DirectSshConnector;
let localFolder = '';
let remoteFolder = '';

beforeAll(async () => {
  fixtures = await loadSshdFixtures();
  localFolder = await mkdtemp(join(tmpdir(), 'scp-fetch-'));
  connector = createDirectSsh({
    loadPrivateKey: () => Promise.resolve(succeeded(fixtures.keys.admin)),
    workFolder: openWorkFolder(join(localFolder, 'work')),
  });
  remoteFolder = `/tmp/scp-fetch-${crypto.randomUUID()}`;
});

afterAll(async () => {
  await connector.closeAll();
});

const target = (() => {
  let made: ReturnType<SshdFixtures['target']> | null = null;
  return () => (made ??= fixtures.target());
})();

const onServer = async (shell: string): Promise<string> => {
  const ran = await connector.run(
    target(),
    { shell },
    {
      timeoutMs: 20_000,
      maxBytes: 10_000,
      signal: new AbortController().signal,
    },
  );
  if (!ran.ok || ran.value.exitCode !== 0) {
    throw new Error(`${shell} failed: ${JSON.stringify(ran)}`);
  }
  return ran.value.stdout;
};

const fetchFile = async (remotePath: string, name: string) => {
  const localPath = join(localFolder, name);
  const copied = await connector.copyFrom(target(), {
    localPath,
    remotePath,
    maxFileBytes: CAP_BYTES,
    timeoutMs: 20_000,
    signal: new AbortController().signal,
  });
  return { copied, localPath };
};

describe('copyFrom', () => {
  test('High: copies a binary file byte for byte (bug: a copy that goes through text (a shell, base64, a line ending change) corrupts a binary file, such as a screenshot, which then cannot be viewed)', async () => {
    const remote = `${remoteFolder}/shot.bin`;
    await onServer(
      `mkdir -p ${remoteFolder} && head -c 300000 /dev/urandom > ${remote} && printf '\\032\\r\\n\\000' >> ${remote}`,
    );
    const expected = (await onServer(`sha256sum ${remote}`)).split(' ')[0];
    const { copied, localPath } = await fetchFile(remote, 'shot.bin');
    expect(copied.ok && copied.value.exitCode).toBe(0);
    expect(copied.ok && copied.value.bytes).toBe(300_004);
    const local = createHash('sha256')
      .update(await readFile(localPath))
      .digest('hex');
    expect(local).toBe(expected as string);
  });

  test("High: ends the copy once the file passes the cap, and says so (bug: scp has no size limit, so a file past the cap would fill the hub's disk)", async () => {
    const remote = `${remoteFolder}/huge.bin`;
    await onServer(`truncate -s ${HUGE_BYTES} ${remote}`);
    const { copied, localPath } = await fetchFile(remote, 'huge.bin');
    expect(copied.ok && copied.value.overCap).toBe(true);
    const kept = await stat(localPath).then(({ size }) => size);
    // the partial copy stopped near the cap, long before the file's end
    expect(kept).toBeLessThan(HUGE_BYTES / 4);
  });

  const boundaries = [
    { name: 'exactly the cap', bytes: CAP_BYTES, overCap: false },
    { name: 'one byte past the cap', bytes: CAP_BYTES + 1, overCap: true },
  ];
  test.each(boundaries)(
    'High: treats a file of $name as over the cap: $overCap (bug: an off-by-one at the cap, which refuses a file of exactly the cap or keeps one a byte past it)',
    async (boundary) => {
      const remote = `${remoteFolder}/edge-${boundary.bytes}.bin`;
      await onServer(`mkdir -p ${remoteFolder} && truncate -s ${boundary.bytes} ${remote}`);
      const { copied } = await fetchFile(remote, `edge-${boundary.bytes}.bin`);
      expect(copied.ok && copied.value.overCap).toBe(boundary.overCap);
      expect(copied.ok && copied.value.bytes).toBe(boundary.bytes);
    },
  );

  const refusals: Array<{ name: string; path: () => string; says: RegExp }> = [
    { name: 'a missing file', path: () => `${remoteFolder}/nope.png`, says: /no such file/i },
    { name: 'a directory', path: () => remoteFolder, says: /not a regular file/i },
  ];
  test.each(refusals)(
    "High: reports $name by scp's own words (bug: a refusal that does not tell a missing file from a directory sends the agent looking in the wrong place)",
    async ({ path, says }) => {
      const { copied } = await fetchFile(path(), 'refused.bin');
      expect(copied.ok && copied.value.exitCode).not.toBe(0);
      expect(copied.ok && copied.value.stderr).toMatch(says);
    },
  );
});

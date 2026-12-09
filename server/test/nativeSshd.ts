import { chmodSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sshBinDir } from '../modules/hostAccess/sshBinaries';
import { fetchedOpenssh } from './fetchedOpenssh';

/*
 * A throwaway, unprivileged sshd for the host-access tests when there is no compose `sshd-test`
 * service (a run with bun directly, on a machine with OpenSSH installed): generated host and user
 * keys in a temp folder, the observe key tied by a forced command to the probe wrapper
 * (sshd-test/probe-wrapper.sh, the same one the compose service uses), a free port on 127.0.0.1.
 * sshd runs as the user running the tests, the only account an unprivileged sshd can log in, so the
 * observe and admin accounts are that user told apart by their keys, and the denied account is a
 * name AllowUsers does not list. It starts once per test process and is stopped, and its folder
 * removed, by a watchdog shell when the test process is gone, however it went (a crash included).
 * O(1) process starts: four ssh-keygen in parallel, one sshd, a poll of its port.
 *
 * The programs come from HUB_SSH_BIN_DIR, else PATH. The connector reads only HUB_SSH_BIN_DIR, so
 * when it does not hold ssh, ssh-agent and ssh-add, this points it at a folder of links to the ones
 * found on PATH. When either place lacks a program (an agent sandbox), all of them come from
 * fetchedOpenssh.ts instead.
 */

const SERVER_PROGRAMS = ['ssh', 'ssh-agent', 'ssh-add', 'ssh-keyscan', 'scp'] as const;
const PROGRAMS_THE_TESTS_RUN = [...SERVER_PROGRAMS, 'ssh-keygen', 'sshd'] as const;
const START_ATTEMPTS = 3;
// sshd in the background of a shell that outlives nothing: once the test process is gone (the
// shell's parent), sshd is stopped and the test folder removed, so a crashed or killed run leaves
// neither behind. A failed start (sshd gone while the parent lives) leaves the folder to a retry.
const WATCHDOG = [
  '"$@" & sshd_pid=$!',
  'trap \'kill "$sshd_pid"; exit\' TERM',
  'while kill -0 "$PPID" 2>/dev/null && kill -0 "$sshd_pid" 2>/dev/null; do sleep 0.2; done',
  'kill "$sshd_pid" 2>/dev/null',
  'kill -0 "$PPID" 2>/dev/null || rm -rf "$HUB_SSHD_FOLDER"',
].join('\n');
const READY_WAIT_MS = 600;
const READY_POLL_MS = 5;
const SSHD_TEST_FOLDER = join(import.meta.dir, '..', '..', 'sshd-test');
const INSTALL_HINT =
  '(Debian/Ubuntu: `apt-get install openssh-server openssh-client`; Alpine: `apk add openssh`), or put sshd, ssh, ssh-agent, ssh-add and ssh-keygen in a folder named by HUB_SSH_BIN_DIR';

export interface NativeSshd {
  host: string;
  port: number;
  user: string;
  // the account name AllowUsers does not list
  deniedUser: string;
  keys: { observe: string; admin: string; stranger: string };
  // `<type> <base64>`
  hostKey: string;
}

// The program in HUB_SSH_BIN_DIR, else on PATH; null when neither has it.
const findProgram = (name: string): string | null => {
  const inBinDir = join(sshBinDir(), name);
  return existsSync(inBinDir) ? inBinDir : Bun.which(name);
};

const needProgram = (name: string, packageName: string): string => {
  const found = findProgram(name);
  if (found === null) {
    throw new Error(
      `${name} was not found in HUB_SSH_BIN_DIR (${sshBinDir()}) or on PATH; the host-access tests start their own sshd and need it. Install the ${packageName} package ${INSTALL_HINT}`,
    );
  }
  return found;
};

// Makes the connector find ssh, ssh-agent and ssh-add: where it looks (HUB_SSH_BIN_DIR) when they
// are there, else a folder of links to the ones on PATH.
const pointConnectorAtSsh = async (links: string): Promise<void> => {
  const missing = SERVER_PROGRAMS.filter((name) => !existsSync(join(sshBinDir(), name)));
  if (missing.length === 0) return;
  await mkdir(links);
  for (const name of SERVER_PROGRAMS) {
    symlinkSync(needProgram(name, 'openssh-client'), join(links, name));
  }
  Bun.env['HUB_SSH_BIN_DIR'] = links;
};

const run = async (argv: Array<string>): Promise<void> => {
  const child = Bun.spawn(argv, { stdout: 'ignore', stderr: 'pipe', stdin: 'ignore' });
  const [err, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`${argv.join(' ')} failed (${exitCode}): ${err.trim()}`);
};

// The account sshd logs in: the one running the tests. (os.userInfo() answers "unknown" for it under
// Bun in a container whose passwd names it, so the system's own `id` is asked.)
const accountName = async (): Promise<string> => {
  const child = Bun.spawn(['id', '-un'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
  const [name, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (exitCode !== 0 || name.trim() === '') {
    throw new Error('`id -un` could not name the account running the tests');
  }
  return name.trim();
};

const freePort = (): number => {
  const listener = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: () => undefined },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
};

const accepts = async (port: number): Promise<boolean> => {
  try {
    const socket = await Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: { data: () => undefined },
    });
    socket.end();
    return true;
  } catch {
    return false;
  }
};

// sshd's own helper programs, which an sshd kept outside the default folders needs named
const helperOptions = (sshd: string): Array<string> =>
  ['sshd-session', 'sshd-auth'].flatMap((helper) => {
    const beside = join(dirname(sshd), helper);
    const option = helper === 'sshd-session' ? 'SshdSessionPath' : 'SshdAuthPath';
    return existsSync(beside) ? ['-o', `${option}=${beside}`] : [];
  });

export const providePrograms = async (): Promise<{ libraryFolder: string | null }> => {
  if (PROGRAMS_THE_TESTS_RUN.every((name) => findProgram(name) !== null)) {
    return { libraryFolder: null };
  }
  try {
    const fetched = await fetchedOpenssh();
    Bun.env['HUB_SSH_BIN_DIR'] = fetched.binFolder;
    return { libraryFolder: fetched.libraryFolder };
  } catch (error) {
    const missing = PROGRAMS_THE_TESTS_RUN.filter((name) => findProgram(name) === null);
    throw new Error(
      `${missing.join(', ')} not found in HUB_SSH_BIN_DIR (${sshBinDir()}) or on PATH, and fetching OpenSSH failed: ${String(error)}. Install the openssh-server and openssh-client packages ${INSTALL_HINT}`,
      { cause: error },
    );
  }
};

const startNativeSshd = async (): Promise<NativeSshd> => {
  const { libraryFolder } = await providePrograms();
  const sshd = needProgram('sshd', 'openssh-server');
  const keygen = needProgram('ssh-keygen', 'openssh-client');
  const folder = await mkdtemp(join(tmpdir(), 'hub-sshd-test-'));
  try {
    return await startIn(folder, sshd, keygen, libraryFolder);
  } catch (error) {
    // no sshd is running to take the folder with it
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
};

const startIn = async (
  folder: string,
  sshd: string,
  keygen: string,
  libraryFolder: string | null,
): Promise<NativeSshd> => {
  await pointConnectorAtSsh(join(folder, 'ssh-bin'));

  await Promise.all(
    ['host_key', 'observe_key', 'admin_key', 'stranger_key'].map(async (name) =>
      run([
        keygen,
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-C',
        `sshd-test ${name}`,
        '-f',
        join(folder, name),
      ]),
    ),
  );
  const publicKey = async (name: string): Promise<string> =>
    (await readFile(join(folder, `${name}.pub`), 'utf8')).trim();

  const probeWrapper = join(folder, 'probe-wrapper');
  await copyFile(join(SSHD_TEST_FOLDER, 'probe-wrapper.sh'), probeWrapper);
  chmodSync(probeWrapper, 0o755);
  const probes = join(folder, 'probes');
  await mkdir(probes);
  for (const probe of await readdir(join(SSHD_TEST_FOLDER, 'probes'))) {
    const copy = join(probes, probe);
    await copyFile(join(SSHD_TEST_FOLDER, 'probes', probe), copy);
    chmodSync(copy, 0o755);
  }
  const authorizedKeys = join(folder, 'authorized_keys');
  await writeFile(
    authorizedKeys,
    [
      `command="env PROBES_DIR=${probes} ${probeWrapper}",restrict ${await publicKey('observe_key')}`,
      // forwarding to the server's own loopback only: the MCP tunnel tests (mcp/tunnel.ts) need it
      `restrict,port-forwarding,permitopen="127.0.0.1:*" ${await publicKey('admin_key')}`,
      '',
    ].join('\n'),
  );

  const username = await accountName();
  for (let attempt = 1; ; attempt += 1) {
    const port = freePort();
    const config = join(folder, 'sshd_config');
    await writeFile(
      config,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${join(folder, 'host_key')}`,
        `AuthorizedKeysFile ${authorizedKeys}`,
        `AllowUsers ${username}`,
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        'StrictModes no',
        // scp copies over this (ssh_fetch)
        'Subsystem sftp internal-sftp',
        'PidFile none',
        // the tests fail logins on purpose and from one address
        'PerSourcePenalties no',
        'LogLevel ERROR',
        '',
      ].join('\n'),
    );
    // to a file: a pipe nobody reads fills up and stops sshd
    const log = join(folder, 'sshd.log');
    const child = Bun.spawn(
      [
        'sh',
        '-c',
        WATCHDOG,
        'sshd-watchdog',
        sshd,
        '-D',
        '-e',
        '-f',
        config,
        ...helperOptions(sshd),
      ],
      {
        env: {
          ...Bun.env,
          HUB_SSHD_FOLDER: folder,
          ...(libraryFolder === null
            ? {}
            : {
                LD_LIBRARY_PATH: [libraryFolder, Bun.env['LD_LIBRARY_PATH']]
                  .filter((entry) => entry !== undefined && entry !== '')
                  .join(':'),
              }),
        },
        stdout: 'ignore',
        stderr: Bun.file(log),
        stdin: 'ignore',
      },
    );
    const deadline = Date.now() + READY_WAIT_MS;
    while (child.exitCode === null && Date.now() < deadline && !(await accepts(port))) {
      await Bun.sleep(READY_POLL_MS);
    }
    if (child.exitCode === null && (await accepts(port))) {
      const hostKey = (await publicKey('host_key')).split(' ').slice(0, 2).join(' ');
      return {
        host: '127.0.0.1',
        port,
        user: username,
        deniedUser: `${username}-denied`,
        keys: {
          observe: await readFile(join(folder, 'observe_key'), 'utf8'),
          admin: await readFile(join(folder, 'admin_key'), 'utf8'),
          stranger: await readFile(join(folder, 'stranger_key'), 'utf8'),
        },
        hostKey,
      };
    }
    child.kill('SIGTERM');
    const err = (await Bun.file(log).text()).trim();
    // the port may have been taken between choosing and binding it: try another
    if (attempt >= START_ATTEMPTS) {
      throw new Error(`sshd (${sshd}) did not start on 127.0.0.1:${port}: ${err}`);
    }
  }
};

let started: Promise<NativeSshd> | null = null;

// The sshd of this test process, started on first use.
export const nativeSshd = async (): Promise<NativeSshd> => {
  started ??= startNativeSshd();
  return started;
};

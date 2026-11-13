import { join } from 'node:path';
import { sshBinary } from './sshBinaries';
import { waitForSocket } from './socketWait';
import { failed, succeeded } from './transport';
import type { Result } from './transport';

/*
 * A short-lived ssh-agent holding one connection's private key. The key is written to ssh-add's
 * stdin and nowhere else: no file, no command line, no environment. The agent listens on a socket
 * in the connection's hub-only folder, runs for the connection and is killed with it. Its keys are
 * also dropped after MAX_KEY_LIFETIME_SECONDS (ssh-agent -t), so an agent left behind by a hub that
 * died holds the key for an hour at most.
 */

const SOCKET_NAME = 'agent.sock';
const MAX_KEY_LIFETIME_SECONDS = 3600;
const STEP_TIMEOUT_MS = 5_000;

export interface SshAgent {
  readonly socket: string;
  // ends the agent and waits until it is gone, so its socket is too
  stop(): Promise<void>;
}

const agentEnvironment = (
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  ...extra,
});

const notConfigured = (detail: string): Result<never> => failed({ kind: 'notConfigured', detail });

// ssh-agent in the foreground, as the hub's own child process (nothing is left to reap): ready
// when its socket exists.
export const startAgent = async (folder: string): Promise<Result<SshAgent>> => {
  const socket = join(folder, SOCKET_NAME);
  try {
    const child = Bun.spawn(
      [sshBinary('ssh-agent'), '-D', '-t', String(MAX_KEY_LIFETIME_SECONDS), '-a', socket],
      { env: agentEnvironment(), stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
    );
    const listening = await waitForSocket(socket, child.exited, STEP_TIMEOUT_MS);
    if (!listening) {
      child.kill('SIGKILL');
      const err = await new Response(child.stderr).text();
      return notConfigured(`ssh-agent did not start: ${err.trim().slice(0, 200)}`);
    }
    return succeeded({
      socket,
      stop: async () => {
        child.kill('SIGTERM');
        await child.exited;
      },
    });
  } catch (error) {
    return notConfigured(`ssh-agent could not be started: ${String(error)}`);
  }
};

// Puts the private key into the agent through ssh-add's stdin. A key ssh cannot read, or one that
// asks for a passphrase, is unusable config.
export const loadKey = async (agent: SshAgent, privateKey: string): Promise<Result<void>> => {
  try {
    const child = Bun.spawn([sshBinary('ssh-add'), '-'], {
      env: agentEnvironment({ SSH_AUTH_SOCK: agent.socket }),
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, STEP_TIMEOUT_MS);
    await child.stdin.write(privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`);
    await child.stdin.end();
    const [err, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    clearTimeout(timer);
    if (exitCode === 0) return succeeded(undefined);
    return notConfigured(`the private key could not be loaded: ${err.trim().slice(0, 200)}`);
  } catch (error) {
    return notConfigured(`ssh-add could not be run: ${String(error)}`);
  }
};

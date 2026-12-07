import { join } from 'node:path';

/*
 * Where the OpenSSH programs live, by absolute path, never found through PATH. The server image
 * moves them out of /usr/bin into a folder of their own (Dockerfile): the agent sandbox mounts /usr
 * and /etc (sandbox/bwrap.ts) and nothing else of the image, so a program kept under /usr would be
 * a new network client in every agent's Bash. HUB_SSH_BIN_DIR moves the folder (a development
 * machine where the programs are elsewhere); it is read on every call.
 */

export const DEFAULT_SSH_BIN_DIR = '/opt/hub-ssh';

export type SshProgram = 'ssh' | 'ssh-agent' | 'ssh-add' | 'ssh-keyscan' | 'scp';

export const sshBinDir = (): string => Bun.env['HUB_SSH_BIN_DIR'] ?? DEFAULT_SSH_BIN_DIR;

export const sshBinary = (program: SshProgram): string => join(sshBinDir(), program);

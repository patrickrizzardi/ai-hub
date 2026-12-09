import { SSH_DEFAULT_TIMEOUT_SECONDS, SSH_STREAM_MAX_BYTES } from '../../hostAccess/sshLimits';
import type { ToolBlock } from './toolBlocks';

const KIB = 1024;

const ACCESS_LEVELS = `It is about SSH access, which the owner grants your agent at one of two levels: observe is ssh_probe only; admin is ssh_probe, ssh and ssh_fetch.`;
const ON_THE_OWNERS_SERVER = `It runs on one of the owner's own servers, named in server as the owner gave it; an unknown name is refused with the names the owner has. Every call checks your access again: once the owner has ended it, or lowered it below the level the tool needs, the call is refused and runs nothing. A call is also refused, with the reason named and nothing run, when the owner's SSH switch is off, the server's private key is missing, its host key is not confirmed (or changed since it was confirmed), or its address is blocked (the hub's own network is). The call waits until the work ends, then answers; timeoutSeconds is the seconds before it is stopped, connecting included (left out, ${SSH_DEFAULT_TIMEOUT_SECONDS}; capped at the hub's limit on one tool call); work still running at the timeout is stopped and the call is refused with a timeout. Every call is recorded in the owner's server command log, with output scrubbed of the secret values the hub holds for the owner; a secret the hub does not hold is not scrubbed. It cannot upload files, open an interactive session, forward ports, or add or change servers, keys or access: the owner does those in the app.`;
const STREAMS = `It answers with the standard output, the standard error and the exit code; a non-zero exit is still an answer. Each stream is cut at ${SSH_STREAM_MAX_BYTES / KIB} KiB; when either was cut, truncated is true, the run was ended where the cut fell, and it has no exit code (shown as none).`;

export const sshBlock: ToolBlock = {
  id: 'sshTools',
  version: 3,
  sections: [
    {
      tools: ['ssh', 'ssh_probe', 'ssh_fetch', 'ssh_access_request'],
      text: ACCESS_LEVELS,
    },
    {
      tools: ['ssh', 'ssh_probe', 'ssh_fetch'],
      text: ON_THE_OWNERS_SERVER,
    },
    {
      tools: ['ssh', 'ssh_probe'],
      text: STREAMS,
    },
  ],
};
